import { PAGES, DEFAULT_CUT, DEFAULT_BORDER, designPathsLocal, transformPts, stickerBounds, stickerIssues,
  regmarkGeometry, drawStickerArt, drawRegmarks, renderSheetRaster, allCutPaths, orderPaths, tracePath,
  setInteractive, setTraceListener, rectsOverlap } from './sheet.js';
import { removeBackground, hasTransparency, makeCanvas } from './geom/trace.js';
import { buildPDF } from './pdf.js';
import { MACHINES, MATS, MATERIALS, machineById, USB_FILTERS, ASF_MAX_SHEETS, ASF_FEED, ASF_DEFAULTS, ASF_AF1, asfUnload } from './cutter/machines.js';
import { planJob, cmd, asfPreLoad, asfLoadCommand, asfParams, regmarkCommands, regmarkSpec, FEEDER_BOTTOM_INSET_MM, FEEDER_MARKS, DEFAULT_MARKS } from './cutter/gpgl.js';
import { WebUSBTransport, WebBluetoothTransport, NativeTransport, SimTransport } from './cutter/transport.js';
import { Cutter, CancelledError } from './cutter/driver.js';
import * as store from './store.js';

const $ = id => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round1 = v => Math.round(v * 10) / 10;

// ============================================================ state
const state = {
  pageKey: 'letter', page: { ...PAGES.letter },
  rm: { enabled: true, insetMm: 10, lengthMm: 20, thicknessMm: 0.5 },
  gap: 3, showCut: true,
  pages: [{ id: 'p1', stickers: [] }], cur: 0,
};
// state.stickers always means "stickers on the page being edited"
Object.defineProperty(state, 'stickers', {
  get() { return this.pages[this.cur].stickers; },
  set(v) { this.pages[this.cur].stickers = v; },
});
const allStickers = () => state.pages.flatMap(p => p.stickers);
const designs = new Map();
let selection = new Set();

const cutCfg = Object.assign({
  machineId: 'portrait4', feed: 'asf', matKey: 'm8_5x12', materialId: 'sticker_white',
  force: 14, speed: 8, depth: 2, passes: 1, accel: 3, asfMode: 'af1', rmSearch: 'marks', copies: 1, reverse: false, cutPages: 'current',
}, store.loadSettings('cutCfg'));
if (!cutCfg.asfModeV2) { cutCfg.asfMode = 'af1'; cutCfg.asfModeV2 = true; } // 0.1.1 and earlier defaulted to AF0

// ============================================================ view
const canvas = $('view'), ctx = canvas.getContext('2d');
const view = { scale: 2, ox: 40, oy: 40 };
let dpr = 1, needsRender = false, simHead = null, simTrail = [];

function resize() {
  const r = canvas.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  render();
}
function fit() {
  const r = canvas.getBoundingClientRect();
  const pad = 28, top = 52, bottom = 44; // room for the page strip and status bar
  view.scale = Math.min((r.width - pad * 2) / state.page.w, (r.height - top - bottom) / state.page.h);
  view.ox = (r.width - state.page.w * view.scale) / 2;
  view.oy = top + (r.height - top - bottom - state.page.h * view.scale) / 2;
  render();
}
const toMm = (px, py) => [(px - view.ox) / view.scale, (py - view.oy) / view.scale];
function render() { if (!needsRender) { needsRender = true; requestAnimationFrame(draw); } }
setTraceListener(render);

function localBounds(s) {
  const d = designs.get(s.designId), h = s.w * d.aspect;
  let x0 = -s.w / 2, y0 = -h / 2, x1 = s.w / 2, y1 = h / 2;
  for (const p of designPathsLocal(d, s.w)) for (const [x, y] of p) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

function draw() {
  needsRender = false;
  const W = canvas.width / dpr, H = canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.translate(view.ox, view.oy); ctx.scale(view.scale, view.scale);
  const px = 1 / view.scale;
  // page
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.18)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, state.page.w, state.page.h); ctx.restore();
  // regmark zones
  if (state.rm.enabled) {
    const g = regmarkGeometry(state.page, state.rm);
    ctx.save();
    ctx.strokeStyle = 'rgba(109,74,255,.35)'; ctx.lineWidth = px; ctx.setLineDash([4 * px, 4 * px]);
    ctx.strokeRect(g.safe.x, g.safe.y, g.safe.w, g.safe.h);
    ctx.setLineDash([]);
    ctx.fillStyle = hatch();
    for (const k of g.keepOut) { ctx.save(); ctx.translate(k.x, k.y); ctx.scale(px, px); ctx.fillRect(0, 0, k.w / px, k.h / px); ctx.restore(); }
    ctx.restore();
    drawRegmarks(ctx, state.page, state.rm);
  }
  // stickers
  const bad = new Set();
  for (const s of state.stickers) {
    const d = designs.get(s.designId);
    drawStickerArt(ctx, s, d);
    if (stickerIssues(s, d, state.page, state.rm).length) bad.add(s.id);
  }
  if (state.showCut) {
    ctx.lineWidth = Math.max(px * 1.2, 0.15); ctx.lineJoin = 'round';
    for (const s of state.stickers) {
      const d = designs.get(s.designId);
      ctx.save(); ctx.translate(s.x, s.y); ctx.rotate((s.rot || 0) * Math.PI / 180);
      ctx.strokeStyle = bad.has(s.id) ? '#e11d48' : '#ff2d8a';
      tracePath(ctx, designPathsLocal(d, s.w)); ctx.stroke(); ctx.restore();
    }
  }
  // simulator trail
  if (simTrail.length > 1) {
    ctx.strokeStyle = 'rgba(26,163,111,.9)'; ctx.lineWidth = px * 2; ctx.beginPath();
    let pen = false;
    for (const [t, x, y] of simTrail) { if (t === 'M' || !pen) { ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y); }
    ctx.stroke();
  }
  if (simHead) {
    ctx.fillStyle = '#1aa36f'; ctx.beginPath(); ctx.arc(simHead[0], simHead[1], 5 * px, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(26,163,111,.4)'; ctx.lineWidth = px; ctx.beginPath();
    ctx.moveTo(simHead[0], 0); ctx.lineTo(simHead[0], state.page.h); ctx.stroke();
  }
  // selection
  for (const s of state.stickers) {
    if (!selection.has(s.id)) continue;
    const b = localBounds(s);
    const pts = transformPts([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]], s);
    ctx.strokeStyle = '#6d4aff'; ctx.lineWidth = 1.5 * px; ctx.setLineDash([]);
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); ctx.stroke();
    if (selection.size === 1) {
      const hs = handles(s);
      ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5 * px;
      ctx.beginPath(); ctx.moveTo(...hs.topMid); ctx.lineTo(...hs.rotate); ctx.stroke();
      for (const [x, y] of [hs.scale]) { ctx.beginPath(); ctx.rect(x - 5 * px, y - 5 * px, 10 * px, 10 * px); ctx.fill(); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(hs.rotate[0], hs.rotate[1], 5.5 * px, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }
  if (marquee) {
    ctx.fillStyle = 'rgba(109,74,255,.08)'; ctx.strokeStyle = '#6d4aff'; ctx.lineWidth = px;
    const [a, b] = marquee; ctx.fillRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
  }
  ctx.restore();
  // status bar
  $('sheetInfo').textContent = `${state.pages.length > 1 ? `Page ${state.cur + 1} of ${state.pages.length} · ` : ''}${PAGES[state.pageKey]?.label || 'Custom'} · ${state.stickers.length} sticker${state.stickers.length === 1 ? '' : 's'} · ${Math.round(view.scale / (96 / 25.4) * 100)}%`;
  $('issues').textContent = bad.size ? `${bad.size} sticker${bad.size > 1 ? 's' : ''} outside the cuttable area` : '';
}

let hatchPat = null;
function hatch() {
  if (hatchPat) return hatchPat;
  const c = makeCanvas(8, 8), x = c.getContext('2d');
  x.strokeStyle = 'rgba(225,29,72,.35)'; x.lineWidth = 1.5; x.beginPath(); x.moveTo(0, 8); x.lineTo(8, 0); x.stroke();
  return (hatchPat = ctx.createPattern(c, 'repeat'));
}

function handles(s) {
  const b = localBounds(s), px = 1 / view.scale;
  const [scale, topMid, rotate] = transformPts([[b.x1, b.y1], [(b.x0 + b.x1) / 2, b.y0], [(b.x0 + b.x1) / 2, b.y0 - 26 * px]], s);
  return { scale, topMid, rotate };
}

function hitSticker(mx, my) {
  for (let i = state.stickers.length - 1; i >= 0; i--) {
    const s = state.stickers[i], b = localBounds(s);
    const a = -(s.rot || 0) * Math.PI / 180, dx = mx - s.x, dy = my - s.y;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    if (lx >= b.x0 && lx <= b.x1 && ly >= b.y0 && ly <= b.y1) return s;
  }
  return null;
}

// ============================================================ pointer interaction
let drag = null, marquee = null, spaceDown = false;
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  const [mx, my] = toMm(sx, sy);
  if (e.button === 1 || spaceDown || e.button === 2) { drag = { mode: 'pan', sx, sy, ox: view.ox, oy: view.oy }; return; }
  if (selection.size === 1) {
    const s = state.stickers.find(t => selection.has(t.id)), hs = handles(s), tol = 9 / view.scale;
    if (Math.hypot(mx - hs.scale[0], my - hs.scale[1]) < tol) {
      drag = { mode: 'scale', s, w0: s.w, d0: Math.hypot(mx - s.x, my - s.y) }; setInteractive(true); return;
    }
    if (Math.hypot(mx - hs.rotate[0], my - hs.rotate[1]) < tol) {
      drag = { mode: 'rotate', s, a0: Math.atan2(my - s.y, mx - s.x), r0: s.rot || 0 }; return;
    }
  }
  const hit = hitSticker(mx, my);
  if (hit) {
    if (e.shiftKey) { selection.has(hit.id) ? selection.delete(hit.id) : selection.add(hit.id); }
    else if (!selection.has(hit.id)) selection = new Set([hit.id]);
    if (e.altKey && selection.has(hit.id)) duplicateSelection(0, true);
    drag = { mode: 'move', mx, my, start: state.stickers.filter(s => selection.has(s.id)).map(s => [s, s.x, s.y]), moved: false };
  } else {
    if (!e.shiftKey) selection.clear();
    marquee = [[mx, my], [mx, my]]; drag = { mode: 'marquee' };
  }
  updatePanel(); render();
});
canvas.addEventListener('pointermove', e => {
  const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  const [mx, my] = toMm(sx, sy);
  if (!drag) {
    let cur = 'default';
    if (selection.size === 1) {
      const s = state.stickers.find(t => selection.has(t.id)), hs = handles(s), tol = 9 / view.scale;
      if (Math.hypot(mx - hs.scale[0], my - hs.scale[1]) < tol) cur = 'nwse-resize';
      else if (Math.hypot(mx - hs.rotate[0], my - hs.rotate[1]) < tol) cur = 'grab';
    }
    if (cur === 'default' && hitSticker(mx, my)) cur = 'move';
    canvas.style.cursor = spaceDown ? 'grab' : cur;
    return;
  }
  if (drag.mode === 'pan') { view.ox = drag.ox + sx - drag.sx; view.oy = drag.oy + sy - drag.sy; }
  else if (drag.mode === 'move') {
    let dx = mx - drag.mx, dy = my - drag.my;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    for (const [s, x, y] of drag.start) { s.x = round1(x + dx); s.y = round1(y + dy); }
    drag.moved = true; updatePanel(true);
  } else if (drag.mode === 'scale') {
    const d = Math.hypot(mx - drag.s.x, my - drag.s.y);
    drag.s.w = clamp(round1(drag.w0 * d / Math.max(drag.d0, 0.1)), 5, 600); updatePanel(true);
  } else if (drag.mode === 'rotate') {
    let a = drag.r0 + (Math.atan2(my - drag.s.y, mx - drag.s.x) - drag.a0) * 180 / Math.PI;
    a = e.shiftKey ? Math.round(a / 15) * 15 : Math.round(a);
    drag.s.rot = ((a % 360) + 360) % 360; updatePanel(true);
  } else if (drag.mode === 'marquee') {
    marquee[1] = [mx, my];
    const x0 = Math.min(marquee[0][0], mx), x1 = Math.max(marquee[0][0], mx), y0 = Math.min(marquee[0][1], my), y1 = Math.max(marquee[0][1], my);
    selection = new Set(state.stickers.filter(s => { const b = stickerBounds(s, designs.get(s.designId)); return b.x0 >= x0 && b.x1 <= x1 && b.y0 >= y0 && b.y1 <= y1; }).map(s => s.id));
    updatePanel();
  }
  render();
});
canvas.addEventListener('pointerup', () => {
  if (drag && ['move', 'scale', 'rotate'].includes(drag.mode) && (drag.mode !== 'move' || drag.moved)) commit();
  if (drag?.mode === 'scale') setInteractive(false);
  drag = null; marquee = null; render();
});
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  // pinch / ctrl+wheel zooms, plain wheel pans (shift+wheel pans sideways)
  if (e.ctrlKey || e.metaKey || e.altKey) zoomAt(sx, sy, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
  else if (e.shiftKey && !e.deltaX) { view.ox -= e.deltaY; render(); }
  else { view.ox -= e.deltaX; view.oy -= e.deltaY; render(); }
}, { passive: false });
function zoomAt(sx, sy, f) {
  const ns = clamp(view.scale * f, 0.3, 40);
  view.ox = sx - (sx - view.ox) * ns / view.scale; view.oy = sy - (sy - view.oy) * ns / view.scale; view.scale = ns; render();
}
$('btnZoomIn').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1.25); };
$('btnZoomOut').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 0.8); };
$('btnZoomFit').onclick = fit;

