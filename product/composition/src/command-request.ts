import { toolchainCommand, toolchainPrograms } from '@omnioperator/cp-core';
import { publicPath } from '@omnioperator/product-core';
import { requestBody } from './build-target.js';

export type ExecutionRequestKind = 'command' | 'test';
export const excludedCommandPath = /(?:^|\/)(?:node_modules|vendor|dist|build|out|generated|\.[^/]+)\//i;

// Match a program token, never a prefix of a path, package or prose. This
// selects a read-only lane, not an assertion that the selected guest has it.
const programs = new Set(
  [
    ...toolchainPrograms.bash,
    ...toolchainPrograms.powershell,
    'shell',
    'cmd',
    'bun',
    'cc',
    'c++',
    'clang',
    'clang++',
    'ls',
    'pwd',
    'dir',
    'cat',
    'echo',
    'whoami',
    'uname',
    'which',
    'where',
    'printf',
  ].map((name) => name.toLowerCase()),
);
function program(name: string) {
  const token = name.toLowerCase();
  return programs.has(token) || (token.endsWith('.exe') && programs.has(token.slice(0, -4)));
}
const shellVersion =
  /^(?:\$PSVersionTable(?:\.PSVersion(?:\.ToString\(\))?)?|cmd(?:\.exe)? (?:\/d )?\/c ver)$/i;

// Version queries do not need source files. Only a single invocation with
// no other operands can omit the usual project inputs.
export function versionOnly(text: string) {
  const invocation =
    /^(?:(?:请|帮我|只|运行|执行|查询|查看|显示|\/run|\/shell|\/bash|\/powershell|run|please|check)\s*)*([\w.+-]+)\s+(?:--?version|-v|版本|version)[。？！?!]?$/i.exec(
      text,
    );
  return (
    shellVersion.test(text.replace(/^\/(?:run|shell|powershell)[ \t]+/i, '')) ||
    (!!invocation?.[1] && program(invocation[1]))
  );
}

export function toolchainRequest(input: string) {
  const text = requestBody(input);
  return (
    text === toolchainCommand ||
    /^(?:\/(?:tools|toolchain)|(?:请|帮我)?(?:检查|查询|检测)(?:当前)?(?:环境的)?工具链[。？！?!]?)$/i.test(
      text,
    )
  );
}

export function executionDeclined(text: string) {
  return /(?:不要|不用|不必|禁止|无需|别|不允许)\s*(?:(?:在|进入)[^，。；\n]{1,514})?(?:运行|执行|跑|调用)|\b(?:do not|don't|never|without)\s+(?:in\s+[^,.;\n]{1,514}\s+)?(?:run|execut)/i.test(
    text,
  );
}

