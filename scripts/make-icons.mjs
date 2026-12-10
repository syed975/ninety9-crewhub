// Builds the app icons in public/icons/ from one SVG: a plain "99" on the Ninety9 dark
// background with the orange bar. Run after changing the design: node scripts/make-icons.mjs
// The glyphs are drawn as paths (no font needed), so the PNGs look the same on any machine.
import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, writeFileSync } from 'node:fs';

const BG = '#0e0e0f', FG = '#f4f4f2', ACCENT = '#FF4D2E';

// One "9" as a path on a 100x140 box: a ring (outer minus inner circle) plus a tail.
const nine = (x) => `
  <g transform="translate(${x},0)">
    <path fill-rule="evenodd" fill="${FG}" d="M50 0a50 50 0 1 1 0 100a50 50 0 1 1 0-100zm0 26a24 24 0 1 0 0 48a24 24 0 1 0 0-48z"/>
    <path fill="${FG}" d="M74 50h26v40c0 30-20 50-52 50h-14v-26h14c16 0 26-8 26-24z"/>
  </g>`;

// size: canvas px; pad: share of the canvas kept empty around the mark (maskable needs ~20%).
function svg(size, pad, rounded) {
  const markW = 230, markH = 190;            // two 9s (100 + 30 gap + 100) and the bar under them
  const scale = (size * (1 - pad * 2)) / Math.max(markW, markH);
  const ox = (size - markW * scale) / 2, oy = (size - markH * scale) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" rx="${rounded ? size * 0.19 : 0}" fill="${BG}"/>
  <g transform="translate(${ox},${oy}) scale(${scale})">
    ${nine(0)}${nine(130)}
    <rect x="45" y="168" width="140" height="18" rx="9" fill="${ACCENT}"/>
  </g>
</svg>`;
}

const out = 'public/icons';
mkdirSync(out, { recursive: true });
const icons = [
  ['icon-192.png', 192, 0.16, false],
  ['icon-512.png', 512, 0.16, false],
  ['maskable-512.png', 512, 0.24, false],   // safe zone for Android adaptive icons
  ['apple-touch-180.png', 180, 0.16, false], // iOS rounds the corners itself
];
for (const [name, size, pad, rounded] of icons) {
  const png = new Resvg(svg(size, pad, rounded)).render().asPng();
  writeFileSync(`${out}/${name}`, png);
  console.log(`${out}/${name}`);
}
writeFileSync('public/icon.svg', svg(512, 0.16, true));
console.log('public/icon.svg');
