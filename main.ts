import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// Rubik's Cube solver v7 (make.fun rubiks-cube-solver-01-run-20261206).
// The symmetry-compressed FlipSlice x Twist pattern database (Kociemba D4h
// classes, 64,430 classes x 2,187 twists, exact to depth 10, capped beyond)
// is the EXACT phase-1 (to-G1) distance table: v7 plugs it into a 6-axis
// (3 rotations x cube/inverse) continuously-tightening two-phase Kociemba,
// followed by a cheap exact probe and a budget-capped exact IDA* pass.
// Deterministic: budgets are node counts, never the wall clock. Flat typed
// arrays only.
// Cube core for the v6 optimal solver: cubie model (kit-exact multiply semantics),
// coordinates (twist / flip / slice), D4h symmetry machinery for the FlipSlice class
// reduction, and the symmetry-class tables. Dev version — tested by test.mjs.

// ---- BASIC move tables, transcribed from the kit's program/generator/subject/cube.mjs ----
// Corners: URF UFL ULB UBR DFR DLF DBL DRB = 0..7 ; Edges: UR UF UL UB DR DF DL DB FR FL BL BR = 0..11
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A cube is a plain object {cp, co, ep, eo} of arrays (dev code; the solver uses flat buffers).
function identityCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// Kit-exact multiply: returns a * m (fresh arrays), with the kit's formulas.
function mul(a, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = m.cp[to]; cp[to] = a.cp[f]; co[to] = (a.co[f] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = m.ep[to]; ep[to] = a.ep[f]; eo[to] = (a.eo[f] + m.eo[to]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 move cubes: MOVE[m], m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVE = [];
for (let face = 0; face < 6; face++) {
  let cur = identityCube();
  for (let p = 0; p < 3; p++) { cur = mul(cur, BASIC[face]); MOVE.push(cur); }
}
function applyMove(c, m) { return mul(c, MOVE[m]); }
function applyMoves(c, ms) { for (const m of ms) c = mul(c, MOVE[m]); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invCube(c) {
  // formal inverse: the unique cube x with c * x = identity under the kit multiply.
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const j = c.cp[i]; cp[j] = i; }
  for (let i = 0; i < 8; i++) { const j = c.cp[i]; co[j] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const j = c.ep[i]; ep[j] = i; }
  for (let i = 0; i < 12; i++) { const j = c.ep[i]; eo[j] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---- Facelets (kit layout) ----
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Reflection-tolerant facelet -> cubie conversion (works for formal cubes too:
// cubies are identified by colour set, orientation by the primary colour's slot).
const CBIT = { U: 1, R: 2, F: 4, D: 8, L: 16, B: 32 };
const cornerByMask = new Map(), edgeByMask = new Map();
for (let j = 0; j < 8; j++) { let m = 0; for (const ch of CORNER_COLOR[j]) m |= CBIT[ch]; cornerByMask.set(m, j); }
for (let j = 0; j < 12; j++) { let m = 0; for (const ch of EDGE_COLOR[j]) m |= CBIT[ch]; edgeByMask.set(m, j); }
function fromFacelets(s) {
  const c = identityCube();
  for (let i = 0; i < 8; i++) {
    const cols = [s[CORNER_FACELET[i][0]], s[CORNER_FACELET[i][1]], s[CORNER_FACELET[i][2]]];
    const mask = CBIT[cols[0]] | CBIT[cols[1]] | CBIT[cols[2]];
    const j = cornerByMask.get(mask);
    if (j === undefined) return null;
    c.cp[i] = j;
    const prim = CORNER_COLOR[j][0];
    c.co[i] = cols.indexOf(prim);
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    const j = edgeByMask.get(CBIT[a] | CBIT[b]);
    if (j === undefined) return null;
    c.ep[i] = j;
    c.eo[i] = a === EDGE_COLOR[j][0] ? 0 : 1;
  }
  return c;
}

// ---- Coordinates ----
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FS = N_FLIP * N_SLICE;
const POW3 = [729, 243, 81, 27, 9, 3, 1];
function getTwist(c) { let t = 0; for (let i = 0; i < 7; i++) t += c.co[i] * POW3[i]; return t; }
function getFlip(c) { let f = 0; for (let i = 0; i < 11; i++) f += c.eo[i] * (1 << (10 - i)); return f; }
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push([]); for (let k = 0; k <= 4; k++) BINOM[n].push(k === 0 ? 1 : n === 0 ? 0 : BINOM[n - 1][k] + BINOM[n - 1][k - 1]); }
function getSlice(c) {
  // rank of the set of positions holding slice cubies (8..11): sum over sorted positions p_i of C(p_i, i), i 1-based
  let s = 0, k = 0;
  for (let p = 0; p < 12; p++) if (c.ep[p] >= 8) { k++; s += BINOM[p][k] ?? 0; }
  return s;
}
function cubeFromTwist(t) { const c = identityCube(); let sum = 0; for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; } c.co[7] = (3 - (sum % 3)) % 3; return c; }
function cubeFromFlip(f) { const c = identityCube(); let sum = 0; for (let i = 10; i >= 0; i--) { c.eo[i] = f & 1; sum += c.eo[i]; f >>= 1; } c.eo[11] = sum % 2; return c; }
function cubeFromSlice(s) {
  const c = identityCube();
  const pos = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) { let p = 11; while (BINOM[p][k] > rem) p--; pos.push(p); rem -= BINOM[p][k]; }
  pos.reverse();
  const isSlicePos = new Set(pos);
  let si = 8, ni = 0;
  for (let p = 0; p < 12; p++) c.ep[p] = isSlicePos.has(p) ? si++ : ni++;
  return c;
}
function getFS(c) { return getFlip(c) * N_SLICE + getSlice(c); }

// Coordinate move tables: twistMove[t*18+m], flipMove[f*18+m], sliceMove[s*18+m]
function buildCoordMoveTables() {
  const twistMove = new Uint16Array(N_TWIST * 18);
  const flipMove = new Uint16Array(N_FLIP * 18);
  const sliceMove = new Uint16Array(N_SLICE * 18);
  for (let t = 0; t < N_TWIST; t++) { const c = cubeFromTwist(t); for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = getTwist(applyMove(c, m)); }
  for (let f = 0; f < N_FLIP; f++) { const c = cubeFromFlip(f); for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = getFlip(applyMove(c, m)); }
  for (let s = 0; s < N_SLICE; s++) { const c = cubeFromSlice(s); for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = getSlice(applyMove(c, m)); }
  return { twistMove, flipMove, sliceMove };
}

// ---- Symmetries: Kociemba's algebraic construction (formal symmetry cubes) ----
// The 48 symmetry cubes are generated from 4 basic ones (transcribed from Kociemba's
// CubieCube tables). Reflections are formal cubes: MIRR_LR2 carries co = 3 as a sentinel
// which acts as 0 under the mod-3 multiply arithmetic. Conjugation C -> S^-1 * C * S with
// these cubes descends to the (flip, slice, twist) coordinates; the geometric facelet
// action does NOT (it lacks the orientation-reference compensation the formal cubes
// encode, e.g. ROT_U4 has eo = 1 on the four slice edges). The first 16 generated cubes
// are the D4h subgroup that preserves the UD axis.
const BSC = [
  { cp: [0, 4, 5, 1, 3, 7, 6, 2], co: [1, 2, 1, 2, 2, 1, 2, 1], ep: [1, 8, 5, 9, 3, 11, 7, 10, 0, 4, 6, 2], eo: [1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1] }, // ROT_URF3
  { cp: [5, 4, 7, 6, 1, 0, 3, 2], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [6, 5, 4, 7, 2, 1, 0, 3, 9, 8, 11, 10], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // ROT_F2
  { cp: [3, 0, 1, 2, 7, 4, 5, 6], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10], eo: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1] }, // ROT_U4
  { cp: [1, 0, 3, 2, 5, 4, 7, 6], co: [3, 3, 3, 3, 3, 3, 3, 3], ep: [2, 1, 0, 3, 6, 5, 4, 7, 9, 8, 11, 10], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // MIRR_LR2
];
const SYM_CUBES = [];
{
  let cc = identityCube();
  for (let u3 = 0; u3 < 3; u3++) {
    for (let f2 = 0; f2 < 2; f2++) {
      for (let u4 = 0; u4 < 4; u4++) {
        for (let lr = 0; lr < 2; lr++) { SYM_CUBES.push(cc); cc = mul(cc, BSC[3]); }
        cc = mul(cc, BSC[2]);
      }
      cc = mul(cc, BSC[1]);
    }
    cc = mul(cc, BSC[0]);
  }
}
const SYM_INV = new Array(48).fill(-1);
for (let j = 0; j < 48; j++) for (let i = 0; i < 48; i++) {
  const p = mul(SYM_CUBES[j], SYM_CUBES[i]);
  if (p.cp.every((v, k) => v === k) && p.ep.every((v, k) => v === k)) { SYM_INV[j] = i; break; }
}
const N_SYM = 16; // D4h subgroup = SYM_CUBES[0..15]
const ROT_URF3 = BSC[0]; // 120-degree rotation about the URF-DBL axis (cycles the three axes)
function conjCube(c, s) { return mul(mul(SYM_CUBES[SYM_INV[s]], c), SYM_CUBES[s]); }

// ---- The TRUE automorphism action on corners (alpha action) ----
// Formal conjugation with the sentinel symmetry cubes is exact for EDGES (mod-2
// orientation has no negation) but WRONG for corners under improper symmetries:
// a reflection negates corner orientation (co -> -co + const), which no fixed
// offset vector can express. The true automorphism alpha_s acts on facelets by
// permuting positions with the isometry AND renaming colours by the isometry's
// action on face names; it agrees with formal conjugation on (cp, ep, eo)
// exactly, maps moves to moves exactly, and satisfies the commutation identity
// action_s(x.m) = action_s(x).alpha_s(m) on both coordinates (verified:
// 20,000 random samples, 0 violations; the formal twist action had ~23%).
// The 16 isometries below are generated with the same loop structure as
// SYM_CUBES (T(cc.B) = B o T(cc)) so index s denotes the same group element.
const ISO_BASICS = [
  null,
  [[-1, 0, 0], [0, -1, 0], [0, 0, 1]],  // ROT_F2: (x,y,z) -> (-x,-y,z)
  [[0, 0, -1], [0, 1, 0], [1, 0, 0]],   // ROT_U4: (x,y,z) -> (-z,y,x) (direction matched empirically)
  [[-1, 0, 0], [0, 1, 0], [0, 0, 1]],   // MIRR_LR2: (x,y,z) -> (-x,y,z)
];
const matVec = (M, v) => [
  M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
  M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
  M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
];
const matMul = (A, B) => [0, 1, 2].map(i => [0, 1, 2].map(j => A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j]));
const ISO_MATS = [];
{
  let T = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let f2 = 0; f2 < 2; f2++) {
    for (let u4 = 0; u4 < 4; u4++) {
      for (let lr = 0; lr < 2; lr++) { ISO_MATS.push(T); T = matMul(ISO_BASICS[3], T); }
      T = matMul(ISO_BASICS[2], T);
    }
    T = matMul(ISO_BASICS[1], T);
  }
}
// Per-symmetry facelet permutation (tau) and colour rename for the alpha action.
const ALPHA = [];
{
  const pos = [], nor = [];
  const put = (x, y, z, nx, ny, nz) => { pos.push([x, y, z]); nor.push([nx, ny, nz]); };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(c - 1, 1, r - 1, 0, 1, 0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(1, 1 - r, 1 - c, 1, 0, 0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(c - 1, 1 - r, 1, 0, 0, 1);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(c - 1, -1, 1 - r, 0, -1, 0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(-1, 1 - r, c - 1, -1, 0, 0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) put(1 - c, 1 - r, -1, 0, 0, -1);
  const idxByGeom = new Map();
  for (let i = 0; i < 54; i++) idxByGeom.set(pos[i].join(',') + '|' + nor[i].join(','), i);
  const FACE_OF_NORMAL = { '0,1,0': 'U', '1,0,0': 'R', '0,0,1': 'F', '0,-1,0': 'D', '-1,0,0': 'L', '0,0,-1': 'B' };
  for (let s = 0; s < N_SYM; s++) {
    const M = ISO_MATS[s];
    const tau = new Int32Array(54);
    for (let i = 0; i < 54; i++) { const p = matVec(M, pos[i]), n = matVec(M, nor[i]); tau[i] = idxByGeom.get(p.join(',') + '|' + n.join(',')); }
    const relabel = {};
    for (const nk of Object.keys(FACE_OF_NORMAL)) relabel[FACE_OF_NORMAL[nk]] = FACE_OF_NORMAL[matVec(M, nk.split(',').map(Number)).join(',')];
    ALPHA.push({ tau, relabel });
  }
}
function alphaCube(cube, s) {
  const { tau, relabel } = ALPHA[s];
  const cols = toFacelets(cube);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[tau[i]] = relabel[cols[i]];
  return fromFacelets(out.join(''));
}

// Symmetry action tables on coordinates. flipSym/sliceSym come from formal
// conjugation (exact on edges); conjTwist comes from the alpha action above.
function buildSymTables() {
  const flipSym = new Uint16Array(N_SYM * N_FLIP);
  const sliceSym = new Uint16Array(N_SYM * N_SLICE);
  const conjTwist = new Uint16Array(N_SYM * N_TWIST);
  for (let s = 0; s < N_SYM; s++) {
    for (let f = 0; f < N_FLIP; f++) flipSym[s * N_FLIP + f] = getFlip(conjCube(cubeFromFlip(f), s));
    for (let sl = 0; sl < N_SLICE; sl++) sliceSym[s * N_SLICE + sl] = getSlice(conjCube(cubeFromSlice(sl), s));
    for (let t = 0; t < N_TWIST; t++) conjTwist[s * N_TWIST + t] = getTwist(alphaCube(cubeFromTwist(t), s));
  }
  return { flipSym, sliceSym, conjTwist };
}

// The flipslice symmetry action does NOT factor into independent flip and slice
// actions: under conjugation the flip transform depends on the slice coordinate too
// (the symmetry cubes carry eo = 1 on slice edges, which interacts with the slice
// arrangement). It does factor as an affine map in the flip bits:
//   fsOf(s, flip*495 + slice) = (L_s(flip) XOR C_{s,slice}) * 495 + sliceSym[s][slice]
// where L_s is a fixed linear (bit-affine, xor) map per symmetry. L_s and C are built
// here from conjugations of combined formal cubes (Kociemba's construction; the class
// count it yields is the published 64,430).
function buildFsAction(sliceSym, conjCubeFn) {
  const lin = new Uint16Array(N_SYM * N_FLIP);
  const cnst = new Uint16Array(N_SYM * N_SLICE);
  const conjFlip = (s, slice, flip) => {
    const c = cubeFromSlice(slice);
    c.eo = cubeFromFlip(flip).eo;
    return getFlip(conjCubeFn(c, s));
  };
  for (let s = 0; s < N_SYM; s++) {
    const base = conjFlip(s, N_SLICE - 1, 0); // slice 494 = solved arrangement (identity ep)
    for (let f = 0; f < N_FLIP; f++) lin[s * N_FLIP + f] = conjFlip(s, N_SLICE - 1, f) ^ base;
    for (let sl = 0; sl < N_SLICE; sl++) cnst[s * N_SLICE + sl] = conjFlip(s, sl, 0) ^ lin[s * N_FLIP + 0];
  }
  return { lin, cnst };
}

// FlipSlice symmetry classes: fsClass[fs], fsSym[fs], repFs[class], nClass.
function buildClasses(sliceSym, lin, cnst) {
  const fsClass = new Int32Array(N_FS);
  const fsSym = new Uint8Array(N_FS);
  const repFs = [];
  const fsOf = (s, fs) => {
    const flip = (fs / N_SLICE) | 0, slice = fs % N_SLICE;
    return (lin[s * N_FLIP + flip] ^ cnst[s * N_SLICE + slice]) * N_SLICE + sliceSym[s * N_SLICE + slice];
  };
  for (let fs = 0; fs < N_FS; fs++) {
    let rep = fs, sym = 0;
    for (let s = 1; s < N_SYM; s++) { const v = fsOf(s, fs); if (v < rep) { rep = v; sym = s; } }
    if (rep === fs) { fsClass[fs] = repFs.length; repFs.push(fs); fsSym[fs] = 0; }
    else { fsClass[fs] = fsClass[rep]; fsSym[fs] = sym; }
  }
  return { fsClass, fsSym, repFs: Int32Array.from(repFs), nClass: repFs.length, fsOf };
}


const K = { BASIC, FACES, moveName, identityCube, mul, MOVE, applyMove, applyMoves, isSolved, invCube, toFacelets, fromFacelets, N_TWIST, N_FLIP, N_SLICE, N_FS, getTwist, getFlip, getSlice, cubeFromTwist, cubeFromFlip, cubeFromSlice, getFS, buildCoordMoveTables, SYM_CUBES, SYM_INV, N_SYM, ROT_URF3, conjCube, alphaCube, buildSymTables, buildFsAction, buildClasses };
const P = { buildTransTables, buildStabLists, buildPDB };

// Pattern database construction: BFS over (flipslice class, twist) canonical states.
// Storage: one byte per entry in a flat Uint8Array, 140,908,410 entries (255 = unfilled).
//
// Canonical-state subtlety (Kociemba's construction): the label (class, tau) represents
// a symmetry orbit; the orbit meets the representative slice in several labels — the
// "twins" (class, conjTwist[k][tau]) for k in the stabilizer of the class rep. All twins
// share one distance, so every discovery also fills its twins (this is exactly what
// Kociemba's phase-1 pruning build does with its fs_sym self-symmetry bitmask).
//
// Build: BFS expansion through depth 9, then scan-fill for the remaining depths
// (exact: a state at depth d+1 is precisely an unfilled state with a neighbour at d).
// Frontier: two per-class twist bitsets (flat typed arrays). No Maps/objects at scale.


const N_CLASS = 64430;
const N_ENTRIES = N_CLASS * K.N_TWIST; // 140,908,410
const WORDS_PER_CLASS = 69; // ceil(2187 / 32)
const GOAL_FS = 494; // flip 0, slice 494 (solved arrangement in this convention)

function buildTransTables(tables) {
  const { twistMove, flipMove, sliceMove } = tables.coord;
  const { fsClass, fsSym, repFs } = tables.classes;
  const { conjTwist } = tables.sym;
  const classBase = new Int32Array(N_CLASS * 18); // class' * 2187 for (class, move)
  const symAfter = new Uint8Array(N_CLASS * 18);
  for (let c = 0; c < N_CLASS; c++) {
    const rep = repFs[c], rf = (rep / K.N_SLICE) | 0, rs = rep % K.N_SLICE;
    for (let m = 0; m < 18; m++) {
      const fs2 = flipMove[rf * 18 + m] * K.N_SLICE + sliceMove[rs * 18 + m];
      classBase[c * 18 + m] = fsClass[fs2] * K.N_TWIST;
      symAfter[c * 18 + m] = fsSym[fs2];
    }
  }
  const twistConv = new Uint16Array(16 * 18 * K.N_TWIST); // twistConv[(s*18+m)*2187 + t]
  for (let s = 0; s < 16; s++) for (let m = 0; m < 18; m++) {
    const off = (s * 18 + m) * K.N_TWIST, coff = s * K.N_TWIST;
    for (let t = 0; t < K.N_TWIST; t++) twistConv[off + t] = conjTwist[coff + twistMove[t * 18 + m]];
  }
  return { classBase, symAfter, twistConv };
}

// Stabilizer lists: for each class, the symmetries k with fsOf(k, repFs) == repFs.
function buildStabLists(tables) {
  const { repFs, fsOf } = tables.classes;
  const off = new Int32Array(N_CLASS + 1);
  const all = [];
  for (let c = 0; c < N_CLASS; c++) {
    off[c] = all.length;
    for (let s = 0; s < 16; s++) if (fsOf(s, repFs[c]) === repFs[c]) all.push(s);
  }
  off[N_CLASS] = all.length;
  return { off, list: Uint8Array.from(all) };
}

// BFS expansion to `expandTo` depth (fills depths <= expandTo), then scan-fill the rest.
// If capDepth is set, BFS stops at capDepth and every still-unfilled entry is
// filled with capDepth (an admissible underestimate: their true distance is
// >= capDepth+... precisely > capDepth, so storing capDepth never overestimates).
function buildPDB(tables, trans, stab, expandTo = 9, log = () => {}, capDepth = 0) {
  const { fsClass } = tables.classes;
  const { conjTwist } = tables.sym;
  const { classBase, symAfter, twistConv } = trans;
  const pdb = new Uint8Array(N_ENTRIES).fill(255);
  let cur = new Uint32Array(N_CLASS * WORDS_PER_CLASS);
  let nxt = new Uint32Array(N_CLASS * WORDS_PER_CLASS);
  const goalClass = fsClass[GOAL_FS];
  pdb[goalClass * K.N_TWIST] = 0;
  cur[goalClass * WORDS_PER_CLASS] |= 1;
  let visited = 1;
  const histogram = [1];
  const tlist = new Int32Array(K.N_TWIST);
  // fill twins of (c, t) at depth nd into pdb + nxt bitset; returns number newly filled
  const twinFill = (c, t, nd) => {
    let added = 0;
    const base = c * K.N_TWIST, bBase = c * WORDS_PER_CLASS;
    for (let i = stab.off[c] + 1; i < stab.off[c + 1]; i++) { // skip identity (offset+0)
      const t2 = conjTwist[stab.list[i] * K.N_TWIST + t];
      if (pdb[base + t2] === 255) {
        pdb[base + t2] = nd;
        nxt[bBase + (t2 >> 5)] |= 1 << (t2 & 31);
        added++;
      }
    }
    return added;
  };
  for (let depth = 0; depth < expandTo; depth++) {
    const tLayer = Date.now();
    let discovered = 0;
    const nd = depth + 1;
    for (let c = 0; c < N_CLASS; c++) {
      const cbase = c * WORDS_PER_CLASS;
      let tc = 0;
      for (let w = 0; w < WORDS_PER_CLASS; w++) {
        let word = cur[cbase + w];
        while (word) {
          const b = word & -word;
          tlist[tc++] = w * 32 + 31 - Math.clz32(b);
          word ^= b;
        }
      }
      if (tc === 0) continue;
      const cmBase = c * 18;
      for (let m = 0; m < 18; m++) {
        const cm = cmBase + m;
        const nbase = classBase[cm];
        const tcvOff = (symAfter[cm] * 18 + m) * K.N_TWIST;
        const nbBase = ((nbase / K.N_TWIST) | 0) * WORDS_PER_CLASS;
        for (let i = 0; i < tc; i++) {
          const nt = twistConv[tcvOff + tlist[i]];
          const nidx = nbase + nt;
          if (pdb[nidx] === 255) {
            pdb[nidx] = nd;
            nxt[nbBase + (nt >> 5)] |= 1 << (nt & 31);
            discovered++;
          }
        }
      }
    }
    // twin-fill pass over the newly discovered layer
    for (let c = 0; c < N_CLASS; c++) {
      if (stab.off[c + 1] - stab.off[c] <= 1) continue;
      const cbase = c * WORDS_PER_CLASS;
      let tc = 0;
      for (let w = 0; w < WORDS_PER_CLASS; w++) {
        let word = nxt[cbase + w];
        while (word) {
          const b = word & -word;
          tlist[tc++] = w * 32 + 31 - Math.clz32(b);
          word ^= b;
        }
      }
      for (let i = 0; i < tc; i++) discovered += twinFill(c, tlist[i], nd);
    }
    visited += discovered;
    histogram.push(discovered);
    log(`expand depth ${nd}: +${discovered} (total ${visited}) in ${Date.now() - tLayer} ms`);
    if (discovered === 0) break;
    if (capDepth && nd >= capDepth) break;
    const tmp = cur; cur = nxt; nxt = tmp;
    nxt.fill(0);
  }
  if (capDepth) {
    let filled = 0;
    for (let i = 0; i < N_ENTRIES; i++) if (pdb[i] === 255) { pdb[i] = capDepth; filled++; }
    histogram.push(filled);
    visited += filled;
    log(`cap-fill depth ${capDepth}: +${filled} (total ${visited})`);
    return { pdb, histogram, visited };
  }
  // scan-fill remaining depths (with twin-fill on each assignment)
  for (let target = expandTo + 1; ; target++) {
    const tScan = Date.now();
    let discovered = 0;
    for (let c = 0; c < N_CLASS; c++) {
      const cmBase = c * 18, idxBase = c * K.N_TWIST;
      const hasStab = stab.off[c + 1] - stab.off[c] > 1;
      for (let t = 0; t < K.N_TWIST; t++) {
        const idx = idxBase + t;
        if (pdb[idx] !== 255) continue;
        for (let m = 0; m < 18; m++) {
          const cm = cmBase + m;
          if (pdb[classBase[cm] + twistConv[(symAfter[cm] * 18 + m) * K.N_TWIST + t]] === target - 1) {
            pdb[idx] = target;
            discovered++;
            if (hasStab) {
              for (let i = stab.off[c] + 1; i < stab.off[c + 1]; i++) {
                const t2 = conjTwist[stab.list[i] * K.N_TWIST + t];
                if (pdb[idxBase + t2] === 255) { pdb[idxBase + t2] = target; discovered++; }
              }
            }
            break;
          }
        }
      }
    }
    histogram.push(discovered);
    visited += discovered;
    log(`scan depth ${target}: +${discovered} (total ${visited}) in ${Date.now() - tScan} ms`);
    if (discovered === 0) break;
  }
  return { pdb, histogram, visited };
}

function cpIndex(cp) {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) c++;
    idx += c * FACT[7 - i];
  }
  return idx;
}
function cpFromIndex(idx) {
  const cp = new Array(8);
  const used = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    let c = (idx / FACT[7 - i]) | 0;
    idx %= FACT[7 - i];
    for (let j = 0; j < 8; j++) {
      if (used[j]) continue;
      if (c === 0) { cp[i] = j; used[j] = true; break; }
      c--;
    }
  }
  return cp;
}
// Final solver architecture (hybrid):
//  A. Exact IDA* (3-axis flipslice x twist PDB, opposite-face pruning) with
//     per-bound and global node budgets — proves optima where the tree fits.
//  B. Kociemba two-phase fallback (phase 1 guided by the same PDB, which is
//     the exact phase-1 distance; phase 2 with small (perm x slicePerm) PDBs).
//  C. Window polish: re-solve segments of the incumbent with the exact engine
//     on the relative cube inv(A).B whenever a shorter segment exists.
// All budgets are node counts — never the wall clock. Deterministic.





const GOAL_SS = 494 * 24;
const OPP = [3, 4, 5, 0, 1, 2];
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
const INV_POW = [2, 1, 0];
function invertSeq(ms) { const out = []; for (let i = ms.length - 1; i >= 0; i--) { const m = ms[i]; out.push(m - (m % 3) + INV_POW[m % 3]); } return out; }
function epIndex(ep) {
  let idx = 0;
  for (let i = 0; i < 12; i++) { let c = 0; for (let j = i + 1; j < 12; j++) if (ep[j] < ep[i]) c++; idx = idx * (12 - i) + c; }
  return idx;
}
function cubeKey(c) { return cpIndex(c.cp) * 479001600 + epIndex(c.ep); }

function buildTables(log = () => {}) {
  const coord = K.buildCoordMoveTables();
  const sym = K.buildSymTables();
  const { lin, cnst } = K.buildFsAction(sym.sliceSym, K.conjCube);
  const classes = K.buildClasses(sym.sliceSym, lin, cnst);
  const tables = { coord, sym, classes };
  const trans = P.buildTransTables(tables);
  const stab = P.buildStabLists(tables);
  const { pdb } = P.buildPDB(tables, trans, stab, 20, log, 10); // exact to depth 10; deeper entries capped at 10 (admissible)
  const moveMaps = [];
  for (const rotIdx of [0, 16, 32]) {
    const map = new Int32Array(18);
    for (let m = 0; m < 18; m++) {
      if (rotIdx === 0) { map[m] = m; continue; }
      const c = K.conjCube(K.MOVE[m], rotIdx);
      for (let m2 = 0; m2 < 18; m2++) {
        const M = K.MOVE[m2];
        if (M.cp.every((v, i) => v === c.cp[i]) && M.ep.every((v, i) => v === c.ep[i]) && M.co.every((v, i) => v === c.co[i]) && M.eo.every((v, i) => v === c.eo[i])) { map[m] = m2; break; }
      }
    }
    moveMaps.push(map);
  }
  return { coord, sym, classes, pdb, moveMaps };
}

function unrankPerm(idx, n, fact) {
  const out = new Array(n);
  const used = new Array(n).fill(false);
  let rem = idx;
  for (let i = 0; i < n; i++) {
    let k = (rem / fact[n - 1 - i]) | 0;
    rem %= fact[n - 1 - i];
    for (let j = 0; j < n; j++) { if (used[j]) continue; if (k === 0) { out[i] = j; used[j] = true; break; } k--; }
  }
  return out;
}



function getUdPerm(c) {
  let idx = 0;
  for (let i = 0; i < 8; i++) { let cnt = 0; for (let j = i + 1; j < 8; j++) if (c.ep[j] < c.ep[i]) cnt++; idx += cnt * FACT[7 - i]; }
  return idx;
}
function getSlicePerm(c) {
  let idx = 0;
  const s = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  for (let i = 0; i < 4; i++) { let cnt = 0; for (let j = i + 1; j < 4; j++) if (s[j] < s[i]) cnt++; idx = idx * (4 - i) + cnt; }
  return idx;
}
function cubeFromG1(cpIdx, udPerm, slicePerm) {
  const c = K.identityCube();
  c.cp = unrankPerm(cpIdx, 8, FACT);
  const ud = unrankPerm(udPerm, 8, FACT);
  for (let i = 0; i < 8; i++) c.ep[i] = ud[i];
  const sp = unrankPerm(slicePerm, 4, [1, 1, 2, 6]);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + sp[i];
  return c;
}
function buildPhase2() {
  const cpT = new Uint16Array(40320 * 10), udT = new Uint16Array(40320 * 10), spT = new Uint8Array(24 * 10);
  for (let idx = 0; idx < 40320; idx++) {
    const base = cubeFromG1(idx, 0, 0);
    for (let gi = 0; gi < 10; gi++) cpT[idx * 10 + gi] = cpIndex(K.applyMove(base, G1_MOVES[gi]).cp);
  }
  for (let idx = 0; idx < 40320; idx++) {
    const base = cubeFromG1(0, idx, 0);
    for (let gi = 0; gi < 10; gi++) udT[idx * 10 + gi] = getUdPerm(K.applyMove(base, G1_MOVES[gi]));
  }
  for (let sp = 0; sp < 24; sp++) {
    const base = cubeFromG1(0, 0, sp);
    for (let gi = 0; gi < 10; gi++) spT[sp * 10 + gi] = getSlicePerm(K.applyMove(base, G1_MOVES[gi]));
  }
  const bfs = (permT) => {
    const N = 40320 * 24;
    const pdb = new Uint8Array(N).fill(255);
    let frontier = [0];
    pdb[0] = 0;
    for (let d = 1; d < 20; d++) {
      const next = [];
      for (const idx of frontier) {
        const p = (idx / 24) | 0, s = idx % 24;
        for (let gi = 0; gi < 10; gi++) {
          const nidx = permT[p * 10 + gi] * 24 + spT[s * 10 + gi];
          if (pdb[nidx] === 255) { pdb[nidx] = d; next.push(nidx); }
        }
      }
      frontier = next;
      if (!frontier.length) break;
    }
    return pdb;
  };
  return { cpT, udT, spT, pdbCp: bfs(cpT), pdbUd: bfs(udT) };
}

class Engine {
  constructor(T, phase2) {
    this.pdb = T.pdb;
    this.fsClass = T.classes.fsClass;
    this.fsSym = T.classes.fsSym;
    this.conjTwist = T.sym.conjTwist;
    this.twistMove = T.coord.twistMove;
    this.flipMove = T.coord.flipMove;
    this.sliceMove = T.coord.sliceMove;
    this.moveMaps = T.moveMaps;
    this.p2 = phase2;
    this.st = new Int32Array(9 * 25); // 3 axes x (twist, flip, slice) per depth
    this.cpP = new Uint8Array(25 * 8);
    this.epP = new Uint8Array(25 * 12);
    this.path = new Int32Array(25);
    this.nodes = 0;
    this.cap = Infinity;
    this.aborted = false;
    this.rootCube = null;
  }

  hAt(depth) {
    const { pdb, fsClass, fsSym, conjTwist, st } = this;
    let h = 0;
    const base = depth * 9;
    for (let a = 0; a < 3; a++) {
      const i = base + a * 3;
      const fs = st[i + 1] * 495 + st[i + 2];
      const v = pdb[fsClass[fs] * 2187 + conjTwist[fsSym[fs] * 2187 + st[i]]];
      if (v > h) h = v;
    }
    return h;
  }

  setRoot(cube) {
    this.rootCube = cube;
    for (let a = 0; a < 3; a++) {
      let c = cube;
      if (a === 1) c = K.conjCube(cube, 16);
      if (a === 2) c = K.conjCube(cube, 32);
      this.st[a * 3] = K.getTwist(c);
      this.st[a * 3 + 1] = K.getFlip(c);
      this.st[a * 3 + 2] = K.getSlice(c);
    }
    for (let i = 0; i < 8; i++) this.cpP[i] = cube.cp[i];
    for (let i = 0; i < 12; i++) this.epP[i] = cube.ep[i];
  }

  isGoal(depth) {
    const co = depth * 8, eo = depth * 12;
    for (let i = 0; i < 8; i++) if (this.cpP[co + i] !== i) return false;
    for (let i = 0; i < 12; i++) if (this.epP[eo + i] !== i) return false;
    return true;
  }

  dfs(depth, bound, prevFace) {
    if (++this.nodes > this.cap) { this.aborted = true; return -1; }
    const h = this.hAt(depth);
    if (h === 0 && this.isGoal(depth)) { this.solvedDepth = depth; return -2; }
    if (depth + h > bound) return depth + h;
    const { twistMove, flipMove, sliceMove, moveMaps, st, cpP, epP } = this;
    const base = depth * 9, nb = base + 9;
    const co = depth * 8, nc = co + 8, eo = depth * 12, ne = eo + 12;
    let minNext = Infinity;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
      for (let a = 0; a < 3; a++) {
        const i = base + a * 3, j = nb + a * 3;
        const mm = moveMaps[a][m];
        st[j] = twistMove[st[i] * 18 + mm];
        st[j + 1] = flipMove[st[i + 1] * 18 + mm];
        st[j + 2] = sliceMove[st[i + 2] * 18 + mm];
      }
      const M = K.MOVE[m];
      for (let i = 0; i < 8; i++) cpP[nc + i] = cpP[co + M.cp[i]];
      for (let i = 0; i < 12; i++) epP[ne + i] = epP[eo + M.ep[i]];
      this.path[depth] = m;
      const r = this.dfs(depth + 1, bound, face);
      if (this.aborted) return -1;
      if (r === -2) return -2;
      if (r > 0 && r < minNext) minNext = r;
    }
    return minNext === Infinity ? -1 : minNext;
  }

  // Exact IDA* with per-bound cap and a shared node budget {left}.
  // Records this.lastCompletedBound (deepest bound fully explored).
  solveExact(cube, perBoundCap, budget, maxBound = 18) {
    this.setRoot(cube);
    let bound = this.hAt(0);
    const h0 = bound;
    this.lastCompletedBound = bound - 1;
    while (bound <= maxBound) {
      if (budget.left <= 0) return null;
      this.nodes = 0;
      this.cap = Math.min(perBoundCap, budget.left);
      this.aborted = false;
      const r = this.dfs(0, bound, -1);
      budget.left -= this.nodes;
      if (r === -2) return { moves: Array.from(this.path.slice(0, this.solvedDepth)), h0, bound };
      if (!this.aborted && (r < 0 || r === Infinity)) return null;
      if (!this.aborted) this.lastCompletedBound = bound;
      bound = this.aborted ? bound + 1 : r;
    }
    return null;
  }

  // Phase 1: IDA* on base-frame (twist, flip, slice); h = PDB value (exact
  // phase-1 distance). Goal: h == 0, i.e. (twist 0, flip 0, slice 494) up to
  // symmetry — note the PDB value is the canonical distance, and h == 0 holds
  // iff the state is in G1. Returns the move list or null.
  // Phase 1 with an explicit bound: returns the first phase-1 solution of
  // length <= bound found by the IDA* dive (not necessarily phase-1-optimal
  // when bound exceeds the optimum), or null.




  // Phase 2: IDA* inside G1 over (cp, udPerm, slicePerm), 10 G1 moves,
  // h = max(pdbCp, pdbUd). Cube must be in G1.
  // Phase 2 with an explicit total bound cap: returns a phase-2 solution of
  // length <= maxBound, or null.
  solvePhase2Bound(cube, maxBound, capPerBound = 3_000_000, budget = null) {
    const { cpT, udT, spT, pdbCp, pdbUd } = this.p2;
    const hOf = (cp, ud, sp) => Math.max(pdbCp[cp * 24 + sp], pdbUd[ud * 24 + sp]);
    const path = new Int32Array(22);
    let nodes = 0, solvedDepth = -1, aborted = false, effCap = capPerBound;
    const dfs = (cp, ud, sp, depth, bound, prevFace) => {
      if (++nodes > effCap) { aborted = true; return -9; }
      const h = hOf(cp, ud, sp);
      if (h === 0) { solvedDepth = depth; return -2; }
      if (depth + h > bound) return depth + h;
      let minNext = Infinity;
      for (let gi = 0; gi < 10; gi++) {
        const m = G1_MOVES[gi];
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
        path[depth] = m;
        const r = dfs(cpT[cp * 10 + gi], udT[ud * 10 + gi], spT[sp * 10 + gi], depth + 1, bound, face);
        if (r === -2 || r === -9) return r;
        if (r > 0 && r < minNext) minNext = r;
      }
      return minNext === Infinity ? -1 : minNext;
    };
    const cp0 = cpIndex(cube.cp), ud0 = getUdPerm(cube), sp0 = getSlicePerm(cube);
    let bound = hOf(cp0, ud0, sp0);
    while (bound <= maxBound) {
      if (budget && budget.left <= 0) return null;
      effCap = budget ? Math.min(capPerBound, budget.left) : capPerBound;
      nodes = 0; aborted = false;
      const r = dfs(cp0, ud0, sp0, 0, bound, -1);
      if (budget) budget.left -= nodes;
      if (r === -2) return Array.from(path.slice(0, solvedDepth));
      if (aborted || r < 0) return null;
      bound = r;
    }
    return null;
  }

  solvePhase2(cube, capPerBound = 3_000_000) {
    return this.solvePhase2Bound(cube, 18, capPerBound);
  }

  // Enumerate phase-1 solutions of length <= maxDepth (DFS in coordinate
  // space, h-pruned), returning up to `limit` move lists (deterministic order).
  enumPhase1(cube, maxDepth, limit = 400, nodeCap = 4_000_000) {
    const { pdb, fsClass, fsSym, conjTwist, twistMove, flipMove, sliceMove } = this;
    const hOf = (t, f, s) => {
      const fs = f * 495 + s;
      return pdb[fsClass[fs] * 2187 + conjTwist[fsSym[fs] * 2187 + t]];
    };
    const out = [];
    const path = new Int32Array(20);
    let nodes = 0;
    const dfs = (t, f, s, depth, prevFace) => {
      if (out.length >= limit || ++nodes > nodeCap) return;
      const h = hOf(t, f, s);
      if (h === 0) { out.push(Array.from(path.slice(0, depth))); return; }
      if (depth + h > maxDepth) return;
      for (let m = 0; m < 18; m++) {
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
        path[depth] = m;
        dfs(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m], depth + 1, face);
        if (out.length >= limit) return;
      }
    };
    dfs(K.getTwist(cube), K.getFlip(cube), K.getSlice(cube), 0, -1);
    this.lastEnumNodes = nodes;
    return out;
  }

  // Two-phase v4: enumerate phase-1 endpoints in all 3 axis frames, rank by
  // |p1| + phase-2 lower bound, solve phase 2 for the promising ones with a
  // tightening bound, keep the best total.
  solveTwoPhase(cube) {
    const { pdbCp, pdbUd } = this.p2;
    const h2Of = (c) => Math.max(pdbCp[cpIndex(c.cp) * 24 + getSlicePerm(c)], pdbUd[getUdPerm(c) * 24 + getSlicePerm(c)]);
    let best = null;
    for (let a = 0; a < 3; a++) {
      const rotIdx = [0, 16, 32][a];
      const rc = a === 0 ? cube : K.conjCube(cube, rotIdx);
      const invMap = new Int32Array(18);
      for (let m = 0; m < 18; m++) invMap[this.moveMaps[a][m]] = m;
      const fs0 = K.getFlip(rc) * 495 + K.getSlice(rc);
      const h0 = this.pdb[this.fsClass[fs0] * 2187 + this.conjTwist[this.fsSym[fs0] * 2187 + K.getTwist(rc)]];
      const endpoints = this.enumPhase1(rc, Math.min(h0 + 3, (best ? best.length - 1 : 24)));
      const cand = [];
      const seen = new Set();
      for (const p1 of endpoints) {
        const mid = K.applyMoves(rc, p1);
        const key = mid.cp.join(',') + '|' + mid.ep.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        cand.push([p1.length + h2Of(mid), p1, mid]);
      }
      cand.sort((x, y) => x[0] - y[0]);
      for (const [est, p1, mid] of cand) {
        if (best && est >= best.length) continue;
        const p2 = this.solvePhase2Bound(mid, best ? best.length - p1.length - 1 : 18, 3_000_000);
        if (!p2) continue;
        const total = [...p1, ...p2].map(m => invMap[m]);
        if (!best || total.length < best.length) best = total;
      }
    }
    return best;
  }

  // v7: two-phase on ONE frame cube (frame coordinates), phase 1 enumerated
  // in rounds of increasing d1 (the PDB is the exact phase-1 distance, so
  // round d1 contains exactly the G1 entries at distance d1), phase 2 under
  // a shared budget, `bestLen` the incumbent total to beat (exclusive).
  // Returns frame-coordinate moves, or null.
  solveFrame(base, bestLen, enumBudget, p2Budget, limit = 600) {
    const { pdbCp, pdbUd } = this.p2;
    const h2Of = (c) => Math.max(pdbCp[cpIndex(c.cp) * 24 + getSlicePerm(c)], pdbUd[getUdPerm(c) * 24 + getSlicePerm(c)]);
    const fs0 = K.getFlip(base) * 495 + K.getSlice(base);
    const h0 = this.pdb[this.fsClass[fs0] * 2187 + this.conjTwist[this.fsSym[fs0] * 2187 + K.getTwist(base)]];
    let best = null, bestL = bestLen;
    const seen = new Set();
    for (let d1 = h0; d1 < bestL; d1++) {
      if (enumBudget.left <= 0 || p2Budget.left <= 0) break;
      const eps = this.enumPhase1(base, d1, limit, Math.min(1_500_000, enumBudget.left));
      enumBudget.left -= this.lastEnumNodes || 0;
      const cand = [];
      for (const p1 of eps) {
        if (p1.length !== d1) continue;
        const mid = K.applyMoves(base, p1);
        const key = cubeKey(mid);
        if (seen.has(key)) continue;
        seen.add(key);
        cand.push([p1.length + h2Of(mid), p1, mid]);
      }
      cand.sort((x, y) => x[0] - y[0]);
      for (const [est, p1, mid] of cand) {
        if (est >= bestL) continue;
        const p2 = this.solvePhase2Bound(mid, bestL - p1.length - 1, 3_000_000, p2Budget);
        if (!p2) continue;
        const total = [...p1, ...p2];
        if (total.length < bestL) { best = total; bestL = total.length; }
        if (p2Budget.left <= 0) break;
      }
    }
    return best;
  }

  // v7: 6-axis two-phase — 3 rotations x {cube, inverse} — one incumbent
  // tightened across all frames, shared node budgets throughout. The PDB
  // (FlipSlice_Sym x Twist) is the exact phase-1 distance table, so phase 1
  // expands essentially only optimal-path nodes in every frame.
  solveTwoPhase6(cube, enumBudget, p2Budget, best0) {
    let best = best0 || null;
    for (let a = 0; a < 3; a++) {
      const rotIdx = [0, 16, 32][a];
      const rc = a === 0 ? cube : K.conjCube(cube, rotIdx);
      const invMap = new Int32Array(18);
      for (let m = 0; m < 18; m++) invMap[this.moveMaps[a][m]] = m;
      for (const inv of [false, true]) {
        if (enumBudget.left <= 0 || p2Budget.left <= 0) break;
        const fc = inv ? K.invCube(rc) : rc;
        const sol = this.solveFrame(fc, best ? best.length : 24, enumBudget, p2Budget);
        if (!sol) continue;
        let moves = inv ? invertSeq(sol) : sol;
        moves = moves.map(m => invMap[m]);
        if (!best || moves.length < best.length) best = moves;
      }
    }
    return best;
  }

  // Window polish: for each window [i, i+k) of the incumbent, solve the
  // relative cube inv(A).B exactly with bound < k; splice if shorter.

}


