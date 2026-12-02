// GP-GL command builders + job planner for Silhouette desktop cutters.
import { MATS, ASF_FEED, ASF_DEFAULTS, ASF_AF1, ASF_MAX_SHEETS, asfUnload } from './machines.js';

export const ETX = 0x03, ESC = 0x1b;
export const SU_PER_MM = 20;
const su = mm => Math.round(mm * SU_PER_MM);
const fmt = v => (Math.round(v * 100) / 100).toString();

export const ESCAPES = {
  init: 0x04, status: 0x05, dataStatus: 0x06, pause: 0x07, resume: 0x08, cancel: 0x09,
  fwImmediate: 0x11, fwStatus: 0x12, toolDetect: 0x15, sensors: 0x16,
};

// ---- primitive builders -------------------------------------------------------------
export const cmd = {
  mat: code => `TG${code}`,
  electrostatic: on => `TR0,${on ? 1 : 0}`,
  electrostaticQuery: () => 'TR1',
  orientation: n => [`FN${n}`, `TB50,${n}`],
  asfLoad: (p) => `AF0,${p.feedIn},${p.feedOut},${p.cutterSpeed},${p.distance},${p.asfSpeed},${p.sensorTime}`,
  asfAutoload: (p, short) => short
    ? `AF1,${p.plotterSpeed},${p.sensorDistance},${p.asfSpeed},${p.sensorTime}`
    : `AF1,${p.plotterSpeed},${p.sensorDistance},${p.asfSpeed},${p.sensorTime},${p.moveAmount},${p.feedSpeed}`,
  asfUnload: (len, speed) => `AH0,${len},${speed}`,
  move: (xMm, yMm) => `M${su(yMm)},${su(xMm)}`,
  draw: (xMm, yMm) => `D${su(yMm)},${su(xMm)}`,
  lowerLeft: (xMm, yMm) => `\\${su(yMm)},${su(xMm)}`,
  upperRight: (xMm, yMm) => `Z${su(yMm)},${su(xMm)}`,
  home: () => 'H',
  setOrigin: () => 'SO0',
  version: () => 'FG',
  testCut: () => 'FH',
};

// ---- Auto Sheet Feeder ------------------------------------------------------------------------
// Setup sent before each load (Studio configures orientation/condition before the sheet_feeder_load step).
export const asfPreLoad = () => [cmd.mat(0), ...cmd.orientation(0)];

/** Studio's default feeder parameters for a machine; tune = user overrides (same keys). */
export function asfParams(machine, tune = {}) {
  const fixed = machine.asf === 'a3' ? ASF_FEED.a3 : ASF_FEED.letter; // by feeder model, like Studio
  return {
    af1: { ...ASF_AF1, ...(machine.af1Short ? { sensorDistance: ASF_AF1.sensorDistanceLegacy, sensorTime: ASF_AF1.sensorTimeLegacy } : {}),
           ...(machine.af1Defaults || {}), ...(tune.af1 || {}) },
    af0: { ...ASF_DEFAULTS, ...fixed, ...(tune.af0 || {}) },
  };
}
// AF1 (sensor auto-load) is Studio's default: CutJob_helpers.sheet_feeder_af1 is initialised to true.
// AF0 (fixed distance) is only used via the developer panel's "AF0 Command override".
export function asfLoadCommand(machine, mode, tune) {
  const p = asfParams(machine, tune);
  return mode === 'af0' ? cmd.asfLoad(p.af0) : cmd.asfAutoload(p.af1, machine.af1Short);
}

// Tool / material setup. Follows the sequence inkscape-silhouette has field-tested on Cameo 4/5 + Portrait 4,
// plus APS (tool-up speed) used by Cameo 5 / Portrait 4.
export function toolSetup(machine, mat, { toolHolder = 1, bladeOffsetMm = 0.9, overcut = true } = {}) {
  const t = toolHolder;
  const speed = Math.max(1, Math.min(machine.speedMax, Math.round(mat.speed)));
  const force = Math.max(1, Math.min(machine.forceMax, Math.round(mat.force)));
  const out = [];
  if (machine.family === 'dual') out.push(`J${t}`);
  out.push(`!${speed},${t}`);
  if (machine.aps) out.push('APS30.0'); // "standard" tool-up speed
  out.push(`FX${force},${t}`, `TJ${mat.accel ?? 3}`);
  if (machine.autoblade && mat.depth != null) out.push(`TF${Math.max(1, Math.min(10, Math.round(mat.depth)))},${t}`);
  out.push(`FC${su(bladeOffsetMm)},1,${t}`);
  out.push(`FE0,${t}`);
  if (overcut) out.push(`FF1,0,${t}`, `FF1,1,${t}`);
  return out;
}