window.addEventListener('keydown', e => {
  if (e.target.matches('input, select, textarea')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.code === 'Space') { spaceDown = true; canvas.style.cursor = 'grab'; e.preventDefault(); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
  if (mod && e.key.toLowerCase() === 'c') { copySelection(); return; }
  if (mod && e.key.toLowerCase() === 'x') { copySelection(); deleteSelection(); return; }
  if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteClipboard(); return; }
  if (e.key === 'PageDown') { e.preventDefault(); gotoPage(state.cur + 1); return; }
  if (e.key === 'PageUp') { e.preventDefault(); gotoPage(state.cur - 1); return; }
  if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selection = new Set(state.stickers.map(s => s.id)); updatePanel(); render(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { deleteSelection(); return; }
  if (e.key === 'Escape') { selection.clear(); updatePanel(); render(); return; }
  if (e.key.toLowerCase() === 'r' && !mod) { rotateSelection(90); return; }
  const step = e.shiftKey ? 5 : 0.5;
  const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (mv && selection.size) { e.preventDefault(); for (const s of selected()) { s.x = round1(s.x + mv[0]); s.y = round1(s.y + mv[1]); } commitSoon(); updatePanel(true); render(); }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') { spaceDown = false; canvas.style.cursor = 'default'; } });

// ============================================================ designs / stickers
const selected = () => state.stickers.filter(s => selection.has(s.id));

async function loadImage(src) {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  await img.decode();
  return img;
}

async function addDesignFromDataURL(dataURL, name, { id = uid(), cut, border } = {}) {
  const img = await loadImage(dataURL);
  let w = img.naturalWidth, h = img.naturalHeight;
  let traceSrc = img;
  if (!w || !h || /^data:image\/svg/.test(dataURL)) {
    // rasterise vectors for tracing; keep the vector Image for printing
    if (!w || !h) { w = 1024; h = 1024; }
    const s = 1600 / Math.max(w, h);
    const c = makeCanvas(Math.round(w * s), Math.round(h * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    traceSrc = c;
  }
  const probe = makeCanvas(Math.min(256, w), Math.min(256, Math.round(256 * h / w)) || 1);
  probe.getContext('2d').drawImage(img, 0, 0, probe.width, probe.height);
  const opaque = !hasTransparency(probe.getContext('2d').getImageData(0, 0, probe.width, probe.height).data);
  const d = {
    id, name: name || 'Design', srcData: dataURL, img, traceSrc, aspect: h / w, opaque,
    cut: { ...DEFAULT_CUT, ...(cut || {}) }, border: { ...DEFAULT_BORDER, ...(border || {}) },
  };
  refreshPrintSrc(d);
  designs.set(id, d);
  return d;
}

function refreshPrintSrc(d) {
  d.printSrc = (d.opaque && d.cut.removeBg && d.cut.shape === 'contour') ? removeBackground(d.traceSrc, d.cut) || d.img : d.img;
}

async function importFiles(files) {
  const imgs = [...files].filter(f => f.type.startsWith('image/'));
  if (!imgs.length) return;
  for (const f of imgs) {
    const dataURL = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
    try {
      const d = await addDesignFromDataURL(dataURL, f.name.replace(/\.[^.]+$/, ''));
      placeSticker(d);
    } catch (e) { toast(`Couldn’t read ${f.name}`); console.error(e); }
  }
  renderDesigns(); commit(); render();
  toast(`Added ${imgs.length} design${imgs.length > 1 ? 's' : ''}`);
}

function placeSticker(d, at) {
  const long = 50, w = d.aspect > 1 ? long / d.aspect : long;
  const s = { id: uid(), designId: d.id, x: 0, y: 0, w: round1(w), rot: 0 };
  if (at) { s.x = round1(at[0]); s.y = round1(at[1]); }
  else {
    const spot = findFreeSpot(s);
    if (spot) { s.x = spot[0]; s.y = spot[1]; } else { s.x = state.page.w / 2; s.y = state.page.h / 2; }
  }
  state.stickers.push(s);
  selection = new Set([s.id]);
  updatePanel();
  return s;
}

function usableArea() {
  if (state.rm.enabled) { const g = regmarkGeometry(state.page, state.rm); return { rect: g.safe, keepOut: g.keepOut }; }
  const m = 5; return { rect: { x: m, y: m, w: state.page.w - 2 * m, h: state.page.h - 2 * m }, keepOut: [] };
}
function fitsAt(s, ignore = new Set()) {
  const d = designs.get(s.designId), b = stickerBounds(s, d), { rect, keepOut } = usableArea(), g = state.gap;
  if (b.x0 < rect.x || b.y0 < rect.y || b.x1 > rect.x + rect.w || b.y1 > rect.y + rect.h) return false;
  if (keepOut.some(k => rectsOverlap(b, k))) return false;
  const bb = { x: b.x0 - g, y: b.y0 - g, w: b.x1 - b.x0 + 2 * g, h: b.y1 - b.y0 + 2 * g };
  for (const o of state.stickers) {
    if (o === s || ignore.has(o.id)) continue;
    if (rectsOverlap(stickerBounds(o, designs.get(o.designId)), bb)) return false;
  }
  return true;
}
function findFreeSpot(s) {
  const { rect } = usableArea(), d = designs.get(s.designId);
  s.x = 0; s.y = 0;
  const b = stickerBounds(s, d), bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  for (let y = rect.y - b.y0; y + b.y1 <= rect.y + rect.h; y += 2) {
    for (let x = rect.x - b.x0; x + b.x1 <= rect.x + rect.w; x += 2) {
      s.x = round1(x); s.y = round1(y);
      if (fitsAt(s)) return [s.x, s.y];
    }
  }
  void bw; void bh;
  return null;
}

function duplicateSelection(offset = 6, inPlace = false) {
  const copies = selected().map(s => ({ ...s, id: uid(), x: round1(s.x + offset), y: round1(s.y + offset) }));
  if (!copies.length) return;
  state.stickers.push(...copies);
  if (!inPlace) selection = new Set(copies.map(c => c.id));
  else { /* alt-drag: keep originals in place, move the new copies */ selection = new Set(copies.map(c => c.id)); }
  commit(); updatePanel(); render(); renderDesigns();
}
function deleteSelection() {
  if (!selection.size) return;
  state.stickers = state.stickers.filter(s => !selection.has(s.id));
  selection.clear(); commit(); updatePanel(); render(); renderDesigns();
}
function rotateSelection(a) {
  for (const s of selected()) s.rot = ((s.rot || 0) + a) % 360;
  commit(); updatePanel(); render();
}
function fillWithCopies() {
  const t = selected()[0]; if (!t) return;
  const d = designs.get(t.designId), b = stickerBounds(t, d);
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0, g = state.gap, { rect } = usableArea();
  const offX = t.x - b.x0, offY = t.y - b.y0, sx = bw + g, sy = bh + g;
  const gridFrom = (gx, gy) => {
    const out = [];
    for (let y = gy; y + bh <= rect.y + rect.h + 0.01; y += sy)
      for (let x = gx; x + bw <= rect.x + rect.w + 0.01; x += sx) {
        const c = { ...t, id: uid(), x: round1(x + offX), y: round1(y + offY) };
        if (fitsAt(c, new Set(out.map(o => o.id)))) { out.push(c); state.stickers.push(c); }
      }
    state.stickers.splice(state.stickers.length - out.length, out.length);
    return out;
  };
  // candidate 1: grid aligned with the template (template stays put)
  const a = gridFrom(b.x0 - Math.floor((b.x0 - rect.x) / sx) * sx, b.y0 - Math.floor((b.y0 - rect.y) / sy) * sy);
  // candidate 2: grid aligned to the usable area, with the template moved into it
  const ox = t.x, oy = t.y;
  let bCopies = [];
  const spot = (() => { for (let y = rect.y; y + bh <= rect.y + rect.h + 0.01; y += sy) for (let x = rect.x; x + bw <= rect.x + rect.w + 0.01; x += sx) {
    t.x = round1(x + offX); t.y = round1(y + offY); if (fitsAt(t)) return true; } return false; })();
  if (spot) bCopies = gridFrom(rect.x, rect.y);
  if (bCopies.length > a.length) state.stickers.push(...bCopies);
  else { t.x = ox; t.y = oy; state.stickers.push(...a); }
  const added = Math.max(a.length, bCopies.length);
  commit(); render(); renderDesigns(); updatePanel();
  toast(added ? `Added ${added} cop${added === 1 ? 'y' : 'ies'}` : 'No free space left for another copy');
}
function arrangeRows() {
  const { rect, keepOut } = usableArea(), g = state.gap;
  let x = rect.x, y = rect.y, rowH = 0, overflow = 0;
  for (const s of state.stickers) {
    const d = designs.get(s.designId);
    const b = stickerBounds(s, d), bw = b.x1 - b.x0, bh = b.y1 - b.y0, ox = s.x - b.x0, oy = s.y - b.y0;
    for (let guard = 0; guard < 500; guard++) {
      if (x + bw > rect.x + rect.w + 0.01) { x = rect.x; y += rowH + g; rowH = 0; }
      const cand = { x0: x, y0: y, x1: x + bw, y1: y + bh };
      const k = keepOut.find(k => rectsOverlap(cand, k));
      if (k) { x = k.x + k.w + 0.01; continue; }
      break;
    }
    if (y + bh > rect.y + rect.h + 0.01) overflow++;
    s.x = round1(x + ox); s.y = round1(y + oy);
    x += bw + g; rowH = Math.max(rowH, bh);
  }
  commit(); render();
  toast(overflow ? `${overflow} sticker${overflow > 1 ? 's' : ''} didn’t fit on the sheet` : 'Arranged');
}

// ============================================================ pages
function renderPages() {
  const bar = $('pageTabs'); bar.innerHTML = '';
  state.pages.forEach((pg, i) => {
    const b = document.createElement('button');
    b.className = 'pg' + (i === state.cur ? ' on' : '');
    b.textContent = i + 1;
    b.title = `Page ${i + 1} · ${pg.stickers.length} sticker${pg.stickers.length === 1 ? '' : 's'}`;
    b.onclick = () => gotoPage(i);
    bar.appendChild(b);
  });
  $('pageCount').textContent = `${state.pages.length}/${ASF_MAX_SHEETS}`;
  $('btnPageAdd').disabled = $('btnPageDup').disabled = state.pages.length >= ASF_MAX_SHEETS;
  $('btnPageDel').disabled = state.pages.length <= 1;
  syncCutUI();
}
function gotoPage(i) {
  state.cur = clamp(i, 0, state.pages.length - 1);
  selection.clear(); updatePanel(); renderPages(); render(); commitSoon();
}
function addPage(copyCurrent) {
  if (state.pages.length >= ASF_MAX_SHEETS) { toast(`The sheet feeder takes at most ${ASF_MAX_SHEETS} sheets`); return; }
  const stickers = copyCurrent ? state.stickers.map(s => ({ ...s, id: uid() })) : [];
  state.pages.splice(state.cur + 1, 0, { id: uid(), stickers });
  state.cur++; selection.clear(); commit(); updatePanel(); renderPages(); renderDesigns(); render();
}
async function deletePage() {
  if (state.pages.length <= 1) return;
  if (state.stickers.length && !await confirmDialog(`Delete page ${state.cur + 1}?`, `Its ${state.stickers.length} sticker(s) are removed too.`, 'Delete')) return;
  state.pages.splice(state.cur, 1);
  state.cur = Math.min(state.cur, state.pages.length - 1);
  selection.clear(); commit(); updatePanel(); renderPages(); renderDesigns(); render();
}
$('btnPageAdd').onclick = () => addPage(false);
$('btnPageDup').onclick = () => addPage(true);
$('btnPageDel').onclick = deletePage;
$('btnPagePrev').onclick = () => gotoPage(state.cur - 1);
$('btnPageNext').onclick = () => gotoPage(state.cur + 1);

let clipboard = [];
function copySelection() { clipboard = selected().map(s => ({ ...s })); if (clipboard.length) toast(`Copied ${clipboard.length} sticker${clipboard.length > 1 ? 's' : ''}`); }
function pasteClipboard() {
  if (!clipboard.length) return;
  const sameSpotTaken = clipboard.some(c => state.stickers.some(s => Math.abs(s.x - c.x) < 0.5 && Math.abs(s.y - c.y) < 0.5));
  const off = sameSpotTaken ? 6 : 0;
  const pasted = clipboard.filter(c => designs.has(c.designId)).map(c => ({ ...c, id: uid(), x: round1(c.x + off), y: round1(c.y + off) }));
  state.stickers.push(...pasted); selection = new Set(pasted.map(p => p.id));
  commit(); updatePanel(); renderPages(); renderDesigns(); render();
}

// ============================================================ design list
function renderDesigns() {
  const list = $('designList'); list.innerHTML = '';
  $('designCount').textContent = designs.size ? designs.size : '';
  for (const d of designs.values()) {
    const n = allStickers().filter(s => s.designId === d.id).length;
    const el = document.createElement('div');
    el.className = 'design'; el.draggable = true; el.title = 'Click to add to the sheet, or drag onto it';
    el.innerHTML = `<img alt=""><span class="name"></span>${n ? `<span class="count">${n}</span>` : ''}<button class="x" title="Remove design">×</button>`;
    el.querySelector('img').src = d.srcData;
    el.querySelector('.name').textContent = d.name;
    el.addEventListener('click', e => {
      if (e.target.classList.contains('x')) return;
      placeSticker(d); commit(); render(); renderDesigns();
    });
    el.addEventListener('dragstart', e => e.dataTransfer.setData('text/x-design', d.id));
    el.querySelector('.x').addEventListener('click', async () => {
      if (n && !await confirmDialog('Remove design?', `This also removes its ${n} sticker${n > 1 ? 's' : ''} from the sheet.`, 'Remove')) return;
      designs.delete(d.id);
      for (const pg of state.pages) pg.stickers = pg.stickers.filter(s => s.designId !== d.id);
      selection = new Set([...selection].filter(id => state.stickers.some(s => s.id === id)));
      history.length = 0; histPos = -1; commit(); renderDesigns(); updatePanel(); render();
    });
    list.appendChild(el);
  }
  $('dropHint').querySelector('p').innerHTML = designs.size
    ? 'Drop more art here'
    : 'Drop sticker art here<br><span class="muted">PNG with transparency works best. Plain backgrounds are removed automatically.</span><br><button class="btn small" id="btnSample" style="margin-top:10px">Try a sample</button>';
  $('btnSample')?.addEventListener('click', addSample);
}

// file inputs + drag & drop
$('fileInput').addEventListener('change', e => { importFiles(e.target.files); e.target.value = ''; });
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const designId = e.dataTransfer.getData('text/x-design');
  const r = canvas.getBoundingClientRect();
  if (designId && designs.has(designId)) {
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      placeSticker(designs.get(designId), toMm(e.clientX - r.left, e.clientY - r.top)); commit(); render(); renderDesigns();
    }
    return;
  }
  if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
});
window.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) importFiles(files);
});

