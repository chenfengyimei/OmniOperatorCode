import type { ModelSource } from '@omnioperator/rt-gateway';
import { executionDeclined } from './agent-capabilities.js';
import { requestBody } from './build-target.js';
import type { DiagnosticShell } from './diagnostics.js';
import { checkReceipt, type proposedCheck } from './worker-repair.js';

type Request = Parameters<ModelSource['stream']>[0];

// A requested root package check and the built-in unit suite are different
// observations. Never turn user text into executable arguments. The Worker
// proposes an ordinary CP command, and only its bound result counts.
export function requestedPackageCheck(input: string) {
  const text = requestBody(input);
  if (
    executionDeclined(text) ||
    /(?:如果|假如|仅当|视情况|不需要|不必|无需|不要|禁止|别|例如|示例|比如|\b(?:if|unless|optional|example|skip|avoid|instead)\b)/i.test(
      text,
    )
  )
    return;
  const tasks = [...text.matchAll(/\bnode\s+--run(?:=|[ \t]+)([\w:./@-]+)/g)];
  const task = tasks[0];
  if (!task || tasks.length !== 1 || !task[1] || !/^(?:check|test|build|typecheck|lint)$/.test(task[1]))
    return;
  const lead = text.slice(0, task.index).trimEnd();
  const tail = text.slice(task.index + task[0].length);
  if (
    !/(?:修改后|改完后?|完成后|[\w./-]\s+后|然后|随后|再|并|\bafter editing[ ,]*|\bthen\s+)\s*(?:先)?(?:运行|执行|跑|run)\s*[\x60"']?$/i.test(
      lead,
    ) ||
    !/^[\x60"']?(?:$|[。，、！,.!]|\s+[\p{Script=Han}]|\s+(?:and|then)\b)/iu.test(tail)
  )
    return;
  return 'node --run ' + task[1];
}

// Node and the Windows adapter run the nearest package script. A subdirectory
// can reach the root task, but a nested package with the same name cannot.
function rootPackage(files: readonly string[], shell: DiagnosticShell) {
  const normalize = (file: string) => (shell === 'powershell-v1' ? file.toLowerCase() : file);
  const approved = files.map(normalize);
  const manifests = new Set(approved.filter((file) => file.endsWith('/package.json')));
  return (cwd: unknown, touched: ReadonlySet<string>) => {
    if (cwd === undefined || cwd === '.') return true;
    if (typeof cwd !== 'string') return false;
    const path = normalize(cwd);
    const prefix = path + '/';
    if (
      !approved.some((file) => file.startsWith(prefix)) &&
      !Array.from(touched).some((file) => normalize(file).startsWith(prefix))
    )
      return false;
    for (const file of touched) {
      const name = normalize(file);
      if (name.endsWith('/package.json') && prefix.startsWith(name.slice(0, -'package.json'.length)))
        return false;
    }
    let dir = path;
    while (dir) {
      if (manifests.has(dir + '/package.json')) return false;
      dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/')));
    }
    return true;
  };
}

export function packageCheckProgress(command: string, files: readonly string[], shell: DiagnosticShell) {
  const atRoot = rootPackage(files, shell);
  let last: { candidate: string; exit: number } | undefined;
  let blocked = false;
  return (
    req: Request,
    prior: ReturnType<typeof proposedCheck>,
    candidate: string | undefined,
    touched: ReadonlySet<string>,
  ) => {
    if (!candidate && !blocked) return;
    const args = prior?.motion.args;
    if (
      candidate &&
      prior?.motion.name === 'bash' &&
      typeof args?.['command'] === 'string' &&
      args['command'].trim().replace(/^node[ \t]+--run(?:=|[ \t]+)/, 'node --run ') === command &&
      atRoot(args['cwd'], touched) &&
      args['stdin'] === undefined
    ) {
      const result = checkReceipt(req, prior.motion, prior.id, candidate);
      if (!result || result.exit === null) blocked = true;
      else last = { candidate, exit: result.exit };
    }
    if (blocked)
      return {
        blocked,
        hint: 'The requested project check has no confirmed result. Do not repeat it or claim success. Report the missing evidence.',
      };
    if (!last || last.candidate !== candidate)
      return {
        blocked,
        hint:
          'The user requested a separate project check after editing. Call bash with ' +
          JSON.stringify({ command, cwd: '.' }) +
          ' on this candidate before unit. A unit result cannot replace the requested script.',
      };
    if (last.exit !== 0)
      return {
        blocked,
        hint:
          'The requested package check failed with exit ' +
          last.exit +
          '. Inspect its diagnostic, read and fix the source, then recheck. Do not report success or repeat an unchanged failure.',
      };
    return;
  };
}