// Registration marks: geometry shared by the printer and the cutter.
// Without a mat (Auto Sheet Feeder) the cutter can only bring marks under its sensor while the sheet is still
// held by the pinch rollers, so the bottom mark needs a bigger margin than the others.
export const FEEDER_BOTTOM_INSET_MM = 30;
// Registration marks that read reliably on matless feeder sheets (field-tested on a Portrait 4 + ASF with a
// laser printer): thicker, longer lines and a bottom mark the rollers can still reach.
export const FEEDER_MARKS = { bottomInsetMm: FEEDER_BOTTOM_INSET_MM, thicknessMm: 1.0, lengthMm: 25 };
export const DEFAULT_MARKS = { insetMm: 10, lengthMm: 20, thicknessMm: 0.5 };
export function regmarkSpec(page, rm) {
  const inset = rm.insetMm;
  const bottom = rm.bottomInsetMm ?? inset;
  return {
    originX: inset, originY: inset,
    width: page.w - inset * 2,        // mark-to-mark distance (x)
    height: page.h - inset - bottom,  // mark-to-mark distance (y)
    lengthMm: rm.lengthMm, thicknessMm: rm.thicknessMm, squareMm: 5,
  };
}

// search: 'marks'  → start the search at the mark position (Studio's default: max(0, inset + offset), offset 0)
//         'before' → start 10 mm before the marks (inkscape-silhouette's choice)
//         'edge'   → start at the cutter's origin (top-left of the loaded media), whatever the inset
export function regmarkCommands(spec, search = 'marks') {
  const back = search === 'before' ? 10 : search === 'edge' ? Infinity : 0;
  return [
    'TB50,0', 'TB99', 'TB52,2',
    `TB51,${su(spec.lengthMm)}`, `TB53,${su(spec.thicknessMm)}`, 'TB55,1',
    `TB123,${su(spec.height)},${su(spec.width)},${su(Math.max(spec.originY - back, 0))},${su(Math.max(spec.originX - back, 0))}`,
  ];
}

// Paths (mm, page coordinates) -> M/D commands relative to the regmark origin.
export function pathCommands(paths, origin, { passes = 1, clip = null } = {}) {
  const out = [];
  for (let p = 0; p < passes; p++) {
    for (const path of paths) {
      if (path.length < 2) continue;
      const pts = path.map(([x, y]) => [x - origin.x, y - origin.y]);
      const closed = path.closed !== false;
      out.push(cmd.move(pts[0][0], pts[0][1]));
      for (let i = 1; i < pts.length; i++) out.push(cmd.draw(pts[i][0], pts[i][1]));
      if (closed) {
        out.push(cmd.draw(pts[0][0], pts[0][1]));
        // small overlap so the start point is fully released
        if (pts.length > 1) out.push(cmd.draw(pts[1][0], pts[1][1]));
      }
    }
  }
  return out;
}

/**
 * Build the full job plan.
 * opts: { machine, feed: 'asf'|'es'|'mat'|'none', matKey, material, page, regmarks, asfMode,
 *         sheets: [{ paths, label }] }  one entry per physical sheet, in feed order (max ASF_MAX_SHEETS for the ASF)
 * Each step: {t:'esc', b} | {t:'cmd', c:[...]} | {t:'wait', ok:[codes], msg} | {t:'query', c, label}
 *            {t:'regmark', c:[...]} | {t:'cut', c:[...]} | {t:'prompt', msg} | {t:'sheet', i, n}
 */
