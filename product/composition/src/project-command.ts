import { publicPath } from '@omnioperator/product-core';
import { requestBody } from './build-target.js';
import { excludedCommandPath, executionDeclined } from './command-request.js';
import type { DiagnosticShell } from './diagnostics.js';

// Match a literal for evidence comparison only. No chat string is submitted
// for execution. The developer still proposes an ordinary scoped CP call.
const packageTask =
  /\b(?:(?:node[ \t]+--run(?:=|[ \t]+)|(?:npm|pnpm|yarn)[ \t]+run[ \t]+)[\w:@/-]+|(?:npm|pnpm|yarn)[ \t]+test\b)/;
const launcher =
  /(\b(?:bash|sh|zsh|node|python3?|powershell(?:\.exe)?[ \t]+-File|cmd(?:\.exe)?[ \t]+\/c)|&)[ \t]+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([\p{L}\p{N}\p{M}_./\\-]+[\p{L}\p{N}]))/u;
const invocation = new RegExp(packageTask.source + '|' + launcher.source, 'gu');
const script = new RegExp('^' + launcher.source + '$', 'u');
const packageCommand =
  /^(npm|pnpm|yarn)(?:[ \t]+(?:--offline|--silent|--no-fund|--no-audit|--ignore-scripts))*[ \t]+(?:run[ \t]+([\w:@/-]+)|test)$/;

function packageLiteral(text: string) {
  const match = packageCommand.exec(text);
  if (!match) return;
  const manager = match[1];
  const task = match[2];
  return {
    command: task ? manager + ' run ' + task : manager + ' test',
    file: 'package.json',
    nearest: false,
  };
}

function literal(text: string, shell: DiagnosticShell) {
  const packageRun = packageLiteral(text);
  if (packageRun) return packageRun;
  const task = /^(node[ \t]+--run|(?:npm|pnpm|yarn)[ \t]+run)(?:=|[ \t]+)([\w:@/-]+)$/.exec(text);
  if (task?.[1] && task[2]) {
    if (text.includes('=') && !text.startsWith('node')) return;
    if (!/^(?:check|test|build|typecheck|lint|verify|validate)(?::[\w-]+)*$/.test(task[2])) return;
    const name = task[1].replace(/[ \t]+/, ' ');
    return { command: name + ' ' + task[2], file: 'package.json', nearest: name === 'node --run' };
  }
  const parts = script.exec(text);
  const program = parts?.[1]?.replace(/[ \t]+/g, ' ');
  const raw = parts?.[2] ?? parts?.[3] ?? parts?.[4];
  if (!program || !raw || raw.length > 512 || !/^[\p{L}\p{N}\p{M}_./\\ -]+$/u.test(raw)) return;
  const windows = shell === 'powershell-v1';
  if (!windows && raw.includes('\\')) return;
  const path = raw.replaceAll('\\', '/');
  const file = path.replace(/^\.\//, '');
  if (!publicPath(file) || excludedCommandPath.test(file) || file.startsWith('-')) return;
  const supported =
    (program === 'node' && /\.[cm]?js$/.test(file)) ||
    (!windows &&
      (((program === 'bash' || program === 'sh') && /\.(?:sh|bash)$/.test(file)) ||
        (program === 'zsh' && /\.(?:sh|zsh)$/.test(file)) ||
        (/^python3?$/.test(program) && file.endsWith('.py')))) ||
    (windows &&
      ((/^(?:powershell(?:\.exe)? -File|&)$/.test(program) && /\.ps1$/i.test(file)) ||
        (/^cmd(?:\.exe)? \/c$/.test(program) && /\.(?:cmd|bat)$/i.test(file))));
  if (!supported || (program === '&' && !path.startsWith('./'))) return;
  const relative = program === '&' ? './' + file : file;
  const argument = relative.includes(' ') ? '"' + relative + '"' : relative;
  return { command: program + ' ' + argument, file, nearest: false };
}

export function requestedProjectCheck(input: string, files: readonly string[], shell: DiagnosticShell) {
  const text = requestBody(input);
  if (
    executionDeclined(text) ||
    /(?:如果|假如|仅当|视情况|例如|示例|比如|(?:不需要|不必|无需|不要|禁止|别)(?!\s*(?:修改|编辑|改动|更改|委派|调用子代理))|\b(?:if|unless|optional|example|skip|avoid|instead)\b)/i.test(
      text,
    )
  )
    return;
  const tasks = [...text.matchAll(invocation)];
  const task = tasks[0];
  if (!task || tasks.length !== 1) return;
  const lead = text.slice(0, task.index).trimEnd();
  const prefix =
    /(?:修改后|改完后?|完成后|[\w./-]\s+后|然后|之后|随后|再|并|\bafter editing[ ,]*|\b(?:then|and)\s+)\s*(?:先)?(?:运行|执行|跑|run\b)\s*([\x60"']?)$/i.exec(
      lead,
    );
  if (!prefix) return;
  const quote = prefix[1] ?? '';
  const tail = text.slice(task.index + task[0].length);
  if (
    !tail.startsWith(quote) ||
    !/^(?:$|[。，、！]|[,.!](?=\s|$)|\s+[\p{Script=Han}]|\s+(?:and|then)\b)/iu.test(tail.slice(quote.length))
  )
    return;
  const check = literal(task[0], shell);
  return check && files.includes(check.file) ? check : undefined;
}

export function matchesProjectCheck(command: string, expected: string, shell: DiagnosticShell) {
  return literal(command.trim(), shell)?.command === expected;
}
