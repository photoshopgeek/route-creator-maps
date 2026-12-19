// Runs Waymark's route planner (the app's own engine, compiled to JavaScript) off the page's main thread.
import * as engine from './engine/engine.js';

let loaded = null;

// Areas built here from OpenStreetMap (Overpass) and the AWS terrain tiles, kept in their own cache.
const AREAS = 'waymark-areas';
// The first two take turns (three parts download at once); the last two are back-ups.
// overpass.kumi.systems is now private.coffee; maps.mail.ru moved to maps.vk.com (both of those take GET).
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
  'https://maps.vk.com/osm/tools/overpass/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

// Tries each public Overpass server, twice over; gives up on one that hasn't started answering in 60 s.
async function overpass(query, first, report) {
  const why = [];
  for (let round = 0; round < 2; round++) {
    if (round) await new Promise(r => setTimeout(r, 4000));
    for (let k = 0; k < OVERPASS.length; k++) {
      const at = (first + k) % OVERPASS.length, url = OVERPASS[at];
      const host = new URL(url).hostname, stop = new AbortController(), wait = setTimeout(() => stop.abort(), 60000);
      try {
        const res = /^maps\./.test(host)
          ? await fetch(`${url}?data=${encodeURIComponent(query)}`, { signal: stop.signal })
          : await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: stop.signal });
        clearTimeout(wait);
        if (!res.ok) { why.push(`${host} ${res.status}`); continue; }
        let got = 0;
        const counted = res.body.pipeThrough(new TransformStream({
          transform(chunk, c) { got += chunk.length; report(got); c.enqueue(chunk); },
        }));
        const text = await new Response(counted).text();
        if (!text.trimStart().startsWith('{')) { why.push(`${host} busy`); continue; }
        // Out of time or memory still answers 200, with a "remark" and only part of the data.
        if (/"remark"[^\n]*runtime error/.test(text)) { why.push(`${host} overloaded`); continue; }
        return text;
      } catch (e) { clearTimeout(wait); why.push(`${host} ${e.name === 'AbortError' ? 'no answer' : 'unreachable'}`); }
    }
  }
  throw new Error(`Couldn't get the map data (${[...new Set(why)].join(', ') || 'no answer'}). Try again in a minute.`);
}

async function tileHeights(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  const img = await createImageBitmap(await res.blob());
  const c = new OffscreenCanvas(256, 256).getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0);
  const px = c.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) out[i] = px[4 * i] * 256 + px[4 * i + 1] + px[4 * i + 2] / 256 - 32768;
  return out;
}

async function buildArea(m, progress) {
  // Nine small queries, not one big one: public servers turn a city-sized query away (Ryan, 12/18, Oklahoma City).
  const [box, ...queries] = engine.areaQuery(m.lat, m.lon).split('\n');
  // Three at a time, each part starting on one of the first two servers.
  const texts = new Array(queries.length), got = new Array(queries.length).fill(0);
  let next = 0, partsDone = 0;
  const show = () => progress({ step: 'download', mb: got.reduce((a, b) => a + b, 0) / 1e6, part: partsDone, of: queries.length });
  await Promise.all([0, 1, 2].map(async () => {
    while (next < queries.length) {
      const i = next++;
      texts[i] = await overpass(queries[i], i % 2, n => { got[i] = n; show(); });
      got[i] = texts[i].length; partsDone++; show();
    }
  }));
  const text = texts.join('\u0001');
  const [south, west, north, east] = box.split(',').map(Number);
  progress({ step: 'build' });
  const info = JSON.parse(engine.buildArea(text));
  if (info.nodes < 50) throw new Error('The map server sent back no streets for that spot. Try again in a minute.');
  const cache = await caches.open(AREAS);
  await cache.put(`area/${m.id}.graph`, new Response(engine.builtGraph()));
  await cache.put(`area/${m.id}.poi`, new Response(info.pois));
  const tiles = engine.hillTiles(south, west, north, east).split('\n').map(l => l.split(','));
  let done = 0;
  for (let i = 0; i < tiles.length; i += 6) {
    await Promise.all(tiles.slice(i, i + 6).map(async ([x, y, url]) => {
      const h = await tileHeights(url).catch(() => null);
      if (h) engine.hillTile(+x, +y, h);
      progress({ step: 'hills', share: ++done / tiles.length });
    }));
  }
  const elev = engine.hillBuild();
  if (elev.length) await cache.put(`area/${m.id}.elev`, new Response(elev));
  loaded = m.id;
  return { south, west, north, east, nodes: info.nodes, summary: info.summary, pois: info.pois };
}

