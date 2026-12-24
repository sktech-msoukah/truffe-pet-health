// Regenerates the synthetic photo fixtures with plain Node (no image library).
// Usage: node services/api/test-fixtures/photos/generate.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const out = (n, b) => writeFileSync(join(dir, n), b);

// ---- CRC32 + PNG helpers
const T = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc = (b) => {
  let c = -1;
  for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, c]);
};
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ihdr = (w, h) => {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(w, 0);
  b.writeUInt32BE(h, 4);
  b[8] = 8; // bit depth
  b[9] = 2; // RGB
  return chunk('IHDR', b);
};
const gradient = (x, y, w, h) => [
  Math.round((x / (w - 1)) * 255),
  Math.round((y / (h - 1)) * 255),
  160,
];

// plain.png: 64x48 RGB gradient, no metadata
{
  const w = 64,
    h = 48;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(gradient(x, y, w, h), y * (w * 3 + 1) + 1 + x * 3);
  }
  out(
    'plain.png',
    Buffer.concat([
      SIG,
      ihdr(w, h),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

// pixel-bomb.png: declares 30,000 x 30,000, carries one empty-ish IDAT (never decodable)
out(
  'pixel-bomb.png',
  Buffer.concat([
    SIG,
    ihdr(30000, 30000),
    chunk('IDAT', deflateSync(Buffer.alloc(1))),
    chunk('IEND', Buffer.alloc(0)),
  ]),
);

// plain.webp: 1x1 lossless WebP (public-domain minimal sample, VP8L)
out('plain.webp', Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'));

// pdf-renamed.jpg: a PDF with a .jpg name
out(
  'pdf-renamed.jpg',
  Buffer.from(
    '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    'latin1',
  ),
);

// ---- gps-orientation-6.jpg: grayscale baseline JPEG (DC-only blocks) + EXIF APP1 (Orientation 6, fake GPS)
function exif() {
  // Big-endian TIFF. Fake GPS: 48 51 24 N, 2 21 7 E (Paris centre, public coordinates, not a person).
  const parts = [];
  const u16 = (n) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n);
    return b;
  };
  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const entry = (tag, type, count, val) => Buffer.concat([u16(tag), u16(type), u32(count), val]);
  const hdr = Buffer.concat([Buffer.from('MM'), u16(42), u32(8)]);
  // IFD0 at 8: 2 entries -> 2 + 24 + 4 = 30 bytes, GPS IFD at 38
  const ifd0 = Buffer.concat([
    u16(2),
    entry(0x0112, 3, 1, Buffer.concat([u16(6), u16(0)])),
    entry(0x8825, 4, 1, u32(38)),
    u32(0),
  ]);
  // GPS IFD at 38: 4 entries -> 2 + 48 + 4 = 54 bytes; rationals at 92 (lat 24 bytes) and 116 (lon 24 bytes)
  const rat = (a) => Buffer.concat(a.flatMap((n) => [u32(n), u32(1)]));
  const gps = Buffer.concat([
    u16(4),
    entry(1, 2, 2, Buffer.from('N\0\0\0')),
    entry(2, 5, 3, u32(92)),
    entry(3, 2, 2, Buffer.from('E\0\0\0')),
    entry(4, 5, 3, u32(116)),
    u32(0),
  ]);
  parts.push(hdr, ifd0, gps, rat([48, 51, 24]), rat([2, 21, 7]));
  const tiff = Buffer.concat(parts);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), len, body]);
}

function jpeg(w, h) {
  const seg = (m, d) => {
    const l = Buffer.alloc(2);
    l.writeUInt16BE(d.length + 2);
    return Buffer.concat([Buffer.from([0xff, m]), l, d]);
  };
  const dqt = seg(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 8)]));
  const sof = seg(0xc0, Buffer.from([8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]));
  // DC table: 12 codes of length 4 (codes 0000..1011) for categories 0..11
  const dcCounts = [0, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const dht = Buffer.concat([
    seg(
      0xc4,
      Buffer.concat([
        Buffer.from([0x00]),
        Buffer.from(dcCounts),
        Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
      ]),
    ),
    // AC table: single symbol 0x00 (EOB), 1-bit code "0"
    seg(
      0xc4,
      Buffer.concat([
        Buffer.from([0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        Buffer.from([0]),
      ]),
    ),
  ]);
  const sos = seg(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0]));
  let bits = '';
  let prev = 0;
  for (let by = 0; by < h / 8; by++) {
    for (let bx = 0; bx < w / 8; bx++) {
      const v = 40 + Math.round(((bx + by) / (w / 8 + h / 8 - 2)) * 170);
      const dc = Math.round(((v - 128) * 8) / 8); // quant 8
      const diff = dc - prev;
      prev = dc;
      const cat = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
      bits += cat.toString(2).padStart(4, '0');
      if (cat) bits += (diff > 0 ? diff : diff + (1 << cat) - 1).toString(2).padStart(cat, '0');
      bits += '0'; // EOB
    }
  }
  bits += '1'.repeat((8 - (bits.length % 8)) % 8);
  const scan = [];
  for (let i = 0; i < bits.length; i += 8) {
    const b = parseInt(bits.slice(i, i + 8), 2);
    scan.push(b);
    if (b === 0xff) scan.push(0);
  }
  return { head: [dqt, sof, dht, sos], scan: Buffer.from(scan) };
}
{
  const { head, scan } = jpeg(64, 48);
  const jfif = Buffer.from([
    0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
  ]);
  out(
    'gps-orientation-6.jpg',
    Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      jfif,
      exif(),
      ...head,
      scan,
      Buffer.from([0xff, 0xd9]),
    ]),
  );
}
console.log('fixtures written to', dir);
