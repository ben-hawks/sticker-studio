// Minimal PDF writer: one raster XObject per page (lossless Flate RGB) + vector registration marks.
import { regmarkGeometry } from './sheet.js';

const PT = 72 / 25.4;

async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  const cs = new CompressionStream('deflate'); // zlib wrapper == PDF FlateDecode
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function canvasRGB(cv) {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  const out = new Uint8Array(cv.width * cv.height * 3);
  for (let i = 0, j = 0; i < d.length; i += 4) { out[j++] = d[i]; out[j++] = d[i + 1]; out[j++] = d[i + 2]; }
  return out;
}

async function canvasJPEG(cv) {
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.95));
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Build a PDF. page {w,h} in mm, raster canvas covering the full page, rm = regmark settings.
 * copies: number of identical pages (handy for feeding a stack through the ASF).
 */
export async function buildPDF({ page, raster, rm, copies = 1, title = 'Stickers' }) {
  const enc = new TextEncoder();
  const chunks = []; let len = 0; const offsets = [];
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, body) => { offsets[n] = len; put(`${n} 0 obj\n`); body(); put('\nendobj\n'); };

  let img = await deflate(canvasRGB(raster)), filter = '/FlateDecode';
  if (!img) { img = await canvasJPEG(raster); filter = '/DCTDecode'; }

  const Wpt = page.w * PT, Hpt = page.h * PT;
  const f = v => (Math.round(v * 1000) / 1000).toString();
  // content: image + regmarks (PDF y up)
  let cs = `q ${f(Wpt)} 0 0 ${f(Hpt)} 0 0 cm /Im1 Do Q\n`;
  if (rm.enabled) {
    const g = regmarkGeometry(page, rm);
    const X = x => f(x * PT), Y = y => f((page.h - y) * PT);
    cs += `0 g 0 G\n${X(g.square.x)} ${Y(g.square.y + g.square.h)} ${f(g.square.w * PT)} ${f(g.square.h * PT)} re f\n`;
    cs += `${f(g.thickness * PT)} w 0 J 0 j\n`;
    for (const l of g.lines) cs += `${X(l[0][0])} ${Y(l[0][1])} m ${X(l[1][0])} ${Y(l[1][1])} l ${X(l[2][0])} ${Y(l[2][1])} l S\n`;
  }
  const csBytes = enc.encode(cs);

  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = Math.max(1, copies | 0);
  // objects: 1 catalog, 2 pages, 3 image, 4 contents, 5 info, 6.. pages
  const pageIds = Array.from({ length: n }, (_, i) => 6 + i);
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Count ${n} /Kids [${pageIds.map(i => `${i} 0 R`).join(' ')}] >>`));
  obj(3, () => {
    put(`<< /Type /XObject /Subtype /Image /Width ${raster.width} /Height ${raster.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter} /Length ${img.length} >>\nstream\n`);
    put(img); put('\nendstream');
  });
  obj(4, () => { put(`<< /Length ${csBytes.length} >>\nstream\n`); put(csBytes); put('\nendstream'); });
  obj(5, () => put(`<< /Title (${title.replace(/[()\\]/g, '')}) /Producer (Sticker Studio) >>`));
  for (const id of pageIds) obj(id, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(Wpt)} ${f(Hpt)}] /Resources << /XObject << /Im1 3 0 R >> >> /Contents 4 0 R >>`));
  const total = 6 + n;
  const xref = len;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) put(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  put(`trailer\n<< /Size ${total} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}