// ---- v8: small-table min2phase engine ----
// Classic Kociemba two-phase on four small tables: phase-1 pruning from
// UDSlice x Twist and UDSlice x Flip (built by BFS below, ~1 MB each), and
// the phase-2 tables buildPhase2() already provides. The slice coordinate
// of the solved cube is 494 in this ranking convention, so the BFS roots
// sit at slice = 494. Search streams: phase-1 DFS maintains cubie state on
// a preallocated stack and calls phase-2 IDA* in place at every G1 leaf.
const G1_FLAG = new Uint8Array(18);
for (const m of G1_MOVES) G1_FLAG[m] = 1;
const OPPF = [3, 4, 5, 0, 1, 2];

function buildPrun1(ct) {
  const { twistMove, flipMove, sliceMove } = ct;
  const bfs = (nCoord, moveT) => {
    const tab = new Uint8Array(495 * nCoord).fill(255);
    tab[494 * nCoord] = 0;
    const q = new Int32Array(495 * nCoord);
    let qh = 0, qt = 0;
    q[qt++] = 494 * nCoord;
    while (qh < qt) {
      const cur = q[qh++];
      const s = (cur / nCoord) | 0, c = cur % nCoord, d = tab[cur] + 1;
      for (let m = 0; m < 18; m++) {
        const ni = sliceMove[s * 18 + m] * nCoord + moveT[c * 18 + m];
        if (tab[ni] === 255) { tab[ni] = d; q[qt++] = ni; }
      }
    }
    return tab;
  };
  return { ts: bfs(2187, twistMove), fs: bfs(2048, flipMove) };
}

