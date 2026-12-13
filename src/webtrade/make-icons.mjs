// Sinh icon PWA (PNG) cho web giao dịch, không cần thư viện ngoài: node src/webtrade/make-icons.mjs
// Hình: 3 cây nến trên nền tối (tự vẽ). Chạy 1 lần rồi commit các file trong public/icons/
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('./public/icons/', import.meta.url));
const BG = [0x11, 0x16, 0x1d, 255];
const GREEN = [0x26, 0xa6, 0x9a, 255];
const RED = [0xef, 0x53, 0x50, 255];
const BLUE = [0x3b, 0x82, 0xf6, 255];

// Hình trong hệ toạ độ 512×512: [x, y, w, h, bán kính góc, màu]
function shapes(maskable) {
  const s = maskable ? 0.78 : 1; // maskable: thu nội dung vào vùng an toàn, nền tràn viền
  const k = (v, c = 256) => c + (v - c) * s;
  const candle = (cx, wickTop, wickBottom, bodyTop, bodyH, color) => [
    [k(cx) - 7 * s, k(wickTop), 14 * s, (wickBottom - wickTop) * s, 7 * s, color],
    [k(cx) - 32 * s, k(bodyTop), 64 * s, bodyH * s, 10 * s, color],
  ];
  return [
    [0, 0, 512, 512, maskable ? 0 : 112, BG],
    ...candle(146, 120, 392, 170, 150, GREEN),
    ...candle(256, 96, 330, 140, 130, RED),
    ...candle(366, 150, 420, 200, 170, BLUE),
  ];
}

function inside(px, py, [x, y, w, h, r]) {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

// Raster có khử răng cưa (4×4 mẫu mỗi điểm ảnh)
function render(size, maskable) {
  const list = shapes(maskable);
  const SS = 4;
  const px = Buffer.alloc(size * size * 4);
  const scale = 512 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = (x + (sx + 0.5) / SS) * scale;
          const uy = (y + (sy + 0.5) / SS) * scale;
          for (let i = list.length - 1; i >= 0; i--) {
            if (inside(ux, uy, list[i])) {
              const c = list[i][5];
              r += c[0];
              g += c[1];
              b += c[2];
              a += 255;
              break;
            }
          }
        }
      }
      const n = SS * SS;
      const o = (y * size + x) * 4;
      const cov = a / 255;
      px[o] = cov ? Math.round(r / cov) : 0;
      px[o + 1] = cov ? Math.round(g / cov) : 0;
      px[o + 2] = cov ? Math.round(b / cov) : 0;
      px[o + 3] = Math.round(a / n);
    }
  }
  return px;
}

function png(size, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8 bit mỗi kênh
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function svg(maskable) {
  const hex = (c) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const body = shapes(maskable)
    .map(([x, y, w, h, r, c]) => `<rect x="${+x.toFixed(2)}" y="${+y.toFixed(2)}" width="${+w.toFixed(2)}" height="${+h.toFixed(2)}" rx="${+r.toFixed(2)}" fill="${hex(c)}"/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>\n`;
}

mkdirSync(OUT, { recursive: true });
for (const [name, size, maskable] of [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['maskable-512.png', 512, true],
  ['apple-touch-icon.png', 180, true], // iOS tự bo góc: dùng nền tràn viền
]) {
  writeFileSync(OUT + name, png(size, render(size, maskable)));
  console.log(`Đã tạo public/icons/${name}`);
}
writeFileSync(`${OUT}icon.svg`, svg(false));
console.log('Đã tạo public/icons/icon.svg');
