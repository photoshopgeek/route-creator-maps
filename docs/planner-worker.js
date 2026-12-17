// Runs Waymark's route planner (the app's own engine, compiled to JavaScript) off the page's main thread.
import * as engine from './engine/engine.js';

let loaded = null;

// Areas built here from OpenStreetMap (Overpass) and the AWS terrain tiles, kept in their own cache.
const AREAS = 'waymark-areas';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

async function overpass(query, report) {
  let last = null;
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }) });
      if (!res.ok) { last = new Error(`the map server said ${res.status}`); continue; }
      let got = 0;
      const counted = res.body.pipeThrough(new TransformStream({
        transform(chunk, c) { got += chunk.length; report(got); c.enqueue(chunk); },
      }));
      const text = await new Response(counted).text();
      if (!text.trimStart().startsWith('{')) { last = new Error('the map server was busy'); continue; }
      return text;
    } catch (e) { last = e; }
  }
  throw new Error(`Couldn't get the map data (${last && last.message || 'no answer'}). Try again in a minute.`);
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
  const [box, query] = engine.areaQuery(m.lat, m.lon).split('|');
  const [south, west, north, east] = box.split(',').map(Number);
  const text = await overpass(query, got => progress({ step: 'download', mb: got / 1e6 }));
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

onmessage = async ({ data: m }) => {
  const reply = o => postMessage({ req: m.req, ...o });
  try {
    if (m.type === 'build') {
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
      reply({ routes: JSON.parse(engine.plan(a.lat, a.lon, a.miles, a.shape, a.surfaces, a.count, a.heading,
        a.lit, a.busyOk, a.hills, a.loops, a.mustRun || '')) });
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