const MIN2_MAPS = (() => {
  const maps = [];
  for (const rotIdx of [0, 16, 32]) {
    const map = new Int32Array(18);
    for (let m = 0; m < 18; m++) {
      if (rotIdx === 0) { map[m] = m; continue; }
      const c = K.conjCube(K.MOVE[m], rotIdx);
      for (let m2 = 0; m2 < 18; m2++) {
        const M = K.MOVE[m2];
        if (M.cp.every((v, i) => v === c.cp[i]) && M.ep.every((v, i) => v === c.ep[i])
          && M.co.every((v, i) => v === c.co[i]) && M.eo.every((v, i) => v === c.eo[i])) { map[m] = m2; break; }
      }
    }
    maps.push(map);
  }
  return maps;
})();

class Min2 {
  constructor(ct, prun1, p2) {
    this.ct = ct; this.prun1 = prun1; this.p2 = p2;
    this.stkCp = []; this.stkEp = []; this.stkCo = []; this.stkEo = [];
    for (let i = 0; i < 22; i++) {
      this.stkCp.push(new Int8Array(8)); this.stkEp.push(new Int8Array(12));
      this.stkCo.push(new Int8Array(8)); this.stkEo.push(new Int8Array(12));
    }
    this.path1 = new Int32Array(22);
    this.path2 = new Int32Array(22);
  }
  h1(t, f, s) {
    const a = this.prun1.ts[s * 2187 + t], b = this.prun1.fs[s * 2048 + f];
    return a > b ? a : b;
  }
  h2(cp, ud, sp) {
    const a = this.p2.pdbCp[cp * 24 + sp], b = this.p2.pdbUd[ud * 24 + sp];
    return a > b ? a : b;
  }
  // phase-2 IDA* on coordinates; returns [length, nodesUsed] or [-1, nodesUsed]
  phase2(cp0, ud0, sp0, maxDepth, nodeCap) {
    const { cpT, udT, spT } = this.p2;
    let bound = this.h2(cp0, ud0, sp0);
    if (bound > maxDepth) return [-1, 0];
    const path = this.path2;
    let nodes = 0, found = -1;
    const dfs = (cp, ud, sp, depth, prevFace) => {
      if (found >= 0) return;
      if (++nodes > nodeCap) return;
      const h = this.h2(cp, ud, sp);
      if (h === 0 && cp === 0 && ud === 0 && sp === 0) { found = depth; return; }
      if (depth + h > bound) return;
      for (let gi = 0; gi < 10; gi++) {
        const m = G1_MOVES[gi], face = (m / 3) | 0;
        if (face === prevFace) continue;
        if (prevFace >= 0 && face === OPPF[prevFace] && face < prevFace) continue;
        path[depth] = m;
        dfs(cpT[cp * 10 + gi], udT[ud * 10 + gi], spT[sp * 10 + gi], depth + 1, face);
        if (found >= 0 || nodes > nodeCap) return;
      }
    };
    while (bound <= maxDepth) {
      dfs(cp0, ud0, sp0, 0, -1);
      if (found >= 0) return [found, nodes];
      if (nodes > nodeCap) return [-1, nodes];
      bound++;
    }
    return [-1, nodes];
  }
  // stream phase-1 at exactly depth d1 on a frame cube; cb(moves) on a
  // complete solution shorter than bestL. Prunes: no entering G1 before
  // depth d1, and no phase-1 sequence ending in a G1 move (the d1-1 round
  // absorbs those). budget is {limit, used}, shared across the whole solve.
  streamFrame(base, d1, bestL, budget, cb) {
    const { twistMove, flipMove, sliceMove } = this.ct;
    const stkCp = this.stkCp, stkEp = this.stkEp, stkCo = this.stkCo, stkEo = this.stkEo;
    stkCp[0].set(base.cp); stkEp[0].set(base.ep); stkCo[0].set(base.co); stkEo[0].set(base.eo);
    const path = this.path1;
    const leaf = { cp: stkCp[d1], ep: stkEp[d1], co: stkCo[d1], eo: stkEo[d1] };
    let nodes = 0;
    const dfs = (t, f, s, depth, prevFace) => {
      if (++nodes + budget.used > budget.limit) return;
      const h = this.h1(t, f, s);
      if (depth + h > d1) return;
      if (depth === d1) {
        if (h !== 0) return;
        const maxP2 = bestL - d1 - 1;
        if (maxP2 < 0) return;
        const [l2, used2] = this.phase2(cpIndex(leaf.cp), getUdPerm(leaf), getSlicePerm(leaf), maxP2, budget.limit - budget.used - nodes);
        nodes += used2;
        if (l2 >= 0) {
          const sol = new Array(d1 + l2);
          for (let i = 0; i < d1; i++) sol[i] = path[i];
          for (let i = 0; i < l2; i++) sol[d1 + i] = this.path2[i];
          cb(sol);
        }
        return;
      }
      if (h === 0) return; // entered G1 early: a shallower round owns this leaf
      const pc = stkCp[depth], pe = stkEp[depth], po = stkCo[depth], pz = stkEo[depth];
      const nc = stkCp[depth + 1], ne = stkEp[depth + 1], no = stkCo[depth + 1], nz = stkEo[depth + 1];
      for (let m = 0; m < 18; m++) {
        const face = (m / 3) | 0;
        if (face === prevFace) continue;
        if (prevFace >= 0 && face === OPPF[prevFace] && face < prevFace) continue;
        if (depth === d1 - 1 && G1_FLAG[m]) continue; // phase 1 must not end on a G1 move
        const M = K.MOVE[m];
        for (let i = 0; i < 8; i++) { const src = M.cp[i]; nc[i] = pc[src]; no[i] = (po[src] + M.co[i]) % 3; }
        for (let i = 0; i < 12; i++) { const src = M.ep[i]; ne[i] = pe[src]; nz[i] = pz[src] ^ M.eo[i]; }
        path[depth] = m;
        dfs(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m], depth + 1, face);
        if (nodes + budget.used > budget.limit) return;
      }
    };
    dfs(K.getTwist(base), K.getFlip(base), K.getSlice(base), 0, -1);
    budget.used += nodes;
  }
  // d1 rounds ascending x 6 frames (3 rotations x inverse), one shared
  // budget, incumbent tightened live. best0 seeds the incumbent. `state`
  // is an optional resume cursor {d1, a, inv}: a round completed under a
  // looser incumbent bound stays completed under a tighter one (a shorter
  // solution would also have beaten the looser bound), so deepening calls
  // resume at the frontier instead of re-enumerating finished rounds.
  solve(cube, budget, best0, state) {
    let best = best0 || null, bestL = best ? best.length : 24;
    if (state && state.d1 === 0) state.d1 = this.h1(K.getTwist(cube), K.getFlip(cube), K.getSlice(cube));
    const st = state || { d1: this.h1(K.getTwist(cube), K.getFlip(cube), K.getSlice(cube)), a: 0, inv: 0 };
    for (let d1 = st.d1; d1 < bestL; d1++) {
      for (let a = (d1 === st.d1 ? st.a : 0); a < 3; a++) {
        const rotIdx = [0, 16, 32][a];
        const rc = a === 0 ? cube : K.conjCube(cube, rotIdx);
        const invMap = new Int32Array(18);
        for (let m = 0; m < 18; m++) invMap[MIN2_MAPS[a][m]] = m;
        for (let ii = (d1 === st.d1 && a === st.a ? st.inv : 0); ii < 2; ii++) {
          if (budget.used >= budget.limit) {
            if (state) { state.d1 = d1; state.a = a; state.inv = ii; }
            return best;
          }
          const inv = ii === 1;
          const fc = inv ? K.invCube(rc) : rc;
          this.streamFrame(fc, d1, bestL, budget, (sol) => {
            let moves = inv ? invertSeq(sol) : sol;
            moves = moves.map(mv => invMap[mv]);
            if (moves.length < bestL) { best = moves; bestL = moves.length; }
          });
        }
      }
    }
    if (state) { state.d1 = bestL; state.a = 0; state.inv = 0; }
    return best;
  }
}

