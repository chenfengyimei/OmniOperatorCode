import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { validate as command } from '@omnioperator/cp-contracts';
import type { FileEntry } from '@omnioperator/cp-core';
import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, requireThat } from '@omnioperator/product-core';
import { maxTeamSize } from '@omnioperator/wb-contracts';
import { type BuildTarget, plainName, targetFiles } from './build-target.js';

export const maxBuildFileBytes = caps.chunk;
// RT04/RT07 maxLength applies to the escaped JSON in the tool call.
export const fitsEditArguments = (raw: string) =>
  raw.length <= 16384 || (raw.length <= 32768 && Array.from(raw).length <= 16384);
// Include the persisted candidate envelope in the vault's 4 MiB limit.
export const fitsCandidate = (files: readonly (readonly string[])[]) =>
  Buffer.byteLength(JSON.stringify({ format: 1, project: 'x'.repeat(96), files })) <= 4 * 1024 * 1024;

export function fixedSuite(input: unknown) {
  const suite = command('cp12', input);
  requireThat(
    ['node', 'python', 'go', 'rustc', 'gcc'].includes(suite.program) &&
      suite.cwd === '.' &&
      !suite.shell &&
      !suite.environmentRefs.length &&
      suite.timeoutMs <= 3500,
    'DENIED',
  );
  return suite;
}

// Only a host-defined check can be derived from an observed file name.
// Explicit test entries are read-only and cannot be replaced by the Worker.
export const testEntry = /(?:^|[/.])(?:check|test|spec)\.[cm]?[jt]s$/i;
export { checkable } from './build-target.js';
// Fixed, guest-only smoke check. Compile inline scripts without executing them.
// Never interpolate an HTML document or a path into the checker.
const htmlCheck = [
  "const html=require('node:fs').readFileSync(process.argv[1],'utf8');",
  'if(!/<html\\b[^>]*>[\\s\\S]*<body\\b[^>]*>[\\s\\S]*<\\/body\\s*>[\\s\\S]*<\\/html\\s*>/i.test(html))process.exit(1);',
  "const vm=require('node:vm');",
  'for(const [,attrs,code] of html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script\\s*>/gi)){',
  'if(/\\btype\\s*=\\s*[\'"]?module\\b/i.test(attrs))new vm.SourceTextModule(code);',
  'else if(!/\\btype\\s*=/i.test(attrs)||/javascript/i.test(attrs))new vm.Script(code);}',
].join('');
// Use the guest's pinned, offline standard library cache within the fixed
// time limit. The output directory is private to this disposable job.
const goCheck = [
  'import os,shutil,subprocess,sys,tempfile',
  'with tempfile.TemporaryDirectory(dir="/work/out") as tmp:',
  ' cache=tmp+"/cache"',
  ' shutil.copytree("/usr/share/go-cache",cache)',
  ' env=dict(os.environ,GOCACHE=cache,GOTMPDIR=tmp,GOENV="off",GOMAXPROCS="2",GOTOOLCHAIN="local",CGO_ENABLED="0")',
  ' sys.exit(subprocess.run(["/usr/bin/go","build","-o",tmp+"/program",sys.argv[1]],env=env).returncode)',
].join('\n');
// The source is fixed. The guest reads the approved candidate as data only.
// Count nonblank logical lines, including a final line without a newline.
const textCheck = [
  "const b=require('node:fs').readFileSync(process.argv[1]);",
  "const s=new TextDecoder('utf-8',{fatal:true}).decode(b);",
  "const a=s.replace(/\\r\\n/g,'\\n').replace(/\\n$/,'').split('\\n');",
  `if(b.length>${maxBuildFileBytes}||s.includes('[New text file]')||s.includes('\\0')||a.some(x=>!x.trim()||x.includes('\\r'))||(Number(process.argv[2])&&a.length!==Number(process.argv[2])))process.exit(1);`,
].join('');
export function checkSuite(file: string, writable: boolean, lines?: number) {
  const target = './' + file;
  function suite(program: string, ...args: string[]) {
    return fixedSuite({ program, args, cwd: '.', shell: false, environmentRefs: [], timeoutMs: 3200 });
  }
  if (/\.txt$/i.test(file)) {
    requireThat(
      plainName(file) && (lines === undefined || (Number.isSafeInteger(lines) && lines > 0 && lines <= 1024)),
      'DENIED',
    );
    return suite('node', '-e', textCheck, target, String(lines ?? 0));
  }
  if (/\.html$/i.test(file)) return suite('node', '--experimental-vm-modules', '-e', htmlCheck, target);
  if (/\.[cm]?[jt]s$/i.test(file)) {
    if (testEntry.test(file)) {
      requireThat(!writable, 'DENIED');
      return suite('node', target);
    }
    if (/\.[cm]?ts$/i.test(file))
      return suite(
        'node',
        '/usr/share/typescript/lib/tsc.js',
        '--ignoreConfig',
        '--noEmit',
        '--skipLibCheck',
        '--module',
        'nodenext',
        target,
      );
    return suite('node', '--check', target);
  }
  if (/\.py$/i.test(file))
    return suite('python', '-X', 'pycache_prefix=/tmp/cache', '-m', 'py_compile', target);
  if (/\.(?:c|cc|cpp|cxx)$/i.test(file)) return suite('gcc', '-fsyntax-only', target);
  if (/\.rs$/i.test(file))
    return suite('rustc', '--sysroot=/usr', '--emit=metadata', '--out-dir', '/tmp', target);
  if (/\.go$/i.test(file)) return suite('python', '-I', '-c', goCheck, target);
  throw Error('INVALID');
}

