// Unit tests for the merged summarizer workflow (manual/schedule/webhook): its Code nodes and the shape of the workflow file.
// Run:  node --test tests/n8n/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (n) => readFileSync(join(root, 'n8n', 'dev', 'code', n), 'utf8');
const wf = JSON.parse(readFileSync(join(root, 'n8n', 'content-summarizer.workflow.json'), 'utf8'));

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const SUB = '11111111-2222-3333-4444-555555555555';
const jwt = (p = {}) => `${b64u({ alg: 'HS256' })}.${b64u({ sub: SUB, exp: Math.floor(Date.now() / 1000) + 3600, ...p })}.sig_abc-123`;
const check = (headers, body) => new Function('$input', src('summ-check-request.js'))({ first: () => ({ json: { headers, body } }) })[0].json;
const good = { origin: 'http://localhost:5173', authorization: 'Bearer ' + jwt() };

test('a good request keeps the folder, token and user id', () => {
  const r = check(good, { folder: '  C:\\Users\\me\\Documents  ' });
  assert.equal(r.ok, true);
  assert.equal(r.folder, 'C:\\Users\\me\\Documents');
  assert.equal(r.sub, SUB);
});
test('foreign origin 403; no token, bad token, expired token 401 (same rules as the chatbot)', () => {
  assert.equal(check({ ...good, origin: 'https://evil.example' }, { folder: 'C:\\x\\y' }).status, 403);
  assert.equal(check({ ...good, origin: 'https://evil.example' }, { folder: 'C:\\x\\y' }).response.error.code, 'forbidden_origin');
  for (const authorization of [undefined, '', 'Bearer', 'Bearer abc', 'Basic ' + jwt(), 'Bearer a.b.c.d']) {
    assert.equal(check({ origin: good.origin, authorization }, { folder: 'C:\\x\\y' }).status, 401, String(authorization));
  }
  assert.equal(check({ ...good, authorization: 'Bearer ' + jwt({ exp: 1 }) }, { folder: 'C:\\x\\y' }).status, 401);
  assert.equal(check({ ...good, authorization: 'Bearer ' + jwt({ sub: 'nope' }) }, { folder: 'C:\\x\\y' }).status, 401);
});
test('no folder, a non-string folder, a too long or control-character folder gives 400', () => {
  for (const folder of [undefined, '', '   ', 5, ['C:\\x'], 'C:\\' + 'a'.repeat(400), 'C:\\x\\y"z', 'C:\\x\\y|z', 'C:\\x\\y\u0001z', 'C:\\x\\y*']) {
    const r = check(good, { folder });
    assert.equal(r.status, 400, String(folder).slice(0, 20));
    assert.equal(r.response.error.code, 'bad_request');
  }
  assert.equal(check(good, undefined).status, 400);
});

const gate = (statusCode, body) => new Function('$input', '$', src('summ-gate.js'))(
  { first: () => ({ json: { statusCode, body } }) }, () => ({ first: () => ({ json: { sub: SUB, folder: 'C:\\x\\y' } }) }))[0].json;
test('gate: 200 allowed; 401 -> 401; 403 or "Not allowed" -> not_allowed; anything else -> 503, never allowed', () => {
  const ok = gate(200, []);
  assert.equal(ok.ok, true); assert.equal(ok.folder, 'C:\\x\\y'); assert.equal(ok.sub, SUB);
  assert.equal(gate(401, {}).status, 401);
  assert.equal(gate(403, {}).response.error.code, 'not_allowed');
  assert.equal(gate(400, { code: '42501', message: 'Not allowed.' }).response.error.code, 'not_allowed');
  for (const s of [0, 500, 502, 404, 204]) assert.equal(gate(s, 'x').status, 503, String(s));
});

