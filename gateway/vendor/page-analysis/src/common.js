import { createHash } from 'node:crypto';
export class ToolError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export const fail = (code, message) => { throw new ToolError(code, message); };
export const hash = value => createHash('sha256').update(value).digest('hex');
export function publicError(error) {
  if (error instanceof ToolError) return { status: error.code, message: error.message };
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return { status: 'cancelled_or_timeout', message: 'Request cancelled or deadline exceeded.' };
  return { status: 'internal_error', message: 'Operation failed. No provider response or credentials are included in this error.' };
}
export function boundedJSON(value, limit = 8192) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > limit) fail('reply_too_large', 'Result exceeds the reply limit. Request a narrower answer.');
  return text;
}
export async function readBounded(response, maxBytes) {
  const chunks = []; let size = 0;
  if (!response.body) fail('empty_response', 'Response has no body.');
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) fail('response_too_large', 'Response exceeds the configured size limit.');
      chunks.push(chunk);
    }
  } catch (e) { await response.body.cancel?.().catch(() => {}); throw e; }
  return Buffer.concat(chunks).toString('utf8');
}