async function loadBuilt(id) {
  const cache = await caches.open(AREAS);
  const g = await cache.match(`area/${id}.graph`);
  if (!g) throw new Error('missing');
  engine.loadGraph(new Int8Array(await g.arrayBuffer()));
  const e = await cache.match(`area/${id}.elev`);
  if (e) engine.loadElevation(new Int8Array(await e.arrayBuffer()));
}

async function bytes(url, report) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download the map data (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  const counted = res.body.pipeThrough(new TransformStream({
    transform(chunk, c) { got += chunk.length; if (total) report(got / total); c.enqueue(chunk); },
  }));
  const raw = new Uint8Array(await new Response(counted).arrayBuffer());
  // Unzip it here unless the server already did (some send .gz files with Content-Encoding: gzip).
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return new Int8Array(raw.buffer);
  const plain = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Int8Array(await new Response(plain).arrayBuffer());
}

// ---------- His runs (Ryan, 12/18): GPX/TCX/FIT files or a Strava archive, kept only in this browser ----------

const RUNS = 'waymark-runs';
let runsOn = true;
// The group heatmap (Ryan, 12/18): everyone else's shared runs, fetched at most every 6 hours and kept with his own.
const GROUP = 'https://waymark.ryan-fidelity.workers.dev';
let groupOn = true, groupId = '', groupText = '';
async function loadGroup(force) {
  const cache = await caches.open(RUNS);
  const old = await cache.match('group.txt');
  const age = old ? Date.now() - +(old.headers.get('X-Fetched') || 0) : Infinity;
  if (old && !force && age < 6 * 3600e3) { groupText = await old.text(); return; }
  try {
    const res = await fetch(`${GROUP}/group${groupId ? `?not=${encodeURIComponent(groupId)}` : ''}`);
    if (!res.ok) throw new Error(res.status);
    groupText = await res.text();
    await cache.put('group.txt', new Response(groupText, { headers: { 'X-Fetched': String(Date.now()) } }));
  } catch (e) { if (old) groupText = await old.text(); } // offline: the last copy
}
const own = async () => { const r = await (await caches.open(RUNS)).match('runs.txt'); return r ? await r.text() : ''; };
/** His runs plus the group's (when on) into the engine; returns the engine's {"runs","miles"}. */
function feed(text) {
  const g = groupOn && groupText ? groupText : '';
  return JSON.parse(engine.setRuns(g ? (text ? text + '\n' + g : g) : text, runsOn));
}
const runsReady = (async () => {
  try { feed(await own()); } catch (e) { /* no runs yet */ }
})();

async function gunzipIf(name, buf) {
  if (!name.toLowerCase().endsWith('.gz')) return buf;
  const plain = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(plain).arrayBuffer());
}
const activity = n => /\.(gpx|tcx|fit)(\.gz)?$/i.test(n);

