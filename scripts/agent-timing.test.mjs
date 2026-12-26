import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { profile } from './agent-timing.mjs';

function sample(t, lines) {
  const dir = mkdtempSync(join(tmpdir(), 'timing-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'synthetic.jsonl');
  writeFileSync(file, lines.join('\n') + '\n');
  return profile(file);
}

const call = (call_id, input) => JSON.stringify({ payload: { type: 'custom_tool_call', call_id, input } });
const result = (call_id, text) => JSON.stringify({
  payload: { type: 'custom_tool_call_output', call_id, output: [{ text }] },
});

test('pairs interleaved calls once and only reports numeric summaries by known category', t => {
  const report = sample(t, [
    call('a', 'rg pocket private-value'), call('b', 'npm run build'),
    result('b', 'Wall time: 10 seconds\nOutput: PayLink private-value'),
    result('a', 'Wall time: 1.2 seconds'),
    call('a', 'rg pocket'), result('a', 'Wall time: 30 seconds'),
    call('c', 'other private-value'), result('c', 'Wall time: 10 seconds'),
  ]);
  assert.deepEqual(report.total, {
    calls: 2, seconds: 11.2, medianSeconds: 5.6, p90Seconds: 10, atLeast10s: 1, slowSeconds: 10,
  });
  assert.equal(report.categories.read.seconds, 1.2);
  assert.equal(report.categories.build.seconds, 10);
  assert.doesNotMatch(JSON.stringify(report), /private-value|paylink|pocket/i);
});

test('ignores incomplete, malformed and untimed records', t => {
  const report = sample(t, [
    '{', result('missing', 'Wall time: 10 seconds pocket'),
    call('a', 'pocket'), result('a', 'untimed'), call('b', 'pocket'),
  ]);
  assert.equal(report.total.calls, 0);
  assert.equal(report.total.medianSeconds, null);
});
