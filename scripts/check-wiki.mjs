import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const files = [join(root, 'README.md'), join(root, 'README.en.md'), join(root, 'docs/showcase/README.md')];
const wiki = join(root, 'docs/wiki');
for (const name of readdirSync(wiki)) if (name.endsWith('.md')) files.push(join(wiki, name));
const failures = [];
let links = 0;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const fences = (text.match(/^```/gm) ?? []).length;
  if (fences % 2 !== 0) failures.push(`${relative(root, file)} has an unclosed code fence`);
  for (const match of text.matchAll(/!?(?:\[[^\]\n]*\])\(([^)\n]+)\)/g)) {
    const raw = match[1].trim().replace(/^<|>$/g, '');
    if (!raw || /^(?:https?:|mailto:|data:)/i.test(raw) || raw.startsWith('#')) continue;
    const target = raw.split('#', 1)[0].split('?', 1)[0];
    if (!target) continue;
    links += 1;
    const path = resolve(file, '..', target);
    try {
      if (!statSync(path).isFile()) failures.push(`${relative(root, file)} -> ${raw} is not a file`);
    } catch {
      failures.push(`${relative(root, file)} -> ${raw} is missing`);
    }
  }
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Wiki and README checks passed: ${files.length} files, ${links} local links`);
}