// ============================================================ panels
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x.dataset.tab === t));
  document.querySelectorAll('.tabpane').forEach(x => x.classList.toggle('active', x.dataset.pane === t));
}

function updatePanel(fast) {
  const sel = selected();
  $('noSel').hidden = !!sel.length; $('selPane').hidden = !sel.length;
  if (!sel.length) return;
  const s = sel[0], d = designs.get(s.designId);
  $('selCount').textContent = sel.length > 1 ? `· ${sel.length} selected` : `· ${d.name}`;
  setVal('inW', round1(s.w)); setVal('inH', round1(s.w * d.aspect)); setVal('inX', round1(s.x)); setVal('inY', round1(s.y)); setVal('inR', Math.round(s.rot || 0));
  if (fast) return;
  document.querySelectorAll('#segShape button').forEach(b => b.classList.toggle('on', b.dataset.v === d.cut.shape));
  setVal('inOffset', d.cut.offsetMm); $('oOffset').textContent = `${d.cut.offsetMm} mm`;
  setVal('inCorner', d.cut.cornerMm); $('oCorner').textContent = `${d.cut.cornerMm} mm`;
  setVal('inSmooth', d.cut.smooth); $('oSmooth').textContent = ['off', 'low', 'medium', 'high', 'max'][d.cut.smooth];
  $('rowCorner').hidden = d.cut.shape !== 'rounded'; $('rowSmooth').hidden = d.cut.shape !== 'contour';
  $('inRemoveBg').checked = d.cut.removeBg;
  setVal('inTol', d.cut.bgTolerance); $('oTol').textContent = d.cut.bgTolerance;
  setVal('inAlpha', d.cut.alphaThreshold); $('oAlpha').textContent = d.cut.alphaThreshold;
  document.querySelectorAll('#borderSwatches button').forEach(b => b.classList.toggle('on', b.dataset.c === d.border.color));
  if (d.border.color !== 'none') setVal('inBorderColor', d.border.color);
  setVal('inBleed', d.border.bleedMm); $('oBleed').textContent = `${d.border.bleedMm} mm`;
}
function setVal(id, v) { const el = $(id); if (document.activeElement !== el) el.value = v; }

