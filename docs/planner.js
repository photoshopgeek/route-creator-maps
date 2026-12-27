// Waymark's planner for the web (Ryan, 12/17: "B", the iPhone version): the app's own route engine, compiled to
// JavaScript, plans loops, out-and-backs and cloverleafs right on the phone from the same map data as the app.
import * as maplibregl from './flyover/maplibre-gl.mjs';
import { map, showRoute, dist, decodeRoute, PETAL_COLORS as LOOP_COLORS } from './app.js';
import { ownPoints, addOwnPoint, removeOwnPoint, allPoints, selectPoint } from './markers.js';
import { initTour } from './tour.js';
import { icon } from './icons.js';
import { tally } from './stats.js';

const $ = id => document.getElementById(id);
const MILE = 1609.344;
const COLOR = '#AD0C02'; // F3 red by default (Ryan, 12/18)
const SHAPE_NAME = { LOOP: 'loop', OUT_AND_BACK: 'out & back', CLOVERLEAF: 'cloverleaf', OPEN: 'drawn route' };
const WAY_NAME = ['trail', 'path', 'quiet road', 'busy road'];
const WAY_COLOR = ['#2E7D32', '#0072B2', '#9E9E9E', '#D55E00'];
const HEADINGS = [['Any way', -1], ['North', 0], ['Northeast', 45], ['East', 90], ['Southeast', 135], ['South', 180],
  ['Southwest', 225], ['West', 270], ['Northwest', 315]];

// ---------- Settings, kept on this phone ----------

const saved = JSON.parse(localStorage.getItem('waymark.plan') || '{}');
const s = Object.assign({ miles: 5, shape: 'LOOP', loops: 3, surfaces: 2 | 4, heading: -1, hills: 'ANY', lit: false,
  busyOk: false, fit: 'CLOSE', lean: 'EITHER', start: null }, saved);
const keep = () => { localStorage.setItem('waymark.plan', JSON.stringify(s)); optsSum(); };
// What's set in the side panel's options, on the button that opens it, so nothing set there is out of sight.
function optsSum() {
  const el = document.getElementById('pOptsSum');
  if (!el) return;
  const on = [];
  if (s.heading >= 0) on.push(HEADINGS.find(([, v]) => v === s.heading)?.[0]);
  if (s.hills === 'FLAT') on.push('Flatter'); else if (s.hills === 'HILLY') on.push('Hillier');
  if (s.lit) on.push('Lit');
  if (s.busyOk) on.push('Busy roads OK');
  if (s.fit === 'EXACT') on.push('Exact distance'); else if (s.fit === 'LOOSE') on.push('Loose distance');
  if (s.lean === 'OVER') on.push('Rather longer'); else if (s.lean === 'UNDER') on.push('Rather shorter');
  el.textContent = on.filter(Boolean).join(' · ');
}

const seg = (id, values, cur) => `<div class="seg" id="${id}">${values.map(([label, v]) =>
  `<button type="button" data-v="${v}" aria-pressed="${String(v) === String(cur)}">${label}</button>`).join('')}</div>`;

