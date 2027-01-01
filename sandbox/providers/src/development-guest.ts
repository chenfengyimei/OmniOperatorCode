/** Immutable SB06 entry file. Staged as /work/start.mjs, never imported into the host. */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';

// This file is copied as a standalone guest entry point. Keep these limits
// inline so the copied script never depends on a host-side module path.
const inputLimits = { count: 65536, file: 256 * 1024 * 1024, total: 2 * 1024 * 1024 * 1024 } as const;
const maxDiagnosticBytes = 16 * 1024;
const diagnosticTimeoutMs = 55 * 60_000;
const extendedTestWindowMs = 30 * 60_000;
const windows = process.platform === 'win32';
const workRoot = process.cwd();
const outputRoot = join(workRoot, 'out');
const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
const systemPowerShell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const nodeDirectory = dirname(process.execPath);
// cmd.exe and package scripts resolve the same inbox interpreter as the
// outer shell. Do not copy the interactive user's PATH or module folders.
const windowsPath = [nodeDirectory, join(systemRoot, 'System32'), dirname(systemPowerShell)]
  .filter((path) => !path.includes(';'))
  .join(';');
const compiler = windows
  ? join(nodeDirectory, '..', 'compiler', 'lib', 'tsc.js')
  : '/usr/share/typescript/lib/tsc.js';

// Standalone decoder for the host's CP12 diagnostic invocation. Never pass
// fragments as positional arguments or accept a partial script as a command.
export function diagnosticArgs(args: unknown, windows: boolean): string[] {
  const flags = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive']
    : ['--noprofile', '--norc', '-o', 'pipefail'];
  if (!Array.isArray(args) || !isDeepStrictEqual(args.slice(0, flags.length), flags)) throw Error();
  const [mode, ...payload] = args.slice(flags.length);
  const run = windows ? '-Command' : '-c';
  const split = mode === '--omni-script-v1';
  const digest = split ? payload.shift() : undefined;
  if (split ? payload.length < 2 || payload.length > 3 : mode !== run || payload.length !== 1) throw Error();
  for (const [i, part] of payload.entries()) {
    if (typeof part !== 'string' || !part.isWellFormed() || part.includes('\0')) throw Error();
    const size = Array.from(part).length;
    if (!size || size > 4096 || (i < payload.length - 1 && size !== 4096)) throw Error();
  }
  const script = payload.join('');
  if (
    !script.trim() ||
    Array.from(script).length > 12000 ||
    (split && createHash('sha256').update(script).digest('hex') !== digest)
  )
    throw Error();
  return [...flags, run, script];
}

// Older paired images contain the pinned compiler but no PATH entry.
// Keep the wrappers in this isolated command, without changing the host,
// mounting other installations or writing to the source tree.
function bashArguments(args: string[]) {
  const init = [
    // Allocate a PTY only inside this disposable job. util-linux script
    // returns the child status. Quote argv for Bash, suppress input echo
    // and do not create the default typescript transcript in the project.
    'if test -x /usr/bin/script; then',
    '  omni-tty() {',
    '    if (( !$# )); then printf "%s\\n" "usage: omni-tty program [args...]" >&2; return 2; fi',
    '    local cmd; printf -v cmd "%q " "$@" || return 2',
    '    SHELL=/usr/bin/bash TERM=dumb /usr/bin/script --quiet --return --echo never --command "exec -- $cmd" /dev/null',
    '  }',
    'fi',
    'if ! command -v tsc >/dev/null && test -f /usr/share/typescript/lib/tsc.js; then tsc() { /usr/bin/node /usr/share/typescript/lib/tsc.js "$@"; }; fi',
    'if ! command -v python >/dev/null && test -x /usr/bin/python3; then python() { /usr/bin/python3 "$@"; }; fi',
    'if test -x /usr/bin/rustc && test -d /usr/lib/rustlib && ! test -e /usr/lib/omni/rustc; then rustc() { local arg; for arg do case "$arg" in --sysroot|--sysroot=*) /usr/bin/rustc "$@"; return;; esac; done; /usr/bin/rustc --sysroot=/usr "$@"; }; fi',
  ];
  return [...args.slice(0, -1), [...init, args.at(-1)].join('\n')];
}

// Windows bsdtar may read archives but fail to walk files in an AppContainer
// (GetDiskFreeSpace on the volume root). Stream the selected files to a ZIP
// first. For TAR, ask the system tool to convert that archive explicitly.
// Never shadow tar.exe or replay a failed command through another tool.
const windowsArchives = String.raw`
function Resolve-OmniArchivePath([string]$Name) {
  if (!$Name -or $Name -match '(^[\\/]|:|(^|[\\/])\.\.([\\/]|$))') { throw 'Use a relative archive path' }
  $basePath = $PWD.ProviderPath.TrimEnd([char]92)
  $full = [IO.Path]::GetFullPath([IO.Path]::Combine($basePath,$Name))
  if ($full -ne $basePath -and !$full.StartsWith($basePath+'\',[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Outside working directory'
  }
  return $full
}
function omni-pack([string]$Source,[string]$Destination) {
  $src = Resolve-OmniArchivePath $Source
  $dest = Resolve-OmniArchivePath $Destination
  if ($args.Count -or $dest -notmatch '\.(zip|tar|tar\.gz|tgz)$') { throw 'Usage: omni-pack source archive.zip|.tar|.tar.gz' }
  if ([IO.File]::Exists($dest) -or [IO.Directory]::Exists($dest)) { throw 'Destination exists' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $scratch = [IO.Path]::Combine([IO.Path]::GetDirectoryName($env:OMNI_START),[Guid]::NewGuid().ToString('N'))
  $zip = $scratch+'.zip'
  $tar = $scratch+'.tar'
  try {
    if ([IO.Directory]::Exists($src)) {
      [IO.Compression.ZipFile]::CreateFromDirectory($src,$zip)
    } else {
      $archive = [IO.Compression.ZipFile]::Open($zip,'Create')
      try { $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$src,[IO.Path]::GetFileName($src)) }
      finally { $archive.Dispose() }
    }
    if ($dest -match '\.zip$') { [IO.File]::Move($zip,$dest) }
    else {
      $flags = if ($dest -match '\.tar$') { '-cf' } else { '-czf' }
      & tar.exe $flags $tar ('@'+$zip)
      if ($LASTEXITCODE -ne 0) { throw 'TAR conversion failed' }
      [IO.File]::Move($tar,$dest)
    }
  } finally {
    [IO.File]::Delete($zip)
    [IO.File]::Delete($tar)
  }
}
function omni-unzip([string]$Source,[string]$Destination) {
  $src = Resolve-OmniArchivePath $Source
  $dest = Resolve-OmniArchivePath $Destination
  if ($args.Count -or [IO.File]::Exists($dest) -or [IO.Directory]::Exists($dest)) { throw 'Use a new directory' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($src)
  try {
    foreach ($entry in $archive.Entries) { $null = Resolve-OmniArchivePath $entry.FullName }
    [IO.Compression.ZipFileExtensions]::ExtractToDirectory($archive,$dest)
  } finally { $archive.Dispose() }
}
`;

