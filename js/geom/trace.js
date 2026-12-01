// Contour cut-line generation: image -> mask -> distance field -> marching squares -> smooth paths (mm).

const INF = 1e20;

// ---------- mask -------------------------------------------------------------------------
export function hasTransparency(data) {
  for (let i = 3; i < data.length; i += 4 * 7) if (data[i] < 250) return true;
  return false;
}

/** Build inside-mask from RGBA. opts: {alphaThreshold, removeBg, bgTolerance} */
export function buildMask(img, w, h, opts) {
  const d = img.data, n = w * h, m = new Uint8Array(n);
  const transparent = hasTransparency(d);
  if (transparent || !opts.removeBg) {
    const th = opts.alphaThreshold ?? 128;
    for (let i = 0; i < n; i++) m[i] = d[i * 4 + 3] >= th ? 1 : 0;
    if (transparent || !opts.removeBg) return { mask: m, removedBg: false };
  }
  // background removal: flood from the border over pixels similar to the border colour
  const bg = borderColour(d, w, h);
  const tol = (opts.bgTolerance ?? 40) ** 2 * 3;
  const near = i => { const r = d[i * 4] - bg[0], g = d[i * 4 + 1] - bg[1], b = d[i * 4 + 2] - bg[2]; return r * r + g * g + b * b <= tol; };
  m.fill(1);
  const stack = [];
  const seed = i => { if (m[i] && near(i)) { m[i] = 0; stack.push(i); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w); if (y < h - 1) seed(i + w);
  }
  return { mask: m, removedBg: true, bg };
}

function borderColour(d, w, h) {
  // median-ish: average of the 4 corner 3x3 blocks
  const acc = [0, 0, 0]; let c = 0;
  for (const [cx, cy] of [[0, 0], [w - 3, 0], [0, h - 3], [w - 3, h - 3]])
    for (let y = cy; y < cy + 3; y++) for (let x = cx; x < cx + 3; x++) {
      const i = (y * w + x) * 4; acc[0] += d[i]; acc[1] += d[i + 1]; acc[2] += d[i + 2]; c++;
    }
  return acc.map(v => v / c);
}

/** Remove connected components smaller than minArea; returns new mask. */
export function despeckle(m, w, h, minArea) {
  const lab = new Int32Array(w * h).fill(-1), out = new Uint8Array(w * h);
  const stack = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || lab[s] >= 0) continue;
    const comp = []; stack.push(s); lab[s] = s;
    while (stack.length) {
      const i = stack.pop(); comp.push(i);
      const x = i % w, y = (i / w) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1])
        if (j >= 0 && m[j] && lab[j] < 0) { lab[j] = s; stack.push(j); }
    }
    if (comp.length >= minArea) for (const i of comp) out[i] = 1;
  }
  return out;
}

