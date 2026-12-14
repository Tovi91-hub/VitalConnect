/**
 * End-to-end browser tests for VitalConnect.
 *
 * These drive the real pages in Chromium and cover the things a unit test
 * cannot: the auth guard, storage, rendering, mobile navigation, keyboard
 * access, and resistance to injected markup.
 *
 * Prerequisites:
 *   npm install -g playwright http-server   (or use npx)
 *
 * Run:
 *   npx http-server -p 8127 -s .            # in one terminal, from the repo root
 *   node tests/e2e.mjs                      # in another
 *
 * The server URL can be overridden with VC_BASE_URL.
 */

import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';

// Resolve Playwright whether it is installed locally or globally, so the
// suite runs without a package.json in this dependency-free project.
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  try {
    const { execSync } = await import('node:child_process');
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    ({ chromium } = require(`${globalRoot}/playwright`));
  } catch {
    console.error('Playwright is not installed. Run: npm install -g playwright');
    process.exit(1);
  }
}

const BASE = process.env.VC_BASE_URL || 'http://127.0.0.1:8127';

/* The avatar tests need a real image to upload. Rather than commit a binary
   fixture to a repository that has none, write one here: a minimal truecolour
   PNG, which is a header, one deflated scanline block and a checksum. */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function makePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    raw[p] = 0; // filter type: none
    p += 1;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b;
      p += 3;
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// Wide, not square, with a flat scarlet centre band the crop keeps whatever
// else happens, so the exported pixels can be checked against the preview.
const PHOTO = {
  name: 'portrait.png',
  mimeType: 'image/png',
  buffer: makePng(600, 300, (x, y) => (y > 90 && y < 210 ? [220, 40, 60] : [20, 60, 110]))
};

const results = [];
const consoleErrors = [];

async function clickSettled(target, selector) {
  const locator = target.locator(selector);
  await locator.scrollIntoViewIfNeeded();
  await target.waitForTimeout(350); // let scroll-behavior: smooth finish
  await locator.click();
}

const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ' -> ' + detail}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();

page.on('console', msg => {
  if (msg.type() === 'error') consoleErrors.push(`${page.url().split('/').pop()}: ${msg.text()}`);
});
page.on('pageerror', error => consoleErrors.push(`${page.url().split('/').pop()}: ${error.message}`));

/* ---------------------------------------------------------------- public */

await page.goto(`${BASE}/index.html`);
check('home renders header nav', await page.locator('.site-header .nav-links a').count() >= 4);

// A signed-out visitor must never be linked to a page whose guard bounces them
// to the sign-in screen: every such click is a lost visitor.
const publicNavHrefs = await page.locator('.site-header .nav-links a').evaluateAll(
  nodes => nodes.map(node => node.getAttribute('href'))
);
const guarded = [
  'dashboard.html', 'mood-check.html', 'mood-history.html', 'prayer-wall.html',
  'blessing-marketplace.html', 'help-board.html', 'my-posts.html', 'profile.html'
];
check('signed-out nav links nowhere guarded',
  publicNavHrefs.every(href => !guarded.includes(href)));
check('home renders footer', await page.locator('.site-footer').isVisible());
check('logo is inline SVG', await page.locator('.brand svg.logo').count() === 1);

// Theme toggle
const themeBefore = await page.getAttribute('html', 'data-theme');
await page.click('[data-theme-toggle]');
const themeAfter = await page.getAttribute('html', 'data-theme');
check('theme toggle switches theme', themeBefore !== themeAfter, `${themeBefore} -> ${themeAfter}`);
await page.reload();
check('theme persists across reload', await page.getAttribute('html', 'data-theme') === themeAfter);
await page.click('[data-theme-toggle]'); // back to light

/* -------------------------------------------------------------- auth guard */

await page.goto(`${BASE}/dashboard.html`);
await page.waitForURL(/login\.html/, { timeout: 5000 }).catch(() => {});
check('protected page redirects when signed out', page.url().includes('login.html'));
check('redirect remembers the target page', page.url().includes('next=dashboard.html'), page.url());

/* ------------------------------------------------------------------ login */

await page.fill('#email', 'demo@vitalconnect.com');
await page.fill('#password', 'WrongPassword1!');
await page.click('#loginForm button[type="submit"]');
await page.waitForTimeout(400);
check('bad password is rejected', await page.locator('.notice.error').count() === 1);
check('error message does not reveal whether the account exists',
  !(await page.locator('.notice.error').innerText()).toLowerCase().includes('no account'));

// Show/hide password toggle
await page.click('.password-toggle');
check('password toggle reveals the field', await page.getAttribute('#password', 'type') === 'text');
await page.click('.password-toggle');

await page.fill('#email', 'demo@vitalconnect.com');
await page.fill('#password', 'Password123!');
await page.click('#loginForm button[type="submit"]');
await page.waitForURL(/dashboard\.html/, { timeout: 8000 });
check('correct password signs in and honours ?next=', page.url().includes('dashboard.html'));

/* ------------------------------------------- passwords are hashed at rest */

const storedUsers = await page.evaluate(() => JSON.parse(localStorage.getItem('vc_users')));
check('no plaintext password in storage',
  storedUsers.every(u => /^sha256\$\d+\$/.test(u.password)),
  JSON.stringify(storedUsers.map(u => u.password.slice(0, 18))));

/* -------------------------------------------------------------- dashboard */

