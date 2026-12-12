import ts from 'typescript';
import { hash, must, pathOf, textDigest, treeDigest, type FileEntry } from '@omnioperator/cp-core';
import { validate, type SymbolLocation } from '@omnioperator/cp-contracts';

type Encoding = SymbolLocation['encoding'];
function units(text: string, encoding: Encoding) {
  if (encoding === 'utf-8') return new TextEncoder().encode(text).length;
  if (encoding === 'utf-32') return [...text].length;
  must(encoding === 'utf-16');
  return text.length;
}
export function offsetOf(text: string, line: number, column: number, encoding: Encoding) {
  must(Number.isSafeInteger(line) && line >= 0 && Number.isSafeInteger(column) && column >= 0);
  const lines = text.split('\n'),
    row = lines[line]?.replace(/\r$/, '');
  must(row !== undefined, 'INVALID_POSITION');
  let left = column,
    at = lines.slice(0, line).reduce((n, s) => n + s.length + 1, 0);
  for (const char of row) {
    if (!left) break;
    left -= units(char, encoding);
    at += char.length;
  }
  must(left === 0, 'INVALID_POSITION');
  return at;
}
export function instructions(
  files: readonly FileEntry[],
  path: string,
  permitted: (path: string) => boolean,
) {
  pathOf(path);
  treeDigest(files);
  const map = new Map(files);
  return path
    .split('/')
    .map((_, i) => [...path.split('/').slice(0, i), 'AGENTS.md'].join('/'))
    .filter((p) => map.has(p) && permitted(p))
    .map((p) => {
      const text = map.get(p) ?? '';
      must(new TextEncoder().encode(text).length <= 16384, 'LIMIT');
      return { path: p, digest: textDigest(text), text, trust: 'untrusted' as const };
    });
}
const profiles = [
  ['typescript', ['.ts', '.tsx', '.mts', '.cts'], ['tsconfig.json']],
  ['javascript', ['.js', '.jsx', '.mjs', '.cjs'], ['package.json']],
  ['python', ['.py', '.pyi'], ['pyproject.toml']],
  ['go', ['.go'], ['go.mod']],
  ['rust', ['.rs'], ['Cargo.toml']],
  ['java', ['.java'], ['pom.xml']],
  ['cxx', ['.c', '.cpp', '.h', '.hpp'], ['CMakeLists.txt']],
  ['csharp', ['.cs'], ['global.json']],
] as const;
export function describeRepository(repository: string, revision: number, files: readonly FileEntry[]) {
  const digest = treeDigest(files),
    paths = files.map((f) => f[0]).sort();
  const found = profiles
    .filter(([, exts]) => paths.some((p) => exts.some((e) => p.endsWith(e))))
    .map(([id, extensions, markers]) =>
      validate('cp15', {
        id,
        extensions: [...extensions],
        markers: [...markers],
        tools:
          id === 'typescript' || id === 'javascript'
            ? ['symbols', 'definitions', 'references', 'diagnostics']
            : [],
      }),
    );
  const markers = found.flatMap((p) => p.markers);
  const map = validate('cp05', {
    repository,
    revision,
    digest,
    languages: found.map((p) => p.id),
    modules: paths.filter((p) => markers.includes(p.split('/').at(-1) ?? '')),
    tests: paths.filter((p) => /(^|[/_.-])(tests?|spec)([./_-]|$)/i.test(p)),
  });
  return { map, profiles: found };
}
/** Closed in-memory language host. No compiler plugins, discovery, host library reads or disk fallback. */
export function languageSession(workspace: string, files: readonly FileEntry[], current: () => string) {
  const digest = treeDigest(files);
  const src = new Map(
    files.filter(([p]) => /\.(?:[cm]?[tj]sx?)$/.test(p)).map(([p, v]) => ['/project/' + pathOf(p), v]),
  );
  const snapshots = new Map([...src].map(([p, value]) => [p, ts.ScriptSnapshot.fromString(value)]));
  let disposed = false;
  function guard() {
    must(!disposed && current() === digest, 'STALE');
  }
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({
      allowJs: true,
      checkJs: true,
      noLib: true,
      noEmit: true,
      types: [],
      strict: true,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
    }),
    getCurrentDirectory: () => '/project',
    getDefaultLibFileName: () => '/unavailable',
    getScriptFileNames: () => [...src.keys()],
    getScriptVersion: () => digest,
    getScriptSnapshot: (name) => snapshots.get(name),
    fileExists: (name) => src.has(name),
    readFile: (name) => src.get(name),
    readDirectory: () => [],
    directoryExists: (directory) => [...src.keys()].some((p) => p.startsWith(directory + '/')),
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  });
  const source = (path: string) => {
    guard();
    const name = '/project/' + pathOf(path),
      text = src.get(name);
    must(text !== undefined, 'UNAVAILABLE');
    return { name, text };
  };
  const location = (name: string, at: number, symbol: string, encoding: Encoding) => {
    const text = src.get(name);
    must(text !== undefined && name.startsWith('/project/'));
    const prefix = text.slice(0, at);
    return validate('cp16', {
      workspace,
      path: name.slice(9),
      digest: textDigest(text),
      symbol,
      line: prefix.split('\n').length - 1,
      column: units(prefix.slice(prefix.lastIndexOf('\n') + 1), encoding),
      encoding,
    });
  };
  function lookup(
    path: string,
    line: number,
    column: number,
    encoding: Encoding,
    mode: 'definitions' | 'references',
  ) {
    const { name, text } = source(path);
    const pos = offsetOf(text, line, column, encoding);
    const items =
      mode === 'definitions'
        ? service.getDefinitionAtPosition(name, pos)
        : service.getReferencesAtPosition(name, pos);
    const rows = (items ?? [])
      .filter((v) => src.has(v.fileName))
      .map((v) =>
        location(
          v.fileName,
          v.textSpan.start,
          src.get(v.fileName)?.slice(v.textSpan.start, v.textSpan.start + v.textSpan.length) ?? 'symbol',
          encoding,
        ),
      );
    return { rows: rows.slice(0, 128), incomplete: rows.length > 128 };
  }
  return {
    digest,
    lookup,
    symbols(path: string) {
      const { name } = source(path);
      const file = service.getProgram()?.getSourceFile(name);
      must(file);
      const rows: SymbolLocation[] = [];
      function visit(n: ts.Node) {
        if (
          (ts.isFunctionDeclaration(n) ||
            ts.isClassDeclaration(n) ||
            ts.isVariableDeclaration(n) ||
            ts.isMethodDeclaration(n) ||
            ts.isInterfaceDeclaration(n) ||
            ts.isTypeAliasDeclaration(n)) &&
          n.name
        ) {
          must(rows.length < 512, 'LIMIT');
          rows.push(location(name, n.name.getStart(file), n.name.getText(file), 'utf-16'));
        }
        ts.forEachChild(n, visit);
      }
      visit(file);
      return rows;
    },
    diagnostics(path: string) {
      const { name } = source(path);
      const list = [...service.getSyntacticDiagnostics(name), ...service.getSemanticDiagnostics(name)];
      return list.slice(0, 128).map((d) => ({
        code: d.code,
        severity: d.category,
        at: d.start,
        length: d.length,
        source: hash([digest, path, ts.version]),
      }));
    },
    close() {
      if (!disposed) service.dispose();
      disposed = true;
    },
  };
}
