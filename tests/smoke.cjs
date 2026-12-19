// Waymark web smoke test (run before the page goes live): opens the page, plans from Old School, drags a dot,
// opens a share link, and checks a crafted link can't run script. Usage: serve docs/ on :8766, then
//   node tests/smoke.cjs
const { chromium } = require('playwright');
const zlib = require('zlib');
const BASE = process.env.BASE || 'http://localhost:8766/';
const fail = m => { console.error('FAIL:', m); process.exitCode = 1; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.addInitScript(() => { localStorage.setItem('waymark.toured', '1'); localStorage.setItem('waymark.runsShown', '0'); localStorage.setItem('waymark.stats', '0'); }); // tests never count as use
  // The map style and the group server are outside this test: a plain background and no group.
  await ctx.route(/openfreemap/, r => /styles/.test(r.request().url())
    ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eee' } }] }) })
    : r.abort());
  await ctx.route(/workers\.dev/, r => r.abort());
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));

  // 1. Plan.
  await p.goto(BASE);
  await p.waitForSelector('#pGo', { state: 'visible', timeout: 30000 });
  const opts = await p.$$eval('#pStartList option', os => os.map(o => [o.value, o.textContent]));
  const old = opts.find(x => /Old School/.test(x[1]));
  if (!old) fail('Old School is not in the start list');
  await p.selectOption('#pStartList', old[0]);
  await p.click('#pGo');
  try { await p.waitForSelector('#pResults:not([hidden])', { timeout: 90000 }); }
  catch { fail('no routes after 90 s: ' + await p.evaluate(() => document.body.innerText.match(/Something[^\n]*/)?.[0])); }
  const n = await p.$$eval('.option', x => x.length);
  if (n < 1) fail('no route options');
  console.log('planned', n, 'options');

  // 2. No dots until Edit; then the panel goes and the edit bar shows. Drag a dot: the route redraws and Undo shows.
  await p.waitForTimeout(1000);
  if (await p.$$eval('.handle', h => h.length)) fail('edit dots show before Edit');
  await p.click('#pEdit');
  await p.waitForSelector('#editBar:not([hidden])');
  if (await p.isVisible('#panel')) fail('panel still shows in edit mode');
  const dots = await p.$$eval('.handle', hs => hs.map(h => { const r = h.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }).filter(([x, y]) => x > 100 && x < 900 && y > 100 && y < 800));
  if (!dots.length) fail('no edit dots');
  else {
    const [x, y] = dots[Math.floor(dots.length / 2)];
    await p.mouse.move(x, y); await p.mouse.down();
    for (let s = 1; s <= 8; s++) { await p.mouse.move(x + 12 * s, y - 6 * s); await p.waitForTimeout(60); }
    await p.mouse.up();
    try { await p.waitForFunction(() => [...document.querySelectorAll('button')].some(b => /Undo/.test(b.textContent) && b.offsetParent), null, { timeout: 15000 }); console.log('dragged'); }
    catch { fail('dragging a dot did not redraw the route'); }
    await p.waitForTimeout(500);
    if (!(await p.$$eval('.handle', h => h.length))) fail('the dots went away after a drag');
  }
  await p.click('#editDone');
  if (!(await p.isVisible('#panel')) || await p.$$eval('.handle', h => h.length)) fail('Done did not bring the panel back');

  // 3. A share link opens in the viewer.
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  const pts = [[3290000, -9720000], [3290500, -9720000], [3291000, -9720500]];
  let line = '', a = 0, c = 0; for (const [y, x] of pts) { line += enc(y - a) + enc(x - c); a = y; c = x; }
  const link = o => BASE + '#r=' + zlib.deflateRawSync(Buffer.from(JSON.stringify(o))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const v = await ctx.newPage(); v.on('pageerror', e => errs.push(e.message));
  await v.goto(link({ v: 1, n: 'Smoke test', c: '#FC4C02', s: 'LOOP', p: line, e: enc(100) + enc(5) + enc(5), d: 1 }));
  await v.waitForTimeout(2500);
  if ((await v.textContent('#name')) !== 'Smoke test') fail('share link did not open');
  else console.log('share link opens');

  // 4. A crafted link can't put markup in the page.
  const x = await ctx.newPage();
  await x.goto(link({ v: 1, n: 'X', c: 'red"/><img src=x onerror="document.title=\'PWNED\'">', s: 'LOOP', p: line, e: enc(100) + enc(5) + enc(5), d: 1 }));
  await x.waitForTimeout(2500);
  if (/PWNED/.test(await x.title())) fail('a crafted share link ran script');
  else console.log('crafted link is inert');

  if (errs.length) fail('page errors: ' + errs.join(' | '));
  await b.close();
  console.log(process.exitCode ? 'SMOKE TEST FAILED' : 'smoke test passed');
})();