check('dashboard greets the member', (await page.locator('.welcome-strip h1').innerText()).includes('Demo'));
check('dashboard shows metric cards', await page.locator('.metric-card').count() === 4);
check('dashboard renders the trend chart', await page.locator('.trend-chart .tc-line').count() > 0);
// The chart is the product's payoff, so it has to arrive fully drawn: a
// filled area, labelled bands and a point per logged day, not a bare line.
check('the trend chart is drawn, not sketched',
  await page.locator('.trend-chart .tc-area').count() > 0 &&
  await page.locator('.trend-chart .tc-dot').count() > 0 &&
  // innerText is a HTMLElement property, so SVG <text> has to be read
  // through textContent.
  (await page.locator('.trend-chart .tc-axis')
    .evaluateAll(nodes => nodes.map(n => n.textContent))).join(' ') === 'Good Even Low');
// Its aspect ratio has to survive the card: a chart scaled by a browser with
// preserveAspectRatio="none" skews the stroke and turns the dots into ovals.
check('the trend chart keeps its aspect ratio',
  await page.locator('.trend-chart').first().getAttribute('preserveAspectRatio') === null);
check('dashboard shows a community feed', await page.locator('.activity-feed li').count() > 0);

// CLAUDE.md requires seeded content to carry a Sample tag wherever it shows.
// The dashboard feed is a place it shows.
const feedRows = await page.locator('.activity-feed li').count();
check('every seeded post in the dashboard feed is tagged Sample',
  await page.locator('.activity-feed li .tag-sample').count() === feedRows,
  `${await page.locator('.activity-feed li .tag-sample').count()} of ${feedRows}`);

// A card stretched to a neighbouring feed's height is the defect this guards:
// the chart card should be sized by its own contents.
const [chartBox, feedBox] = await Promise.all([
  page.locator('.grid-top > .card').first().boundingBox(),
  page.locator('.grid-top > .card').last().boundingBox()
]);
check('the chart card is not stretched to the feed',
  chartBox.height < feedBox.height, `${chartBox.height} vs ${feedBox.height}`);
check('sidebar is present', await page.locator('.sidebar a').count() === 8);

/* ------------------------------------------------------------- mood check */

await page.click('.sidebar a[href="mood-check.html"]');
await page.waitForSelector('#moodForm');
await page.click('.mood-option:has-text("Grateful") .mood-name');
await page.fill('#notes', 'End-to-end test entry');
await page.click('#moodForm button[type="submit"]');
await page.waitForTimeout(300);
check('mood entry saves', await page.locator('#moodFeedback .notice.success').count() === 1);

// Submitting with no mood chosen must be blocked.
await page.reload();
await page.waitForSelector('#moodForm');
await page.click('#moodForm button[type="submit"]');
check('mood is required', await page.locator('#mood-error').isVisible());

/* ----------------------------------------------------------- mood history */

await page.goto(`${BASE}/mood-history.html`);
await page.waitForSelector('.item-card');
const historyCount = await page.locator('.item-card').count();
check('history lists entries', historyCount > 0, `${historyCount} entries`);
check('history renders a breakdown chart', await page.locator('.bar-wrap').count() > 0);

await page.fill('#searchFilter', 'End-to-end');
await page.waitForTimeout(400);
check('history search filters entries', await page.locator('.item-card').count() === 1);
await page.fill('#searchFilter', '');
await page.waitForTimeout(400);

await page.selectOption('#rangeFilter', '7');
await page.waitForTimeout(200);
check('range filter re-renders', await page.locator('.metric-card').count() === 4);

/* ------------------------------------------------------------ prayer wall */

await page.goto(`${BASE}/prayer-wall.html`);
await page.waitForSelector('#prayerForm');
const prayersBefore = await page.locator('#boardBody .item-card').count();

await page.fill('#title', 'E2E prayer request');
await page.fill('#content', 'Posted by the automated end-to-end test run.');
await page.click('#prayerForm button[type="submit"]');
await page.waitForTimeout(300);
check('prayer posts', await page.locator('#boardBody .item-card').count() === prayersBefore + 1);

// "I am praying" toggle
const firstPray = page.locator('[data-pray]').first();
const countBefore = parseInt(await firstPray.locator('.count').innerText(), 10);
await firstPray.click();
await page.waitForTimeout(200);
const countAfter = parseInt(await page.locator('[data-pray]').first().locator('.count').innerText(), 10);
check('praying toggle changes the count', countAfter !== countBefore, `${countBefore} -> ${countAfter}`);

// Edit flow
await page.locator('[data-edit]').first().click();
await page.waitForTimeout(200);
check('edit populates the form', (await page.inputValue('#title')).length > 0);
await page.fill('#title', 'E2E prayer request (edited)');
await page.click('#prayerForm button[type="submit"]');
await page.waitForTimeout(300);
check('edit saves', (await page.locator('#boardBody').innerText()).includes('(edited)'));

// Ownership: another member's post must not offer Edit/Delete.
const otherCard = page.locator('.item-card', { hasText: 'Maria Alvarez' }).first();
check('cannot edit another member\'s post', await otherCard.locator('[data-edit]').count() === 0);

// Delete with confirmation dialog
const beforeDelete = await page.locator('#boardBody .item-card').count();
await page.locator('[data-delete-prayer]').first().click();
await page.waitForSelector('.modal');
check('delete asks for confirmation', await page.locator('.modal').isVisible());
await page.click('[data-modal-cancel]');
await page.waitForTimeout(200);
check('cancelling keeps the post', await page.locator('#boardBody .item-card').count() === beforeDelete);

await page.locator('[data-delete-prayer]').first().click();
await page.waitForSelector('.modal');
await page.click('[data-modal-confirm]');
await page.waitForTimeout(300);
check('confirming deletes the post', await page.locator('#boardBody .item-card').count() === beforeDelete - 1);

/* --------------------------------------------------------- XSS resistance */