$('planner').innerHTML = `
<div id="pForm">
  <h1>Plan a run</h1>
  <div class="row"><span>Start at</span><select id="pStartList" aria-label="Start points"></select></div>
  <p id="pWhere" class="hint"></p>
  <div id="pSaveRow" class="minirow"></div>
  <div class="row"><span id="pMilesLabel">Distance</span>
    <div class="stepper"><button type="button" data-d="-0.5" aria-label="Shorter">−</button>
      <input id="pMiles" inputmode="decimal" value="${s.miles}" aria-label="Miles"><span>mi</span>
      <button type="button" data-d="0.5" aria-label="Longer">+</button></div></div>
  ${seg('pShape', [['Loop', 'LOOP'], ['Out & back', 'OUT_AND_BACK'], ['Cloverleaf', 'CLOVERLEAF']], s.shape)}
  <div class="row" id="pLoopsRow"><span>Loops</span>${seg('pLoops', [['2', 2], ['3', 3], ['4', 4]], s.loops)}</div>
  <div class="label">Run on <small>(pick any)</small></div>
  <div class="chips checks" id="pSurf" role="group" aria-label="Run on">
    <button type="button" data-b="1">Trails</button><button type="button" data-b="2">Sidewalks</button><button type="button" data-b="4">Roads</button>
  </div>
  <button type="button" id="pOptsBtn" class="optsbtn"><span>More options</span><small id="pOptsSum"></small>${icon('tune')}</button>
  <div id="pMore" class="sidesec"><h2>Route options</h2>
    <div class="row"><label for="pHeading">Head</label><select id="pHeading">${HEADINGS.map(([l, v]) =>
      `<option value="${v}"${v === s.heading ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="row"><span>Hills</span>${seg('pHills', [['Any', 'ANY'], ['Flatter', 'FLAT'], ['Hillier', 'HILLY']], s.hills)}</div>
    <div class="row"><span>Distance</span>${seg('pFit', [['Exact', 'EXACT'], ['Close', 'CLOSE'], ['Loose', 'LOOSE']], s.fit)}</div>
    <div class="row"><span>Rather run</span>${seg('pLean', [['Either', 'EITHER'], ['Longer', 'OVER'], ['Shorter', 'UNDER']], s.lean)}</div>
    <p class="hint">How close routes keep to your distance, and which way they miss when they can't hit it.</p>
    <div id="pMustRow" hidden><p class="hint" id="pMustLabel"></p><div class="chips checks" id="pMust"></div></div>
    <label class="check"><input type="checkbox" id="pLit"${s.lit ? ' checked' : ''}> Lit streets (after dark)</label>
    <label class="check"><input type="checkbox" id="pBusy"${s.busyOk ? ' checked' : ''}> Busy roads OK</label>
    <div id="pRunsBox">
      <label class="check"><input type="checkbox" id="pMine"${s.mine !== false ? ' checked' : ''}> Prefer streets I’ve run</label>
      <p class="hint" id="pRunsInfo">Import your runs (a Strava archive zip, or GPX, TCX or FIT files) and routes lean toward the streets you run. They stay in this browser.</p>
      <div class="minirow"><button type="button" class="mini" id="pRunsAdd">Import my runs</button><button type="button" class="mini" id="pRunsShow" hidden>Show on map</button><button type="button" class="mini" id="pRunsClear" hidden>Remove</button></div>
      <input type="file" id="pRunsFile" multiple accept=".zip,.gpx,.tcx,.fit,.gz" hidden>
      <div id="pShareAsk" class="askbox" hidden>
        <b>Share these runs with the group?</b>
        <p class="hint">They join the group heatmap, so everyone’s routes lean toward streets the group runs. Only the lines go, plus the first name you type for the group list: no dates or times, and the first and last quarter mile of every run is cut off.</p>
        <input type="text" id="pShareName" class="nameinput" maxlength="30" placeholder="Your first name (optional)" autocomplete="given-name">
        <div class="minirow"><button type="button" class="mini on" id="pShareYes">Share with the group</button><button type="button" class="mini" id="pShareNo">Keep them to myself</button></div>
      </div>
      <p class="hint" id="pShared" hidden></p>
      <label class="check"><input type="checkbox" id="pGroup"${s.group !== false ? ' checked' : ''}> Use the group’s runs too</label>
      <details id="pPeople"><summary>Who’s in the group</summary><ul id="pPeopleList" class="people"><li class="hint">Loading…</li></ul></details>
    </div>
  </div>
  <button type="button" id="pGo" class="main wide">Make routes</button>
  <button type="button" id="pDraw" class="wide second">${icon('edit')} Draw your own</button>
  <p id="pStatus" class="hint" aria-live="polite"></p>
  <div id="pSavedBox" class="sidesec"><h2 id="pSavedTitle">Saved routes</h2><div id="pSaved" class="options"></div></div>
</div>
<div id="pResults" hidden>
  <div class="reshead"><button type="button" id="pBack">${icon('back')}Change</button><h1 id="pResTitle" class="restitle"></h1></div>
  <div id="pDrawBar" hidden>
    <p class="hint">Tap the map to add points. Each one joins the last along streets and trails. Drag a dot to move it, tap it to delete it.</p>
    <div class="row"><span>Finish</span>${seg('pFinish', [['Where I stop', 'OPEN'], ['Back to start', 'LOOP']], s.drawFinish || 'OPEN')}</div>
  </div>
  <div id="pOptions" class="options"></div>
  <div class="editbox"><p id="pResStatus" class="hint" aria-live="polite"></p><div id="pEditRow" class="minirow"></div></div>
  <div class="actbar" id="pActions"><button type="button" id="pSaveRoute" class="act main">${icon('save')}<span>Save</span></button><button type="button" id="pEdit" class="act">${icon('edit')}<span>Edit</span></button><button type="button" id="pShare" class="act">${icon('share')}<span>Share</span></button><button type="button" id="pRev" class="act">${icon('reverse')}<span>Reverse</span></button><button type="button" id="pDelRoute" class="act" hidden>${icon('delete')}<span>Delete</span></button></div>
</div>`;
$('planner').hidden = false;
// Options and saved routes live in the side panel (Ryan, 12/18: the bottom panel was too busy).
// Saved routes first, then map layers, then route options (Ryan, 12/18 cleanup).
$('side').insertBefore($('pSavedBox'), $('layers'));
$('sideBody').append($('pMore'));
// One icon action row under the stats, as in Google Maps (Ryan, 12/18): Save, Share, Reverse, then 3D, Turns, GPX, Garmin.
{
  const v = $('viewer'), row = $('pActions'), vrow = $('vActions');
  v.querySelector('.stats').after(row);
  $('fly').classList.remove('main');
  row.append(...vrow.children); vrow.remove();
  row.append($('pDelRoute'));
  row.after($('exportHint'));
  $('exportHint').after($('turns'));
  $('planOwn').hidden = true;
  $('name').hidden = true;
}
$('pOptsBtn').onclick = () => window.waymarkSide?.(true);
$('menu').hidden = false;
optsSum();
$('empty').hidden = true;
window.waymarkPlanner = true;

// ---------- The form ----------

function bindSeg(id, set) {
  $(id).onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    for (const x of $(id).children) x.setAttribute('aria-pressed', String(x === b));
    set(b.dataset.v); keep(); refresh();
  };
}
bindSeg('pShape', v => { s.shape = v; });
bindSeg('pLoops', v => { s.loops = Number(v); });
bindSeg('pHills', v => { s.hills = v; });
bindSeg('pFit', v => { s.fit = v; });
bindSeg('pLean', v => { s.lean = v; });
$('pSurf').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const bit = Number(b.dataset.b);
  if ((s.surfaces ^ bit) === 0) return; // keep at least one
  s.surfaces ^= bit; keep(); refresh();
};
$('pHeading').onchange = () => { s.heading = Number($('pHeading').value); keep(); };
$('pLit').onchange = () => { s.lit = $('pLit').checked; keep(); };
$('pBusy').onchange = () => { s.busyOk = $('pBusy').checked; keep(); };

// ---------- My runs (Ryan, 12/18): his own runs pull the routes toward streets he runs ----------
let lastGroup = 0;
function runsInfo(i) {
  const n = i.total || 0;
  const any = n || i.group || lastGroup;
  $('pRunsInfo').textContent = n ? `${n} run${n === 1 ? '' : 's'} imported${i.miles ? `, ${i.miles} mi of streets on this map` : ''}.` +
    (i.added != null ? ` (${i.added} new${i.skipped ? `, ${i.skipped} without GPS skipped` : ''})` : '')
    : 'Import your runs (a Strava archive zip, or GPX, TCX or FIT files) and routes lean toward the streets you run. They stay in this browser unless you share them.';
  if (i.group) $('pRunsInfo').textContent += ` The group adds ${i.group} run${i.group === 1 ? '' : 's'}.`;
  if (i.group != null) lastGroup = i.group;
  $('pRunsShow').hidden = $('pRunsClear').hidden = !n;
}
// A random id for his shared runs, kept in this browser, so sharing again replaces them and he can take them out.
const groupId = localStorage.getItem('waymark.groupId') || (() => {
  const id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).toLowerCase();
  localStorage.setItem('waymark.groupId', id); return id;
})();
const GROUP_URL = 'https://waymark.ryan-fidelity.workers.dev';
const groupName = () => localStorage.getItem('waymark.groupName') || '';
// Who has shared their runs (Ryan, 12/18: "a collapsible list of who has added their runs"), loaded when opened.
async function loadPeople() {
  const list = $('pPeopleList');
  try {
    const res = await fetch(`${GROUP_URL}/group/people?me=${encodeURIComponent(groupId)}`);
    if (!res.ok) throw new Error(res.status);
    const { people } = await res.json();
    $('pPeople').querySelector('summary').textContent = `Who’s in the group (${people.length})`;
    list.innerHTML = people.length ? people.map(p => `<li><b>${escapeHtml(p.name)}${p.me ? ' <small>(you)</small>' : ''}</b><span>${p.runs} run${p.runs === 1 ? '' : 's'} · ${p.miles} mi</span></li>`).join('')
      : '<li class="hint">No one has shared yet.</li>';
  } catch (e) { list.innerHTML = '<li class="hint">Couldn’t reach the group just now.</li>'; }
}
$('pPeople').ontoggle = () => { if ($('pPeople').open) loadPeople(); };
function escapeHtml(t) { return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
$('pShareName').value = groupName();

function sharedNote() {
  const on = localStorage.getItem('waymark.shared') === '1';
  $('pShared').hidden = !on;
  if (on) $('pShared').innerHTML = `Your runs are in the group heatmap${groupName() ? ` as <b>${escapeHtml(groupName())}</b>` : ''}. <button type="button" class="link" id="pRename">${groupName() ? 'Change name' : 'Add your name'}</button> · <button type="button" class="link" id="pUnshare">Take mine out</button>`;
  const rn = document.getElementById('pRename');
  if (rn) rn.onclick = () => {
    $('pShared').innerHTML = `<span class="minirow"><input type="text" id="pRenameBox" class="nameinput" maxlength="30" placeholder="Your first name" value="${escapeHtml(groupName())}"><button type="button" class="mini on" id="pRenameSave">Save</button></span>`;
    $('pRenameBox').focus();
    $('pRenameSave').onclick = async () => {
      const name = $('pRenameBox').value.trim();
      try {
        const res = await fetch(`${GROUP_URL}/group/name`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: groupId, name }) });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || res.status);
        localStorage.setItem('waymark.groupName', out.name); sharedNote();
        if ($('pPeople').open) loadPeople();
      } catch (e) { $('pShared').textContent = `Couldn’t change it: ${e.message}`; }
    };
  };
  const u = document.getElementById('pUnshare');
  if (u) u.onclick = async () => {
    try { await ask({ type: 'runs-share', groupId, remove: true }); localStorage.setItem('waymark.shared', '0'); sharedNote(); }
    catch (e) { $('pShared').textContent = `Couldn’t reach the group: ${e.message}`; }
  };
}
async function share() {
  $('pShareAsk').hidden = true;
  $('pShared').hidden = false; $('pShared').textContent = 'Sharing with the group…';
  try {
    localStorage.setItem('waymark.groupName', $('pShareName').value.trim());
    const r = (await ask({ type: 'runs-share', groupId, name: groupName() })).result;
    if ($('pPeople').open) loadPeople();
    localStorage.setItem('waymark.shared', '1'); sharedNote();
    $('pShared').insertAdjacentText('afterbegin', `Shared ${r.runs} runs (the group has ${r.people} ${r.people === 1 ? 'person' : 'people'}). `);
  } catch (e) { $('pShared').textContent = `Couldn’t share: ${e.message}. Try again from Import my runs.`; }
}
$('pShareYes').onclick = share;
$('pShareNo').onclick = () => { $('pShareAsk').hidden = true; };
$('pGroup').onchange = () => { s.group = $('pGroup').checked; keep(); runsPref(); };
sharedNote();
async function runsPref(refresh) { try { const i = (await ask({ type: "runs-pref", on: s.mine !== false, group: s.group !== false, groupId, refresh: !!refresh })).info; runsInfo(i); if (runsShown && i.miles) showRuns(true); } catch (e) { /* the engine will say on the next try */ } }
$('pMine').onchange = () => { s.mine = $('pMine').checked; keep(); runsPref(); };
$('pRunsAdd').onclick = () => $('pRunsFile').click();
$('pRunsFile').onchange = async () => {
  const files = [...$('pRunsFile').files]; $('pRunsFile').value = '';
  if (files.length) tally('import');
  if (!files.length) return;
  $('pRunsAdd').disabled = true; $('pRunsInfo').textContent = 'Reading your runs…';
  try {
    const info = (await ask({ type: 'runs-import', files }, t => { $('pRunsInfo').textContent = t; })).info;
    runsInfo(info); showRuns(true);
    // Asked on every import (Ryan, 12/18); a yes before re-sends the lot, so new runs join too.
    if (info.total) $('pShareAsk').hidden = false;
  }
  catch (e) { $('pRunsInfo').textContent = `Couldn’t read those: ${e.message}`; }
  finally { $('pRunsAdd').disabled = false; }
};
let runsShown = localStorage.getItem('waymark.runsShown') !== '0'; // shown unless he turned it off (Ryan, 12/18)
const RUN_LAYERS = ['myruns-glow', 'myruns-halo', 'myruns'];
// His runs as a bold heatmap (Ryan, 12/18: "more prominent"): wider as you zoom in, hotter where he runs most.
async function showRuns(on) {
  runsShown = on; localStorage.setItem('waymark.runsShown', on ? '1' : '0');
  $('pRunsShow').textContent = on ? 'Hide on map' : 'Show on map';
  const chip = document.getElementById('runsChip'); if (chip) chip.setAttribute('aria-pressed', String(on));
  const box = document.getElementById('layHeat'); if (box) box.checked = on;
  document.getElementById('tileHeat')?.setAttribute('aria-pressed', String(on));
  for (const id of RUN_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource('myruns')) map.removeSource('myruns');
  if (!on) return;
  const { lines } = await ask({ type: 'runs-lines' });
  for (const id of RUN_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource('myruns')) map.removeSource('myruns');
  if (!lines.length) { if (!/make a route here/.test($('pRunsInfo').textContent)) $('pRunsInfo').textContent += ' None of them are on the map loaded now: make a route here first.'; return; }
  // Brightness is relative to his own runs, as on Strava: the busiest 5% of his streets glow white-hot, and the rest
  // are scaled on a log curve below them so a few favourites (100+ runs) don't wash everything else out to dim red.
  const ns = lines.map(l => l[0]).sort((a, b) => a - b);
  const top = Math.max(3, ns[Math.floor(ns.length * 0.95)] || 3);
  $('pRunsInfo').textContent = $('pRunsInfo').textContent.replace(/ None of them are on the map.*$/, '');
  const draw = () => {
  if (!runsShown || map.getSource('myruns')) return;
  map.addSource('myruns', { type: 'geojson', data: { type: 'FeatureCollection', features: lines.map(([n, c]) => {
    const coords = []; for (let i = 0; i < c.length; i += 2) coords.push([c[i], c[i + 1]]);
    return { type: 'Feature', properties: { n, t: Math.min(1, Math.log(n + 1) / Math.log(top + 1)) }, geometry: { type: 'LineString', coordinates: coords } };
  }) } });
  const before = map.getLayer('route-casing') ? 'route-casing' : undefined;
  const w = k => ['interpolate', ['linear'], ['zoom'], 11, ['*', k, ['interpolate', ['linear'], ['get', 't'], 0, 1.5, 1, 3.5]],
    16, ['*', k, ['interpolate', ['linear'], ['get', 't'], 0, 3, 1, 6.5]]];
  const lay = { 'line-cap': 'round', 'line-join': 'round' };
  // Purple, so it never looks like the route's orange (Ryan, 12/18: "a tad more than the original"): a light
  // lavender line for a street run once; the more runs, the wider and deeper violet, with a soft glow on favourites.
  const heat = ['interpolate', ['linear'], ['get', 't'], 0.2, '#b9a7fb', 0.5, '#9d7df7', 0.8, '#7c4ddb', 1, '#6a35c9'];
  map.addLayer({ id: 'myruns-glow', type: 'line', source: 'myruns', layout: lay, paint: {
    'line-color': heat, 'line-width': w(3), 'line-blur': ['interpolate', ['linear'], ['zoom'], 11, 4, 16, 10],
    'line-opacity': ['*', heatAlpha(), ['interpolate', ['linear'], ['get', 't'], 0.5, 0, 1, 0.3]] } }, before);
  map.addLayer({ id: 'myruns-halo', type: 'line', source: 'myruns', layout: lay, paint: {
    'line-color': '#fff', 'line-width': ['+', w(1), 1.5], 'line-opacity': ['*', heatAlpha(), 0.5] } }, before);
  map.addLayer({ id: 'myruns', type: 'line', source: 'myruns', layout: lay, paint: {
    'line-color': heat, 'line-width': w(1), 'line-opacity': ['*', heatAlpha(), ['interpolate', ['linear'], ['get', 't'], 0.2, 0.85, 1, 1]] } }, before);
  };
  try { draw(); } catch (e) { map.once('load', draw); } // the map's style may still be loading
}
$('pRunsShow').onclick = () => showRuns(!runsShown);
$('layHeat').checked = runsShown; $('tileHeat').setAttribute('aria-pressed', String(runsShown));
// How see-through the heatmap is (Ryan, 12/18: "maybe some transparency"), kept in this browser.
function heatAlpha() { return +(localStorage.getItem('waymark.heatAlpha') || 0.7); }
$('layAlpha').value = Math.round(heatAlpha() * 100);
$('layAlpha').onchange = () => {
  localStorage.setItem('waymark.heatAlpha', String($('layAlpha').value / 100));
  if (runsShown && map.getSource('myruns')) showRuns(true);
};
$('layHeat').onchange = () => showRuns($('layHeat').checked);
$('pRunsClear').onclick = async () => {
  if (!confirm('Remove your imported runs from this browser?')) return;
  await ask({ type: 'runs-clear' }); showRuns(false); runsInfo({ total: 0 });
};
setTimeout(runsPref); // once the worker below is set up
$('pMust').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  s.mustRun = s.mustRun === b.dataset.spec ? '' : b.dataset.spec; keep(); showMust();
};
// A start's hills to take in on Hillier loops (Ryan, 12/17: Elaine from Paradise Cove, three from Westlake Hills).
function mustOptions() {
  const p = s.startName && allPoints().find(x => x.id === s.startId);
  return p && p.musts && s.hills === 'HILLY' && s.shape === 'LOOP' ? p.musts : null;
}
function showMust() {
  const musts = mustOptions();
  $('pMustRow').hidden = !musts;
  if (!musts) return;
  const pick = mustStreet();
  $('pMustLabel').textContent = pick ? `Every loop runs up or down ${pick.street}.` : 'Include a hill? Every loop then runs up or down it.';
  $('pMust').innerHTML = musts.map(m => `<button type="button" aria-pressed="${m === pick}" data-spec="${m.spec}"></button>`).join('');
  [...$('pMust').children].forEach((b, i) => { b.textContent = musts[i].label; });
}
// The hill picked for this start, or null.
function mustStreet() { return (mustOptions() || []).find(m => m.spec === s.mustRun) || null; }
$('pMiles').onchange = () => {
  const v = parseFloat($('pMiles').value);
  if (v > 0) s.miles = Math.min(30, Math.max(0.5, v));
  $('pMiles').value = s.miles; keep();
};
document.querySelectorAll('.stepper button').forEach(b => b.onclick = () => {
  s.miles = Math.min(30, Math.max(0.5, Math.round((s.miles + Number(b.dataset.d)) * 2) / 2));
  $('pMiles').value = s.miles; keep();
});

function refresh() {
  const clover = s.shape === 'CLOVERLEAF';
  $('pLoopsRow').hidden = !clover;
  $('pMilesLabel').textContent = clover ? 'Each loop' : 'Distance';
  showMust();
  // Toggle buttons: aria-pressed alone (a role of checkbox doesn't allow it, so screen readers misread them).
  for (const b of $('pSurf').children) b.setAttribute('aria-pressed', String((s.surfaces & Number(b.dataset.b)) !== 0));
  $('pWhere').innerHTML = s.start
    ? 'Starting at the red pin. Drag it, or tap the map to move it.'
    : 'Tap the map where you’ll start, or <button type="button" id="pLocate" class="link">use my location</button>.';
  const loc = $('pLocate');
  if (loc) loc.onclick = locate;
  if (s.startName) $('pWhere').innerHTML = `<span class="picked">✓ Starting at <b></b></span> Tap the map or another pin to move it.`;
  if (s.startName) $('pWhere').querySelector('b').textContent = s.startName;
  selectPoint(s.startName ? s.startId : null);
  fillStartList();
  // Save this start as a pin of your own, kept on this phone, or take one of yours off.
  const own = s.start && ownPoints().find(p => p.lon === s.start[0] && p.lat === s.start[1]);
  $('pSaveRow').innerHTML = !s.start ? '' : own
    ? '<button type="button" class="mini" id="pUnsave">Remove this start point</button>'
    : s.startName ? '' : '<button type="button" class="mini" id="pSave">＋ Save this start point</button>';
  if ($('pSave')) $('pSave').onclick = () => {
    const n = (prompt('Name this start point', '') || '').trim();
    if (!n) return;
    const p = addOwnPoint(n, s.start[0], s.start[1]); s.startName = n; s.startId = p.id; pin.remove(); keep(); refresh();
  };
  if ($('pUnsave')) $('pUnsave').onclick = () => { removeOwnPoint(own.id); s.startName = null; s.startId = null; pin.setLngLat(s.start).addTo(map); keep(); refresh(); };
}

window.addEventListener('waymark:point', e => {
  if ($('pForm').hidden) return;
  const p = e.detail;
  pickPoint(p);
});
function pickPoint(p, fly = false) {
  s.start = [p.lon, p.lat]; s.startName = p.name; s.startId = p.id; keep();
  pin.remove(); refresh();
  if (fly) map.flyTo({ center: s.start, zoom: Math.max(map.getZoom(), 13) });
}

// The start points as a list, grouped like the app's.
const GROUPS = [['ao', 'AOs'], ['trail', 'Trail runs'], ['spot', 'Other popular places'], ['mine', 'Your start points']];
function fillStartList() {
  const pts = allPoints(), el = $('pStartList');
  const esc = t => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  el.innerHTML = `<option value="">${s.startName ? 'Other spot' : 'Choose…'}</option>` + GROUPS.map(([k, label]) => {
    const g = pts.filter(p => (p.kind || 'ao') === k);
    return g.length ? `<optgroup label="${label}">${g.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  el.value = s.startName && pts.some(p => p.id === s.startId) ? s.startId : '';
}
window.addEventListener('waymark:points', () => { fillStartList(); showMust(); selectPoint(s.startName ? s.startId : null); });

// ---------- The start ----------

const pin = new maplibregl.Marker({ color: '#AD0C02', draggable: true });
pin.on('dragend', () => { const p = pin.getLngLat(); setStart([p.lng, p.lat], false); });
function setStart(c, move = true) {
  s.start = c; s.startName = null; s.startId = null; keep();
  if (move) pin.setLngLat(c).addTo(map);
  refresh();
}
if (s.start) { if (!s.startName) pin.setLngLat(s.start).addTo(map); map.jumpTo({ center: s.start, zoom: 13 }); }
map.on('click', e => {
  // A tap on a dot (or its Delete button) reaches the map too: the dot handles it.
  if (e.originalEvent?.target?.closest?.('.maplibregl-marker.handle, .maplibregl-popup')) return;
  if (erasing && !$('pResults').hidden) { eraseAt(e); return; }
  if (!$('pForm').hidden) setStart([e.lngLat.lng, e.lngLat.lat]);
  else if (drawing && !openSaved) edit([...(routes[chosen]?.wp || []), [e.lngLat.lng, e.lngLat.lat]]);
  else if (canAdd()) {
    if (picked != null) { picked = null; editRow(); return; } // a tap off the dot just lets go of it
    const r = 14, q = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['route-line'] });
    if (q.length) addPoint(e.lngLat, true);
  }
});
// Long-press (or right-click) anywhere: the route goes out through that spot.
map.on('contextmenu', e => { if (canAdd()) { e.preventDefault?.(); addPoint(e.lngLat, false); } });