function onNum(id, fn) {
  const el = $(id);
  el.addEventListener('input', () => { const v = parseFloat(el.value); if (Number.isFinite(v)) { fn(v); render(); } });
  el.addEventListener('change', () => { commit(); updatePanel(); });
}
onNum('inW', v => { for (const s of selected()) s.w = clamp(v, 5, 600); });
onNum('inH', v => { for (const s of selected()) s.w = clamp(v / designs.get(s.designId).aspect, 5, 600); setVal('inW', round1(selected()[0].w)); });
onNum('inX', v => { const s = selected(); const dx = v - s[0].x; for (const t of s) t.x = round1(t.x + dx); });
onNum('inY', v => { const s = selected(); const dy = v - s[0].y; for (const t of s) t.y = round1(t.y + dy); });
onNum('inR', v => { for (const s of selected()) s.rot = ((v % 360) + 360) % 360; });
$('btnRot90').onclick = () => rotateSelection(90);
$('btnDup').onclick = () => duplicateSelection();
$('btnDel').onclick = deleteSelection;
$('btnFill').onclick = fillWithCopies;

const selDesigns = () => [...new Set(selected().map(s => s.designId))].map(id => designs.get(id));
function setCut(patch, reprint) {
  for (const d of selDesigns()) { Object.assign(d.cut, patch); if (reprint) refreshPrintSrc(d); }
  updatePanel(); render(); commitSoon();
}
document.querySelectorAll('#segShape button').forEach(b => b.onclick = () => setCut({ shape: b.dataset.v }, true));
function onRange(id, key, out, fmt, reprint) {
  $(id).addEventListener('input', e => { const v = parseFloat(e.target.value); $(out).textContent = fmt(v); setCut({ [key]: v }, reprint); });
}
onRange('inOffset', 'offsetMm', 'oOffset', v => `${v} mm`);
onRange('inCorner', 'cornerMm', 'oCorner', v => `${v} mm`);
onRange('inSmooth', 'smooth', 'oSmooth', v => ['off', 'low', 'medium', 'high', 'max'][v]);
onRange('inTol', 'bgTolerance', 'oTol', v => v, true);
onRange('inAlpha', 'alphaThreshold', 'oAlpha', v => v);
$('inRemoveBg').onchange = e => setCut({ removeBg: e.target.checked }, true);
function setBorder(patch) { for (const d of selDesigns()) Object.assign(d.border, patch); updatePanel(); render(); commitSoon(); }
document.querySelectorAll('#borderSwatches button').forEach(b => b.onclick = () => setBorder({ color: b.dataset.c }));
$('inBorderColor').oninput = e => setBorder({ color: e.target.value });
$('inBleed').oninput = e => { $('oBleed').textContent = `${e.target.value} mm`; setBorder({ bleedMm: parseFloat(e.target.value) }); };

// sheet tab
for (const [k, p] of Object.entries(PAGES)) $('inPage').add(new Option(p.label, k));
$('inPage').onchange = e => { state.pageKey = e.target.value; state.page = { ...PAGES[state.pageKey] }; commit(); fit(); syncCutUI(); };
$('inShowCut').onchange = e => { state.showCut = e.target.checked; render(); };
$('inRM').onchange = e => { state.rm.enabled = e.target.checked; commit(); render(); };
onNum('inRMInset', v => { state.rm.insetMm = clamp(v, 5, 30); });
onNum('inRMBottom', v => { state.rm.bottomInsetMm = clamp(v, 5, 60); });
function applyFeederMarks() { Object.assign(state.rm, FEEDER_MARKS); syncSheetUI(); commit(); render(); }
$('btnRMFeeder').onclick = () => { applyFeederMarks(); toast('Feeder marks set (1 mm thick, 25 mm long, 30 mm bottom inset). Reprint the sheet.'); };
// marks still at the plain mat defaults (i.e. the user hasn't customised them)
const marksAreDefault = () => state.rm.insetMm === DEFAULT_MARKS.insetMm && state.rm.lengthMm === DEFAULT_MARKS.lengthMm &&
  state.rm.thicknessMm === DEFAULT_MARKS.thicknessMm && (state.rm.bottomInsetMm ?? state.rm.insetMm) === DEFAULT_MARKS.insetMm;
