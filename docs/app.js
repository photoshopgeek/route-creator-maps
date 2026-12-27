// Waymark's web page (Ryan, 12/17): a route shared from the app as a link opens here on any phone, with the map,
// the 3D flyover, and GPX and Garmin FIT downloads. The whole route travels in the link (#r=...), nothing is stored.
import * as maplibregl from './flyover/maplibre-gl.mjs';
import { fitCourse, gpx, TURN_SAY } from './fit.js';
import { initMarkers } from './markers.js';
import { icon, paintIcons } from './icons.js';
import { tally, statsOn, setStats } from './stats.js';
paintIcons();

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DARK_STYLE = 'https://tiles.openfreemap.org/styles/dark';
const isDark = () => document.documentElement.dataset.mode === 'dark';
const SAT = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
export const PETAL_COLORS = ['#0072B2', '#E69F00', '#009E73', '#CC79A7', '#D55E00', '#56B4E9'];
const MILE = 1609.344, FEET = 3.28084;
const $ = id => document.getElementById(id);

// Start the map's worker from a blob, the same way the app's flyover does.
try {
  const src = await (await fetch('flyover/maplibre-gl-worker.mjs')).text();
  maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
} catch (e) { console.log('worker blob failed', e); }

export const map = new maplibregl.Map({
  container: 'map', style: isDark() ? DARK_STYLE : MAP_STYLE, center: [-97.33, 32.9], zoom: 11, attributionControl: { compact: true },
});
// The bottom panel folds down to a strip so the map has nearly the whole screen (Ryan, 12/17), as in the app.
new ResizeObserver(() => map.resize()).observe(document.getElementById('map'));
{
  const panel = document.getElementById('panel'), fold = document.getElementById('fold');
  // A round button just above the panel's top right, like the map buttons, to fold it (Ryan, 12/19: "just a circle
  // with an arrow"); it rides up and down with the panel's top edge.
  const set = folded => {
    panel.classList.toggle('folded', folded);
    if (folded) panel.scrollTop = 0; // the strip shows the top of the panel, not wherever it was scrolled to
    fold.setAttribute('aria-expanded', String(!folded));
    fold.setAttribute('aria-label', folded ? 'Show the panel' : 'Hide the panel');
    fold.title = folded ? 'Show the panel' : 'Hide the panel';
    fold.innerHTML = icon(folded ? 'up' : 'down');
  };
  set(false);
  const place = () => {
    const r = panel.getBoundingClientRect();
    fold.hidden = !r.height;
    fold.style.bottom = `${innerHeight - r.top + 12}px`;
    // Never on top of the map buttons or the grade key: if the panel rides up that high, it goes to the left.
    fold.classList.remove('left');
    const f = fold.getBoundingClientRect(), col = document.getElementById('fabs').getBoundingClientRect();
    if (!fold.hidden && f.left < col.right && f.right > col.left && f.top < col.bottom + 8) fold.classList.add('left');
  };
  new ResizeObserver(place).observe(panel);
  new ResizeObserver(place).observe(document.getElementById('fabs')); // the grade key comes and goes
  addEventListener('resize', place);
  panel.addEventListener('transitionend', place);
  fold.onclick = () => { set(!panel.classList.contains('folded')); requestAnimationFrame(place); };
  // Tapping the strip itself opens it again.
  panel.addEventListener('click', e => { if (panel.classList.contains('folded') && e.target !== fold && !fold.contains(e.target)) { e.preventDefault(); e.stopPropagation(); set(false); } }, true);
}
// Light and dark (Ryan, 12/19): his pick in the Menu, else the phone's setting. The basemap swaps too, keeping the
// route, heatmap, pins and satellite layers that were added on top of it.
{
  const root = document.documentElement, mq = matchMedia('(prefers-color-scheme: dark)');
  let base = null, shown = isDark() ? DARK_STYLE : MAP_STYLE;
  map.once('load', () => { const st = map.getStyle(); base = { layers: new Set(st.layers.map(l => l.id)), sources: new Set(Object.keys(st.sources)) }; });
  const apply = () => {
    const m = localStorage.getItem('waymark.mode') || 'system';
    root.dataset.mode = m === 'dark' || (m === 'system' && mq.matches) ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', isDark() ? '#121212' : '#111111');
    for (const b of document.querySelectorAll('#modeSeg button')) b.setAttribute('aria-pressed', String(b.dataset.v === m));
    const want = isDark() ? DARK_STYLE : MAP_STYLE;
    if (want === shown || !base) return;
    shown = want;
    map.setStyle(want, { transformStyle: (prev, next) => {
      const sources = { ...next.sources }, layers = [...next.layers];
      for (const [k, v] of Object.entries(prev.sources)) if (!base.sources.has(k)) sources[k] = v;
      const firstSymbol = layers.findIndex(l => l.type === 'symbol');
      for (const l of prev.layers) if (!base.layers.has(l.id)) {
        if (l.id === 'sat' && firstSymbol >= 0) layers.splice(firstSymbol, 0, l); else layers.push(l);
      }
      base = { layers: new Set(next.layers.map(l => l.id)), sources: new Set(Object.keys(next.sources)) };
      return { ...next, sources, layers };
    } });
  };
  const st = document.getElementById('statsOn');
  st.checked = statsOn(); st.onchange = () => setStats(st.checked);
  document.getElementById('modeSeg').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('waymark.mode', b.dataset.v); apply();
  };
  mq.addEventListener('change', apply);
  apply();
}
// Round floating map buttons, as in Google Maps and Strava (Ryan, 12/18): layers, zoom on a mouse only, a compass
// that shows when the map is turned or tilted, and my location. MapLibre's own locate control does the work, unseen.
const geo = new maplibregl.GeolocateControl({ trackUserLocation: false });
map.addControl(geo, 'top-right');
$('locate').onclick = () => geo.trigger();
$('zoomIn').onclick = () => map.zoomIn();
$('zoomOut').onclick = () => map.zoomOut();
$('compass').onclick = () => map.easeTo({ bearing: 0, pitch: 0 });
const turned = () => {
  const b = map.getBearing(), c = $('compass');
  c.hidden = Math.abs(b) < 0.5 && map.getPitch() < 1;
  c.querySelector('svg').style.transform = `rotate(${-b}deg)`;
};
map.on('rotate', turned); map.on('pitch', turned);