// The eraser: tap a stretch of the line (a spur, a detour) and the point that pulls the route there goes.
let erasing = false;
async function eraseAt(e) {
  if (editing) return;
  const q = 18, hit = map.queryRenderedFeatures([[e.point.x - q, e.point.y - q], [e.point.x + q, e.point.y + q]], { layers: ['route-line'] });
  if (!hit.length) { $('pResStatus').textContent = 'Tap right on the line you want gone.'; return; }
  const P = [e.lngLat.lng, e.lngLat.lat], undoAt = undoStack.length;
  // Take away the nearest point, then the next, until the line no longer runs there (a detour can hang on two).
  for (let n = 0; n < 4; n++) {
    const r = routes[chosen]; if (!r || !r.wp || !r.wp.length) break;
    const { bj, bd } = nearestOnLine(r, P);
    if (n > 0 && bd > 25) break;
    const idx = wpIndexes(r), [sLon, sLat] = r.coords[0];
    let k = -1, kd = Infinity;
    idx.forEach((v, i) => {
      const w = r.wp[i];
      if (r.petals.length && Math.abs(w[0] - sLon) < 0.0005 && Math.abs(w[1] - sLat) < 0.0004) return; // a cloverleaf's start points stay
      const d = Math.abs(v - bj); if (d < kd) { kd = d; k = i; }
    });
    const min = r.shape === 'LOOP' && !drawing ? 2 : 1;
    if (k < 0 || r.wp.length <= min) { if (n === 0) $('pResStatus').textContent = 'Nothing left to erase there.'; break; }
    // A spur keeps a dot at its tip as well as the point that made it: take both (anything within 150 m).
    const gone = new Set(r.wp.map((w, i) => i).filter(i => i === k || (dist(r.wp[i], r.wp[k]) < 150 &&
      !(r.petals.length && Math.abs(r.wp[i][0] - sLon) < 0.0005 && Math.abs(r.wp[i][1] - sLat) < 0.0004))));
    if (r.wp.length - gone.size < min) gone.clear(), gone.add(k);
    const before = routes;
    await edit(r.wp.filter((_, i) => !gone.has(i)));
    if (routes === before) break; // the redraw failed
  }
  // One Undo puts the whole erase back.
  if (undoStack.length > undoAt + 1) undoStack.splice(undoAt + 1);
  editRow();
}

