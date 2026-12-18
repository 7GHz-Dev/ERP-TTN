import { parseSlipText } from './slipText.js';

const pdfBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
let script;
function loadTesseract() {
  if (globalThis.Tesseract) return Promise.resolve(globalThis.Tesseract);
  if (!script) script = new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
    tag.onload = () => resolve(globalThis.Tesseract);
    tag.onerror = () => { script = null; tag.remove(); reject(new Error('โหลดระบบอ่านสลิปไม่สำเร็จ')); };
    document.head.append(tag);
  });
  return script;
}

async function pdfImage(file) {
  const pdfjs = await import(pdfBase + 'pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfBase + 'pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  try {
    const page = await doc.getPage(1);
    const text = (await page.getTextContent()).items.map(item => item.str || '').join(' ');
    if (parseSlipText(text).txn) return { text };
    const viewport = page.getViewport({ scale: 2.5 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return { image: canvas };
  } finally {
    await doc.destroy();
  }
}

export async function readSlip(file) {
  const input = file.type === 'application/pdf' ? await pdfImage(file) : { image: file };
  if (input.text) return parseSlipText(input.text);
  const engine = await loadTesseract();
  const worker = await engine.createWorker(['tha','eng'], 1, {
    workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
    corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
    langPath: 'https://tessdata.projectnaptha.com/4.0.0',
  });
  try {
    const result = await worker.recognize(input.image);
    return parseSlipText(result.data.text);
  } finally {
    await worker.terminate();
  }
}
