// A Rubik's cube solver: Herbert Kociemba's two-phase algorithm, written from scratch.
//
// One program answers a whole set of scrambled cubes: it reads /input/<id>/cube.txt
// (a 54-letter facelet string, Kociemba order U R F D L B) and writes
// /output/<id>/solution.txt, a whitespace-separated move string in the half-turn metric.
//
// Method: cubie-level cube, Kociemba coordinates (corner twist, edge flip, the slice
// coordinate, and the phase-2 permutation coordinates), move tables and pruning tables
// all generated at startup, then iterative-deepening depth-first search: phase 1 into
// the subgroup <U, D, R2, F2, L2, B2>, phase 2 inside it. The search is budgeted by
// counted nodes only, never by the clock, so two executions write identical bytes.
//
// Usage: MAKEFUN_INPUT_DIR=<dir> MAKEFUN_OUTPUT_DIR=<dir> node main.ts
// (defaults /input and /output, as the grader mounts them).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Corner slots: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge slots:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR.
// A basic move lists, for each destination slot, the source slot that moves there and
// the orientation added to the cubie arriving there (corners mod 3, edges mod 2).
const FACES = 'URFDLB';
const BASIC = [
  // U: the four U corners and U edges cycle; no orientation changes.
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R: URF->DFR->DRB->UBR cycle with twists; UR->FR->DR->BR cycle.
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F: URF->UFL->DLF->DFR cycle with twists; UF->FL->DF->FR cycle with flips.
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D: the four D corners and D edges cycle; no orientation changes.
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L: UFL->ULB->DBL->DLF cycle with twists; UL->BL->DL->FL cycle.
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B: UBR->ULB->DBL->DRB cycle with twists; UB->BR->DB->BL cycle with flips.
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
// this = this * move, corners only (untracked slots keep -1).
function cornerMul(c, m) {
  const cp = new Array(8), co = new Array(8);
  for (let i = 0; i < 8; i++) {
    const s = m.cp[i];
    cp[i] = c.cp[s];
    co[i] = c.cp[s] < 0 ? -1 : (c.co[s] + m.co[i]) % 3;
  }
  c.cp = cp; c.co = co;
}
// this = this * move, edges only.
function edgeMul(c, m) {
  const ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 12; i++) {
    const s = m.ep[i];
    ep[i] = c.ep[s];
    eo[i] = c.ep[s] < 0 ? -1 : (c.eo[s] + m.eo[i]) % 2;
  }
  c.ep = ep; c.eo = eo;
}
// One clockwise quarter turn of a face.
function quarterTurn(c, face) {
  cornerMul(c, BASIC[face]);
  edgeMul(c, BASIC[face]);
}
// Move number m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const n = (m % 3) + 1;
  for (let k = 0; k < n; k++) quarterTurn(c, face);
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet positions (0-based into the 54-letter string) of each cubie, in the order
// of its colours: corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF
// DL DB FR FL BL BR. A face occupies 9 letters: U 0-8, R 9-17, F 18-26, D 27-35,
// L 36-44, B 45-53, read row by row as seen from outside.
const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOURS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOURS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names no cube.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[fl[ori]], b = s[fl[(ori + 1) % 3]], d = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOURS[k];
      if (cc[0] === a && cc[1] === b && cc[2] === d) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELETS[i];
    const a = s[fl[0]], b = s[fl[1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOURS[k];
      if (ec[0] === a && ec[1] === b) { j = k; break; }
      if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------------ coordinates
// A permutation coordinate tracks k named cubies among n slots: which slots they sit
// in (a combination, C(n, k) values) and in what order (a Lehmer code, k! values).
// index = combination * k! + lehmer. Twist is the base-3 corner orientations (the
// 8th follows from the other seven), flip the base-2 edge orientations (12th follows).
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function fact(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}
// Combination index of sorted positions p (the combinadic sum C(p[i], i+1)).
function combIndex(pos) {
  let s = 0;
  for (let i = 0; i < pos.length; i++) s += binom(pos[i], i + 1);
  return s;
}
// Positions (ascending) of combination index idx, choosing k out of n.
function combDecode(idx, k, n) {
  const pos = new Array(k);
  let rem = idx, top = n - 1;
  for (let i = k - 1; i >= 0; i--) {
    let p = top;
    while (binom(p, i + 1) > rem) p--;
    pos[i] = p;
    rem -= binom(p, i + 1);
    top = p - 1;
  }
  return pos;
}
// Factorial number system code of `order`, a permutation of 0..k-1.
function lehmerEncode(order) {
  const k = order.length;
  let code = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (order[j] < order[i]) smaller++;
    code = code * (k - i) + smaller;
  }
  return code;
}
function lehmerDecode(code, k) {
  const avail = [];
  for (let i = 0; i < k; i++) avail.push(i);
  const order = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const d = (code / f) | 0;
    code %= f;
    order[i] = avail.splice(d, 1)[0];
  }
  return order;
}