/** The nearest spot on the route's line to P: the segment it's on (bj), the spot (bp) and how far (bd, metres). */
function nearestOnLine(r, P) {
  const kx = Math.cos(P[1] * Math.PI / 180);
  let bj = 0, bd = Infinity, bp = P;
  for (let i = 0; i + 1 < r.coords.length; i++) {
    const [ax, ay] = r.coords[i], [bx, by] = r.coords[i + 1];
    const dx = (bx - ax) * kx, dy = by - ay, L = dx * dx + dy * dy;
    let t = L ? (((P[0] - ax) * kx) * dx + (P[1] - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    const c = [ax + (bx - ax) * t, ay + (by - ay) * t], d = dist(c, P);
    if (d < bd) { bd = d; bj = i; bp = c; }
  }
  return { bj, bp, bd };
}

function canAdd() {
  const r = routes[chosen];
  return editMode && !drawing && !openSaved && $('pForm').hidden && !$('pResults').hidden && r && r.wp && r.wp.length > 0 && !editing;
}

/** Where along the route each waypoint sits (index into coords), in order. */
function wpIndexes(r) {
  const out = []; let from = 0;
  for (const w of r.wp) {
    let best = from, bd = Infinity;
    for (let i = from; i < r.coords.length; i++) { const d = dist(w, r.coords[i]); if (d < bd) { bd = d; best = i; } }
    out.push(best); from = best;
  }
  return out;
}

/** Add a point at ll: on the line it becomes a dot right there (the route stays the same until it's dragged);
 *  off it, the route detours through it from wherever adds the least distance (as in the app). */
function addPoint(ll, onLine) {
  const r = routes[chosen], P = [ll.lng, ll.lat], wp = r.wp.map(x => x.slice());
  const clover = r.petals && r.petals.length > 0;
  let at, pt = P;
  const { bj, bp, bd } = nearestOnLine(r, P);
  if (onLine || clover) {
    if (clover && !onLine && bd > 150) { $('pResStatus').textContent = 'On a cloverleaf, tap the loop’s line to add a point.'; return; }
    const idx = wpIndexes(r);
    at = idx.filter(k => k <= bj).length;
    // A point of the line itself (a street corner or bend the route already runs through), so the route
    // stays the same; a spot mid-block can snap to a side street.
    const c = dist(r.coords[bj], bp) <= dist(r.coords[bj + 1], bp) ? bj : bj + 1;
    if (onLine) { pt = r.coords[c].slice(); at = idx.filter(k => k <= c).length; } else pt = P;
  } else {
    const start = r.coords[0], closed = r.shape !== 'OPEN';
    let best = 0, cost = Infinity;
    for (let i = 0; i <= wp.length; i++) {
      const a = i === 0 ? start : wp[i - 1], b = i === wp.length ? (closed ? start : null) : wp[i];
      const c = b ? dist(a, P) + dist(P, b) - dist(a, b) : dist(a, P);
      if (c < cost) { cost = c; best = i; }
    }
    at = best;
  }
  wp.splice(at, 0, pt);
  // A dot on the line shouldn't change the route; if the map data pulls it somewhere odd, don't keep that.
  edit(wp, null, onLine ? r.meters + 300 : null);
}

function locate() {
  if (!navigator.geolocation) { status('This browser can’t share your location. Tap the map instead.'); return; }
  status('Finding you…');
  navigator.geolocation.getCurrentPosition(p => {
    const c = [p.coords.longitude, p.coords.latitude];
    setStart(c); map.flyTo({ center: c, zoom: 14 }); status('');
  }, () => status('Couldn’t get your location. Tap the map where you’ll start.'), { enableHighAccuracy: true, timeout: 15000 });
}

const status = t => { $('pStatus').textContent = t; };

// ---------- The engine, in a worker ----------

const worker = new Worker(new URL('./planner-worker.js', import.meta.url), { type: 'module' });
// If the planner's worker can't start (a broken update, an old browser), say so instead of waiting forever.
let workerDead = null;
worker.addEventListener('error', e => {
  e.preventDefault();
  workerDead = new Error('the route planner didn’t start. Reload the page, or try again in a minute');
  for (const w of waiting.values()) w.reject(workerDead);
  waiting.clear();
});
let req = 0;
const waiting = new Map();
worker.onmessage = ({ data }) => {
  const w = waiting.get(data.req); if (!w) return;
  if ('progress' in data) { w.progress?.(data.progress); return; }
  waiting.delete(data.req);
  data.error ? w.reject(new Error(data.error)) : w.resolve(data);
};
function ask(msg, progress) {
  if (workerDead) return Promise.reject(workerDead);
  return new Promise((resolve, reject) => { const id = ++req; waiting.set(id, { resolve, reject, progress }); worker.postMessage({ ...msg, req: id }); });
}

let areas = null;
// Areas built on the phone from OpenStreetMap for starts outside the published maps (Ryan, 12/17), newest first.
const BUILT_KEY = 'waymark.areas';
const MARGIN = 0.05; // about 3 miles: a start this close to a built area's edge gets a new area around it
const KEEP_BUILT = 8;
function builtAreas() { try { return JSON.parse(localStorage.getItem(BUILT_KEY) || '[]'); } catch { return []; } }
function saveBuilt(list) { localStorage.setItem(BUILT_KEY, JSON.stringify(list)); }

async function areaFor([lon, lat]) {
  areas ??= await (await fetch('data/areas.json', { cache: 'no-cache' })).json().catch(() => []);
  const inside = areas.filter(a => lon >= a.west && lon <= a.east && lat >= a.south && lat <= a.north);
  inside.sort((a, b) => (a.east - a.west) * (a.north - a.south) - (b.east - b.west) * (b.north - b.south));
  if (inside[0]) return inside[0];
  return builtAreas().find(a => lon >= a.west + MARGIN && lon <= a.east - MARGIN && lat >= a.south + MARGIN && lat <= a.north - MARGIN)
    || { id: `around-${lat.toFixed(3)}-${lon.toFixed(3)}`, name: s.startName ? `around ${s.startName}` : 'around your start',
      built: 'device', lat, lon, fresh: true };
}
// ---------- Planning ----------

let routes = [], chosen = 0, lastArgs = null, drawing = false, undoStack = [], picked = null, handles = [];
// The cloverleaf loop whose points are shown for editing (Ryan, 12/17: "select a particular route below and it show edit points").
let editLoop = null;
// Edit mode (Ryan, 12/19): the dots show, drag and take taps only after Edit is tapped, and then the panel goes away
// and a small bar holds the tools, so on a small phone the map pans without grabbing a dot.
let editMode = false;
const editHome = { parent: null, next: null };
let editBefore = null; // the routes as they were when Edit was tapped, for Cancel
let editLast = null; // miles and climb after the last change, for the overlay's "this change" line
const FT = 3.28084;
/** Miles and climb (m) of route [r], or of loop [k] of a cloverleaf. */
function routeStats(r, k = null) {
  let mi = r.meters / MILE, climb = r.climb ?? null;
  if (k != null && r.petals.length) {
    const st = [0, ...r.petals], a = st[k], b = st[k + 1] ?? r.coords.length - 1;
    let m = 0; for (let i = a + 1; i <= b; i++) m += distM(r.coords[i - 1], r.coords[i]);
    mi = m / MILE;
    if (r.he && r.ha) { climb = 0; for (let i = r.ha[a] + 1; i <= r.ha[b]; i++) climb += Math.max(0, r.he[i] - r.he[i - 1]); }
  }
  return { mi, climb };
}
function distM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  return R * Math.hypot((b[0] - a[0]) * rad * Math.cos((a[1] + b[1]) / 2 * rad), (b[1] - a[1]) * rad);
}
/** The overlay over the map in edit mode (Ryan, 12/27): miles and climb now, and what the last change did. */
function editStats() {
  const box = $('editStats'), r = routes[chosen];
  if (!editMode || !r) { box.hidden = true; return; }
  const clover = r.petals.length > 0, k = clover ? (editLoop ?? 0) : null;
  const now = routeStats(r, k), total = clover ? routeStats(r) : null;
  const ft = m => m == null ? '–' : Math.round(m * FT).toLocaleString();
  const sign = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d);
  let change = 'Each change you make shows here.';
  if (editLast && editLast.key === k && (Math.abs(now.mi - editLast.mi) > 0.004 || (now.climb != null && editLast.climb != null && Math.abs(now.climb - editLast.climb) > 0.3))) {
    const dc = now.climb != null && editLast.climb != null ? Math.round((now.climb - editLast.climb) * FT) : null;
    change = `Last change: <b>${sign(now.mi - editLast.mi, 2)} mi</b>${dc == null ? '' : ` · ${sign(dc, 0)} ft climb`}`;
  } else if (editLast && editLast.key === k && editLast.change) change = editLast.change;
  box.innerHTML = `<div class="es-main"><b>${clover ? `Loop ${k + 1} · ` : ''}${now.mi.toFixed(2)} mi</b><span>↑ ${ft(now.climb)} ft</span></div>` +
    (clover ? `<div class="es-sub">Whole run ${total.mi.toFixed(2)} mi · ↑ ${ft(total.climb)} ft</div>` : '') +
    `<div class="es-sub">${change}</div>`;
  box.hidden = false;
  editLast = { ...now, key: k, change };
}
function enterEdit(k) {
  const r = routes[chosen]; if (!r || drawing || openSaved) return;
  tally('edit');
  editMode = true; picked = null; erasing = false;
  editBefore = { routes, chosen, undo: undoStack.length };
  editLast = null;
  if (r.petals.length) editLoop = k ?? editLoop ?? 0;
  const box = document.querySelector('.editbox');
  if (!editHome.parent) { editHome.parent = box.parentNode; editHome.next = box.nextSibling; }
  $('editSlot').append(box);
  document.body.classList.add('editmode'); $('editBar').hidden = false;
  $('pResStatus').textContent = '';
  showResults();
  fitEditing();
  $('editDone').focus();
}
/** Bring the route, or the loop being edited, into view above the edit bar (design check, 12/19). */
function fitEditing() {
  const r = routes[chosen]; if (!r) return;
  let c = r.coords;
  if (r.petals.length && editLoop != null) { const st = [0, ...r.petals]; c = c.slice(st[editLoop], (st[editLoop + 1] ?? c.length - 1) + 1); }
  const b = new maplibregl.LngLatBounds(c[0], c[0]); c.forEach(x => b.extend(x));
  map.resize(); // the panel just went away: fit to the full-height map, not the old one
  const wide = matchMedia('(min-width: 900px)').matches, bar = $('editBar').offsetHeight || 140;
  map.fitBounds(b, { padding: wide ? { top: 80, bottom: 40, left: 40, right: 530 } : { top: 80, bottom: bar + 24, left: 30, right: 70 }, duration: 300, maxZoom: 16 });
}
/** Cancel: put the route back as it was before Edit, in the engine too. */
function cancelEdit() {
  if (!editBefore) { exitEdit(); return; }
  routes = editBefore.routes; chosen = editBefore.chosen; undoStack.splice(editBefore.undo);
  const r = routes[chosen];
  if (r && r.wp && r.wp.length) ask({ type: 'reroute', index: chosen, lat: s.start[1], lon: s.start[0],
    points: JSON.stringify(r.wp), shape: r.shape, surfaces: s.surfaces, lit: s.lit, busyOk: s.busyOk });
  exitEdit();
}
function exitEdit(redraw = true) {
  if (!editMode) return;
  editMode = false; erasing = false; picked = null; editLoop = null; editBefore = null; editLast = null;
  document.body.classList.remove('editmode'); $('editBar').hidden = true; $('editStats').hidden = true;
  editHome.parent.insertBefore(document.querySelector('.editbox'), editHome.next);
  $('pResStatus').textContent = '';
  if (redraw && !$('pResults').hidden) { showResults(); $('pEdit').focus(); } else clearHandles();
}
function loopChips() {
  const r = routes[chosen], el = $('editLoops');
  if (!editMode || !r || !r.petals.length) { el.innerHTML = ''; return; }
  el.innerHTML = [0, ...r.petals].map((_, k) => `<button type="button" data-k="${k}" aria-pressed="${k === editLoop}">` +
    `<i style="background:${LOOP_COLORS[k % LOOP_COLORS.length]}"></i>Loop ${k + 1}</button>`).join('');
  el.onclick = e => { const b = e.target.closest('button'); if (!b) return; editLoop = Number(b.dataset.k); picked = null; $('pResStatus').textContent = ''; showResults(); fitEditing(); };
}
$('pEdit').onclick = () => enterEdit();
$('editDone').onclick = () => exitEdit();
$('editCancel').onclick = () => cancelEdit();
addEventListener('keydown', e => { if (e.key === 'Escape' && editMode && $('exportSheet').hidden) exitEdit(); });

