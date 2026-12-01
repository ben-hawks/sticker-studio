// Minimal PDF writer: one raster XObject per sheet (lossless Flate RGB) + vector registration marks.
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

async function encodeRaster(cv) {
  const z = await deflate(canvasRGB(cv));
  return z ? { data: z, filter: '/FlateDecode', w: cv.width, h: cv.height }
           : { data: await canvasJPEG(cv), filter: '/DCTDecode', w: cv.width, h: cv.height };
}

/**
 * Build a PDF.
 *   page   {w,h} in mm (all sheets share it)
 *   count  number of distinct page images
 *   render async (i) => canvas covering the full page (called once per distinct page, sequentially)
 *   order  array of indices into the distinct pages, one entry per output sheet (copies / collation)
 *   rm     registration mark settings
 *   labels optional small text per distinct page (printed in the bottom margin)
 *   onProgress optional (done, total)
 */
export async function buildPDF({ page, count, render, order, rm, labels = [], title = 'Stickers', onProgress }) {
  const enc = new TextEncoder();
  const chunks = []; let len = 0; const offsets = [];
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, body) => { offsets[n] = len; put(`${n} 0 obj\n`); body(); put('\nendobj\n'); };

  const Wpt = page.w * PT, Hpt = page.h * PT;
  const f = v => (Math.round(v * 1000) / 1000).toString();
  let marks = '';
  if (rm.enabled) {
    const g = regmarkGeometry(page, rm);
    const X = x => f(x * PT), Y = y => f((page.h - y) * PT);
    marks += `0 g 0 G\n${X(g.square.x)} ${Y(g.square.y + g.square.h)} ${f(g.square.w * PT)} ${f(g.square.h * PT)} re f\n`;
    marks += `${f(g.thickness * PT)} w 0 J 0 j\n`;
    for (const l of g.lines) marks += `${X(l[0][0])} ${Y(l[0][1])} m ${X(l[1][0])} ${Y(l[1][1])} l ${X(l[2][0])} ${Y(l[2][1])} l S\n`;
  }

  // object numbering: 1 catalog, 2 pages, 3 info, 4 font, then per distinct page: image, content; then page objects
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const imgId = i => 5 + i * 2, csId = i => 6 + i * 2;
  const pageObjBase = 5 + count * 2;
  const pageIds = order.map((_, k) => pageObjBase + k);
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Count ${order.length} /Kids [${pageIds.map(i => `${i} 0 R`).join(' ')}] >>`));
  obj(3, () => put(`<< /Title (${title.replace(/[()\\]/g, '')}) /Producer (Sticker Studio) >>`));
  obj(4, () => put('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
  for (let i = 0; i < count; i++) {
    const cv = await render(i);
    const img = await encodeRaster(cv);
    cv.width = cv.height = 0; // free the backing store early
    obj(imgId(i), () => {
      put(`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${img.filter} /Length ${img.data.length} >>\nstream\n`);
      put(img.data); put('\nendstream');
    });
    // small page label in the bottom margin, outside the registration area
    const label = labels[i] ? `0.55 g BT /F1 7 Tf ${f(Wpt / 2 - 14)} ${f(3.5 * PT)} Td (${labels[i].replace(/[()\\]/g, '')}) Tj ET\n` : '';
    const cs = enc.encode(`q ${f(Wpt)} 0 0 ${f(Hpt)} 0 0 cm /Im${i} Do Q\n${marks}${label}`);
    obj(csId(i), () => { put(`<< /Length ${cs.length} >>\nstream\n`); put(cs); put('\nendstream'); });
    onProgress?.(i + 1, count);
    await new Promise(r => setTimeout(r, 0));
  }
  order.forEach((pi, k) => obj(pageObjBase + k, () => put(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(Wpt)} ${f(Hpt)}] ` +
    `/Resources << /XObject << /Im${pi} ${imgId(pi)} 0 R >> /Font << /F1 4 0 R >> >> /Contents ${csId(pi)} 0 R >>`)));
  const total = pageObjBase + order.length;
  const xref = len;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) put(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  put(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}
