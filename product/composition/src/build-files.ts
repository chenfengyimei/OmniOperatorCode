import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { validate as command } from '@omnioperator/cp-contracts';
import {
  candidateEntryChunks,
  developmentLimits,
  type FileEntry,
  isFixedProgram,
  pathMatcher,
} from '@omnioperator/cp-core';
import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import { publicPath, requireThat } from '@omnioperator/product-core';
import { extendedCandidateFileLimit, extendedCandidateLimits } from '@omnioperator/wb-contracts';
import { type AgentExecutionKind, supportsDevelopmentProgram } from './agent-capabilities.js';
import {
  type BuildTarget,
  checkable,
  componentSource,
  newTargets,
  plainName,
  requestedLineLimit,
} from './build-target.js';
import {
  scriptCheck,
  scriptEngine,
  shellSource,
  shellTest,
  supportsScriptCheck,
  zshSource,
} from './script-check.js';
import type { PathClaims } from './workspace-paths.js';

// The current host speaks WB 1.54. Keep the frozen candidate limits in the
// contract package for older clients, while all new product-side work uses the
// negotiated large-project envelope.
export const candidateFileLimit = extendedCandidateFileLimit;
export const maxBuildFileBytes = extendedCandidateLimits.fileBytes;
export const candidateLineLimit = requestedLineLimit;
const extendedSuiteTimeoutMs = developmentLimits.checkMs;
// RT04/RT07 count Unicode code points in the argument string. ASCII edits fit
// directly, while astral characters may occupy two UTF-16 code units each.
// Keep the 16,384 code point bound without rejecting a valid 9,000-emoji edit.
const argumentLimit = 16384;
// The pinned guest frame replaces expected with the key, snapshot/state
// digest and receipt selector. Their combined overhead is below 256 bytes.
const guestBudget = 60000 - 256;
export const fitsEditArguments = (raw: string) =>
  (raw.length <= argumentLimit ||
    (raw.length <= 2 * argumentLimit && Array.from(raw).length <= argumentLimit)) &&
  Buffer.byteLength(raw) <= guestBudget;
export function wholeEditRoom(file: string, expected: string, before: string) {
  const envelope = JSON.stringify({ file, expected, before, after: '' });
  return Math.max(
    0,
    Math.min(argumentLimit - Array.from(envelope).length, guestBudget - Buffer.byteLength(envelope)),
  );
}
// Count the actual UTF-8 envelope. Keep room for the longest project id.
export const candidateBytes = extendedCandidateLimits.bytes;
// Count entries separately so a set of individually valid files cannot
// exhaust the JS string limit before the aggregate limit is checked.
export function fitsCandidate(files: readonly (readonly string[])[]) {
  if (files.length > candidateFileLimit) return false;
  let used = Buffer.byteLength(JSON.stringify({ format: 1, project: 'x'.repeat(96), files: [] }));
  for (const [i, entry] of files.entries()) {
    const [path, text] = entry;
    if (
      entry.length !== 2 ||
      typeof path !== 'string' ||
      typeof text !== 'string' ||
      Buffer.byteLength(text) > maxBuildFileBytes
    )
      return false;
    used += Number(i > 0);
    for (const part of candidateEntryChunks(path, text)) {
      used += Buffer.byteLength(part);
      if (used > candidateBytes) return false;
    }
  }
  return true;
}

export function fixedSuite(input: unknown, regression?: Regression) {
  void regression;
  const suite = command('cp12', input);
  requireThat(
    isFixedProgram(suite.program) &&
      suite.cwd === '.' &&
      !suite.shell &&
      !suite.environmentRefs.length &&
      suite.timeoutMs <= extendedSuiteTimeoutMs,
    'DENIED',
  );
  return suite;
}