async function startArea() {
  if (!s.start) { status('First tap the map where you’ll start.'); return null; }
  return areaFor(s.start).catch(e => { status(`Something went wrong: ${e.message}`); return null; });
}
async function loadArea(area) {
  if (area.built === 'device') {
    if (!area.fresh) {
      try { await ask({ type: 'load', area }); return; }
      catch (e) { if (e.message !== 'missing') throw e; saveBuilt(builtAreas().filter(a => a.id !== area.id)); }
    }
    status(`Getting the streets and trails ${area.name} (about 8 miles each way, only the first time)…`);
    const r = await ask({ type: 'build', id: area.id, lat: area.lat, lon: area.lon }, p => {
      if (p.step === 'download') status(`Downloading the streets and trails ${area.name}${p.of ? ` (${p.part} of ${p.of} parts)` : ''}: ${p.mb.toFixed(1)} MB…`);
      else if (p.step === 'build') status('Building the map for routes…');
      else if (p.step === 'hills') status(`Adding the hills: ${Math.round(p.share * 100)}%`);
    });
    const made = { id: area.id, name: area.name, built: 'device', lat: area.lat, lon: area.lon,
      south: r.area.south, west: r.area.west, north: r.area.north, east: r.area.east, made: new Date().toISOString().slice(0, 10) };
    const list = [made, ...builtAreas().filter(a => a.id !== area.id)];
    for (const old of list.splice(KEEP_BUILT)) ask({ type: 'drop', id: old.id }).catch(() => {});
    saveBuilt(list);
    window.dispatchEvent(new CustomEvent('waymark:pois', { detail: r.area.pois }));
    return;
  }
  status(`Getting the map for ${area.name}…`);
  const v = encodeURIComponent(area.built || '');
  await ask({ type: 'load', area: { id: area.id, graph: `data/${area.id}.graph.gz?v=${v}`, elev: `data/${area.id}.elev.gz?v=${v}` } },
    p => status(`Downloading the map for ${area.name}: ${Math.round(p * 100)}% (only the first time)`));
}