onNum('inRMLen', v => { state.rm.lengthMm = clamp(v, 10, 30); });
onNum('inRMThick', v => { state.rm.thicknessMm = clamp(v, 0.3, 1.5); });
onNum('inGap', v => { state.gap = clamp(v, 0, 20); });
$('btnArrange').onclick = arrangeRows;
$('btnClear').onclick = async () => {
  if (!state.stickers.length || await confirmDialog('Clear the sheet?', 'All stickers are removed from the sheet. Designs stay in the library.', 'Clear')) {
    state.stickers = []; selection.clear(); commit(); render(); renderDesigns(); updatePanel();
  }
};
function syncSheetUI() {
  $('inPage').value = state.pageKey; $('inRM').checked = state.rm.enabled;
  setVal('inRMInset', state.rm.insetMm); setVal('inRMBottom', state.rm.bottomInsetMm ?? state.rm.insetMm); setVal('inRMLen', state.rm.lengthMm); setVal('inRMThick', state.rm.thicknessMm); setVal('inGap', state.gap);
}

// ============================================================ history + persistence
const history = []; let histPos = -1, commitTimer = null;
function snapshot() {
  return JSON.stringify({ pageKey: state.pageKey, page: state.page, rm: state.rm, gap: state.gap, pages: state.pages, cur: state.cur,
    designs: [...designs.values()].map(d => ({ id: d.id, cut: d.cut, border: d.border })) });
}
function commit() {
  clearTimeout(commitTimer);
  const s = snapshot();
  if (history[histPos] === s) return;
  history.splice(histPos + 1); history.push(s); if (history.length > 100) history.shift(); histPos = history.length - 1;
  updateUndoButtons(); autosave(); renderPages();
}
function commitSoon() { clearTimeout(commitTimer); commitTimer = setTimeout(commit, 400); }
function restore(s) {
  const o = JSON.parse(s);
  Object.assign(state, { pageKey: o.pageKey, page: o.page, rm: o.rm, gap: o.gap,
    pages: o.pages.map(pg => ({ ...pg, stickers: pg.stickers.filter(t => designs.has(t.designId)) })), cur: Math.min(o.cur, o.pages.length - 1) });
  for (const dd of o.designs) { const d = designs.get(dd.id); if (d) { const rp = d.cut.removeBg !== dd.cut.removeBg || d.cut.bgTolerance !== dd.cut.bgTolerance || d.cut.shape !== dd.cut.shape; d.cut = { ...dd.cut }; d.border = { ...dd.border }; if (rp) refreshPrintSrc(d); } }
  selection = new Set([...selection].filter(id => state.stickers.some(t => t.id === id)));
  syncSheetUI(); updatePanel(); renderDesigns(); renderPages(); render(); autosave();
}
function undo() { if (histPos > 0) { histPos--; restore(history[histPos]); updateUndoButtons(); } }
function redo() { if (histPos < history.length - 1) { histPos++; restore(history[histPos]); updateUndoButtons(); } }
function updateUndoButtons() { $('btnUndo').disabled = histPos <= 0; $('btnRedo').disabled = histPos >= history.length - 1; }
$('btnUndo').onclick = undo; $('btnRedo').onclick = redo;

function projectJSON() {
  return { app: 'sticker-studio', version: 2, pageKey: state.pageKey, page: state.page, rm: state.rm, gap: state.gap, pages: state.pages, cur: state.cur,
    designs: [...designs.values()].map(d => ({ id: d.id, name: d.name, src: d.srcData, cut: d.cut, border: d.border })) };
}
async function loadProject(p) {
  if (!p || p.app !== 'sticker-studio') throw new Error('Not a Sticker Studio project');
  designs.clear();
  for (const d of p.designs) await addDesignFromDataURL(d.src, d.name, { id: d.id, cut: d.cut, border: d.border });
  const pages = p.pages?.length ? p.pages : [{ id: 'p1', stickers: p.stickers || [] }]; // v1 files had one page
  Object.assign(state, { pageKey: p.pageKey || 'letter', page: p.page || { ...PAGES.letter }, rm: { ...state.rm, ...p.rm }, gap: p.gap ?? 3,
    pages: pages.slice(0, ASF_MAX_SHEETS), cur: Math.min(p.cur || 0, pages.length - 1) });
  selection.clear(); history.length = 0; histPos = -1;
  syncSheetUI(); renderDesigns(); renderPages(); updatePanel(); commit(); fit(); syncCutUI();
}
let saveTimer = null;
function autosave() { clearTimeout(saveTimer); saveTimer = setTimeout(() => store.saveProject(projectJSON()).catch(() => {}), 800); }
function saveProject() {
  const blob = new Blob([JSON.stringify(projectJSON())], { type: 'application/json' });
  download(blob, `stickers-${new Date().toISOString().slice(0, 10)}.stickers`);
}
$('btnSave').onclick = saveProject;
$('btnOpen').onclick = () => $('openInput').click();
$('openInput').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { await loadProject(JSON.parse(await f.text())); toast('Project opened'); } catch (err) { alertDialog('Couldn’t open project', err.message); }
};
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ============================================================ print
// pages that have something on them (empty pages are skipped when printing and cutting)
const filledPages = () => state.pages.map((p, i) => i).filter(i => state.pages[i].stickers.length);
const copies = () => clamp(Math.round(cutCfg.copies) || 1, 1, ASF_MAX_SHEETS);
const pageLabel = i => state.pages.length > 1 ? `page ${i + 1}/${state.pages.length}` : '';
// collated sheet list: [p1, p2, p3, p1, p2, p3, ...] as page indices
function collate(pageIdx) { const out = []; for (let c = 0; c < copies(); c++) out.push(...pageIdx); return out; }

async function makePDF() {
  const pages = filledPages();
  if (!pages.length) { toast('Add some stickers first'); return null; }
  const sheets = collate(pages);
  jobStatus(`Rendering ${pages.length} page${pages.length > 1 ? 's' : ''} for print…`);
  const blob = await buildPDF({
    page: state.page, rm: state.rm, count: pages.length,
    render: async i => renderSheetRaster({ page: state.page, stickers: state.pages[pages[i]].stickers }, designs, 300),
    order: sheets.map(pi => pages.indexOf(pi)), labels: pages.map(pageLabel),
    onProgress: (d, n) => jobStatus(`Rendering page ${d}/${n} for print…`),
  });
  jobStatus(`PDF ready: ${sheets.length} sheet${sheets.length > 1 ? 's' : ''}.`, 'ok');
  return blob;
}
$('btnPdf').onclick = async () => { const b = await makePDF(); if (b) download(b, 'sticker-sheet.pdf'); };
$('btnPrint').onclick = async () => {
  const w = window.open('', '_blank');
  const b = await makePDF(); if (!b) { w?.close(); return; }
  const url = URL.createObjectURL(b);
  if (w) w.location.href = url; else download(b, 'sticker-sheet.pdf');
};

// ============================================================ cutter
let transport = null, cutter = null, pollTimer = null, jobRunning = false, paused = false;
const logEl = $('log');
function log(msg, cls = 'sys') {
  const line = document.createElement('div'); line.className = cls;
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  logEl.appendChild(line); while (logEl.childNodes.length > 600) logEl.firstChild.remove();
  logEl.scrollTop = logEl.scrollHeight;
}

for (const m of MACHINES) $('inMachine').add(new Option(m.name, m.id));
for (const m of MATERIALS) $('inMaterial').add(new Option(m.name, m.id));
$('inMaterial').add(new Option('Custom', 'custom'));
const machine = () => machineById(cutCfg.machineId);

