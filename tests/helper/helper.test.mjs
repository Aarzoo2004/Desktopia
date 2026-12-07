// Tests for helper/lib.mjs (the Explorer helper): validation, progress parsing, one-job-at-a-time, cancel, and the web service itself.
// Run:  node --test tests/helper/helper.test.mjs        (no real script, disk or Supabase is touched: spawn and fetch are faked)
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import {
  validateFolder, planExtract, parseBearer, applyIndexLine, applyExtractLine,
  createJobManager, createSupabaseChecks, createApp,
} from '../../helper/lib.mjs';

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const SUB = '11111111-2222-3333-4444-555555555555';
const jwt = (p = {}) => `${b64u({ alg: 'HS256' })}.${b64u({ sub: SUB, exp: Math.floor(Date.now() / 1000) + 3600, ...p })}.sig_abc-123`;

// ---- validation
test('folder validation: a normal folder passes (slashes and a trailing slash are normalised)', () => {
  assert.deepEqual(validateFolder('c:/Users/me/Documents/'), { ok: true, folder: 'c:\\Users\\me\\Documents' });
  assert.equal(validateFolder('  D:\\Work\\Contracts ').folder, 'D:\\Work\\Contracts');
});
test('folder validation: drives, relative, network, .., odd characters and non-strings are 400; system folders are 403', () => {
  for (const f of [undefined, 5, '', '   ', 'D:', 'D:\\', 'relative\\path', '\\\\server\\share\\x', 'C:\\a\\..\\b', 'C:\\a\\.\\b', 'C:\\a"b', 'C:\\a|b', 'C:\\a*', 'C:\\a\u0001', 'C:\\' + 'x'.repeat(400)]) {
    const r = validateFolder(f); assert.equal(r.ok, undefined, String(f)); assert.equal(r.status, 400, String(f));
  }
  for (const f of ['C:\\Windows', 'c:\\windows\\system32', 'C:\\Program Files\\x', 'C:\\Program Files (x86)\\y', 'C:\\ProgramData\\z', 'C:\\$Recycle.Bin\\q', 'C:\\Users\\me\\AppData\\Local', 'D:\\apps\\appdata']) {
    const r = validateFolder(f); assert.equal(r.status, 403, f); assert.equal(r.body.error.code, 'folder_not_allowed');
  }
});
test('extract plan: add a new folder; reuse an exact or a covering list entry; refuse a folder that contains a listed one', () => {
  const listed = [{ path: 'C:\\Users\\me\\Documents', words: 1500 }];
  assert.deepEqual(planExtract(listed, 'D:\\New'), { add: true, use: 'D:\\New' });
  assert.deepEqual(planExtract(listed, 'c:\\users\\ME\\documents'), { add: false, use: 'C:\\Users\\me\\Documents' });
  assert.deepEqual(planExtract(listed, 'C:\\Users\\me\\Documents\\Work'), { add: false, use: 'C:\\Users\\me\\Documents', coveredBy: 'C:\\Users\\me\\Documents' });
  assert.equal(planExtract(listed, 'C:\\Users\\me').error.status, 409);
  assert.equal(planExtract(listed, 'C:\\Users\\me\\Documents2').add, true, 'a sibling that only shares a name prefix is not covered');
  assert.deepEqual(planExtract([], 'C:\\a\\b'), { add: true, use: 'C:\\a\\b' });
});
test('bearer: shape, sub and expiry (same rules as the n8n workflows)', () => {
  assert.equal(parseBearer({ authorization: 'Bearer ' + jwt() }).ok, true);
  for (const a of [undefined, '', 'Bearer', 'Bearer x', 'Basic ' + jwt(), 'Bearer a.b.c.d']) assert.equal(parseBearer({ authorization: a }).status, 401, String(a));
  assert.equal(parseBearer({ authorization: 'Bearer ' + jwt({ exp: 1 }) }).status, 401);
  assert.equal(parseBearer({ authorization: 'Bearer ' + jwt({ sub: 'x' }) }).status, 401);
});