$('pGo').onclick = async () => {
  tally(s.shape === 'CLOVERLEAF' ? 'clover' : 'plan');
  const area = await startArea();
  if (!area) return;
  exitEdit(false); drawing = false; undoStack = []; erasing = false;
  $('pGo').disabled = true;
  try {
    await loadArea(area);
    status('Planning routes…');
    const clover = s.shape === 'CLOVERLEAF';
    lastArgs = { lat: s.start[1], lon: s.start[0], miles: s.miles, shape: s.shape, surfaces: s.surfaces,
      count: clover ? 1 : 3, heading: s.heading, lit: s.lit, busyOk: s.busyOk, hills: s.hills, loops: clover ? s.loops : 1, fit: s.fit, lean: s.lean,
      mustRun: mustStreet() ? mustStreet().spec : '' };
    const r = await ask({ type: 'plan', args: lastArgs });
    if (!r.routes.length && lastArgs.mustRun) { status(`No loop of that distance takes in ${mustStreet().street} from here. Try a longer run.`); return; }
    if (!r.routes.length) { status('No route came out of that start. Try moving the pin onto a street or trail, or another distance.'); return; }
    status('');
    routes = r.routes; chosen = 0; editLoop = null;
    $('panel').scrollTop = 0; // open on the title, stats and actions, not part way down
    showResults();
  } catch (e) {
    console.log(e);
    status(`Something went wrong: ${e.message}`);
  } finally { $('pGo').disabled = false; }
};

$('pBack').onclick = () => {
  exitEdit(false); openSaved = null; drawing = false; clearHandles();
  $('pResults').hidden = true; $('pForm').hidden = false; $('viewer').hidden = true;
  for (const id of ['route-casing', 'route-line', 'miles-dot', 'miles-label', 'start-dot']) if (map.getLayer(id)) map.removeLayer(id); $('legend').hidden = true;
  if (!s.startName) pin.addTo(map); refresh();
};

function name(r) {
  const mi = (r.meters / MILE).toFixed(1);
  return r.shape === 'CLOVERLEAF' || r.petals.length ? `${mi} mi cloverleaf` : `${mi} mi ${SHAPE_NAME[r.shape] || 'route'}`;
}

function waysBar(r) {
  const total = r.ways.reduce((a, b) => a + b, 0) || 1;
  return `<span class="bar">${r.ways.map((m, i) => m > 0 ? `<i style="width:${(100 * m / total).toFixed(1)}%;background:${WAY_COLOR[i]}" title="${WAY_NAME[i]}"></i>` : '').join('')}</span>` +
    `<small>${r.ways.map((m, i) => m >= 160 ? `${(m / MILE).toFixed(1)} ${WAY_NAME[i]}` : '').filter(Boolean).join(' · ')}</small>`;
}

let runsDrawnFor = 0;
function showResults() {
  // The map's streets are loaded now, so his runs can be drawn on them (once per load).
  if (runsShown && runsDrawnFor !== lastArgs) { runsDrawnFor = lastArgs; showRuns(true); }
  openSaved = null; $('pResStatus').textContent = ''; $('pRev').hidden = false; $('pSaveRoute').hidden = false; $('pDelRoute').hidden = true;
  $('pForm').hidden = true; $('pResults').hidden = false;
  pin.remove();
  const clover = routes.length === 1 && routes[0].petals.length > 0;
  $('pDrawBar').hidden = !drawing;
  $('pResTitle').textContent = drawing ? 'Draw your own' : clover ? 'Your cloverleaf' : `${routes.length} route${routes.length > 1 ? 's' : ''} to pick from`;
  // A compact row of options (Ryan, 12/18: "Both"), with the picked one's way-type bar under it, so the route's
  // miles, climb and chart come up without scrolling on a phone.
  $('pOptions').innerHTML = clover || drawing ? '' : `<div class="optrow">${routes.map((r, i) => {
    const mi = (r.meters / MILE).toFixed(2);
    return `<button type="button" class="option" data-i="${i}" aria-pressed="${i === chosen}" title="Option ${i + 1}"><b>${i + 1}</b> · ${mi} mi</button>`;
  }).join('')}</div>${routes[chosen] && routes.length ? `<div class="optways">${waysBar(routes[chosen])}</div>` : ''}`;
  $('pOptions').onclick = e => { const b = e.target.closest('.option'); if (b) { chosen = Number(b.dataset.i); showResults(); } };
  const r = routes[chosen];
  editRow();
  if (!r) { // drawing, nothing yet
    $('viewer').hidden = true; clearHandles();
    for (const id of ['route-casing', 'route-line', 'miles-dot', 'miles-label', 'start-dot']) if (map.getLayer(id)) map.removeLayer(id); $('legend').hidden = true;
    for (const x of ['pRev', 'pSaveRoute', 'pShare', 'pEdit']) $(x).hidden = true;
    return;
  }
  $('pShare').hidden = false;
  const keepView = drawing || undoStack.length > 0;
  const view = keepView ? { center: map.getCenter(), zoom: map.getZoom() } : null;
  showRoute({ name: name(r), color: COLOR, shape: r.shape, coords: r.coords, ele: r.ele, he: r.he, ha: r.ha, climb: r.climb, turns: r.turns, petals: r.petals, way: r.way });
  if (view) map.jumpTo(view); // editing: don't jump the map around under his finger
  if (clover) addNewLoopButtons();
  $('pEdit').hidden = drawing;
  if (drawing || editMode) drawHandles(r); else clearHandles();
  loopChips();
  $('editTitle').textContent = clover ? `Edit loop ${(editLoop ?? 0) + 1}` : 'Edit route';
  editStats();
  if (erasing) $('pResStatus').textContent = 'Eraser on: tap a stretch you don’t want. Tap Eraser again when done.';
  else if (!editMode && !drawing) { if (!$('pResStatus').textContent) $('pResStatus').textContent = clover ? 'Tap Edit, or a loop’s pencil, to reshape a loop.' : 'Tap Edit to move, add or delete points.'; }
  else if (!drawing && !$('pResStatus').textContent) $('pResStatus').textContent = 'Drag a dot to move it. Tap the line to add one.';
}

// ---------- Moving, deleting and adding points (as in the app) ----------