/** Fill enclosed holes (stickers cut on the outside only). */
export function fillHoles(m, w, h) {
  const outside = new Uint8Array(w * h), stack = [];
  const seed = i => { if (!m[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w); if (y < h - 1) seed(i + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

// ---------- Euclidean distance transform (Felzenszwalb & Huttenlocher) ---------------------
function edt1d(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
}
/** Distance (px) from every pixel to the nearest mask pixel. */
export function distanceToMask(m, w, h) {
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = m[i] ? 0 : INF;
  const n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) g[y * w + x] = Math.sqrt(d[x]);
  }
  return g;
}

// ---------- marching squares (oriented, linked into closed loops) ---------------------------
export function isoLoops(field, w, h) {
  // field > 0 inside. Edge point keys: horizontal edge (x,y)-(x+1,y) => 2*(y*w+x); vertical (x,y)-(x,y+1) => 2*(y*w+x)+1
  const next = new Map(), pos = new Map();
  const at = (x, y) => field[y * w + x];
  const pt = (key) => {
    if (pos.has(key)) return pos.get(key);
    const k = key >> 1, x = k % w, y = (k / w) | 0;
    let p;
    if (!(key & 1)) { const a = at(x, y), b = at(x + 1, y); p = [x + a / (a - b), y]; }
    else { const a = at(x, y), b = at(x, y + 1); p = [x, y + a / (a - b)]; }
    pos.set(key, p); return p;
  };
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const tl = at(x, y) > 0, tr = at(x + 1, y) > 0, br = at(x + 1, y + 1) > 0, bl = at(x, y + 1) > 0;
    const c = (tl << 3) | (tr << 2) | (br << 1) | bl;
    if (c === 0 || c === 15) continue;
    const T = 2 * (y * w + x), B = 2 * ((y + 1) * w + x), L = 2 * (y * w + x) + 1, R = 2 * (y * w + x + 1) + 1;
    const pairs = [];
    if (c === 5) { pairs.push([T, R], [B, L]); }          // tr, bl inside (saddle: separate)
    else if (c === 10) { pairs.push([T, L], [B, R]); }    // tl, br inside
    else {
      const e = [];
      if (tl !== tr) e.push(T); if (tr !== br) e.push(R); if (br !== bl) e.push(B); if (bl !== tl) e.push(L);
      pairs.push(e);
    }
    // inside reference point: centroid of inside corners
    for (let [a, b] of pairs) {
      const pa = pt(a), pb = pt(b);
      // pick nearest inside corner to segment midpoint
      const mx = (pa[0] + pb[0]) / 2, my = (pa[1] + pb[1]) / 2;
      let best = null, bd = 1e9;
      for (const [cx, cy, ins] of [[x, y, tl], [x + 1, y, tr], [x + 1, y + 1, br], [x, y + 1, bl]])
        if (ins) { const dd = (cx - mx) ** 2 + (cy - my) ** 2; if (dd < bd) { bd = dd; best = [cx, cy]; } }
      const cross = (pb[0] - pa[0]) * (best[1] - pa[1]) - (pb[1] - pa[1]) * (best[0] - pa[0]);
      if (cross < 0) [a, b] = [b, a];
      next.set(a, b);
    }
  }
  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let k = start, guard = 0;
    while (!seen.has(k) && next.has(k) && guard++ < 1e7) { seen.add(k); loop.push(pt(k)); k = next.get(k); }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

export function signedArea(p) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] * p[i][1] - p[i][0] * p[j][1]);
  return a / 2;
}