// ---- progress parsing
test('index output becomes phases and a percent that only goes up', () => {
  const job = { drives: ['C:', 'D:'], log: [] };
  const seen = [];
  const lines = ['Scanning C:, D: ...', 'Scan complete. Catalog: 464,468 files listed, 516,900 skipped as noise, 17,895 folder totals.', 'Supabase: https://x.supabase.co',
    'C: : uploading (1 files, 2 folders) ...', 'C: : index replaced (464468 files, 17895 folders) in 80 s', 'D: : uploading (1 files, 2 folders) ...',
    'D: : index replaced (181689 files, 5689 folders) in 30 s', 'Done: the Explorer index is up to date.'];
  for (const line of lines) { applyIndexLine(job, line); seen.push([job.phase, job.percent]); }
  assert.deepEqual(seen[0], ['scanning', 5]); assert.equal(seen[1][0], 'scanned'); assert.equal(seen[1][1], 50);
  assert.equal(seen[4][1], 75); assert.equal(seen[6][1], 99); assert.equal(seen[7][1], 100);
  const pcts = seen.map((s) => s[1]); assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b));
  applyIndexLine(job, 'WARNING: Not running as Administrator: the scan will use the slower folder walk.');
  assert.match(job.warning, /administrator/);
});
test('content extraction output becomes counts and a percent', () => {
  const job = { log: [] };
  applyExtractLine(job, 'Content index '); assert.equal(job.phase, 'starting');
  applyExtractLine(job, 'C:\\Docs : reading documents (first 1500 words each) ...'); assert.equal(job.phase, 'reading');
  applyExtractLine(job, 'C:\\Docs : 485 documents (402 with text, 18 skipped, 1 unreadable)');
  assert.deepEqual(job.counts, { documents: 485, withText: 402, skipped: 18, unreadable: 1 }); assert.equal(job.percent, 40);
  applyExtractLine(job, '    100 documents sent ...'); assert.equal(job.phase, 'uploading'); assert.ok(job.percent > 40 && job.percent < 95);
  applyExtractLine(job, '    485 documents sent ...'); assert.equal(job.percent, 95);
  applyExtractLine(job, 'C:\\Docs : done (485 documents stored, 2 removed because they left the PC)'); assert.equal(job.counts.stored, 485); assert.equal(job.counts.removed, 2);
  applyExtractLine(job, 'Done. Documents marked "pending" are waiting for the summarizer workflow in n8n.'); assert.equal(job.percent, 100);
});

// ---- job manager with a fake script process
function fakeSpawn() {
  const calls = [];
  const spawn = (exe, args) => {
    const cp = new EventEmitter(); cp.stdout = new EventEmitter(); cp.stderr = new EventEmitter(); cp.pid = 1000 + calls.length;
    calls.push({ exe, args, cp }); return cp;
  };
  return { spawn, calls };
}
const tick = () => new Promise((r) => setImmediate(r));
const repo = 'D:\\Projects\\DiskScan';

