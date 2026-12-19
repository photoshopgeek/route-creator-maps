// Anonymous usage counts (Ryan, 12/19): a tally of what was used, sent now and then to the Waymark Worker under a
// random id made for this alone. No names, places or routes. Off with Menu > "Send usage counts".
const URL = 'https://waymark.ryan-fidelity.workers.dev/stats/event';
const ON = 'waymark.stats', ID = 'waymark.statsId', Q = 'waymark.statsQ', DAY = 'waymark.statsDay';
export const statsOn = () => localStorage.getItem(ON) !== '0';
function id() {
  let v = localStorage.getItem(ID);
  if (!v) { v = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem(ID, v); }
  return v;
}
const queue = () => { try { return JSON.parse(localStorage.getItem(Q) || '{}'); } catch { return {}; } };
let timer = null;
export function flush() {
  clearTimeout(timer); timer = null;
  const n = queue();
  if (!statsOn() || !Object.keys(n).length) return;
  const body = new Blob([JSON.stringify({ id: id(), p: 'web', n })], { type: 'text/plain' });
  if (navigator.sendBeacon?.(URL, body)) localStorage.removeItem(Q);
}
/** Counts one use of [event]; sent within a minute, or when the page is put away. */
export function tally(event) {
  if (!statsOn()) return;
  const n = queue(); n[event] = (n[event] || 0) + 1; localStorage.setItem(Q, JSON.stringify(n));
  timer ??= setTimeout(flush, 60000);
}
export function setStats(on) {
  localStorage.setItem(ON, on ? '1' : '0');
  if (!on) localStorage.removeItem(Q);
}
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
// One "open" a day per device.
const today = new Date().toISOString().slice(0, 10);
if (localStorage.getItem(DAY) !== today) { localStorage.setItem(DAY, today); tally('open'); }
