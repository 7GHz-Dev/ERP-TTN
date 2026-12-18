// อ่านสลิปโอนเงิน: ส่งรูปไป /api/slip-ocr (Google Drive OCR แบบเดียวกับ SHIPME ส่วนปิดบัญชีชิปปิ้ง) แล้วแยกค่าที่ slipText.js
// PDF ที่มีตัวหนังสือในไฟล์อ่านตรงในเบราว์เซอร์ได้เลย · PDF สแกน / รูป → ย่อเป็น JPEG ด้านยาวไม่เกิน 2000px ก่อนส่ง
import { api } from '../sb.js';
import { parseSlipText } from './slipText.js';
import { shrinkPhoto } from './photo.js';

const pdfBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const MAX_SIDE = 2000;

const toJpeg = (canvas) => new Promise((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('แปลงหน้า PDF เป็นรูปไม่สำเร็จ'))), 'image/jpeg', 0.9));

async function openPdf(blob) {
  const pdfjs = await import(pdfBase + 'pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfBase + 'pdf.worker.min.mjs';
  return pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
}

async function renderPage(page, maxSide) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2.5, maxSide / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width; canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return toJpeg(canvas);
}

async function pdfInput(file) {
  const doc = await openPdf(file);
  try {
    const page = await doc.getPage(1);
    const text = (await page.getTextContent()).items.map((item) => item.str || '').join(' ');
    if (parseSlipText(text).amounts.length) return { text };
    return { blob: await renderPage(page, MAX_SIDE) };
  } finally {
    await doc.destroy();
  }
}

// ทุกหน้าของ PDF เป็นรูป JPEG ทีละหน้า (Drawer ตัวอย่าง PDF) · stop() = true เลิกวาดหน้าที่เหลือ
export async function eachPdfPage(blob, onPage, { maxSide = 1700, stop = () => false } = {}) {
  const doc = await openPdf(blob);
  try {
    for (let n = 1; n <= doc.numPages && !stop(); n += 1) onPage(await renderPage(await doc.getPage(n), maxSide), n, doc.numPages);
  } finally { await doc.destroy(); }
}

// รูปตัวอย่างสลิปไว้แสดงบนหน้าจอ: รูปใช้ไฟล์เดิม · PDF วาดหน้าแรกเป็น JPEG
export async function slipPreview(blob) {
  if (blob.type !== 'application/pdf') return blob;
  const doc = await openPdf(blob);
  try { return await renderPage(await doc.getPage(1), 1600); }
  finally { await doc.destroy(); }
}

const dataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('อ่านไฟล์สลิปไม่สำเร็จ'));
  r.readAsDataURL(blob);
});

// คืนผลของ parseSlipText (amounts, dates, txn, bank, compact) · อ่านไม่ได้ = throw (หน้าจอให้กรอกเอง)
export async function readSlip(file) {
  const input = file.type === 'application/pdf' ? await pdfInput(file) : { blob: await shrinkPhoto(file, MAX_SIDE, 0.9) };
  if (input.text) return parseSlipText(input.text);
  const { text } = await api('slip-ocr', { image: await dataUrl(input.blob) });
  return parseSlipText(text);
}