// Where the tracked cubies sit: their slots, ascending, and their ids in slot order.
function trackedSlots(c, isCorner, tracked) {
  const perm = isCorner ? c.cp : c.ep;
  const slots = new Array(tracked.length);
  for (let t = 0; t < tracked.length; t++) {
    for (let s = 0; s < perm.length; s++) if (perm[s] === tracked[t]) { slots[t] = s; break; }
  }
  const order = tracked.slice().sort((a, b) => slots[tracked.indexOf(a)] - slots[tracked.indexOf(b)]);
  const pos = slots.slice().sort((a, b) => a - b);
  return { pos, order };
}
// The permutation coordinate of the tracked cubies of a cube. With `reversed`, the
// combination counts positions from the far end, so that combination 0 is the
// tracked cubies sitting in the LAST slots: for the slice edges that is the slice
// slots themselves, so the subgroup is exactly combination 0.
function permGet(c, isCorner, tracked, reversed = false, posRange = 0) {
  const { pos, order } = trackedSlots(c, isCorner, tracked);
  const rank = order.map((id) => tracked.indexOf(id));
  let comb;
  if (reversed) {
    const q = pos.map((p, i) => posRange - 1 - pos[pos.length - 1 - i]);
    comb = combIndex(q);
  } else {
    comb = combIndex(pos);
  }
  return comb * fact(tracked.length) + lehmerEncode(rank);
}
// Place the tracked cubies of a cube by coordinate; other slots get -1.
function permSet(c, isCorner, tracked, index, posRange, reversed = false) {
  const k = tracked.length;
  const f = fact(k);
  const comb = (index / f) | 0;
  const order = lehmerDecode(index % f, k);
  let pos = combDecode(comb, k, posRange);
  if (reversed) pos = pos.map((p, i) => posRange - 1 - pos[pos.length - 1 - i]);
  const perm = isCorner ? c.cp : c.ep;
  const ori = isCorner ? c.co : c.eo;
  for (let s = 0; s < perm.length; s++) { perm[s] = -1; ori[s] = -1; }
  for (let i = 0; i < k; i++) perm[pos[i]] = tracked[order[i]];
}

// The tracked sets. Slice edges are 8..11 (FR FL BL BR); the U/D edges 0..5 and
// corners 0..5 are the phase-2 coordinates; 0..2 and 3..5 are merged for phase 2.
const SLICE_EDGES = [8, 9, 10, 11];
const UD_EDGES = [0, 1, 2, 3, 4, 5];
const UD_CORNERS = [0, 1, 2, 3, 4, 5];
const FIRST_EDGES = [0, 1, 2];
const SECOND_EDGES = [3, 4, 5];

const twistGet = (c) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + c.co[i];
  return v;
};
function twistSet(c, v) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    sum += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}
const flipGet = (c) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + c.eo[i];
  return v;
};
function flipSet(c, v) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    sum += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (sum % 2)) % 2;
}
// Corner permutation parity (inversions mod 2): a quarter turn flips it, a half
// turn does not.
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// Coordinate sizes.
const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_SLICE = 495; // C(12,4)
const N_SLICE2 = 24; // 4!
const N_FRTOBR = 11880; // 495 * 24
const N_URFTODLF = 20160; // C(8,6) * 6!
const N_URTODF = 20160; // C(8,6) * 6! (valid only inside the subgroup, where the
//                        // six U/D edges sit in the eight U/D slots)
const N_URTOUL = 1320; // C(12,3) * 3!
const N_UBTODF = 1320; // C(12,3) * 3!
const N_MERGE = 336; // C(8,3) * 3! (the two halves inside the subgroup)

// ------------------------------------------------------------------ tables
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2 (the subgroup's moves).
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_P2 = new Uint8Array(18);
for (const m of MOVES2) IS_P2[m] = 1;
// A quarter turn of any face flips the corner parity; a half turn does not.
const parityAfter = (parity, m) => ((m % 3) === 1 ? parity : parity ^ 1);

// Moves allowed after a move of face f (6 = no previous move): never the same face
// twice running, and opposite faces only in the order U D, R L, F B.
function allowedMoves(lastFace, moves) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (lastFace !== 6 && (f === lastFace || (lastFace >= 3 && f === lastFace - 3))) continue;
    out.push(m);
  }
  return Int8Array.from(out);
}
const NEXT1 = [];
const NEXT2 = [];
for (let f = 0; f <= 6; f++) {
  NEXT1.push(allowedMoves(f, Array.from({ length: 18 }, (_, m) => m)));
  NEXT2.push(allowedMoves(f, MOVES2));
}