await page.evaluate(() => {
  const items = JSON.parse(localStorage.getItem('vc_prayers'));
  items.unshift({
    id: 'xss1',
    title: '"><img src=x onerror="window.__XSS__=true">',
    content: '<script>window.__XSS2__=true<\/script>',
    authorEmail: 'demo@vitalconnect.com',
    authorName: '"><svg onload="window.__XSS3__=true">',
    createdAt: new Date().toISOString(),
    prayedBy: []
  });
  localStorage.setItem('vc_prayers', JSON.stringify(items));
});
await page.goto(`${BASE}/prayer-wall.html`);
await page.waitForSelector('#boardBody .item-card');
await page.waitForTimeout(400);
const xss = await page.evaluate(() => ({
  a: window.__XSS__ === true, b: window.__XSS2__ === true, c: window.__XSS3__ === true,
  injectedImg: document.querySelectorAll('#boardBody img[onerror]').length,
  injectedSvg: document.querySelectorAll('#boardBody svg[onload]').length
}));
check('markup in a post title does not execute', !xss.a && xss.injectedImg === 0, JSON.stringify(xss));
check('markup in post content does not execute', !xss.b);
check('markup in an author name does not execute', !xss.c && xss.injectedSvg === 0);
check('injected markup is shown as text',
  (await page.locator('#boardBody').innerText()).includes('onerror'));

// A hostile image URL must not survive into the DOM.
await page.evaluate(() => {
  const items = JSON.parse(localStorage.getItem('vc_blessings'));
  items.unshift({
    id: 'xssb', title: 'Bad image', description: 'Listing with a script URL as its photo.',
    category: 'Items', location: 'Nowhere', image: 'javascript:window.__XSS4__=true',
    status: 'available', authorEmail: 'demo@vitalconnect.com', authorName: 'Demo User',
    createdAt: new Date().toISOString()
  });
  localStorage.setItem('vc_blessings', JSON.stringify(items));
});
await page.goto(`${BASE}/blessing-marketplace.html`);
await page.waitForSelector('#boardBody');
await page.waitForTimeout(300);
const badImg = await page.evaluate(() =>
  Array.from(document.querySelectorAll('#boardBody img')).filter(i => i.getAttribute('src')?.startsWith('javascript:')).length);
check('javascript: image URL is stripped', badImg === 0);

/* ------------------------------------------------------------- help board */

await page.goto(`${BASE}/help-board.html`);
await page.waitForSelector('#helpForm');
await page.fill('#title', 'E2E help request');
await page.selectOption('#urgency', 'High');
await page.fill('#description', 'Automated end-to-end coverage for the help board.');
await page.click('#helpForm button[type="submit"]');
await page.waitForTimeout(300);
check('help request posts', (await page.locator('#boardBody').innerText()).includes('E2E help request'));

await page.selectOption('#statusFilter', 'all');
await page.waitForTimeout(200);
await page.selectOption('#urgencyFilter', 'High');
await page.waitForTimeout(300);
const urgencies = await page.locator('#boardBody .item-card .tag').allInnerTexts();
check('urgency filter applies', urgencies.every(t => t.includes('High')), urgencies.join('|'));

/* --------------------------------------------------------------- my posts */

await page.goto(`${BASE}/my-posts.html`);
await page.waitForSelector('.tab-row');
check('my posts lists entries', await page.locator('#boardBody .item-card').count() > 0);
await page.click('[data-tab="Mood"]');
await page.waitForTimeout(300);
const kinds = await page.locator('#boardBody .item-card .tag').allInnerTexts();
check('tab filter narrows to one kind', kinds.length > 0 && kinds.every(t => t === 'Mood'), kinds.join('|'));

/* ---------------------------------------------------------------- profile */

await page.goto(`${BASE}/profile.html`);
await page.waitForSelector('#profileForm');
await page.fill('#name', 'Renamed Member');
await page.click('#profileForm button[type="submit"]');
await page.waitForTimeout(400);
check('profile saves', await page.locator('#profileFeedback .notice.success').count() === 1);

await page.goto(`${BASE}/prayer-wall.html`);
await page.waitForSelector('#boardBody');
check('rename propagates to existing posts',
  (await page.locator('#boardBody').innerText()).includes('Renamed Member'));

// Password change
await page.goto(`${BASE}/profile.html`);
await page.waitForSelector('#passwordForm');
await page.fill('#currentPassword', 'WrongPass1!');
await page.fill('#newPassword', 'BrandNew123!');
await page.fill('#confirmNewPassword', 'BrandNew123!');
await page.click('#passwordForm button[type="submit"]');
await page.waitForTimeout(300);
check('wrong current password is rejected', await page.locator('#currentPassword[aria-invalid="true"]').count() === 1);

await page.fill('#currentPassword', 'Password123!');
await page.click('#passwordForm button[type="submit"]');
await page.waitForTimeout(500);
check('password change succeeds', await page.locator('#passwordFeedback .notice.success').count() === 1);

/* ------------------------------------------------------------ session end */

await page.click('[data-logout]');
await page.waitForSelector('.modal');
await page.click('[data-modal-confirm]');
await page.waitForURL(/login\.html/, { timeout: 5000 });
check('sign out returns to login', page.url().includes('login.html'));

// The new password must work, the old one must not.
await page.fill('#email', 'demo@vitalconnect.com');
await page.fill('#password', 'Password123!');
await page.click('#loginForm button[type="submit"]');
await page.waitForTimeout(600);
check('old password no longer works', page.url().includes('login.html'));

await page.fill('#password', 'BrandNew123!');
await page.click('#loginForm button[type="submit"]');
await page.waitForURL(/dashboard\.html/, { timeout: 8000 });
check('new password works', page.url().includes('dashboard.html'));