// ---------- simplify / smooth -----------------------------------------------------------
function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [ax, ay] = pts[s], [bx, by] = pts[e];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    let md = -1, mi = -1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > eps) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}
export function simplifyClosed(loop, eps) {
  if (loop.length < 8) return loop;
  // split at the farthest pair to keep closure stable
  let far = 0, fd = 0;
  for (let i = 1; i < loop.length; i++) { const d = (loop[i][0] - loop[0][0]) ** 2 + (loop[i][1] - loop[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const a = rdp(loop.slice(0, far + 1), eps), b = rdp(loop.slice(far).concat([loop[0]]), eps);
  return a.slice(0, -1).concat(b.slice(0, -1));
}
export function chaikinClosed(p, iterations = 2) {
  for (let it = 0; it < iterations; it++) {
    const q = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      q.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    p = q;
  }
  return p;
}

// ---------- shapes -----------------------------------------------------------------------
export function rectPath(x0, y0, x1, y1, r = 0) {
  if (r <= 0.01) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  r = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
  const out = [], seg = 10;
  const arc = (cx, cy, a0) => { for (let i = 0; i <= seg; i++) { const a = a0 + (i / seg) * Math.PI / 2; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
  arc(x1 - r, y0 + r, -Math.PI / 2); arc(x1 - r, y1 - r, 0); arc(x0 + r, y1 - r, Math.PI / 2); arc(x0 + r, y0 + r, Math.PI);
  return out;
}
export function ellipsePath(cx, cy, rx, ry, n = 96) {
  const out = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
  return out;
}

/**
 * Generate cut paths for an image.
 * src: CanvasImageSource with naturalWidth/Height, opts: {widthMm, heightMm, shape, offsetMm, cornerMm,
 *       alphaThreshold, removeBg, bgTolerance, smooth}
 * Returns { paths: [[[xMm,yMm]...]], mask info } with coordinates in mm relative to the image's top-left corner.
 */
export function traceCut(src, opts) {
  const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
  const maxRes = opts.maxRes || 640;
  const scale = Math.min(1, maxRes / Math.max(sw, sh));
  const W = Math.max(8, Math.round(sw * scale)), H = Math.max(8, Math.round(sh * scale));
  const mmPerPx = opts.widthMm / W;
  const offPx = Math.max(0, opts.offsetMm / mmPerPx);
  const pad = Math.ceil(offPx) + 3;
  const cw = W + pad * 2, ch = H + pad * 2;

  const cv = makeCanvas(W, H);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, W, H);
  const id = ctx.getImageData(0, 0, W, H);
  const { mask: m0, removedBg } = buildMask(id, W, H, opts);
  let m = despeckle(m0, W, H, Math.max(6, Math.round(W * H * 0.0004)));
  m = fillHoles(m, W, H);

  // bbox of mask
  let minx = W, miny = H, maxx = -1, maxy = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) {
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  if (maxx < 0) { minx = 0; miny = 0; maxx = W - 1; maxy = H - 1; m.fill(1); }
  const toMm = (px, py) => [(px - pad) * mmPerPx, (py - pad) * mmPerPx];
  const bbox = { x0: minx * mmPerPx, y0: miny * mmPerPx, x1: (maxx + 1) * mmPerPx, y1: (maxy + 1) * mmPerPx };
  const o = opts.offsetMm;

  let paths;
  if (opts.shape === 'rect' || opts.shape === 'rounded') {
    const r = opts.shape === 'rounded' ? (opts.cornerMm ?? 3) + o : 0;
    paths = [rectPath(bbox.x0 - o, bbox.y0 - o, bbox.x1 + o, bbox.y1 + o, r)];
  } else if (opts.shape === 'circle') {
    const cx = (bbox.x0 + bbox.x1) / 2, cy = (bbox.y0 + bbox.y1) / 2;
    let r2 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) {
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const d = ((x + dx) * mmPerPx - cx) ** 2 + ((y + dy) * mmPerPx - cy) ** 2; if (d > r2) r2 = d;
      }
    }
    paths = [ellipsePath(cx, cy, Math.sqrt(r2) + o, Math.sqrt(r2) + o)];
  } else {
    // padded mask -> distance field -> iso contour at offset
    const pm = new Uint8Array(cw * ch);
    for (let y = 0; y < H; y++) pm.set(m.subarray(y * W, y * W + W), (y + pad) * cw + pad);
    const dist = distanceToMask(pm, cw, ch);
    const field = new Float32Array(cw * ch);
    const lvl = offPx + 0.5;
    for (let i = 0; i < field.length; i++) field[i] = lvl - dist[i];
    let loops = isoLoops(field, cw, ch);
    if (!loops.length) return { paths: [], bbox, removedBg };
    const areas = loops.map(signedArea);
    const big = areas.reduce((bi, a, i) => Math.abs(a) > Math.abs(areas[bi]) ? i : bi, 0);
    const outerSign = Math.sign(areas[big]);
    const minArea = Math.max(4, Math.abs(areas[big]) * 0.002);
    loops = loops.filter((l, i) => Math.sign(areas[i]) === outerSign && Math.abs(areas[i]) >= minArea);
    const smooth = opts.smooth ?? 2;
    paths = loops.map(l => {
      let p = simplifyClosed(l, 0.35);
      if (smooth > 0) p = simplifyClosed(chaikinClosed(p, smooth), 0.12);
      return p.map(([x, y]) => toMm(x, y));
    });
  }
  return { paths, bbox, removedBg };
}

/** Image with background flood-removed (for printing when removeBg is on). */
export function removeBackground(src, opts, maxRes = 2400) {
  const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
  const s = Math.min(1, maxRes / Math.max(sw, sh));
  const W = Math.round(sw * s), H = Math.round(sh * s);
  const cv = makeCanvas(W, H), ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, W, H);
  const id = ctx.getImageData(0, 0, W, H);
  if (hasTransparency(id.data)) return null;
  const { mask } = buildMask(id, W, H, { ...opts, removeBg: true });
  for (let i = 0; i < W * H; i++) if (!mask[i]) id.data[i * 4 + 3] = 0;
  ctx.putImageData(id, 0, 0);
  return cv;
}

export function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined' && typeof document === 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