const T = {};
// A move table: for each coordinate value and each of the 18 moves, the value after
// the move. Built by setting the coordinate on a cube, turning, and reading back.
// For the U/D-edge coordinate only the subgroup moves are built (the others leave
// the eight U/D slots, so the coordinate would leave its range); the rest stay -1.
function buildMoveTable(kind, size, moves) {
  const table = new Int32Array(size * 18).fill(-1);
  const c = freshCube();
  for (let i = 0; i < size; i++) {
    setCoord(c, kind, i);
    for (let face = 0; face < 6; face++) {
      for (let pow = 0; pow < 3; pow++) {
        quarterTurn(c, face);
        const m = face * 3 + pow;
        if (moves === null || moves.includes(m)) table[i * 18 + m] = getCoord(c, kind);
      }
      quarterTurn(c, face);
    }
  }
  return table;
}
function setCoord(c, kind, i) {
  if (kind === 'twist') twistSet(c, i);
  else if (kind === 'flip') flipSet(c, i);
  else if (kind === 'frToBr') permSet(c, false, SLICE_EDGES, i, 12, true);
  else if (kind === 'urfToDlf') permSet(c, true, UD_CORNERS, i, 8);
  else if (kind === 'urToDf') permSet(c, false, UD_EDGES, i, 8);
  else if (kind === 'urToUl') permSet(c, false, FIRST_EDGES, i, 12);
  else if (kind === 'ubToDf') permSet(c, false, SECOND_EDGES, i, 12);
}
function getCoord(c, kind) {
  if (kind === 'twist') return twistGet(c);
  if (kind === 'flip') return flipGet(c);
  if (kind === 'frToBr') return permGet(c, false, SLICE_EDGES, true, 12);
  if (kind === 'urfToDlf') return permGet(c, true, UD_CORNERS);
  if (kind === 'urToDf') return permGet(c, false, UD_EDGES);
  if (kind === 'urToUl') return permGet(c, false, FIRST_EDGES);
  if (kind === 'ubToDf') return permGet(c, false, SECOND_EDGES);
  return -1;
}