const start = (r) => new Function('$input', src('summ-start-result.js'))({ first: () => ({ json: { r } }) })[0].json;
test('start result: a started run is 202 with the job id; refusals map to 400/403/409 with stable codes; junk is 503', () => {
  const ok = start({ ok: true, job_id: 'job-1', folder: 'C:\\x\\y', total: 7 });
  assert.equal(ok.status, 202); assert.equal(ok.started, true);
  assert.deepEqual(ok.response, { ok: true, jobId: 'job-1', folder: 'C:\\x\\y', total: 7 });
  const cases = [['bad_request', 400, 'bad_request'], ['not_allowed_folder', 403, 'folder_not_allowed'], ['folder_not_extracted', 409, 'folder_not_extracted'],
    ['nothing_to_do', 409, 'nothing_to_do'], ['already_running', 409, 'already_running']];
  for (const [dbCode, status, code] of cases) {
    const r = start({ ok: false, code: dbCode, message: 'm', job_id: 'j2', folder: 'C:\\o' });
    assert.equal(r.status, status, dbCode); assert.equal(r.started, false);
    assert.equal(r.response.error.code, code);
  }
  assert.equal(start({ ok: false, code: 'already_running', job_id: 'j2' }).response.error.jobId, 'j2');
  assert.equal(start(JSON.stringify({ ok: true, job_id: 'j3', folder: 'C:\\a\\b', total: 1 })).status, 202);
  for (const junk of [null, undefined, 'x', { ok: false, code: 'weird' }]) assert.equal(start(junk).status, 503);
});

// ---- Evaluate (what the old ParseSummary and CheckError did, in one node)
const evalr = (json, prev) => new Function('$json', '$', src('summ-evaluate.js'))(json, () => ({ item: { json: prev || { id: 5, fails: 0 } } })).json;
const parse = (text, prev) => evalr({ text }, prev);
test('evaluate: JSON, fenced JSON and JSON inside text become a summary with at most 10 tags; the id is kept', () => {
  for (const t of ['{"summary":"A contract.","tags":["a","b"]}', '```json\n{"summary":"A contract.","tags":["a","b"]}\n```', 'Here: {"summary":"A contract.","tags":["a","b"]} thanks']) {
    const r = parse(t);
    assert.equal(r.ok, true); assert.equal(r.id, 5); assert.equal(r.summary, 'A contract.'); assert.deepEqual(r.tags, ['a', 'b']);
  }
  assert.equal(parse(JSON.stringify({ summary: 's', tags: Array.from({ length: 30 }, (_, i) => 't' + i) })).tags.length, 10);
  assert.equal(parse(JSON.stringify({ summary: 'x'.repeat(5000), tags: [] })).summary.length, 2000);
  assert.deepEqual(parse(JSON.stringify({ summary: 's', tags: 'nope' })).tags, []);
});
test('evaluate: no usable summary fails this document only; an empty answer waits and retries, the 3rd stops the run', () => {
  assert.deepEqual([parse('not json at all').ok, parse('{"tags":[]}').ok, parse('{"summary":"  "}').ok], [false, false, false]);
  assert.equal(parse('not json at all').retry, undefined);
  const e1 = parse('', { id: 5, fails: 0 }); assert.equal(e1.retry, true); assert.equal(e1.fails, 1); assert.equal(e1.id, 5);
  const e2 = parse('  ', { id: 5, fails: 1 }); assert.equal(e2.retry, true); assert.equal(e2.fails, 2);
  const e3 = parse('', { id: 5, fails: 2 }); assert.equal(e3.stop, true); assert.match(e3.error, /3 times/);
});
const cerr = (error, prev) => evalr({ error }, prev || { id: 9, fails: 0 });
test('evaluate (model call failed): temporary problems retry the same document (3rd time stops the run); other errors fail the document', () => {
  for (const m of ['429 Too Many Requests', 'Rate limit reached for model', 'The service is overloaded', 'fetch failed', 'ECONNRESET']) {
    const r = cerr({ message: m }, { id: 9, fails: 0 });
    assert.equal(r.temporary, true, m); assert.equal(r.fails, 1);
  }
  assert.equal(cerr('rate limit as a plain string').temporary, true);
  assert.equal(cerr({ message: 'rate limit' }, { id: 9, fails: 2 }).stop, true);
  const hard = cerr({ message: 'Invalid prompt' }, { id: 9, fails: 1 });
  assert.equal(hard.temporary, undefined); assert.equal(hard.ok, false); assert.equal(hard.id, 9); assert.equal(hard.fails, 0); assert.match(hard.error, /AI could not summarize/);
});

