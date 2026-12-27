/**
 * Browser checks for ajmalps.com.
 *
 * The static checker cannot see layout or script failures. This loads the real
 * pages in Chromium and fails on the things that only show up once rendered:
 * a script error, a section that scrolls sideways on a phone, content that
 * stays invisible when JavaScript is off.
 *
 * Run:  node tools/check_browser.mjs
 * Exit: 0 all good, 1 something is wrong.
 */

import { chromium } from 'playwright';
import { createServer } from 'http';
import { readFile } from 'fs/promises';
import { existsSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, extname, join, normalize } from 'path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- serve the site over HTTP, the way it is actually served ---------------
//
// These pages used to be opened as file:// URLs. That looks equivalent and is
// not: Chromium refuses fetch() over file://, so any page reading something at
// runtime threw "URL scheme file is not supported" and failed the run - and the
// checks stayed red for as long as such a page was on the site.
//
// Serving over HTTP is not a workaround for that, it is the more faithful test.
// Root-relative paths (/assets/site.css), fetch, and response codes all behave the
// way they will on ajmalps.com, and none of them can be exercised over file://.
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.xml': 'application/xml', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json',
  // GitHub Pages sends wasm as application/wasm; anything else and the browser
  // refuses to stream-compile it and logs an error, which would fail the run
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary',
};

