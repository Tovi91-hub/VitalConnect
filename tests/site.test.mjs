/**
 * Static site checks for VitalConnect.
 *
 * These guard the things that are invisible until they are wrong in
 * production: colour contrast, stylesheet integrity, per-page metadata, and
 * the agreement between the CNAME file, robots.txt, sitemap.xml and the
 * router's own list of session-guarded pages.
 *
 * No dependencies and no browser, so this runs anywhere Node does:
 *
 *   node tests/site.test.mjs
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(join(ROOT, name), 'utf8');
const pages = readdirSync(ROOT).filter(f => f.endsWith('.html')).sort();

const ORIGIN = 'https://vitalconnect.myvitalharmony.com';

let passed = 0;
const failures = [];
function check(label, condition, detail = '') {
  if (condition) { passed++; console.log(`ok   ${label}`); }
  else { failures.push(`${label}${detail ? ` — ${detail}` : ''}`); console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

/* ---------------------------------------------------------------- *
 * Contrast. The palette is hand-maintained because the stylesheet
 * deliberately avoids color-mix(), so nothing recomputes these for us.
 * ---------------------------------------------------------------- */

function luminance(hex) {
  const n = hex.replace('#', '');
  const channels = [0, 2, 4].map(i => parseInt(n.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const css = read('style.css');
// The dark block redefines the same token names, so split on it to read each theme.
const DARK_SELECTOR = ':root[data-theme="dark"]';
const themes = {
  light: css.slice(0, css.indexOf(DARK_SELECTOR)),
  dark: css.slice(css.indexOf(DARK_SELECTOR))
};
const token = (theme, name) => {
  const m = themes[theme].match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  return m && m[1];
};

const PAIRS = [
  ['on-brand text on brand', 'on-brand', 'brand'],
  ['brand on page background', 'brand', 'bg'],
  ['brand on surface', 'brand', 'surface'],
  ['brand on brand-soft', 'brand', 'brand-soft'],
  ['brand-strong on surface', 'brand-strong', 'surface'],
  ['ink on page background', 'ink', 'bg']
];

for (const theme of ['light', 'dark']) {
  for (const [label, fg, bg] of PAIRS) {
    const a = token(theme, fg), b = token(theme, bg);
    const ratio = a && b ? contrast(a, b) : 0;
    check(
      `${theme}: ${label} meets WCAG AA`,
      ratio >= 4.5,
      a && b ? `${ratio.toFixed(2)}:1 (${a} on ${b})` : `token missing (${fg}/${bg})`
    );
  }
}

/* ---------------------------------------------------------------- *
 * Stylesheet integrity. A scripted edit once produced stray "};" and
 * truncated hex values that no test caught; these are cheap to assert.
 * ---------------------------------------------------------------- */

check('stylesheet braces balance',
  (css.match(/\{/g) || []).length === (css.match(/\}/g) || []).length,
  `${(css.match(/\{/g) || []).length} open / ${(css.match(/\}/g) || []).length} close`);

check('stylesheet has no stray "};"', !/\};/.test(css));

// url(#id) points at an SVG fragment (a gradient, a filter), not a colour, so
// those references are stripped before the hex values are validated.
const cssColours = css.replace(/url\(\s*#[^)]*\)/g, '');
const badHex = (cssColours.match(/#[0-9a-zA-Z]+/g) || [])
  .filter(h => !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(h));
check('stylesheet hex values are well formed', badHex.length === 0, badHex.join(', '));

// The gradient the trend chart fills with must actually exist in the markup,
// or the area silently renders as nothing.
const gradientRefs = [...css.matchAll(/url\(\s*#([A-Za-z][\w-]*)\s*\)/g)].map(m => m[1]);
for (const id of new Set(gradientRefs)) {
  check(`svg gradient #${id} is defined in a page`,
    pages.some(name => read(name).includes(`id="${id}"`)));
}

const defined = new Set([...css.matchAll(/^\s*(--[\w-]+):/gm)].map(m => m[1]));
const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]));
const undef = [...used].filter(t => !defined.has(t));
check('every var() token is defined', undef.length === 0, undef.join(', '));

/* ---------------------------------------------------------------- *
 * Page metadata.
 * ---------------------------------------------------------------- */

const brandLight = token('light', 'brand');
const descriptions = new Map();

for (const page of pages) {
  const html = read(page);
  const count = re => (html.match(re) || []).length;

  check(`${page}: exactly one <title>`, count(/<title>/g) === 1);
  check(`${page}: exactly one description`, count(/name="description"/g) === 1);
  check(`${page}: exactly one canonical`, count(/rel="canonical"/g) === 1);

  const canonical = (html.match(/rel="canonical" href="([^"]+)"/) || [])[1];
  check(`${page}: canonical uses the live origin`,
    canonical ? canonical.startsWith(ORIGIN) : false, canonical);

  const themeColor = (html.match(/name="theme-color" content="([^"]+)"/) || [])[1];
  check(`${page}: theme-color tracks --brand`,
    themeColor && themeColor.toLowerCase() === brandLight.toLowerCase(),
    `${themeColor} vs ${brandLight}`);

  const desc = (html.match(/name="description" content="([^"]+)"/) || [])[1] || '';
  if (descriptions.has(desc)) {
    check(`${page}: description is not a duplicate`, false, `same as ${descriptions.get(desc)}`);
  } else {
    descriptions.set(desc, page);
    check(`${page}: description is unique`, desc.length > 0);
  }
}

/* ---------------------------------------------------------------- *
 * Crawlability has to agree with the router. A page that redirects to
 * the sign-in screen has nothing for a crawler, so it must be noindex,
 * disallowed, and absent from the sitemap.
 * ---------------------------------------------------------------- */

const app = read('app.js');
const guardBlock = app.match(/const PROTECTED_PAGES = \[([\s\S]*?)\];/);
check('router exposes PROTECTED_PAGES', Boolean(guardBlock));

const guarded = guardBlock
  ? [...guardBlock[1].matchAll(/'([^']+\.html)'/g)].map(m => m[1])
  : [];
check('PROTECTED_PAGES is non-empty', guarded.length > 0, `${guarded.length} pages`);

const robots = read('robots.txt');
const sitemap = read('sitemap.xml');

for (const page of guarded) {
  const html = read(page);
  check(`${page}: guarded page is noindex`, /name="robots" content="noindex/.test(html));
  check(`${page}: guarded page is disallowed`, robots.includes(`Disallow: /${page}`));
  check(`${page}: guarded page is out of the sitemap`, !sitemap.includes(`/${page}<`));
}

check('404 is noindex', /name="robots" content="noindex/.test(read('404.html')));
check('sitemap declares the origin', sitemap.includes(`${ORIGIN}/`));
check('robots points at the sitemap', robots.includes(`Sitemap: ${ORIGIN}/sitemap.xml`));

const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
check('sitemap lists only public pages', listed.length > 0 &&
  listed.every(u => !guarded.some(g => u.endsWith(`/${g}`))), `${listed.length} URLs`);

/* ---------------------------------------------------------------- *
 * Custom domain. GitHub Pages reads CNAME literally: a scheme, a path
 * or a stray carriage return silently drops the custom domain.
 * ---------------------------------------------------------------- */

check('CNAME exists', existsSync(join(ROOT, 'CNAME')));
const cname = read('CNAME');
check('CNAME is a bare hostname',
  /^[a-z0-9.-]+\n?$/.test(cname) && !cname.includes('/') && !cname.includes(':'),
  JSON.stringify(cname));
check('CNAME matches the canonical origin',
  `https://${cname.trim()}` === ORIGIN, cname.trim());
check('CNAME has no carriage return', !cname.includes('\r'));

/* ---------------------------------------------------------------- *
 * Serving from a domain root instead of /VitalConnect/ only works
 * while every asset path stays relative.
 * ---------------------------------------------------------------- */

const absolute = [];
for (const page of pages) {
  for (const m of read(page).matchAll(/(?:href|src)="(\/[^/"][^"]*)"/g)) {
    absolute.push(`${page}: ${m[1]}`);
  }
}
check('no absolute asset paths', absolute.length === 0, absolute.join(', '));

check('og:image is present and sized', existsSync(join(ROOT, 'og-image.png')) &&
  read('index.html').includes('og:image:width" content="1200"'));

/* ---------------------------------------------------------------- *
 * Installability. The manifest, its icons and the service worker are
 * the difference between a site people visit and an app that sits on
 * a home screen, and all three fail silently when they drift.
 * ---------------------------------------------------------------- */

const manifestRaw = read('manifest.webmanifest');
let manifest = null;
try { manifest = JSON.parse(manifestRaw); } catch { /* reported below */ }
check('manifest.webmanifest is valid JSON', manifest !== null);

if (manifest) {
  check('manifest theme_color tracks --brand', manifest.theme_color === brandLight,
    `${manifest.theme_color} vs ${brandLight}`);
  check('manifest is standalone and scoped relatively',
    manifest.display === 'standalone' && manifest.scope === './' &&
    !manifest.start_url.startsWith('/'));

  // Reads width and height straight out of the PNG IHDR chunk, so a resized
  // or swapped icon cannot keep claiming a size it no longer has.
  const pngSize = name => {
    const buf = readFileSync(join(ROOT, name));
    return `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
  };

  for (const icon of manifest.icons) {
    check(`icon ${icon.src} exists`, existsSync(join(ROOT, icon.src)));
    if (existsSync(join(ROOT, icon.src))) {
      check(`icon ${icon.src} really is ${icon.sizes}`, pngSize(icon.src) === icon.sizes,
        pngSize(icon.src));
    }
  }

  // Android crops a maskable icon to a shape of its choosing, so at least one
  // icon has to declare that it survives it.
  check('a maskable icon is declared',
    manifest.icons.some(icon => String(icon.purpose || '').includes('maskable')));

  for (const url of (manifest.shortcuts || []).map(s => s.url)) {
    check(`manifest shortcut ${url} points at a real page`,
      existsSync(join(ROOT, url.replace('./', ''))));
  }
}

check('apple-touch-icon.png exists', existsSync(join(ROOT, 'apple-touch-icon.png')));

for (const page of pages) {
  const html = read(page);
  check(`${page} links the manifest`, html.includes('rel="manifest"'));
  check(`${page} links the apple touch icon`, html.includes('rel="apple-touch-icon"'));
}

/* The service worker precaches the shell by hand, so adding a page or a
 * feature script without listing it there would leave that one file
 * unreachable offline — exactly the kind of gap nobody notices until they
 * are on a train. This fails until sw.js agrees with the directory. */
const sw = read('sw.js');
for (const page of pages) {
  check(`sw.js precaches ${page}`, sw.includes(`'./${page}'`));
}
for (const asset of readdirSync(ROOT).filter(f => f.endsWith('.js') && f !== 'sw.js')) {
  check(`sw.js precaches ${asset}`, sw.includes(`'./${asset}'`));
}
check('sw.js precaches the stylesheet', sw.includes("'./style.css'"));
check('sw.js names a versioned cache', /const CACHE = 'vitalconnect-v\d+'/.test(sw));

/* ---------------------------------------------------------------- */

console.log('\n' + '-'.repeat(58));
if (failures.length) {
  console.log(`${passed} passed, ${failures.length} FAILED\n`);
  failures.forEach(f => console.log(`  - ${f}`));
  process.exit(1);
}
console.log(`${passed}/${passed} static site checks passed`);
