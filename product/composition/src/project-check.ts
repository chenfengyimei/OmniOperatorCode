import type { ModelSource } from '@omnioperator/rt-gateway';
import { matchesProjectCheck, requestedProjectCheck } from './project-command.js';
import type { DiagnosticShell } from './diagnostics.js';
import { checkReceipt, type proposedCheck } from './worker-repair.js';

type Request = Parameters<ModelSource['stream']>[0];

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

export function projectCheckProgress(input: string, files: readonly string[], shell: DiagnosticShell) {
  const request = requestedProjectCheck(input, files, shell);
  if (!request) return;
  const { command } = request;
  const atRoot = request.nearest
    ? rootPackage(files, shell)
    : (cwd: unknown) => cwd === undefined || cwd === '.';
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
      matchesProjectCheck(args['command'], command, shell) &&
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
          'The requested project check failed with exit ' +
          last.exit +
          '. Inspect its diagnostic, read and fix the source, then recheck. Do not report success or repeat an unchanged failure.',
      };
    return;
  };
}