const server = createServer(async (req, res) => {
  let path = decodeURIComponent(req.url.split('?')[0]);
  if (path.endsWith('/')) path += 'index.html';

  // normalize before joining, so a "../" in a request cannot walk out of ROOT
  const file = join(ROOT, normalize(path));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }

  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>404</title>not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const url = (p) => `${ORIGIN}/${p}`;
const PAGES = [
  'index.html', '404.html',
  'about/index.html', 'tools/index.html',
  'heron/index.html', 'heron-ai/index.html', 'heron-tools/index.html', 'heron-autocad/index.html',
  'toolbox/crane-lift-calculator/index.html', 'toolbox/ar-viewer/index.html', 'toolbox/bim-viewer/index.html',
];

// The tool pages load three.js 0.186.1 and the home and About pages 0.128.0,
// all from jsDelivr. package.json pins both releases as dev dependencies, so
// `npm install` puts them in node_modules and they are served from there: the
// checks never wait on the network. That matters: the welcome gives up after
// 5 s without three.js, so a slow CDN once failed its check in CI.
// Any folder in node_modules whose package.json says "name": "three" counts.
// The SHA-384 fingerprints still apply, so a local copy that differs from the
// release fails just the same.
async function localThree(ctx) {
  const nm = join(ROOT, 'node_modules');
  if (!existsSync(nm)) return;
  const { readdir } = await import('fs/promises');
  for (const dir of await readdir(nm)) {
    const pkg = join(nm, dir, 'package.json');
    if (!dir.startsWith('three') || !existsSync(pkg)) continue;
    const meta = JSON.parse(await readFile(pkg, 'utf8'));
    if (meta.name !== 'three') continue;
    const version = meta.version, base = join(nm, dir);
    await ctx.route(new RegExp(`^https://cdn\\.jsdelivr\\.net/npm/three@${version.replace(/\./g, '\\.')}/`), async (route) => {
      const rel = route.request().url().split(`three@${version}/`)[1];
      try {
        const body = await readFile(join(base, normalize(rel)));
        await route.fulfill({ status: 200, body, headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' } });
      } catch { await route.continue(); }
    });
  }
}
const WIDTHS = [1440, 1280, 834, 390];

const failures = [];
const fail = (m) => failures.push(m);
// CHROMIUM_PATH lets a machine that already has a Chromium point at it
// instead of downloading a second copy. CI leaves it unset and uses the
// browser `npx playwright install` put in place.
const launch = (opts = {}) => chromium.launch(
  process.env.CHROMIUM_PATH ? { ...opts, executablePath: process.env.CHROMIUM_PATH } : opts,
);
const browser = await launch();
// The home page's welcome plays once per visit (assets/intro.js). Every check
// below starts as a returning visitor, so the welcome does not cover the page it
// is testing; the welcome has its own check further down ({ intro: true }).
const newContext = browser.newContext.bind(browser);
browser.newContext = async (opts = {}) => {
  const { intro, ...rest } = opts;
  const ctx = await newContext(rest);
  if (!intro) await ctx.addInitScript(() => { try { sessionStorage.setItem('aj-intro', '1'); } catch { /* ignore */ } });
  return ctx;
};

for (const page of PAGES) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await localThree(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => fail(`${page}: uncaught script error — ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') fail(`${page}: console error — ${m.text()}`); });
  p.on('requestfailed', (r) => {
    if (r.url().startsWith(ORIGIN)) fail(`${page}: failed to load ${r.url().split('/').pop()}`);
  });
  // Over file:// a missing file was a failed request. Over HTTP it is a perfectly
  // successful response that happens to say 404, so without this the checks would
  // quietly stop noticing a broken local link - the one thing this handler exists
  // for. Only our own origin is judged; a blocked font on someone's CDN is not
  // this repository's problem.
  p.on('response', (r) => {
    if (r.url().startsWith(ORIGIN) && r.status() >= 400) {
      fail(`${page}: ${r.status()} loading ${r.url().slice(ORIGIN.length)}`);
    }
  });

  await p.goto(url(page));
  await p.waitForTimeout(1200);

  // no page should scroll sideways at any width
  for (const w of WIDTHS) {
    await p.setViewportSize({ width: w, height: 900 });
    await p.waitForTimeout(250);
    const o = await p.evaluate(() => ({ s: document.documentElement.scrollWidth, i: window.innerWidth }));
    if (o.s > o.i + 1) fail(`${page}: scrolls sideways at ${w}px (${o.s} > ${o.i})`);
  }
  await ctx.close();
}

// ---- index.html only: interaction and degradation --------------------------
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  await p.goto(url('index.html'));
  await p.waitForTimeout(1200);

  const shell = await p.evaluate(() => ({
    main: document.querySelectorAll('main').length,
    h1: document.querySelectorAll('h1').length,
    // alt="" is a deliberate answer - the image is decoration - so only a
    // missing attribute counts. The home page's marquee and corner objects say
    // alt="" on purpose.
    imgNoAlt: [...document.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt')).length,
  }));
  if (shell.main !== 1) fail(`expected 1 <main>, found ${shell.main}`);
  if (shell.h1 !== 1) fail(`expected 1 <h1>, found ${shell.h1}`);
  if (shell.imgNoAlt) fail(`${shell.imgNoAlt} image(s) without alt text`);

  // skip link must be the first thing a keyboard reaches, and must become visible
  await p.keyboard.press('Tab');
  await p.waitForTimeout(500);
  const skip = await p.evaluate(() => {
    const a = document.activeElement;
    return { cls: a.className, top: Math.round(a.getBoundingClientRect().top) };
  });
  if (!skip.cls.includes('skip')) fail(`first tab stop is ".${skip.cls}", expected the skip link`);
  else if (skip.top < 0) fail('skip link stays off-screen when focused');

  // assets/site.js marks <html data-ready> when it has run; a script that failed
  // to load or threw on the way would leave that unset.
  if (!(await p.evaluate(() => document.documentElement.hasAttribute('data-ready')))) {
    fail('index.html: the site script never ran (no data-ready on <html>)');
  }

  // The hero name is one line that must not be cut. It sits in an
  // overflow-hidden box, so if it ever outgrew the screen it would be clipped
  // silently rather than scroll - which the sideways check above cannot see.
  for (const w of [1920, 1440, 1024, 834, 640, 390, 320]) {
    await p.setViewportSize({ width: w, height: 900 });
    await p.waitForTimeout(150);
    const cut = await p.evaluate(() => {
      const h = document.querySelector('h1.hero-heading');
      return h ? h.scrollWidth - h.clientWidth : 0;
    });
    if (cut > 1) fail(`index.html: the hero name is cut off by ${cut}px at ${w}px wide`);
  }

  await ctx.close();
}

// ---- the bar ------------------------------------------------------------------
// Written once by tools/sync_chrome.py into every page: three tabs, a Contact
// button, and a full-screen sheet on phones. Checked on a page with no current
// tab, on About me, and on a Heron page (whose highlight is Heron orange).
{
  const EXPECTED = ['/about/', '/tools/', '/heron/'];
  for (const [page, current] of [['index.html', null], ['about/index.html', 'about'], ['heron-ai/index.html', 'heron']]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(url(page));
    await p.waitForTimeout(700);
    const bar = await p.evaluate(() => ({
      hrefs: [...document.querySelectorAll('#tabs a[data-tab]')].map((a) => a.getAttribute('href')),
      cur: [...document.querySelectorAll('#tabs a[aria-current="page"]')].map((a) => a.dataset.tab),
      contact: !!document.querySelector('#nav .pill[href="#contact"]') && !!document.getElementById('contact'),
      mark: !!document.querySelector('#nav .mark[href="/"]'),
    }));
    if (JSON.stringify(bar.hrefs) !== JSON.stringify(EXPECTED)) fail(`${page}: the bar's tabs are ${bar.hrefs.join(', ')}, expected ${EXPECTED.join(', ')}`);
    if (JSON.stringify(bar.cur) !== JSON.stringify(current ? [current] : [])) fail(`${page}: the current tab is [${bar.cur}], expected [${current || ''}]`);
    if (!bar.contact) fail(`${page}: the Contact button or the #contact footer is missing`);
    if (!bar.mark) fail(`${page}: the name in the bar does not link home`);

    // the highlight glides to the tab under the pointer; Heron's turns orange.
    // Waited for, not slept on: on the home page the forest is drawn in software
    // here, which slows every frame, so the fade can take longer than on a phone.
    await p.hover('#tabs a[data-tab="heron"]');
    const glided = await p.waitForFunction(() => {
      const i = document.querySelector('#tabs .tab-ind');
      return getComputedStyle(i).opacity === '1' && i.getBoundingClientRect().width >= 20 && i.classList.contains('heron');
    }, null, { timeout: 6000 }).then(() => true, () => false);
    if (!glided) fail(`${page}: hovering Heron does not move the orange highlight onto it`);

    // Contact grows into a card in place (no jump to the footer); Escape closes it
    await p.click('#nav [data-contact]');
    const opened = await p.waitForFunction(() => {
      const c = document.getElementById('cbox');
      const m = c && c.querySelector('.cbox-mail a');
      return c && !c.hidden && m && m.getBoundingClientRect().width > 50 && c.getAnimations({ subtree: true }).length === 0;
    }, null, { timeout: 6000 }).then(() => true, () => false);
    if (!opened) fail(`${page}: the Contact button does not open the contact card`);
    else {
      if (await p.evaluate(() => window.scrollY) > 40) fail(`${page}: opening the contact card scrolled the page`);
      await p.keyboard.press('Escape');
      const closed = await p.waitForFunction(() => document.getElementById('cbox').hidden, null, { timeout: 4000 }).then(() => true, () => false);
      if (!closed) fail(`${page}: Escape does not close the contact card`);
    }
    await ctx.close();

    // phone: the tabs fold into a sheet behind the menu button
    const ph = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const q = await ph.newPage();
    await q.goto(url(page));
    await q.waitForTimeout(600);
    const tabsShown = await q.$eval('#nav .nav-tabs', (n) => getComputedStyle(n).display !== 'none');
    if (tabsShown) fail(`${page} at 390px: the tabs should be in the menu, not the bar`);
    await q.click('#burger');
    await q.waitForTimeout(900);
    const sheet = await q.evaluate(() => {
      const o = document.getElementById('overlay');
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      return { open: o.hasAttribute('data-open'), links: [...o.querySelectorAll('a')].filter(vis).map((a) => a.getAttribute('href')), exp: document.getElementById('burger').getAttribute('aria-expanded') };
    });
    if (!sheet.open || sheet.exp !== 'true') fail(`${page} at 390px: the menu button does not open the sheet`);
    for (const h of [...EXPECTED, '#contact']) if (!sheet.links.includes(h)) fail(`${page} at 390px: the open menu does not show ${h}`);
    await q.keyboard.press('Escape');
    await q.waitForTimeout(800);
    if (await q.$eval('#overlay', (o) => o.hasAttribute('data-open'))) fail(`${page} at 390px: Escape does not close the menu`);
    // and from the phone menu, its Contact button grows into the same card
    await q.click('#burger');
    await q.waitForTimeout(900);
    await q.click('#overlay [data-contact]');
    const phoneCard = await q.waitForFunction(() => !document.getElementById('cbox').hidden && !document.getElementById('overlay').hasAttribute('data-open'), null, { timeout: 5000 }).then(() => true, () => false);
    if (!phoneCard) fail(`${page} at 390px: the menu's Contact button does not open the contact card`);
    await ph.close();

    // no JavaScript on a phone: the tabs stay in the bar, so every page is still reachable
    const nj = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    const r = await nj.newPage();
    await r.goto(url(page));
    await r.waitForTimeout(300);
    const njTabs = await r.$$eval('#tabs a[data-tab]', (as) => as.filter((a) => a.getBoundingClientRect().width > 0).length);
    if (njTabs !== 3) fail(`${page}: with no JavaScript at 390px only ${njTabs} of 3 tabs are visible`);
    await nj.close();
  }
}

// ---- the forest pages without their 3D script ------------------------------------
// assets/forest.js adds the forest and pins the hero to the scroll (and, on the
// home page, the story). Blocked (or three.js unreachable), the hero and the
// text must still read as plain HTML.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  await p.route(/\/assets\/forest\.js$/, (route) => route.abort());
  await p.route(/cdn\.jsdelivr\.net\/npm\/three@0\.128\.0\//, (route) => route.abort());
  await p.goto(url('index.html'));
  await p.waitForTimeout(2400);
  const st = await p.evaluate(() => {
    const s = document.querySelector('.story-plain');
    const r = s.getBoundingClientRect();
    return { story: r.width > 100 && r.height > 20, heading: getComputedStyle(document.querySelector('.hero-heading .ln > span')).transform };
  });
  if (!st.story) fail('index.html with assets/forest.js blocked: the story is not on screen');
  if (st.heading !== 'none' && !st.heading.startsWith('matrix(1, 0, 0, 1, 0, 0')) fail('index.html with assets/forest.js blocked: the headline never finished arriving');
  await p.goto(url('about/index.html'));
  await p.waitForTimeout(1200);
  const ab = await p.evaluate(() => ({
    pinned: getComputedStyle(document.querySelector('.stage-spacer')).display !== 'none',
    story: document.getElementById('story').getBoundingClientRect().top < innerHeight * 1.2,
  }));
  if (ab.pinned) fail('about/index.html with assets/forest.js blocked: the hero still pins to the scroll');
  if (!ab.story) fail('about/index.html with assets/forest.js blocked: the text does not follow the hero');
  await ctx.close();
}

// ---- three.js unreachable: no forest, so the page under the hero is plain fog ----
// assets/forest.js still runs and pins the hero, but there is no scene to show
// through; the fog veil must go all the way to solid so the text has a calm ground.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  await p.route(/cdn\.jsdelivr\.net\/npm\/three@0\.128\.0\//, (route) => route.abort());
  for (const page of ['index.html', 'about/index.html']) {
    await p.goto(url(page));
    await p.waitForTimeout(800);
    await p.evaluate(() => { const l = window.__aj && window.__aj.lenis; const y = document.documentElement.scrollHeight; if (l) l.scrollTo(y, { immediate: true }); else scrollTo(0, y); });
    await p.waitForTimeout(600);
    const o = await p.evaluate(() => parseFloat(getComputedStyle(document.getElementById('shade')).opacity));
    if (o < 0.99) fail(`${page} without three.js: the veil under the text is not solid (shade ${o.toFixed(2)})`);
  }
  await ctx.close();
}

// ---- the welcome: plays on a first visit, can be skipped, then never again --------
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, intro: true });
  await localThree(ctx);
  // The welcome is what this checks, so the forest under it is left out. Here it
  // is drawn in software, a frame can hold the page for over a second, and the
  // polling below then missed a welcome that did play (CI, 2026-11-21). The
  // welcome does not need assets/forest.js; it is also noted the moment it
  // starts, so a slow poll cannot miss it.
  await ctx.route(/\/assets\/forest\.js$/, (route) => route.abort());
  await ctx.addInitScript(() => {
    new MutationObserver(() => { if (document.documentElement && document.documentElement.classList.contains('intro-run')) window.__introSeen = true; })
      .observe(document, { attributes: true, subtree: true, attributeFilter: ['class'] });
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => fail(`welcome: uncaught script error — ${e.message}`));
  await p.goto(url('index.html'), { waitUntil: 'commit' });
  const shown = await p.waitForFunction(() => window.__introSeen === true, null, { timeout: 12000 }).then(() => true, () => false);
  if (!shown) fail('welcome: a first visit to the home page does not play it');
  else if (!(await p.$('#introSkip'))) fail('welcome: it ended before Skip could be tried');
  else {
    await p.click('#introSkip');
    const gone = await p.waitForFunction(() => !document.getElementById('welcome') && document.body.style.overflow === '', null, { timeout: 6000 }).then(() => true, () => false);
    if (!gone) fail('welcome: Skip does not end it and give the page back');
    await p.reload();
    await p.waitForTimeout(800);
    if (await p.evaluate(() => document.documentElement.classList.contains('intro-on'))) fail('welcome: it plays again in the same visit');
  }
  await ctx.close();
  // with reduced motion it never starts
  const rm = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', intro: true });
  const q = await rm.newPage();
  await q.goto(url('index.html'));
  await q.waitForTimeout(600);
  if (await q.evaluate(() => document.documentElement.classList.contains('intro-on'))) fail('welcome: it plays even with reduced motion');
  await rm.close();
}