test('an index job runs the fixed script with the drive list only, reports progress and ends done', async () => {
  const f = fakeSpawn(); const jm = createJobManager({ repo, spawn: f.spawn, kill: () => {} });
  const r = jm.startIndex(['C:', 'D:']);
  assert.equal(r.status, 202); assert.equal(r.body.job.kind, 'index'); assert.equal(r.body.job.state, 'running');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repo, 'guide', 'scripts', 'Index-Explorer.ps1'), '-Drives', 'C:,D:']);
  f.calls[0].cp.stdout.emit('data', Buffer.from('Scanning C:, D: ...\nScan complete. Catalog: 10 files listed, 1 skipped as noise, 2 folder totals.\n'));
  await tick();
  assert.equal(jm.status().job.phase, 'scanned'); assert.equal(jm.status().running, true);
  f.calls[0].cp.stdout.emit('data', Buffer.from('C: : index replaced (10 files, 2 folders) in 1 s\nD: : index replaced (5 files, 1 folders) in 1 s\nDone: the Explorer index is up to date.\n'));
  f.calls[0].cp.emit('close', 0); await tick();
  const s = jm.status(); assert.equal(s.running, false); assert.equal(s.job.state, 'done'); assert.equal(s.job.percent, 100); assert.ok(s.job.finishedAt);
});
test('only one job at a time: a second start is already_running with the job id; after it ends a new one can start', async () => {
  const f = fakeSpawn(); const jm = createJobManager({ repo, spawn: f.spawn, kill: () => {} });
  const first = jm.startIndex(['C:']);
  const second = jm.startExtract('D:\\x\\y', { add: true, use: 'D:\\x\\y' });
  assert.equal(second.status, 409); assert.equal(second.body.error.code, 'already_running'); assert.equal(second.body.error.jobId, first.body.job.id);
  f.calls[0].cp.emit('close', 0); await tick();
  assert.equal(jm.startIndex(['D:']).status, 202);
});
test('a failing script ends failed with the reason and the exit code; stderr lines become lastError', async () => {
  const f = fakeSpawn(); const jm = createJobManager({ repo, spawn: f.spawn, kill: () => {} });
  jm.startIndex(['C:']);
  f.calls[0].cp.stderr.emit('data', Buffer.from('The scanner is not built yet. Run scripts\\Publish-DiskScan.ps1 first.\n'));
  f.calls[0].cp.emit('close', 1); await tick();
  const s = jm.status().job; assert.equal(s.state, 'failed'); assert.equal(s.exitCode, 1); assert.match(s.lastError, /not built/);
  assert.ok(s.log.some((l) => l.startsWith('! ')));
});
test('a script that cannot start fails the job instead of crashing the helper', async () => {
  const jm = createJobManager({ repo, spawn: () => { throw new Error('ENOENT'); }, kill: () => {} });
  jm.startIndex(['C:']); await tick(); await tick();
  assert.equal(jm.status().job.state, 'failed'); assert.match(jm.status().job.lastError, /Could not start/);
});
test('cancel kills the process tree and the job ends cancelled; cancel with nothing running is a harmless no', async () => {
  const f = fakeSpawn(); const killed = []; const jm = createJobManager({ repo, spawn: f.spawn, kill: (pid) => killed.push(pid) });
  assert.deepEqual(jm.cancel().body, { ok: true, wasRunning: false });
  jm.startIndex(['C:']);
  assert.deepEqual(jm.cancel().body, { ok: true, wasRunning: true }); assert.deepEqual(killed, [f.calls[0].cp.pid]);
  f.calls[0].cp.emit('close', 1); await tick();
  assert.equal(jm.status().job.state, 'cancelled'); assert.equal(jm.status().running, false);
});
test('extract: a new folder runs Add-ContentFolder then Index-Content; a listed folder only Index-Content; a failed first step stops the rest', async () => {
  const f = fakeSpawn(); const jm = createJobManager({ repo, spawn: f.spawn, kill: () => {} });
  jm.startExtract('D:\\New', { add: true, use: 'D:\\New' });
  assert.deepEqual(f.calls[0].args.slice(3), ['-File', join(repo, 'guide', 'scripts', 'Add-ContentFolder.ps1'), '-Folder', 'D:\\New']);
  f.calls[0].cp.emit('close', 2); await tick(); await tick();
  assert.equal(f.calls.length, 1, 'no second step after a failed first step'); assert.equal(jm.status().job.state, 'failed');
  jm.startExtract('C:\\Docs\\Work', { add: false, use: 'C:\\Docs', coveredBy: 'C:\\Docs' });
  assert.deepEqual(f.calls[1].args.slice(3), ['-File', join(repo, 'guide', 'scripts', 'Index-Content.ps1'), '-Folder', 'C:\\Docs']);
  f.calls[1].cp.emit('close', 0); await tick(); assert.equal(jm.status().job.state, 'done');
  jm.startExtract('D:\\New2', { add: true, use: 'D:\\New2' });
  f.calls[2].cp.emit('close', 0); await tick(); await tick();
  assert.equal(f.calls.length, 4); assert.deepEqual(f.calls[3].args.slice(3), ['-File', join(repo, 'guide', 'scripts', 'Index-Content.ps1'), '-Folder', 'D:\\New2']);
});

