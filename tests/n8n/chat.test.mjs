// Unit tests for the Explorer chatbot's Code nodes and the shape of its workflow JSON.
// Run:  node --test tests/n8n/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (n) => readFileSync(join(root, 'n8n', 'dev', 'code', n), 'utf8');
const checkSrc = src('chat-check-request.js');
const gateSrc = src('chat-gate.js');
const workflow = JSON.parse(readFileSync(join(root, 'n8n', 'explorer-chatbot.workflow.json'), 'utf8'));

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const SUB = '11111111-2222-3333-4444-555555555555';
const jwt = (p = {}) => `${b64u({ alg: 'HS256' })}.${b64u({ sub: SUB, exp: Math.floor(Date.now() / 1000) + 3600, ...p })}.sig_abc-123`;
const check = (headers, body) => new Function('$input', checkSrc)({ first: () => ({ json: { headers, body } }) })[0].json;
const good = { origin: 'http://localhost:5173', authorization: 'Bearer ' + jwt() };

test('a good request passes and keeps the sub, message and a given session id', () => {
  const r = check(good, { message: '  biggest files?  ', sessionId: 'session-abc-12345' });
  assert.equal(r.ok, true);
  assert.equal(r.sub, SUB);
  assert.equal(r.message, 'biggest files?');
  assert.equal(r.sessionId, 'session-abc-12345');
});
test('a missing session id (or a bad one) gets a new valid one', () => {
  for (const sid of [undefined, '', 'x', 'bad id with spaces!!', 5]) {
    const r = check(good, { message: 'hi', sessionId: sid });
    assert.equal(r.ok, true);
    assert.match(r.sessionId, /^[A-Za-z0-9_-]{8,64}$/);
  }
});
test('no origin header (curl) is accepted, a foreign origin is refused with 403', () => {
  assert.equal(check({ authorization: good.authorization }, { message: 'hi' }).ok, true);
  const r = check({ ...good, origin: 'https://evil.example' }, { message: 'hi' });
  assert.equal(r.status, 403);
  assert.equal(r.response.error.code, 'forbidden_origin');
});
test('no token, a malformed token or a non-bearer header gives 401', () => {
  for (const authorization of [undefined, '', 'Bearer', 'Bearer abc', 'Basic ' + jwt(), 'Bearer a.b', 'Bearer a.b.c.d']) {
    const r = check({ origin: good.origin, authorization }, { message: 'hi' });
    assert.equal(r.status, 401, String(authorization));
    assert.equal(r.response.ok, false);
    assert.equal(r.response.error.code, 'unauthorized');
  }
});
test('an expired token, or one without a valid sub, gives 401', () => {
  assert.equal(check({ ...good, authorization: 'Bearer ' + jwt({ exp: 1 }) }, { message: 'hi' }).status, 401);
  assert.equal(check({ ...good, authorization: 'Bearer ' + jwt({ sub: 'not-a-uuid' }) }, { message: 'hi' }).status, 401);
});
test('an empty, missing or too long message gives 400', () => {
  for (const message of [undefined, '', '   ', 7, 'x'.repeat(2001)]) assert.equal(check(good, { message }).status, 400);
  assert.equal(check(good, undefined).status, 400);
  assert.equal(check(good, { message: 'x'.repeat(2000) }).ok, true);
});

// ---- the gate
function makeGate() {
  const store = {};
  return (statusCode, body, sub = SUB, nowMs) => {
    const realNow = Date.now;
    if (nowMs) Date.now = () => nowMs;
    try {
      const $ = () => ({ first: () => ({ json: { sub, message: 'hi', sessionId: 'sess-12345678' } }) });
      return new Function('$input', '$', '$getWorkflowStaticData', gateSrc)(
        { first: () => ({ json: { statusCode, body } }) }, $, () => store)[0].json;
    } finally { Date.now = realNow; }
  };
}
test('Supabase 200 lets the user in; the memory key contains the user id', () => {
  const r = makeGate()(200, []);
  assert.equal(r.ok, true);
  assert.equal(r.memoryKey, SUB + ':sess-12345678');
});
test('Supabase 401 -> 401, 403 or "Not allowed" -> 403, anything else -> 503 (never allowed)', () => {
  const g = makeGate();
  assert.equal(g(401, { message: 'JWT expired' }).status, 401);
  assert.equal(g(403, {}).status, 403);
  const na = g(400, { code: '42501', message: 'Not allowed.' });
  assert.equal(na.status, 403);
  assert.equal(na.response.error.code, 'not_allowed');
  for (const s of [0, 500, 502, 504, 404, 204]) assert.equal(g(s, 'x').status, 503, String(s));
});
test('13th question within a minute -> 429 with retryAfterSeconds; another user is unaffected; it resets after a minute', () => {
  const g = makeGate(); const t0 = 1_800_000_000_000;
  for (let i = 0; i < 12; i++) assert.equal(g(200, [], SUB, t0 + i * 1000).ok, true);
  const r = g(200, [], SUB, t0 + 13000);
  assert.equal(r.status, 429);
  assert.equal(r.response.error.code, 'rate_limited');
  assert.ok(r.response.error.retryAfterSeconds >= 1 && r.response.error.retryAfterSeconds <= 60);
  assert.equal(g(200, [], '99999999-2222-3333-4444-555555555555', t0 + 13000).ok, true);
  assert.equal(g(200, [], SUB, t0 + 61000).ok, true);
});
test('200 questions a day is the limit', () => {
  const g = makeGate(); const t0 = 1_800_000_000_000;
  for (let i = 0; i < 200; i++) assert.equal(g(200, [], SUB, t0 + i * 61000).ok, true, 'q' + i);
  assert.equal(g(200, [], SUB, t0 + 200 * 61000).status, 429);
});