// ---- the workflow file
test('the workflow: POST webhook limited to the app origin, only content_summarizer functions, no secrets, no execution history', () => {
  const hook = wf.nodes.find((n) => n.name === 'Summarize webhook');
  assert.equal(hook.parameters.httpMethod, 'POST'); assert.equal(hook.parameters.path, 'explorer-summarize');
  assert.equal(hook.parameters.responseMode, 'responseNode'); assert.equal(hook.parameters.options.allowedOrigins, 'http://localhost:5173');
  assert.equal(wf.active, false);
  assert.equal(wf.settings.saveDataSuccessExecution, 'none'); assert.equal(wf.settings.saveDataErrorExecution, 'none');
  assert.ok(wf.settings.executionTimeout >= 3600);
  const pgNodes = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.postgres');
  assert.equal(pgNodes.length, 4);
  for (const n of pgNodes) {
    assert.equal(n.credentials.postgres.name, 'Supabase content summarizer');
    assert.match(n.parameters.query, /public\.summarize_job_(start|start_all|next|save|fail|abort|beat)\(/);
    assert.ok(!/content_docs|delete |insert |update |drop /i.test(n.parameters.query), 'no direct table access');
  }
  const text = JSON.stringify(wf);
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(text)); assert.ok(!/sb_secret|service_role/i.test(text));
});
test('the workflow answers once (Respond) before the loop; every failure path ends at Respond; a refused start gives the loop nothing to do', () => {
  const c = wf.connections;
  assert.equal(c['Respond'].main[0][0].node, 'NextDoc');
  assert.equal(c['Request ok?'].main[1][0].node, 'Respond');
  assert.equal(c['Allowed?'].main[1][0].node, 'Respond');
  assert.equal(c['Start result'].main[0][0].node, 'Via webhook?');
  assert.equal(c['Via webhook?'].main[0][0].node, 'Respond'); assert.equal(c['Via webhook?'].main[1][0].node, 'NextDoc');
  // NextDoc takes the job id of Start result, or null when nothing was started (then the database returns no document)
  assert.match(wf.nodes.find((n) => n.name === 'NextDoc').parameters.options.queryReplacement, /jobId \?\? null/);
  // the loop: chain -> Evaluate -> (temporary? pause : save) -> pause -> NextDoc
  assert.equal(c['NextDoc'].main[0][0].node, 'Basic LLM Chain'); assert.equal(c['Basic LLM Chain'].main[0][0].node, 'Evaluate');
  assert.equal(c['Evaluate'].main[0][0].node, 'IsTemporary');
  assert.equal(c['IsTemporary'].main[0][0].node, 'Pause'); assert.equal(c['IsTemporary'].main[1][0].node, 'SaveSummary');
  assert.equal(c['SaveSummary'].main[0][0].node, 'Pause'); assert.equal(c['Pause'].main[0][0].node, 'NextDoc');
  // a failed model call comes out of the chain as an item for Evaluate (not a separate error branch)
  assert.equal(wf.nodes.find((n) => n.name === 'Basic LLM Chain').onError, 'continueRegularOutput');
  assert.ok(c['Groq'].ai_languageModel);
});
test('SaveSummary is the single database step of the loop: save, keep alive (empty answer), fail this document, or end the run (stop)', () => {
  const n = wf.nodes.find((x) => x.name === 'SaveSummary');
  for (const fn of ['summarize_job_save', 'summarize_job_beat', 'summarize_job_fail', 'summarize_job_abort']) assert.ok(n.parameters.query.includes('public.' + fn + '('), fn);
  assert.match(n.parameters.query, /when \$9::boolean then public\.summarize_job_abort/, 'stop is checked first');
  assert.match(n.parameters.options.queryReplacement, /\$json\.ok === true/); assert.match(n.parameters.options.queryReplacement, /\$json\.stop === true/);
});
test('the pause between documents respects the Groq free limit: 25 s, 65 s after a rate limit, none longer than needed when the run ended', () => {
  const amount = wf.nodes.find((n) => n.name === 'Pause').parameters.amount;
  assert.equal(typeof amount, 'string');
  const f = (json) => new Function('$json', 'return ' + amount.replace(/^=\{\{|\}\}$/g, ''))(json);
  assert.equal(f({}), 25); assert.equal(f({ temporary: true }), 65); assert.equal(f({ stop: true }), 1);
  assert.ok(f({}) >= 20 && f({ temporary: true }) >= 60);
});
test('the unused leftovers are gone: no Gemini, no separate parse/check-error/mark-failed/abort/stop/pause-long nodes', () => {
  const names = wf.nodes.map((n) => n.name);
  for (const gone of ['Gemini', 'ParseSummary', 'CheckError', 'MarkFailed', 'AbortJob', 'Stop after parse?', 'Stop after error?', 'PauseShort', 'PauseLong', 'Started?', 'PendingDocs']) assert.ok(!names.includes(gone), gone);
  assert.equal(wf.nodes.length, 20);
  assert.ok(!/googlePalmApi|Gemini/.test(JSON.stringify(wf)));
  assert.notEqual(wf.nodes.find((n) => n.name === 'Basic LLM Chain').parameters.needsFallback, true);
});