// ---- Supabase checks
const resp = (status, body) => async () => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
test('verify user: 200 allowed (and cached), 401, 403/42501 not_allowed, anything else 503; the token goes only to the Supabase url', async () => {
  let calls = 0; let seen;
  const mk = (fn) => createSupabaseChecks({ url: 'https://p.supabase.co/', anonKey: 'anon', fetchImpl: async (u, o) => { calls++; seen = { u, o }; return fn(u, o); } });
  const ok = mk(resp(200, []));
  assert.equal((await ok.verifyUser('tok1')).ok, true); assert.equal((await ok.verifyUser('tok1')).ok, true); assert.equal(calls, 1, 'cached');
  assert.equal(seen.u, 'https://p.supabase.co/rest/v1/rpc/api_drive_coverage'); assert.equal(seen.o.headers.Authorization, 'Bearer tok1'); assert.equal(seen.o.headers.apikey, 'anon');
  assert.equal((await mk(resp(401, {})).verifyUser('t')).status, 401);
  assert.equal((await mk(resp(403, {})).verifyUser('t')).body.error.code, 'not_allowed');
  assert.equal((await mk(resp(400, { code: '42501', message: 'Not allowed.' })).verifyUser('t')).body.error.code, 'not_allowed');
  for (const s of [500, 502, 404]) assert.equal((await mk(resp(s, 'x')).verifyUser('t')).status, 503);
  assert.equal((await mk(async () => { throw new Error('net'); }).verifyUser('t')).status, 503);
});
test('folder in index: a row means yes, no rows means folder_not_indexed', async () => {
  const mk = (r) => createSupabaseChecks({ url: 'https://p.supabase.co', anonKey: 'a', fetchImpl: r });
  assert.equal((await mk(resp(200, [{ path: 'C:\\x', in_index: true }])).folderInIndex('t', 'C:\\x')).ok, true);
  assert.equal((await mk(resp(200, [])).folderInIndex('t', 'C:\\x')).body.error.code, 'folder_not_indexed');
  assert.equal((await mk(resp(500, 'x')).folderInIndex('t', 'C:\\x')).status, 503);
});

// ---- the web service
let PORT = 55690;
async function withApp(opts, fn) {
  PORT += 1; // a new port each time so fetch never reuses a keep-alive socket to a closed server
  const f = fakeSpawn();
  const supabase = opts.supabase || { verifyUser: async () => ({ ok: true }), folderInIndex: async () => ({ ok: true }) };
  const jobs = createJobManager({ repo, spawn: f.spawn, kill: () => {} });
  const server = createApp({ repo, port: PORT, supabase, jobs, listedFolders: () => opts.listed || [], dirExists: opts.dirExists || (() => true) });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const call = async (method, path, { headers = {}, body, raw } = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* none */ }
    return { status: r.status, json: j, headers: r.headers };
  };
  try { await fn({ call, f }); } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}
const auth = () => ({ Authorization: 'Bearer ' + jwt(), Origin: 'http://localhost:5173', 'Content-Type': 'application/json' });

