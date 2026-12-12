// Offline Linux test fixture. Assemble a minimal image from the trusted Node runtime and its linked libraries.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

if (process.platform !== 'linux' || process.getuid() === 0 || process.version !== 'v24.16.0')
  throw Error('Requires non-root Linux with the pinned Node version');
const base = mkdtempSync(join(tmpdir(), 'omni-image-'));
const env = { PATH: '/usr/bin:/bin', LANG: 'C' };
try {
  const root = join(base, 'root');
  const modules = execFileSync('/usr/bin/ldd', [process.execPath], { encoding: 'utf8', env });
  const libraries = modules
    .split('\n')
    .map((line) => line.match(/(?:^|\s)(\/[^\s]+)\s+\(0x/)?.[1])
    .filter(Boolean);
  if (modules.includes('not found') || !libraries.length) throw Error('Cannot resolve system libraries');
  for (const path of libraries) {
    if (
      !/^\/(?:usr\/)?lib(?:64)?\/[A-Za-z0-9._+/-]+$/.test(path) ||
      path.includes('..') ||
      !statSync(path).isFile()
    )
      throw Error('Unexpected runtime dependency');
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(path, destination);
  }
  for (const d of ['usr/bin', 'work', 'tmp']) mkdirSync(join(root, d), { recursive: true });
  copyFileSync(process.execPath, join(root, 'usr/bin/node'));
  const executableDigest = createHash('sha256').update(readFileSync(process.execPath)).digest('hex');
  const archive = join(base, 'image.tar');
  execFileSync(
    '/usr/bin/tar',
    [
      '--sort=name',
      '--mtime=@0',
      '--numeric-owner',
      '--owner=0',
      '--group=0',
      '--mode=u+rwX,go+rX,go-w',
      '-cf',
      archive,
      '-C',
      root,
      '.',
    ],
    { env },
  );
  const image = execFileSync(
    '/usr/bin/docker',
    ['--host=unix:///var/run/docker.sock', 'image', 'import', archive],
    { encoding: 'utf8', env, timeout: 120000 },
  ).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('Missing immutable image ID');
  console.log(JSON.stringify({ image, executableDigest }));
} finally {
  rmSync(base, { recursive: true, force: true });
}
