// Unit tests for the JavaScript that runs inside the n8n Code nodes.
// Run:  node --test tests/n8n/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const validateSource = readFileSync(join(root, 'n8n', 'dev', 'code', 'validate-and-summarize.js'), 'utf8');
const watchdogSource = readFileSync(join(root, 'n8n', 'dev', 'code', 'watchdog-staleness.js'), 'utf8');
const samplePayload = JSON.parse(readFileSync(join(root, 'samples', 'sample-webhook-payload.json'), 'utf8'));

// Runs a Code-node body the way n8n does: with $input available and the body acting as a function.
function runNode(source, items) {
  const $input = { first: () => items[0], all: () => items };
  const result = new Function('$input', source)($input);
  assert.ok(Array.isArray(result) && result.length === 1, 'the node returns exactly one item');
  return result[0].json;
}
const validate = (body) => runNode(validateSource, [{ json: { body } }]);
const clone = (x) => JSON.parse(JSON.stringify(x));

test('the redacted sample payload is accepted and summarised', () => {
  const out = validate(clone(samplePayload));
  assert.equal(out.valid, true, out.problems);
  assert.equal(out.outcome, 'partial');          // the sample is a partial scan
  assert.equal(out.scanStatus, 'partial');
  assert.equal(out.machine, 'EXAMPLE-PC');
  assert.equal(out.filesTotal, samplePayload.report.volumes[0].fileCount);
  assert.equal(out.bytesTotal, samplePayload.report.volumes[0].totalLogicalBytes);
  assert.match(out.volumes, /mft partial/);
  assert.match(out.topFile, /docker_data\.vhdx/);
  assert.equal(JSON.parse(out.reportJson).schemaVersion, '1.0');
  assert.equal(out.problems, '');
});

for (const [status, outcome] of [['complete', 'success'], ['partial', 'partial'], ['failed', 'failed']]) {
  test(`scanStatus ${status} routes to outcome ${outcome}`, () => {
    const p = clone(samplePayload);
    p.scanStatus = status;
    p.report.status = status;
    const out = validate(p);
    assert.equal(out.valid, true, out.problems);
    assert.equal(out.outcome, outcome);
  });
}

test('a run that produced no report (state error) is valid and routed as an error', () => {
  const out = validate({
    source: 'diskscan', payloadVersion: '1.0', runId: 'abc123', machine: 'PC', state: 'error',
    scanStatus: null, message: 'The scanner exited with code 4.', report: null,
  });
  assert.equal(out.valid, true, out.problems);
  assert.equal(out.outcome, 'error');
  assert.equal(out.reportJson, null);
  assert.match(out.message, /exited with code 4/);
});

test('a missing or non-object body is invalid, not an exception', () => {
  for (const body of [undefined, null, 'text', 42, [], true]) {
    const out = validate(body);
    assert.equal(out.valid, false);
    assert.equal(out.outcome, 'invalid');
    assert.match(out.problems, /body is missing/);
  }
});

const mutations = {
  'wrong source': (p) => { p.source = 'something-else'; },
  'unsupported payload version': (p) => { p.payloadVersion = '9.9'; },
  'missing runId': (p) => { delete p.runId; },
  'runId with unsafe characters': (p) => { p.runId = 'abc; DROP TABLE x'; },
  'runId too long': (p) => { p.runId = 'a'.repeat(65); },
  'machine too long': (p) => { p.machine = 'm'.repeat(129); },
  'bad state': (p) => { p.state = 'weird'; },
  'bad scanStatus': (p) => { p.scanStatus = 'great'; },
  'finished run without a report': (p) => { delete p.report; },
  'report is a string': (p) => { p.report = 'oops'; },
  'wrong report schema version': (p) => { p.report.schemaVersion = '2.0'; },
  'report status disagrees with scanStatus': (p) => { p.report.status = 'complete'; },
  'volumes is not a list': (p) => { p.report.volumes = {}; },
  'too many volumes': (p) => { p.report.volumes = Array.from({ length: 27 }, () => clone(samplePayload.report.volumes[0])); },
  'volume with a bad method': (p) => { p.report.volumes[0].method = 'telepathy'; },
  'volume with a bad status': (p) => { p.report.volumes[0].status = 'ok'; },
  'negative byte total': (p) => { p.report.volumes[0].totalLogicalBytes = -1; },
  'byte total as text': (p) => { p.report.volumes[0].totalLogicalBytes = '12'; },
  'file count not finite': (p) => { p.report.volumes[0].fileCount = Infinity; },
  'warnings not a list': (p) => { p.report.volumes[0].warnings = 'none'; },
  'volume is not an object': (p) => { p.report.volumes[0] = 'C:'; },
};
for (const [name, mutate] of Object.entries(mutations)) {
  test(`rejects: ${name}`, () => {
    const p = clone(samplePayload);
    mutate(p);
    const out = validate(p);
    assert.equal(out.valid, false);
    assert.equal(out.outcome, 'invalid');
    assert.equal(out.reportJson, null);
    assert.ok(out.problems.length > 0);
  });
}

