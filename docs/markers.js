// Markers that are always on the map (Ryan, 12/17), as in the app: the start points (his F3 AOs, trail runs and
// other popular starts, plus any he saves on this phone), and water fountains and restrooms from the map data.
// Tapping a start point sends a 'waymark:point' event; the planner uses it as the start.
import * as maplibregl from './flyover/maplibre-gl.mjs';

const KIND_COLOR = { ao: '#FC4C02', trail: '#2E7D32', spot: '#0072B2', mine: '#7B1FA2' };
const OWN_KEY = 'waymark.points';

export function ownPoints() { try { return JSON.parse(localStorage.getItem(OWN_KEY) || '[]'); } catch { return []; } }
function saveOwn(list) { localStorage.setItem(OWN_KEY, JSON.stringify(list)); }

export function addOwnPoint(name, lon, lat) {
  const p = { id: 'mine-' + Date.now().toString(36), name, lat, lon, kind: 'mine' };
  saveOwn([...ownPoints(), p]); draw(); return p;
}
export function removeOwnPoint(id) { saveOwn(ownPoints().filter(p => p.id !== id)); draw(); }

let map = null, seed = [], shown = [], selected = null;

/** Every start point: his list, then the ones saved on this phone. */
export function allPoints() { return [...seed, ...ownPoints()]; }

/** Marks the chosen start point on the map (or none). */
export function selectPoint(id) {
  selected = id;
  for (const m of shown) m.getElement().classList.toggle('sel', m.getElement().dataset.id === id);
}

function pinEl(p) {
  const el = document.createElement('button');
  el.type = 'button'; el.className = 'spin'; el.setAttribute('aria-label', p.name); el.dataset.id = p.id;
  el.innerHTML = `<svg viewBox="0 0 24 24" width="28" height="28"><path fill="${KIND_COLOR[p.kind] || KIND_COLOR.ao}" stroke="#fff" stroke-width="1.2"
    d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg><span></span>`;
  el.querySelector('span').textContent = p.name;
  el.onclick = e => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('waymark:point', { detail: p })); };
  return el;
}

function draw() {
  if (!map) return;
  shown.forEach(m => m.remove());
  shown = [...seed, ...ownPoints()].map(p =>
    new maplibregl.Marker({ element: pinEl(p), anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map));
  labels();
  selectPoint(selected);
  window.dispatchEvent(new Event('waymark:points'));
}
function labels() { map.getContainer().classList.toggle('labels', map.getZoom() >= 11.5); }

function poiFeatures(text, features) {
  for (const line of text.split('\n')) {
    const [lat, lon, k] = line.split(',');
    if (k) features.push({ type: 'Feature', properties: { restroom: k.trim() === 't' }, geometry: { type: 'Point', coordinates: [+lon, +lat] } });
  }
}

async function pois() {
  const areas = await (await fetch('data/areas.json')).json().catch(() => []);
  const features = [];
  await Promise.all(areas.map(async a => {
    const res = await fetch(`data/${a.id}.poi?v=${encodeURIComponent(a.built || '')}`);
    if (res.ok) poiFeatures(await res.text(), features);
  }));
  // Areas built on the phone keep theirs in the 'waymark-areas' cache.
  let built = [];
  try { built = JSON.parse(localStorage.getItem('waymark.areas') || '[]'); } catch {}
  if (built.length && self.caches) {
    const c = await caches.open('waymark-areas');
    await Promise.all(built.map(async a => { const r = await c.match(`area/${a.id}.poi`); if (r) poiFeatures(await r.text(), features); }));
  }
  return { type: 'FeatureCollection', features };
}

export async function initMarkers(m) {
  map = m;
  map.on('zoom', labels);
  seed = await (await fetch('data/points.json')).json().catch(() => []);
  draw();
  const data = await pois().catch(() => null);
  if (!data) return;
  window.addEventListener('waymark:pois', e => {
    poiFeatures(e.detail || '', data.features);
    map.getSource('pois')?.setData(data);
  });
  const add = () => {
    if (map.getSource('pois')) return;
    map.addSource('pois', { type: 'geojson', data });
    map.addLayer({ id: 'pois', type: 'circle', source: 'pois', minzoom: 13, paint: {
      'circle-radius': 6, 'circle-color': ['case', ['get', 'restroom'], '#6D4C41', '#1E88E5'],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  };
  if (map.isStyleLoaded()) add(); else map.once('load', add);
  map.on('click', 'pois', e => {
    const f = e.features[0];
    new maplibregl.Popup({ closeButton: false }).setLngLat(f.geometry.coordinates)
      .setText(f.properties.restroom ? 'Restroom' : 'Water fountain').addTo(map);
  });
}
