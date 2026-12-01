/**
 * Chuẩn hoá glass layer: mọi bề mặt "kính" dùng token --glass-*.
 * Bao gồm cả override dark/light và skeleton.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const file = path.join(ROOT, 'public/css/unified.css');
let s = fs.readFileSync(file, 'utf8');

const REPLACEMENTS = [
  // dark app-header
  [
    `[data-theme="dark"] .app-header {
  background: rgba(30,35,41,0.95);
  border-bottom-color: var(--border);
}`,
    `[data-theme="dark"] .app-header {
  background: var(--glass-bg);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-bottom-color: var(--glass-border);
}`,
  ],
  // dark topbar
  [
    `[data-theme="dark"] .topbar {
  background: rgba(11, 14, 17, 0.8);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.05);
}`,
    `[data-theme="dark"] .topbar {
  background: var(--glass-bg);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.05);
}`,
  ],
  // skeleton header
  [
    `.skeleton-header-fixed {
  position: fixed;
  top: 0; left: 0; right: 0;
  height: calc(56px + env(safe-area-inset-top, 0px));
  background: rgba(255,255,255,0.92);

  border-bottom: 1px solid var(--border);`,
    `.skeleton-header-fixed {
  position: fixed;
  top: 0; left: 0; right: 0;
  height: calc(56px + env(safe-area-inset-top, 0px));
  background: var(--glass-bg);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-bottom: 1px solid var(--glass-border);`,
  ],
  // skeleton nav
  [
    `.skeleton-nav-fixed {
  position: fixed;
  bottom: 0; left: 0; right: 0;
  height: calc(64px + env(safe-area-inset-bottom, 0px));
  background: rgba(255,255,255,0.92);

  border-top: 3px solid var(--primary);`,
    `.skeleton-nav-fixed {
  position: fixed;
  bottom: 0; left: 0; right: 0;
  height: calc(64px + env(safe-area-inset-bottom, 0px));
  background: var(--glass-bg);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-top: 3px solid var(--primary);`,
  ],
  // dark skeleton header
  [
    `[data-theme="dark"] .skeleton-header-fixed {
  background: rgba(30,35,41,0.97);

  border-bottom-color: var(--border);
}`,
    `[data-theme="dark"] .skeleton-header-fixed {
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-bottom-color: var(--glass-border);
}`,
  ],
  // dark skeleton nav
  [
    `[data-theme="dark"] .skeleton-nav-fixed {
  background: rgba(30,35,41,0.97);

  border-top-color: var(--primary);
}`,
    `[data-theme="dark"] .skeleton-nav-fixed {
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-top-color: var(--primary);
}`,
  ],
  // light skeleton
  [
    `[data-theme="light"] .skeleton-header-fixed { background: rgba(255,255,255,0.92); }
[data-theme="light"] .skeleton-nav-fixed { background: rgba(255,255,255,0.92); }`,
    `[data-theme="light"] .skeleton-header-fixed,
[data-theme="light"] .skeleton-nav-fixed {
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
}`,
  ],
];

let n = 0;
for (const [from, to] of REPLACEMENTS) {
  if (!s.includes(from)) {
    console.log('  ⚠ không khớp:', from.split('\n')[0].slice(0, 60));
    continue;
  }
  s = s.replace(from, to);
  n++;
}
fs.writeFileSync(file, s, 'utf8');
console.log('glass blocks chuẩn hoá:', n, '/', REPLACEMENTS.length);