// Only a host-defined check can be derived from an observed file name.
// Explicit test entries are read-only and cannot be replaced by the Worker.
export const jsEntry = /(?:^|[/.])(?:check|test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;
const legacyTestEntry =
  /(?:^|[/.])(?:check|test|spec)\.(?:[cm]?[jt]s|[jt]sx)$|(?:^|\/)test_[^/]+\.py$|[^/]_test\.(?:py|go)$/i;
const nativeTest = /(?:_test\.(?:rs|cc|cpp|cxx|c)|[^/]Test\.java)$/;
export const testEntry = {
  test: (file: string) => legacyTestEntry.test(file) || nativeTest.test(file) || shellTest.test(file),
};
export type Regression = 'node-test-v1' | 'behavior-v2' | 'behavior-v3';
export const extendedRegression = (policy?: Regression) =>
  policy === 'behavior-v2' || policy === 'behavior-v3';
export function testLabel(file: string) {
  if (nodeTest(file)) return 'node --test';
  if (file.endsWith('.go')) return 'go test';
  if (file.endsWith('.py')) return 'python -m unittest';
  if (file.endsWith('.rs')) return 'rustc --test';
  if (file.endsWith('.java')) return 'javac + java -ea';
  return file.endsWith('.c') ? 'gcc + test' : 'g++ + test';
}
export function nodeTest(file: string) {
  return publicPath(file) && /[^/.]\.(?:test|spec)\.[cm]?js$/i.test(file) && !/[*?{}[\]]/.test(file);
}
export function behaviorTest(file: string, policy?: Regression) {
  if (!policy || !publicPath(file)) return false;
  return (
    nodeTest(file) ||
    (policy === 'behavior-v3' && nativeTest.test(file)) ||
    (extendedRegression(policy) && legacyTestEntry.test(file) && /\.(py|go)$/.test(file))
  );
}
export function declaredTest(file: string, text: string) {
  if (nodeTest(file)) return /\b(?:from\s*|import\s*|(?:require|import)\s*\(\s*)['"]node:test['"]/.test(text);
  if (!behaviorTest(file, 'behavior-v3')) return false;
  if (file.endsWith('.rs')) return /#\s*\[\s*test\s*\]/.test(text);
  if (file.endsWith('.java'))
    return /\bstatic\s+(?:public\s+)?void\s+main\s*\(/.test(text) && /\b(?:assert|throw)\b/.test(text);
  if (nativeTest.test(file))
    return /\bint\s+main\s*\(/.test(text) && /\b(?:assert|return|abort)\b/.test(text);
  if (file.endsWith('.py')) return /^\s*(?:import\s+unittest\b|from\s+unittest\s+import\b)/m.test(text);
  return /^\s*func\s+Test(?:[^\p{Ll}\s]\w*)?\s*\(/mu.test(text) && /"testing"/.test(text);
}
// Describe only test conventions that apply to this module and its tools.
export function regressionHint(files: readonly string[], tools: readonly { name: string }[]) {
  const base = 'Unit includes detected behavior tests. Keep existing tests read-only.';
  if (!tools.some((t) => t.name === 'create')) return base;
  const formats = new Set<string>();
  for (const file of files) {
    if (/\.[cm]?[jt]s$/i.test(file) || componentSource.test(file))
      formats.add('<name>.test.cjs with node:test');
    if (file.endsWith('.py')) formats.add('test_<name>.py with unittest');
    if (file.endsWith('.go')) formats.add('<name>_test.go with testing');
    if (file.endsWith('.rs')) formats.add('<name>_test.rs with #[test]');
    if (file.endsWith('.java')) formats.add('<Name>Test.java with main and assertions');
    if (/\.(?:c|cpp|cxx|cc)$/.test(file))
      formats.add('<name>_test.<same extension> with main and assertions');
  }
  return formats.size
    ? base + ' Add relevant tests alongside sources using ' + [...formats].join(', ') + '.'
    : base;
}
export function companionTests(files: string[], inventory: string[]) {
  const entries = new Set<string>();
  for (const file of files) {
    if (!publicPath(file) || testEntry.test(file)) continue;
    const stem = file.replace(/\.[^.]+$/, '');
    if (file.endsWith('.py')) {
      const dir = stem.slice(0, stem.lastIndexOf('/') + 1);
      entries.add(dir + 'test_' + stem.slice(dir.length) + '.py');
      entries.add(stem + '_test.py');
    } else if (file.endsWith('.go')) entries.add(stem + '_test.go');
    else if (file.endsWith('.java')) entries.add(stem + 'Test.java');
    else if (/\.(?:rs|c|cpp|cxx|cc)$/.test(file)) entries.add(stem + '_test' + file.slice(stem.length));
    else
      for (const ext of ['js', 'mjs', 'cjs'])
        for (const suffix of ['test', 'spec']) entries.add(stem + '.' + suffix + '.' + ext);
  }
  const selected = new Set(files);
  return inventory.filter((f) => entries.has(f) && !selected.has(f) && behaviorTest(f, 'behavior-v3'));
}
export function nodeTestSyntax(file: string) {
  requireThat(nodeTest(file), 'DENIED');
  return nodeSyntax(file);
}
function nodeSyntax(file: string) {
  return fixedSuite({
    program: 'node',
    args: ['--check', './' + file],
    cwd: '.',
    shell: false,
    environmentRefs: [],
    timeoutMs: extendedSuiteTimeoutMs,
  });
}
export function nodeTestSuite(files: string[]) {
  requireThat(files.length && files.every(nodeTest), 'DENIED');
  return fixedSuite({
    program: 'node',
    args: ['--test', '--test-concurrency=1', ...files.toSorted().map((f) => './' + f)],
    cwd: '.',
    shell: false,
    environmentRefs: [],
    timeoutMs: extendedSuiteTimeoutMs,
  });
}
export { checkable } from './build-target.js';

// These parsers compile scripts without importing or running project code.
// The same functions check a single source and a mixed front-end candidate.
const jsCheck = String.raw`(f,s,vm)=>{
  if(/\.mjs$/i.test(f))return new vm.SourceTextModule(s,{identifier:f});
  if(/\.cjs$/i.test(f))return new vm.Script(s,{filename:f});
  try{return new vm.Script(s,{filename:f});}
  catch(error){try{return new vm.SourceTextModule(s,{identifier:f});}catch{throw error;}}
}`;
const cssScanner = String.raw`s=>{
  let quote='',escaped=false,comment=false;const stack=[];
  for(let i=0;i<s.length;i++){
    const c=s[i],n=s[i+1];
    if(comment){if(c==='*'&&n==='/'){comment=false;i++;}continue;}
    if(escaped){escaped=false;continue;}
    if(c==='\\'){escaped=true;continue;}
    if(quote){if(c===quote)quote='';continue;}
    if(c==='/'&&n==='*'){comment=true;i++;continue;}
    if(c==="'"||c==='"'){quote=c;continue;}
    if(c==='{'||c==='('||c==='['){stack.push(c);continue;}
    if(c==='}'||c===')'||c===']'){
      const open=stack.pop();
      if((c==='}'&&open!=='{')||(c===')'&&open!=='(')||(c===']'&&open!=='['))process.exit(1);
    }
  }
  if(comment||quote||escaped||stack.length)process.exit(1);
}`;
const htmlScanner = String.raw`(html,vm)=>{
  if(!/<html\b[^>]*>[\s\S]*<body\b[^>]*>[\s\S]*<\/body\s*>[\s\S]*<\/html\s*>/i.test(html))process.exit(1);
  for(const [,attrs,code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
    if(/(?:^|\s)type\s*=\s*['"]?module\b/i.test(attrs))new vm.SourceTextModule(code);
    else if(!/(?:^|\s)type\s*=/i.test(attrs)||/javascript/i.test(attrs))new vm.Script(code);
  }
}`;
const webCheck = String.raw`const fs=require('node:fs'),vm=require('node:vm');
const js=${jsCheck},css=${cssScanner},html=${htmlScanner};
for(const f of process.argv.slice(1)){
  const s=fs.readFileSync(f,'utf8');
  if(s.includes('\0'))process.exit(1);
  if(/\.html$/i.test(f))html(s,vm);
  else if(/\.css$/i.test(f))css(s);
  else if(/\.[cm]?js$/i.test(f))js(f,s,vm);
  else process.exit(1);
}`;
// Use the guest's pinned, offline standard library cache within the fixed
// time limit. The output directory is private to this disposable job.
const goBuilder = (pkg: boolean) =>
  [
    'import os,shutil,subprocess,sys,tempfile',
    'with tempfile.TemporaryDirectory(dir="/work/out") as tmp:',
    ' cache=tmp+"/cache"',
    ' shutil.copytree("/usr/share/go-cache",cache)',
    ' env=dict(os.environ,GOCACHE=cache,GOTMPDIR=tmp,GOENV="off",GOMAXPROCS="2",GOTOOLCHAIN="local",CGO_ENABLED="0")',
    pkg
      ? ' sys.exit(subprocess.run(["/usr/bin/go","build","-o",tmp+"/program","."],cwd=os.path.dirname(sys.argv[1]),env=dict(env,GO111MODULE="off",GOPROXY="off")).returncode)'
      : ' sys.exit(subprocess.run(["/usr/bin/go","build","-o",tmp+"/program",sys.argv[1]],env=env).returncode)',
  ].join('\n');
const goCheck = goBuilder(false);
const goPackage = goBuilder(true);
const folder = (f: string) => f.slice(0, f.lastIndexOf('/') + 1);
// These are fixed offline launchers. Project paths are separate literal argv
// entries. A runner that finds no runnable tests must not attest success.
const pythonBehavior = [
  'import importlib.util,os,sys,unittest',
  'p=os.path.abspath(sys.argv[1])',
  'sys.path[:0]=[os.path.dirname(p),os.getcwd()]',
  'spec=importlib.util.spec_from_file_location("_candidate_test",p)',
  'm=importlib.util.module_from_spec(spec)',
  'sys.modules[spec.name]=m',
  'spec.loader.exec_module(m)',
  'r=unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromModule(m))',
  'sys.exit(0 if r.wasSuccessful() and r.testsRun>len(r.skipped) else 1)',
].join('\n');
const goBehavior = [
  'import json,os,shutil,subprocess,sys,tempfile',
  'with tempfile.TemporaryDirectory(dir="/work/out") as tmp:',
  ' cache=tmp+"/cache"',
  ' shutil.copytree("/usr/share/go-cache",cache)',
  ' env=dict(os.environ,GOCACHE=cache,GOTMPDIR=tmp,GOENV="off",GOMAXPROCS="2",GOTOOLCHAIN="local",CGO_ENABLED="0",GO111MODULE="off",GOPROXY="off")',
  ' with subprocess.Popen(["/usr/bin/go","test","-json","-count=1","-vet=off","."],cwd=sys.argv[1],env=env,stdout=subprocess.PIPE) as proc:',
  '  passed=False',
  '  for line in proc.stdout:',
  '   event=json.loads(line)',
  '   if event.get("Action")=="pass" and event.get("Test"):passed=True',
  '   if event.get("Action")=="output":sys.stdout.buffer.write(event["Output"].encode("utf-8"))',
  '  sys.exit(0 if proc.wait()==0 and passed else 1)',
].join('\n');
export function timedSuite(cmd: ReturnType<typeof fixedSuite>, policy?: Regression) {
  if (!extendedRegression(policy)) return cmd;
  if (
    policy === 'behavior-v3' &&
    cmd.program === 'rustc' &&
    cmd.args[1] === '--emit=metadata' &&
    cmd.args[2] === '--out-dir' &&
    cmd.args[3] === '/tmp' &&
    cmd.args.length === 5 &&
    cmd.args[0] === '--sysroot=/usr' &&
    cmd.args[4]?.startsWith('./') &&
    cmd.args[4].endsWith('.rs')
  )
    return nativeCommand(cmd.args[4].slice(2));
  if (
    policy === 'behavior-v3' &&
    cmd.program === 'gcc' &&
    cmd.args[0] === '-fsyntax-only' &&
    cmd.args.length > 1 &&
    cmd.args.slice(1).every((f) => /\.(?:cc|cpp|cxx)$/.test(f))
  )
    return fixedSuite(
      { ...cmd, args: ['-std=c++20', ...cmd.args], timeoutMs: extendedSuiteTimeoutMs },
      policy,
    );
  const args =
    cmd.program === 'python' && cmd.args[2] === goCheck
      ? cmd.args.map((a) => (a === goCheck ? goPackage : a))
      : cmd.args;
  return fixedSuite({ ...cmd, args, timeoutMs: extendedSuiteTimeoutMs }, policy);
}
// Compile and run only inside the disposable guest. /tmp is noexec.
// Do not interpolate file names into programs or search for executables in the project.
const javaCompile = String.raw`import os,subprocess,sys,tempfile
p=sys.argv[1]
with tempfile.TemporaryDirectory(dir="/work/out") as tmp:
 subprocess.run(["/usr/bin/javac","-J-XX:ActiveProcessorCount=2","-J-Xmx192m","-encoding","UTF-8","-proc:none","-d",tmp,"-sourcepath",os.path.dirname(p)+":.",p],check=True)`;
const nativeRunner = String.raw`import os,re,subprocess,sys,tempfile
p=sys.argv[1]
src=open(p,encoding="utf-8").read()
ext=os.path.splitext(p)[1]
with tempfile.TemporaryDirectory(dir="/work/out") as tmp:
 exe=tmp+"/regression"
 if ext==".rs":
  test=p.endswith("_test.rs") or re.search(r"#\s*\[\s*test\s*\]",src)
  args=["/usr/bin/rustc","--sysroot=/usr","--edition=2021","--crate-name","candidate",p,"-o",exe]
  subprocess.run(args+(["--test"] if test else ["--crate-type=lib","--emit=metadata"]),check=True)
  if test:
   passed=False
   with subprocess.Popen([exe,"--test-threads=1"],stdout=subprocess.PIPE) as proc:
    for line in proc.stdout:
     sys.stdout.buffer.write(line)
     if re.match(rb"test result: ok\. [1-9]\d* passed;",line): passed=True
    sys.exit(0 if proc.wait()==0 and passed else 1)
 elif ext==".java":
  if not re.search(r"\b(assert|throw)\b",src): sys.exit(1)
  package=re.search(r"^\s*package\s+([\w.]+)\s*;",src,re.M)
  name=(package[1]+"." if package else "")+os.path.basename(p)[:-5]
  if not re.fullmatch(r"[\w.]+",name): sys.exit(1)
  subprocess.run(["/usr/bin/javac","-J-XX:ActiveProcessorCount=2","-J-Xmx192m","-encoding","UTF-8","-proc:none","-d",tmp,"-sourcepath",os.path.dirname(p)+":.",p],check=True)
  subprocess.run(["/usr/bin/java","-XX:ActiveProcessorCount=2","-Xmx192m","-ea","-cp",tmp,name],check=True)
 else:
  if not re.search(r"\b(assert|return|abort)\b",src): sys.exit(1)
  other=p[:-len("_test"+ext)]+ext
  link=[other] if os.path.isfile(other) and not re.search(r'^\s*#\s*include\s*["<][^">]*\.(c|cc|cpp|cxx)[">]',src,re.M) else []
  cc=["/usr/bin/gcc","-std=c17"] if ext==".c" else ["/usr/bin/g++","-std=c++20"]
  subprocess.run(cc+[p]+link+["-o",exe],check=True)
  subprocess.run([exe],check=True)`;
function nativeCommand(file: string) {
  requireThat(publicPath(file) && (nativeTest.test(file) || file.endsWith('.rs')), 'DENIED');
  return fixedSuite(
    {
      program: 'python',
      args: ['-I', '-B', '-c', nativeRunner, './' + file],
      cwd: '.',
      shell: false,
      environmentRefs: [],
      timeoutMs: extendedSuiteTimeoutMs,
    },
    'behavior-v3',
  );
}
function behaviorChecks(tests: string[]) {
  const suites: ReturnType<typeof fixedSuite>[] = [];
  const command = (script: string, ...paths: string[]) =>
    fixedSuite(
      {
        program: 'python',
        args: ['-I', '-B', '-c', script, ...paths.map((f) => './' + f)],
        cwd: '.',
        shell: false,
        environmentRefs: [],
        timeoutMs: extendedSuiteTimeoutMs,
      },
      'behavior-v2',
    );
  for (const f of tests.filter((f) => nativeTest.test(f)).sort()) suites.push(nativeCommand(f));
  for (const f of tests.filter((f) => f.endsWith('.py')).sort()) suites.push(command(pythonBehavior, f));
  for (const dir of new Set(
    tests
      .filter((f) => f.endsWith('.go'))
      .map(folder)
      .sort(),
  )) {
    suites.push(command(goBehavior, dir));
  }
  return suites;
}
// The source is fixed. The guest reads the approved candidate as data only.
// Count nonblank logical lines, including a final line without a newline.
const textCheck = [
  "const b=require('node:fs').readFileSync(process.argv[1]);",
  "const s=new TextDecoder('utf-8',{fatal:true}).decode(b);",
  "const a=s.replace(/\\r\\n/g,'\\n').replace(/\\n$/,'').split('\\n');",
  `if(b.length>${maxBuildFileBytes}||s.includes('[New text file]')||s.includes('\\0')||a.some(x=>!x.trim()||x.includes('\\r'))||(Number(process.argv[2])&&a.length!==Number(process.argv[2])))process.exit(1);`,
].join('');
// Parse components with the bundled compiler, without executing their
// imports or loading a project plugin. Keep normal TS type checks separate.
const tsc = ['/usr/share/typescript/lib/tsc.js', '--ignoreConfig'];
const preserveJsx = ['--jsx', 'preserve'];
const componentSyntax = [...tsc, '--noEmit', '--allowJs', '--noResolve', '--noCheck', ...preserveJsx];
export const hasComponents = (files: readonly string[]) => files.some((file) => componentSource.test(file));
// Keep existing non-component command identities stable. When a TS entry
// imports a TSX module the compiler must also type-check its dependencies.
function typescriptCheck(group: boolean, jsx: boolean) {
  return [
    ...tsc,
    ...(group ? ['--allowJs'] : []),
    '--noEmit',
    '--skipLibCheck',
    '--module',
    'nodenext',
    ...(jsx ? preserveJsx : []),
  ];
}
export function checkSuite(file: string, writable: boolean, lines?: number, jsx = false) {
  const target = './' + file;
  function suite(program: string, ...args: string[]) {
    return fixedSuite({
      program,
      args,
      cwd: '.',
      shell: false,
      environmentRefs: [],
      timeoutMs: extendedSuiteTimeoutMs,
    });
  }
  if (/\.txt$/i.test(file)) {
    requireThat(
      plainName(file) &&
        (lines === undefined || (Number.isSafeInteger(lines) && lines > 0 && lines <= candidateLineLimit)),
      'DENIED',
    );
    return suite('node', '-e', textCheck, target, String(lines ?? 0));
  }
  if (/\.html$/i.test(file)) return suite('node', '--experimental-vm-modules', '-e', webCheck, target);
  if (/\.css$/i.test(file)) return suite('node', '-e', webCheck, target);
  const syntax = scriptCheck([file]);
  if (syntax) {
    requireThat(publicPath(file) && !shellTest.test(file), 'DENIED');
    return suite('node', ...syntax, target);
  }
  if (componentSource.test(file)) {
    requireThat(publicPath(file) && !testEntry.test(file), 'DENIED');
    return suite('node', ...componentSyntax, target);
  }
  if (/\.[cm]?[jt]s$/i.test(file)) {
    if (testEntry.test(file)) {
      requireThat(!writable, 'DENIED');
      return suite('node', target);
    }
    if (/\.[cm]?ts$/i.test(file)) return suite('node', ...typescriptCheck(false, jsx), target);
    return suite('node', '--check', target);
  }
  if (/\.java$/i.test(file)) return suite('python', '-I', '-c', javaCompile, target);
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
export function groupSuite(files: string[], jsx = false) {
  if (
    files.length < 2 ||
    files.length > 128 ||
    new Set(files).size !== files.length ||
    files.some((f) => !publicPath(f) || testEntry.test(f))
  )
    return;
  const targets = files.map((file) => './' + file);
  const suite = (program: string, ...args: string[]) =>
    fixedSuite({
      program,
      args: [...args, ...targets],
      cwd: '.',
      shell: false,
      environmentRefs: [],
      timeoutMs: extendedSuiteTimeoutMs,
    });
  if (files.every((f) => /\.(?:html|css|[cm]?js)$/i.test(f)) && files.some((f) => /\.(?:html|css)$/i.test(f)))
    return suite('node', '--experimental-vm-modules', '-e', webCheck);
  if (files.length > 8 && files.every((f) => /\.[cm]?js$/i.test(f)))
    return suite('node', '--experimental-vm-modules', '-e', webCheck);
  if (files.every((f) => /\.[cm]?js$/i.test(f)))
    return suite(
      'node',
      '-e',
      "for(const f of process.argv.slice(1))require('node:child_process').execFileSync(process.execPath,['--check',f],{stdio:'inherit',timeout:30000,windowsHide:true})",
    );
  if (files.every((f) => componentSource.test(f))) return suite('node', ...componentSyntax);
  const syntax = scriptCheck(files);
  if (syntax) return suite('node', ...syntax);
  if (files.every((f) => /\.[cm]?[jt]s$/i.test(f))) return suite('node', ...typescriptCheck(true, jsx));
  if (files.every((f) => /\.py$/i.test(f)))
    return suite('python', '-X', 'pycache_prefix=/tmp/cache', '-m', 'py_compile');
  if (files.every((f) => /\.(?:c|cc|cpp|cxx)$/i.test(f))) return suite('gcc', '-fsyntax-only');
  return;
}

// Only a blank workspace receives implicit starter files.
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
  'index.tsx': '// New file',
  'index.jsx': '// New file',
  'main.sh': '# New file',
  'main.zsh': '# New file',
  'main.ps1': '# New file',
  'index.html': '<!-- New file -->',
  'index.css': '/* New file */',
  'style.css': '/* New file */',
  'styles.css': '/* New file */',
  'app.css': '/* New file */',
  'script.js': '// New file',
  'main.py': '# New file',
  'app.py': '# New file',
  'main.c': '// New file',
  'Main.java': 'public class Main {}',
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
  return spec.target ? newTargets(spec.target) : [];
}
export function starterContent(file: string) {
  if (plainName(file)) return '[New text file]';
  requireThat(publicPath(file) && (!testEntry.test(file) || behaviorTest(file, 'behavior-v3')), 'DENIED');
  if (Object.hasOwn(templates, file)) return templates[file as keyof typeof templates];
  if (/\.html$/i.test(file)) return '<html><body><!-- New file --></body></html>';
  if (/\.css$/i.test(file)) return templates['style.css'];
  if (/\.py$/i.test(file)) return templates['main.py'];
  if (shellSource.test(file)) return templates['main.sh'];
  if (/\.java$/i.test(file)) return templates['main.js'];
  if (/\.go$/i.test(file)) return templates['main.go'];
  if (/\.rs$/i.test(file)) return templates['main.rs'];
  if (/\.(?:[cm]?[jt]s|c|cc|cpp|cxx)$/i.test(file) || componentSource.test(file)) return templates['main.js'];
  throw Error('DENIED');
}

export function absentFile(root: string, file: string, occupied: PathClaims) {
  requireThat(publicPath(file) && occupied.available(file), 'CONFLICT');
  let parent = root;
  const parts = file.split('/');
  for (const [i, part] of parts.entries()) {
    parent = join(parent, part);
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (!stat) return;
    requireThat(i + 1 < parts.length && stat.isDirectory() && realpathSync(parent) === parent, 'CONFLICT');
  }
}
export function starterBase(root: string, file: string, occupied: PathClaims): FileEntry {
  const text = starterContent(file);
  absentFile(root, file, occupied);
  return [file, text];
}

export function creationRoots(files: readonly string[]) {
  const directories = [
    ...new Set(files.map((file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.'))),
  ].sort();
  if (directories.includes('.')) return ['.'];
  const matches = pathMatcher(directories);
  return directories.filter((root) => {
    const split = root.lastIndexOf('/');
    return split < 0 || !matches(root.slice(0, split));
  });
}
// Index directory grants once for bulk comparisons. Only an ancestor may
// grant access. A file with the exact name of a directory is not inside it.
export function insideDirectories(roots: readonly string[] | undefined) {
  const match = pathMatcher(roots ?? []);
  return (file: string) => {
    const i = file.lastIndexOf('/');
    return publicPath(file) && match(i < 0 ? '.' : file.slice(0, i));
  };
}
export function withinRoots(file: string, roots: readonly string[] | undefined) {
  return publicPath(file) && !!roots?.some((root) => root === '.' || file.startsWith(root + '/'));
}
// Common project launchers such as check.cjs are reserved test paths.
// Only a pre-existing read-only input may receive a syntax check here.
// The package manager owns execution, arguments and ordering of its script.
export const nodeLauncher = /(?:^|\/)(?:check|test|spec)\.[cm]?js$/i;

export function additionalChecks(
  files: string[],
  initial: string[],
  regression?: Regression,
  execution: AgentExecutionKind = 'linux-bash',
  approved?: { files: readonly string[]; writable: readonly string[]; scriptInputs?: readonly number[] },
) {
  const baseline = new Set(initial);
  const covers = files.filter((f) => !baseline.has(f));
  const tests = covers.filter((f) => behaviorTest(f, regression));
  const testNames = new Set(tests);
  const scripts = new Set<string>();
  const shellInputs = new Set<string>();
  if (approved && regression === 'behavior-v3') {
    const writable = new Set(approved.writable);
    const inputIndices = new Set(approved.scriptInputs);
    for (const [i, file] of approved.files.entries()) {
      if (writable.has(file) || baseline.has(file)) continue;
      if (nodeLauncher.test(file)) scripts.add(file);
      // A project script may carry optional launchers for other tasks or
      // interpreters. Never promote an unrelated input into a required test.
      if (inputIndices.has(i) && shellSource.test(file)) shellInputs.add(file);
    }
  }
  requireThat(
    covers.every(
      (f) =>
        publicPath(f) &&
        (!(
          regression === 'node-test-v1' ? jsEntry : regression === 'behavior-v2' ? legacyTestEntry : testEntry
        ).test(f) ||
          testNames.has(f) ||
          scripts.has(f) ||
          shellInputs.has(f)),
    ),
    'DENIED',
  );
  const sources = covers.filter((f) => !testNames.has(f) && !scripts.has(f));
  const programs = sources.filter((f) => checkable.test(f) && !/\.txt$/i.test(f) && !shellInputs.has(f));
  const programNames = new Set(programs);
  const assets = sources.filter((f) => !programNames.has(f));
  const commands = covers.filter((file) => scripts.has(file)).map(nodeSyntax);
  const jsx = hasComponents(files);
  // CP12 argv and the fixed checker remain bounded per invocation.
  // Route mixed modules by compiler so a second language never forces
  // one invocation per source file.
  const batches = (items: string[]) =>
    Array.from({ length: Math.ceil(items.length / 128) }, (_, i) => items.slice(i * 128, i * 128 + 128));
  // Go builds its whole authorized package, including newly created helpers.
  const goFolders = new Set<string>();
  const compile = programs.filter((f) => {
    if (!extendedRegression(regression) || !f.endsWith('.go')) return true;
    const dir = folder(f);
    if (goFolders.has(dir)) return false;
    goFolders.add(dir);
    return true;
  });
  for (const group of Object.values(
    Object.groupBy(compile, (f) =>
      /\.py$/i.test(f)
        ? 'py'
        : /\.(c|cc|cpp|cxx)$/i.test(f)
          ? 'c'
          : /\.([cm]?js|css|html)$/i.test(f)
            ? 'web'
            : componentSource.test(f)
              ? 'component'
              : zshSource.test(f)
                ? 'zsh'
                : (scriptEngine(f) ?? 'other'),
    ),
  )) {
    for (const batch of batches(group ?? [])) {
      const combined = groupSuite(batch, jsx);
      commands.push(...(combined ? [combined] : batch.map((f) => checkSuite(f, true, undefined, jsx))));
    }
  }
  for (const batch of batches(assets))
    commands.push(
      fixedSuite({
        program: 'node',
        cwd: '.',
        shell: false,
        environmentRefs: [],
        timeoutMs: extendedSuiteTimeoutMs,
        args: [
          '-e',
          "for(const f of process.argv.slice(1)){const s=require('node:fs').readFileSync(f,'utf8');if(!s.trim()||s.includes('\\0'))process.exit(1);if(/\\.json$/i.test(f))JSON.parse(s)}",
          ...batch.map((f) => './' + f),
        ],
      }),
    );
  for (const batch of batches(tests.filter(nodeTest))) commands.push(nodeTestSuite(batch));
  if (extendedRegression(regression)) commands.push(...behaviorChecks(tests));
  const checked = commands.map((cmd) => timedSuite(cmd, regression));
  // The candidate can grow after admission through the create tool. Apply the
  // same platform projection to every generated check, rather than checking
  // only the originally selected suite in engineering-plan.ts.
  requireThat(
    checked.every(
      (cmd) => supportsDevelopmentProgram(execution, cmd.program) && supportsScriptCheck(execution, cmd),
    ),
    'UNAVAILABLE',
  );
  return { covers, commands: checked };
}
// Keep a single unit action. The guest runs the fixed checks for other
// languages before its primary command and returns one final receipt.
export function moduleChecks(files: string[], newTests: string[] = []) {
  const additions = new Set(newTests);
  if (
    !files.length ||
    files.length > candidateFileLimit ||
    files.some(
      (f) =>
        !publicPath(f) ||
        (testEntry.test(f) && !(behaviorTest(f, 'behavior-v3') && additions.has(f))) ||
        !checkable.test(f) ||
        /\.txt$/i.test(f),
    )
  )
    return;
  const sources = files.filter((f) => !testEntry.test(f));
  const first = sources[0];
  if (!first) {
    const file = files[0];
    if (!file) return;
    return {
      suite: nodeTest(file)
        ? nodeTestSyntax(file)
        : file.endsWith('.go') || nativeTest.test(file)
          ? fixedSuite({
              program: 'node',
              args: [
                '-e',
                "if(!require('node:fs').readFileSync(process.argv[1],'utf8').trim())process.exit(1)",
                './' + file,
              ],
              cwd: '.',
              shell: false,
              environmentRefs: [],
              timeoutMs: extendedSuiteTimeoutMs,
            })
          : checkSuite(file, false),
      primary: [],
    };
  }
  const batch = sources.slice(0, 128);
  const jsx = hasComponents(sources);
  const combined = groupSuite(batch, jsx);
  return combined
    ? { suite: combined, primary: batch }
    : { suite: checkSuite(first, true, undefined, jsx), primary: [first] };
}
export function starterModules(text: string, fallback: string) {
  const full =
    /全栈|前后端|full[- ]?stack/i.test(text) ||
    (/前端|网页|frontend|web\s*app/i.test(text) && /后端|服务端|backend|server/i.test(text));
  if (!full || /单文件|单页静态|single[- ]file/i.test(text)) return [fallback];
  const files = [
    'frontend/index.html',
    /python|flask|fastapi/i.test(text) ? 'backend/server.py' : 'backend/server.js',
  ];
  if (/图表|可视化|仪表盘|chart|visualization|dashboard/i.test(text)) files.push('visualization/chart.js');
  return files;
}
export function starterFile(message: string): keyof typeof templates {
  const name = message
    .match(/\b(?:index|main|app|server|style|styles|script)\.(?:js|ts|html|css|py|c|cpp|rs|go)\b/i)?.[0]
    ?.toLowerCase();
  if (name && Object.hasOwn(templates, name)) return name as keyof typeof templates;
  if (/\b(?:powershell|ps1)\s*(?:脚本|script\b)/i.test(message)) return 'main.ps1';
  if (/\bzsh\s*(?:脚本|script\b)/i.test(message)) return 'main.zsh';
  if (/\b(?:bash|sh)\s*(?:脚本|script\b)/i.test(message)) return 'main.sh';
  if (/\bjava\b|\.java\b/i.test(message)) return 'Main.java';
  if (/python|\bpy\b|\.py\b|flask|django|fastapi/i.test(message)) return 'main.py';
  if (/\btsx\b/i.test(message)) return 'index.tsx';
  if (/\bjsx\b/i.test(message)) return 'index.jsx';
  if (/typescript|\bts\b/i.test(message)) return 'index.ts';
  // A web-page request is a complete HTML starter. Keep a style-only request
  // on the CSS template when the user did not ask for a page or site.
  if (/html|网页|网站|页面|web\b|frontend|前端/i.test(message)) return 'index.html';
  if (/css|样式|stylesheet/i.test(message)) return 'style.css';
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