function syncCutUI() {
  const m = machine();
  $('inMachine').value = m.id;
  if (cutCfg.feed === 'es' && !m.es) cutCfg.feed = 'mat';
  document.querySelectorAll('#segFeed button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === cutCfg.feed);
    b.disabled = (b.dataset.v === 'es' && !m.es) || (b.dataset.v === 'asf' && !m.asf);
  });
  $('feedAsf').classList.toggle('show', cutCfg.feed === 'asf');
  $('feedMat').classList.toggle('show', cutCfg.feed === 'mat');
  $('feedEs').classList.toggle('show', cutCfg.feed === 'es');
  $('feedPages').classList.toggle('show', cutCfg.feed !== 'asf' && state.pages.length > 1);
  $('inCutPages').value = cutCfg.cutPages; $('inReverse').checked = !!cutCfg.reverse;
  const nFilled = filledPages().length, total = nFilled * copies();
  const asfSum = $('asfSummary');
  asfSum.textContent = nFilled ? `${nFilled} page${nFilled > 1 ? 's' : ''} × ${copies()} cop${copies() > 1 ? 'ies' : 'y'} = ${total} sheet${total > 1 ? 's' : ''}` +
    (total > ASF_MAX_SHEETS ? ` (over the ${ASF_MAX_SHEETS}-sheet limit)` : ` of ${ASF_MAX_SHEETS} max`) : 'No stickers to cut yet';
  asfSum.classList.toggle('err', total > ASF_MAX_SHEETS);
  $('printSummary').textContent = nFilled ? `${total} sheet${total > 1 ? 's' : ''} to print` +
    (nFilled < state.pages.length ? ` (${state.pages.length - nFilled} empty page${state.pages.length - nFilled > 1 ? 's' : ''} skipped)` : '') : '';
  const matSel = $('inMat'); matSel.innerHTML = '';
  for (const k of m.mats.filter(k => !MATS[k].es && k !== 'none')) matSel.add(new Option(MATS[k].label, k));
  if (![...matSel.options].some(o => o.value === cutCfg.matKey)) cutCfg.matKey = matSel.options[0]?.value;
  matSel.value = cutCfg.matKey;
  $('inMaterial').value = cutCfg.materialId;
  setVal('inForce', cutCfg.force); setVal('inSpeed', cutCfg.speed); setVal('inDepth', cutCfg.depth); setVal('inPasses', cutCfg.passes);
  $('inForce').max = m.forceMax; $('inSpeed').max = cutCfg.feed === 'es' ? Math.min(10, m.speedMax) : m.speedMax;
  $('inAsfMode').value = cutCfg.asfMode; setVal('inCopies', cutCfg.copies);
  if (!$('asfTune').contains(document.activeElement)) renderAsfTune();
  $('asfModeHint').innerHTML = cutCfg.asfMode === 'af1'
    ? '<b>Auto-load</b> is what Silhouette Studio uses: the feeder pushes the sheet until its sensor detects the edge, then the cutter pulls it in and lines it up. Start with this one.'
    : '<b>Fixed distance</b> pulls each sheet in a set distance without waiting for the feeder’s sensor. Studio only uses this as a developer override, so try it only if auto-load misbehaves.';
  const connected = !!transport?.connected;
  $('btnCut').disabled = !connected || jobRunning;
  $('btnPause').disabled = !jobRunning; $('btnCancel').disabled = !jobRunning;
  $('btnAsfLoad').disabled = $('btnAsfEject').disabled = $('btnRMTest').disabled = !connected || jobRunning;
  $('inRMSearch').value = rmSearch();
  $('btnConnect').hidden = $('btnBle').hidden = $('btnSim').hidden = connected; $('btnDisconnect').hidden = !connected;
  $('btnNative').hidden = connected || !nativeInfo?.direct;
  $('machineInfo').hidden = !connected;
  store.saveSettings('cutCfg', cutCfg);
}
$('inMachine').onchange = e => { cutCfg.machineId = e.target.value; syncCutUI(); };
function setFeed(v) {
  cutCfg.feed = v;
  if (v === 'asf' && marksAreDefault()) {
    applyFeederMarks();
    toast('Switched to feeder registration marks (thicker, higher bottom mark). Print the sheet after this.');
  }
  syncCutUI();
}
document.querySelectorAll('#segFeed button').forEach(b => b.onclick = () => setFeed(b.dataset.v));
// mark search start is kept per feed: sheets from the feeder sit further in, so search from the edge there
const rmSearch = () => cutCfg.feed === 'asf' ? (cutCfg.rmSearchAsf || 'edge') : (cutCfg.rmSearch || 'marks');
$('inMat').onchange = e => { cutCfg.matKey = e.target.value; syncCutUI(); };
$('inMaterial').onchange = e => {
  cutCfg.materialId = e.target.value;
  const m = MATERIALS.find(x => x.id === cutCfg.materialId);
  if (m) Object.assign(cutCfg, { force: m.force, speed: m.speed, depth: m.depth, passes: m.passes, accel: m.accel });
  syncCutUI();
};
for (const [id, key] of [['inForce', 'force'], ['inSpeed', 'speed'], ['inDepth', 'depth'], ['inPasses', 'passes'], ['inCopies', 'copies']]) {
  $(id).addEventListener('change', e => {
    const v = parseFloat(e.target.value); if (!Number.isFinite(v)) return;
    cutCfg[key] = v;
    if (['force', 'speed', 'depth', 'passes'].includes(key)) cutCfg.materialId = matchesPreset() ? cutCfg.materialId : 'custom';
    syncCutUI();
  });
}
function matchesPreset() {
  const m = MATERIALS.find(x => x.id === cutCfg.materialId);
  return m && m.force === cutCfg.force && m.speed === cutCfg.speed && m.depth === cutCfg.depth && m.passes === cutCfg.passes;
}
$('inAsfMode').onchange = e => { cutCfg.asfMode = e.target.value; syncCutUI(); };
$('inReverse').onchange = e => { cutCfg.reverse = e.target.checked; syncCutUI(); };
$('inCutPages').onchange = e => { cutCfg.cutPages = e.target.value; syncCutUI(); };

function setConn(text, cls) {
  $('connText').textContent = text;
  $('connPill').className = 'conn ' + (cls || '');
}
function jobStatus(text, cls = '') { const el = $('jobStatus'); el.textContent = text; el.className = 'status-line ' + cls; }

async function connectUSB() {
  if (!WebUSBTransport.supported()) {
    alertDialog('WebUSB not available', 'This browser can’t talk to USB devices. Use Chrome, Edge or another Chromium browser on desktop.\n\nThe page must also be served over HTTPS (GitHub Pages is fine) or from localhost.');
    return;
  }
  try {
    transport = new WebUSBTransport(log);
    const m = await transport.connect();
    await afterConnect(m, false);
  } catch (e) {
    transport = null;
    if (e.name === 'NotFoundError') return; // chooser cancelled
    log(e.message, 'err');
    alertDialog('Couldn’t connect over USB', e.message + (WebBluetoothTransport.supported() ? '\n\nTip: Bluetooth needs no drivers. Try the Bluetooth button instead.' : ''));
  }
}
async function connectBLE() {
  if (!WebBluetoothTransport.supported()) {
    alertDialog('Web Bluetooth not available', 'Use Chrome or Edge on Windows, macOS, ChromeOS or Android.\n\nOn Linux, Web Bluetooth is behind a Chrome flag: open chrome://flags, enable “Experimental Web Platform features”, and restart Chrome.');
    return;
  }
  try {
    transport = new WebBluetoothTransport(log);
    transport.onDisconnect = () => { if (transport?.connected === false) disconnect(); };
    const m = await transport.connect();
    await afterConnect(m, false, 'Bluetooth');
  } catch (e) {
    transport = null;
    if (e.name === 'NotFoundError' && /cancel/i.test(e.message)) return; // chooser cancelled
    log(e.message, 'err'); alertDialog('Couldn’t connect over Bluetooth', e.message);
  }
}
async function connectSim() {
  simTrail = []; simHead = null;
  transport = new SimTransport(log, cutCfg.machineId, {
    onMotion: (t, x, y) => {
      const o = state.rm.enabled ? regmarkGeometry(state.page, state.rm).spec : { originX: 0, originY: 0 };
      const p = [x + o.originX, y + o.originY];
      simHead = p; simTrail.push([t, ...p]); if (simTrail.length > 20000) simTrail.splice(0, 5000);
      render();
    },
  });
  await transport.connect();
  await afterConnect(transport.machine, true);
}
async function afterConnect(m, sim, via = 'USB') {
  cutter = new Cutter(transport, log);
  if (m) cutCfg.machineId = m.id;
  const fw = await cutter.identify().catch(() => null);
  if (!m && fw) {
    const guess = MACHINES.find(x => fw.toLowerCase().replace(/\s/g, '').includes(x.name.toLowerCase().replace(/\s/g, '')));
    if (guess) cutCfg.machineId = guess.id;
  }
  const viaAsf = !!transport.viaAsf;
  if (viaAsf) { setFeed('asf'); log('Connected through the Auto Sheet Feeder', 'sys'); }
  $('miName').textContent = machine().name + (sim ? ' (simulated)' : '') + (viaAsf ? ' + Auto Sheet Feeder' : '');
  $('miFw').textContent = fw || '–';
  setConn(sim ? `Simulator · ${machine().name}` : `${machine().name}${viaAsf ? ' + feeder' : ''} · ${via}`, sim ? 'on sim' : 'on');
  jobStatus('Ready. Print the sheet, then start cutting.');
  syncCutUI(); startPoll();
}
async function disconnect() {
  stopPoll();
  try { await transport?.close(); } catch {}
  transport = null; cutter = null; simHead = null; simTrail = [];
  setConn('No cutter'); jobStatus('Disconnected.'); syncCutUI(); render();
}
$('btnConnect').onclick = connectUSB;
$('btnSim').onclick = connectSim;
$('btnBle').onclick = connectBLE;
$('btnNative').onclick = connectNative;

// The feeder is its own USB device between the computer and the cutter; commands sent straight to the cutter
// (USB to the cutter, or Bluetooth) never reach it.
async function confirmFeederPath() {
  if (!transport || transport.viaAsf || transport instanceof SimTransport) return true;
  return confirmDialog('Not connected through the feeder',
    'You’re connected to the cutter directly' + (transport instanceof WebBluetoothTransport ? ' over Bluetooth' : '') + ', so the Auto Sheet Feeder won’t receive the load command. The cutter’s roller will turn but the feeder won’t move.\n\n' +
    'Connect your computer’s USB cable to the Auto Sheet Feeder (not the cutter), then reconnect and pick “Auto Sheet Feeder” from the device list. The feeder has no Bluetooth.', 'Try anyway');
}