/* ---------------------------------------------------------- registration */

await context.clearCookies();
const fresh = await context.newPage();
fresh.on('pageerror', e => console.log('   [fresh pageerror]', e.message));
await fresh.goto(`${BASE}/index.html`);
await fresh.evaluate(() => localStorage.clear());
await fresh.goto(`${BASE}/register.html`);
await fresh.waitForSelector('#registerForm');

await fresh.fill('#password', 'abc');
await fresh.waitForTimeout(150);
check('strength meter reacts to typing',
  (await fresh.locator('.strength-label').innerText()).includes('Weak') ||
  (await fresh.locator('.strength-label').innerText()).includes('Very weak'));

await fresh.click('#registerForm button[type="submit"]');
await fresh.waitForTimeout(300);
const invalidCount = await fresh.locator('[aria-invalid="true"]').count();
check('empty registration reports every bad field', invalidCount >= 4, `${invalidCount} fields flagged`);

await fresh.fill('#name', 'New Member');
await fresh.fill('#email', 'demo@vitalconnect.com');
await fresh.fill('#password', 'GoodPass123!');
await fresh.fill('#confirmPassword', 'GoodPass123!');
await fresh.fill('#city', 'Indianapolis');
await fresh.fill('#state', 'IN');
await fresh.click('#registerForm button[type="submit"]');
await fresh.waitForTimeout(400);
check('duplicate email is rejected', await fresh.locator('#email[aria-invalid="true"]').count() === 1);

await fresh.fill('#email', 'brand.new@example.com');
await fresh.fill('#confirmPassword', 'Mismatch123!');
await fresh.click('#registerForm button[type="submit"]');
await fresh.waitForTimeout(300);
check('password mismatch is rejected', await fresh.locator('#confirmPassword[aria-invalid="true"]').count() === 1);

await fresh.fill('#confirmPassword', 'GoodPass123!');
await fresh.click('#registerForm button[type="submit"]');
await fresh.waitForURL(/dashboard\.html/, { timeout: 8000 }).catch(() => {});
check('valid registration signs in', fresh.url().includes('dashboard.html'));
await fresh.close();

/* ------------------------------------------------------ mobile navigation */

const mobile = await context.newPage();
await mobile.setViewportSize({ width: 390, height: 844 });
await mobile.goto(`${BASE}/index.html`);
check('desktop nav is hidden on mobile', !(await mobile.locator('.nav-links').isVisible()));
check('hamburger is shown on mobile', await mobile.locator('#navToggle').isVisible());
check('drawer starts closed', !(await mobile.locator('#mobileNav').isVisible()));

await mobile.click('#navToggle');
await mobile.waitForTimeout(200);
check('hamburger opens the drawer', await mobile.locator('#mobileNav').isVisible());
check('drawer exposes navigation links', await mobile.locator('#mobileNav a').count() >= 7);
check('toggle reports expanded state', await mobile.getAttribute('#navToggle', 'aria-expanded') === 'true');

await mobile.keyboard.press('Escape');
await mobile.waitForTimeout(200);
check('Escape closes the drawer', !(await mobile.locator('#mobileNav').isVisible()));

await mobile.click('#navToggle');
await mobile.click('#mobileNav a[href="about.html"]');
await mobile.waitForURL(/about\.html/, { timeout: 5000 });
check('drawer link navigates', mobile.url().includes('about.html'));

// The registration test left this context signed in as the new member, so the
// member pages are reachable directly.
await mobile.goto(`${BASE}/dashboard.html`);
await mobile.waitForSelector('.welcome-strip', { timeout: 8000 });
check('signed-in session is shared across tabs', mobile.url().includes('dashboard.html'));

