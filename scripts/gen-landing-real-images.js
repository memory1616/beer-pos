/**
 * Tạo biến thể WebP có content-hash cho ảnh thật trong public/landing-assets/.
 * Khác với gen-responsive-images.js: không phụ thuộc @resvg/resvg-js.
 * Chạy: node scripts/gen-landing-real-images.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ASSET_DIR = path.join(ROOT, 'public', 'landing-assets');
// Ảnh gốc JPG/PNG (2–5 MB) đã chuyển khỏi public/ (2027-01-01) để không bị
// phục vụ trực tiếp — script đọc ảnh gốc ở đây, ghi bản WebP đã nén vào public/.
const SOURCE_DIR = path.join(ROOT, 'assets-source', 'landing-originals');

const JOBS = [
  { base: 'bia-bom-vang', src: 'Bia Bom Vàng.JPG', widths: [480, 800, 1024] },
  { base: 'bia-bom-den', src: 'Bia Bom Đen.JPG', widths: [480, 800, 1024] },
  { base: 'chai-pet-800ml', src: 'Chai pet 800ml.JPG', widths: [480, 800, 1024] },
  { base: 'hop-den-mau-moi', src: 'Hộp đèn mẫu mới.JPG', widths: [480, 800, 1024] },
  { base: 'mac-kup-treo-tuong', src: 'Móc Kup treo tường.JPEG', widths: [480, 800] },
  { base: 'logo-real', src: 'Logo.png', widths: [160, 320] },
];

function hash8(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
}

(async () => {
  const manifest = {};
  for (const job of JOBS) {
    const srcPath = path.join(SOURCE_DIR, job.src);
    if (!fs.existsSync(srcPath)) {
      console.log(`[skip] ${job.base}: thiếu ${job.src}`);
      continue;
    }
    const variants = [];
    for (const w of job.widths) {
      const tmpOut = path.join(ASSET_DIR, `${job.base}-${w}.tmp.webp`);
      execFileSync('magick', [
        srcPath, '-auto-orient', '-resize', `${w}x`,
        '-quality', '80', '-define', 'webp:method=6', tmpOut,
      ], { stdio: 'ignore' });
      const buf = fs.readFileSync(tmpOut);
      const name = `${job.base}-${w}.${hash8(buf)}.webp`;
      fs.renameSync(tmpOut, path.join(ASSET_DIR, name));
      const kb = (buf.length / 1024).toFixed(1);
      console.log(`[ok] ${name} — ${kb} KB`);
      variants.push({ w, file: name, kb: +kb });
    }
    manifest[job.base] = { dir: '/landing-assets/', variants };
  }
  fs.writeFileSync(
    path.join(ROOT, 'scripts', '.landing-real-images-manifest.json'),
    JSON.stringify(manifest, null, 2), 'utf8'
  );
  console.log('\nManifest: scripts/.landing-real-images-manifest.json');
})();