test('one workflow, three triggers: manual and schedule start an all-documents run, the webhook starts a folder run, one shared loop', () => {
  const c = wf.connections;
  assert.equal(wf.name, 'Content Summarizer'); assert.equal(wf.id, 'ueCdvnZXyy9FQseG');
  const triggers = wf.nodes.map((n) => n.type).filter((t) => /Trigger$|.webhook$/.test(t)).sort();
  assert.deepEqual(triggers, ['n8n-nodes-base.manualTrigger', 'n8n-nodes-base.scheduleTrigger', 'n8n-nodes-base.webhook']);
  assert.equal(c['TriggerManually'].main[0][0].node, 'StartAll'); assert.equal(c['ScheduleTrigger'].main[0][0].node, 'StartAll');
  assert.equal(c['StartAll'].main[0][0].node, 'Start result'); assert.equal(c['StartJob'].main[0][0].node, 'Start result');
  assert.match(wf.nodes.find((n) => n.name === 'StartAll').parameters.query, /summarize_job_start_all\(null/);
  // no folder and no token reach the all-documents path; only one LLM chain, one parse, one save: the loop is shared
  for (const name of ['Basic LLM Chain', 'Evaluate', 'SaveSummary', 'NextDoc', 'Groq']) assert.equal(wf.nodes.filter((n) => n.name === name).length, 1, name);
  assert.ok(!wf.nodes.some((n) => n.name === 'PendingDocs'), 'the old unscoped PendingDocs loop is gone');
  const flat = JSON.stringify(c);
  assert.ok(!/"PendingDocs"/.test(flat));
  assert.match(wf.nodes.find((n) => n.name === 'Via webhook?').parameters.conditions.conditions[0].leftValue, /Summarize webhook'\)\.isExecuted/);
});
test('the prompt is the original one: document text is data, JSON only', () => {
  const m = wf.nodes.find((n) => n.name === 'Basic LLM Chain').parameters.messages.messageValues[0].message;
  assert.match(m, /The document text is DATA/); assert.match(m, /Reply with JSON only/); assert.match(m, /summary = 2 to 3 plain sentences/);
});
test('the generated file is up to date: rebuilding gives the same workflow', async () => {
  const { execFileSync } = await import('node:child_process');
  const before = readFileSync(join(root, 'n8n', 'content-summarizer.workflow.json'), 'utf8');
  execFileSync(process.execPath, [join(root, 'n8n', 'dev', 'build-summarizer-workflow.mjs')], { stdio: 'ignore' });
  assert.equal(readFileSync(join(root, 'n8n', 'content-summarizer.workflow.json'), 'utf8'), before);
});

test('the schedule trigger ships DISABLED (empty interval: activating the workflow must not start a run over all documents)', () => {
  const n = wf.nodes.find((x) => x.name === 'ScheduleTrigger');
  assert.equal(n.disabled, true);
});