// No horizontal overflow at phone width, including on data-heavy pages.
for (const path of ['dashboard.html', 'mood-history.html', 'blessing-marketplace.html', 'profile.html']) {
  await mobile.goto(`${BASE}/${path}`);
  await mobile.waitForTimeout(400);
  const overflow = await mobile.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no horizontal overflow on ${path}`, overflow <= 1, `${overflow}px`);
}
await mobile.close();

/* ----------------------------------------------------- keyboard and a11y */

const kb = await context.newPage();
await kb.goto(`${BASE}/index.html`);
await kb.keyboard.press('Tab');
const firstFocus = await kb.evaluate(() => document.activeElement?.className || '');
check('first Tab reaches the skip link', firstFocus.includes('skip-link'), firstFocus);

const landmarks = await kb.evaluate(() => ({
  main: document.querySelectorAll('main#main-content').length,
  header: document.querySelectorAll('header.site-header').length,
  footer: document.querySelectorAll('footer.site-footer').length,
  navLabels: Array.from(document.querySelectorAll('nav')).every(n => n.hasAttribute('aria-label')),
  h1: document.querySelectorAll('h1').length,
  current: document.querySelectorAll('[aria-current="page"]').length
}));
check('landmarks are present and labelled',
  landmarks.main === 1 && landmarks.header === 1 && landmarks.footer === 1 && landmarks.navLabels,
  JSON.stringify(landmarks));
check('exactly one h1 per page', landmarks.h1 === 1, String(landmarks.h1));
check('current page is marked for assistive tech', landmarks.current >= 1);

// Duplicate ids break label association and querySelector lookups.
for (const path of ['index.html', 'dashboard.html', 'prayer-wall.html', 'profile.html', 'register.html']) {
  await kb.goto(`${BASE}/${path}`);
  await kb.waitForTimeout(350);
  const dupes = await kb.evaluate(() => {
    const seen = new Map();
    for (const el of document.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) || 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  });
  check(`no duplicate ids on ${path}`, dupes.length === 0, dupes.join(','));
}

// Every form control must have an accessible name.
await kb.goto(`${BASE}/register.html`);
await kb.waitForTimeout(300);
const unlabelled = await kb.evaluate(() =>
  Array.from(document.querySelectorAll('input, select, textarea'))
    .filter(el => !el.labels?.length && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby'))
    .map(el => el.id || el.name || el.type));
check('every register field is labelled', unlabelled.length === 0, unlabelled.join(','));
await kb.close();

/* ------------------------------------------------------- resilience cases */

const resilient = await context.newPage();
await resilient.goto(`${BASE}/index.html`);
await resilient.evaluate(() => localStorage.setItem('vc_prayers', '{not valid json'));
await resilient.goto(`${BASE}/login.html`);
await resilient.waitForTimeout(300);
const quarantined = await resilient.evaluate(() => ({
  recovered: localStorage.getItem('vc_prayers'),
  backup: localStorage.getItem('vc_prayers__corrupt')
}));
check('corrupt storage is quarantined, not fatal',
  quarantined.recovered === '[]' && quarantined.backup === '{not valid json',
  JSON.stringify(quarantined));

// A tampered ?next= must not be able to bounce the member off-site.
// Sign out first: the login page sends an already-authenticated visitor
// straight to the dashboard.
// Sign out and clear any lockout: the login page sends an already
// authenticated visitor straight to the dashboard, and an earlier block
// deliberately failed some sign-in attempts.
await resilient.evaluate(() => {
  localStorage.removeItem('vc_session');
  localStorage.removeItem('vc_lockouts');
});
await resilient.goto(`${BASE}/login.html?next=https://evil.example.com`);
await resilient.waitForSelector('#loginForm');
await resilient.fill('#email', 'demo@vitalconnect.com');
await resilient.fill('#password', 'Password123!');
await resilient.click('#loginForm button[type="submit"]');
await resilient.waitForTimeout(2000);
check('open-redirect via ?next= is refused',
  resilient.url().includes('dashboard.html'), resilient.url());

// The same guard, exercised directly across a range of hostile values.
const nextResults = await resilient.evaluate(() => ({
  external: VitalConnect.safeNext('https://evil.example.com'),
  protocolRelative: VitalConnect.safeNext('//evil.example.com'),
  script: VitalConnect.safeNext('javascript:alert(1)'),
  unknownPage: VitalConnect.safeNext('index.html'),
  allowed: VitalConnect.safeNext('mood-history.html')
}));
check('safeNext only accepts known member pages',
  nextResults.external === '' && nextResults.protocolRelative === '' &&
  nextResults.script === '' && nextResults.unknownPage === '' &&
  nextResults.allowed === 'mood-history.html',
  JSON.stringify(nextResults));
await resilient.close();

/* ------------------------------------------------------- every page loads */

const pages = ['index.html', 'about.html', 'contact.html', 'policies.html', 'login.html',
  'register.html', 'dashboard.html', 'profile.html', 'mood-check.html', 'mood-history.html',
  'prayer-wall.html', 'blessing-marketplace.html', 'help-board.html', 'my-posts.html', '404.html'];

for (const path of pages) {
  const response = await page.goto(`${BASE}/${path}`);
  await page.waitForTimeout(250);
  const rendered = await page.evaluate(() => ({
    header: !!document.querySelector('.site-header'),
    footer: !!document.querySelector('.site-footer'),
    mainText: (document.querySelector('#main-content')?.innerText || '').trim().length
  }));
  check(`${path} renders chrome and content`,
    response.status() === 200 && rendered.header && rendered.footer && rendered.mainText > 40,
    JSON.stringify(rendered));
}

/* --------------------------------------------- review-round regressions */

// P1: a session written before expiresAt existed must not be treated as
// immortal. requireAuth() would otherwise renew it for another eight hours.
const legacy = await context.newPage();
await legacy.goto(`${BASE}/index.html`);
await legacy.evaluate(() => {
  localStorage.setItem('vc_session', JSON.stringify({
    email: 'demo@vitalconnect.com', name: 'Demo User', role: 'member',
    loggedInAt: new Date(Date.now() - 30 * 86400000).toISOString()  // 30 days old
  }));
});
await legacy.goto(`${BASE}/dashboard.html`);
await legacy.waitForTimeout(600);
check('a stale pre-upgrade session (no expiresAt) is rejected',
  legacy.url().includes('login.html'), legacy.url());

// The derived expiry must still honour a session that is genuinely recent.
await legacy.goto(`${BASE}/index.html`);
await legacy.evaluate(() => {
  localStorage.setItem('vc_session', JSON.stringify({
    email: 'demo@vitalconnect.com', name: 'Demo User', role: 'member',
    loggedInAt: new Date().toISOString()
  }));
});
await legacy.goto(`${BASE}/dashboard.html`);
await legacy.waitForTimeout(600);
check('a recent pre-upgrade session is still honoured',
  legacy.url().includes('dashboard.html'), legacy.url());
await legacy.close();

// P1: if the user write fails mid-migration, the schema must NOT be stamped
// as upgraded — doing so would leave plaintext passwords behind a login that
// only accepts hashes, locking every account out.
const quota = await context.newPage();
await quota.goto(`${BASE}/index.html`);
await quota.evaluate(() => {
  localStorage.setItem('vc_users', JSON.stringify([
    { id: 1, name: 'Legacy User', email: 'legacy@vitalconnect.com',
      password: 'PlainText123!', role: 'member', city: 'Indianapolis', state: 'IN' }
  ]));
  localStorage.removeItem('vc_schema');
  localStorage.removeItem('vc_session');
});
// Make only the user write fail, the way a near-full quota would.
await quota.addInitScript(() => {
  const real = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (key === 'vc_users') throw new DOMException('quota', 'QuotaExceededError');
    return real.call(this, key, value);
  };
});
await quota.goto(`${BASE}/login.html`);
await quota.waitForTimeout(600);
const halted = await quota.evaluate(() => ({
  schema: localStorage.getItem('vc_schema'),
  password: JSON.parse(localStorage.getItem('vc_users'))[0].password
}));
check('a failed migration write leaves the schema version alone',
  halted.schema === null && halted.password === 'PlainText123!', JSON.stringify(halted));