// feeder test buttons: same commands and waits as a real job, one step at a time
async function asfTest(kind) {
  if (!cutter || cutter.busy || jobRunning) return;
  if (!await confirmFeederPath()) return;
  const m = machine();
  const steps = kind === 'load'
    ? [{ t: 'wait', ok: [0, 2], msg: 'Waiting for the cutter to be ready…', timeout: 30000 },
       { t: 'cmd', c: asfPreLoad(), label: 'prepare for sheet' },
       { t: 'cmd', c: [asfLoadCommand(m, cutCfg.asfMode, cutCfg.asfTune)], label: 'ASF load sheet' },
       { t: 'wait', ok: [0], msg: 'Loading a sheet…', timeout: 90000 }]
    : [{ t: 'cmd', c: [cmd.asfUnload(asfUnload(m).length, asfUnload(m).speed)], label: 'eject sheet' },
       { t: 'wait', ok: [0, 2], msg: 'Ejecting…', timeout: 60000 }];
  jobRunning = true; syncCutUI();
  try {
    await cutter.run(steps, { onStatus: (s, msg) => jobStatus(`${msg} (${s.text})`), onStep: st => st.label && jobStatus(st.label + '…') });
    const st = await cutter.status();
    jobStatus(kind === 'load' ? `Load finished. Cutter reports: ${st.text}.` : `Eject finished. Cutter reports: ${st.text}.`, 'ok');
  } catch (e) { jobStatus(e.message, 'err'); log(e.message, 'err'); }
  finally { jobRunning = false; syncCutUI(); }
}
$('btnAsfLoad').onclick = () => asfTest('load');
$('inRMSearch').onchange = e => { if (cutCfg.feed === 'asf') cutCfg.rmSearchAsf = e.target.value; else cutCfg.rmSearch = e.target.value; syncCutUI(); };
$('btnRMTest').onclick = async () => {
  if (!cutter || cutter.busy || jobRunning) return;
  if (!state.rm.enabled) { toast('Registration marks are turned off on the Sheet tab'); return; }
  const c = regmarkCommands(regmarkSpec(state.page, state.rm), rmSearch());
  jobRunning = true; syncCutUI();
  try {
    await cutter.run([{ t: 'wait', ok: [0], msg: 'Waiting for a loaded sheet…', timeout: 30000 },
                      { t: 'cmd', c: [cmd.mat(0), ...cmd.orientation(0)] }, { t: 'regmark', c }],
      { onStatus: (s, msg) => jobStatus(`${msg} (${s.text})`) });
    jobStatus('Registration marks found ✓. The sheet is ready to cut.', 'ok');
  } catch (e) { jobStatus(e.message, 'err'); log(e.message, 'err'); }
  finally { jobRunning = false; syncCutUI(); }
};

// Feeder fine-tuning. Labels follow Studio's developer panel ("Sheet feeder testing").
const ASF_TUNE_FIELDS = {
  af1: [['sensorDistance', 'Sensor distance', 'How far the sheet goes past the feeder’s sensor'], ['moveAmount', 'Move amount', ''],
        ['sensorTime', 'Sensor delay (0.1 s)', 'Wait after the sensor trips before the cutter pulls'], ['plotterSpeed', 'Cutter loading speed', ''],
        ['asfSpeed', 'Feeder loading speed', ''], ['feedSpeed', 'Feed speed', '']],
  af0: [['feedIn', 'Feed in (mm)', 'Distance to feed the sheet into the cutter'], ['feedOut', 'Feed out (mm)', 'Distance to feed it back out'],
        ['distance', 'Sensor distance (mm)', 'From the feeder’s sensor to where the sheet stops'], ['sensorTime', 'Sensor delay (0.1 s)', ''],
        ['cutterSpeed', 'Cutter loading speed', ''], ['asfSpeed', 'Feeder loading speed', '']],
};
function renderAsfTune() {
  const box = $('asfTune'); box.innerHTML = '';
  const mode = cutCfg.asfMode === 'af0' ? 'af0' : 'af1';
  const short = machine().af1Short && mode === 'af1';
  const vals = asfParams(machine(), cutCfg.asfTune || {})[mode];
  for (const [key, label, tip] of ASF_TUNE_FIELDS[mode]) {
    if (short && ['moveAmount', 'feedSpeed'].includes(key)) continue; // older machines take 4 values
    const l = document.createElement('label'); l.title = tip; l.textContent = label;
    const inp = document.createElement('input'); inp.type = 'number'; inp.min = 0; inp.max = 1000; inp.value = vals[key];
    inp.onchange = () => {
      const v = Math.round(parseFloat(inp.value)); if (!Number.isFinite(v)) return;
      cutCfg.asfTune = cutCfg.asfTune || {}; cutCfg.asfTune[mode] = { ...(cutCfg.asfTune[mode] || {}), [key]: v };
      store.saveSettings('cutCfg', cutCfg); log(`Feeder: ${label} = ${v} → ${asfLoadCommand(machine(), cutCfg.asfMode, cutCfg.asfTune)}`, 'sys');
    };
    l.appendChild(inp); box.appendChild(l);
  }
}
$('btnAsfTuneReset').onclick = () => { cutCfg.asfTune = {}; store.saveSettings('cutCfg', cutCfg); renderAsfTune(); toast('Feeder settings reset to Studio defaults'); };
$('btnAsfEject').onclick = () => asfTest('eject');

// ---- desktop app (native helper) ---------------------------------------------------------------
let nativeInfo = null;
async function connectNative() {
  try {
    const { devices, error } = await NativeTransport.devices();
    if (!devices.length) {
      alertDialog('No cutter found', (error ? error + '\n\n' : '') + 'Plug the cutter in with USB and switch it on. Close Silhouette Studio if it’s open.\n\nYou can also use Bluetooth.');
      return;
    }
    if (devices.length > 1) log(`Found ${devices.length} cutters; using ${devices[0].name}`, 'sys');
    transport = new NativeTransport(log);
    transport.onDisconnect = () => disconnect();
    const m = await transport.connect(devices[0]);
    await afterConnect(m, false, 'direct USB');
  } catch (e) { transport = null; log(e.message, 'err'); alertDialog('Couldn’t connect', e.message); }
}
async function initNative() {
  nativeInfo = await NativeTransport.info();
  if (!nativeInfo) return;
  document.documentElement.classList.add('desktop-app');
  log(`Desktop app ${nativeInfo.version} (${nativeInfo.platform})${nativeInfo.direct ? ` · direct USB via ${nativeInfo.driver || 'OS driver'}` : ''}`, 'sys');
  // keep the helper alive while this window is open; it quits shortly after the last window closes
  const keepAlive = () => { const ws = new WebSocket(`ws://${location.host}/api/alive`); ws.onclose = () => setTimeout(keepAlive, 2000); };
  keepAlive();
  if (nativeInfo.direct) {
    $('btnNative').hidden = false;
    $('btnConnect').classList.remove('primary');
    $('btnConnect').textContent = 'WebUSB';
  }
}
$('btnDisconnect').onclick = disconnect;
navigator.usb?.addEventListener('disconnect', e => { if (transport?.device === e.device) { log('Cutter unplugged', 'err'); disconnect(); } });

function startPoll() { stopPoll(); pollTimer = setInterval(poll, 2500); poll(); }
function stopPoll() { clearInterval(pollTimer); pollTimer = null; }
let polling = false;
async function poll() {
  if (!cutter || cutter.busy || cutter.locked || polling) return;
  polling = true;
  try { await cutter.exclusive(pollOnce); } catch (e) { log('poll: ' + e.message, 'err'); }
  polling = false;
}
async function pollOnce() {
  if (cutter.busy) return; // a job started while we were waiting for the lock
  {
    const st = await cutter.status();
    $('miStatus').textContent = st.text;
    if (machine().es) {
      const sn = await cutter.sensors();
      $('miEs').textContent = sn ? (sn.esMat ? 'detected' : 'not detected') : '–';
    } else $('miEs').textContent = 'not supported';
    const tools = await cutter.tools();
    $('miTool').textContent = tools ? tools.filter(t => t !== 'none').join(', ') || 'none' : '–';
  }
}

