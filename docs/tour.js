// The guided tour (Ryan, 12/17: "highlights the features as it walks through"): each step dims the page, lights
// up one real control and says what it does. Opens on the first visit and from the ? button in the header.
import { icon } from './icons.js';
const KEY = 'waymark.toured';

const STEPS = [
  { at: '#map', title: 'Pick your start', text: 'Tap the map where you’ll start, drag the red pin, or tap one of the pins: AOs, trail runs and your own saved spots. Any place works: a new area’s streets and trails load the first time you plan there.' },
  { at: '#pStartList', row: true, title: 'Or choose from the list', text: 'Every start point by group. The one you pick gets a check and a red label on the map. Save any spot of your own with “＋ Save this start point”.' },
  { at: '#pMiles', row: true, title: 'How far', text: 'Tap − and + in half miles, or type a distance. Routes come within about half a mile of it.' },
  { at: '#pShape', title: 'What shape', text: 'A loop, an out-and-back, or a cloverleaf: 2 to 4 loops from the same start, with a card for each so one can be redrawn.' },
  { at: '#pSurf', title: 'What to run on', text: 'Tick any mix of trails, sidewalks and roads. Busy roads with no sidewalk are avoided unless you allow them.' },
  { at: '#pMore', side: true, title: 'More options', text: 'In the menu (☰ or More options): head a direction, go flatter or hillier, stick to lit streets after dark, allow busy roads, or import your runs so routes lean toward streets you know. Some starts offer a favorite street on Hillier, like Elaine from Paradise Cove.' },
  { at: '#pGo', title: 'Make routes', text: 'You get three options to compare. Each shows its miles and what it runs on, with the climb and an elevation chart below.' },
  { at: '#pDraw', title: 'Draw your own', text: 'Tap the map to add points; each joins the last along streets and trails. Drag a dot to reshape any route, tap it to delete, and Undo if you change your mind.' },
  { at: '#pSavedBox', side: true, title: 'Saved routes', text: 'Routes you save stay on this phone. Share sends a link: it opens here with the map, GPX and Garmin FIT downloads and a 3D flyover.' },
  { at: '#layersBtn', title: 'Map layers', text: 'Switch to satellite photos to see the trails and terrain, or turn the heatmap of runs on and off.' },
  { at: '#help', title: 'That’s it', text: 'Tap ? anytime to see this tour again. Have a good run!' },
];

let i = 0, root = null;

function el(step) {
  const e = document.querySelector(step.at);
  if (!e) return null;
  return step.row ? e.closest('.row') || e : e;
}

function place() {
  const step = STEPS[i];
  const target = el(step);
  const hole = root.querySelector('.tour-hole'), card = root.querySelector('.tour-card');
  if (!target || target.offsetParent === null) { hole.style.cssText = 'left:50%;top:40%;width:0;height:0'; }
  else {
    const r = target.getBoundingClientRect(), pad = step.at === '#map' ? -8 : 6;
    hole.style.cssText = `left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + 2 * pad}px;height:${r.height + 2 * pad}px`;
    const below = r.top + r.height / 2 < innerHeight / 2;
    card.style.top = below ? `${Math.min(innerHeight - card.offsetHeight - 12, r.bottom + 14)}px` : '';
    card.style.bottom = below ? '' : `${Math.min(innerHeight - card.offsetHeight - 12, innerHeight - r.top + 14)}px`;
  }
  card.querySelector('b').textContent = step.title;
  card.querySelector('p').textContent = step.text;
  card.querySelector('.tour-n').textContent = `${i + 1} of ${STEPS.length}`;
  card.querySelector('.tour-back').hidden = i === 0;
  card.querySelector('.tour-next').textContent = i === STEPS.length - 1 ? 'Done' : 'Next';
}

function show() {
  document.getElementById('panel')?.classList.remove('folded');
  const step = STEPS[i];
  window.waymarkSide?.(!!step.side);
  const target = el(step);
  if (target && step.at !== '#map' && (target.closest('#panel') || target.closest('#side'))) target.scrollIntoView({ block: 'center', behavior: 'instant' });
  setTimeout(place, 240);
}

function close() {
  localStorage.setItem(KEY, '1');
  root?.remove(); root = null;
  removeEventListener('resize', place);
  window.waymarkSide?.(false);
  document.getElementById('panel')?.scrollTo({ top: 0 });
}

export function startTour() {
  if (root) return;
  i = 0;
  root = document.createElement('div');
  root.className = 'tour';
  root.innerHTML = `<div class="tour-hole"></div>
    <div class="tour-card" role="dialog" aria-live="polite"><b></b><p></p>
      <div class="tour-row"><span class="tour-n"></span><span class="spacer"></span>
        <button type="button" class="tour-skip">Skip</button><button type="button" class="tour-back">Back</button>
        <button type="button" class="tour-next main">Next</button></div></div>`;
  document.body.append(root);
  root.querySelector('.tour-skip').onclick = close;
  root.querySelector('.tour-back').onclick = () => { i = Math.max(0, i - 1); show(); };
  root.querySelector('.tour-next').onclick = () => { if (++i >= STEPS.length) close(); else show(); };
  addEventListener('resize', place);
  show();
}

export function initTour() {
  const header = document.querySelector('header');
  if (header && !document.getElementById('help')) {
    const b = document.createElement('button');
    b.id = 'help'; b.className = 'fab'; b.innerHTML = icon('help'); b.setAttribute('aria-label', 'Show the tour');
    b.onclick = startTour;
    header.append(b);
  }
  if (!localStorage.getItem(KEY)) setTimeout(startTour, 900);
}