await quota.close();

// ...and the next load, without the failure, completes it. Migration has to be
// safe to re-run.
const recovered = await context.newPage();
await recovered.goto(`${BASE}/login.html`);
await recovered.waitForTimeout(600);
const after = await recovered.evaluate(() => ({
  schema: localStorage.getItem('vc_schema'),
  password: JSON.parse(localStorage.getItem('vc_users'))[0].password
}));
check('migration completes on the next load',
  after.schema === '2' && after.password.startsWith('sha256$'), JSON.stringify(after));

// P2: deleting an account must also remove that address from other members'
// prayedBy and offers, not just the posts it authored.
await recovered.evaluate(() => localStorage.clear());
await recovered.goto(`${BASE}/login.html`);
await recovered.fill('#email', 'demo@vitalconnect.com');
await recovered.fill('#password', 'Password123!');
await recovered.click('#loginForm button[type="submit"]');
await recovered.waitForURL(/dashboard\.html/, { timeout: 10000 });

const seededInteraction = await recovered.evaluate(() =>
  JSON.parse(localStorage.getItem('vc_prayers'))
    .some(p => p.authorEmail !== 'demo@vitalconnect.com' &&
               (p.prayedBy || []).includes('demo@vitalconnect.com')));
check('seed data has the member praying on someone else\'s post', seededInteraction);

await recovered.goto(`${BASE}/profile.html`);
await recovered.waitForSelector('#deleteAccount');
await recovered.locator('#deleteAccount').scrollIntoViewIfNeeded();
await recovered.waitForTimeout(350);
await recovered.locator('#deleteAccount').click();
await recovered.waitForSelector('.modal');
await recovered.click('[data-modal-confirm]');
await recovered.waitForURL(/index\.html/, { timeout: 10000 });

const residue = await recovered.evaluate(() => {
  const email = 'demo@vitalconnect.com';
  const prayers = JSON.parse(localStorage.getItem('vc_prayers') || '[]');
  const help = JSON.parse(localStorage.getItem('vc_help_requests') || '[]');
  return {
    ownPostsLeft: prayers.filter(p => p.authorEmail === email).length,
    prayedByLeft: prayers.filter(p => (p.prayedBy || []).includes(email)).length,
    offersLeft: help.filter(h => (h.offers || []).includes(email)).length,
    othersPostsKept: prayers.length
  };
});
check('account deletion scrubs the address from other members\' posts',
  residue.ownPostsLeft === 0 && residue.prayedByLeft === 0 && residue.offersLeft === 0,
  JSON.stringify(residue));
check('other members\' posts survive the deletion', residue.othersPostsKept > 0);
await recovered.close();

/* -------------------------------------------------- offline and install */

// The whole premise is one tap a day on a phone, which means the app has to
// open on a train. This drives the real service worker in its own context,
// then pulls the network out from under it. 127.0.0.1 counts as a secure
// origin, so registration behaves here exactly as it does on the live site.
const offlineCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const offline = await offlineCtx.newPage();

await offline.goto(`${BASE}/index.html`);
const registration = await offline.evaluate(async () => {
  const reg = await navigator.serviceWorker.ready.catch(() => null);
  return reg ? { scoped: reg.scope.endsWith('/'), active: !!reg.active } : null;
});
check('service worker registers and activates', !!registration && registration.active,
  JSON.stringify(registration));

const manifestOk = await offline.evaluate(async () => {
  const href = document.querySelector('link[rel="manifest"]')?.href;
  if (!href) return null;
  const res = await fetch(href);
  const json = await res.json();
  const icons = await Promise.all(
    json.icons.map(icon => fetch(new URL(icon.src, href)).then(r => r.status))
  );
  return { status: res.status, icons, name: json.short_name };
});
check('manifest and its icons are served',
  !!manifestOk && manifestOk.status === 200 && manifestOk.icons.every(s => s === 200),
  JSON.stringify(manifestOk));

// An install bar that appeared without the browser offering installation
// would be a dead end, so its default state is absent.
check('no install bar without a browser prompt',
  await offline.locator('#installBar').count() === 0);

await offlineCtx.setOffline(true);
await offline.reload({ waitUntil: 'load' });
const offlineHome = await offline.evaluate(() => ({
  heading: !!document.querySelector('h1'),
  checkin: !!document.querySelector('#homeCheckin .checkin-title, #homeCheckin .mood-option'),
  // A cached page without its cached stylesheet would still "load", so the
  // computed background proves style.css came back too.
  styled: getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)'
}));
check('the homepage loads with no network',
  offlineHome.heading && offlineHome.checkin && offlineHome.styled, JSON.stringify(offlineHome));

// Precaching means pages the visitor never opened while online are there too.
await offline.goto(`${BASE}/about.html`, { waitUntil: 'load' });
check('a page never visited online still loads offline',
  (await offline.locator('.site-header .nav-links a').count()) >= 4 &&
  (await offline.locator('h1').count()) === 1);