// ---- reduced motion: nothing may stay hidden or half-arrived ---------------------
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  await p.goto(url('index.html'));
  await p.waitForTimeout(900);
  const moved = await p.$$eval('.hero-heading .ln > span, .hero-sub',
    (els) => els.filter((e) => getComputedStyle(e).opacity !== '1' || (getComputedStyle(e).transform !== 'none' && getComputedStyle(e).transform !== 'matrix(1, 0, 0, 1, 0, 0)')).length);
  if (moved) fail(`reduced motion: ${moved} element(s) on the home page are still mid-entrance`);
  await ctx.close();
}

// ---- the BIM viewer: opens its model, picks, walks, all without an error ---
// Drawn by SwiftShader like the home page's models. The quality is set to Low
// first: a software renderer cannot keep up with the High preset, and what is
// under test here is that everything works, not how it looks.
{
  const gpu = await launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [w, h] of [[1280, 860], [390, 844]]) {
    const phone = w < 500;
    const ctx = await gpu.newContext({ viewport: { width: w, height: h }, hasTouch: phone, isMobile: phone });
    await localThree(ctx);
    await ctx.addInitScript(() => { try { localStorage.setItem('ajps-bimv', '{"quality":"low","picked":true}'); } catch { /* ignore */ } });
    const p = await ctx.newPage();
    const tag = `bim-viewer at ${w}px`;
    p.on('pageerror', (e) => fail(`${tag}: uncaught script error — ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' || (m.type() === 'warning' && m.text().includes('THREE'))) fail(`${tag}: console ${m.type()} — ${m.text()}`);
    });
    await p.goto(url('toolbox/bim-viewer/index.html'));
    if (!(await p.evaluate(() => !!document.createElement('canvas').getContext('webgl2')))) {
      console.log('note: no WebGL 2 in this Chromium, even in software; the BIM viewer was not checked');
      await ctx.close();
      break;
    }
    const ready = await p.waitForFunction(() => document.getElementById('bv').dataset.state === 'ready', null, { timeout: 60000 })
      .then(() => true, () => false);
    if (!ready) { fail(`${tag}: the sample model never finished opening (${await p.$eval('#bvLoadText', (e) => e.textContent)})`); await ctx.close(); continue; }
    const elements = Number(await p.$eval('#bv', (e) => e.dataset.elements));
    if (!(elements > 20)) fail(`${tag}: the sample opened with ${elements} elements, expected the whole villa`);

    // clicking the building opens its properties
    // style.css scrolls smoothly, so ask for an instant jump or the canvas is
    // still on its way when its position is read
    await p.$eval('#bv', (e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await p.waitForFunction(() => !document.getElementById('bv').viewer.bim.tween, null, { timeout: 15000 }).catch(() => {});
    const box = await p.$eval('#bvCanvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await p.mouse.click(box.x, box.y);
    const props = await p.waitForFunction(() => !document.getElementById('bvProps').hidden &&
      document.querySelectorAll('#bvPropBody dt').length > 3, null, { timeout: 15000 }).then(() => true, () => false);
    if (!props) fail(`${tag}: clicking the model did not show its properties`);

    // the walk view: the robot arrives and moves when told to
    await p.click('#bvTabWalk');
    const walking = await p.waitForFunction(() => {
      const s = document.getElementById('bv');
      return s.dataset.mode === 'walk' && s.dataset.robot === 'ready';
    }, null, { timeout: 30000 }).then(() => true, () => false);
    if (!walking) { fail(`${tag}: the walk view did not start`); await ctx.close(); continue; }
    if (await p.isVisible('#bvPlay')) await p.click('#bvPlay');
    // Software rendering draws about one frame a second and each frame moves
    // the robot a capped step, so wait for the distance, not for a time.
    const start = await p.evaluate(() => {
      const r = document.getElementById('bv').viewer.walk.robot.position;
      return window.__bvStart = [r.x, r.z];
    });
    const goneFar = () => p.waitForFunction(() => {
      const r = document.getElementById('bv').viewer.walk.robot.position, s = window.__bvStart;
      return Math.hypot(r.x - s[0], r.z - s[1]) > 0.3;
    }, null, { timeout: 20000 }).then(() => true, () => false);
    let moved;
    if (phone) {
      const stick = await p.$eval('#bvStick', (s) => { const r = s.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
      await p.mouse.move(stick.x, stick.y);
      await p.mouse.down();
      await p.mouse.move(stick.x, stick.y - 50, { steps: 4 });
      moved = await goneFar();
      await p.mouse.up();
    } else {
      await p.keyboard.down('KeyW');
      moved = await goneFar();
      await p.keyboard.up('KeyW');
    }
    if (!moved) {
      const end = await p.evaluate(() => { const r = document.getElementById('bv').viewer.walk.robot.position; return [r.x, r.z]; });
      fail(`${tag}: the robot moved ${Math.hypot(end[0] - start[0], end[1] - start[1]).toFixed(2)} m in 20 s of being told to walk`);
    }

    // teleport: hold T with the camera on open ground, let go, and land there
    if (!phone) {
      const before = await p.evaluate(() => {
        const w = document.getElementById('bv').viewer.walk;
        w.yaw = 0; w.pitch = -0.15;              // facing south, away from the villa, onto the lawn
        return [w.robot.position.x, w.robot.position.z];
      });
      await p.keyboard.down('KeyT');
      const aimed = await p.waitForFunction(() => {
        const w = document.getElementById('bv').viewer.walk;
        return w.aiming && w.aim.valid && w.aim.dist > 2;
      }, null, { timeout: 20000 }).then(() => true, () => false);
      await p.keyboard.up('KeyT');
      if (!aimed) fail(`${tag}: holding T never showed a place to teleport to`);
      else {
        const landed = await p.waitForFunction((b) => {
          const r = document.getElementById('bv').viewer.walk.robot.position;
          return Math.hypot(r.x - b[0], r.z - b[1]) > 1.5;
        }, before, { timeout: 10000 }).then(() => true, () => false);
        if (!landed) fail(`${tag}: letting go of T did not teleport`);
      }
    }

    // a player gives the pointer back with Esc; the check does it directly.
    // The pause card that comes up must leave the view tabs usable.
    await p.evaluate(() => document.pointerLockElement && document.exitPointerLock());
    await p.click('#bvTabBim', { timeout: 10000 }).catch(() => {});
    if (await p.$eval('#bv', (e) => e.dataset.mode) !== 'bim') fail(`${tag}: could not get back to the BIM view`);
    await ctx.close();
  }
  await gpu.close();
}

// ---- the AR Viewer: the samples, their USDZ, and AR on Android -----------------
// The sample is a plant room written the way a Revit FBX arrives (made by
// tools/make_sample_fbx.py): feet, Z up, far from the origin, a wall with two
// materials and a mirrored air handling unit. Its IFC twin
// (tools/make_sample_plant_room_ifc.py) is written the way a Revit IFC arrives:
// millimetres, surface-style colours, a mirrored shared shape, a room and a wall
// opening that must not show. Its USDZ twin (tools/make_sample_plant_room_usdz.py)
// is written with Pixar's USD library the way another program writes one. A
// USDZ made here must carry no negative scale, which AR
// Quick Look shows inside out. Android AR runs against tools/xr_mock.js, a
// scripted stand-in for a phone: it proves the page starts, places, moves and
// ends an AR session cleanly, not how AR looks on a phone.
{
  const { unzipSync, strFromU8 } = await import(pathToFileURL(join(ROOT, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'fflate.module.js')));
  const gpu = await launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const PHONES = {
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  };
  for (const [phone, userAgent] of Object.entries(PHONES)) {
    const tag = `ar-viewer on ${phone}`;
    const ctx = await gpu.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent });
    await localThree(ctx);
    if (phone === 'android') await ctx.addInitScript({ path: join(ROOT, 'tools', 'xr_mock.js') });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => fail(`${tag}: uncaught script error — ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' || (m.type() === 'warning' && /USDZExporter/.test(m.text()))) fail(`${tag}: console ${m.type()} — ${m.text()}`);
    });
    const text = (sel) => p.$eval(sel, (e) => e.textContent.trim());
    const settled = (id) => p.waitForFunction((i) => /\b(ok|error|warn)\b/.test(document.getElementById(i).className), id, { timeout: 60000 });
    // the status of the run before stays up until the next one settles, so clear it first
    const fresh = () => p.evaluate(() => { for (const i of ['arvStatus', 'arvMakeStatus']) document.getElementById(i).className = 'arv-status'; });
    const madeBytes = () => p.evaluate(async () => Array.from(new Uint8Array(await (await fetch(document.getElementById('arvDL').href)).arrayBuffer())));
    const usdaOf = async () => strFromU8(unzipSync(new Uint8Array(await madeBytes()))['model.usda']);
    // the colours in a USDZ, in the linear values USD stores
    const hasColour = (usda, want) => [...usda.matchAll(/inputs:diffuseColor = \(([^)]*)\)/g)]
      .some((m) => m[1].split(',').map(Number).every((v, i) => Math.abs(v - want[i]) < 0.002));
    const GREEN = [0.0732, 0.2633, 0.1193], BLUE = [0.0732, 0.2633, 0.6921];   // the samples' AHU and duct
    const isOk = (id) => p.$eval('#' + id, (e) => e.classList.contains('ok'));
    const mirroredIn = (usda) => [...usda.matchAll(/matrix4d xformOp:transform = \( \(([^)]*)\), \(([^)]*)\), \(([^)]*)\)/g)].filter((m) => {
      const [a, b, c] = [m[1], m[2], m[3]].map((r) => r.split(',').map(Number));
      return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]) < 0;
    }).length;
    await p.goto(url('toolbox/ar-viewer/index.html'));

    await p.click('#arvSample');
    await settled('arvStatus');
    if (!(await p.$eval('#arvStatus', (e) => e.classList.contains('ok')))) {
      fail(`${tag}: the sample did not open — ${await text('#arvStatus')}`);
      await ctx.close();
      continue;
    }
    const sizes = [await text('#arvX'), await text('#arvY'), await text('#arvH')].join(' / ');
    if (sizes !== '8.40 m / 6.40 m / 3.45 m') fail(`${tag}: the sample measures ${sizes}, expected 8.40 m / 6.40 m / 3.45 m`);

    // a 1:100 USDZ: no negative scale anywhere, the shared unit written once, scale on the root
    await p.selectOption('#arvScale', '100');
    if (!(await text('#arvScaleNote')).includes('1:100')) fail(`${tag}: the size note does not show 1:100`);
    await p.click('#arvMake');
    await settled('arvMakeStatus');
    if (!(await p.$eval('#arvMakeStatus', (e) => e.classList.contains('ok')))) {
      fail(`${tag}: the USDZ was not made — ${await text('#arvMakeStatus')}`);
    } else {
      const usda = await usdaOf();
      const mirrored = mirroredIn(usda);
      if (mirrored) fail(`${tag}: the USDZ has ${mirrored} mirrored transform(s); AR Quick Look shows those inside out`);
      const parts = (usda.match(/prepend references/g) || []).length;
      if (parts !== 7) fail(`${tag}: the USDZ has ${parts} meshes, expected 7 (one per material)`);
      if (!usda.includes('0.003048')) fail(`${tag}: the USDZ is not at 1:100 (no 0.003048 scale on the model)`);
      if (!/\.usdz$/.test(await p.$eval('#arvDL', (e) => e.download))) fail(`${tag}: the download is not named .usdz`);
    }
    const shown = (sel) => p.$eval(sel, (e) => !e.hidden && getComputedStyle(e).display !== 'none');

    // the IFC twin: read by web-ifc in a worker, with its own colours. AR below runs on it.
    await fresh();
    await p.click('#arvSampleIfc');
    await settled('arvStatus');
    if (!(await p.$eval('#arvStatus', (e) => e.classList.contains('ok')))) {
      fail(`${tag}: the IFC sample did not open — ${await text('#arvStatus')}`);
      await ctx.close();
      continue;
    }
    const ifcSizes = [await text('#arvX'), await text('#arvY'), await text('#arvH')].join(' / ');
    if (ifcSizes !== '8.40 m / 6.40 m / 3.45 m') fail(`${tag}: the IFC sample measures ${ifcSizes}, expected 8.40 m / 6.40 m / 3.45 m`);
    // eight elements: the room and the window opening are left out
    if (await text('#arvObjs') !== '8') fail(`${tag}: the IFC sample shows ${await text('#arvObjs')} objects, expected 8 (no room, no opening)`);
    const unit = await p.$eval('#arvUnit', (e) => ({ value: e.value, off: e.disabled }));
    if (unit.value !== 'm' || !unit.off) fail(`${tag}: with an IFC the unit should be metres and locked, it is ${JSON.stringify(unit)}`);
    if (!(await text('#arvDeclared')).includes('millimetres')) fail(`${tag}: the IFC's own unit (millimetres) is not shown`);
    await fresh();
    await p.click('#arvMake');
    await settled('arvMakeStatus');
    if (!(await p.$eval('#arvMakeStatus', (e) => e.classList.contains('ok')))) {
      fail(`${tag}: the IFC's USDZ was not made — ${await text('#arvMakeStatus')}`);
    } else {
      const usda = await usdaOf();
      const mirrored = mirroredIn(usda);
      if (mirrored) fail(`${tag}: the IFC's USDZ has ${mirrored} mirrored transform(s)`);
      const parts = (usda.match(/prepend references/g) || []).length;
      if (parts !== 8) fail(`${tag}: the IFC's USDZ has ${parts} meshes, expected 8 (one per colour)`);
      // the surface-style colours, in the linear values USD expects: green casing, blue duct, and the glass
      if (!hasColour(usda, GREEN)) fail(`${tag}: the IFC's green (Metal - Painted - Green) is not in the USDZ`);
      if (!hasColour(usda, BLUE)) fail(`${tag}: the IFC's blue (Supply Air - Blue) is not in the USDZ`);
      if (!/inputs:opacity = 0\.3\d*\b/.test(usda)) fail(`${tag}: the IFC's glass is not see-through in the USDZ`);
    }

    // The USDZ twin, as another program writes one (tools/make_sample_plant_room_usdz.py,
    // with Pixar's own USD library): binary USD, centimetres, Z up, an image texture,
    // two materials on one mesh, a mirrored copy, colours stored linear. It must be read
    // in metres, keep the colours the file means (three.js reads them too dark unless
    // the page corrects it), and a USDZ made here must open here again unchanged.
    const checkUsdz = async () => {
      await fresh();
      await p.click('#arvSampleUsdz');
      await settled('arvStatus');
      if (!(await isOk('arvStatus'))) return fail(`${tag}: the USDZ sample did not open — ${await text('#arvStatus')}`);
      const sz = [await text('#arvX'), await text('#arvY'), await text('#arvH')].join(' / ');
      if (sz !== '8.40 m / 6.40 m / 3.45 m') fail(`${tag}: the USDZ sample measures ${sz}, expected 8.40 m / 6.40 m / 3.45 m`);
      // floor, three walls, window, duct, and a casing and a collar on each unit
      if (await text('#arvObjs') !== '10') fail(`${tag}: the USDZ sample shows ${await text('#arvObjs')} objects, expected 10`);
      const u = await p.$eval('#arvUnit', (e) => ({ value: e.value, off: e.disabled }));
      if (u.value !== 'm' || !u.off) fail(`${tag}: with a USDZ the unit should be metres and locked, it is ${JSON.stringify(u)}`);
      await p.selectOption('#arvScale', '1');
      await fresh();
      await p.click('#arvMake');
      await settled('arvMakeStatus');
      if (!(await isOk('arvMakeStatus'))) return fail(`${tag}: no USDZ was made from the USDZ sample — ${await text('#arvMakeStatus')}`);
      const bytes = await madeBytes();
      const files = unzipSync(new Uint8Array(bytes));
      const usda = strFromU8(files['model.usda']);
      const mirrored = mirroredIn(usda);
      if (mirrored) fail(`${tag}: the USDZ made from the USDZ sample has ${mirrored} mirrored transform(s)`);
      const parts = (usda.match(/prepend references/g) || []).length;
      if (parts !== 7) fail(`${tag}: the USDZ made from the USDZ sample has ${parts} meshes, expected 7 (one per material)`);
      if (!Object.keys(files).some((k) => /\.png$/i.test(k))) fail(`${tag}: the floor's image texture did not carry into the USDZ`);
      if (!hasColour(usda, GREEN)) fail(`${tag}: the USDZ sample's green is not kept as the file means it (read as sRGB?)`);
      if (!hasColour(usda, BLUE)) fail(`${tag}: the USDZ sample's blue is not kept as the file means it (read as sRGB?)`);
      if (!/inputs:opacity = 0\.3\d*\b/.test(usda)) fail(`${tag}: the USDZ sample's glass is not see-through`);
      // open the USDZ made here, and make one from it again: same size, same colours
      await fresh();
      await p.setInputFiles('#arvFile', { name: 'made-here.usdz', mimeType: 'model/vnd.usdz+zip', buffer: Buffer.from(bytes) });
      await settled('arvStatus');
      if (!(await isOk('arvStatus'))) return fail(`${tag}: a USDZ made here does not open here — ${await text('#arvStatus')}`);
      const sz2 = [await text('#arvX'), await text('#arvY'), await text('#arvH')].join(' / ');
      if (sz2 !== sz) fail(`${tag}: a USDZ made here opens at ${sz2}, it was made at ${sz}`);
      await fresh();
      await p.click('#arvMake');
      await settled('arvMakeStatus');
      if (!(await isOk('arvMakeStatus'))) return fail(`${tag}: no USDZ was made from a reopened USDZ — ${await text('#arvMakeStatus')}`);
      const again = await usdaOf();
      if (!hasColour(again, GREEN) || !hasColour(again, BLUE)) fail(`${tag}: the colours changed when a USDZ made here was opened and made again`);
    };

    if (phone === 'iphone') {
      if (!(await shown('#arvAR'))) fail(`${tag}: no View in AR link for Quick Look`);
      if (await shown('#arvXR')) fail(`${tag}: the Android AR button shows on an iPhone`);
      await checkUsdz();
      await ctx.close();
      continue;
    }

    // Android: AR in Chrome, against the scripted phone
    if (await shown('#arvAR')) fail(`${tag}: the Quick Look link shows on Android`);
    await p.waitForFunction(() => !document.getElementById('arvXR').hidden, null, { timeout: 5000 }).catch(() => fail(`${tag}: no View in AR button`));
    await p.selectOption('#arvScale', 'fit');
    await p.click('#arvXR');
    const state = (s) => p.waitForFunction((v) => document.getElementById('arx').dataset.state === v, s, { timeout: 10000 })
      .then(() => true, () => { fail(`${tag}: AR never reached "${s}"`); return false; });
    if (await state('looking')) {
      const asked = await p.evaluate(() => window.__xr.state.requested);
      if (!asked || asked.mode !== 'immersive-ar' || !asked.opts.overlay || !asked.opts.optionalFeatures.includes('hit-test')) {
        fail(`${tag}: AR was asked for as ${JSON.stringify(asked)}`);
      }
      if (!(await shown('#arx'))) fail(`${tag}: the AR buttons are not on screen`);
      await p.waitForFunction(() => !document.getElementById('arxPlace').disabled, null, { timeout: 10000 }).catch(() => fail(`${tag}: Place never became available over the floor`));
      await p.click('#arxPlace');
      if (await state('placed')) {
        await p.waitForFunction(() => window.__xr.state.anchors === 1, null, { timeout: 5000 }).catch(() => fail(`${tag}: no anchor was made at the placed point`));
        if (!(await text('#arxScale')).startsWith('Scale 1:')) fail(`${tag}: the AR scale reads "${await text('#arxScale')}"`);
        await p.click('#arxMove');
        await state('moving');
        // a drag, a two-finger twist and the turn buttons must each move the model.
        // The mock draws the AR view into the preview's canvas, so a moved model is a
        // changed picture. Two pictures with nothing changed must match first.
        const view = async () => { await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); return p.locator('#arvStage').screenshot(); };
        const still = await view();
        const steady = still.equals(await view());
        if (!steady) console.log(`note: ${tag}: the AR picture changes on its own here, so moving it was not compared`);
        const moved = async (what, act) => {
          const before = await view();
          await act();
          if (steady && before.equals(await view())) fail(`${tag}: ${what} did not move the model`);
        };
        const touch = (moves) => p.evaluate(async (ms) => {
          const el = document.getElementById('arx');
          const fire = (type, pts) => {
            const touches = pts.map((q, i) => new Touch({ identifier: i, target: el, clientX: q[0], clientY: q[1] }));
            el.dispatchEvent(new TouchEvent(type, { touches, targetTouches: touches, changedTouches: touches, bubbles: true, cancelable: true }));
          };
          for (const [type, pts] of ms) {
            fire(type, pts);
            await new Promise((r) => requestAnimationFrame(() => r()));
          }
        }, moves);
        await moved('a one-finger drag', () => touch([['touchstart', [[200, 430]]], ['touchmove', [[260, 400]]], ['touchend', []]]));
        await moved('a two-finger twist', () => touch([['touchstart', [[150, 430], [260, 430]]], ['touchmove', [[160, 380], [250, 480]]], ['touchend', []]]));
        await moved('the turn-left button', () => p.click('#arxLeft'));
        await p.click('#arxRight');
        await p.click('#arxMove');
        await state('placed');
        await p.click('#arxAgain');
        await state('looking');
        if (await p.evaluate(() => window.__xr.state.anchors) !== 0) fail(`${tag}: Place again left the old anchor behind`);
        await p.evaluate(() => window.__xr.tap());   // a tap on the camera view places it too
        await state('placed');
      }
      await p.click('#arxExit');
      await p.waitForFunction(() => document.getElementById('arx').hidden, null, { timeout: 10000 }).catch(() => fail(`${tag}: the AR buttons stayed up after Exit`));
      const back = await p.evaluate(() => {
        const st = document.getElementById('arvStage'), cv = document.getElementById('arvCanvas');
        return { ended: window.__xr.state.ended, xr: !document.getElementById('arvXR').disabled, file: !document.getElementById('arvFile').disabled,
          width: cv.width, want: Math.round(st.clientWidth * Math.min(devicePixelRatio || 1, 2)), model: st.dataset.model };
      });
      if (back.ended !== 1) fail(`${tag}: the AR session ended ${back.ended} times, expected once`);
      if (!back.xr || !back.file) fail(`${tag}: the page stayed busy after AR`);
      if (back.width !== back.want) fail(`${tag}: the preview canvas is ${back.width} px wide after AR, expected ${back.want}`);
      if (back.model !== 'preview') fail(`${tag}: the model did not come back to the preview after AR (${back.model})`);

      // a phone with no floor detection and no anchors: Place puts the model at a guessed spot
      await p.evaluate(() => { window.__xr.state.features = ['local', 'viewer', 'dom-overlay']; });
      await p.click('#arvXR');
      if (await state('looking')) {
        await p.waitForFunction(() => !document.getElementById('arxPlace').disabled, null, { timeout: 10000 }).catch(() => fail(`${tag}: without floor detection, Place never became available`));
        await p.click('#arxPlace');
        if (await state('placed')) {
          if (!(await text('#arxMsg')).includes('guessed')) fail(`${tag}: without floor detection, the message does not say the floor is a guess`);
          if (await p.evaluate(() => window.__xr.state.anchors) !== 0) fail(`${tag}: an anchor was made although the phone offers none`);
        }
        await p.click('#arxExit');
        await p.waitForFunction(() => document.getElementById('arx').hidden, null, { timeout: 10000 }).catch(() => fail(`${tag}: the second AR session did not close`));
      }
    }

    // the USDZ twin, after AR has run on the IFC
    await checkUsdz();

    // back to an FBX after a USDZ: the unit is free again and starts from the file's own
    await fresh();
    await p.click('#arvSample');
    await settled('arvStatus');
    const again = await p.$eval('#arvUnit', (e) => ({ value: e.value, off: e.disabled }));
    if (again.value !== 'ft' || again.off) fail(`${tag}: after a USDZ, the FBX unit is ${JSON.stringify(again)}, expected feet and free to change`);
    // files that are not what their name says are turned away with a reason, before anything is loaded
    for (const [name, body, want] of [
      ['notes.ifc', 'not an IFC', 'ISO-10303-21'],
      ['notes.usdz', 'not a USDZ', 'not a USDZ package'],
      ['model.usd', '#usda 1.0', 'choose the .usdz package'],
    ]) {
      await fresh();
      await p.setInputFiles('#arvFile', { name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) });
      await settled('arvStatus');
      if (!(await text('#arvStatus')).includes(want)) fail(`${tag}: ${name} got "${await text('#arvStatus')}", expected it to say "${want}"`);
    }
    await ctx.close();
  }
  await gpu.close();
}

