// Sheet model helpers: geometry of stickers on a page, registration marks, drawing.
import { traceCut } from './geom/trace.js';
import { regmarkSpec } from './cutter/gpgl.js';

export const PAGES = {
  letter: { w: 215.9, h: 279.4, label: 'Letter 8.5×11"' },
  a4:     { w: 210,   h: 297,   label: 'A4' },
  legal:  { w: 215.9, h: 355.6, label: 'Legal 8.5×14"' },
  half:   { w: 139.7, h: 215.9, label: 'Half letter 5.5×8.5"' },
  '4x6':  { w: 101.6, h: 152.4, label: '4×6" photo' },
};

export const DEFAULT_CUT = { shape: 'contour', offsetMm: 2, cornerMm: 3, smooth: 2, alphaThreshold: 128, removeBg: true, bgTolerance: 40 };
export const DEFAULT_BORDER = { color: '#ffffff', bleedMm: 0.6 };

// ---- trace cache --------------------------------------------------------------------------
// Exact traces are cached per (cut settings, width). While the user is dragging a resize handle we
// return a scaled copy of the nearest cached trace and compute the exact one afterwards.
let interactive = false;
const pending = new Set();
let onTraced = null;
export function setInteractive(v) { interactive = v; }
export function setTraceListener(fn) { onTraced = fn; }

export function designPathsLocal(design, wMm, { exact = false } = {}) {
  const hMm = wMm * design.aspect;
  const ck = JSON.stringify(design.cut);
  const wk = Math.round(wMm * 10);
  if (!design._cache || design._cache.ck !== ck) design._cache = { ck, byW: new Map() };
  const byW = design._cache.byW;
  if (byW.has(wk)) return byW.get(wk);
  if (!exact && byW.size) {
    // approximate: scale nearest
    let best = null, bd = Infinity;
    for (const [k, v] of byW) { const d = Math.abs(k - wk); if (d < bd) { bd = d; best = [k, v]; } }
    const f = wk / best[0];
    if (!pending.has(design.id + ':' + wk)) {
      pending.add(design.id + ':' + wk);
      setTimeout(() => {
        pending.delete(design.id + ':' + wk);
        if (interactive) return;
        designPathsLocal(design, wMm, { exact: true });
        onTraced && onTraced();
      }, 30);
    }
    return best[1].map(p => p.map(([x, y]) => [x * f, y * f]));
  }
  const res = traceCut(design.traceSrc || design.img, { ...design.cut, widthMm: wMm, heightMm: hMm });
  const paths = res.paths.map(p => p.map(([x, y]) => [x - wMm / 2, y - hMm / 2]));
  if (byW.size > 12) byW.delete(byW.keys().next().value);
  byW.set(wk, paths);
  return paths;
}

export function transformPts(pts, s) {
  const a = (s.rot || 0) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
  return pts.map(([x, y]) => [s.x + x * c - y * sn, s.y + x * sn + y * c]);
}

export function stickerWorldPaths(s, design, exact = false) {
  return designPathsLocal(design, s.w, { exact }).map(p => transformPts(p, s));
}

