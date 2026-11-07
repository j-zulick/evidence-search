import { z } from 'zod';
const question = z.string().trim().min(1).max(4000);
const id = prefix => z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{32}$`));
export const schemas = {
  analyze_page: z.object({ url: z.string().min(1).max(4096), question, render:z.boolean().default(false), intent: z.enum(['answer', 'summary', 'extract']).default('answer'), refresh: z.boolean().default(false), max_reply_tokens: z.number().int().min(128).max(2000).default(1000) }).strict(),
  ask_saved_page: z.object({ page_id: id('page'), question, max_reply_tokens: z.number().int().min(128).max(2000).default(1000) }).strict(),
  read_evidence: z.object({ analysis_id: id('analysis'), evidence_id: z.string().regex(/^e[1-8]$/), max_chars: z.number().int().min(100).max(3000).default(1500) }).strict(),
};
export const workerSchema = z.object({
  status: z.enum(['ok', 'partial', 'not_found']),
  answer: z.string().max(6000),
  evidence: z.array(z.object({ paragraph_id: z.string().regex(/^p[1-9]\d*$/), excerpt: z.string().min(1).max(600) }).strict()).max(8),
  limitations: z.array(z.string().max(300)).max(8),
}).strict();
export const workerJSONSchema = z.toJSONSchema(workerSchema, { target: 'draft-7' });
