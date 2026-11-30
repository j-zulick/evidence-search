import { hash, fail, publicError, boundedJSON } from './common.js';
import { schemas, workerSchema } from './schemas.js';
import { PROMPT_VERSION } from './provider.js';
export class AnalysisService {
  constructor({ config, reader, provider, store }) { Object.assign(this, { config, reader, provider, store }); this.busy = false; }
  async call(name, input, parentSignal) {
    try {
      if (!schemas[name]) fail('unknown_tool', 'Unknown page-analysis tool.');
      const parsed = schemas[name].safeParse(input);
      if (!parsed.success) fail('invalid_arguments', 'Arguments do not match the tool schema.');
      const args = parsed.data;
      const signal = AbortSignal.any([AbortSignal.timeout(this.config.deadlineMs), ...(parentSignal ? [parentSignal] : [])]);
      signal.throwIfAborted();
      if (name === 'read_evidence') return this.readEvidence(args);
      if (this.busy) fail('busy', 'One page analysis is already running. Retry after it completes.');
      this.busy = true;
      try {
        if (!this.provider.ready()) fail('not_configured', 'API endpoint, model or required API key is missing. No page was fetched or sent.');
        let page;
        if (name === 'analyze_page') page = this.store.savePage(await this.reader.read(args.url, signal, {render:args.render}));
        else page = this.store.getPage(args.page_id);
        signal.throwIfAborted();
        return await this.analyze(page, args, name === 'ask_saved_page', signal);
      } finally { this.busy = false; }
    } catch (error) { return { ...publicError(error), error: true }; }
  }
  async analyze(page, args, saved, signal) {
    const intent = args.intent || 'answer';
    const budget = args.max_reply_tokens;
    const key = hash(JSON.stringify([this.config.namespace, page.final_url, page.content_hash, page.reader_version, args.question, intent, budget, this.provider.identity(), PROMPT_VERSION, 'schema1', this.config.maxReplyBytes]));
    const cached = !args.refresh && this.store.cached(key);
    if (cached) {
      return { ...cached, cache: { hit: true, freshness: saved ? 'saved_snapshot_not_revalidated' : 'revalidated_unchanged', checked_at: saved ? null : page.fetched_at }, usage_this_call: { input_tokens: 0, output_tokens: 0, requests: 0 } };
    }
    // A byte admission limit, deliberately not presented as a model-specific token count.
    if (this.provider.inputBytes(page, args.question, intent, budget) > this.config.maxInputBytes) {
      return { status: 'needs_narrowing', page_id: page.page_id, source_url: page.source_url, content_hash: page.content_hash, fetched_at: page.fetched_at, message: 'Extracted page plus question exceeds the worker input byte budget. No model call was made. Choose a narrower source.', coverage: page.coverage };
    }
    let result, attempts = 0;
    const usage = { input_tokens: 0, output_tokens: 0, requests: 0 };
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted(); attempts++;
      const response = await this.provider.complete(page, args.question, intent, budget, attempt > 0, signal);
      usage.requests++;
      for (const field of ['input_tokens', 'output_tokens']) usage[field] = usage[field] === null || response.usage[field] === null ? null : usage[field] + response.usage[field];
      let packet;
      try {
        result = workerSchema.parse(JSON.parse(response.text));
        if (result.status !== 'not_found' && (!result.answer.trim() || !result.evidence.length)) throw new Error('Missing evidence');
        if (result.status === 'not_found' && result.evidence.length) throw new Error('Inconsistent not_found');
        const paragraphs = new Map(page.paragraphs.map(p => [p.id, p.text]));
        for (const evidence of result.evidence) {
          if (!evidence.excerpt.trim() || !paragraphs.get(evidence.paragraph_id)?.includes(evidence.excerpt)) throw new Error('Unsupported evidence');
        }
        // Budget includes metadata and citations, not merely the answer string.
        packet = this.packet(page, result, saved, usage, attempts);
        const charTarget = Math.min(this.config.maxReplyBytes - 500, budget * 4);
        if (JSON.stringify(packet).length > charTarget) throw new Error('Reply target exceeded');
        // Reserve room for opaque analysis ID and timestamp added on persistence.
        boundedJSON(packet, this.config.maxReplyBytes - 200);
        signal.throwIfAborted();
      } catch (e) {
        if (signal.aborted) throw signal.reason;
        if (attempt === 1) fail('invalid_analysis', 'Worker output failed schema, evidence or reply-budget validation after one repair attempt. No successful analysis was saved.');
        continue;
      }
      // Storage failure must not trigger another paid model call.
      return this.store.saveAnalysis(page, key, packet);
    }
  }
  packet(page, result, saved, usage, attempts) {
    return { status: result.status, page_id: page.page_id, source_url: page.source_url, final_url: page.final_url, title: page.title,
      content_hash: page.content_hash, fetched_at: page.fetched_at, publication_date: page.publication_date, expires_at: page.expires_at,
      answer: result.answer, evidence: result.evidence.map((e, i) => ({ id: `e${i + 1}`, ...e, source_url: page.final_url })),
      coverage: page.coverage, limitations: [...page.limitations, ...result.limitations],
      cache: { hit: false, freshness: saved ? 'saved_snapshot_not_revalidated' : 'freshly_fetched', checked_at: saved ? null : page.fetched_at },
      model: this.config.model, attempts, usage_this_call: usage };
  }
  readEvidence(args) {
    const analysis = this.store.getAnalysis(args.analysis_id);
    const page = this.store.getPage(analysis.page_id);
    const evidence = analysis.evidence.find(e => e.id === args.evidence_id);
    if (!evidence) fail('not_found', 'Evidence reference does not exist in this analysis.');
    const paragraph = page.paragraphs.find(p => p.id === evidence.paragraph_id);
    if (!paragraph) fail('evidence_missing', 'Saved source paragraph could not be found.');
    // Show context around the verified excerpt rather than always the start of a long paragraph.
    const start = Math.max(0, paragraph.text.indexOf(evidence.excerpt) - 150);
    const passage = paragraph.text.slice(start, start + args.max_chars);
    return { status: 'ok', analysis_id: analysis.analysis_id, evidence_id: evidence.id, page_id: page.page_id, source_url: page.final_url,
      fetched_at: page.fetched_at, content_hash: page.content_hash, paragraph_id: paragraph.id, passage, start_char: start,
      truncated: start > 0 || start + passage.length < paragraph.text.length, freshness: 'saved_snapshot_not_revalidated' };
  }
}
