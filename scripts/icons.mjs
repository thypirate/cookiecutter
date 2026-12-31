// Draws the Cookie Cutter icon and writes src/icons/icon<size>.png.
// The drawing is our own: a 16x16 pixel cookie with a bite. Each size is a
// whole multiple of 16, so every pixel stays sharp.
// Run: node scripts/icons.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const COLOURS = {
  ".": [0, 0, 0, 0],
  o: [92, 51, 23, 255], // outline
  d: [181, 112, 48, 255], // shaded dough
  c: [217, 151, 78, 255], // dough
  l: [240, 188, 120, 255], // light on the dough
  k: [74, 38, 20, 255], // chocolate chip
  h: [128, 74, 42, 255], // light on a chip
};

const COOKIE = [
  ".....ooooo......",
  "...oolllcco..o..",
  "..ollcccccco....",
  ".olchkccccco..o.",
  ".olckkcccccoo...",
  "olcccccccccccoo.",
  "olccccchkcccccco",
  "olccccckkccccddo",
  "olchkccccccccddo",
  "occkkcccccchkddo",
  "occccccccccckddo",
  ".occcchkccccddo.",
  ".occcckkcccdddo.",
  "..occccccddddo..",
  "...oodddddoo....",
  ".....ooooo......",
];

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function png(size) {
  const scale = size / COOKIE.length;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const line = COOKIE[Math.floor(y / scale)];
    const row = [0];
    for (let x = 0; x < size; x++) row.push(...COLOURS[line[Math.floor(x / scale)]]);
    rows.push(Buffer.from(row));
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const folder = process.argv[2] ?? path.join(root, "src/icons");
mkdirSync(folder, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  writeFileSync(path.join(folder, `icon${size}.png`), png(size));
}
