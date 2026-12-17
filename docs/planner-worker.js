// Runs Waymark's route planner (the app's own engine, compiled to JavaScript) off the page's main thread.
import * as engine from './engine/engine.js';

let loaded = null;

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
    if (m.type === 'load') {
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
        a.lit, a.busyOk, a.hills, a.loops)) });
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