// A directory hint is data, never a command. Ignore quoted sources, paths
// with shell syntax and ambiguous instructions involving multiple folders.
function directoryHint(text: string) {
  const matches = text.matchAll(
    /(?:在|进入|\bin\b)[ \t]*(?:(['"`])([\p{L}\p{M}\p{N} _.\-\\/]{1,514})\1|“([\p{L}\p{M}\p{N} _.\-\\/]{1,514})”|([\p{L}\p{M}\p{N}_.\-\\/]{1,514}?))(?:[ \t]*(?:子?目录(?:下|中)?|文件夹(?:下|中)?|(?:sub)?directory\b))?(?:[ \t]*[,，])?[ \t]*(?:运行|执行|调用|跑|run\b|execute\b)/giu,
  );
  let hint: { name: string; leading: boolean; prefix: number } | undefined;
  for (const match of matches) {
    const raw = match[2] ?? match[3] ?? match[4];
    if (!raw) return;
    const name = raw.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
    if (
      name.length > 512 ||
      !publicPath(name) ||
      name.split('/').some((p) => p.startsWith(' ')) ||
      excludedCommandPath.test(name + '/') ||
      (hint && hint.name !== name)
    )
      return;
    const leading = match.index === 0;
    // Unquoted prose such as 在修复后运行 must still be scanned for edits.
    const path = !match[4] || /^[\w./\\-]+$/.test(raw);
    hint ??= { name, leading, prefix: leading && path ? match[0].length : 0 };
  }
  return hint;
}

export function commandDirectory(message: string) {
  const text = requestBody(message);
  return executionDeclined(text) ? undefined : directoryHint(text)?.name;
}

function action(text: string) {
  return text.replace(/^(?:(?:请你?|帮我|麻烦你?|直接|仅|只|先|在终端中?|能否|please\b|can you\b)\s*)+/i, '');
}

// A direct script request needs its imports too. Match the launch position,
// not a filename passed to a reader such as cat or Get-Content.
export function directScript(text: string) {
  const request = action(text);
  const line = request.replace(
    /^(?:(?:运行|执行|调用|跑)\s*(?:脚本\s*)?|(?:run|execute|invoke)\s+(?:script\s+)?)(?:&\s*)?/i,
    '',
  );
  if (line === request && !/^\.[\\/]/.test(line)) return false;
  return /^(?:"[^"\r\n]+|'[^'\r\n]+|[^\s"';&|]+)\.(?:sh|bash|zsh|ps1|cmd|bat|[cm]?[jt]s|py)(?=$|[\s"'，。；、;&|])/i.test(
    line,
  );
}

// Mask only command operands when scanning for a second, editable goal.
// This string is never sent to a shell or used to grant access to a file.
function withoutOperands(text: string) {
  return text
    .replace(/^((?:运行|执行|调用|跑|run\b|execute\b)?\s*)patch(?=\s+-)/i, '$1')
    .replace(
      /\b(?:bash|sh|zsh|cmd|pwsh|powershell|node|python3?)(?:\.exe)?[ \t]+(?:-[a-z]*c|-command|\/c|-e)[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*')/gi,
      ' ',
    )
    .replace(/\b(?:node(?:\.exe)?[ \t]+--run|(?:npm|pnpm|yarn)[ \t]+run)(?:=|[ \t]+)[\w:./@-]+/gi, ' ')
    .replace(/\b(?:npm|pnpm|yarn)[ \t]+(?:add|remove|update|upgrade|patch)\b/gi, ' ')
    .replace(/\b(?:echo|printf|Write-Output)[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*')/gi, ' ')
    .replace(/(?<!\S)--?[\w-]+(?:=[\w:./@-]+)?/g, ' ')
    .replace(/"[^"\r\n]+\.[a-z0-9]+"|'[^'\r\n]+\.[a-z0-9]+'/gi, ' ')
    .replace(
      /(?:(?<![\p{L}\p{M}\p{N}_./\\-])|(?<=运行|执行|调用|脚本|跑))(?:[a-z0-9_./\\-]|\p{Script=Han}+(?=[./\\]))[\p{L}\p{M}\p{N}_./\\-]*?\.[a-z0-9]+(?![a-z0-9_./\\-])/giu,
      ' ',
    );
}

// Classify the current instruction only. A pasted source reference or a
// mention of a language, shell or version in a development goal isn't an
// authorization to run that text. The model still proposes structured calls.
export function executionRequestKind(input: string): ExecutionRequestKind | undefined {
  const text = requestBody(input);
  if (!text || executionDeclined(text)) return;
  if (toolchainRequest(text)) return 'command';
  if (/^\/(?:shell|bash|powershell|run)\b/i.test(text)) return 'command';
  if (/^\/test(?:\s|$)/i.test(text)) return 'test';
  const request = action(text);
  // A quoted path like "fix api" is not an instruction to change code.
  // Still check the entire requested action for an edit or repair.
  const directory = directoryHint(request);
  const goal = withoutOperands(request.slice(directory?.prefix ?? 0))
    .trimStart()
    .replace(/\bWrite-(?:Output|Host|Error|Warning|Verbose|Debug|Information)\b/gi, '')
    .replace(/\bgit\s+(?:add|remove|restore|patch)\b/gi, 'git')
    .replace(
      /(?:不要|无需|不用|不必|不允许|禁止|别|不)\s*(?:修改|改动?|编辑|写入|写|创建|修复)|\b(?:do not|don't|without|no)\s+(?:changes?|edit(?:ing)?|modif(?:y|ying)|writ(?:e|ing)|fix(?:es)?)/gi,
      '',
    );
  if (
    /修改|修复|开发|实现|新增|创建|新建|编辑|重写|改为|改成|改动|改一下|删除|添加|增加|优化|重构|更新|升级|调整|替换|完善|写|搭建|制作|设计|做一|生成|修正|修一下|\b(?:implement|fix|edit|create|rewrite|develop|modify|change|add|remove|delete|update|upgrade|refactor|write|patch|improve)\b|^build\s+(?:a|an|me)\b/i.test(
      goal,
    )
  )
    return;

  // A directory before the verb used to fall through to an editable job.
  // Explicit directory commands run through the read-only terminal. A fixed
  // configured suite cannot promise to use an arbitrary working directory.
  if (directory?.leading || directScript(request) || shellVersion.test(request)) return 'command';
  const command = (name: string) =>
    program(name) || /^(?:Get|Test|Measure|Select|Write|Resolve)-[a-z]+$/i.test(name);
  const names = request.match(/[\w.+-]+/g) ?? [];
  const run = /^(?:运行|执行|调用|跑|run\b|execute\b)/i.test(request);
  if (
    run ||
    /^(?:使用|用|检查|测试|验证|查看|查询|显示|列出|check\b|test\b|verify\b|show\b|use\b)/i.test(request)
  ) {
    if (names.some(command) || /终端|命令|脚本|版本|\b(?:commands?|scripts?|version)\b/i.test(request))
      return 'command';
    if (/测试|校验|验证|\b(?:tests?|check|verify)\b/i.test(request)) return 'test';
    if (run) return 'command';
  }
  if (
    names[0] &&
    request.startsWith(names[0]) &&
    command(names[0]) &&
    !/^[\\/]/.test(request.slice(names[0].length))
  )
    return 'command';
  return;
}
