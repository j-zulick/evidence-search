// Report exports (Phase 3.9): Markdown, JSON (deterministic, tamper-checked), editable DOCX (pure JS OOXML, no deps).
// Ported rules from the C17.1 exporter: file names derive only from the server-generated job id (no caller paths),
// output is deterministic for identical input, and the stored report hash is verified before any export.
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

export function canonicalJSON(v) {
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
export const reportHash = r => createHash('sha256').update(canonicalJSON(r), 'utf8').digest('hex');
export function verifyReport(report, expected) { if (!report || !expected || reportHash(report) !== expected) throw Error('report_tampered'); }
export const safeExportName = (jobId, ext) => { if (!/^rj_[a-f0-9]{24}$/.test(jobId) || !['md', 'json', 'docx', 'tar'].includes(ext)) throw Error('unsafe_export_name'); return `${jobId}.${ext}`; };

const mdEsc = s => String(s ?? '').replace(/([\\`*_[\]<>|])/g, '\\$1');
const mdQuote = s => String(s).split('\n').map(l => '> ' + mdEsc(l)).join('\n');

export function toMarkdown(report) {
  const L = [];
  L.push(`# Research report: ${mdEsc(report.objective)}`, '');
  L.push(`- Job: \`${report.job_id}\``, `- Status: ${report.status} (stop reason: ${report.stop_reason})`, `- Generated: ${report.generated_at}`,
    `- Usage: ${report.usage.searches} searches, ${report.usage.pages} pages, ${report.usage.model_calls} model calls, ${report.usage.elapsed_seconds}s`,
    `- Storage: ${report.storage}; citations are exact quotes from saved pages (support is unreviewed)`, '');
  if (report.summary) L.push('## Summary', '', mdEsc(report.summary), '');
  L.push('## Findings', '');
  if (!report.findings.length) L.push('_No finding could be tied to an exact quotation._', '');
  report.findings.forEach((f, i) => {
    L.push(`### ${i + 1}. ${mdEsc(f.claim)}`, '');
    for (const c of f.citations) L.push(mdQuote(c.quote), `> — [${c.source_id}](${c.url}) · chars ${c.locators.codepoint[0]}–${c.locators.codepoint[1]}`, '');
  });
  if (report.contradictions.length) { L.push('## Contradictions', ''); for (const c of report.contradictions) L.push(`- ${mdEsc(c.description)} (${c.source_ids.join(', ')})`); L.push(''); }
  if (report.gaps.length) { L.push('## Gaps', ''); for (const g of report.gaps) L.push(`- ${mdEsc(g)}`); L.push(''); }
  if (report.uncertainty) L.push('## Uncertainty', '', mdEsc(report.uncertainty), '');
  if (report.unsupported.length) { L.push('## Claims dropped (no exact citation)', ''); for (const u of report.unsupported) L.push(`- ${mdEsc(u.claim)}`); L.push(''); }
  if (report.source_quality?.citations) L.push(`Citations to primary sources: ${report.source_quality.by_type.primary} of ${report.source_quality.citations}.`, '');
  L.push('## Sources', '', '| ID | Type | Title | URL | Coverage | Captured |', '|---|---|---|---|---|---|');
  for (const s of report.sources) L.push(`| ${s.source_id} | ${s.source_type?.type || ''} | ${mdEsc(s.title || '').slice(0, 120)} | ${s.url} | ${s.coverage} | ${s.captured_at} |`);
  L.push('');
  if (report.failures.length) { L.push('## Failures', ''); for (const f of report.failures) L.push(`- ${f.stage}: ${mdEsc(f.target || '')} → ${f.status}`); L.push(''); }
  if (report.limitations.length) { L.push('## Limitations', ''); for (const l of report.limitations) L.push(`- ${mdEsc(l)}`); L.push(''); }
  return L.join('\n');
}

export const toJSON = (report, sha) => JSON.stringify({ format: 'research-report/1', report_sha256: sha, report: JSON.parse(canonicalJSON(report)) }, null, 2);

// ---- DOCX (WordprocessingML) -------------------------------------------------------------------------------
const x = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const run = (t, { b, i, sz, color } = {}) => `<w:r><w:rPr>${b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}${sz ? `<w:sz w:val="${sz}"/>` : ''}</w:rPr><w:t xml:space="preserve">${x(t)}</w:t></w:r>`;
const para = (runs, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${runs}</w:p>`;
let linkSeq = 0;
function docBody(report, links) {
  linkSeq = 0; const P = [], link = (url, text) => { const id = 'rIdL' + (++linkSeq); links.push([id, url]); return `<w:hyperlink r:id="${id}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t xml:space="preserve">${x(text)}</w:t></w:r></w:hyperlink>`; };
  P.push(para(run('Research report: ' + report.objective), 'Title'));
  P.push(para(run(`Job ${report.job_id} · ${report.status} · stop reason ${report.stop_reason} · ${report.generated_at}`, { color: '555555', sz: 18 })));
  P.push(para(run(`${report.usage.searches} searches · ${report.usage.pages} pages · ${report.usage.model_calls} model calls · ${report.usage.elapsed_seconds}s · storage ${report.storage}`, { color: '555555', sz: 18 })));
  if (report.summary) { P.push(para(run('Summary'), 'Heading1')); P.push(para(run(report.summary))); }
  P.push(para(run('Findings'), 'Heading1'));
  if (!report.findings.length) P.push(para(run('No finding could be tied to an exact quotation.', { i: true })));
  report.findings.forEach((f, i) => {
    P.push(para(run(`${i + 1}. ${f.claim}`), 'Heading2'));
    for (const c of f.citations) { P.push(para(run('“' + c.quote + '”', { i: true }), 'Quote')); P.push(para(run(`— ${c.source_id} · `, { color: '555555', sz: 18 }) + link(c.url, c.url), 'Quote')); }
  });
  const list = (title, items) => { if (!items.length) return; P.push(para(run(title), 'Heading1')); for (const t of items) P.push(para(run('• ' + t))); };
  list('Contradictions', report.contradictions.map(c => `${c.description} (${c.source_ids.join(', ')})`));
  list('Gaps', report.gaps);
  if (report.uncertainty) { P.push(para(run('Uncertainty'), 'Heading1')); P.push(para(run(report.uncertainty))); }
  list('Claims dropped (no exact citation)', report.unsupported.map(u => u.claim));
  P.push(para(run('Sources'), 'Heading1'));
  const cell = (inner, w) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr><w:p>${inner}</w:p></w:tc>`;
  const rows = [`<w:tr>${cell(run('ID', { b: true }), 700)}${cell(run('Source', { b: true }), 6000)}${cell(run('Coverage', { b: true }), 1300)}${cell(run('Captured', { b: true }), 1700)}</w:tr>`];
  for (const s of report.sources) rows.push(`<w:tr>${cell(run(s.source_id), 700)}${cell((s.title ? run(s.title + ' ') : '') + link(s.url, s.url), 6000)}${cell(run(s.coverage), 1300)}${cell(run(s.captured_at.slice(0, 19).replace('T', ' ')), 1700)}</w:tr>`);
  P.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9700" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="700"/><w:gridCol w:w="6000"/><w:gridCol w:w="1300"/><w:gridCol w:w="1700"/></w:tblGrid>${rows.join('')}</w:tbl>`);
  list('Failures', report.failures.map(f => `${f.stage}: ${f.target || ''} → ${f.status}`));
  list('Limitations', report.limitations);
  return P.join('');
}
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="200"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="1F3864"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/><w:spacing w:after="60"/></w:pPr><w:rPr><w:color w:val="333333"/></w:rPr></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/></w:tblBorders></w:tblPr></w:style></w:styles>`;

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
// Deterministic zip: fixed DOS timestamp (1980-01-01), deflate, no extra fields.
export function zip(files) {
  const locals = [], central = []; let offset = 0;
  for (const [name, content] of files) {
    const nameB = Buffer.from(name, 'utf8'), raw = Buffer.from(content, 'utf8'), data = deflateRawSync(raw, { level: 9 }), crc = crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nameB.length, 26); h.writeUInt16LE(0, 28);
    locals.push(h, nameB, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameB.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameB); offset += 30 + nameB.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
export function toDocx(report) {
  const links = [], body = docBody(report, links);
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${links.map(([id, u]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${x(u)}" TargetMode="External"/>`).join('')}</Relationships>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'],
    ['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x('Research report: ' + report.objective)}</dc:title><dc:creator>personal-research-gateway</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${x(report.generated_at)}</dcterms:created></cp:coreProperties>`],
    ['word/_rels/document.xml.rels', rels],
    ['word/styles.xml', STYLES],
    ['word/document.xml', document],
  ]);
}