// ---- no JavaScript: every page must still read -----------------------------
// Checked per page now that the site is split up. A word count is no longer a
// useful floor - contact and 404 are short on purpose, automation runs long - so
// the floor only catches a page that renders empty. The assertion that carries
// the weight is that nothing stays invisible without JS.
{
  for (const page of PAGES) {
    const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(url(page));
    await p.waitForTimeout(400);
    // The home page's first screen fades in with CSS, which runs without
    // script; let any entrance that ends on its own finish before judging.
    await p.evaluate(() => Promise.all(document.getAnimations()
      .filter((a) => a.effect && a.effect.getComputedTiming().endTime !== Infinity)
      .map((a) => a.finished.catch(() => {}))));
    const hidden = await p.$$eval('main *',
      (els) => els.filter((e) => e.textContent.trim() && getComputedStyle(e).opacity === '0' && !e.closest('[aria-hidden="true"]')).length);
    if (hidden) fail(`no JavaScript: ${page}: ${hidden} element(s) stay invisible`);
    // heron-ai used to sit at 20 here: it was one statement on purpose - a name,
    // a status and a single link - so the shared floor would have failed it for
    // being exactly what it was meant to be. It became a full page on 2026-09-20
    // and now clears 150 like everything else, so the exception is gone. A page
    // that bare again needs its own floor back rather than a lower shared one.
    const floor = 150;
    const chars = await p.$eval('main', (m) => m.innerText.trim().length);
    if (chars < floor) fail(`no JavaScript: ${page} renders only ${chars} characters`);
    await ctx.close();
  }
}

