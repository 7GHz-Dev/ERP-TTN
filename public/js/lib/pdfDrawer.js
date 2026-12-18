// แสดง PDF (ใบเบิก ใบเคลียร์ ใบรับรองฯ ชุดเอกสาร หลักฐาน) ใน Drawer ด้านขวาของหน้าจอ · ปริ้น / ดาวน์โหลด / เปิดแท็บใหม่
// วาดทุกหน้าเป็นรูปด้วย pdf.js (แสดงได้ทุกเบราว์เซอร์ รวมมือถือ)
// ไม่บังหน้า: เปิดแบบไม่ modal หน้าเว็บหดเหลือฝั่งซ้าย ยังกรอกช่องต่าง ๆ ได้ขณะดูไฟล์ (body.pdf-drawer-open)
// ยกเว้นเปิดจากหน้าต่างที่ modal อยู่ (เช่น จัดลำดับเอกสาร) ต้องเปิดแบบ modal ไม่งั้นกดอะไรไม่ได้ · Esc ปิด
import { eachPdfPage } from './slipOCR.js';

let drawer, url, pageUrls = [], ticket = 0, title = '';

function release() {
  if (url) URL.revokeObjectURL(url);
  pageUrls.forEach((u) => URL.revokeObjectURL(u));
  url = null; pageUrls = [];
}

// ปริ้นจากรูปหน้าที่วาดแล้ว (iframe ซ่อน) · หน้า A4 ไม่มีขอบ รูปพอดีหน้า
function printPages() {
  const imgs = [...drawer.querySelectorAll('.pdf-drawer-pages img')];
  if (!imgs.length) return;
  document.querySelector('iframe.pdf-print')?.remove();
  const frame = document.createElement('iframe');
  frame.className = 'pdf-print';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:0}html,body{margin:0}
    img{display:block;width:100%;height:100vh;object-fit:contain;break-after:page}img:last-child{break-after:auto}</style></head>
    <body>${imgs.map((i) => `<img src="${i.src}">`).join('')}</body></html>`;
  frame.onload = async () => {
    const doc = frame.contentDocument;
    doc.title = title;
    await Promise.all([...doc.images].map((i) => i.decode().catch(() => {})));
    frame.contentWindow.focus();
    frame.contentWindow.print();
    drawer.querySelector('[data-print]').focus(); // คืนโฟกัสให้หน้าเว็บ (Esc ปิด Drawer ได้)
  };
  document.body.append(frame);
}

function build() {
  drawer = document.createElement('dialog');
  drawer.className = 'pdf-drawer';
  drawer.setAttribute('aria-label', 'ตัวอย่าง PDF');
  drawer.innerHTML = `<header class="pdf-drawer-head"><strong class="pdf-drawer-title"></strong>
    <span class="pdf-drawer-actions"><button type="button" class="btn sm primary" data-print disabled>ปริ้น</button>
    <a class="btn sm" data-download>ดาวน์โหลด</a>
    <a class="btn sm" data-tab target="_blank" rel="noopener">เปิดแท็บใหม่</a>
    <button type="button" class="btn sm" data-close aria-label="ปิด">ปิด ✕</button></span></header>
    <div class="pdf-drawer-pages" tabindex="0"></div>`;
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('[data-close]')) drawer.close();
    if (e.target.closest('[data-print]')) printPages();
  });
  // เหตุการณ์ close มาทีหลัง: ถ้าเปิด PDF ใหม่ไปแล้วไม่ต้องล้าง
  drawer.addEventListener('close', () => {
    if (drawer.open) return;
    ticket += 1;
    document.body.classList.remove('pdf-drawer-open');
    drawer.querySelector('.pdf-drawer-pages').replaceChildren();
    release();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer.open && !drawer.matches(':modal') && !document.querySelector('dialog[open]:modal')) drawer.close();
  });
  document.body.append(drawer);
}

export function showPdf(blob, name) {
  if (!drawer) build();
  release();
  const mine = ++ticket;
  title = name;
  const file = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  url = URL.createObjectURL(file);
  drawer.querySelector('.pdf-drawer-title').textContent = name;
  const dl = drawer.querySelector('[data-download]');
  dl.href = url; dl.download = name;
  drawer.querySelector('[data-tab]').href = url;
  const print = drawer.querySelector('[data-print]');
  print.disabled = true;
  const pages = drawer.querySelector('.pdf-drawer-pages');
  pages.innerHTML = '<p class="pdf-drawer-msg">กำลังเตรียมตัวอย่าง…</p>';
  const overModal = [...document.querySelectorAll('dialog[open]')].some((d) => d !== drawer && d.matches(':modal'));
  if (drawer.open && drawer.matches(':modal') !== overModal) drawer.close();
  if (!drawer.open) {
    if (overModal) drawer.showModal();
    else { drawer.show(); document.body.classList.add('pdf-drawer-open'); }
  }
  let first = true;
  eachPdfPage(file, (jpeg, n, total) => {
    if (mine !== ticket) return;
    if (first) { pages.replaceChildren(); first = false; }
    const src = URL.createObjectURL(jpeg); pageUrls.push(src);
    pages.append(Object.assign(document.createElement('img'), { src, alt: `หน้า ${n} จาก ${total}` }));
  }, { maxSide: 2200, stop: () => mine !== ticket }).then(() => {
    if (mine === ticket) print.disabled = false;
  }).catch(() => {
    if (mine === ticket) pages.innerHTML = '<p class="pdf-drawer-msg">แสดงตัวอย่างไม่ได้ · กดดาวน์โหลดหรือเปิดแท็บใหม่</p>';
  });
}