export function planJob(o) {
  const { machine, material } = o;
  const steps = [];
  const useRM = o.regmarks.enabled;
  const spec = regmarkSpec(o.page, o.regmarks);
  const origin = useRM ? { x: spec.originX, y: spec.originY } : { x: 0, y: 0 };
  const matKey = o.feed === 'asf' || o.feed === 'none' ? 'none' : o.matKey;
  const mat = MATS[matKey] || MATS.none;

  steps.push({ t: 'esc', b: ESCAPES.init, label: 'initialise' });
  steps.push({ t: 'query', c: cmd.version(), label: 'firmware' });
  // ESC 0x04 makes the cutter re-initialise (it may home the carriage). Anything sent before it reports
  // ready/load again can be dropped, which is what Studio's ":await plotter_status ready,load" guards against.
  steps.push({ t: 'wait', ok: [0, 2], msg: 'Waiting for the cutter to finish starting up…', timeout: 60000 });

  const sheets = o.sheets;
  if (o.feed === 'asf' && sheets.length > ASF_MAX_SHEETS) throw new Error(`The Auto Sheet Feeder holds at most ${ASF_MAX_SHEETS} sheets`);
  for (let s = 0; s < sheets.length; s++) {
    const sheet = sheets[s];
    steps.push({ t: 'sheet', i: s, n: sheets.length, label: sheet.label });
    if (o.feed !== 'asf' && s > 0) {
      steps.push({ t: 'prompt', msg: `Unload the finished sheet, then load ${sheet.label || `sheet ${s + 1}`} (${s + 1} of ${sheets.length}) and press the cutter’s load button.` });
      steps.push({ t: 'wait', ok: [0], msg: 'Waiting for the next sheet to be loaded…', timeout: 600000 });
    } else if (o.feed === 'asf') {
      // Studio picks feed distances by feeder model, not page size: the A4/Letter feeder is always "letter".
      steps.push({ t: 'wait', ok: [0, 2], msg: 'Waiting for the cutter to be ready…', timeout: 60000 });
      // Studio sets up the cutter (condition, orientation) before loading; make sure no mat type is left over
      // from an earlier mat / ES-mat job, or the cutter may treat the incoming sheet as a mat.
      steps.push({ t: 'cmd', c: asfPreLoad(), label: 'prepare for sheet' });
      // AF1 (sensor auto-load) is Studio's default: CutJob_helpers.sheet_feeder_af1 is initialised to true.
      // AF0 (fixed distance) is only used via the developer panel's "AF0 Command override".
      steps.push({ t: 'cmd', c: [asfLoadCommand(machine, o.asfMode, o.asfTune)], label: 'ASF load sheet' });
      steps.push({ t: 'wait', ok: [0], msg: 'Waiting for the sheet feeder to load a sheet…', timeout: 90000 });
    } else if (s === 0) {
      steps.push({ t: 'wait', ok: [0], msg: mat.es
        ? 'Load the ES mat: charge it, then press the load button on the cutter'
        : 'Load the media / mat, then press the load button on the cutter', timeout: 300000 });
    }
    const setup = [cmd.mat(mat.code)];
    if (mat.es) setup.push(cmd.electrostatic(true));
    setup.push(...cmd.orientation(0), ...toolSetup(machine, material));
    steps.push({ t: 'cmd', c: setup, label: 'media + tool setup' });
    if (useRM) steps.push({ t: 'regmark', c: regmarkCommands(spec, o.regmarks.search), label: 'registration mark search' });
    steps.push({ t: 'cut', c: pathCommands(sheet.paths, origin, { passes: material.passes || 1 }), label: 'cutting' });
    steps.push({ t: 'wait', ok: [0], msg: 'Finishing cut…', timeout: 600000 });
    const tail = [];
    if (mat.es) tail.push(cmd.electrostatic(false));
    if (o.feed === 'asf') {
      const u = asfUnload(machine);
      tail.push(cmd.asfUnload(u.length, u.speed));
      steps.push({ t: 'cmd', c: tail, label: 'eject sheet' });
      steps.push({ t: 'wait', ok: [0, 2], msg: 'Ejecting sheet…', timeout: 60000 });
    } else {
      tail.push('L0', '\\0,0', 'M0,0', machine.family === 'dual' ? 'J0' : null, 'FN0', 'TB50,0');
      steps.push({ t: 'cmd', c: tail.filter(Boolean), label: 'park' });
    }
  }
  return steps;
}

export function encodeCommands(list) {
  const enc = new TextEncoder();
  const parts = list.map(c => enc.encode(c));
  const len = parts.reduce((a, p) => a + p.length + 1, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = ETX; }
  return out;
}

// Split encoded command stream into ≤ max byte chunks on ETX boundaries.
export function chunkCommands(list, max = 1024) {
  const chunks = [];
  let cur = [], size = 0;
  for (const c of list) {
    const n = c.length + 1;
    if (size + n > max && cur.length) { chunks.push(cur); cur = []; size = 0; }
    cur.push(c); size += n;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export { fmt };