// A fresh Windows PowerShell 5.1 process does not inherit loaded cmdlets.
// Keep this initializer independent of paths supplied by the project. It
// is also consumed inside cmd.exe double quotes, so no double quotes,
// percent substitutions or job-specific command text may appear here.
const windowsShellInit =
  "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; " +
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; ' +
  "Import-Module ($PSHOME+'\\Modules\\Microsoft.PowerShell.Management\\Microsoft.PowerShell.Management.psd1') -ErrorAction Stop; " +
  "Import-Module ($PSHOME+'\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop; " +
  // A full C:\Users\... location probes each private ancestor instead.
  '$null=New-PSDrive -Name Work -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) -ErrorAction Stop; ' +
  "Set-Location -LiteralPath 'Work:\\' -ErrorAction Stop; " +
  "if ($PWD.ProviderPath.TrimEnd([char]92) -ne [Environment]::CurrentDirectory) { throw 'Location' }; ";

function windowsEnvironment() {
  const temp = process.env['TEMP'];
  if (!temp || !/^[a-z]:\\Windows$/i.test(systemRoot)) throw Error('system directories');
  return {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    SystemDrive: systemRoot.slice(0, 2),
    ComSpec: join(systemRoot, 'System32', 'cmd.exe'),
    PROCESSOR_ARCHITECTURE: 'AMD64',
    OS: 'Windows_NT',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    ProgramFiles: join(systemRoot.slice(0, 3), 'Program Files'),
    ProgramData: join(systemRoot.slice(0, 3), 'ProgramData'),
    PSModulePath: join(dirname(systemPowerShell), 'Modules'),
    // Do not depend on a writable desktop profile or its module cache.
    PSModuleAnalysisCachePath: join(temp, 'ModuleAnalysisCache'),
    LOCALAPPDATA: temp,
    APPDATA: temp,
    NODE_OPTIONS: '--preserve-symlinks-main --preserve-symlinks',
    USERPROFILE: temp,
    HOME: temp,
    TEMP: temp,
    TMP: temp,
    PATH: windowsPath,
    CI: '1',
    LANG: 'C',
    TZ: 'UTC',
  };
}

// Recognize only a standalone package command with literal arguments.
// Expressions, redirection, substitution and pipelines belong to the
// requested interpreter, never a second pass through a package script.
export function windowsPackageCommand(line: string) {
  const match =
    /^[ \t]*node(?:\.exe)?[ \t]+--run(?:[ \t]+|=)([a-z0-9_][\w:.@/-]*)(?:[ \t]+(--)(?=[ \t]|$))?[ \t]*/i.exec(
      line,
    );
  const name = match?.[1];
  if (!match || !name || !match[0].includes('--run')) return;
  const offset = match[0].length;
  if (offset === line.length) return { name, suffix: '' };
  if (!match[2]) return;
  const arg = /(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^ \t\r\n"']+))(?=[ \t]|$)[ \t]*/y;
  arg.lastIndex = offset;
  const parts = [];
  while (arg.lastIndex < line.length) {
    const token = arg.exec(line);
    if (!token) return;
    const value = token[1] ?? token[2] ?? token[3];
    if (value === undefined || !/^[\p{L}\p{M}\p{N} _.:/@,=+\\-]*$/u.test(value)) return;
    // Escape final backslashes before the Windows argv closing quote.
    parts.push(' "' + value.replace(/\\+$/, (slashes) => slashes + slashes) + '"');
  }
  return { name, suffix: parts.join('') };
}

// Node 24's native --run walks every parent up to the drive root. A
// disposable AppContainer cannot inspect those ancestors. Resolve a
// standalone named script in this materialized copy only, before launch.
// A failed script is never retried through another interpreter.
function windowsPackageRun(args: string[], root: string, cwd: string) {
  const parsed = windowsPackageCommand(args.at(-1) ?? '');
  if (!parsed) return;
  const { name, suffix } = parsed;
  const failure = (message: string) => ({
    cwd,
    args: [...args.slice(0, -1), "[Console]::Error.WriteLine('" + message + "'); exit 1"],
    env: {},
  });
  let dir = cwd;
  while (true) {
    if (dir !== root && !dir.startsWith(root + '\\')) throw Error('outside package root');
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      try {
        const scripts = JSON.parse(readFileSync(manifest, 'utf8')).scripts;
        const script = scripts && Object.hasOwn(scripts, name) ? scripts[name] : undefined;
        if (typeof script !== 'string' || !script.trim()) return failure('Missing package script.');
        if (!script.isWellFormed() || /[\r\n\0]/.test(script)) return failure('Invalid package script.');
        if (script.length + suffix.length > 8191)
          return failure('Package command exceeds the cmd.exe line limit.');
        // PowerShell's stop-parsing token passes the selected script to
        // the pinned cmd interpreter without evaluating it as PowerShell.
        return {
          cwd: dir,
          args: [
            ...args.slice(0, -1),
            '& $env:ComSpec --% /d /s /c "%OMNI_RUN_COMMAND%"\nexit $LASTEXITCODE',
          ],
          env: {
            OMNI_RUN_COMMAND: script + suffix,
            NODE_RUN_PACKAGE_JSON_PATH: manifest,
            NODE_RUN_SCRIPT_NAME: name,
          },
        };
      } catch {
        return failure('Invalid package.json.');
      }
    }
    if (dir === root) return failure('Missing package.json.');
    dir = dirname(dir);
  }
}

