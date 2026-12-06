// Builds the page into public/: the bundled script and style with hashed names, the Lucide icons as an inline sprite,
// the favicon, and MapLibre for the route maps in a folder named by its version. public/ is what Cloudflare serves; it
// is not kept in git.

import { build, transform } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const ICONS = [
  'search', 'x', 'locate-fixed', 'map-pin', 'chevron-left', 'chevron-right', 'chevron-down', 'rotate-cw', 'bus-front', 'train-front', 'ship',
  'triangle-alert', 'megaphone', 'circle-user-round', 'bell', 'bell-ring', 'bell-off', 'check', 'circle-check', 'clock', 'minus', 'plus',
  'volume-2', 'vibrate', 'type', 'external-link', 'sun', 'moon', 'cloud', 'cloud-sun', 'cloud-moon', 'cloud-fog', 'cloud-drizzle',
  'cloud-rain', 'cloud-sun-rain', 'cloud-moon-rain', 'cloud-snow', 'cloud-lightning', 'cloud-hail',
  'route', 'footprints', 'navigation', 'arrow-down-up', 'house', 'briefcase', 'school', 'hospital', 'shopping-basket', 'shopping-bag',
  'history', 'trash-2', 'pencil', 'flag', 'graduation-cap', 'info', 'code', 'mail', 'map', 'map-pinned', 'plane', 'landmark', 'utensils',
  'church', 'languages', 'sun-moon', 'star',
];
const ACCENT = '#0e826b';

const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);

async function inner(name) {
  const svg = await readFile('node_modules/lucide-static/icons/' + name + '.svg', 'utf8');
  return svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/\s*\n\s*/g, '');
}

const script = await build({
  entryPoints: ['src/client/app.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2019', 'safari13', 'chrome80'],
  legalComments: 'none',
  write: false,
});
const js = script.outputFiles[0].text;
const css = (await transform(await readFile('src/client/style.css', 'utf8'), { loader: 'css', minify: true, target: ['safari13', 'chrome80'] })).code;

const symbols = [];
for (const name of ICONS) symbols.push('<symbol id="i-' + name + '" viewBox="0 0 24 24">' + (await inner(name)) + '</symbol>');
const sprite = '<svg xmlns="http://www.w3.org/2000/svg" style="display:none">' + symbols.join('') + '</svg>';

const favicon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="' + ACCENT + '"/>' +
  '<g transform="translate(12 12) scale(1.6667)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  (await inner('bus-front')) + '</g></svg>';

await rm('public', { recursive: true, force: true });
await mkdir('public/assets', { recursive: true });
const jsName = 'app.' + hash(js) + '.js';
const cssName = 'style.' + hash(css) + '.css';
await writeFile('public/assets/' + jsName, js);
await writeFile('public/assets/' + cssName, css);
// MapLibre loads its worker from beside itself, so its files keep their own names in a folder named by the version.
const maplibre = JSON.parse(await readFile('node_modules/maplibre-gl/package.json', 'utf8')).version;
const mapDir = 'assets/maplibre-gl-' + maplibre + '/';
await mkdir('public/' + mapDir, { recursive: true });
for (const f of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) await copyFile('node_modules/maplibre-gl/dist/' + f, 'public/' + mapDir + f);
const html = (await readFile('src/client/index.html', 'utf8'))
  .replace('{{css}}', cssName)
  .replace('{{js}}', jsName)
  .replace('{{icons}}', sprite)
  .replace('{{maplibre}}', '/' + mapDir);
await writeFile('public/index.html', html);
await writeFile('public/favicon.svg', favicon);
for (const f of ['apple-touch-icon.png', 'share.png', 'share-square.png']) await copyFile('src/client/' + f, 'public/' + f).catch(() => {});
await writeFile('public/_headers', '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n');
console.log('built', jsName, (js.length / 1024).toFixed(1) + ' KB', cssName, (css.length / 1024).toFixed(1) + ' KB');