test('untrusted text is only copied and length-limited, never interpreted', () => {
  const p = clone(samplePayload);
  p.message = '{{ $env.SECRET }} ' + 'x'.repeat(2000);
  p.machine = '={{ require("child_process") }}';
  const out = validate(p);
  assert.equal(out.valid, true, out.problems);
  assert.equal(out.message.length, 500);
  assert.equal(out.machine, '={{ require("child_process") }}');   // stored as plain text, not evaluated
});

test('archived report is trimmed to keep rows small and flagged as truncated', () => {
  const p = clone(samplePayload);
  const v = p.report.volumes[0];
  v.warnings = Array.from({ length: 300 }, (_, i) => ({ path: `C:\\w${i}`, message: 'm' }));
  v.topFiles = Array.from({ length: 200 }, (_, i) => ({ path: `C:\\f${i}`, bytes: 1000 - i, lastWriteUtc: null }));
  const out = validate(p);
  assert.equal(out.valid, true, out.problems);
  assert.equal(out.truncated, true);
  const stored = JSON.parse(out.reportJson);
  assert.equal(stored.volumes[0].warnings.length, 100);
  assert.equal(stored.volumes[0].topFiles.length, 50);
  assert.equal(stored.truncatedForArchive, true);
  assert.equal(out.warningsTotal, v.warningCount);     // totals still come from the report's own counters
});

test('a report that is not truncated is not flagged', () => {
  const out = validate(clone(samplePayload));
  assert.equal(out.truncated, false);
  assert.equal(JSON.parse(out.reportJson).truncatedForArchive, undefined);
});

test('an oversized report is refused', () => {
  const p = clone(samplePayload);
  p.report.volumes[0].topFiles = [{ path: 'x'.repeat(9 * 1024 * 1024), bytes: 1, lastWriteUtc: null }];
  const out = validate(p);
  assert.equal(out.valid, false);
  assert.match(out.problems, /larger than the allowed size/);
  assert.equal(out.reportJson, null);
});

test('totals add up across several volumes and the biggest file is named', () => {
  const p = clone(samplePayload);
  const second = clone(p.report.volumes[0]);
  second.scanRoot = 'D:\\';
  second.fileCount = 10;
  second.totalLogicalBytes = 1000;
  second.warningCount = 2;
  second.method = 'directory_walk';
  second.topFiles = [{ path: 'D:\\big.iso', bytes: 999999999999, lastWriteUtc: null }];
  p.report.volumes.push(second);
  const out = validate(p);
  assert.equal(out.valid, true, out.problems);
  assert.equal(out.filesTotal, samplePayload.report.volumes[0].fileCount + 10);
  assert.equal(out.bytesTotal, samplePayload.report.volumes[0].totalLogicalBytes + 1000);
  assert.match(out.volumes, /D:\\ directory_walk/);
  assert.match(out.topFile, /D:\\big\.iso/);
});

// ---- watchdog ------------------------------------------------------------------------------------------
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();
const watchdog = (rows) => runNode(watchdogSource, rows.map((row) => ({ json: row })));

test('watchdog: a recent report is not stale', () => {
  const out = watchdog([{ receivedAtUtc: hoursAgo(2), outcome: 'success' }]);
  assert.equal(out.stale, false);
  assert.equal(out.lastOutcome, 'success');
  assert.ok(out.ageHours >= 1.9 && out.ageHours <= 2.2);
});

test('watchdog: an old report is stale', () => {
  const out = watchdog([{ receivedAtUtc: hoursAgo(48), outcome: 'partial' }]);
  assert.equal(out.stale, true);
  assert.match(out.reason, /Is the PC off/);
});

test('watchdog: the newest of several rows decides', () => {
  const out = watchdog([{ receivedAtUtc: hoursAgo(100) }, { receivedAtUtc: hoursAgo(1) }, { receivedAtUtc: hoursAgo(50) }]);
  assert.equal(out.stale, false);
});

test('watchdog: no rows at all counts as stale', () => {
  const out = watchdog([{}]);                         // n8n gives one empty item when a table has no rows
  assert.equal(out.stale, true);
  assert.match(out.reason, /ever been archived/);
});

test('watchdog: a row with an unreadable date is ignored', () => {
  const out = watchdog([{ receivedAtUtc: 'not a date' }, { receivedAtUtc: hoursAgo(3) }]);
  assert.equal(out.stale, false);
});