// ---- Site AR: the hidden page the QR codes on site open --------------------
// Not in PAGES: no page links to it and it has no site chrome. Runs against
// tools/xr_mock.js like the AR Viewer: set point 1 on the QR code, point 2 on
// the second mark, and the published model's tiles must stream in round the phone, drop
// when it walks away, and warn when the marks are the wrong distance apart.
// On an iPhone the AR on iPhone link must point at the model's USDZ.
{
  const gpu = await launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const phone of ['android', 'no-ar', 'iphone']) {
    const tag = `site-ar on ${phone}`;
    const ctx = await gpu.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true,
      ...(phone === 'iphone' ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' } : {}) });
    await localThree(ctx);
    if (phone === 'android') await ctx.addInitScript({ path: join(ROOT, 'tools', 'xr_mock.js') });
    // Safari's AR Quick Look links: <a rel="ar"> is supported
    if (phone === 'iphone') await ctx.addInitScript(() => { const s = DOMTokenList.prototype.supports; DOMTokenList.prototype.supports = function (t) { return t === 'ar' || s.call(this, t); }; });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => fail(`${tag}: uncaught script error — ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error') fail(`${tag}: console error — ${m.text()}`); });
    p.on('response', (r) => { if (r.url().startsWith(ORIGIN) && r.status() >= 400) fail(`${tag}: ${r.status()} loading ${r.url().slice(ORIGIN.length)}`); });
    const text = (sel) => p.$eval(sel, (e) => e.textContent.trim());
    const wait = (fn, arg, what) => p.waitForFunction(fn, arg, { timeout: 20000 }).then(() => true, () => { fail(`${tag}: ${what}`); return false; });
    await p.goto(url('site-ar/index.html') + '?a=A1');
    if (!/noindex/.test(await p.$eval('meta[name="robots"]', (e) => e.content))) fail(`${tag}: the page may be listed by search engines`);
    if (!(await wait(() => !document.getElementById('goPreview').disabled, null, 'the page never got ready'))) { await ctx.close(); continue; }

    const iosLink = await p.$eval('#goIOS', (a) => ({ href: a.getAttribute('href'), off: a.classList.contains('off') }));
    if (phone === 'iphone') {
      if (await p.isEnabled('#goAR')) fail(`${tag}: Start AR · Android is on in iPhone Safari`);
      if (iosLink.off || !/\/site-ar\/m1077858\/A1\.usdz$/.test(iosLink.href || '')) fail(`${tag}: AR on iPhone does not open the model's USDZ (${iosLink.href})`);
      else {
        const r = await p.evaluate((h) => fetch(h).then((x) => x.arrayBuffer().then((b) => ({ ok: x.ok, n: b.byteLength, zip: new Uint8Array(b, 0, 2).join() }))), iosLink.href);
        if (!r.ok || r.zip !== '80,75') fail(`${tag}: the model's USDZ did not load as a USDZ file`);
      }
      if (!/AR on iPhone/.test(await text('#status'))) fail(`${tag}: the page does not say to tap AR on iPhone`);
      await ctx.close();
      continue;
    }
    if (!iosLink.off || iosLink.href) fail(`${tag}: AR on iPhone is on where there is no AR Quick Look`);

    if (phone === 'no-ar') {
      if (await p.isEnabled('#goAR')) fail(`${tag}: Start AR is on where the browser has no AR`);
      if (!(await p.isVisible('#noAR'))) fail(`${tag}: no note says AR needs Chrome on Android`);
      await p.click('#goPreview');
      await wait(() => /Tiles [1-9]/.test(document.getElementById('pvTiles').textContent), null, 'the preview loaded no tiles');
      await p.click('#pvBack');
      await ctx.close();
      continue;
    }

    await p.evaluate(() => { window.__xr.state.floor = { x: 0, y: 0, z: -1.5 }; });
    await p.click('#goAR');
    if (!(await wait(() => !document.getElementById('arSet').disabled, null, 'Set point 1 never came on'))) { await ctx.close(); continue; }
    await p.click('#arSet');
    await wait(() => window.__xr.state.anchors === 1, null, 'no anchor was made at point 1');
    // the model's second mark is 2 m from the QR code, along +x
    await p.evaluate(() => { window.__xr.state.floor = { x: 2, y: 0, z: -1.5 }; });
    await p.waitForTimeout(150);
    await p.click('#arSet');
    await wait(() => /Aligned/.test(document.getElementById('arMsg').textContent), null, 'the model was not aligned');
    if (await p.isVisible('#arCheck')) fail(`${tag}: marks the right distance apart were flagged — ${await text('#arCheck')}`);
    await wait(() => /Tiles 18 of 21 loaded · [\d.]+ MB$/.test(document.getElementById('arTiles').textContent), null,
      `the tiles within 10 m did not all load (${await text('#arTiles')})`);
    await p.evaluate(() => { window.__xr.state.phone.p = { x: 0, y: 1.5, z: 40 }; });
    await wait(() => /^Tiles 0 of/.test(document.getElementById('arTiles').textContent), null, 'tiles were not dropped when the phone walked away');
    await p.click('#arAgain');
    await p.evaluate(() => { window.__xr.state.phone.p = { x: 0, y: 1.5, z: 0 }; window.__xr.state.floor = { x: 0, y: 0, z: -1.5 }; });
    await p.waitForTimeout(150);
    await p.click('#arSet');
    // point 1 is taken on the next AR frame: move the floor only once it is set
    await wait(() => window.__xr.state.anchors === 1 && document.getElementById('arSet').textContent === 'Set point 2', null, 'point 1 was not set again');
    await p.evaluate(() => { window.__xr.state.floor = { x: 0, y: 0, z: -5 }; });
    await p.waitForTimeout(150);
    await p.click('#arSet');
    await wait(() => /Aligned/.test(document.getElementById('arMsg').textContent), null, 'the model was not aligned again');
    await wait(() => !document.getElementById('arCheck').hidden, null, 'marks 3.5 m apart (2 m in the model) were not flagged');
    await p.click('#arExit');
    await wait(() => !document.getElementById('home').hidden && window.__xr.state.anchors === 0, null, 'Exit did not end AR cleanly');
    await ctx.close();
  }
  await gpu.close();
}

