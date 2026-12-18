// แสดง PDF ที่ระบบสร้าง (ใบเบิก ใบเคลียร์ ใบรับรองฯ ชุดเอกสาร) ใน Drawer ด้านขวาของหน้าจอ · มีปุ่มดาวน์โหลด / เปิดแท็บใหม่
// วาดทุกหน้าเป็นรูปด้วย pdf.js (แสดงได้ทุกเบราว์เซอร์ รวมมือถือ) · กด Esc หรือคลิกพื้นหลังเพื่อปิด
import { eachPdfPage } from './slipOCR.js';

let drawer, url, pageUrls = [], ticket = 0;

function release() {
  if (url) URL.revokeObjectURL(url);
  pageUrls.forEach((u) => URL.revokeObjectURL(u));
  url = null; pageUrls = [];
}

function build() {
  drawer = document.createElement('dialog');
  drawer.className = 'pdf-drawer';
  drawer.setAttribute('aria-label', 'ตัวอย่าง PDF');
  drawer.innerHTML = `<header class="pdf-drawer-head"><strong class="pdf-drawer-title"></strong>
    <span class="pdf-drawer-actions"><a class="btn sm primary" data-download>ดาวน์โหลด</a>
    <a class="btn sm" data-tab target="_blank" rel="noopener">เปิดแท็บใหม่</a>
    <button type="button" class="btn sm" data-close aria-label="ปิด">ปิด ✕</button></span></header>
    <div class="pdf-drawer-pages" tabindex="0"></div>`;
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('[data-close]')) drawer.close();
  });
  // เหตุการณ์ close มาทีหลัง: ถ้าเปิด PDF ใหม่ไปแล้วไม่ต้องล้าง
  drawer.addEventListener('close', () => { if (drawer.open) return; ticket += 1; drawer.querySelector('.pdf-drawer-pages').replaceChildren(); release(); });
  document.body.append(drawer);
}

export function showPdf(blob, name) {
  if (!drawer) build();
  release();
  const mine = ++ticket;
  const file = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  url = URL.createObjectURL(file);
  drawer.querySelector('.pdf-drawer-title').textContent = name;
  const dl = drawer.querySelector('[data-download]');
  dl.href = url; dl.download = name;
  drawer.querySelector('[data-tab]').href = url;
  const pages = drawer.querySelector('.pdf-drawer-pages');
  pages.innerHTML = '<p class="pdf-drawer-msg">กำลังเตรียมตัวอย่าง…</p>';
  if (!drawer.open) drawer.showModal();
  let first = true;
  eachPdfPage(file, (jpeg, n, total) => {
    if (mine !== ticket) return;
    if (first) { pages.replaceChildren(); first = false; }
    const src = URL.createObjectURL(jpeg); pageUrls.push(src);
    pages.append(Object.assign(document.createElement('img'), { src, alt: `หน้า ${n} จาก ${total}` }));
  }, { stop: () => mine !== ticket }).catch(() => {
    if (mine === ticket) pages.innerHTML = '<p class="pdf-drawer-msg">แสดงตัวอย่างไม่ได้ · กดดาวน์โหลดหรือเปิดแท็บใหม่</p>';
  });
}
