import { requestBody } from './build-target.js';

// Closed, argument-free probes. Browser text can select a known invocation
// but never supplies the program, flags, environment or script contents.
const versions = [
  ['bash --version', /^GNU bash, version ([.\d]+)(?:\(\d+\))?(?:-release)?(?: |$)/],
  ['zsh --version', /^zsh ([.\d]+)(?: |$)/],
  ['powershell --version', /^(?:PowerShell )?([.\d]+)$/],
  ['powershell.exe --version', /^(?:PowerShell )?([.\d]+)$/],
  ['pwsh --version', /^PowerShell ([.\d]+)$/],
  ['cmd.exe /d /c ver', /^Microsoft Windows \[(?:Version|版本) ([.\d]+)\]$/i],
  ['node --version', /^v([.\d]+)$/],
  ['node -v', /^v([.\d]+)$/],
  ['tsc --version', /^Version ([.\d]+)$/],
  ['tsc -v', /^Version ([.\d]+)$/],
  ['npm --version', /^([.\d]+)$/],
  ['pnpm --version', /^([.\d]+)$/],
  ['yarn --version', /^([.\d]+)$/],
  ['npx --version', /^([.\d]+)$/],
  ['pip --version', /^pip ([.\d]+)(?: |$)/],
  ['pip3 --version', /^pip ([.\d]+)(?: |$)/],
  ['pytest --version', /^pytest ([.\d]+)$/m],
  ['mvn --version', /^Apache Maven ([.\d]+)(?: |$)/m],
  ['gradle --version', /^Gradle ([.\d]+)$/m],
  ['python --version', /^Python ([.\d]+)$/],
  ['python3 --version', /^Python ([.\d]+)$/],
  ['git --version', /^git version ([.\d]+)$/],
  ['go version', /^go version go([.\d]+) \w+\/\w+$/],
  ['rustc --version', /^rustc ([.\d]+)(?: |$)/],
  ['cargo --version', /^cargo ([.\d]+)(?: |$)/],
  ['gcc --version', /^gcc (?:\([^()\r\n]+\) )?([.\d]+)$/],
  ['g++ --version', /^g\+\+ (?:\([^()\r\n]+\) )?([.\d]+)$/],
  ['cmake --version', /^cmake version ([.\d]+)$/],
  ['ctest --version', /^ctest version ([.\d]+)$/],
  ['make --version', /^GNU Make ([.\d]+)$/],
  ['ninja --version', /^([.\d]+)$/],
  ['curl --version', /^curl ([.\d]+)(?: |$)/],
  ['curl.exe --version', /^curl ([.\d]+)(?: |$)/],
  ['jar --version', /^jar ([.\d]+)(?: |$)/],
  ['java --version', /^(?:openjdk|java) ([.\d]+)(?: |$)/],
  ['javap --version', /^([.\d]+)$/],
  ['javac --version', /^javac ([.\d]+)$/],
] as const;

// Slash aliases select the same approved interpreter. Only a complete
// single-line match can enter a fixed Worker turn.
function invocation(input: string) {
  return /^\/(?:run|shell|bash|powershell)[ \t]+([^\r\n]+)$/i.exec(requestBody(input))?.[1];
}

export function versionProbe(input: string) {
  const text = invocation(input);
  return versions.find(([command]) => text === command);
}

// PowerShell 5 has no --version switch and "curl" names a web cmdlet.
// Query the selected shell in place, without a nested console or a URL.
export function versionCommand(probe: NonNullable<ReturnType<typeof versionProbe>>, windows: boolean) {
  const [requested, pattern] = probe;
  if (windows && (requested === 'powershell --version' || requested === 'powershell.exe --version'))
    return { command: '$PSVersionTable.PSVersion.ToString()', label: 'PowerShell', pattern };
  const command = windows && requested === 'curl --version' ? 'curl.exe --version' : requested;
  return { command, label: command.split(' ')[0], pattern };
}

// Multi-line banners can contain unrelated JVM and dependency versions.
// Accept a single named version row. Other probes still require the first row.
export function versionFromOutput(pattern: RegExp, output: string) {
  const lines = output.trimStart().split(/\r?\n/, pattern.multiline ? undefined : 1);
  let found: string | undefined;
  for (const line of lines) {
    const value = pattern.exec(line.trim())?.[1];
    if (!value) continue;
    if (found || !/^\d{1,6}(?:\.\d{1,8}){1,3}$/.test(value)) return;
    found = value;
  }
  return found;
}

export function nodeTestRequest(input: string) {
  return invocation(input) === 'node --test';
}

// Node 24 reports a footer in the spec or TAP format. The child can
// print arbitrary text. Show counters as reported, never as proof of
// coverage, and keep raw output out of the transcript and conversation.
const noCounts = 'Node test counts unconfirmed.';
const zero = 'Node reported 0 tests. No tests ran.';
export function nodeTestReport(output: string, exit: number | null) {
  // The spec reporter appends failure details *after* the counts.
  const failed = exit !== null && exit !== 0 ? output.lastIndexOf('\n\n✖ failing tests:\n') : -1;
  const footer = (failed < 0 ? output : output.slice(0, failed)).trimEnd().split('\n').slice(-8);
  if (footer.length !== 8 || !/^(?:ℹ|#) duration_ms [0-9]+(?:\.[0-9]+)?$/.test(footer[7] ?? ''))
    return noCounts;
  const counts: number[] = [];
  for (const [index, label] of [
    'tests',
    'suites',
    'pass',
    'fail',
    'cancelled',
    'skipped',
    'todo',
  ].entries()) {
    const parts = /^(?:ℹ|#) ([a-z]+) ([0-9]{1,9})$/.exec(footer[index] ?? '');
    if (!parts || parts[1] !== label) return noCounts;
    counts.push(Number(parts[2]));
  }
  return countSummary(counts[0], counts.slice(2), exit);
}

function countSummary(total: number | undefined, counters: number[], exit: number | null) {
  const [passed, failed, cancelled, skipped, todo] = counters;
  if (
    total === undefined ||
    counters.length !== 5 ||
    total !== counters.reduce((a, b) => a + b, 0) ||
    exit === null ||
    (exit === 0 && (failed || cancelled)) ||
    (exit !== 0 && !failed && !cancelled)
  )
    return noCounts;
  if (!total) return zero;
  return (
    'Node reported ' +
    total +
    (total === 1 ? ' test, ' : ' tests, ') +
    passed +
    ' passed, ' +
    failed +
    ' failed, ' +
    cancelled +
    ' cancelled, ' +
    skipped +
    ' skipped, ' +
    todo +
    ' todo.'
  );
}

// Retain a checked counter line on failure too, without admitting a
// free-form note into the authoritative status or re-sealing older jobs.
export function nodeTestAnswer(note: string, exit: number | null, status: string) {
  const line = note.split('\n', 1)[0];
  const matched =
    /^Node reported (\d{1,9}) tests?, (\d{1,9}) passed, (\d{1,9}) failed, (\d{1,9}) cancelled, (\d{1,9}) skipped, (\d{1,9}) todo\.$/.exec(
      line ?? '',
    );
  const report = matched
    ? countSummary(Number(matched[1]), matched.slice(2).map(Number), exit)
    : line === zero && exit === 0
      ? zero
      : noCounts;
  return report + '\n\n' + status;
}