test('service: health needs no sign-in; unknown address 404; wrong method 405', async () => {
  await withApp({}, async ({ call }) => {
    assert.deepEqual((await call('GET', '/health')).json, { ok: true, service: 'explorer-helper' });
    assert.equal((await call('GET', '/nope')).status, 404);
    assert.equal((await call('GET', '/index/start')).status, 405);
    assert.equal((await call('POST', '/status')).status, 405);
  });
});
test('service: a request whose Host is not 127.0.0.1/localhost:port is refused (DNS rebinding)', async () => {
  await withApp({}, async () => {
    const http = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: '/health', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    });
    assert.equal(status, 403);
  });
});
test('service: CORS preflight is answered for the app origin only', async () => {
  await withApp({}, async ({ call }) => {
    const ok = await call('OPTIONS', '/index/start', { headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(ok.status, 204); assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.match(ok.headers.get('access-control-allow-headers'), /authorization/); assert.match(ok.headers.get('access-control-allow-methods'), /POST/);
    assert.equal((await call('OPTIONS', '/index/start', { headers: { Origin: 'https://evil.example' } })).status, 403);
  });
});
test('service: no token 401, foreign origin 403, not on the allow-list 403, Supabase down 503; none of them starts anything', async () => {
  await withApp({}, async ({ call, f }) => {
    assert.equal((await call('POST', '/index/start', { headers: { Origin: 'http://localhost:5173' }, body: {} })).json.error.code, 'unauthorized');
    assert.equal((await call('POST', '/index/start', { headers: { ...auth(), Origin: 'https://evil.example' }, body: {} })).json.error.code, 'forbidden_origin');
    assert.equal((await call('GET', '/status', { headers: { Origin: 'https://evil.example', Authorization: 'Bearer ' + jwt() } })).status, 403);
    assert.equal(f.calls.length, 0);
  });
  await withApp({ supabase: { verifyUser: async () => ({ status: 403, body: { ok: false, error: { code: 'not_allowed', message: 'x' } } }) } }, async ({ call, f }) => {
    const r = await call('POST', '/index/start', { headers: auth(), body: {} }); assert.equal(r.status, 403); assert.equal(r.json.error.code, 'not_allowed'); assert.equal(f.calls.length, 0);
  });
  await withApp({ supabase: { verifyUser: async () => ({ status: 503, body: { ok: false, error: { code: 'unavailable', message: 'x' } } }) } }, async ({ call }) => {
    assert.equal((await call('GET', '/status', { headers: auth() })).status, 503);
  });
});
test('service: index start validates the drive list, starts one job, refuses a second, reports status, and cancels', async () => {
  await withApp({}, async ({ call, f }) => {
    for (const body of [{ drives: [] }, { drives: 'C:' }, { drives: ['Z:'] }, { drives: ['C:', 'D:', 'E:'] }, { drives: [5] }, { drives: ['C:\\'] }]) {
      assert.equal((await call('POST', '/index/start', { headers: auth(), body })).status, 400, JSON.stringify(body));
    }
    assert.equal(f.calls.length, 0);
    const go = await call('POST', '/index/start', { headers: auth(), body: { drives: ['d:'] } });
    assert.equal(go.status, 202); assert.equal(go.json.job.drives[0], 'D:'); assert.equal(f.calls[0].args.at(-1), 'D:');
    const again = await call('POST', '/index/start', { headers: auth(), body: {} });
    assert.equal(again.status, 409); assert.equal(again.json.error.code, 'already_running');
    const st = await call('GET', '/status', { headers: auth() }); assert.equal(st.json.running, true); assert.equal(st.json.job.state, 'running');
    const c = await call('POST', '/cancel', { headers: auth() }); assert.deepEqual(c.json, { ok: true, wasRunning: true });
    f.calls[0].cp.emit('close', 1); await tick();
    assert.equal((await call('GET', '/status', { headers: auth() })).json.job.state, 'cancelled');
  });
});
test('service: with no body the index job covers C: and D:', async () => {
  await withApp({}, async ({ call, f }) => {
    assert.equal((await call('POST', '/index/start', { headers: auth() })).status, 202);
    assert.equal(f.calls[0].args.at(-1), 'C:,D:');
  });
});
test('service: extract validates the folder (400/403), it must exist (404), be in the index (409), not contain a listed folder (409), then starts', async () => {
  const listed = [{ path: 'C:\\Users\\me\\Documents', words: 1500 }];
  const supabase = { verifyUser: async () => ({ ok: true }), folderInIndex: async (t, f) => (/unindexed/.test(f) ? { status: 409, body: { ok: false, error: { code: 'folder_not_indexed', message: 'x' } } } : { ok: true }), contentExtracted: async () => ({ ok: true, extracted: false, documents: 0 }) };
  await withApp({ listed, dirExists: (p) => !/missing/.test(p), supabase }, async ({ call, f }) => {
    const post = (folder) => call('POST', '/extract/start', { headers: auth(), body: { folder } });
    assert.equal((await post('D:')).status, 400); assert.equal((await post(undefined)).status, 400);
    assert.equal((await post('C:\\Windows')).json.error.code, 'folder_not_allowed');
    assert.equal((await post('D:\\missing')).json.error.code, 'folder_not_found');
    assert.equal((await post('D:\\unindexed')).json.error.code, 'folder_not_indexed');
    assert.equal((await post('C:\\Users\\me')).json.error.code, 'folder_overlaps');
    assert.equal(f.calls.length, 0, 'nothing ran for a refused folder');
    const ok = await post('C:\\Users\\me\\Documents\\Work');
    assert.equal(ok.status, 202); assert.equal(ok.json.job.kind, 'extract'); assert.match(ok.json.note, /already on the list/);
    assert.equal(f.calls[0].args.at(-1), 'C:\\Users\\me\\Documents');
  });
});
test('service: malformed JSON is 400; a body that is not an object is treated as empty', async () => {
  await withApp({}, async ({ call }) => {
    assert.equal((await call('POST', '/index/start', { headers: auth(), raw: '{"drives": ' })).status, 400);
    assert.equal((await call('POST', '/extract/start', { headers: auth(), raw: '[1,2]' })).json.error.code, 'bad_request');
  });
});

test('service: a folder inside an already extracted content folder finishes at once as done/skipped and runs NO script; force re-extracts', async () => {
  const listed = [{ path: 'C:\\Users\\me\\Documents', words: 1500 }];
  const asked = [];
  const supabase = { verifyUser: async () => ({ ok: true }), folderInIndex: async () => ({ ok: true }),
    contentExtracted: async (t, p) => { asked.push(p); return { ok: true, extracted: true, documents: 485 }; } };
  await withApp({ listed, supabase }, async ({ call, f }) => {
    const r = await call('POST', '/extract/start', { headers: auth(), body: { folder: 'C:\\Users\\me\\Documents\\Work' } });
    assert.equal(r.status, 202); assert.equal(r.json.skipped, true); assert.equal(r.json.job.state, 'done'); assert.equal(r.json.job.phase, 'skipped');
    assert.equal(r.json.job.percent, 100); assert.equal(r.json.job.skipped, true); assert.match(r.json.note, /Nothing was read or uploaded/);
    assert.deepEqual(asked, ['C:\\Users\\me\\Documents']); assert.equal(f.calls.length, 0, 'no script was started');
    const st = await call('GET', '/status', { headers: auth() });
    assert.equal(st.json.running, false); assert.equal(st.json.job.state, 'done'); assert.equal(st.json.job.skipped, true);
    // force: do it on purpose
    const forced = await call('POST', '/extract/start', { headers: auth(), body: { folder: 'C:\\Users\\me\\Documents\\Work', force: true } });
    assert.equal(forced.status, 202); assert.equal(forced.json.skipped, undefined); assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].args.at(-1), 'C:\\Users\\me\\Documents');
  });
});
test('service: the skip is refused while another job runs; a listed folder never extracted is read normally; a failing check is reported, not guessed', async () => {
  const listed = [{ path: 'C:\\Users\\me\\Documents', words: 1500 }];
  const mk = (ce) => ({ verifyUser: async () => ({ ok: true }), folderInIndex: async () => ({ ok: true }), contentExtracted: ce });
  await withApp({ listed, supabase: mk(async () => ({ ok: true, extracted: true, documents: 5 })) }, async ({ call, f }) => {
    assert.equal((await call('POST', '/index/start', { headers: auth(), body: {} })).status, 202);
    const r = await call('POST', '/extract/start', { headers: auth(), body: { folder: 'C:\\Users\\me\\Documents\\Work' } });
    assert.equal(r.status, 409); assert.equal(r.json.error.code, 'already_running'); assert.equal(f.calls.length, 1);
  });
  await withApp({ listed, supabase: mk(async () => ({ ok: true, extracted: false, documents: 0 })) }, async ({ call, f }) => {
    const r = await call('POST', '/extract/start', { headers: auth(), body: { folder: 'C:\\Users\\me\\Documents\\Work' } });
    assert.equal(r.status, 202); assert.equal(f.calls.length, 1);
  });
  await withApp({ listed, supabase: mk(async () => ({ status: 503, body: { ok: false, error: { code: 'unavailable', message: 'x' } } })) }, async ({ call, f }) => {
    const r = await call('POST', '/extract/start', { headers: auth(), body: { folder: 'C:\\Users\\me\\Documents\\Work' } });
    assert.equal(r.status, 503); assert.equal(f.calls.length, 0);
  });
});
test('supabase checks: contentExtracted reads api_content_info for the listed folder (case-insensitive) and maps errors', async () => {
  const mk = (r) => createSupabaseChecks({ url: 'https://p.supabase.co', anonKey: 'a', fetchImpl: r });
  const rows = [{ folder: 'C:\\Users\\Me\\Documents', documents: 485 }];
  assert.deepEqual(await mk(resp(200, rows)).contentExtracted('t', 'c:\\users\\me\\documents'), { ok: true, extracted: true, documents: 485 });
  assert.equal((await mk(resp(200, [])).contentExtracted('t', 'C:\\x')).extracted, false);
  assert.equal((await mk(resp(200, [{ folder: 'C:\\x', documents: 0 }])).contentExtracted('t', 'C:\\x')).extracted, false);
  assert.equal((await mk(resp(401, {})).contentExtracted('t', 'C:\\x')).status, 401);
  assert.equal((await mk(resp(500, 'x')).contentExtracted('t', 'C:\\x')).status, 503);
});