let satellite = localStorage.getItem('waymark.sat') === '1';
// The side panel (Ryan, 12/18): route options and saved routes slide in from the left, so the bottom panel keeps
// only what every route needs. On a phone it covers the map with a scrim; on a wide screen the map stays usable.
{
  const side = $('side'), scrim = $('scrim'), menu = $('menu');
  const set = open => {
    side.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', String(open));
    scrim.hidden = !open || matchMedia('(min-width: 900px)').matches;
  };
  window.waymarkSide = set;
  menu.onclick = () => set(!side.classList.contains('open'));
  $('sideClose').onclick = scrim.onclick = () => set(false);
  addEventListener('keydown', e => { if (e.key === 'Escape' && side.classList.contains('open')) set(false); });
}

// The Layers sheet (Ryan, 12/18): picture tiles for the map type and details, as in Google Maps.
{
  const sheet = $('layersSheet'), btn = $('layersBtn');
  const set = open => { sheet.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  window.waymarkLayers = set;
  btn.onclick = () => set(sheet.hidden);
  $('layersClose').onclick = () => set(false);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) set(false); });
  map.on('click', () => set(false));
  $('tileHeat').onclick = () => $('layHeat').click();
  $('layHeat').addEventListener('change', () => $('tileHeat').setAttribute('aria-pressed', String($('layHeat').checked)));
}
function applySat() {
  $('tileSat').setAttribute('aria-pressed', String(satellite));
  $('tileStd').setAttribute('aria-pressed', String(!satellite));
  if (!map.isStyleLoaded()) return;
  if (satellite && !map.getSource('sat')) {
    map.addSource('sat', { type: 'raster', tiles: [SAT], tileSize: 256, maxzoom: 16, attribution: 'Imagery: USGS' });
    // Under the roads' labels: before the first symbol layer.
    const firstSymbol = map.getStyle().layers.find(l => l.type === 'symbol')?.id;
    map.addLayer({ id: 'sat', type: 'raster', source: 'sat' }, firstSymbol);
  } else if (!satellite && map.getSource('sat')) {
    map.removeLayer('sat'); map.removeSource('sat');
  }
}
const setSat = on => { satellite = on; localStorage.setItem('waymark.sat', on ? '1' : '0'); applySat(); };
$('tileSat').onclick = () => setSat(true);
$('tileStd').onclick = () => setSat(false);
applySat();
map.on('load', applySat);
initMarkers(map).catch(e => console.log('markers', e));
// On a shared route, a tapped start point just shows its name; the planner uses it as the start.
window.addEventListener('waymark:point', e => {
  if (window.waymarkPlanner) return;
  const p = e.detail;
  new maplibregl.Popup({ closeButton: false, offset: 24 }).setLngLat([p.lon, p.lat]).setText(p.name).addTo(map);
});