$('btnCut').onclick = async () => {
  if (!cutter || jobRunning) return;
  const usePages = cutCfg.feed === 'asf' || cutCfg.cutPages === 'all' ? filledPages() : (state.stickers.length ? [state.cur] : []);
  if (!usePages.length) { toast('Nothing to cut'); return; }
  let order = collate(usePages);
  if (cutCfg.reverse && cutCfg.feed === 'asf') order = order.reverse();
  if (cutCfg.feed === 'asf' && !await confirmFeederPath()) return;
  if (cutCfg.feed === 'asf' && state.rm.enabled && ((state.rm.bottomInsetMm ?? state.rm.insetMm) < 25 || state.rm.thicknessMm < 0.8) &&
      !await confirmDialog('Registration marks may not read on feeder sheets',
        'For sheets from the Auto Sheet Feeder, the bottom mark needs to sit higher (the sheet slips out of the rollers near its bottom edge) and thicker lines read more reliably. Click “Use feeder marks” on the Sheet tab and reprint.', 'Cut anyway')) return;
  if (cutCfg.feed === 'asf' && order.length > ASF_MAX_SHEETS) {
    alertDialog('Too many sheets', `${order.length} sheets is more than the Auto Sheet Feeder holds (${ASF_MAX_SHEETS} max). Reduce the pages or copies, and run the rest as a second batch.`);
    return;
  }
  const pathsFor = {};
  for (const pi of usePages) pathsFor[pi] = orderPaths(allCutPaths({ stickers: state.pages[pi].stickers }, designs));
  const sheets = order.map(pi => ({ paths: pathsFor[pi], label: `page ${pi + 1}` }));
  const bad = usePages.flatMap(pi => state.pages[pi].stickers).filter(s => stickerIssues(s, designs.get(s.designId), state.page, state.rm).length);
  if (bad.length && !await confirmDialog('Some stickers are outside the cuttable area', `${bad.length} sticker(s) overlap the registration marks or sit outside them. The cut may fail or miss them.`, 'Cut anyway')) return;
  if (!state.rm.enabled && !await confirmDialog('Registration marks are off', 'Without registration marks the cutter can’t line up with the print. Cut lines are placed from the media corner.', 'Continue')) return;
  const m = machine();
  if (cutCfg.feed === 'asf' && !['letter', 'a4'].includes(state.pageKey) &&
      !await confirmDialog('Paper size', 'The Auto Sheet Feeder is built for Letter / A4. Continue with this paper size?', 'Continue')) return;
  const material = {
    force: cutCfg.force, speed: cutCfg.feed === 'es' ? Math.min(cutCfg.speed, 10) : cutCfg.speed,
    depth: cutCfg.depth, passes: cutCfg.passes, accel: cutCfg.accel ?? 3,
  };
  const plan = planJob({
    machine: m, feed: cutCfg.feed, matKey: cutCfg.feed === 'es' ? m.mats.find(k => MATS[k].es) : cutCfg.matKey,
    material, sheets, page: state.page, regmarks: { ...state.rm, search: rmSearch() },
    asfMode: cutCfg.asfMode, asfTune: cutCfg.asfTune,
  });
  if (cutCfg.feed === 'es' && machine().es) {
    const sn = await cutter.sensors().catch(() => null);
    if (sn && !sn.esMat && !(transport instanceof SimTransport) &&
        !await confirmDialog('ES mat not detected', 'The cutter doesn’t report an ES mat connected. Check the mat’s terminal is seated against the cutter.', 'Cut anyway')) return;
  }
  jobRunning = true; paused = false; simTrail = []; syncCutUI(); setConn($('connText').textContent, transport instanceof SimTransport ? 'on sim busy' : 'on busy');
  $('progBar').style.width = '0%';
  let sheet = [0, 1];
  try {
    await cutter.run(plan, {
      onStep: st => { if (st.label) jobStatus(`${sheet[1] > 1 ? `Sheet ${sheet[0] + 1}/${sheet[1]} · ` : ''}${st.label}…`); },
      onSheet: (i, n) => { sheet = [i, n]; },
      onPrompt: msg => confirmDialog('Next sheet', msg, 'Continue'),
      onStatus: (s, msg) => jobStatus(`${sheet[1] > 1 ? `Sheet ${sheet[0] + 1}/${sheet[1]} · ` : ''}${msg || ''} (${s.text})`),
      onProgress: f => { $('progBar').style.width = `${Math.round(f * 100)}%`; },
    });
    $('progBar').style.width = '100%';
    jobStatus(`Done! ${sheet[1] > 1 ? `${sheet[1]} sheets cut.` : 'Unload the sheet and peel your stickers.'}`, 'ok');
    log('Job complete', 'sys');
  } catch (e) {
    if (e instanceof CancelledError) { jobStatus('Cancelled.', 'err'); log('Job cancelled', 'err'); }
    else { jobStatus(e.message, 'err'); log(e.message, 'err'); }
  } finally {
    jobRunning = false; syncCutUI(); setConn($('connText').textContent, transport instanceof SimTransport ? 'on sim' : 'on'); simHead = null; render();
  }
};
$('btnPause').onclick = async () => {
  if (!cutter) return;
  paused = !paused;
  if (paused) { await cutter.pause(); $('btnPause').textContent = 'Resume'; jobStatus('Paused.'); }
  else { await cutter.resume(); $('btnPause').textContent = 'Pause'; }
};
$('btnCancel').onclick = () => cutter?.cancel();
$('consoleForm').onsubmit = async e => {
  e.preventDefault();
  const v = $('consoleIn').value.trim(); if (!v || !cutter) return;
  if (cutter.busy) { toast('Cutter is busy'); return; }
  $('consoleIn').value = '';
  const m = v.match(/^ESC\s+(?:0x)?([0-9a-f]{1,2})$/i);
  try {
    await cutter.exclusive(() => m ? cutter.escQuery(parseInt(m[1], 16), 1500) : cutter.query(v, 1500));
  } catch (err) { log(err.message, 'err'); }
};

// ============================================================ misc UI
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400); }
function confirmDialog(title, body, ok = 'OK') {
  const dlg = $('dlg'); $('dlgTitle').textContent = title; $('dlgBody').textContent = body; $('dlgOk').textContent = ok; $('dlgCancel').hidden = false;
  dlg.showModal();
  return new Promise(res => dlg.addEventListener('close', () => res(dlg.returnValue === 'ok'), { once: true }));
}
function alertDialog(title, body) {
  const dlg = $('dlg'); $('dlgTitle').textContent = title; $('dlgBody').textContent = body; $('dlgOk').textContent = 'OK'; $('dlgCancel').hidden = true;
  dlg.showModal();
  return new Promise(res => dlg.addEventListener('close', () => res(true), { once: true }));
}

async function addSample() {
  const c = makeCanvas(600, 600), x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 600, 600); g.addColorStop(0, '#ff7ab6'); g.addColorStop(1, '#7c5cff');
  x.fillStyle = g; x.beginPath();
  for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 130 : 270; x.lineTo(300 + r * Math.cos(a), 310 + r * Math.sin(a)); }
  x.closePath(); x.fill();
  x.lineWidth = 14; x.strokeStyle = '#2b1a66'; x.lineJoin = 'round'; x.stroke();
  x.fillStyle = '#fff'; x.font = 'bold 110px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('hi!', 300, 330);
  const d = await addDesignFromDataURL(c.toDataURL('image/png'), 'Sample star');
  placeSticker(d); renderDesigns(); commit(); render();
}

// ============================================================ boot
window.addEventListener('resize', resize);
new ResizeObserver(resize).observe(canvas);
(async () => {
  syncSheetUI(); syncCutUI(); updatePanel(); renderDesigns(); renderPages();
  await initNative(); syncCutUI();
  document.querySelectorAll('.origin').forEach(e => { e.textContent = new URL('.', location.href).href; });
  try {
    const p = await store.loadProject();
    if (p && p.designs?.length) { await loadProject(p); log('Restored your last session', 'sys'); }
  } catch (e) { console.warn('restore failed', e); }
  if (!history.length) commit();
  resize(); fit();
  log(`Sticker Studio ready. WebUSB ${WebUSBTransport.supported() ? 'available' : 'NOT available in this browser'}.`, 'sys');
  // previously-authorised cutter? offer quick reconnect
  try {
    const devs = await navigator.usb?.getDevices();
    if (devs?.length) { $('btnConnect').textContent = 'Reconnect cutter'; $('btnConnect').onclick = async () => {
      try { transport = new WebUSBTransport(log); await afterConnect(await transport.connect(devs[0]), false); }
      catch (e) { transport = null; log(e.message, 'err'); connectUSB(); } }; }
  } catch {}
  void USB_FILTERS;
})();

// ============================================================ installable app (PWA)
// (not in the desktop app: it always serves the bundled copy)
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return; installPrompt = e; $('btnInstall').hidden = false; });
window.addEventListener('appinstalled', () => { $('btnInstall').hidden = true; toast('Installed. Find Sticker Studio with your apps.'); });
$('btnInstall').onclick = async () => { if (!installPrompt) return; installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('btnInstall').hidden = true; };
// opening a .stickers file from the OS (installed app)
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async params => {
    const f = params.files?.[0]; if (!f) return;
    try { await loadProject(JSON.parse(await (await f.getFile()).text())); toast('Project opened'); } catch (err) { alertDialog('Couldn’t open project', err.message); }
  });
}