function localCandidate(root: string, files: [string, string][]) {
  // A disposable branch inside the guest only. No host object database, config, hooks or remotes.
  const env = {
    ...(windows ? windowsEnvironment() : { PATH: '/usr/bin:/bin', HOME: '/tmp' }),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
  };
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync(
      windows ? 'git.exe' : '/usr/bin/git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'protocol.allow=never',
        ...args,
      ],
      { cwd, env, encoding: 'utf8', timeout: 1300, maxBuffer: 8192, windowsHide: true },
    );
    if (r.status !== 0 || r.error) throw Error();
    return r.stdout.trim();
  };
  git(root, 'init', '--template=', '-b', 'base');
  git(root, 'add', '-Af', '--', '.');
  git(root, 'commit', '-qm', 'base');
  const base = git(root, 'rev-parse', 'HEAD');
  const wt = mkdtempSync(join(tmpdir(), 'task-'));
  git(root, 'worktree', 'add', '--quiet', '-b', 'task', wt, base);
  git(wt, 'rm', '-qrf', '--', '.');
  for (const [path, text] of files) {
    if (!path || path.split('/').some((x) => !x || x === '.' || x === '..' || x.toLowerCase() === '.git'))
      throw Error();
    const dest = join(wt, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text, { flag: 'wx', mode: 0o600 });
  }
  git(wt, 'add', '-Af', '--', '.');
  git(wt, 'commit', '-qm', 'candidate');
  const candidate = git(wt, 'rev-parse', 'HEAD'),
    tree = git(wt, 'rev-parse', 'HEAD^{tree}');
  git(root, 'merge-base', '--is-ancestor', base, candidate);
  if (git(root, 'rev-parse', 'HEAD') !== base || git(wt, 'status', '--porcelain')) throw Error();
  git(root, 'worktree', 'remove', wt);
  git(root, 'branch', '-D', 'task');
  return { base, candidate, tree, clean: !git(root, 'status', '--porcelain') };
}

function applyExactEdit(original: string, before: string, after: string) {
  const bom = original.startsWith('\uFEFF');
  const normal = (value: string) => value.replaceAll('\r\n', '\n');
  const rawBody = bom ? original.slice(1) : original;
  const bare = rawBody.replaceAll('\r\n', '');
  if (bare.includes('\r') || (rawBody.includes('\r\n') && bare.includes('\n'))) throw Error();
  const crlf = rawBody.includes('\r\n');
  const body = normal(rawBody);
  const from = normal(before);
  const to = normal(after);
  if (!from || from === to || to.includes('\r') || from.includes('\r') || body.indexOf(from) < 0)
    throw Error();
  const start = body.indexOf(from);
  // Match coding/core's exact replacement semantics, including overlapping
  // occurrences such as "aa" in "aaa".
  if (body.indexOf(from, start + 1) !== -1) throw Error();
  const updated = body.slice(0, start) + to + body.slice(start + from.length);
  if (updated.startsWith('\uFEFF')) throw Error();
  return (bom ? '\uFEFF' : '') + (crlf ? updated.replaceAll('\n', '\r\n') : updated);
}

const continuation = (value: number) => (value & 0xc0) === 0x80;
function readWindow(bytes: Buffer, offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length) throw Error();
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 16 * 1024) throw Error();
  let start = offset;
  while (start > 0 && start < bytes.length && continuation(bytes[start] ?? 0)) start--;
  let end = Math.min(bytes.length, start + limit);
  while (end > start && end < bytes.length && continuation(bytes[end] ?? 0)) end--;
  if (end === start && start < bytes.length) {
    end++;
    while (end < bytes.length && continuation(bytes[end] ?? 0)) end++;
  }
  return { start, end, bytes: bytes.subarray(start, end) };
}

// Preserve the exact canonical snapshot bytes without building a single
// potentially half-gigabyte JS string. Publish only a fully flushed state.
function writeState(key: string, files: [string, string][]) {
  if (files.length > inputLimits.count) throw Error();
  const temp = join(outputRoot, 'candidate-state.' + key);
  rmSync(temp, { force: true });
  const fd = openSync(temp, 'wx');
  let size = 0;
  let page = '';
  const append = (text: string) => {
    size += Buffer.byteLength(text);
    if (size > inputLimits.total) throw Error();
    page += text;
    if (page.length >= 256 * 1024) {
      writeFileSync(fd, page);
      page = '';
    }
  };
  try {
    append('{"files":[');
    for (const [i, entry] of files.entries()) {
      if (i) append(',');
      append(JSON.stringify(entry));
    }
    append(']}');
    if (page) writeFileSync(fd, page);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, join(outputRoot, 'candidate-state.json'));
}

