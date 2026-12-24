import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, publicPath, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { replyFile, type WebCommand } from '@omnioperator/wb-contracts';
import { checksum } from './link.js';
import { observeBlock } from './workspace.js';

const pageSize = 128 * 1024;
const maxImage = 32 * pageSize;

// Reject oversized images before passing any bytes to a browser decoder.
// Only recognize ordinary raster formats. Never interpret an SVG or HTML.
function imageType(file: string, data: Buffer) {
  function dimensions(w: number, h: number) {
    requireThat(w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16777216, 'BUDGET');
  }
  requireThat(data.length >= 30, 'DENIED');
  if (/\.png$/i.test(file) && data.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452') {
    dimensions(data.readUInt32BE(16), data.readUInt32BE(20));
    return 'image/png';
  }
  if (/\.jpe?g$/i.test(file) && data.readUInt16BE(0) === 0xffd8) {
    // The first frame header follows the bounded APP, DQT and other segments.
    for (let i = 2; i + 9 < data.length && data[i] === 0xff; ) {
      const marker = data.readUInt16BE(i);
      const length = data.readUInt16BE(i + 2);
      if (length < 2 || marker === 0xffda || marker === 0xffd9) break;
      if (marker === 0xffc0 || marker === 0xffc1 || marker === 0xffc2) {
        dimensions(data.readUInt16BE(i + 7), data.readUInt16BE(i + 5));
        return 'image/jpeg';
      }
      i += length + 2;
    }
  }
  if (/\.webp$/i.test(file) && data.toString('latin1', 0, 4) === 'RIFF') {
    const kind = data.toString('latin1', 8, 16);
    if (kind === 'WEBPVP8X') dimensions(data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1);
    else if (kind === 'WEBPVP8L' && data[20] === 0x2f) {
      const bits = data.readUInt32LE(21);
      dimensions((bits & 16383) + 1, ((bits >>> 14) & 16383) + 1);
    } else if (kind === 'WEBPVP8 ' && data.readUIntBE(23, 3) === 0x9d012a)
      dimensions(data.readUInt16LE(26) & 16383, data.readUInt16LE(28) & 16383);
    else throw Error('DENIED');
    return 'image/webp';
  }
  throw Error('DENIED');
}

export function readReplyFile(
  db: Journal,
  root: string,
  trust: number,
  { file, index, part }: Extract<WebCommand, { action: 'replyFile' }>,
) {
  requireThat(publicPath(file), 'DENIED');
  requireThat(index === db.get('workspace', 'revision'), 'CONFLICT');
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const position = items.findIndex((entry) => entry.file === file);
  const item = items[position];
  const identity = db.need<string[]>('workspace', 'identities')[position];
  requireThat(item && identity, 'CONFLICT');
  const location = { project: db.project, trust, generation: db.generation, index, ...item, part };
  if (!/\.(?:png|jpe?g|webp)$/i.test(file)) {
    requireThat(part === 0, 'DENIED');
    // Only return a locator. WB15 source still checks the selected bytes.
    return replyFile({ ...location, image: null });
  }
  requireThat(item.size <= maxImage, 'BUDGET');
  const offset = part * pageSize;
  requireThat(offset < item.size, 'DENIED');
  const hashes = db.need<string[][]>('workspace', 'chunks')[position];
  const block = (i: number) => {
    const data = observeBlock(root, item, identity, i);
    requireThat(data && checksum(data) === hashes?.[i], 'CONFLICT');
    return data;
  };
  const header = block(0);
  const type = imageType(file, header);
  const bytes = offset < caps.chunk ? header : block(Math.floor(offset / caps.chunk));
  const start = offset % caps.chunk;
  return replyFile({
    ...location,
    image: { type, data: bytes.subarray(start, start + pageSize).toString('base64') },
  });
}