// ---- the failure builder
const failSrc = src('chat-failure.js');
const fail = (item) => new Function('$input', failSrc)({ first: () => ({ json: item }), all: () => [{ json: item }] })[0].json;
test('a Groq rate limit becomes 503 busy with retryAfterSeconds; other failures stay 503 unavailable', () => {
  const busy = fail({ error: { message: 'Rate limit reached for model x on tokens per minute (TPM): Limit 8000. Please try again in 7.5s. Need more tokens?' } });
  assert.equal(busy.status, 503);
  assert.equal(busy.response.error.code, 'busy');
  assert.equal(busy.response.error.retryAfterSeconds, 8);
  assert.equal(fail({ error: { message: 'try again in 900ms, rate limit' } }).response.error.retryAfterSeconds, 1);
  assert.equal(fail({ error: 'The service is receiving too many requests from you', detail: ['x', 'try again in 14.6s'] }).response.error.retryAfterSeconds, 15);
  assert.equal(fail({ error: { message: 'Rate limit reached' } }).response.error.retryAfterSeconds, 20);
  const other = fail({ error: { message: 'connection refused' } });
  assert.equal(other.status, 503);
  assert.equal(other.response.error.code, 'unavailable');
  assert.equal(other.response.error.retryAfterSeconds, undefined);
});

// ---- the answer builder
const ansSrc = src('chat-answer.js');
const answer = (output) => new Function('$input', '$', ansSrc)(
  { first: () => ({ json: { output } }) }, () => ({ first: () => ({ json: { sessionId: 'sess-12345678' } }) }))[0].json;
test('a real answer is 200 with the session id; an empty or blank one is 503 unavailable', () => {
  const ok = answer('You have 3 files.');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.response, { ok: true, output: 'You have 3 files.', sessionId: 'sess-12345678' });
  for (const blank of ['', '   \n', undefined, null]) {
    const r = answer(blank);
    assert.equal(r.status, 503);
    assert.equal(r.response.ok, false);
    assert.equal(r.response.error.code, 'unavailable');
    assert.equal(r.response.sessionId, undefined);
  }
});

// ---- the agent rules
test('the system message has the accuracy rules (counts via IndexInfo, installer category, sizes unchanged, system folders)', () => {
  const m = workflow.nodes.find((n) => n.name === 'ExplorerAgent').parameters.options.systemMessage;
  for (const k of ['IndexInfo and answer with files_listed', 'category=installer', 'Quote a tool', 'no files inside system folders', 'Never tell the user to run a command', 'Never add an approximation', 'State only the scope', 'never say they are safe to delete', 'never suggest a command-line tool'])
    assert.ok(m.includes(k), k);
});

// ---- the workflow file
test('the workflow has the secure entry, memory, only read-only tools and no secrets', () => {
  const names = workflow.nodes.map((n) => n.name);
  for (const n of ['Chat webhook', 'Check request', 'Verify user', 'Gate', 'Chat memory', 'Respond', 'SearchContents', 'ContentInfo', 'ExplorerAgent'])
    assert.ok(names.includes(n), n);
  assert.ok(!workflow.nodes.some((n) => n.type.includes('chatTrigger')), 'the open chat trigger is gone');
  const hook = workflow.nodes.find((n) => n.name === 'Chat webhook');
  assert.equal(hook.parameters.httpMethod, 'POST');
  assert.equal(hook.parameters.responseMode, 'responseNode');
  assert.equal(hook.parameters.options.allowedOrigins, 'http://localhost:5173');
  assert.equal(workflow.active, false);
  const tools = workflow.nodes.filter((n) => n.type === 'n8n-nodes-base.postgresTool');
  assert.equal(tools.length, 6);
  for (const t of tools) {
    assert.equal(t.credentials.postgres.name, 'Supabase explorer_reader');
    assert.match(t.parameters.query, /^select \* from public\.(find_files|space_usage|unused_files|index_info|search_contents|content_info)\(/);
  }
  const text = JSON.stringify(workflow);
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(text), 'no token or key in the file');
  assert.ok(!/sb_secret|service_role/i.test(text));
  assert.equal(workflow.connections['Allowed?'].main[0][0].node, 'ExplorerAgent');
  assert.ok(workflow.connections['Chat memory'].ai_memory);
});