await offlineCtx.setOffline(false);

// The check-in has to survive a mis-tap and a returning visit, because both
// happen far more often than a first visit does.
await offline.goto(`${BASE}/index.html`);
await offline.evaluate(() => localStorage.removeItem('vc_guest'));
await offline.reload();
await offline.locator('#homeCheckin button[data-mood="Anxious"]').click();
check('a guest check-in is stored',
  await offline.evaluate(() => JSON.parse(localStorage.getItem('vc_guest') || '[]').length) === 1);

await offline.locator('#homeUndo').click();
check('undo removes the entry and returns the picker',
  await offline.evaluate(() => JSON.parse(localStorage.getItem('vc_guest') || '[]').length) === 0 &&
  await offline.locator('#homeMoodGrid').count() === 1);

await offline.locator('#homeCheckin button[data-mood="Calm"]').click();
await offline.fill('#homeNote', 'slept badly');
await offline.locator('#homeNoteSave').click();
await offline.reload();
const returning = await offline.evaluate(() => ({
  mood: document.querySelector('#homeCheckin .checkin-title')?.textContent.trim(),
  note: document.querySelector('#homeNote')?.value,
  grid: document.querySelectorAll('#homeMoodGrid').length
}));
check('a returning visitor sees today\'s entry, not a blank grid',
  returning.mood === 'Calm.' && returning.note === 'slept badly' && returning.grid === 0,
  JSON.stringify(returning));

await offline.close();
await offlineCtx.close();

/* ------------------------------------------------------------- contact */

// This form used to thank you for an empty message. It carries novalidate, so
// nothing but its own handler stands between a blank submit and a success
// notice, and for a while nothing did.
const contactCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const contact = await contactCtx.newPage();

await contact.goto(`${BASE}/contact.html`);
await contact.click('#contactForm button[type="submit"]');
await contact.waitForTimeout(200);
check('an empty contact form is refused, not thanked',
  await contact.locator('.field-error').count() === 4 &&
  await contact.locator('#contactForm [aria-invalid="true"]').count() === 4 &&
  !(await contact.locator('#contactFeedback').innerText()).toLowerCase().includes('thank'));
check('the first invalid field takes focus',
  await contact.evaluate(() => document.activeElement.id) === 'name');

await contact.goto(`${BASE}/contact.html`);
await contact.fill('#name', 'Ada');
await contact.fill('#email', 'not-an-email');
await contact.fill('#subject', 'Hello');
await contact.fill('#message', 'This message is comfortably long enough.');
await contact.click('#contactForm button[type="submit"]');
await contact.waitForTimeout(200);
check('a malformed email address is caught',
  await contact.locator('#email-error').count() === 1 &&
  await contact.locator('#contactMailto').count() === 0);

await contact.goto(`${BASE}/contact.html`);
await contact.fill('#name', 'Ada Lovelace');
await contact.fill('#email', 'ada@example.com');
await contact.fill('#subject', 'Feedback on the <chart>');
await contact.fill('#message', 'The trend chart is lovely & clear.');
await contact.click('#contactForm button[type="submit"]');
await contact.waitForTimeout(400);
const mailto = await contact.locator('#contactMailto').getAttribute('href');
check('a valid message becomes a real mailto link',
  !!mailto && mailto.startsWith('mailto:support@myvitalharmony.com?subject='), mailto);
// Angle brackets and ampersands in a subject must survive as data rather than
// breaking out of either the URL or the attribute they are written into.
check('contact fields are encoded, not injected',
  !!mailto && mailto.includes('%3Cchart%3E') && mailto.includes('%26') &&
  !mailto.includes('<chart>'), mailto);
check('the page does not claim to have sent anything itself',
  !(await contact.locator('#contactFeedback').innerText()).toLowerCase().includes('has been captured'));

await contact.close();
await contactCtx.close();

/* ----------------------------------------------- profile photo and stats */

// The profile is the one page where a member changes how they appear
// everywhere else, so the photo has to reach the header chip, survive a
// reload, and be removable without trace.
const photoCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const photo = await photoCtx.newPage();
photo.on('console', msg => {
  if (msg.type() === 'error') consoleErrors.push(`photo ${photo.url().split('/').pop()}: ${msg.text()}`);
});
photo.on('pageerror', error => consoleErrors.push(`photo pageerror: ${error.message}`));

await photo.goto(`${BASE}/login.html`);
await photo.fill('#email', 'demo@vitalconnect.com');
await photo.fill('#password', 'Password123!');
await photo.click('button[type="submit"]');
await photo.waitForURL(/dashboard/);

await photo.goto(`${BASE}/profile.html`);
await photo.waitForSelector('.profile-stat');

// Every figure in the profile header goes somewhere that lists those entries.
const statLinks = await photo.$$eval('.profile-stat', nodes => nodes.map(node => [
  node.querySelector('.profile-stat-label').textContent.trim(),
  node.getAttribute('href')
]));
check('each profile figure links to its own entries',
  JSON.stringify(statLinks) === JSON.stringify([
    ['Moods', 'mood-history.html'],
    ['Prayers', 'my-posts.html?tab=Prayer'],
    ['Listings', 'my-posts.html?tab=Blessing'],
    ['Requests', 'my-posts.html?tab=Help']
  ]), JSON.stringify(statLinks));

await photo.click('.profile-stat[href="my-posts.html?tab=Prayer"]');
await photo.waitForURL(/my-posts/);
await photo.waitForSelector('[data-tab]');
check('a figure opens My Posts on the matching tab',
  (await photo.locator('[data-tab][aria-selected="true"]').getAttribute('data-tab')) === 'Prayer');