/** The entries of a zip file, read from its central directory without loading the whole file. */
async function zipEntries(file) {
  const tailLen = Math.min(file.size, 66000);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('That zip file looks damaged.');
  const count = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff) throw new Error('That archive is too big to read here. Unzip it and pick the activities folder’s files instead.');
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = [];
  for (let i = 0, p = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true), size = cd.getUint32(p + 20, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    const local = cd.getUint32(p + 42, true);
    out.push({ name: dec.decode(new Uint8Array(cd.buffer, p + 46, nl)), method, size, local });
    p += 46 + nl + xl + cl;
  }
  return out;
}
async function zipRead(file, e) {
  const h = new DataView(await file.slice(e.local, e.local + 30).arrayBuffer());
  const start = e.local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const raw = file.slice(start, start + e.size);
  if (e.method === 0) return new Uint8Array(await raw.arrayBuffer());
  if (e.method !== 8) return null;
  return new Uint8Array(await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}

async function importRuns(files, report) {
  const lines = [];
  let seen = 0, skipped = 0;
  const one = async (name, buf) => {
    const line = engine.parseRun(name.replace(/\.gz$/i, ''), new Int8Array((await gunzipIf(name, buf)).buffer));
    if (line) lines.push(line); else skipped++;
  };
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const entries = await zipEntries(f);
      const csv = entries.find(e => /(^|\/)activities\.csv$/i.test(e.name));
      let keep = null;
      if (csv) {
        const text = new TextDecoder().decode(await zipRead(f, csv));
        keep = new Set(engine.runFiles(text).split('\n').filter(Boolean));
      }
      const acts = entries.filter(e => activity(e.name) && (!keep || keep.has(e.name) || keep.has(e.name.replace(/^[^/]*\//, ''))));
      for (const e of acts) {
        try { const b = await zipRead(f, e); if (b) await one(e.name, b); } catch (err) { skipped++; }
        if (++seen % 10 === 0) report(`Reading your runs… ${seen} of ${acts.length}`);
      }
    } else if (activity(f.name)) {
      try { await one(f.name, new Uint8Array(await f.arrayBuffer())); } catch (err) { skipped++; }
      if (++seen % 10 === 0) report(`Reading your runs… ${seen} of ${files.length}`);
    }
  }
  // Add to what's kept (the same run imported twice counts once).
  const cache = await caches.open(RUNS);
  const old = await cache.match('runs.txt');
  const all = new Set(old ? (await old.text()).split('\n').filter(Boolean) : []);
  const before = all.size;
  for (const l of lines) all.add(l);
  const text = [...all].join('\n');
  await cache.put('runs.txt', new Response(text));
  const info = feed(text);
  return { added: all.size - before, total: all.size, skipped, ...info };
}

onmessage = async ({ data: m }) => {
  const reply = o => postMessage({ req: m.req, ...o });
  try {
    await runsReady;
    if (m.type === 'runs-import') {
      reply({ info: await importRuns(m.files, t => postMessage({ req: m.req, progress: t })) });
    } else if (m.type === 'runs-pref') {
      runsOn = m.on;
      if (m.group != null) groupOn = m.group;
      if (m.groupId != null) groupId = m.groupId;
      if (groupOn) await loadGroup(m.refresh);
      const text = await own();
      reply({ info: { total: text ? text.split('\n').length : 0, group: groupOn && groupText ? groupText.split('\n').length : 0, ...feed(text) } });
    } else if (m.type === 'runs-share') {
      // Send his runs to the group (or take them back out with remove).
      const url = `${GROUP}/group/runs`;
      const res = m.remove
        ? await fetch(`${url}?id=${encodeURIComponent(m.groupId)}`, { method: 'DELETE' })
        : await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: m.groupId, name: m.name || '', lines: (await own()).split('\n').filter(Boolean) }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `the group server said ${res.status}`);
      reply({ result: out });
    } else if (m.type === 'runs-lines') {
      reply({ lines: JSON.parse(engine.runLines()) });
    } else if (m.type === 'runs-clear') {
      await caches.delete(RUNS);
      feed('');
      reply({ ok: true });
    } else if (m.type === 'build') {
      reply({ area: await buildArea(m, p => postMessage({ req: m.req, progress: p })) });
    } else if (m.type === 'drop') {
      const cache = await caches.open(AREAS);
      for (const k of ['graph', 'elev', 'poi']) await cache.delete(`area/${m.id}.${k}`);
      if (loaded === m.id) loaded = null;
      reply({ ok: true });
    } else if (m.type === 'load' && m.area.built === 'device') {
      if (loaded !== m.area.id) { loaded = null; await loadBuilt(m.area.id); loaded = m.area.id; }
      reply({ ok: true });
    } else if (m.type === 'load') {
      if (loaded !== m.area.id) {
        loaded = null;
        let g = 0, e = 0;
        const report = () => postMessage({ req: m.req, progress: 0.75 * g + 0.25 * e });
        const [graph, elev] = await Promise.all([
          bytes(m.area.graph, p => { g = p; report(); }),
          bytes(m.area.elev, p => { e = p; report(); }).catch(() => null),
        ]);
        engine.loadGraph(graph);
        if (elev) engine.loadElevation(elev);
        loaded = m.area.id;
      }
      reply({ ok: true });
    } else if (m.type === 'plan') {
      const a = m.args;
      if (engine.setFit) engine.setFit(a.fit || 'CLOSE', a.lean || 'EITHER');
      reply({ routes: JSON.parse(engine.plan(a.lat, a.lon, a.miles, a.shape, a.surfaces, a.count, a.heading,
        a.lit, a.busyOk, a.hills, a.loops, a.mustRun || '')) });
    } else if (m.type === 'move') {
      reply({ routes: JSON.parse(engine.moveLoop(m.index, m.k, m.by)) });
    } else if (m.type === 'redraw') {
      reply({ routes: JSON.parse(engine.redrawLoop(m.index, m.k, m.hills)) });
    } else if (m.type === 'reroute') {
      reply({ routes: JSON.parse(engine.reroute(m.index, m.lat, m.lon, m.points, m.shape, m.surfaces, m.lit, m.busyOk)) });
    } else if (m.type === 'reverse') {
      reply({ routes: JSON.parse(engine.reverse(m.index)) });
    }
  } catch (e) {
    reply({ error: String(e && e.message || e) });
  }
};