// ---- the Tools page's liquid glass (assets/glass.js) ------------------------
// With WebGL the canvas must hold a picture that reaches past every card, and the
// text must keep 4.5:1 over it. Without it, or with high contrast asked for, the
// cards must be the plain ones, not text floating on nothing.
{
  const gpu = await launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const w of WIDTHS) {
    const ctx = await gpu.newContext({ viewport: { width: w, height: 900 }, reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    p.on('console', (m) => { if (m.text().startsWith('glass:')) fail(`tools at ${w}px: ${m.text()}`); });
    await p.goto(url('tools/index.html'));
    await p.waitForTimeout(500);
    if (!(await p.$('.glass-on .glass-fx'))) { fail(`tools at ${w}px: the glass never drew`); await ctx.close(); continue; }
    const texts = await p.evaluate(() => [...document.querySelectorAll('#browser-tools :is(.chip, .eyebrow, .h3, .card p, .more, .limits)')].map((e) => {
      const g = document.createRange(); g.selectNodeContents(e); const r = g.getBoundingClientRect(); // the words, not the box round them
      return { t: e.textContent.trim().slice(0, 24), c: getComputedStyle(e).color.match(/\d+/g).slice(0, 3).map(Number), x: r.x + 2, y: r.y + scrollY + 2, w: r.width - 4, h: r.height - 4 };
    }));
    await p.addStyleTag({ content: '#browser-tools * { color: transparent !important; stroke: transparent !important; text-decoration: none !important; text-shadow: none !important; filter: none !important; -webkit-text-fill-color: transparent !important; } #browser-tools .h3 { background: none !important; } .nav { display: none !important; }' });
    await p.waitForTimeout(600);
    const shot = (await p.screenshot({ fullPage: true })).toString('base64');
    const low = await p.evaluate(async ({ shot, texts }) => {
      const img = new Image(); img.src = `data:image/png;base64,${shot}`; await img.decode();
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      const lum = (r, gg, b) => 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b);
      return texts.map((o) => {
        const d = g.getImageData(o.x, o.y, o.w, o.h).data; let min = 1;
        for (let i = 0; i < d.length; i += 4) min = Math.min(min, lum(d[i], d[i + 1], d[i + 2]));
        return { t: o.t, r: (min + 0.05) / (lum(...o.c) + 0.05) };
      }).sort((a, b) => a.r - b.r)[0];
    }, { shot, texts });
    if (process.env.VERBOSE) console.log(`glass at ${w}px: lowest contrast ${low.r.toFixed(2)} ("${low.t}")`);
    if (low.r < 4.5) fail(`tools at ${w}px: "${low.t}" has only ${low.r.toFixed(2)}:1 over the glass`);
    await ctx.close();
  }
  const plain = async (label, opts, init) => {
    const ctx = await gpu.newContext(opts);
    if (init) await ctx.addInitScript(init);
    const p = await ctx.newPage();
    await p.goto(url('tools/index.html'));
    await p.waitForTimeout(400);
    const bare = await p.evaluate(() => !!document.querySelector('.glass-on') || getComputedStyle(document.querySelector('a.card')).boxShadow === 'none');
    if (bare) fail(`tools, ${label}: the cards are not the plain raised ones`);
    await ctx.close();
  };
  await plain('high contrast', { contrast: 'more' });
  await plain('no WebGL', {}, () => { HTMLCanvasElement.prototype.getContext = () => null; });
  await gpu.close();
}

// ---- print: nothing may render as invisible ink ---------------------------
{
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1160 } });
  const p = await ctx.newPage();
  await p.goto(url('index.html'));
  await p.emulateMedia({ media: 'print' });
  await p.waitForTimeout(600);
  const invisible = await p.$$eval('.nums b, .card .idx, .hero-heading',
    (els) => els.filter((e) => {
      const f = getComputedStyle(e).webkitTextFillColor;
      return f === 'rgba(0, 0, 0, 0)' || f === 'transparent';
    }).length);
  if (invisible) fail(`print: ${invisible} element(s) would print blank (transparent text fill)`);
  await ctx.close();
}

await browser.close();
await new Promise((resolve) => server.close(resolve));

if (failures.length) {
  console.log(failures.map((f) => `ERROR:   ${f}`).join('\n'));
  console.log(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('browser checks passed');
