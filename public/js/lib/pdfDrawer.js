// แสดง PDF (ใบเบิก ใบเคลียร์ ใบรับรองฯ ชุดเอกสาร หลักฐาน) และรูป (สลิป ไฟล์สแกน) ใน Drawer ด้านขวาของหน้าจอ · ปริ้น / ดาวน์โหลด / เปิดแท็บใหม่
// PDF วาดทุกหน้าเป็นรูปด้วย pdf.js (แสดงได้ทุกเบราว์เซอร์ รวมมือถือ) · รูปแสดงไฟล์เดิม
// { print: true } = สั่งปริ้นทันทีเมื่อเตรียมหน้าเสร็จ
// ไม่บังหน้า: เปิดแบบไม่ modal หน้าเว็บหดเหลือฝั่งซ้าย ยังกรอกช่องต่าง ๆ ได้ขณะดูไฟล์ (body.pdf-drawer-open)
// ยกเว้นเปิดจากหน้าต่างที่ modal อยู่ (เช่น จัดลำดับเอกสาร) ต้องเปิดแบบ modal ไม่งั้นกดอะไรไม่ได้ · Esc ปิด
import { eachPdfPage } from './slipOCR.js';
import { stepZoom } from './zoom.js';

let drawer, url, pageUrls = [], ticket = 0, title = '', zoom = 1;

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

// ย่อ / ขยาย: 1 = พอดีความกว้าง · คงตำแหน่งที่ดูอยู่ (สัดส่วนการเลื่อน)
function setZoom(z) {
  const pages = drawer.querySelector('.pdf-drawer-pages');
  const fx = pages.scrollWidth > pages.clientWidth ? pages.scrollLeft / (pages.scrollWidth - pages.clientWidth) : 0.5;
  const fy = pages.scrollHeight ? pages.scrollTop / pages.scrollHeight : 0;
  zoom = z;
  pages.style.setProperty('--zoom', z);
  drawer.querySelector('[data-zoom-fit]').textContent = Math.round(z * 100) + '%';
  drawer.querySelector('[data-zoom-out]').disabled = stepZoom(z, -1) === z;
  drawer.querySelector('[data-zoom-in]').disabled = stepZoom(z, 1) === z;
  pages.scrollTop = fy * pages.scrollHeight;
  pages.scrollLeft = fx * Math.max(0, pages.scrollWidth - pages.clientWidth);
}

function build() {
  drawer = document.createElement('dialog');
  drawer.className = 'pdf-drawer';
  drawer.setAttribute('aria-label', 'ตัวอย่างไฟล์');
  drawer.innerHTML = `<header class="pdf-drawer-head"><strong class="pdf-drawer-title"></strong>
    <span class="pdf-drawer-actions"><button type="button" class="btn sm primary" data-print disabled>ปริ้น</button>
    <a class="btn sm" data-download>ดาวน์โหลด</a>
    <a class="btn sm" data-tab target="_blank" rel="noopener">เปิดแท็บใหม่</a>
    <button type="button" class="btn sm" data-close aria-label="ปิด">ปิด ✕</button></span></header>
    <div class="pdf-drawer-pages" tabindex="0"></div>
    <div class="pdf-drawer-zoom" role="group" aria-label="ย่อ / ขยาย">
      <button type="button" data-zoom-out aria-label="ย่อ" title="ย่อ (Ctrl + เลื่อนลง)">−</button>
      <button type="button" data-zoom-fit title="พอดีความกว้าง">100%</button>
      <button type="button" data-zoom-in aria-label="ขยาย" title="ขยาย (Ctrl + เลื่อนขึ้น)">+</button></div>`;
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('[data-close]')) drawer.close();
    if (e.target.closest('[data-print]')) printPages();
    if (e.target.closest('[data-zoom-in]')) setZoom(stepZoom(zoom, 1));
    if (e.target.closest('[data-zoom-out]')) setZoom(stepZoom(zoom, -1));
    if (e.target.closest('[data-zoom-fit]')) setZoom(1);
  });
  // Ctrl / ⌘ + ล้อเมาส์ หรือ pinch บน trackpad = ย่อ / ขยาย
  let wheelAt = 0;
  drawer.querySelector('.pdf-drawer-pages').addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (Date.now() - wheelAt < 120 || !e.deltaY) return;
    wheelAt = Date.now();
    setZoom(stepZoom(zoom, e.deltaY < 0 ? 1 : -1));
  }, { passive: false });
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

const isImage = (blob, name) => /^image\//.test(blob.type) || /\.(jpe?g|png|webp)$/i.test(String(name || ''));

export function showPdf(blob, name, { print: autoPrint = false } = {}) {
  if (!drawer) build();
  release();
  const mine = ++ticket;
  title = name;
  const image = isImage(blob, name);
  const file = image || blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  url = URL.createObjectURL(file);
  drawer.querySelector('.pdf-drawer-title').textContent = name;
  const dl = drawer.querySelector('[data-download]');
  dl.href = url; dl.download = name;
  drawer.querySelector('[data-tab]').href = url;
  const print = drawer.querySelector('[data-print]');
  print.disabled = true;
  const pages = drawer.querySelector('.pdf-drawer-pages');
  pages.innerHTML = '<p class="pdf-drawer-msg">กำลังเตรียมตัวอย่าง…</p>';
  setZoom(1);
  const overModal = [...document.querySelectorAll('dialog[open]')].some((d) => d !== drawer && d.matches(':modal'));
  if (drawer.open && drawer.matches(':modal') !== overModal) drawer.close();
  if (!drawer.open) {
    if (overModal) drawer.showModal();
    else { drawer.show(); document.body.classList.add('pdf-drawer-open'); }
  }
  const ready = () => { if (mine !== ticket) return; print.disabled = false; if (autoPrint) printPages(); };
  const failed = () => { if (mine === ticket) pages.innerHTML = '<p class="pdf-drawer-msg">แสดงตัวอย่างไม่ได้ · กดดาวน์โหลดหรือเปิดแท็บใหม่</p>'; };
  if (image) {
    const img = Object.assign(document.createElement('img'), { src: url, alt: name });
    img.decode().then(() => { if (mine === ticket) { pages.replaceChildren(img); ready(); } }, failed);
    return;
  }
  let first = true;
  eachPdfPage(file, (jpeg, n, total) => {
    if (mine !== ticket) return;
    if (first) { pages.replaceChildren(); first = false; }
    const src = URL.createObjectURL(jpeg); pageUrls.push(src);
    pages.append(Object.assign(document.createElement('img'), { src, alt: `หน้า ${n} จาก ${total}` }));
  }, { maxSide: 2200, stop: () => mine !== ticket }).then(ready, failed);
}
