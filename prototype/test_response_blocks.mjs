#!/usr/bin/env node
/**
 * Offline test: every Anthropic call site reads the answer by block TYPE and sends a request the
 * 5.5 models accept. Regression for 2026-12-18 — Opus 5.5 returns a thinking block first, the code
 * read content[0].text, and valid JSON was reported as parse_failed.
 *
 * fetch is stubbed; nothing leaves the machine. Usage: node prototype/test_response_blocks.mjs
 */
import {
  submitBreakdownBatch, fetchBatchResults, submitTestCaseBatch, fetchTestCaseResults,
  submitPlanRankingBatch, fetchPlanRankingResults, resolveDependencyCycle, distillCategory,
  DISTILL_CATEGORIES,
} from '../src/anthropic_client.js';
import { messageText } from '../src/anthropic_models.js';

let pass = 0, fail = 0;
function check(name, cond, got) {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.error(`  XX  ${name}${got === undefined ? '' : ` — got ${JSON.stringify(got)}`}`); }
}

let reply = null, sent = null;
globalThis.fetch = async (_url, init) => {
  sent = init?.body ? JSON.parse(init.body) : null;
  return { ok: true, status: 200, text: async () => reply, json: async () => JSON.parse(reply) };
};

const usage = { input_tokens: 10, output_tokens: 20 };
const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
const msg = (text, stop_reason = 'end_turn') => ({
  model: 'claude-opus-5-5', stop_reason, usage,
  content: text === null ? [thinking] : [thinking, { type: 'text', text }],
});
const row = (id, message) => JSON.stringify({ custom_id: id, result: { type: 'succeeded', message } });
const KEY = 'test-key';

console.log('messageText:');
check('skips a leading thinking block', messageText(msg('{"a":1}')) === '{"a":1}');
check('still reads a text-only message', messageText({ content: [{ type: 'text', text: 'x' }] }) === 'x');
check('thinking only / no content → empty string', messageText(msg(null)) === '' && messageText(null) === '' && messageText({}) === '');

console.log('\nbreakdown:');
reply = row('j', msg(JSON.stringify({ features: [{ name: 'A' }] })));
let r = await fetchBatchResults('https://x', 'j', KEY);
check('thinking-first result parses', r.breakdown?.features?.[0]?.name === 'A', r);
reply = row('j', msg('{"features":[{"name":"A"},{"name":"B"},{"na', 'max_tokens'));
r = await fetchBatchResults('https://x', 'j', KEY);
check('truncated result is still salvaged', r.truncated === true && r.breakdown?.features?.length === 2, r);
reply = row('j', msg(null, 'max_tokens'));
r = await fetchBatchResults('https://x', 'j', KEY);
check('cap spent on thinking → truncated (not parse_failed), usage kept', r.error === 'truncated' && !!r.usage, r);

console.log('\ntest cases / plan ranking:');
reply = row('0', msg('not json'));
r = await fetchTestCaseResults('https://x', [{ idx: 0, name: 'S', acceptance_criteria: ['ac'] }], KEY);
check('invalid JSON still reports parse_failed', r.perStory?.[0]?.error === 'parse_failed', r);
reply = row('0', msg(JSON.stringify({ test_cases: [{ title: 't', type: 'happy-path', given: ['g'], when: ['w'], then: ['t'], expected_result: 'e', ac_trace: [{ kind: 'ac', ac_index: 0, ac_text: 'ac' }] }] })));
r = await fetchTestCaseResults('https://x', [{ idx: 0, name: 'S', acceptance_criteria: ['ac'] }], KEY);
check('thinking-first test-case result parses into a case', r.perStory?.[0]?.result?.test_cases?.length === 1, r);
reply = row('p', msg(JSON.stringify({ ranking: [{ feature_id: 'u1' }] })));
r = await fetchPlanRankingResults('https://x', 'p', KEY);
check('thinking-first ranking parses', r.ranking?.[0]?.feature_id === 'u1', r);

console.log('\nbatch requests:');
reply = JSON.stringify({ id: 'b1', processing_status: 'in_progress' });
const params = () => sent?.requests?.[0]?.params || {};
const batchShape = () => params().model === 'claude-opus-5-5' && params().output_config?.effort === 'medium'
  && params().output_config?.format?.type === 'json_schema' && params().thinking === undefined;
await submitBreakdownBatch({ pageTitle: 'T', pageContent: 'x'.repeat(80), customId: 'j', apiKeyOverride: KEY });
check('breakdown: Opus 5.5 + explicit effort + schema, no thinking field', batchShape(), params().output_config?.effort);
await submitTestCaseBatch({ stories: [{ name: 'S', acceptance_criteria: ['ac'] }], apiKey: KEY });
check('test cases: same shape', batchShape(), params().output_config?.effort);
await submitPlanRankingBatch({ rows: [{ feature_id: 'u1', name: 'A' }], globals: {}, customId: 'p', apiKey: KEY });
check('plan ranking: same shape, cap leaves room for thinking', batchShape() && params().max_tokens > 16000, params().max_tokens);

console.log('\nsync calls (25s resolver limit):');
const syncShape = () => sent?.model === 'claude-sonnet-5-5' && JSON.stringify(sent?.thinking) === '{"type":"between_tools"}';
reply = JSON.stringify(msg(JSON.stringify({ cut_from: 'A', cut_to: 'B', uncertain: false, reason: 'r' })));
r = await resolveDependencyCycle({ cyclePath: ['A', 'B'], features: [], apiKey: KEY });
check('cycle repair: parses', r.cut_from === 'A' && r.cut_to === 'B', r);
check('cycle repair: Sonnet 5.5 with thinking off', syncShape(), sent?.thinking);
reply = JSON.stringify(msg('Domain: billing.'));
r = await distillCategory({ text: 'some text', category: DISTILL_CATEGORIES[0], apiKey: KEY });
check('distill: reads the text block', r.section === 'Domain: billing.', r);
check('distill: Sonnet 5.5 with thinking off', syncShape(), sent?.thinking);
await distillCategory({ text: 'some text', category: DISTILL_CATEGORIES[0], apiKey: KEY, model: 'claude-haiku-4-5' });
check('other models never get between_tools (they 400 on it)', sent?.model === 'claude-haiku-4-5' && !('thinking' in sent));

console.log('\nrefusals (HTTP 200 with partial text):');
reply = JSON.stringify(msg('Domain: bil', 'refusal'));
r = await distillCategory({ text: 'some text', category: DISTILL_CATEGORIES[0], apiKey: KEY });
check('distill: refused, partial text is not saved as a section', r.error === 'refused' && r.section === undefined, r);
reply = row('p', msg('{"ranking":[', 'refusal'));
r = await fetchPlanRankingResults('https://x', 'p', KEY);
check('plan ranking: refused, not parse_failed', r.error === 'refused', r);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