// ---------- Decoding a shared link ----------

function b64urlBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).text();
  return JSON.parse(text);
}

function decodeNums(str) {
  const out = []; let i = 0;
  while (i < str.length) {
    let res = 0, shift = 0, b;
    do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    out.push(res & 1 ? ~(res >> 1) : res >> 1);
  }
  return out;
}

function decodeLine(str) {
  const n = decodeNums(str), coords = [];
  let lat = 0, lon = 0;
  for (let i = 0; i + 1 < n.length; i += 2) { lat += n[i]; lon += n[i + 1]; coords.push([lon / 1e5, lat / 1e5]); }
  return coords;
}

function decodeInts(str) { let v = 0; return decodeNums(str).map(d => (v += d)); }

export function dist(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// ---------- Showing a route ----------

// ---------- Colouring the line by hills or by kind of path (as in the app) ----------

// Grade colour in 0.5% steps (Ryan, 12/18: "even finer, every .5"), green flat through yellow and orange to dark red at 13%+.
const GRADE_STOPS = [[0, '#1B9E4B'], [3, '#8BC34A'], [5, '#F2C200'], [7, '#F28C00'], [10, '#E53935'], [13, '#8B0000']];
const GRADE_MAX = 13;
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const gradeColor = a => {
  const q = Math.min(GRADE_MAX, Math.round(a * 2) / 2);
  let k = 1; while (k < GRADE_STOPS.length - 1 && q > GRADE_STOPS[k][0]) k++;
  const [g0, c0] = GRADE_STOPS[k - 1], [g1, c1] = GRADE_STOPS[k];
  const t = Math.max(0, Math.min(1, (q - g0) / (g1 - g0))), a0 = hexRgb(c0), a1 = hexRgb(c1);
  return '#' + a0.map((v, i) => Math.round(v + (a1[i] - v) * t).toString(16).padStart(2, '0')).join('');
};
const GRADE_BAR = 'linear-gradient(90deg,' + GRADE_STOPS.map(([g, c]) => `${c} ${(g / GRADE_MAX * 100).toFixed(1)}%`).join(',') + ')';
const WAY_COLORS = ['#009E73', '#0072B2', '#9E9E9E', '#D55E00'];
const KEYS = {
  HILLS: ['Grade', 'bar'],
  WAY: ['Path', [['Trail', WAY_COLORS[0]], ['Sidewalk', WAY_COLORS[1]], ['Quiet road', WAY_COLORS[2]], ['Busy road', WAY_COLORS[3]]]],
};
let colorBy = localStorage.getItem('waymark.colorBy') || 'ROUTE';
let lastRoute = null, lastPieces = null;
const legendBox = document.createElement('div');
legendBox.id = 'legend'; legendBox.hidden = true;
map.getContainer().appendChild(legendBox);

/**
 * The line the hills are read on: every ~10 m when the planner sent it (he: heights, ha: where each route point falls
 * in them, Ryan 12/27: finer hills), else the route's own points (saved and shared links).
 */
function hillLine(route) {
  if (route.hill) return route.hill;
  const { coords, along } = route;
  if (!(route.he && route.ha && route.ha.length === coords.length)) return (route.hill = { coords, along, ele: route.ele });
  const c = [], a = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const k = route.ha[i + 1] - route.ha[i], [x0, y0] = coords[i], [x1, y1] = coords[i + 1];
    for (let j = 0; j < k; j++) { c.push([x0 + (x1 - x0) * j / k, y0 + (y1 - y0) * j / k]); a.push(along[i] + (along[i + 1] - along[i]) * j / k); }
  }
  c.push(coords[coords.length - 1]); a.push(along[along.length - 1]);
  return (route.hill = c.length === route.he.length ? { coords: c, along: a, ele: route.he } : { coords, along, ele: route.ele });
}

