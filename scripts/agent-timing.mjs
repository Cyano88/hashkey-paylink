import { openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// node scripts/agent-timing.mjs <local-rollout.jsonl>
// Samples complete pairs within 36 evenly spaced windows. Large records, window
// edges and marker matching introduce selection bias. Times can overlap and
// include polling. These totals cannot establish CPU load or end-to-end latency.
const windowBytes = 10_000_000;
const windows = 36;
const project = /paylink|pocket/i;
const categories = [
  ['wait', /"name":"wait"|write_stdin/i],
  ['network', /web__|curl\.exe|invoke-restmethod|invoke-webrequest|railway|ssh |gh /i],
  ['build', /gradlew|npm(?:\.cmd)? (?:run|test)|npx(?:\.cmd)? tsc/i],
  ['read', /get-content|\brg |git status|git diff|select-string|get-childitem|test-path/i],
  ['shell', /exec_command/i],
  ['patch', /apply_patch/i],
];

function summarize(values) {
  values.sort((a, b) => a - b);
  const slow = values.filter(v => v >= 10);
  const sum = list => Number(list.reduce((a, b) => a + b, 0).toFixed(2));
  return {
    calls: values.length, seconds: sum(values),
    medianSeconds: values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2 : null,
    p90Seconds: values[Math.ceil(values.length * 0.9) - 1] ?? null,
    atLeast10s: slow.length, slowSeconds: sum(slow),
  };
}

export function profile(path) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error();
    const size = stat.size;
    const count = Math.min(windows, Math.max(1, Math.ceil(size / windowBytes)));
    const buffer = Buffer.allocUnsafe(Math.min(size, windowBytes));
    const seen = new Set();
    const groups = new Map();
    let bytesRead = 0;
    for (let i = 0; i < count; i++) {
      const offset = size <= windows * windowBytes
        ? i * windowBytes : Math.min(size - windowBytes, Math.floor((i + 0.5) * size / count));
      const len = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
      bytesRead += len;
      const chunk = buffer.subarray(0, len);
      const pending = new Map();
      let start = offset ? chunk.indexOf(10) + 1 : 0;
      while (start < len) {
        const end = chunk.indexOf(10, start);
        if (end < 0) break;
        const row = chunk.subarray(start, end);
        start = end + 1;
        if (!row.subarray(0, 512).includes('"call_id"') || row.length > 1_000_000) continue;
        let payload;
        try { payload = JSON.parse(row.toString()).payload; } catch { continue; }
        const id = payload?.call_id;
        if (typeof id !== 'string' || seen.has(id)) continue;
        if (['custom_tool_call', 'function_call'].includes(payload.type)) {
          const prefix = row.subarray(0, 8000).toString();
          const category = categories.find(([, pattern]) => pattern.test(prefix))?.[0] ?? 'other';
          pending.set(id, { category, match: project.test(prefix) });
        } else if (['custom_tool_call_output', 'function_call_output'].includes(payload.type)) {
          const call = pending.get(id);
          if (!call) continue;
          pending.delete(id);
          seen.add(id);
          if (!call.match && !project.test(row.subarray(0, 50000).toString())) continue;
          const output = Array.isArray(payload.output) ? payload.output[0]?.text : payload.output;
          if (typeof output !== 'string') continue;
          const seconds = Number(output.slice(0, 500).match(/Wall time:?\s+(\d+(?:\.\d+)?) seconds/i)?.[1]);
          if (!Number.isFinite(seconds)) continue;
          if (!groups.has(call.category)) groups.set(call.category, []);
          groups.get(call.category).push(seconds);
        }
      }
    }
    return {
      size, bytesRead, total: summarize([...groups.values()].flat()),
      categories: Object.fromEntries([...groups].map(([key, values]) => [key, summarize(values)])),
    };
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(profile(process.argv[2]), null, 2));
  } catch {
    console.error('Provide a readable local session JSONL file.');
    process.exitCode = 1;
  }
}