// Read the state envelope incrementally. The host authenticates the complete
// file digest, while this scanner avoids materializing the complete JSON text
// before the guest can start its next operation.
function readStateFile(path: string, expected: string): [string, string][] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > inputLimits.total) throw Error();
    const digest = createHash('sha256');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const files: unknown[] = [];
    const chunk = Buffer.alloc(64 * 1024);
    const prefix = Buffer.from('{"files":[');
    let offset = 0,
      prefixOffset = 0,
      mode: 'prefix' | 'entries' | 'tail' = 'prefix',
      tailClosed = false,
      started = false,
      depth = 0,
      quoted = false,
      escaped = false,
      parts: Buffer[] = [],
      partBytes = 0;
    const whitespace = (byte: number) => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
    const append = (view: Buffer, start: number, end: number) => {
      if (end <= start) return;
      const part = view.subarray(start, end);
      partBytes += part.length;
      if (partBytes > inputLimits.total) throw Error();
      // The fixed read buffer is reused for every chunk.
      parts.push(Buffer.from(part));
    };
    while (offset < size) {
      const count = readSync(fd, chunk, 0, Math.min(chunk.length, size - offset), offset);
      if (count <= 0) throw Error();
      const view = chunk.subarray(0, count);
      digest.update(view);
      let segment = started ? 0 : -1;
      for (let i = 0; i < view.length; i++) {
        const byte = view[i] ?? 0;
        if (mode === 'prefix') {
          if (byte !== prefix[prefixOffset]) throw Error();
          prefixOffset++;
          if (prefixOffset === prefix.length) mode = 'entries';
          continue;
        }
        if (mode === 'tail') {
          if (tailClosed) {
            if (!whitespace(byte)) throw Error();
          } else if (whitespace(byte)) continue;
          else {
            if (byte !== 0x7d) throw Error();
            tailClosed = true;
          }
          continue;
        }
        if (!started) {
          if (whitespace(byte) || byte === 0x2c) continue;
          if (byte === 0x5d) {
            mode = 'tail';
            continue;
          }
          if (byte !== 0x5b) throw Error();
          started = true;
          depth = 1;
          quoted = false;
          escaped = false;
          parts = [];
          partBytes = 0;
          segment = i;
          continue;
        }
        if (quoted) {
          if (escaped) escaped = false;
          else if (byte === 0x5c) escaped = true;
          else if (byte === 0x22) quoted = false;
        } else if (byte === 0x22) quoted = true;
        else if (byte === 0x5b) depth++;
        else if (byte === 0x5d) {
          depth--;
          if (depth === 0) {
            append(view, segment, i + 1);
            const value = JSON.parse(decoder.decode(Buffer.concat(parts))) as unknown;
            if (!Array.isArray(value) || value.length !== 2) throw Error();
            files.push(value);
            started = false;
            segment = -1;
            parts = [];
            partBytes = 0;
          }
        }
      }
      if (started && segment >= 0) append(view, segment, view.length);
      offset += count;
    }
    if (prefixOffset !== prefix.length || started || mode !== 'tail' || !tailClosed) throw Error();
    if (digest.digest('hex') !== expected || files.length > inputLimits.count) throw Error();
    for (const entry of files) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        typeof entry[1] !== 'string' ||
        !entry[0].isWellFormed() ||
        !entry[1].isWellFormed() ||
        entry[1].includes('\0') ||
        Buffer.byteLength(entry[1]) > inputLimits.file
      )
        throw Error();
    }
    return files as [string, string][];
  } finally {
    closeSync(fd);
  }
}

function candidateFiles(value: unknown): [string, string][] {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Array.isArray((value as { files?: unknown }).files)
  )
    throw Error();
  return (value as { files: [string, string][] }).files;
}

