// A route as a Garmin FIT course, the same file the Waymark app makes (routing/Fit.kt): records carry the line and
// distance, course points carry the turns. Times assume a 10-minute mile (only Garmin's virtual partner uses them).

const FIT_EPOCH = 631065600;
const MILE = 1609.344;
const SEC_PER_M = 600 / MILE;
const ENUM = 0x00, UINT16 = 0x84, SINT32 = 0x85, UINT32 = 0x86, STRING = 0x07;
// TurnKind order in the app: SLIGHT_LEFT, LEFT, SHARP_LEFT, SLIGHT_RIGHT, RIGHT, SHARP_RIGHT, U_TURN, FINISH.
const POINT_TYPE = [19, 6, 20, 21, 7, 22, 23, 0];
export const TURN_SAY = ['Bear left', 'Turn left', 'Turn sharp left', 'Bear right', 'Turn right', 'Turn sharp right', 'Turn around', 'Finish'];

const TABLE = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
  0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];

function crc(bytes, len, start = 0) {
  let c = start;
  for (let i = 0; i < len; i++) {
    const b = bytes[i];
    let t = TABLE[c & 0xF]; c = (c >> 4) & 0x0FFF; c = c ^ t ^ TABLE[b & 0xF];
    t = TABLE[c & 0xF]; c = (c >> 4) & 0x0FFF; c = c ^ t ^ TABLE[(b >> 4) & 0xF];
  }
  return c;
}

class Body {
  constructor() { this.b = []; }
  define(local, global, fields) {
    this.b.push(0x40 | local, 0, 0, global & 0xff, global >> 8, fields.length);
    for (const [num, size, type] of fields) this.b.push(num, size, type);
  }
  rec(local) { this.b.push(local); return this; }
  u8(v) { this.b.push(v & 0xff); return this; }
  u16(v) { this.b.push(v & 0xff, (v >> 8) & 0xff); return this; }
  u32(v) { v = Math.round(v); for (let k = 0; k < 4; k++) this.b.push(Number((BigInt(v) >> BigInt(8 * k)) & 0xffn)); return this; }
  s32(v) { return this.u32(v < 0 ? 2 ** 32 + Math.round(v) : v); }
  str(s, size) {
    let e = new TextEncoder().encode(s);
    if (e.length > size - 1) e = e.slice(0, size - 1);
    this.b.push(...e); for (let i = e.length; i < size; i++) this.b.push(0);
    return this;
  }
}

const semi = deg => Math.round(deg * (2147483648 / 180));

/** coords: [[lon, lat]], along: metres at each point, turns: [[index, kind, onto]]. */
export function fitCourse(name, coords, along, turns) {
  const t0 = Math.floor(Date.now() / 1000) - FIT_EPOCH;
  const n = coords.length, total = along[n - 1];
  const at = m => t0 + Math.round(m * SEC_PER_M);
  const body = new Body();
  body.define(0, 0, [[0, 1, ENUM], [1, 2, UINT16], [2, 2, UINT16], [4, 4, UINT32]]);
  body.rec(0).u8(6).u16(255).u16(0).u32(t0);
  body.define(1, 31, [[4, 1, ENUM], [5, 16, STRING]]);
  body.rec(1).u8(1).str(name.slice(0, 15), 16);
  body.define(2, 19, [[253, 4, UINT32], [2, 4, UINT32], [3, 4, SINT32], [4, 4, SINT32], [5, 4, SINT32], [6, 4, SINT32],
    [7, 4, UINT32], [8, 4, UINT32], [9, 4, UINT32]]);
  const ms = Math.round(total * SEC_PER_M * 1000);
  body.rec(2).u32(at(total)).u32(t0).s32(semi(coords[0][1])).s32(semi(coords[0][0]))
    .s32(semi(coords[n - 1][1])).s32(semi(coords[n - 1][0])).u32(ms).u32(ms).u32(Math.round(total * 100));
  body.define(3, 21, [[253, 4, UINT32], [0, 1, ENUM], [1, 1, ENUM]]);
  body.rec(3).u32(t0).u8(0).u8(0);
  body.define(4, 20, [[253, 4, UINT32], [0, 4, SINT32], [1, 4, SINT32], [5, 4, UINT32]]);
  for (let i = 0; i < n; i++) body.rec(4).u32(at(along[i])).s32(semi(coords[i][1])).s32(semi(coords[i][0])).u32(Math.round(along[i] * 100));
  body.define(5, 32, [[1, 4, UINT32], [2, 4, SINT32], [3, 4, SINT32], [4, 4, UINT32], [5, 1, ENUM], [6, 16, STRING]]);
  for (const [idx, kind, onto] of turns) {
    if (kind === 7) continue;
    const i = Math.min(Math.max(idx, 0), n - 1);
    body.rec(5).u32(at(along[i])).s32(semi(coords[i][1])).s32(semi(coords[i][0])).u32(Math.round(along[i] * 100))
      .u8(POINT_TYPE[kind]).str((onto || TURN_SAY[kind]).slice(0, 15), 16);
  }
  body.rec(3).u32(at(total)).u8(0).u8(9);

  const data = Uint8Array.from(body.b);
  const header = new Uint8Array([14, 0x20, 0, 0, 0, 0, 0, 0, 46, 70, 73, 84, 0, 0]);
  header[2] = 2132 & 0xff; header[3] = 2132 >> 8;
  for (let k = 0; k < 4; k++) header[4 + k] = (data.length >> (8 * k)) & 0xff;
  const hc = crc(header, 12); header[12] = hc & 0xff; header[13] = hc >> 8;
  const c = crc(data, data.length, crc(header, 14));
  const out = new Uint8Array(14 + data.length + 2);
  out.set(header, 0); out.set(data, 14); out[out.length - 2] = c & 0xff; out[out.length - 1] = c >> 8;
  return out;
}

export function gpx(name, coords) {
  const esc = name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Waymark" xmlns="http://www.topografix.com/GPX/1/1">\n';
  s += `  <trk>\n    <name>${esc}</name>\n    <trkseg>\n`;
  for (const [lon, lat] of coords) s += `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>\n`;
  return s + '    </trkseg>\n  </trk>\n</gpx>\n';
}