function clearHandles() { handles.forEach(h => h && h.remove()); handles = []; picked = null; if (dotPopup) { dotPopup.remove(); dotPopup = null; } mileMarkers(true); }
/** Mile markers hide while the edit dots are up, so the two don't pile on each other (Ryan, 12/18: "Both"). */
function mileMarkers(show) {
  for (const id of ['miles-dot', 'miles-label']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', show ? 'visible' : 'none');
}
function drawHandles(r) {
  clearHandles();
  if ((r.wp || []).length) mileMarkers(false);
  // A cloverleaf's points on the start (the joins between loops) get no dot, and only the loop being edited shows
  // its dots. Which loop a point is on comes from where it sits along the line, not from counting the start points
  // (an edit can add one, which shifted every loop by one: Ryan, 12/19).
  const at = r.petals.length ? wpIndexes(r) : [], starts = [0, ...r.petals];
  const loopOf = i => { let k = 0; while (k + 1 < starts.length && at[i] >= starts[k + 1]) k++; return k; };
  (r.wp || []).forEach((w, i) => {
    if (r.petals.length && (dist(w, r.coords[0]) < 25 || loopOf(i) !== editLoop)) { handles.push(null); return; }
    const el = document.createElement('div');
    el.className = 'handle'; el.title = `Point ${i + 1}`;
    const h = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(w).addTo(map);
    // A long pull brings the dots near it along, the nearest the most, so the route flows out to the new spot
    // through them (Ryan, 12/18: "reposition them", "flow out with the dragged point"). While dragging, the route
    // is redrawn live and the dots it brought along settle onto the streets it takes (Ryan: "clip to routes").
    h.on('dragstart', () => { dragging = true; });
    h.on('drag', () => {
      const p = h.getLngLat(), { wp, at } = pull(r.wp, i, [p.lng, p.lat]);
      handles.forEach((o, k) => o && k !== i && o.setLngLat(at[k]));
      preview(r, i, wp, at);
    });
    h.on('dragend', () => { dragging = false; endPreview(); const p = h.getLngLat(); const { wp } = pull(r.wp, i, [p.lng, p.lat]); edit(wp); });
    el.addEventListener('click', e => { e.stopPropagation(); picked = picked === i ? null : i; editRow(); });
    handles.push(h);
  });
}
// ---- The live redraw while a dot is dragged: one reroute at a time, always the latest spot.
let dragging = false, previewBusy = false, previewNext = null;
function preview(r, i, wp, at) {
  previewNext = { wp, at };
  if (previewBusy) return;
  const go = previewNext; previewNext = null; previewBusy = true;
  ask({ type: 'reroute', index: drawing ? -1 : chosen, lat: s.start[1], lon: s.start[0], points: JSON.stringify(go.wp),
    shape: drawing ? s.drawFinish || 'OPEN' : r.shape, surfaces: s.surfaces, lit: s.lit, busyOk: s.busyOk })
    .then(res => {
      const nr = res.routes && res.routes[drawing ? 0 : chosen];
      if (!dragging || !nr) return;
      showPreview(nr.coords);
      // The dots it brought along sit on the line it takes.
      handles.forEach((o, k) => { if (o && k !== i && (go.at[k][0] !== r.wp[k][0] || go.at[k][1] !== r.wp[k][1])) o.setLngLat(onLine(nr.coords, go.at[k])); });
    })
    .catch(() => {})
    .finally(() => { previewBusy = false; if (dragging && previewNext) preview(r, i, previewNext.wp, previewNext.at); });
}
function showPreview(coords) {
  const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } };
  if (map.getSource('drag-preview')) { map.getSource('drag-preview').setData(data); return; }
  map.addSource('drag-preview', { type: 'geojson', data });
  map.addLayer({ id: 'drag-preview', type: 'line', source: 'drag-preview', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': COLOR, 'line-width': 5 } });
  for (const id of ['route-line', 'route-casing']) if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', 0.3);
}
function endPreview() {
  previewNext = null;
  if (map.getLayer('drag-preview')) map.removeLayer('drag-preview');
  if (map.getSource('drag-preview')) map.removeSource('drag-preview');
  for (const id of ['route-line', 'route-casing']) if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', 1);
}

/**
 * The points after dragging point [i] to [to]. A short move (under 120 m) moves only that dot. A longer one carries
 * the dots on either side along with it, within about twice the distance dragged (400 m to 2.5 km) along the route:
 * the nearest move almost as far, the farthest hardly at all (a smooth falloff). A dot that lands within 60 m of the
 * one before it is folded in, so the route doesn't knot. A cloverleaf's loop ends (no dot) stay put and stop it.
 * Returns the new list and, per old point, where it is now.
 */
function pull(wp, i, to) {
  const at = wp.map(w => w.slice());
  at[i] = to.slice();
  const k = Math.cos(wp[i][1] * Math.PI / 180);
  const m = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * k, (a[1] - b[1]) * 110540);
  const dragged = m(wp[i], to);
  const dx = to[0] - wp[i][0], dy = to[1] - wp[i][1];
  if (dragged >= 120) {
    const reach = Math.min(2500, Math.max(400, dragged * 2));
    for (const step of [-1, 1]) {
      let along = 0;
      for (let j = i + step; j >= 0 && j < wp.length; j += step) {
        if (!handles[j]) break;
        along += m(wp[j - step], wp[j]);
        if (along >= reach) break;
        const w = 0.5 * (1 + Math.cos(Math.PI * along / reach));
        at[j] = [wp[j][0] + dx * w, wp[j][1] + dy * w];
      }
    }
  }
  const out = [];
  at.forEach((w, j) => {
    const moved = w[0] !== wp[j][0] || w[1] !== wp[j][1];
    if (moved && j !== i && out.length && m(out[out.length - 1], w) < 60) return;
    out.push(w);
  });
  return { wp: out, at };
}

/** The point of the line [coords] nearest [w] (both [lon, lat]), if it's within 400 m; else [w]. */
function onLine(coords, w) {
  const k = Math.cos(w[1] * Math.PI / 180);
  let best = w, d = 400;
  for (let j = 0; j + 1 < coords.length; j++) {
    const a = coords[j], b = coords[j + 1];
    const ax = (a[0] - w[0]) * 111320 * k, ay = (a[1] - w[1]) * 110540, bx = (b[0] - w[0]) * 111320 * k, by = (b[1] - w[1]) * 110540;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    const e = Math.hypot(ax + t * dx, ay + t * dy);
    if (e < d) { d = e; best = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; }
  }
  return best;
}

let dotPopup = null;
function editRow() {
  handles.forEach((h, i) => h && h.getElement().classList.toggle('picked', i === picked));
  // The Delete button sits right on the map by the dot, not down in the panel where it's easy to miss.
  if (dotPopup) { dotPopup.remove(); dotPopup = null; }
  if (picked != null && handles[picked]) {
    const box = document.createElement('div'); box.className = 'dotpop';
    box.innerHTML = '<button type="button" class="mini danger">Delete point</button>';
    box.querySelector('button').onclick = () => $('pDelPt')?.click();
    dotPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 16, anchor: 'bottom', className: 'dotpopup' })
      .setLngLat(handles[picked].getLngLat()).setDOMContent(box).addTo(map);
  }
  $('pEditRow').innerHTML = (picked != null ? `<button type="button" class="mini danger" id="pDelPt">Delete this point</button>` : '') +
    (undoStack.length ? `<button type="button" class="mini" id="pUndo">${icon('undo')} Undo</button>` : '') +
    (drawing && routes.length ? '<button type="button" class="mini" id="pClear">Clear</button>' : '') +
    (routes[chosen]?.wp?.length && !openSaved && (editMode || drawing) ? `<button type="button" class="mini${erasing ? ' on' : ''}" id="pErase" aria-pressed="${erasing}">${icon('eraser')} Eraser${erasing ? ' on' : ''}</button>` : '');
  if ($('pErase')) $('pErase').onclick = () => {
    erasing = !erasing; picked = null; editRow();
    $('pResStatus').textContent = erasing ? 'Eraser on: tap a stretch you don’t want (a spur, a detour) and the point that pulls the route there goes. Tap Eraser again when done.' : '';
  };
  if ($('pDelPt')) $('pDelPt').onclick = () => {
    const r = routes[chosen], i = picked;
    const min = r.shape === 'LOOP' && !drawing ? 2 : 1;
    if (r.wp.length <= min) { $('pResStatus').textContent = `A route needs at least ${min} point${min > 1 ? 's' : ''}.`; return; }
    edit(r.wp.filter((_, k) => k !== i));
  };
  if ($('pUndo')) $('pUndo').onclick = () => {
    const prev = undoStack.pop();
    routes = prev.routes; chosen = prev.chosen; showResults();
    // The engine works from its own copy: put the old route back there too.
    const r = routes[chosen];
    if (r && r.wp && r.wp.length) ask({ type: 'reroute', index: drawing ? -1 : chosen, lat: s.start[1], lon: s.start[0],
      points: JSON.stringify(r.wp), shape: drawing ? r.shape : r.shape, surfaces: s.surfaces, lit: s.lit, busyOk: s.busyOk });
  };
  if ($('pClear')) $('pClear').onclick = () => { undoStack.push({ routes, chosen }); routes = []; chosen = 0; showResults(); };
}

let editing = false;
async function edit(wp, shape, maxMeters) {
  if (editing || !wp.length) return;
  const r = routes[chosen];
  const sh = shape || (drawing ? s.drawFinish || 'OPEN' : r.shape);
  editing = true; picked = null;
  $('pResStatus').textContent = 'Redrawing…';
  try {
    const res = await ask({ type: 'reroute', index: drawing ? -1 : chosen, lat: s.start[1], lon: s.start[0],
      points: JSON.stringify(wp), shape: sh, surfaces: s.surfaces, lit: s.lit, busyOk: s.busyOk });
    if (!res.routes) { $('pResStatus').textContent = 'Couldn’t get a route to that spot. Try a street or trail.'; showResults(); return; }
    if (maxMeters && res.routes[drawing ? 0 : chosen] && res.routes[drawing ? 0 : chosen].meters > maxMeters) {
      // Put the engine's copy back, and say why nothing happened.
      await ask({ type: 'reroute', index: drawing ? -1 : chosen, lat: s.start[1], lon: s.start[0],
        points: JSON.stringify(r.wp), shape: r.shape, surfaces: s.surfaces, lit: s.lit, busyOk: s.busyOk });
      showResults();
      $('pResStatus').textContent = 'A dot there would pull the route off its line. Press and hold the spot instead to send the route through it.';
      return;
    }
    undoStack.push({ routes, chosen });
    if (undoStack.length > 30) undoStack.shift();
    routes = res.routes; if (drawing) chosen = 0;
    // Dots sit on the line the route took, not out in a block where they were dropped.
    const nr = routes[chosen];
    if (nr && nr.wp) nr.wp = nr.wp.map(w => onLine(nr.coords, w));
    $('pResStatus').textContent = '';
    showResults();
  } catch (e) { $('pResStatus').textContent = `Couldn’t redraw it: ${e.message}`; }
  finally { editing = false; }
}

$('pDraw').onclick = async () => {
  tally('draw');
  const area = await startArea();
  if (!area) return;
  $('pDraw').disabled = true;
  try { await loadArea(area); status(''); } catch (e) { status(`Something went wrong: ${e.message}`); return; }
  finally { $('pDraw').disabled = false; }
  exitEdit(false); drawing = true; routes = []; chosen = 0; undoStack = []; erasing = false;
  showResults();
  $('pResStatus').textContent = 'Tap the map for your first point.';
};
$('pFinish').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  for (const x of $('pFinish').children) x.setAttribute('aria-pressed', String(x === b));
  s.drawFinish = b.dataset.v; keep();
  const r = routes[chosen];
  if (r && r.wp.length) edit(r.wp, s.drawFinish);
};