async function stdio(root: string, server: string, config: { schema: unknown; tool: string; args: unknown }) {
  const child = spawn(process.execPath, [server], {
    cwd: root,
    env: windows ? windowsEnvironment() : { HOME: '/tmp', PATH: '/usr/bin:/bin' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const end = setTimeout(() => child.kill('SIGKILL'), 2800);
  child.stdin.on('error', () => child.kill('SIGKILL'));
  const stream = child.stdout[Symbol.asyncIterator]();
  let carry: Buffer = Buffer.alloc(0);
  async function send(method: string, params: unknown, id?: number) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (!id) return;
    while (!carry.includes(10)) {
      const chunk = await stream.next();
      if (chunk.done || carry.length + chunk.value.length > 16384) throw Error();
      carry = Buffer.concat([carry, chunk.value]);
    }
    const n = carry.indexOf(10);
    const row = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(carry.subarray(0, n)));
    carry = carry.subarray(n + 1);
    if (row.jsonrpc !== '2.0' || row.id !== id || 'method' in row || 'error' in row || carry.length)
      throw Error();
    return row.result;
  }
  try {
    const protocolVersion = '2025-11-25';
    const session = await send(
      'initialize',
      { protocolVersion, capabilities: {}, clientInfo: { name: 'OmniOperatorCode', version: '1.0.0' } },
      1,
    );
    if (session.protocolVersion !== protocolVersion || !session.capabilities?.tools) throw Error();
    await send('notifications/initialized', {});
    const catalog = await send('tools/list', {}, 2);
    if (catalog.nextCursor || !Array.isArray(catalog.tools) || catalog.tools.length > 128) throw Error();
    const choices = catalog.tools.filter((t: { name: string }) => t.name === config.tool);
    if (choices.length !== 1 || !isDeepStrictEqual(config.schema, choices[0].inputSchema)) throw Error();
    const answer = await send('tools/call', { name: config.tool, arguments: config.args }, 3);
    const value = answer.content;
    if (
      answer.isError ||
      !Array.isArray(value) ||
      value.length !== 1 ||
      value[0].type !== 'text' ||
      typeof value[0].text !== 'string'
    )
      throw Error();
    return { text: value[0].text, trust: 'untrusted' };
  } finally {
    clearTimeout(end);
    child.stdin.end();
    child.kill('SIGKILL');
  }
}

// Fresh clangd process per request. Only the pinned source view is visible.
// Ignore notifications and project compilation databases. No workspace commands.
async function language(
  root: string,
  request: { file: string; line: number; character: number; method: string },
  paths: string[],
) {
  if (windows) throw Error('language service unavailable');
  const child = spawn(
    '/usr/bin/clangd-18',
    [
      '--background-index=0',
      '--clang-tidy=0',
      '--enable-config=0',
      '--log=error',
      '--pch-storage=memory',
      '--compile-commands-dir=/tmp',
      '-j=1',
    ],
    { cwd: root, env: { HOME: '/tmp', PATH: '/usr/bin:/bin', LANG: 'C' }, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.kill('SIGKILL'));
  const stream = child.stdout[Symbol.asyncIterator]();
  let carry: Buffer = Buffer.alloc(0),
    total = 0;
  async function more() {
    const chunk = await stream.next();
    if (chunk.done) throw Error('eof');
    total += chunk.value.length;
    if (total > 131072) throw Error('limit');
    carry = Buffer.concat([carry, chunk.value]);
  }
  async function send(method: string, params: unknown, id?: number) {
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    child.stdin.write('Content-Length: ' + Buffer.byteLength(payload) + '\r\n\r\n' + payload);
    if (!id) return;
    for (;;) {
      while (!carry.includes('\r\n\r\n')) await more();
      const start = carry.indexOf('\r\n\r\n'),
        header = carry.subarray(0, start).toString('ascii');
      const length = Number(/^Content-Length: (\d+)$/im.exec(header)?.[1]);
      if (!Number.isSafeInteger(length) || length < 1 || length > 65536) throw Error('length');
      carry = carry.subarray(start + 4);
      while (carry.length < length) await more();
      const frame = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(carry.subarray(0, length)));
      carry = carry.subarray(length);
      if (
        frame.jsonrpc !== '2.0' ||
        frame.error ||
        (frame.id !== undefined && (frame.id !== id || frame.method))
      )
        throw Error('rpc');
      if (frame.id === id) return frame.result;
    }
  }
  const uri = (p: string) => pathToFileURL(join(root, p)).href;
  const visible = new Map(paths.map((p) => [uri(p), p]));
  const document = { uri: uri(request.file) };
  try {
    const ready = await send(
      'initialize',
      { processId: null, rootUri: pathToFileURL(root).href, capabilities: {} },
      1,
    );
    if (!ready?.capabilities?.definitionProvider || !ready.capabilities.documentSymbolProvider)
      throw Error('capabilities');
    await send('initialized', {});
    await send('textDocument/didOpen', {
      textDocument: {
        ...document,
        text: readFileSync(join(root, request.file), 'utf8'),
        version: 1,
        languageId: request.file.endsWith('.c') ? 'c' : 'cpp',
      },
    });
    const symbols = request.method === 'symbols';
    const result = await send(
      symbols ? 'textDocument/documentSymbol' : 'textDocument/definition',
      {
        textDocument: document,
        ...(symbols ? {} : { position: { line: request.line, character: request.character } }),
      },
      2,
    );
    const items = [];
    for (const item of (Array.isArray(result) ? result : result ? [result] : []).slice(0, 24)) {
      const location = symbols ? item.location : item;
      const path = visible.get(location.uri);
      if (!path) throw Error('external location');
      const { line, character } = location.range.start;
      if (![line, character].every((v) => Number.isSafeInteger(v) && v >= 0)) throw Error();
      items.push({ path, line, character, ...(symbols ? { name: String(item.name).slice(0, 100) } : {}) });
    }
    await send('shutdown', null, 3);
    await send('exit', null);
    return { text: JSON.stringify(items), trust: 'untrusted' };
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill('SIGKILL');
  }
}
// AppContainer cannot create the global named pipes used by libuv. Keep
// stdin separate from the lease and read the exact output handle in chunks.
// Only the inherited handles and files under the private scratch grant are used.
async function runWindowsCheck(
  program: string,
  args: string[],
  cwd: string,
  timeout: number,
  env: NodeJS.ProcessEnv,
  output: ReturnType<typeof createHash>,
  stdin: string,
) {
  const dir = mkdtempSync(join(tmpdir(), 'streams-'));
  // Do not share the process position or the supervisor's renewal stream.
  writeFileSync(join(dir, 'input'), stdin, { flag: 'wx' });
  const input = openSync(join(dir, 'input'), 'r');
  let log: number | undefined;
  try {
    const fd = openSync(join(dir, 'output'), 'wx+');
    log = fd;
    // Windows PowerShell otherwise chooses its console encoding and may
    // append serialized progress records to the redirected output.
    const shell = program === systemPowerShell;
    const hasCompiler = shell && existsSync(compiler);
    // The AppContainer does not grant libuv's global named pipes to
    // node --test. Use the same in-process runner as the fixed check.
    // cmd.exe package scripts cannot inherit PowerShell functions.
    if (shell) {
      env = {
        ...env,
        OMNI_NODE: process.execPath,
        OMNI_PS_INIT: windowsShellInit,
        NODE_OPTIONS: env['NODE_OPTIONS'] + ' --test-isolation=none',
      };
      if (!dir.includes(';')) {
        if (hasCompiler)
          writeFileSync(join(dir, 'tsc.cmd'), '@"%OMNI_NODE%" "%OMNI_TSC%" %*\r\n', { flag: 'wx' });
        // Batch and package scripts cannot inherit PowerShell functions.
        // Never shadow powershell.exe or rewrite an existing project script.
        writeFileSync(
          join(dir, 'omni-ps.cmd'),
          '@"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -OutputFormat Text -Command "%OMNI_PS_INIT%" %*\r\n',
          { flag: 'wx' },
        );
        env['PATH'] = env['PATH'] + ';' + dir;
      }
    }
    const started = join(dir, 'started');
    // Use the two inbox modules directly. Cold module discovery can scan
    // other providers or wait for a desktop profile that does not exist in
    // this job. The working copy is bound before any project input runs.
    let command = args;
    if (shell) {
      const script =
        'try { ' +
        windowsShellInit +
        "[IO.File]::WriteAllText($env:OMNI_START,'1') } catch { [Console]::Error.WriteLine('Shell initialization failed: '+$_.Exception.GetType().Name); exit 1 };\n" +
        // PowerShell -Command otherwise collapses nonzero native exit codes to 1.
        '$global:LASTEXITCODE=0;\n' +
        // Semicolons are legal in a profile name but split a PATH entry.
        // Bind the verified executable directly in that case.
        (nodeDirectory.includes(';') ? 'Set-Alias -Name node -Value $env:OMNI_NODE\n' : '') +
        windowsArchives +
        (hasCompiler
          ? "function tsc { & node $env:OMNI_TSC @args; if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed' } }\n"
          : '') +
        args.at(-1) +
        '\nif (!$?) { if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }';
      // Keep the Windows command line constant in size. A long UTF-16
      // command encoded as base64 would exceed CreateProcess limits. Read
      // only the private job input, leaving stdin and execution policy alone.
      writeFileSync(join(dir, 'command.txt'), script, { flag: 'wx', mode: 0o600 });
      command = [
        ...args.slice(0, -2),
        '-OutputFormat',
        'Text',
        '-Command',
        ". ([ScriptBlock]::Create([IO.File]::ReadAllText([IO.Path]::Combine([IO.Path]::GetDirectoryName($env:OMNI_START),'command.txt'),[Text.Encoding]::UTF8)))",
      ];
    }
    const child = spawn(program, command, {
      cwd,
      env: shell ? { ...env, OMNI_START: started, ...(hasCompiler && { OMNI_TSC: compiler }) } : env,
      stdio: [input, fd, fd],
      windowsHide: true,
      // The built-in PowerShell console host exits before dispatch with
      // DETACHED_PROCESS. Keep SW_HIDE and redirect every standard handle.
      detached: !shell,
    });
    let reason: string | undefined;
    const abort = (code: string) => {
      reason ??= code;
      child.kill();
    };
    const timer = setTimeout(() => abort('ETIMEDOUT'), timeout);
    const guard = setInterval(() => {
      if (fstatSync(fd).size > inputLimits.total) abort('EFBIG');
    }, 100);
    child.once('error', (err: NodeJS.ErrnoException) => {
      reason ??= err.code ?? 'EIO';
    });
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
    clearTimeout(timer);
    clearInterval(guard);
    // An exit from the console host before it dispatches the command
    // cannot certify success, even if the OS returned zero.
    if (shell && !existsSync(started)) reason ??= 'ENOEXEC';
    const size = fstatSync(fd).size;
    if (size > inputLimits.total) reason ??= 'EFBIG';
    const buffer = Buffer.alloc(65536);
    const excerpt = captureExcerpt();
    for (let offset = 0; !reason && offset < size; ) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
      if (!count) throw Error('short log');
      const part = buffer.subarray(0, count);
      output.update(part);
      excerpt.accept(part);
      offset += count;
    }
    return { status: reason ? null : code, reason, ...excerpt.read() };
  } finally {
    closeSync(input);
    if (log !== undefined) closeSync(log);
    rmSync(dir, { recursive: true, force: true });
  }
}
// A minified error or JSON response may have no newline at all. Preserve
// a prefix from byte zero as well as complete final lines. Never return
// a suffix of a line whose credential prefix may have been discarded.
function captureExcerpt() {
  let head = Buffer.alloc(0);
  let tail: Buffer = Buffer.alloc(0);
  let truncated = false;
  return {
    accept(part: Buffer) {
      if (head.length < maxDiagnosticBytes)
        head = Buffer.concat([head, part.subarray(0, maxDiagnosticBytes - head.length)]);
      const keep = maxDiagnosticBytes + 4;
      if (part.length + tail.length > keep) truncated = true;
      // readSync on Windows reuses a single buffer. Own the saved tail.
      tail =
        part.length >= keep ? Buffer.from(part.subarray(-keep)) : Buffer.concat([tail, part]).subarray(-keep);
    },
    read: () => ({ head, tail, truncated }),
  };
}
function commandExcerpt(message: string, partial: boolean, head: Buffer, limit: number) {
  const lines = message.split('\n');
  if (partial) lines.shift();
  let size = 2;
  let index = lines.length;
  while (index) {
    const bytes = Buffer.byteLength(JSON.stringify(lines[index - 1])) - 2 + (index < lines.length ? 2 : 0);
    if (size + bytes > limit) break;
    size += bytes;
    index--;
  }
  const tail = lines.slice(index).join('\n');
  if (tail.trim() || (!partial && !index)) return tail;
  const prefix = head.toString('utf8').replace(/\uFFFD$/, '');
  let excerpt = '';
  size = 2;
  for (const point of prefix) {
    size += Buffer.byteLength(JSON.stringify(point)) - 2;
    if (size > limit) break;
    excerpt += point;
  }
  return excerpt;
}
// Drain noisy builds without retaining the full log or letting a pipe
// buffer limit change the exit code. The container remains the outer
// process-tree boundary, including when a descendant holds a pipe open.
async function runCheck(
  program: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  output: ReturnType<typeof createHash>,
  stdin = '',
) {
  if (windows) return runWindowsCheck(program, args, cwd, timeoutMs, env, output, stdin);
  // Keep source in the noexec tmpfs. Native build outputs use the same
  // private, per-operation location as the fixed language checks.
  if (program !== '/usr/bin/bash') return runLinuxCheck(program, args, cwd, timeoutMs, env, output, stdin);
  const build = mkdtempSync(join(outputRoot, 'build-'));
  try {
    return await runLinuxCheck(
      program,
      args,
      cwd,
      timeoutMs,
      {
        ...env,
        OMNI_BUILD_DIR: build,
        CARGO_TARGET_DIR: join(build, 'target'),
        GOTMPDIR: build,
      },
      output,
      stdin,
    );
  } finally {
    rmSync(build, { recursive: true, force: true });
  }
}
async function runLinuxCheck(
  program: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  output: ReturnType<typeof createHash>,
  stdin: string,
) {
  const child = spawn(program, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const excerpt = captureExcerpt();
  let reason: string | undefined;
  const abort = (code: string) => {
    reason ??= code;
    child.kill('SIGKILL');
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  const timer = setTimeout(() => abort('ETIMEDOUT'), timeoutMs);
  child.stdin.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') abort('EIO');
  });
  child.stdin.end(stdin);
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('error', () => abort('EIO'));
    stream.on('data', (chunk: Buffer) => {
      output.update(chunk);
      excerpt.accept(chunk);
    });
  }
  child.once('error', (err: NodeJS.ErrnoException) => {
    reason ??= err.code ?? 'EIO';
  });
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  clearTimeout(timer);
  return { status: reason ? null : code, reason, ...excerpt.read() };
}
async function execute() {
  if (
    (!windows &&
      (process.platform !== 'linux' ||
        process.cwd() !== '/work' ||
        !process.getuid?.() ||
        !existsSync('/.dockerenv') ||
        process.argv[1] !== '/work/start.mjs')) ||
    (windows && (process.platform !== 'win32' || basename(process.argv[1] ?? '') !== 'start.mjs'))
  )
    throw Error('container only');
  let plan = JSON.parse(process.argv.slice(2).join(''));
  if (plan.kind === 'test' && typeof plan.checksGzip === 'string') {
    const decoded = JSON.parse(
      gunzipSync(Buffer.from(plan.checksGzip, 'base64'), { maxOutputLength: 256 * 1024 * 1024 }).toString(
        'utf8',
      ),
    );
    if (
      decoded.key !== plan.key ||
      decoded.kind !== 'test' ||
      decoded.testWindowMs !== extendedTestWindowMs ||
      decoded.files
    )
      throw Error();
    plan = decoded;
  }
  if (!/^[a-f0-9]{64}$/.test(plan.key)) throw Error();
  const excerptBytes = plan.excerptBytes === undefined ? 3200 : plan.excerptBytes;
  if (
    !Number.isSafeInteger(excerptBytes) ||
    excerptBytes < 3200 ||
    excerptBytes > maxDiagnosticBytes ||
    (plan.excerptBytes !== undefined &&
      !(
        (plan.kind === 'command' && plan.diagnostic) ||
        (plan.kind === 'test' && plan.failureOutput === true && plan.testWindowMs === extendedTestWindowMs)
      ))
  )
    throw Error();
  let files = plan.files;
  if (!files && plan.state) {
    if (plan.state.file !== 'candidate-state.json' || !/^[a-f0-9]{64}$/.test(plan.state.digest))
      throw Error();
    files = readStateFile(join(outputRoot, 'candidate-state.json'), plan.state.digest);
  } else if (!files && plan.snapshot) {
    if (plan.snapshot.file !== 'candidate.json' || !/^[a-f0-9]{64}$/.test(plan.snapshot.digest))
      throw Error();
    const source = readFileSync(join(workRoot, 'candidate.json'));
    if (createHash('sha256').update(source).digest('hex') !== plan.snapshot.digest) throw Error();
    files = candidateFiles(JSON.parse(source.toString('utf8')));
  }
  if (
    !Array.isArray(files) ||
    files.length > inputLimits.count ||
    (files.length === 0 && plan.kind !== 'create')
  )
    throw Error();
  const names = new Set<string>();
  let total = 0;
  for (const entry of files) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== 'string' ||
      typeof entry[1] !== 'string' ||
      names.has(entry[0]) ||
      !entry[1].isWellFormed() ||
      entry[1].includes('\0') ||
      Buffer.byteLength(entry[1]) > inputLimits.file
    )
      throw Error();
    names.add(entry[0]);
    total += Buffer.byteLength(entry[1]);
    if (total > inputLimits.total) throw Error();
  }
  if (plan.kind === 'test' && plan.checksSha256 !== undefined) {
    const { checksSha256, ...expanded } = plan;
    const paths = [...names].sort();
    for (const cmd of [expanded.command, ...(expanded.checks ?? [])]) {
      cmd.args = cmd.args.map((arg: unknown) => {
        if (typeof arg === 'string') return arg;
        if (typeof arg !== 'number' || !Number.isSafeInteger(arg) || arg < 0 || arg >= paths.length)
          throw Error();
        return './' + paths[arg];
      });
    }
    if (createHash('sha256').update(JSON.stringify(expanded)).digest('hex') !== checksSha256) throw Error();
    plan = expanded;
  }
  let root = mkdtempSync(join(tmpdir(), 'job-'));
  const file = (path: string) => {
    if (
      !path ||
      path.includes('\\') ||
      path.split('/').some((x) => !x || x === '.' || x === '..' || x.toLowerCase() === '.git')
    )
      throw Error();
    return join(root, path);
  };
  // A pinned read/edit never executes project code. Validate all paths
  // but only stage the requested file. Creation still checks collisions
  // against the entire tree. Commands and checks get a complete fresh copy.
  const isolatedFile = (plan.snapshot || plan.state) && (plan.kind === 'read' || plan.kind === 'edit');
  const materialize = () => {
    for (const [path, value] of files) {
      const p = file(path);
      if (isolatedFile && path !== plan.file) continue;
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, value, { flag: 'wx', mode: 0o600 });
    }
  };
  // P15 requires a nonempty manifest. An empty-project probe binds one
  // empty marker but exposes no starter or control file to the command.
  if (plan.empty === true) {
    if (
      plan.kind !== 'command' ||
      !plan.diagnostic ||
      !plan.snapshot ||
      !isDeepStrictEqual(files, [['omni-empty', '']])
    )
      throw Error();
  } else materialize();
  function content(path: string) {
    const bytes = readFileSync(path);
    if (plan.kind === 'read') {
      const offset = Number.isSafeInteger(plan.offset) ? plan.offset : 0;
      const limit = Number.isSafeInteger(plan.limit) ? plan.limit : bytes.length;
      const page = readWindow(bytes, offset, limit);
      const part = page.bytes;
      if (plan.receipt === 'sha256-v1')
        return {
          file: plan.file,
          bytes: part.length,
          sha256: createHash('sha256').update(part).digest('hex'),
        };
      return {
        file: plan.file,
        text: new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(part),
      };
    }
    if (plan.receipt === 'sha256-v1')
      return {
        file: plan.file,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    if (plan.receipt !== undefined) throw Error();
    return { file: plan.file, text: bytes.toString('utf8') };
  }
  let result: unknown;
  if (plan.kind === 'worktree') result = localCandidate(root, plan.candidate);
  else if (plan.kind === 'language')
    result = await language(
      root,
      plan.query,
      files.map((item: [string, string]) => item[0]),
    );
  else if (plan.kind === 'stdio') result = await stdio(root, file(plan.rpc.server), plan.rpc);
  else if (plan.kind === 'test' || plan.kind === 'command') {
    const diagnostic = plan.kind === 'command' && plan.diagnostic !== undefined;
    if (
      diagnostic &&
      (plan.diagnostic !== (windows ? 'powershell-v1' : 'bash-v1') ||
        plan.command.shell !== true ||
        plan.command.program !== 'bash' ||
        (plan.stdin !== undefined &&
          (typeof plan.stdin !== 'string' ||
            !plan.stdin.isWellFormed() ||
            plan.stdin.includes('\0') ||
            Array.from(plan.stdin).length > 12000)) ||
        (plan.command.cwd !== '.' &&
          (typeof plan.command.cwd !== 'string' ||
            /[\\:\0]/.test(plan.command.cwd) ||
            !files.some(([path]: [string, string]) => path.startsWith(plan.command.cwd + '/')))) ||
        !Number.isSafeInteger(plan.command.timeoutMs) ||
        plan.command.timeoutMs < 1 ||
        plan.command.timeoutMs > diagnosticTimeoutMs ||
        !isDeepStrictEqual(plan.command.environmentRefs, []) ||
        !(plan.state || plan.snapshot))
    )
      throw Error();
    const executionCommand = diagnostic
      ? { ...plan.command, args: diagnosticArgs(plan.command.args, windows) }
      : plan.command;
    const checks = plan.kind === 'test' ? (plan.checks ?? []) : [];
    const expanded =
      plan.kind === 'test' && plan.testWindowMs === extendedTestWindowMs && !!(plan.snapshot || plan.state);
    const until = Date.now() + (expanded ? plan.testWindowMs : plan.command.timeoutMs);
    const output = createHash('sha256');
    // A regression can run arbitrary project code in this disposable copy.
    // Never let such a test rewrite the input to a fixed compiler or checker.
    const commands = [...checks, executionCommand];
    const regression = (cmd: { program: string; args: string[] }) =>
      (cmd.program === 'node' && cmd.args[0] === '--test') ||
      (expanded &&
        cmd.program === 'python' &&
        cmd.args[0] === '-I' &&
        cmd.args[1] === '-B' &&
        cmd.args[2] === '-c');
    commands.sort((a, b) => Number(regression(a)) - Number(regression(b)));
    for (const { program, args, timeoutMs, cwd } of commands) {
      if (expanded && regression({ program, args })) {
        rmSync(root, { recursive: true, force: true });
        root = mkdtempSync(join(tmpdir(), 'job-'));
        materialize();
      }
      const executable = windows
        ? diagnostic
          ? systemPowerShell
          : program === 'node'
            ? process.execPath
            : undefined
        : diagnostic
          ? '/usr/bin/bash'
          : new Map([
              ['node', '/usr/bin/node'],
              ['sh', '/usr/bin/dash'],
              ['python', '/usr/bin/python3'],
              ['go', '/usr/bin/go'],
              ['rustc', '/usr/bin/rustc'],
              ['gcc', '/usr/bin/gcc'],
              ['gxx', '/usr/bin/g++'],
              ['javac', '/usr/bin/javac'],
              ['java', '/usr/bin/java'],
            ]).get(program);
      if (!executable) throw Error();
      // Keep the approved cross-platform check unchanged in the receipt.
      // Translate only the exact fixed compiler entry inside the guest.
      const actual =
        windows &&
        plan.kind === 'test' &&
        program === 'node' &&
        args[0] === '/usr/share/typescript/lib/tsc.js'
          ? [compiler, ...args.slice(1)]
          : windows && program === 'node' && args[0] === '--test'
            ? ['--test', '--test-isolation=none', ...args.slice(1)]
            : diagnostic && !windows
              ? bashArguments(args)
              : args;
      const work = cwd === '.' ? root : file(cwd);
      const task = windows && diagnostic ? windowsPackageRun(actual, root, work) : undefined;
      const r = await runCheck(
        executable,
        task?.args ?? actual,
        task?.cwd ?? work,
        Math.max(1, Math.min(timeoutMs, until - Date.now())),
        windows
          ? { ...windowsEnvironment(), ...task?.env }
          : {
              GOROOT: '/usr/lib/go-1.22',
              GOCACHE: '/tmp/cache',
              GOPROXY: 'off',
              GOSUMDB: 'off',
              CI: '1',
              LANG: 'C',
              TZ: 'UTC',
              HOME: '/tmp',
              PATH: '/usr/local/bin:/usr/bin:/bin',
            },
        output,
        diagnostic ? plan.stdin : undefined,
      );
      // Preserve out-of-range native codes as diagnostics. The portable
      // receipt can represent only 0..255 and must never wrap to success.
      const exit = r.status !== null && r.status >= 0 && r.status <= 255 ? r.status : null;
      result = {
        status: exit === null ? 'inconclusive' : exit === 0 ? 'passed' : 'failed',
        exit,
        outputDigest: output.copy().digest('hex'),
      };
      if (diagnostic || (expanded && plan.failureOutput === true && r.status !== null && r.status !== 0)) {
        const message =
          r.reason === 'ENOENT'
            ? windows
              ? 'PowerShell unavailable on this system.'
              : 'Bash unavailable in this image.'
            : r.reason === 'ETIMEDOUT'
              ? 'Command timed out.'
              : r.reason
                ? 'Command output unavailable.'
                : r.status === null
                  ? 'Command stopped without an exit code.'
                  : exit === null
                    ? 'Native exit code ' + r.status
                    : r.tail.toString('utf8');
        const excerpt = commandExcerpt(
          message,
          r.truncated && !r.reason && exit !== null,
          r.head,
          excerptBytes,
        );
        result = {
          ...(result as object),
          output: excerpt,
          truncated: r.truncated || !!r.reason || excerpt !== message,
        };
      }
      if (r.status !== 0) break;
    }
  } else if (plan.kind === 'read') {
    result = content(file(plan.file));
  } else if (plan.kind === 'edit') {
    const dest = file(plan.file);
    const original = readFileSync(dest, 'utf8');
    const snapshot = files.find((entry: [string, string]) => entry[0] === plan.file)?.[1];
    if (typeof snapshot !== 'string' || original !== snapshot) throw Error();
    writeFileSync(dest, applyExactEdit(original, plan.before, plan.after), { flag: 'w' });
    files = files.map((entry: [string, string]) =>
      entry[0] === plan.file ? [entry[0], readFileSync(dest, 'utf8')] : entry,
    );
    result = content(dest);
  } else if (plan.kind === 'create') {
    if (typeof plan.file !== 'string' || typeof plan.text !== 'string' || !plan.text.length) throw Error();
    const dest = file(plan.file);
    if (existsSync(dest) || plan.text.includes('\0') || !plan.text.isWellFormed()) throw Error();
    if (Buffer.byteLength(plan.text) > inputLimits.file) throw Error();
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, plan.text, { flag: 'wx', mode: 0o600 });
    files = [...files, [plan.file, plan.text]];
    result = content(dest);
  } else throw Error();
  // Carry the current candidate between isolated invocations.  The state is
  // written atomically and is checked by the host against its own tree before
  // any receipt is accepted.
  // A repeated read uses the existing pinned bytes. The host checks their
  // digest again after the container stops, including for the first read.
  if ((plan.snapshot || plan.state) && plan.kind !== 'command' && !(plan.state && plan.kind === 'read'))
    writeState(plan.key, files);
  const text = JSON.stringify({ key: plan.key, result });
  if (Buffer.byteLength(text) > (excerptBytes > 3200 ? excerptBytes + 1024 : 4000)) throw Error();
  // The host compares the bounded file against the exact receipt digest after proof of stop.
  writeFileSync(join(outputRoot, plan.key), text, { flag: 'wx', flush: true });
  process.stdout.write(text);
}
if (import.meta.main) {
  try {
    await execute();
  } catch (error) {
    if (windows) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code && ['ENOENT', 'EPERM', 'EACCES', 'EINVAL', 'EEXIST', 'ENOSPC', 'EBUSY'].includes(code))
        process.stderr.write('OMNI_GUEST_' + code);
    }
    process.exitCode = 1;
  }
}
