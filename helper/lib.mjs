// Explorer helper: a tiny local web service (127.0.0.1 only) that lets the app's Settings page start the two PC-side jobs:
//   index   = scripts\Index-Explorer.ps1  (scan the drives, replace the index in Supabase)
//   extract = scripts\Add-ContentFolder.ps1 (if needed) + scripts\Index-Content.ps1 (read one folder's documents into content search)
// Why a helper and not n8n: n8n 2.x has the "Execute Command" node switched off by default and it would run whatever the workflow
// says; only the PC can read the disk, so this helper has FIXED jobs, takes no command or script path from the request, accepts
// only validated drives / a validated folder, and runs one job at a time. Nothing is deleted or changed on the disk; the scripts
// only read it and write to the Supabase index, exactly as when run by hand.
//
// Security: Host and Origin checks, the Supabase access token of the signed-in user is verified by Supabase itself (rpc/api_drive_coverage
// = valid token AND on the allow-list), the folder must be known to the index (rpc/api_get_folder with the user's token), no secret is
// ever returned (the secret key stays in scripts\supabase.key, read by the scripts only).
import http from 'node:http';
import { spawn as nodeSpawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const ALLOWED_ORIGINS = ['http://localhost:5173'];
export const DRIVES = ['C:', 'D:'];
const MAX_BODY = 4096;
const LOG_LINES = 30;

// ------------------------------------------------------------------------------------------ small helpers
export const jsonBody = (status, body) => ({ status, body });
const fail = (status, code, message, extra = {}) => ({ status, body: { ok: false, error: { code, message, ...extra } } });

export function parseBearer(headers) {
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(String(headers.authorization || ''));
  if (!m) return fail(401, 'unauthorized', 'Sign in to use this.');
  let payload;
  try { payload = JSON.parse(Buffer.from(m[1].split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); }
  catch { return fail(401, 'unauthorized', 'Sign in to use this.'); }
  if (!payload || typeof payload.sub !== 'string' || !/^[0-9a-fA-F-]{36}$/.test(payload.sub)) return fail(401, 'unauthorized', 'Sign in to use this.');
  if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) return fail(401, 'unauthorized', 'Your sign-in has expired. Sign in again.');
  return { ok: true, token: m[1], sub: payload.sub };
}

// Folder rules = Add-ContentFolder.ps1 (which enforces them again): a local drive path, not a whole drive, not a system or
// program-data folder, no network path, no "..", no characters that do not belong in a path.
export function validateFolder(raw) {
  if (typeof raw !== 'string') return fail(400, 'bad_request', 'Send the folder to use, for example {"folder":"C:\\\\Users\\\\you\\\\Documents"}.');
  let f = raw.trim().replace(/\//g, '\\').replace(/\\+$/, '');
  if (!f) return fail(400, 'bad_request', 'Send the folder to use.');
  if (f.length > 400 || /[\u0000-\u001f"<>|*?]/.test(f)) return fail(400, 'bad_request', 'The folder path has characters that are not allowed.');
  if (!/^[A-Za-z]:\\[^\\]/.test(f)) return fail(400, 'bad_request', 'Give a folder on a local drive, like C:\\Users\\you\\Documents (not a drive, not a network path).');
  if (f.split('\\').some((p) => p === '..' || p === '.')) return fail(400, 'bad_request', 'The folder path must not contain . or ..');
  if (/^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\)|ProgramData|\$Recycle\.Bin|System Volume Information)(\\|$)/i.test(f) || /\\AppData(\\|$)/i.test(f)) {
    return fail(403, 'folder_not_allowed', 'System, program and AppData folders cannot be used.');
  }
  return { ok: true, folder: f };
}

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const inside = (child, parent) => child.toLowerCase().startsWith(parent.toLowerCase() + '\\');
export function planExtract(listed, folder) {
  const paths = listed.map((e) => String(e.path).replace(/\\+$/, ''));
  const exact = paths.find((p) => same(p, folder)); if (exact) return { add: false, use: exact };
  const parent = paths.find((p) => inside(folder, p)); if (parent) return { add: false, use: parent, coveredBy: parent };   // already covered: re-read that list entry
  const child = paths.find((p) => inside(p, folder)); if (child) return { error: fail(409, 'folder_overlaps', 'This folder contains ' + child + ', which is already on the content-search list. Remove that one first.') };
  return { add: true, use: folder };
}

// ------------------------------------------------------------------------------------------ progress from script output
// Pure: turns one output line into changes of the job (phase, percent, counters). Percent is an estimate; null = not known.
export function applyIndexLine(job, line) {
  let m;
  if (/^Scanning /.test(line)) { job.phase = 'scanning'; job.percent = 5; job.message = 'Scanning the drives (a few minutes; faster when run as administrator).'; }
  else if ((m = /^Scan (\w+)\. Catalog: ([\d,.\s]+) files listed/.exec(line))) { job.phase = 'scanned'; job.percent = 50; job.message = 'Scan ' + m[1] + ': ' + m[2].trim() + ' files listed.'; }
  else if (/Not running as Administrator/i.test(line)) { job.warning = 'Not running as administrator: the scan uses the slower folder walk.'; }
  else if ((m = /^([A-Z]:) : uploading/.exec(line))) { job.phase = 'uploading'; job.message = 'Uploading ' + m[1] + ' to Supabase.'; }
  else if ((m = /^([A-Z]:) : index replaced/.exec(line))) {
    job.drivesDone = (job.drivesDone || 0) + 1;
    job.percent = Math.min(99, 50 + Math.round((50 * job.drivesDone) / Math.max(1, job.drives.length)));
    job.message = m[1] + ' is up to date.';
  } else if ((m = /^([A-Z]:) : skipped/.exec(line))) { job.drivesDone = (job.drivesDone || 0) + 1; job.message = m[1] + ' was skipped (its scan failed).'; }
  else if (/^Done: the Explorer index is up to date/.test(line)) { job.percent = 100; }
  return job;
}
export function applyExtractLine(job, line) {
  let m;
  if (/^Content index/.test(line)) { job.phase = 'starting'; job.percent = 2; }
  else if (/: reading documents/.test(line)) { job.phase = 'reading'; job.percent = 10; job.message = 'Reading the documents (first words of each, read-only).'; }
  else if ((m = /: (\d+) documents \((\d+) with text, (\d+) skipped, (\d+) unreadable\)/.exec(line))) {
    job.phase = 'read'; job.percent = 40; job.counts = { documents: +m[1], withText: +m[2], skipped: +m[3], unreadable: +m[4] };
    job.message = m[1] + ' documents read (' + m[2] + ' with text).';
  } else if ((m = /^\s*(\d+) documents sent/.exec(line))) {
    job.phase = 'uploading'; const total = job.counts ? job.counts.documents : 0;
    job.percent = total ? Math.min(95, 40 + Math.round((55 * +m[1]) / total)) : 60; job.message = m[1] + ' documents sent to Supabase.';
  } else if ((m = /: done \((\d+) documents stored, (\d+) removed/.exec(line))) { job.phase = 'stored'; job.percent = 98; job.counts = { ...(job.counts || {}), stored: +m[1], removed: +m[2] }; job.message = m[1] + ' documents stored.'; }
  else if (/^Done\. Documents marked "pending"/.test(line)) { job.percent = 100; }
  else if (/^Added: /.test(line)) { job.message = 'Folder added to content search.'; job.percent = 5; }
  return job;
}

// ------------------------------------------------------------------------------------------ job manager
export function createJobManager({ repo, spawn = nodeSpawn, kill, now = () => Date.now(), powershell = 'powershell.exe' }) {
  const killTree = kill || ((pid) => { try { nodeSpawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* already gone */ } });
  let current = null, last = null, child = null;
  const script = (n) => join(repo, 'guide', 'scripts', n);

  const publicJob = (j) => j && ({
    id: j.id, kind: j.kind, state: j.state, phase: j.phase, percent: j.percent, message: j.message, warning: j.warning || null,
    folder: j.folder || null, drives: j.drives || null, counts: j.counts || null, drivesDone: j.drivesDone ?? null,
    startedAt: new Date(j.startedAt).toISOString(), finishedAt: j.finishedAt ? new Date(j.finishedAt).toISOString() : null,
    lastError: j.lastError || null, exitCode: j.exitCode ?? null, skipped: !!j.skipped, log: j.log.slice(-LOG_LINES),
  });

  function runStep(job, args, apply) {
    return new Promise((resolve) => {
      let cp;
      try { cp = spawn(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (e) { job.lastError = 'Could not start the script: ' + e.message; resolve(-1); return; }
      child = cp;
      const feed = (isErr) => { let buf = ''; return (chunk) => {
        buf += chunk.toString('utf8'); let i;
        while ((i = buf.search(/\r?\n/)) >= 0) {
          const line = buf.slice(0, i).trimEnd(); buf = buf.slice(buf.indexOf('\n', i) + 1);
          if (!line) continue;
          job.log.push((isErr ? '! ' : '') + line); if (job.log.length > 200) job.log.shift();
          if (isErr && /FAILED|Setup problem|Error|cannot|not (built|found)|refused/i.test(line)) job.lastError = line.slice(0, 400);
          apply(job, line);
        }
      }; };
      cp.stdout?.on('data', feed(false)); cp.stderr?.on('data', feed(true));
      cp.on('error', (e) => { job.lastError = 'Could not run the script: ' + e.message; resolve(-1); });
      cp.on('close', (code) => { child = null; resolve(code ?? -1); });
    });
  }

  async function run(job, steps) {
    try {
      for (const s of steps) {
        if (job.cancelRequested) break;
        const code = await runStep(job, s.args, s.apply);
        job.exitCode = code;
        if (job.cancelRequested) break;
        if (code !== 0) { job.state = 'failed'; job.lastError = job.lastError || ('The script stopped with exit code ' + code + '.'); break; }
      }
      if (job.state === 'running') job.state = job.cancelRequested ? 'cancelled' : 'done';
      if (job.cancelRequested && job.state !== 'failed') job.state = 'cancelled';
      if (job.state === 'done') { job.percent = 100; job.phase = 'done'; job.message = job.kind === 'index' ? 'The index is up to date.' : 'The folder is ready for the summarizer.'; }
      if (job.state === 'cancelled') { job.phase = 'cancelled'; job.message = 'Stopped.'; }
      if (job.state === 'failed') { job.phase = 'failed'; job.message = job.lastError; }
    } catch (e) { job.state = 'failed'; job.lastError = String(e.message || e).slice(0, 300); job.phase = 'failed'; }
    finally { job.finishedAt = now(); last = job; current = null; }
  }

  const base = (kind, extra) => ({ id: randomUUID(), kind, state: 'running', phase: 'starting', percent: 0, message: 'Starting.', startedAt: now(), finishedAt: null, log: [], cancelRequested: false, ...extra });
  const busy = () => (current ? fail(409, 'already_running', 'Another job is running (' + current.kind + ').', { jobId: current.id, kind: current.kind }) : null);

  return {
    status: () => ({ ok: true, running: !!current, job: publicJob(current || last) }),
    // the folder is already extracted: finish at once as done, WITHOUT running any script (nothing is read or uploaded)
    skipExtract(folder, listedPath, documents) {
      const b = busy(); if (b) return b;
      const t = now();
      const job = base('extract', { folder, state: 'done', phase: 'skipped', percent: 100, finishedAt: t, skipped: true, counts: { documents },
        message: 'Already extracted (' + documents + ' documents in ' + listedPath + '). Nothing was read or uploaded.' });
      last = job;
      return { status: 202, body: { ok: true, skipped: true, job: publicJob(job), note: job.message } };
    },
    startIndex(drives) {
      const b = busy(); if (b) return b;
      const job = current = base('index', { drives, drivesDone: 0 });
      run(job, [{ args: [script('Index-Explorer.ps1'), '-Drives', drives.join(',')], apply: applyIndexLine }]);
      return { status: 202, body: { ok: true, job: publicJob(job) } };
    },
    startExtract(folder, plan) {
      const b = busy(); if (b) return b;
      const job = current = base('extract', { folder, counts: null });
      const steps = [];
      if (plan.add) steps.push({ args: [script('Add-ContentFolder.ps1'), '-Folder', folder], apply: applyExtractLine });
      steps.push({ args: [script('Index-Content.ps1'), '-Folder', plan.use], apply: applyExtractLine });
      run(job, steps);
      return { status: 202, body: { ok: true, job: publicJob(job) } };
    },
    cancel() {
      if (!current) return { status: 200, body: { ok: true, wasRunning: false } };
      current.cancelRequested = true;
      current.message = 'Stopping ...';
      if (child && child.pid) killTree(child.pid);
      return { status: 200, body: { ok: true, wasRunning: true } };
    },
  };
}

// ------------------------------------------------------------------------------------------ Supabase checks (with the USER's token)
export function createSupabaseChecks({ url, anonKey, fetchImpl = fetch, cacheMs = 60000, now = () => Date.now() }) {
  const cache = new Map();
  const hash = (t) => createHash('sha256').update(t).digest('hex');
  async function rpc(token, name, body) {
    try {
      const r = await fetchImpl(url.replace(/\/$/, '') + '/rest/v1/rpc/' + name, {
        method: 'POST', headers: { apikey: anonKey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}), signal: AbortSignal.timeout(8000),
      });
      let data = null; const text = await r.text(); try { data = JSON.parse(text); } catch { data = null; }
      return { status: r.status, data, text };
    } catch { return { status: 0, data: null, text: '' }; }
  }
  return {
    // valid token AND on the allow-list: api_drive_coverage runs require_explorer_user()
    async verifyUser(token) {
      const k = hash(token); const hit = cache.get(k);
      if (hit && hit > now()) return { ok: true };
      const r = await rpc(token, 'api_drive_coverage', {});
      if (r.status === 200) { cache.set(k, now() + cacheMs); return { ok: true }; }
      if (r.status === 401) return fail(401, 'unauthorized', 'Your sign-in is not valid. Sign in again.');
      if (r.status === 403 || (r.status >= 400 && r.status < 500 && /42501|Not allowed/i.test(r.text))) return fail(403, 'not_allowed', 'This account is not allowed to use this.');
      return fail(503, 'unavailable', 'The index service is not reachable right now. Try again in a moment.');
    },
    // has content search already extracted documents for this listed content folder? (api_content_info, signed-in user)
    async contentExtracted(token, listedPath) {
      const r = await rpc(token, 'api_content_info', {});
      if (r.status === 200 && Array.isArray(r.data)) {
        const row = r.data.find((x) => String(x.folder || '').toLowerCase() === String(listedPath || '').toLowerCase());
        return { ok: true, extracted: !!row && Number(row.documents) > 0, documents: row ? Number(row.documents) : 0 };
      }
      if (r.status === 401) return fail(401, 'unauthorized', 'Your sign-in is not valid. Sign in again.');
      if (r.status === 403) return fail(403, 'not_allowed', 'This account is not allowed to use this.');
      return fail(503, 'unavailable', 'The index service is not reachable right now. Try again in a moment.');
    },
    // the folder must be known to the index (it holds files or has a row)
    async folderInIndex(token, folder) {
      const r = await rpc(token, 'api_get_folder', { p_path: folder });
      if (r.status === 200) return Array.isArray(r.data) && r.data.length > 0 ? { ok: true } : fail(409, 'folder_not_indexed', 'This folder is not in the index. Run the indexing first, or pick a folder that is.');
      if (r.status === 401) return fail(401, 'unauthorized', 'Your sign-in is not valid. Sign in again.');
      if (r.status === 403) return fail(403, 'not_allowed', 'This account is not allowed to use this.');
      return fail(503, 'unavailable', 'The index service is not reachable right now. Try again in a moment.');
    },
  };
}

// ------------------------------------------------------------------------------------------ the web service
export function readEnvFile(file) {
  const vals = {};
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(VITE_SUPABASE_URL|VITE_SUPABASE_ANON_KEY)\s*=\s*(.+?)\s*$/.exec(line);
      if (m) vals[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* handled by the caller */ }
  return vals;
}

export function readContentList(configDir) {
  try {
    const c = JSON.parse(readFileSync(join(configDir, 'content.config.json'), 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(c.folders) ? c.folders : [];
  } catch { return []; }
}

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export function createApp({ repo, port, supabase, jobs, listedFolders = () => readContentList(join(repo, 'guide', 'scripts')), dirExists = isDir, allowedOrigins = ALLOWED_ORIGINS }) {
  const hostOk = (h) => [`127.0.0.1:${port}`, `localhost:${port}`].includes(String(h || '').toLowerCase());

  async function route(req, bodyObj) {
    const path = req.url.split('?')[0];
    if (path === '/health' && req.method === 'GET') return { status: 200, body: { ok: true, service: 'explorer-helper' } };
    const known = { '/status': 'GET', '/index/start': 'POST', '/extract/start': 'POST', '/cancel': 'POST' };
    if (!known[path]) return fail(404, 'not_found', 'Unknown address.');
    if (known[path] !== req.method) return fail(405, 'method_not_allowed', 'Use ' + known[path] + ' for this address.');

    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.includes(origin)) return fail(403, 'forbidden_origin', 'This origin is not allowed.');
    const auth = parseBearer(req.headers); if (!auth.ok) return auth;
    const user = await supabase.verifyUser(auth.token); if (!user.ok) return user;

    if (path === '/status') return { status: 200, body: jobs.status() };
    if (path === '/cancel') return jobs.cancel();
    if (path === '/index/start') {
      let drives = bodyObj && bodyObj.drives !== undefined ? bodyObj.drives : DRIVES;
      if (!Array.isArray(drives) || drives.length === 0 || drives.length > DRIVES.length || !drives.every((d) => typeof d === 'string')) return fail(400, 'bad_request', 'drives must be a list like ["C:","D:"].');
      drives = [...new Set(drives.map((d) => d.toUpperCase()))];
      if (!drives.every((d) => DRIVES.includes(d))) return fail(400, 'bad_request', 'Only these drives can be indexed: ' + DRIVES.join(', ') + '.');
      return jobs.startIndex(drives);
    }
    // /extract/start
    const v = validateFolder(bodyObj && bodyObj.folder); if (!v.ok) return v;
    if (!dirExists(v.folder)) return fail(404, 'folder_not_found', 'That folder does not exist on this PC.');
    const idx = await supabase.folderInIndex(auth.token, v.folder); if (!idx.ok) return idx;
    const plan = planExtract(listedFolders(), v.folder); if (plan.error) return plan.error;
    // a folder inside a content folder that was already extracted is NOT re-read (that would re-read the whole content folder);
    // it finishes at once as done/skipped. Send {"force": true} to extract again on purpose.
    if (!plan.add && !(bodyObj && bodyObj.force === true)) {
      const ex = await supabase.contentExtracted(auth.token, plan.use); if (!ex.ok) return ex;
      if (ex.extracted) return jobs.skipExtract(v.folder, plan.use, ex.documents);
    }
    const started = jobs.startExtract(v.folder, plan);
    if (started.status === 202 && plan.coveredBy) started.body.note = 'Covered by ' + plan.coveredBy + ' (already on the list); that entry is re-read.';
    return started;
  }

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const cors = (origin && allowedOrigins.includes(origin)) ? {
      'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '300' } : {};
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }); res.end(status === 204 ? undefined : JSON.stringify(body)); };
    if (!hostOk(req.headers.host)) return send(403, { ok: false, error: { code: 'forbidden_host', message: 'Use http://127.0.0.1:' + port + '.' } });
    if (req.method === 'OPTIONS') {
      if (origin === undefined || !allowedOrigins.includes(origin)) return send(403, { ok: false, error: { code: 'forbidden_origin', message: 'This origin is not allowed.' } });
      return send(204);
    }
    const chunks = []; let size = 0; let tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { tooBig = true; req.destroy(); } else chunks.push(c); });
    req.on('close', () => { /* aborted */ });
    req.on('end', async () => {
      if (tooBig) return send(413, { ok: false, error: { code: 'bad_request', message: 'The request is too large.' } });
      let bodyObj = {};
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim()) { try { bodyObj = JSON.parse(text); } catch { return send(400, { ok: false, error: { code: 'bad_request', message: 'The body must be JSON.' } }); } }
      if (bodyObj === null || typeof bodyObj !== 'object' || Array.isArray(bodyObj)) bodyObj = {};
      try { const r = await route(req, bodyObj); send(r.status, r.body); }
      catch (e) { send(500, { ok: false, error: { code: 'unavailable', message: 'The helper had a problem. Try again.' } }); }
    });
  });
  return server;
}