export function stickerBounds(s, design) {
  const hMm = s.w * design.aspect;
  const pts = transformPts([[-s.w / 2, -hMm / 2], [s.w / 2, -hMm / 2], [s.w / 2, hMm / 2], [-s.w / 2, hMm / 2]], s);
  for (const p of stickerWorldPaths(s, design)) pts.push(...p);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

// ---- registration marks + keep-out -------------------------------------------------------------
export function regmarkGeometry(page, rm) {
  const s = regmarkSpec(page, rm);
  const L = s.lengthMm, T = s.thicknessMm, cl = 2; // clearance around marks
  const tl = { x: s.originX, y: s.originY }, tr = { x: s.originX + s.width, y: s.originY }, bl = { x: s.originX, y: s.originY + s.height };
  return {
    spec: s,
    square: { x: tl.x, y: tl.y, w: s.squareMm, h: s.squareMm },
    lines: [
      [[tr.x - L, tr.y + T / 2], [tr.x - T / 2, tr.y + T / 2], [tr.x - T / 2, tr.y + L]],
      [[bl.x + T / 2, bl.y - L], [bl.x + T / 2, bl.y - T / 2], [bl.x + L, bl.y - T / 2]],
    ],
    thickness: T,
    keepOut: [
      { x: tl.x - cl, y: tl.y - cl, w: L + cl * 2, h: L + cl * 2 },
      { x: tr.x - L - cl, y: tr.y - cl, w: L + cl * 2, h: L + cl * 2 },
      { x: bl.x - cl, y: bl.y - L - cl, w: L + cl * 2, h: L + cl * 2 },
    ],
    safe: { x: s.originX, y: s.originY, w: s.width, h: s.height },
  };
}

export function rectsOverlap(a, b) {
  return a.x0 < b.x + b.w && a.x1 > b.x && a.y0 < b.y + b.h && a.y1 > b.y;
}

/** Problems for a sticker: outside safe area / overlapping marks. */
export function stickerIssues(s, design, page, rm) {
  const b = stickerBounds(s, design);
  const issues = [];
  if (rm.enabled) {
    const g = regmarkGeometry(page, rm);
    if (b.x0 < g.safe.x || b.y0 < g.safe.y || b.x1 > g.safe.x + g.safe.w || b.y1 > g.safe.y + g.safe.h) issues.push('outside the registration area');
    if (g.keepOut.some(k => rectsOverlap(b, k))) issues.push('overlaps a registration mark');
  } else if (b.x0 < 0 || b.y0 < 0 || b.x1 > page.w || b.y1 > page.h) issues.push('off the page');
  return issues;
}

// ---- drawing (ctx in mm units) -------------------------------------------------------------
export function tracePath(ctx, paths) {
  ctx.beginPath();
  for (const p of paths) {
    if (!p.length) continue;
    ctx.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
    ctx.closePath();
  }
}

export function drawStickerArt(ctx, s, design, exact = false) {
  const h = s.w * design.aspect;
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate((s.rot || 0) * Math.PI / 180);
  const local = designPathsLocal(design, s.w, { exact });
  if (design.border.color && design.border.color !== 'none' && local.length) {
    ctx.fillStyle = ctx.strokeStyle = design.border.color;
    tracePath(ctx, local);
    ctx.fill('nonzero');
    if (design.border.bleedMm > 0) { ctx.lineWidth = design.border.bleedMm * 2; ctx.lineJoin = 'round'; ctx.stroke(); }
  }
  ctx.drawImage(design.printSrc || design.img, -s.w / 2, -h / 2, s.w, h);
  ctx.restore();
}

export function drawRegmarks(ctx, page, rm) {
  const g = regmarkGeometry(page, rm);
  ctx.save();
  ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';
  ctx.fillRect(g.square.x, g.square.y, g.square.w, g.square.h);
  ctx.lineWidth = g.thickness; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  for (const l of g.lines) { ctx.beginPath(); ctx.moveTo(...l[0]); ctx.lineTo(...l[1]); ctx.lineTo(...l[2]); ctx.stroke(); }
  ctx.restore();
}

/** Render printable art (no regmarks) to a canvas at dpi. */
export function renderSheetRaster(state, designs, dpi = 300) {
  const page = state.page;
  const pxPerMm = dpi / 25.4;
  const W = Math.round(page.w * pxPerMm), H = Math.round(page.h * pxPerMm);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(pxPerMm, pxPerMm);
  for (const s of state.stickers) drawStickerArt(ctx, s, designs.get(s.designId), true);
  return cv;
}

/** All cut paths in page mm. */
export function allCutPaths(state, designs) {
  const out = [];
  for (const s of state.stickers) out.push(...stickerWorldPaths(s, designs.get(s.designId), true));
  return out;
}

/** Order paths to reduce travel (nearest-neighbour from the origin, top-to-bottom bias). */
export function orderPaths(paths) {
  const left = paths.map(p => {
    let cx = 0, cy = 0; for (const [x, y] of p) { cx += x; cy += y; }
    return { p, cx: cx / p.length, cy: cy / p.length };
  });
  const out = []; let cur = [0, 0];
  while (left.length) {
    let bi = 0, bd = Infinity;
    left.forEach((o, i) => { const d = Math.hypot(o.cx - cur[0], (o.cy - cur[1]) * 1.5); if (d < bd) { bd = d; bi = i; } });
    const { p } = left.splice(bi, 1)[0];
    // start each loop at the vertex nearest the current position
    let si = 0, sd = Infinity;
    p.forEach(([x, y], i) => { const d = Math.hypot(x - cur[0], y - cur[1]); if (d < sd) { sd = d; si = i; } });
    const r = p.slice(si).concat(p.slice(0, si));
    out.push(r); cur = r[0];
  }
  return out;
}