// A hand-edited or stale parameter must not leave the page with no tab at all.
await photo.goto(`${BASE}/my-posts.html?tab=Nonsense`);
await photo.waitForSelector('[data-tab]');
check('an unknown tab parameter falls back to All',
  (await photo.locator('[data-tab][aria-selected="true"]').getAttribute('data-tab')) === 'all' &&
  await photo.locator('[data-tab][aria-selected="true"]').count() === 1);

await photo.goto(`${BASE}/profile.html`);
check('the profile starts on initials, not a photo',
  await photo.locator('.avatar-edit .avatar img').count() === 0 &&
  (await photo.textContent('#avatarPick')).includes('Add'));

// A file that is not an image is dropped without opening the cropper.
await photo.setInputFiles('#avatarFile',
  { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
await photo.waitForTimeout(250);
check('a file that is not an image never opens the cropper',
  await photo.locator('.modal-crop').count() === 0);

const [firstChooser] = await Promise.all([
  photo.waitForEvent('filechooser'),
  photo.click('#avatarPick')
]);
await firstChooser.setFiles(PHOTO);
await photo.waitForSelector('.modal-crop');
check('the button opens a file chooser, and a photo opens the cropper', true);

await photo.fill('#vcCropZoom', '150');
await photo.dispatchEvent('#vcCropZoom', 'input');
await photo.waitForTimeout(100);

// What the preview shows is what gets exported: the same paint routine runs
// at both sizes, so the middle of the frame has to agree.
const previewPixel = await photo.$eval('#vcCropCanvas', canvas => {
  const data = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
  return [data[0], data[1], data[2]];
});

await photo.click('[data-modal-confirm]');
const cropped = await photo.locator('.avatar-edit .avatar img')
  .waitFor({ timeout: 5000 }).then(() => true, () => false);
check('the cropped photo replaces the initials on the profile', cropped);

const saved = await photo.evaluate(() => {
  const me = JSON.parse(localStorage.getItem('vc_users'))
    .find(user => user.email === 'demo@vitalconnect.com');
  return me.avatar || '';
});
check('the photo is stored on the account as an image data URL',
  /^data:image\/(webp|jpeg);base64,/.test(saved), saved.slice(0, 32));
check('the stored photo is small enough to live in LocalStorage',
  saved.length > 0 && saved.length < 400 * 1024, `${Math.round(saved.length / 1024)}kB`);

const exportedPixel = await photo.evaluate(src => new Promise(resolve => {
  const image = new Image();
  image.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    const data = canvas.getContext('2d').getImageData(image.width / 2, image.height / 2, 1, 1).data;
    resolve([data[0], data[1], data[2], image.width, image.height]);
  };
  image.src = src;
}), saved);
check('the export is a square at full avatar resolution',
  exportedPixel[3] === 512 && exportedPixel[4] === 512, exportedPixel.slice(3).join('x'));
check('the exported photo matches what the preview showed',
  previewPixel.every((value, i) => Math.abs(value - exportedPixel[i]) <= 8),
  `${previewPixel} vs ${exportedPixel.slice(0, 3)}`);

check('the header chip shows the photo too, in the bar and the drawer',
  await photo.locator('.user-chip .avatar img').count() === 2);
check('the photo is decorative, so it is not read out twice',
  await photo.getAttribute('.user-chip .avatar img', 'alt') === '');
check('the button now offers to change the photo',
  (await photo.textContent('#avatarPick')).includes('Change') &&
  await photo.locator('#avatarClear').count() === 1);

await photo.goto(`${BASE}/dashboard.html`);
check('the photo survives a reload, on another page',
  await photo.locator('.user-chip .avatar img').count() === 2);

// Escape must leave the saved photo exactly as it was.
await photo.goto(`${BASE}/profile.html`);
const [secondChooser] = await Promise.all([
  photo.waitForEvent('filechooser'),
  photo.click('#avatarPick')
]);
await secondChooser.setFiles(PHOTO);
await photo.waitForSelector('.modal-crop');
await photo.keyboard.press('Escape');
await photo.waitForSelector('.modal-crop', { state: 'detached' });
check('cancelling the cropper changes nothing',
  (await photo.evaluate(() => JSON.parse(localStorage.getItem('vc_users'))
    .find(user => user.email === 'demo@vitalconnect.com').avatar)) === saved);
check('focus returns to the button that opened it',
  await photo.evaluate(() => document.activeElement.id) === 'avatarPick');

await photo.click('#avatarClear');
await photo.waitForSelector('.avatar-edit .avatar img', { state: 'detached' });
check('removing the photo clears it from the record and the chrome',
  await photo.evaluate(() => 'avatar' in JSON.parse(localStorage.getItem('vc_users'))
    .find(user => user.email === 'demo@vitalconnect.com')) === false &&
  await photo.locator('.user-chip .avatar img').count() === 0 &&
  (await photo.textContent('.avatar-edit .avatar')).trim().length > 0);

await photo.close();
await photoCtx.close();

await browser.close();

/* -------------------------------------------------------------- summary */

const failed = results.filter(r => !r.ok);
console.log('\n' + '-'.repeat(58));
console.log(`${results.length - failed.length}/${results.length} browser checks passed`);

if (consoleErrors.length) {
  console.log(`\nConsole errors (${consoleErrors.length}):`);
  [...new Set(consoleErrors)].slice(0, 15).forEach(e => console.log('  ' + e));
}

if (failed.length) {
  console.log(`\n${failed.length} failing:`);
  failed.forEach(f => console.log(`  ${f.name}${f.detail ? ' -> ' + f.detail : ''}`));
  process.exit(1);
}
if (consoleErrors.length) process.exit(1);