// Paths stay separate argv entries. This fixed checker runs solely in the
// candidate guest, with the same offline compiler and time limit as one file.
export function groupSuite(files: string[]) {
  if (files.length < 2 || files.length > maxTeamSize || files.some((f) => testEntry.test(f))) return;
  const targets = files.map((file) => './' + file);
  const suite = (program: string, ...args: string[]) =>
    fixedSuite({
      program,
      args: [...args, ...targets],
      cwd: '.',
      shell: false,
      environmentRefs: [],
      timeoutMs: 3500,
    });
  if (files.every((f) => /\.[cm]?js$/i.test(f)))
    return suite(
      'node',
      '-e',
      "for(const f of process.argv.slice(1))require('node:child_process').execFileSync(process.execPath,['--check',f],{stdio:'inherit',timeout:900})",
    );
  if (files.every((f) => /\.[cm]?[jt]s$/i.test(f)))
    return suite(
      'node',
      '/usr/share/typescript/lib/tsc.js',
      '--ignoreConfig',
      '--allowJs',
      '--noEmit',
      '--skipLibCheck',
      '--module',
      'nodenext',
    );
  if (files.every((f) => /\.py$/i.test(f)))
    return suite('python', '-X', 'pycache_prefix=/tmp/cache', '-m', 'py_compile');
  if (files.every((f) => /\.(?:c|cc|cpp|cxx)$/i.test(f))) return suite('gcc', '-fsyntax-only');
  return;
}

// Only a blank workspace can acquire a new *program* from a template.
export function starterProject(items: WorkspaceItem[]) {
  return items.every(({ file }) => /^(?:readme|licen[cs]e)(?:\.(?:md|txt|rst))?$/i.test(file));
}

// A message selects a known template, never a path, executable or argument.
// The temporary text exists only in the isolated candidate. CP10 needs a
// nonempty, exact replacement even when the original file did not exist.
const templates = {
  'index.js': '// New file',
  'main.js': '// New file',
  'app.js': '// New file',
  'server.js': '// New file',
  'index.ts': '// New file',
  'main.ts': '// New file',
  'index.html': '<!-- New file -->',
  'main.py': '# New file',
  'app.py': '# New file',
  'main.c': '// New file',
  'main.cpp': '// New file',
  'main.rs': 'fn main() {}',
  'main.go': 'package main\nfunc main() {}',
};
// Text creation uses an ordinary isolated replacement on the wire. The host
// alone interprets the approved text target as a new file during delivery.
export function creationTarget(spec: { create?: string; target?: BuildTarget; verification?: string }) {
  return creationTargets(spec)[0];
}

// Keep the original single-file `create` field for old disclosures, while
// allowing a fresh starter turn to bind several explicitly named files. The
// list is always host-derived and never inferred from model output.
export function creationTargets(spec: {
  create?: string;
  createFiles?: string[];
  target?: BuildTarget;
  verification?: string;
}) {
  if (spec.verification) return [];
  if (spec.createFiles?.length) return [...spec.createFiles];
  if (spec.create) return [spec.create];
  return spec.target?.create ? targetFiles(spec.target) : [];
}
export function starterContent(file: string) {
  if (plainName(file)) return '[New text file]';
  requireThat(Object.hasOwn(templates, file), 'DENIED');
  return templates[file as keyof typeof templates];
}
export function starterBase(root: string, file: string, index: WorkspaceItem[]): FileEntry {
  const text = starterContent(file);
  requireThat(
    (plainName(file)
      ? !index.some((item) => item.file.toUpperCase() === file.toUpperCase())
      : starterProject(index)) && !lstatSync(join(root, file), { throwIfNoEntry: false }),
    'CONFLICT',
  );
  return [file, text];
}
export function starterFile(message: string): keyof typeof templates {
  const name = message
    .match(/\b(?:index|main|app|server)\.(?:js|ts|html|py|c|cpp|rs|go)\b/i)?.[0]
    ?.toLowerCase();
  if (name && Object.hasOwn(templates, name)) return name as keyof typeof templates;
  if (/python|\bpy\b|\.py\b|flask|django|fastapi/i.test(message)) return 'main.py';
  if (/typescript|\bts\b/i.test(message)) return 'index.ts';
  if (/c\+\+|\bcpp\b/i.test(message)) return 'main.cpp';
  if (/\bc\b\s*(?:语言|程序|program)|用\s*c\s*(?:写|实现|开发)/i.test(message)) return 'main.c';
  if (/\brust\b/i.test(message)) return 'main.rs';
  if (/\bgolang\b|\bgo\b\s*(?:语言|程序|program)|(?:用|使用|with|in|using)\s*go\b/i.test(message))
    return 'main.go';
  if (/\bnode(?:\.js|js)?\b|后端|服务端|\bexpress\b/i.test(message)) return 'index.js';
  if (
    /官网|网页|网站|站点|页面|前端|主页|首页|落地页|浏览器|小游戏|\b(?:html5?|web(?:\s?(?:site|page|app))?|landing page|home ?page|portfolio|browser)\b/i.test(
      message,
    )
  )
    return 'index.html';
  return 'index.js';
}
