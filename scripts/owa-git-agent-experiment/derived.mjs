import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function gitAgentModelTimeByRun(directory) {
  const result = new Map();
  let runDirectories;
  try {
    runDirectories = readdirSync(join(directory, 'runs'), { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of runDirectories) {
    if (!entry.isDirectory()) continue;
    const path = join(directory, 'runs', entry.name, 'session-usage.jsonl');
    let lines;
    try {
      lines = readFileSync(path, 'utf8').split(/\r?\n/u).filter(Boolean);
    } catch {
      result.set(entry.name, 0);
      continue;
    }
    const total = lines.reduce((sum, line) => {
      try {
        const row = JSON.parse(line);
        return row.session_type === 'git_agent' ? sum + Number(row.latency_ms ?? 0) : sum;
      } catch {
        return sum;
      }
    }, 0);
    result.set(entry.name, total);
  }
  return result;
}