/** Each point's grade in percent, over about 30 m around it (the app's Elevation.grades). */
function grades(ele, along, span = 30) {
  const n = ele.length, out = new Array(n).fill(0);
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    while (a < i && along[i] - along[a] > span / 2) a++;
    while (b < n - 1 && along[b] - along[i] < span / 2) b++;
    const run = along[b] - along[a];
    out[i] = run < 5 ? 0 : (ele[b] - ele[a]) / run * 100;
  }
  return out;
}

/** The colour of each segment, or null when the line is one colour. */
function segColors(route) {
  const n = route.coords.length - 1;
  if (colorBy === 'HILLS' && route.ele && route.ele.length === n + 1) {
    const h = hillLine(route), g = grades(h.ele, h.along);
    return Array.from({ length: h.coords.length - 1 }, (_, i) => { const a = Math.abs((g[i] + g[i + 1]) / 2); return gradeColor(a); });
  }
  if (colorBy === 'WAY' && route.way && route.way.length >= n) return Array.from({ length: n }, (_, i) => WAY_COLORS[route.way[i]] || WAY_COLORS[2]);
  return null;
}

function lineFeatures(route, starts, pieces) {
  const cols = segColors(route);
  if (!cols) return pieces.map((p, k) => ({ type: 'Feature', properties: {
    color: starts.length > 1 ? PETAL_COLORS[k % PETAL_COLORS.length] : route.color }, geometry: { type: 'LineString', coordinates: p } }));
  const out = [];
  const line = cols.length === route.coords.length - 1 ? route.coords : hillLine(route).coords;
  let from = 0;
  for (let i = 1; i <= cols.length; i++) {
    if (i === cols.length || cols[i] !== cols[from]) {
      out.push({ type: 'Feature', properties: { color: cols[from] }, geometry: { type: 'LineString', coordinates: line.slice(from, i + 1) } });
      from = i;
    }
  }
  return out;
}