// ---- the drive argument must be valid for Index-Explorer.ps1 (regression: 'C:,D:' was rejected as "not a drive letter")
import { readFileSync } from 'node:fs';
const SPLIT = /[,;\s]+/;    // the same split Index-Explorer.ps1 does on -Drives
test('index job argv: one -Drives value that the script splits into valid drive letters (powershell -File passes it as ONE string)', async () => {
  const f = fakeSpawn(); const jm = createJobManager({ repo, spawn: f.spawn, kill: () => {} });
  for (const drives of [['C:', 'D:'], ['D:'], ['C:']]) {
    jm.startIndex(drives);
    const args = f.calls.at(-1).args;
    const i = args.indexOf('-Drives');
    assert.ok(i > 0 && args.length === i + 2, '-Drives is followed by exactly one value');
    const tokens = args[i + 1].split(SPLIT).filter(Boolean);
    assert.deepEqual(tokens, drives); assert.ok(tokens.every((t) => /^[A-Za-z]:$/.test(t)), 'every token is a drive like C:');
    f.calls.at(-1).cp.emit('close', 0); await tick();
  }
});
test('Index-Explorer.ps1 splits -Drives before validating it (so "C:,D:" from powershell -File works)', () => {
  const text = readFileSync(join(repo.startsWith('D:') ? repo : repo, 'guide', 'scripts', 'Index-Explorer.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const splitAt = text.indexOf("-split '[,;\\s]+'");
  const checkAt = text.indexOf('is not a drive letter');
  assert.ok(splitAt > 0, 'the split is there'); assert.ok(checkAt > splitAt, 'and happens before the drive-letter check');
});
test('service: bad drive values are refused with 400 before any job starts', async () => {
  await withApp({}, async ({ call, f }) => {
    for (const drives of [['C:,D:'], ['C'], ['C:\\'], [' C: '], ['c:;d:'], ['Z:'], [], 'C:', [['C:']]]) {
      const r = await call('POST', '/index/start', { headers: auth(), body: { drives } });
      assert.equal(r.status, 400, JSON.stringify(drives));
    }
    assert.equal(f.calls.length, 0);
  });
});