// Breadth-first pruning table: distance from the solved coordinate, 255 unreached.
function buildPrune(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur];
    for (let k = 0; k < moves.length; k++) {
      const nxt = next(cur, moves[k]);
      if (nxt >= 0 && nxt < size && table[nxt] === 255) {
        table[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable('twist', N_TWIST, null);
  T.flip = buildMoveTable('flip', N_FLIP, null);
  T.frToBr = buildMoveTable('frToBr', N_FRTOBR, null);
  T.urfToDlf = buildMoveTable('urfToDlf', N_URFTODLF, null);
  T.urToDf = buildMoveTable('urToDf', N_URTODF, MOVES2);
  T.urToUl = buildMoveTable('urToUl', N_URTOUL, null);
  T.ubToDf = buildMoveTable('ubToDf', N_UBTODF, null);
  // The slice coordinate alone: which slots hold the slice edges (495 values).
  // Its transition under a move does not depend on the slice edges' order.
  T.slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) T.slice[s * 18 + m] = (T.frToBr[s * N_SLICE2 * 18 + m] / N_SLICE2) | 0;
  }
  // Merge the two edge halves into the six-edge coordinate inside the subgroup.
  T.merge = new Int16Array(N_MERGE * N_MERGE).fill(-1);
  for (let x = 0; x < N_MERGE; x++) {
    const px = combDecode((x / 6) | 0, 3, 8);
    const ox = lehmerDecode(x % 6, 3);
    for (let y = 0; y < N_MERGE; y++) {
      const py = combDecode((y / 6) | 0, 3, 8);
      const oy = lehmerDecode(y % 6, 3);
      const ep = new Array(12).fill(-1);
      let clash = false;
      for (let i = 0; i < 3; i++) {
        if (ep[px[i]] !== -1) { clash = true; break; }
        ep[px[i]] = ox[i];
      }
      if (!clash) for (let i = 0; i < 3; i++) {
        if (ep[py[i]] !== -1) { clash = true; break; }
        ep[py[i]] = 3 + oy[i];
      }
      if (clash) continue;
      // The six-edge coordinate of this edge placement: slots of edges 0..5, in
      // order, as a combination (among the eight U/D slots) and a Lehmer code.
      const pos = [];
      const order = [];
      for (let s = 0; s < 8; s++) if (ep[s] >= 0 && ep[s] < 6) { pos.push(s); order.push(ep[s]); }
      if (pos.length !== 6) continue;
      T.merge[x * N_MERGE + y] = combIndex(pos) * 720 + lehmerEncode(order);
    }
  }
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1 pruning: distance to the subgroup, by (slice, twist) and (slice, flip).
  T.sliceTwist = buildPrune(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  T.sliceFlip = buildPrune(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  // Phase 2 pruning: distance to solved, by (slice order, corner perm, parity) and
  // by (slice order, U/D edge perm, parity). Inside the subgroup the slice edges
  // sit in the slice slots, so the full slice coordinate is just its order (0..23).
  T.sliceCpParity = buildPrune(N_SLICE2 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const cp = ((i / 2 / N_SLICE2) | 0);
    return (T.urfToDlf[cp * 18 + m] * N_SLICE2 + T.frToBr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceEpParity = buildPrune(N_SLICE2 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const ep = ((i / 2 / N_SLICE2) | 0);
    return (T.urToDf[ep * 18 + m] * N_SLICE2 + T.frToBr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.ready = true;
}

// ------------------------------------------------------------------ the search
// Node budget per cube: the search counts nodes, never the clock, so two runs
// agree byte for byte. 25M nodes is about a second a cube on this machine.
const NODES_PER_CUBE = 25000000;
// Phase 1 is not searched deeper than this; optimal splits sit at 12 or under.
const MAX_PHASE1 = 12;
const MOVE_SUFFIX = ['', '2', "'"];
const moveName = (m) => FACES[(m / 3) | 0] + MOVE_SUFFIX[m % 3];

// The shortest solution of `cube` found within the node budget, as move numbers.
function solveCube(cube, nodeBudget) {
  initTables();
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const fr0 = getCoord(cube, 'frToBr');
  const slice0 = (fr0 / N_SLICE2) | 0;
  const parity0 = cornerParity(cube);
  const cp0 = permGet(cube, true, UD_CORNERS);
  const ul0 = permGet(cube, false, FIRST_EDGES);
  const df0 = permGet(cube, false, SECOND_EDGES);

  const path = new Int8Array(48);
  let best = null;
  let bestLen = 23;
  let spent = 0;
  let stop = false;

  // Lower bounds on the moves still needed: phase 1 by the (slice, twist) and
  // (slice, flip) tables; phase 2 by the (slice, corner perm, parity) and
  // (slice, edge perm, parity) tables.
  const dist1 = (flip, twist, slice) => {
    const a = T.sliceFlip[flip * N_SLICE + slice];
    const b = T.sliceTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (ep, cp, slice2, parity) => {
    const a = T.sliceEpParity[(ep * N_SLICE2 + slice2) * 2 + parity];
    const b = T.sliceCpParity[(cp * N_SLICE2 + slice2) * 2 + parity];
    return a > b ? a : b;
  };

  // Phase 2: iterative deepening inside the subgroup, from the state the phase-1
  // prefix leaves. `fr` is the full slice coordinate, which inside the subgroup
  // is just the slice edges' order (0..23).
  function phase2(depth, togo, ep, cp, fr, parity, lastFace) {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return ep === 0 && cp === 0 && fr === 0 && parity === 0;
    if (dist2(ep, cp, fr, parity) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.urToDf[ep * 18 + m], T.urfToDlf[cp * 18 + m],
        T.frToBr[fr * 18 + m], parityAfter(parity, m), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Try every phase-2 length that could still beat the best, for the phase-1
  // prefix in `path` of length d1.
  function startPhase2(d1) {
    let cp = cp0, fr = fr0, parity = parity0, ul = ul0, df = df0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      cp = T.urfToDlf[cp * 18 + m];
      fr = T.frToBr[fr * 18 + m];
      parity = parityAfter(parity, m);
      ul = T.urToUl[ul * 18 + m];
      df = T.ubToDf[df * 18 + m];
    }
    const ep = T.merge[ul * N_MERGE + df];
    if (ep < 0) return;
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(ep, cp, fr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, ep, cp, fr, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  // Phase 1: iterative deepening to the subgroup. A prefix ending in a subgroup
  // move is skipped: it is the same split reached with a shorter prefix.
  function phase1(depth, togo, flip, twist, slice, lastFace) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (flip === 0 && twist === 0 && slice === 0 && (depth === 0 || !IS_P2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && d1 <= MAX_PHASE1 && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent };
}

// ------------------------------------------------------------------ driver
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT).sort()) {
  const text = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(text);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let r = solveCube(cube, NODES_PER_CUBE);
  if (r.moves === null) r = solveCube(cube, NODES_PER_CUBE * 4);
  if (r.moves === null) throw new Error(`${id}: no solution found`);
  // Replay the answer on a fresh parse: a wrong answer must never be written.
  const check = cubeFromFacelets(text);
  for (const m of r.moves) applyMove(check, m);
  if (!isSolved(check)) throw new Error(`${id}: solution does not solve the cube`);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), r.moves.map(moveName).join(' ') + '\n');
  console.error(`${id}: ${r.moves.length} moves, ${r.nodes} nodes`);
}