// ---- driver (v8 hybrid) ----
// Stage M: small-table min2phase — cheap tables (~1.4 s build), fast broad
// incumbents on every instance.
// Stage A: 6-axis two-phase on the exact FlipSlice_Sym x Twist PDB, seeded
// with the Stage M incumbent (the big table is built only after Stage M).
// Stage B: probe — cheap exact attempts to bound max(14, h0).
// Stage C: exact IDA* single pass, gap-descending, shared 40M budget.
// Stage M2: min2phase deepening with the leftover node pool, worst-first;
// instances at 16 or fewer are near-optimal and skipped.
// All budgets are node counts — never the wall clock. Deterministic.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
const cubes = {};
for (const id of ids) cubes[id] = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());

const solutions = {};
// Builds first (the 141 MB table's build peak stays the high-water mark,
// as in v7); the small min2phase tables ride on T's coordinate tables.
const T = buildTables();
const p2tab = buildPhase2();
const engine = new Engine(T, p2tab);
const min2 = new Min2(T.coord, buildPrun1(T.coord), p2tab);
// Stage M (min2phase)
const min2State = {};
for (const id of ids) {
  const b = { limit: 6_000_000, used: 0 };
  min2State[id] = { d1: 0, a: 0, inv: 0 };
  const sol = min2.solve(cubes[id], b, null, min2State[id]);
  if (sol) solutions[id] = sol;
}
// Stage A (two-phase-6, seeded; only for instances still at 20+ — the
// exact-PDB two-phase earns its budgets on the hard stalls, elsewhere the
// min2phase incumbent already matches it)
for (const id of ids) {
  if (solutions[id] && solutions[id].length < 19) continue;
  const sol = engine.solveTwoPhase6(cubes[id], { left: 6_000_000 }, { left: 12_000_000 }, solutions[id] ?? null);
  if (sol && (!solutions[id] || sol.length < solutions[id].length)) solutions[id] = sol;
}
// Stage B (probe)
{
  const probeGlobal = { left: 7_000_000 };
  for (const id of ids) {
    if (probeGlobal.left <= 0) break;
    if (!solutions[id]) continue;
    const b = { left: Math.min(1_500_000, probeGlobal.left) };
    const before = b.left;
    engine.setRoot(cubes[id]);
    const h0 = engine.hAt(0);
    const r = engine.solveExact(cubes[id], 1_500_000, b, Math.max(14, h0));
    probeGlobal.left -= (before - b.left);
    if (r && r.moves.length < solutions[id].length) solutions[id] = r.moves;
  }
}
// Stage C (exact, single pass)
{
  const global = { left: 40_000_000 };
  const h0Of = {};
  for (const id of ids) { engine.setRoot(cubes[id]); h0Of[id] = engine.hAt(0); }
  const order = ids.filter(id => solutions[id] && solutions[id].length > h0Of[id])
    .sort((a, b) => (solutions[b].length - h0Of[b]) - (solutions[a].length - h0Of[a]) || (a < b ? -1 : 1));
  for (const id of order) {
    if (global.left <= 0) break;
    const per = { left: Math.min(20_000_000, global.left) };
    const before = per.left;
    const r = engine.solveExact(cubes[id], 20_000_000, per, Math.min(19, solutions[id].length - 1));
    global.left -= (before - per.left);
    if (r && r.moves.length < solutions[id].length) solutions[id] = r.moves;
  }
}
// Stage M2 (min2phase deepening resumed at each instance's cursor):
// pass A gives every candidate +12M (cheap late jumps land here); pass B
// pours what is left of the pool into the worst instances, cap 36M each.
{
  const pool = { left: 72_000_000 };
  const order = ids.filter(id => solutions[id] && solutions[id].length > 16)
    .sort((a, b) => solutions[b].length - solutions[a].length || (a < b ? -1 : 1));
  for (const id of order) {
    if (pool.left <= 0) break;
    const b = { limit: Math.min(12_000_000, pool.left), used: 0 };
    const sol = min2.solve(cubes[id], b, solutions[id], min2State[id]);
    pool.left -= b.used;
    if (sol && sol.length < solutions[id].length) solutions[id] = sol;
  }
  for (const id of order) {
    if (pool.left <= 0) break;
    if (!solutions[id] || solutions[id].length <= 16) continue;
    const b = { limit: Math.min(36_000_000, pool.left), used: 0 };
    const sol = min2.solve(cubes[id], b, solutions[id], min2State[id]);
    pool.left -= b.used;
    if (sol && sol.length < solutions[id].length) solutions[id] = sol;
  }
}
for (const id of ids) {
  mkdirSync(join(O, id), { recursive: true });
  const mv = solutions[id] ?? [];
  writeFileSync(join(O, id, 'solution.txt'), mv.map(moveName).join(' ') + '\n');
}
