import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
const output = new URL('../assets/', import.meta.url);
await mkdir(output, { recursive: true });
function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
  const type = Buffer.from(name), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([length, type, data, crc]);
}
function png(size) {
  const pixels = Buffer.alloc((size * 4 + 1) * size), header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const rgba = [0, 0, 0, 0];
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const px = (x + (sx + .5) / 4) / size * 256, py = (y + (sy + .5) / 4) / size * 256;
      const corner = Math.hypot(Math.max(0, Math.abs(px - 128) - 80), Math.max(0, Math.abs(py - 128) - 80));
      if (corner > 42) continue;
      const diamond = Math.abs(px - 128) + Math.abs(py - 128);
      const accent = diamond >= 62 && diamond <= 77 || diamond < 8;
      const color = accent ? [139, 220, 198] : [17, 25, 27];
      for (let c = 0; c < 3; c++) rgba[c] += color[c] / 16;
      rgba[3] += 255 / 16;
    }
    const offset = y * (size * 4 + 1) + 1 + x * 4;
    for (let c = 0; c < 4; c++) pixels[offset + c] = Math.round(rgba[c]);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
const sizes = [32, 48, 64, 256], images = sizes.map(png), header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((size, index) => { const start = 6 + index * 16; header[start] = size === 256 ? 0 : size; header[start + 1] = header[start]; header.writeUInt16LE(1, start + 4); header.writeUInt16LE(32, start + 6); header.writeUInt32LE(images[index].length, start + 8); header.writeUInt32LE(offset, start + 12); offset += images[index].length; });
await writeFile(new URL('icon.ico', output), Buffer.concat([header, ...images]));
await writeFile(new URL('icon.png', output), images.at(-1));
console.log('Created the Rodas desktop icons.');