function colorRow(route) {
  const box = $('colorBy');
  const can = { ROUTE: true, HILLS: !!(route.ele && route.ele.length > 1), WAY: !!(route.way && route.way.length) };
  const mode = can[colorBy] ? colorBy : 'ROUTE';
  for (const b of box.querySelectorAll('button')) { b.hidden = !can[b.dataset.v]; b.setAttribute('aria-pressed', String(b.dataset.v === mode)); }
  box.parentElement.hidden = !can.HILLS && !can.WAY;
  const key = KEYS[mode];
  const lg = legendBox;
  lg.hidden = !key;
  // The grade key stands upright under the map buttons (Ryan, 12/18), steep at the top; the others sit bottom left.
  const vert = key?.[1] === 'bar';
  lg.classList.toggle('vert', !!vert);
  const home = vert ? $('fabs') : map.getContainer();
  if (lg.parentElement !== home) home.appendChild(lg);
  if (key) lg.innerHTML = vert
    ? `<b>${key[0]}</b><span>${GRADE_MAX}%+</span><i style="background:${GRADE_BAR.replace(/to right|90deg/, 'to top')}"></i><span>0%</span>`
    : `<b>${key[0]}</b>` + key[1].map(([t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join('');
}

$('colorBy').onclick = e => {
  const b = e.target.closest('button'); if (!b || !lastRoute) return;
  colorBy = b.dataset.v; localStorage.setItem('waymark.colorBy', colorBy);
  colorRow(lastRoute);
  const src = map.getSource('route');
  if (src) src.setData({ type: 'FeatureCollection', features: lineFeatures(lastRoute, lastPieces.starts, lastPieces.pieces) });
};

export function showRoute(route) {
  // route: { name, color, shape, coords, ele | null, turns: [[i, kind, onto]], petals: [start index...] }
  const { coords } = route;
  const along = [0];
  for (let i = 1; i < coords.length; i++) along.push(along[i - 1] + dist(coords[i - 1], coords[i]));
  route.along = along; route.hill = null;
  const total = along[along.length - 1];
  document.title = `${route.name} · Waymark`;
  $('viewer').hidden = false; $('empty').hidden = true;
  $('name').textContent = route.name;
  $('miles').textContent = (total / MILE).toFixed(2);

  let climb = null;
  if (route.climb != null) climb = route.climb;
  else if (route.ele) { climb = 0; for (let i = 1; i < route.ele.length; i++) climb += Math.max(0, route.ele[i] - route.ele[i - 1]); }
  $('climb').textContent = climb == null ? '–' : Math.round(climb * FEET);

  // Cloverleaf loops, each its own colour and miles.
  const starts = [0, ...(route.petals || [])];
  const pieces = starts.map((s, k) => coords.slice(s, (starts[k + 1] ?? coords.length - 1) + 1));
  if (starts.length > 1) {
    $('loops').textContent = starts.length; $('loopsLabel').textContent = 'loops';
    $('petals').innerHTML = pieces.map((p, k) => {
      let m = 0; for (let i = 1; i < p.length; i++) m += dist(p[i - 1], p[i]);
      return `<div><i style="background:${PETAL_COLORS[k % PETAL_COLORS.length]}"></i>Loop ${k + 1} · ${(m / MILE).toFixed(2)} mi</div>`;
    }).join('');
  } else {
    $('loops').textContent = { LOOP: 'Loop', OUT_AND_BACK: 'Out & back', OPEN: 'One way' }[route.shape] || 'Route';
    $('loopsLabel').textContent = 'shape';
  }

  drawChart(route);

  lastRoute = route; lastPieces = { starts, pieces };
  colorRow(route);
  const features = lineFeatures(route, starts, pieces);
  const miles = [];
  for (let m = 1; m * MILE < total; m++) {
    const d = m * MILE; let i = 1; while (along[i] < d) i++;
    const t = (d - along[i - 1]) / (along[i] - along[i - 1] || 1);
    miles.push({ type: 'Feature', properties: { label: String(m) }, geometry: { type: 'Point', coordinates: [
      coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t] } });
  }
  const add = () => {
    for (const id of ['route-casing', 'route-line', 'miles-dot', 'miles-label', 'start-dot']) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of ['route', 'miles', 'start']) if (map.getSource(id)) map.removeSource(id);
    map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features } });
    map.addSource('miles', { type: 'geojson', data: { type: 'FeatureCollection', features: miles } });
    map.addSource('start', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Point', coordinates: coords[0] } } });
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#fff', 'line-width': 8 } });
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
    map.addLayer({ id: 'miles-dot', type: 'circle', source: 'miles', paint: { 'circle-radius': 9, 'circle-color': '#fff',
      'circle-stroke-color': route.color, 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'miles-label', type: 'symbol', source: 'miles', layout: { 'text-field': ['get', 'label'], 'text-size': 11,
      'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true }, paint: { 'text-color': '#1b1b1b' } });
    map.addLayer({ id: 'start-dot', type: 'circle', source: 'start', paint: { 'circle-radius': 8, 'circle-color': '#AD0C02',
      'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
    const b = new maplibregl.LngLatBounds(coords[0], coords[0]); coords.forEach(c => b.extend(c));
    // On a wide screen the panel is a card on the right: keep the route clear of it.
    const wide = matchMedia('(min-width: 900px)').matches;
    map.fitBounds(b, { padding: wide ? { top: 80, bottom: 40, left: 40, right: 530 } : { top: 76, bottom: 24, left: 24, right: 68 }, duration: 0 });
  };
  if (map.isStyleLoaded()) add(); else map.once('load', add);

  // Turns.
  $('turns').innerHTML = route.turns.filter(t => t[1] !== 7).map(([i, kind, onto]) =>
    `<li>${TURN_SAY[kind]}${onto ? ' onto ' + escapeHtml(onto) : ''} <small>at ${(along[Math.min(i, along.length - 1)] / MILE).toFixed(2)} mi</small></li>`).join('')
    || '<li>No turns to call out.</li>';
  // The list sits under the buttons, often below the panel's fold: open the panel and bring it into view (Ryan, 12/18).
  $('turns').hidden = true; $('turnsBtn').querySelector('span').textContent = 'Turns';
  $('turnsBtn').onclick = () => {
    const t = $('turns'), open = t.hidden;
    t.hidden = !open; $('turnsBtn').querySelector('span').textContent = open ? 'Hide turns' : 'Turns';
    if (open) { $('panel').classList.remove('folded'); requestAnimationFrame(() => t.scrollIntoView({ behavior: 'smooth', block: 'nearest' })); }
  };

  const safe = route.name.replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'route';
  // A cloverleaf can go out as one file or one file per loop (Ryan, 12/19), so each loop can be its own course.
  const files = kind => {
    // The course name is what the watch shows (FIT keeps 15 characters): a loop's leads with its number.
    const one = (name, file, c, a, t) => kind === 'gpx'
      ? new File([gpx(name, c)], `${file}.gpx`, { type: 'application/gpx+xml' })
      : new File([fitCourse(name, c, a, t)], `${file}.fit`, { type: 'application/octet-stream' });
    return {
      all: () => [one(route.name, safe, coords, along, route.turns)],
      each: () => starts.map((s0, k) => {
        const end = (starts[k + 1] ?? coords.length - 1);
        const c = coords.slice(s0, end + 1), a = along.slice(s0, end + 1).map(x => x - along[s0]);
        // A turn on the join belongs to the next loop's start, not this loop's finish.
        const last = k === starts.length - 1;
        const t = route.turns.filter(([i]) => i >= s0 && (last ? i <= end : i < end)).map(([i, ...rest]) => [i - s0, ...rest]);
        return one(`Loop ${k + 1} ${(a[a.length - 1] / MILE).toFixed(2)} mi`, `${safe} - Loop ${k + 1}`, c, a, t);
      }),
    };
  };
  const exportAs = kind => {
    tally(kind);
    const f = files(kind);
    if (starts.length < 2) { saveFiles(f.all()); return; }
    exportChoice(kind === 'gpx' ? 'Export GPX' : 'Export to Garmin', starts.length, which => saveFiles(f[which]()));
  };
  $('gpx').onclick = () => exportAs('gpx');
  $('fit').onclick = () => exportAs('fit');
  $('fly').onclick = () => { tally('flyover'); openFlyover(route); };
}

function escapeHtml(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function drawChart(route) {
  const svg = $('chart');
  if (!route.ele || route.ele.length < 2) { svg.style.display = 'none'; return; }
  svg.style.display = '';
  const { ele, along } = hillLine(route), total = along[along.length - 1];
  const lo = Math.min(...ele), hi = Math.max(...ele), span = Math.max(hi - lo, 8);
  const pts = ele.map((e, i) => `${(300 * along[i] / total).toFixed(1)},${(58 - 54 * (e - lo) / span).toFixed(1)}`);
  svg.innerHTML = `<polygon points="0,60 ${pts.join(' ')} 300,60" fill="${route.color}" fill-opacity=".25"/>` +
    `<polyline points="${pts.join(' ')}" fill="none" stroke="${route.color}" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
}

/** Asks how a cloverleaf goes out: every loop in one file, or a file for each loop. */
function exportChoice(what, n, done) {
  const sh = $('exportSheet');
  $('exportTitle').textContent = what;
  $('exportEach').querySelector('small').textContent = `${n} files: Loop 1 to Loop ${n}, each its own course`;
  const back = document.activeElement;
  sh.hidden = false; $('exportAll').focus();
  const esc = e => { if (e.key === 'Escape') close(); };
  const close = () => { sh.hidden = true; removeEventListener('keydown', esc); back?.focus?.(); };
  addEventListener('keydown', esc);
  $('exportAll').onclick = () => { close(); done('all'); };
  $('exportEach').onclick = () => { close(); done('each'); };
  $('exportClose').onclick = close;
}
/** One file downloads; several go to the share sheet on a phone (Files, Garmin, Samsung Health), else download in turn. */
async function saveFiles(list) {
  if (list.length > 1 && matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: list })) {
    try { await navigator.share({ files: list }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  list.forEach((f, i) => setTimeout(() => save(f, f.name), i * 400));
}
function save(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function openFlyover(route) {
  const f = $('flyover');
  f.hidden = false;
  f.onload = () => {
    const w = f.contentWindow;
    w.Waymark = { close() { f.onload = null; f.hidden = true; f.src = 'about:blank'; } };
    const data = { coords: route.coords, color: route.color, ele: route.ele, satellite: true };
    const go = () => { if (w.startFlyover && !w.flyoverStarted) { w.flyoverStarted = true; w.startFlyover(data); } else if (!w.startFlyover) setTimeout(go, 100); };
    go();
  };
  f.src = 'flyover/index.html';
}

/** A route from the part of a share link after "#r=". */
export async function decodeRoute(b64) {
  const o = await inflate(b64urlBytes(b64));
  // A link is anyone's text: only a plain colour code goes into the page, never markup.
  const color = /^#[0-9a-fA-F]{3,8}$/.test(o.c || '') ? o.c : '#AD0C02';
  return { name: String(o.n || 'Route').slice(0, 80), color, shape: o.s || 'LOOP',
    coords: decodeLine(o.p), ele: o.e ? decodeInts(o.e).map(v => v / (o.d || 1)) : null, turns: o.t || [], petals: o.k || [] };
}

async function fromHash() {
  const m = location.hash.match(/[#&]r=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  try {
    showRoute(await decodeRoute(m[1]));
    tally('link');
    return true;
  } catch (e) {
    console.log(e);
    $('empty').hidden = false;
    $('empty').innerHTML = '<h1>That link didn’t open</h1><p>It may have been cut short when it was copied. Ask for the link again.</p>';
    return true;
  }
}

if (!(await fromHash())) {
  // No shared route: the planner takes over (not awaited: it imports this module), else a short note.
  import('./planner.js').catch(e => { console.log(e); $('empty').hidden = false; });
}
window.addEventListener('hashchange', () => fromHash());
// The skip link moves focus to the panel without touching the address (a route link lives there).
$('skip').onclick = e => { e.preventDefault(); $('panel').focus(); };

// Works offline once visited, and installs to the home screen (Share > Add to Home Screen on iPhone).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r && r.update()).catch(e => console.log('sw', e));
  // A new version took over: reload once so the page and its scripts match.
  let reloaded = !navigator.serviceWorker.controller; // first visit: nothing old to replace
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}
