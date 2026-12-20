import assert from 'node:assert/strict';
import { lstatSync } from 'node:fs';

// The two guides use inline Markdown links. A checkout-relative reference
// must never become a link to an arbitrary file next to the installation.
function offline(text, intro) {
  assert.match(text, /^# .+\r?\n/, 'Missing guide title');
  const anchors = new Set(
    Array.from(
      text.matchAll(/^#{1,6} (.+)$/gm),
      ([, title]) => '#' + title.toLowerCase().replaceAll(' ', '-'),
    ),
  );
  const body = text.replace(/\[([^\]\n]*)\]\(([^)\n]*)\)/g, (link, label, target) => {
    if (anchors.has(target)) return link;
    const ref = /^\.\.\/((?:[\w-]+\/)+[\w-]+\.(?:md|json))(#[\p{L}\d-]+)?$/u.exec(target);
    assert(
      ref && lstatSync(new URL('../docs/' + ref[1], import.meta.url), { throwIfNoEntry: false })?.isFile(),
      'Invalid guide link ' + target,
    );
    return label + '（验收仓库 `docs/' + ref[1] + (ref[2] ?? '') + '`）';
  });
  return body.replace(/^(# .+\r?\n)/, '$1\n' + intro + '\n');
}

export function packageGuides(product, web) {
  return {
    'README.md': offline(
      product,
      '核验归档后，在项目目录运行 `omnicode web` 打开完整工作台。详见[本机 Web 工作台手册](WEB.md)。',
    ),
    'WEB.md': offline(
      web,
      '模型与隔离环境配置见[随包产品手册](README.md)。带有 `pnpm` 或 `scripts/` 的命令仅供独立验收仓库使用。本机开包无需安装开发工具。',
    ),
  };
}
