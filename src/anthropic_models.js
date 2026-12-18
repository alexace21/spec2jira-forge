/**
 * Model ids, prices and response reading — the parts of the Anthropic contract that change
 * when we change model. Pure (no I/O, no @forge imports), so planner.js and the offline tests
 * can import it without a cycle through anthropic_client.js.
 */

// PRIMARY runs on the async Batches API (breakdown / test cases / plan ranking).
// FALLBACK runs the small SYNC calls inside the 25s resolver limit (distill / cycle repair).
export const MODEL_PRIMARY = 'claude-opus-5-5';
export const MODEL_FALLBACK = 'claude-sonnet-5-5';

// Standard (sync) USD per MTok; cache_write = the 5-minute TTL. Batches = 50% of every bucket.
// Superseded models stay listed: breakdown and plan jobs record their model, so one submitted
// before a model change is still priced by the model that ran it.
const PRICING = [
  ['claude-opus-5-5', { input: 4.0, cache_write: 5.0, cache_read: 0.2, output: 20.0 }],
  ['claude-sonnet-5-5', { input: 2.0, cache_write: 2.5, cache_read: 0.1, output: 10.0 }],
  ['claude-sonnet-4-6', { input: 3.0, cache_write: 3.75, cache_read: 0.3, output: 15.0 }],
  ['claude-haiku-4-5', { input: 1.0, cache_write: 1.25, cache_read: 0.1, output: 5.0 }],
];

/**
 * Prices for a model id (dated snapshots match by prefix). An unlisted model gets the PRIMARY
 * rates — the most expensive row — so a forgotten entry over-states a cost, never under-states it.
 */
export function ratesFor(model) {
  const hit = PRICING.find(([id]) => String(model || '').startsWith(id));
  return (hit || PRICING[0])[1];
}

// Explicit on every Batches call: the default differs per model (Opus 5.5 = medium, Sonnet 5.5 = high).
export const BATCH_EFFORT = 'medium';

/**
 * Request fields that turn thinking off for the small sync calls: their max_tokens is sized for
 * the answer alone and they must finish inside the 25s resolver limit. `between_tools` is the
 * Sonnet 5.5 off-switch ('disabled' is a 400 there) and every other model rejects it.
 */
export function noThinkingParams(model) {
  return String(model || '').startsWith('claude-sonnet-5-5') ? { thinking: { type: 'between_tools' } } : {};
}

/**
 * The answer text of a Messages API response.
 *
 * ⚠ NEVER read content[0]: the 5.5 models think by default, so content is usually
 * [{type:'thinking', thinking:''}, {type:'text', text:'{…}'}] and content[0].text is undefined.
 * That surfaced as parse_failed on perfectly valid JSON (2026-12-18). Select by block type.
 */
export function messageText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  return blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}