function addNewLoopButtons() {
  [...$('petals').children].forEach((chip, k) => {
    chip.classList.add('pick');
    chip.classList.toggle('sel', k === editLoop);
    chip.onclick = e => {
      if (e.target.closest('button')) return;
      enterEdit(k);
    };
    // A pencil makes plain that a loop can be edited on its own (Ryan, 12/19: "each loop editable separately").
    const ed = document.createElement('button');
    ed.type = 'button'; ed.className = 'mini move'; ed.innerHTML = icon('edit');
    ed.setAttribute('aria-label', `Edit loop ${k + 1}`); ed.title = 'Edit this loop';
    ed.onclick = () => enterEdit(k);
    chip.appendChild(ed);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mini'; b.textContent = 'New loop';
    b.onclick = async () => {
      $('pResStatus').textContent = `Drawing a new loop ${k + 1}…`;
      try {
        editLoop = null;
        const r = await ask({ type: 'redraw', index: chosen, k, hills: s.hills });
        routes = r.routes; $('pResStatus').textContent = ''; showResults();
      } catch (e) { $('pResStatus').textContent = `Couldn’t redraw it: ${e.message}`; }
    };
    chip.appendChild(b);
    // Run this loop earlier or later (Ryan, 12/18: reorder the loops). The loops stay the same; only their order changes.
    const n = $('petals').children.length;
    for (const [by, ic, label] of [[-1, 'up', 'earlier'], [1, 'down', 'later']]) {
      if (k + by < 0 || k + by >= n) continue;
      const m = document.createElement('button');
      m.type = 'button'; m.className = 'mini move'; m.innerHTML = icon(ic);
      m.setAttribute('aria-label', `Run loop ${k + 1} ${label}`); m.title = `Run ${label}`;
      m.onclick = async () => {
        try {
          editLoop = null; picked = null;
          const r = await ask({ type: 'move', index: chosen, k, by });
          routes = r.routes; $('pResStatus').textContent = `Loop ${k + 1} is now loop ${k + by + 1}.`; showResults();
        } catch (e) { $('pResStatus').textContent = `Couldn’t move it: ${e.message}`; }
      };
      chip.appendChild(m);
    }
  });
}

$('pRev').onclick = async () => {
  tally('reverse');
  const r = await ask({ type: 'reverse', index: chosen });
  routes = r.routes; showResults();
};

// ---------- Sharing, in the same link format as the app ----------

function num(out, v) {
  v = v < 0 ? ~(v << 1) : v << 1;
  while (v >= 0x20) { out.push(String.fromCharCode((0x20 | (v & 0x1f)) + 63)); v >>= 5; }
  out.push(String.fromCharCode(v + 63));
}
function simplify(coords, tol, must) {
  const n = coords.length, keepPt = new Array(n).fill(false);
  for (const i of must) keepPt[i] = true;
  const anchors = [...must].sort((a, b) => a - b);
  const c = Math.cos(coords[0][1] * Math.PI / 180);
  const x = i => coords[i][0] * 111320 * c, y = i => coords[i][1] * 110540;
  const stack = [];
  for (let k = 0; k + 1 < anchors.length; k++) stack.push([anchors[k], anchors[k + 1]]);
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    let worst = -1, far = tol;
    const dx = x(b) - x(a), dy = y(b) - y(a), len = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      const d = len < 0.01 ? dist(coords[a], coords[i]) : Math.abs(dx * (y(a) - y(i)) - (x(a) - x(i)) * dy) / len;
      if (d > far) { far = d; worst = i; }
    }
    if (worst >= 0) { keepPt[worst] = true; stack.push([a, worst], [worst, b]); }
  }
  return [...Array(n).keys()].filter(i => keepPt[i]);
}
async function shareLink(r, title) {
  const n = r.coords.length;
  const must = new Set([0, n - 1, ...r.turns.map(t => Math.min(Math.max(t[0], 0), n - 1)), ...r.petals]);
  // Keep a point every ~25 m so the hills colours and chart match the planner (Ryan, 12/18).
  if (r.ele) {
    const R = 6371000, rad = Math.PI / 180; let run = 0;
    for (let i = 1; i < n; i++) {
      const [x0, y0] = r.coords[i - 1], [x1, y1] = r.coords[i];
      run += R * Math.hypot((x1 - x0) * rad * Math.cos((y0 + y1) / 2 * rad), (y1 - y0) * rad);
      if (run >= 25) { must.add(i); run = 0; }
    }
  }
  const kept = simplify(r.coords, 3, must);
  const at = new Map(kept.map((i, j) => [i, j]));
  const p = []; let pLat = 0, pLon = 0;
  for (const i of kept) {
    const a = Math.round(r.coords[i][1] * 1e5), b = Math.round(r.coords[i][0] * 1e5);
    num(p, a - pLat); num(p, b - pLon); pLat = a; pLon = b;
  }
  const o = { v: 1, n: title, c: COLOR, s: r.shape, p: p.join('') };
  // Elevation in decimetres (d: 10); older links are whole metres.
  if (r.ele) { const e = []; let prev = 0; for (const i of kept) { const v = Math.round(r.ele[i] * 10); num(e, v - prev); prev = v; } o.e = e.join(''); o.d = 10; }
  o.t = r.turns.filter(t => at.has(Math.min(Math.max(t[0], 0), n - 1))).map(t => [at.get(Math.min(Math.max(t[0], 0), n - 1)), t[1], t[2]]);
  if (r.petals.length) o.k = r.petals.map(i => at.get(i)).filter(i => i != null);
  const z = new Blob([JSON.stringify(o)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(z).arrayBuffer());
  let bin = ''; for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}${location.pathname}#r=${b64}`;
}
$('pShare').onclick = async () => {
  tally('share');
  const r = routes[chosen], title = openSaved ? openSaved.name : name(r);
  const url = openSaved ? `${location.origin}${location.pathname}#r=${openSaved.hash}` : await shareLink(r, title);
  try {
    if (navigator.share) await navigator.share({ url });
    else { await navigator.clipboard.writeText(url); $('pResStatus').textContent = 'Link copied.'; }
  } catch (e) { if (e.name !== 'AbortError') $('pResStatus').textContent = 'Couldn’t share it from this browser.'; }
};

refresh();

// ---------- Picking from the list ----------

$('pStartList').onchange = () => {
  const p = allPoints().find(x => x.id === $('pStartList').value);
  if (p) pickPoint(p, true);
};

// ---------- Saved routes, kept on this phone (like the app's) ----------

const ROUTES_KEY = 'waymark.routes';
const savedRoutes = () => { try { return JSON.parse(localStorage.getItem(ROUTES_KEY) || '[]'); } catch { return []; } };
let openSaved = null; // the saved route on screen, if any

function listSaved() {
  const list = savedRoutes();
  $('pSavedTitle').textContent = `Saved routes (${list.length})`;
  $('pSaved').innerHTML = list.length ? list.map(r => `<button type="button" class="option" data-id="${r.id}"><b></b><small></small></button>`).join('')
    : '<p class="hint">Routes you save show here, on this phone.</p>';
  [...$('pSaved').querySelectorAll('.option')].forEach((b, i) => {
    b.querySelector('b').textContent = list[i].name;
    b.querySelector('small').textContent = `${list[i].miles.toFixed(2)} mi · saved ${new Date(list[i].at).toLocaleDateString()}`;
  });
}
$('pSaved').onclick = async e => {
  const b = e.target.closest('.option'); if (!b) return;
  const r = savedRoutes().find(x => x.id === b.dataset.id); if (!r) return;
  openSaved = r;
  const route = await decodeRoute(r.hash);
  route.name = r.name;
  exitEdit(false); drawing = false; clearHandles(); $('pDrawBar').hidden = true; $('pEditRow').innerHTML = '';
  $('pForm').hidden = true; $('pResults').hidden = false; pin.remove();
  $('pResTitle').textContent = 'Saved route'; $('pOptions').innerHTML = '';
  $('pResStatus').textContent = ''; $('pRev').hidden = true; $('pSaveRoute').hidden = true; $('pEdit').hidden = true; $('pDelRoute').hidden = false;
  showRoute(route);
};
$('pSaveRoute').onclick = async () => {
  tally('save');
  const r = routes[chosen];
  const n = (prompt('Name this route', name(r)) || '').trim();
  if (!n) return;
  const url = await shareLink(r, n);
  const list = savedRoutes();
  list.unshift({ id: 'r' + Date.now().toString(36), name: n, miles: r.meters / MILE, at: Date.now(), hash: url.split('#r=')[1] });
  localStorage.setItem(ROUTES_KEY, JSON.stringify(list));
  $('pResStatus').textContent = `Saved as “${n}”. It’s under Saved routes on this phone.`;
  listSaved();
};
$('pDelRoute').onclick = () => {
  if (!openSaved || !confirm(`Delete “${openSaved.name}”?`)) return;
  localStorage.setItem(ROUTES_KEY, JSON.stringify(savedRoutes().filter(x => x.id !== openSaved.id)));
  openSaved = null; listSaved(); $('pBack').click();
};
listSaved();
initTour();
