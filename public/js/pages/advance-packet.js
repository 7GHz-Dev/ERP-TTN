// Compose vouchers locally. Only signed documents explicitly uploaded by accounting carry signatures.
import { showPdf } from '../lib/pdfDrawer.js';
import { esc, toastError } from '../ui.js';
import { todayBkk, fmtDate } from '../lib/dates.js';
import { clearanceTotals, certDefaults, COMPANY } from '../lib/clearance.js';
import { bahtText } from '../lib/bahtText.js';

const titles = ['ใบเบิกเงินทดรอง','ใบเคลียร์เงินทดรอง','ใบรับรองแทนใบเสร็จรับเงิน'];
const money = (n) => Number(n || 0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function dialog(title) {
  const d = document.createElement('dialog');
  d.className = 'advance-dialog advance-editor';
  d.innerHTML = `<div class="advance-dialog-heading"><h2>${esc(title)}</h2><button type="button" class="btn" aria-label="ปิด">×</button></div><div class="advance-dialog-body"></div>`;
  d.querySelector('button').onclick = () => d.close();
  document.body.append(d);
  d.addEventListener('close',() => d.remove(),{once:true});
  d.showModal();
  return d;
}
// PDF ที่สร้างแล้ว: แสดงใน Drawer ด้านขวา (มีปุ่มดาวน์โหลดใน Drawer)
const download = (blob,name) => showPdf(blob,name);
const defaults = (job,line) => ({
  no:line?.voucher?.number || line?.ref || '', date:line?.voucher?.issue_date || line?.doc_date || todayBkk(), author:line?.voucher?.author || '', payee:job.driver_name, plates:line?.voucher?.plates || '',
  company:'', address:'', tax:'', identity:'', position:'พนักงานขับรถ', start:job.pickup_date || todayBkk(),
  end:line?.doc_date || todayBkk(), words:'', item:line?.item || 'ค่าเที่ยว', value:line?.gross ?? '',
});
const labels = {no:'เลขที่เอกสาร',date:'วันที่เอกสาร',author:'ชื่อผู้เบิก',payee:'จ่ายให้',plates:'ทะเบียนหัว – หาง',
  company:'ชื่อบริษัท',address:'ที่อยู่บริษัท',tax:'เลขประจำตัวผู้เสียภาษีบริษัท',identity:'เลขประจำตัวประชาชนผู้รับเงิน',
  position:'ตำแหน่ง',start:'ตั้งแต่วันที่',end:'ถึงวันที่',words:'จำนวนเงินตัวอักษร',item:'รายการ',value:'จำนวนเงิน (บาท)'};
function editTemplate(type, data, done, saveLabel) {
  const d = dialog(titles[type]);
  const keys = type === 2 ? ['payee','identity','position','plates','item','value','words','no','date','start','end','company','address','tax'] : ['no','date','author','payee','plates'];
  d.lastElementChild.innerHTML = `<form class="advance-fields">${keys.map((k) => `<label${['company','address','words'].includes(k) ? ' class="advance-span"' : ''}>${labels[k]}<input class="in" name="${k}" value="${esc(data[k])}" type="${['date','start','end'].includes(k) ? 'date' : k === 'value' ? 'number' : 'text'}" ${k === 'value' ? 'min="0.01" step="0.01"' : ''} ${k === 'identity' ? 'inputmode="numeric" placeholder="13 หลัก"' : ''} maxlength="160" ${['date','no','payee','value','company'].includes(k) ? 'required' : ''}></label>`).join('')}
    <button class="btn primary advance-span">${saveLabel}</button></form>`;
  const form = d.querySelector('form');
  // จำนวนเงินตัวอักษรตามจำนวนเงิน
  form.addEventListener('input',(e) => { if (e.target.name === 'value' && form.elements.words) form.elements.words.value = bahtText(e.target.value); });
  form.onsubmit = async (e) => {
    e.preventDefault(); const b=e.submitter; b.disabled=true;
    try { await done({...data,...Object.fromEntries(new FormData(e.target))}); d.close(); }
    catch(err){ toastError(err); } finally { b.disabled=false; }
  };
}

// ── แบบฟอร์ม PDF (A4) วาดบน canvas แล้วฝังใน PDF · ฟอนต์ Sarabun (ฟอนต์มาตรฐานเอกสารราชการ/ทางการ) ─────────
const PAGE_W = 595.28, PAGE_H = 841.89, K = 1240 / PAGE_W, L = 42, R = PAGE_W - 42, W = R - L;
const FONT = '"Sarabun","IBM Plex Sans Thai",sans-serif';
const INK = '#111827', MUTE = '#6b7280', RULE = '#374151', SHADE = '#f3f5f8', HEAD = '#e6eaf0';
let fontReady;
function formFont() {
  return fontReady ||= (async () => {
    const link = Object.assign(document.createElement('link'), { rel:'stylesheet', href:'https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600;700&display=swap' });
    document.head.append(link);
    await new Promise((ok) => { link.onload = ok; link.onerror = ok; });
    try { await Promise.all(['400','600','700'].map((w) => document.fonts.load(`${w} 12px Sarabun`,'ใบเบิกเงิน'))); } catch {}
    await document.fonts.ready;
  })();
}
function sheet() {
  const c = document.createElement('canvas'); c.width = 1240; c.height = Math.round(PAGE_H * K);
  const g = c.getContext('2d'); g.scale(K,K); g.fillStyle = '#fff'; g.fillRect(0,0,PAGE_W,PAGE_H);
  const font = (size,w) => { g.font = `${w} ${size}px ${FONT}`; };
  const t = (s,x,y,{ size=11, w=400, align='left', color=INK, max }={}) => {
    font(size,w); g.fillStyle = color; g.textAlign = align; g.textBaseline = 'alphabetic';
    if (max) g.fillText(String(s ?? ''),x,y,max); else g.fillText(String(s ?? ''),x,y);
  };
  const line = (x1,y1,x2,y2,{ width=.6, color=RULE, dash }={}) => {
    g.save(); g.strokeStyle = color; g.lineWidth = width; if (dash) g.setLineDash(dash);
    g.beginPath(); g.moveTo(x1,y1); g.lineTo(x2,y2); g.stroke(); g.restore();
  };
  const rect = (x,y,w,h,{ fill, stroke=RULE, width=.6, r=0 }={}) => {
    g.save(); g.beginPath(); if (r) g.roundRect(x,y,w,h,r); else g.rect(x,y,w,h);
    if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke(); } g.restore();
  };
  // ตัดบรรทัดภาษาไทยตามคำ
  const wrap = (s,maxW,{ size=11, w=400 }={}) => {
    font(size,w);
    const parts = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter('th',{ granularity:'word' }).segment(s)].map((x) => x.segment) : s.split(/(\s+)/);
    const out = []; let cur = '';
    for (const p of parts) { if (g.measureText(cur + p).width > maxW && cur.trim()) { out.push(cur.trimEnd()); cur = p.trimStart(); } else cur += p; }
    if (cur.trim()) out.push(cur.trimEnd());
    return out;
  };
  return { c, t, line, rect, wrap };
}
const idCard = (v) => { const d = String(v || '').replace(/\D/g,''); return d.length === 13 ? `${d[0]} ${d.slice(1,5)} ${d.slice(5,10)} ${d.slice(10,12)} ${d[12]}` : String(v || ''); };
const companyShort = (name) => String(name || '').replace(/\s*\(สำนักงานใหญ่\)\s*$/,'');

// กล่องเลขที่/วันที่ มุมขวา
function docBox(s,y,no,dateLabel,date) {
  const bw = 156, bx = R - bw;
  s.rect(bx,y,bw,48,{ r:4 }); s.line(bx,y+24,R,y+24,{ width:.4, color:'#9ca3af' });
  s.t('เลขที่',bx+10,y+16,{ size:9.5, color:MUTE }); s.t(no,R-10,y+17,{ size:12.5, w:700, align:'right' });
  s.t(dateLabel,bx+10,y+40,{ size:9.5, color:MUTE }); s.t(fmtDate(date),R-10,y+40,{ size:11, w:600, align:'right' });
}
function rules(s,y) { s.line(L,y,R,y,{ width:1.4, color:INK }); s.line(L,y+3,R,y+3,{ width:.5, color:INK }); }
// ตาราง: cols = [[หัว, กว้าง, ชิด]] · rows = [[...]] · คืนค่า y ท้ายตาราง
function table(s,y,cols,rows,minRows,total) {
  const h = 23, xs = []; let x = L; for (const [,w] of cols) { xs.push(x); x += w; }
  s.rect(L,y,W,h,{ fill:HEAD, stroke:null });
  cols.forEach(([head,w],i) => s.t(head,xs[i]+w/2,y+15.5,{ size:10.5, w:700, align:'center' }));
  const top = y; y += h;
  const all = [...rows]; while (all.length < minRows) all.push(cols.map(() => ''));
  for (const r of all) {
    s.line(L,y,R,y,{ width:.4, color:'#9ca3af' });
    cols.forEach(([,w,align],i) => s.t(r[i],align === 'right' ? xs[i]+w-8 : align === 'center' ? xs[i]+w/2 : xs[i]+8,y+16,{ size:11, align, max:w-14 }));
    y += h;
  }
  if (total) {
    s.rect(L,y,W,h+3,{ fill:SHADE, stroke:null }); s.line(L,y,R,y,{ width:.8 });
    const amtW = cols[cols.length-1][1];
    s.t('รวมเงิน',L+8,y+17,{ size:11, w:700 });
    s.t(`(${bahtText(total)})`,L+52,y+17,{ size:11, max:W-amtW-62 });
    s.t(money(total),R-8,y+17,{ size:12, w:700, align:'right' });
    y += h+3;
  }
  s.rect(L,top,W,y-top,{ width:.8 });
  for (let i=1;i<xs.length;i++) s.line(xs[i],top,xs[i],total ? y-h-3 : y,{ width:.4, color:'#9ca3af' });
  return y;
}
// ช่องลงชื่อ
function signs(s,y,list) {
  const w = W / list.length;
  list.forEach(([role,name,date],i) => {
    const cx = L + w*i + w/2;
    const half = Math.min(w/2-12,90);
    s.line(cx-half,y,cx+half,y,{ width:.6, dash:[1.5,2], color:INK });
    s.t('(',cx-half,y+15,{ size:10 }); s.t(')',cx+half,y+15,{ size:10, align:'right' });
    if (name) s.t(name,cx,y+15,{ size:10, align:'center', max:half*2-14 });
    s.t(role,cx,y+31,{ size:10.5, w:700, align:'center' });
    s.t(date ? 'วันที่ '+fmtDate(date) : 'วันที่ ......../......../........',cx,y+46,{ size:8.5, color:MUTE, align:'center', max:half*2 });
  });
}
async function addCanvas(pdf,c) {
  const img = await pdf.embedPng(c.toDataURL('image/png'));
  pdf.addPage([PAGE_W,PAGE_H]).drawImage(img,{ x:0, y:0, width:PAGE_W, height:PAGE_H });
}

async function voucher(pdf,type,f,job,lines) {
  await formFont();
  if (type === 2) return certificate(pdf,f);
  const amounts = lines.filter((l) => l.kind==='expense');
  const adv = lines.find((l) => l.kind==='advance');
  const items = type===0 ? [['เงินทดรองจ่ายรถบริษัท',adv?.gross ?? job.planned]] : amounts.map((l) => [l.item + (l.note ? '  '+l.note : ''),l.gross]);
  const sum = items.reduce((a,[,v]) => a+Math.round(Number(v||0)*100),0)/100;
  const chunk = 10, pages = Math.max(1,Math.ceil(items.length/chunk));
  for (let p=0;p<pages;p++) {
    const s = sheet(), last = p === pages-1;
    // หัวกระดาษ: บริษัท + เลขที่/วันที่
    s.t(COMPANY.name,L,58,{ size:13.5, w:700, max:330 });
    s.t(COMPANY.address,L,74,{ size:9.5, color:MUTE, max:340 });
    s.t('เลขประจำตัวผู้เสียภาษีอากร '+COMPANY.tax,L,88,{ size:9.5, color:MUTE });
    docBox(s,44,f.no,type ? 'วันที่เคลียร์' : 'วันที่เบิกเงิน',f.date);
    rules(s,104);
    s.t(titles[type],PAGE_W/2,140,{ size:19, w:700, align:'center' });
    s.t(type ? 'ADVANCE CLEARANCE' : 'ADVANCE PAYMENT VOUCHER',PAGE_W/2,156,{ size:8.5, color:MUTE, align:'center' });
    // รายละเอียดงาน
    s.rect(L,172,W,62,{ fill:SHADE, stroke:null, r:5 });
    const kv = (label,value,x,y) => { s.t(label,x,y,{ size:9.5, color:MUTE }); s.t(value || '–',x+82,y,{ size:11, w:600, max:W/2-100 }); };
    kv('ชื่อผู้เบิก',f.author,L+12,191); kv('จ่ายให้',f.payee,L+12,207); kv('ทะเบียนหัว – หาง',f.plates,L+12,223);
    kv('เลข B/L',job.bl_no,L+W/2+8,191); kv('เลขตู้',job.container_no,L+W/2+8,207);
    kv(type ? 'อ้างอิงใบเบิก' : 'Job No.',type ? 'เลขที่ '+f.no : job.job_no,L+W/2+8,223);
    const slice = items.slice(p*chunk,(p+1)*chunk).map(([d,v],i) => [p*chunk+i+1,d,money(v)]);
    let y = table(s,250,[['ลำดับ',46,'center'],['รายการ',W-46-124,'left'],['จำนวนเงิน (บาท)',124,'right']],slice,type ? 7 : 5,last ? sum : 0);
    if (!last) s.t('มีต่อหน้าถัดไป',R,y+16,{ size:9.5, color:MUTE, align:'right' });
    if (type===1 && last) {
      // สรุปการเคลียร์: เงินทดรอง − ค่าใช้จ่าย + ส่วนเกินที่ไม่อนุมัติ = ยอดคืน/โอนเพิ่ม
      const tt = clearanceTotals(adv?.gross,amounts);
      const rowsSum = [['เงินทดรองจ่ายตามใบเบิกเลขที่ '+f.no,money(adv?.gross)],['หัก  ค่าใช้จ่ายตามใบเคลียร์',money(tt.spent)]];
      if (tt.disallowed) rowsSum.push(['บวก  ส่วนเกินที่ไม่อนุมัติ',money(tt.disallowed)]);
      const bx = L + W*0.4, bw = W*0.6; y += 16;
      const bh = rowsSum.length*19 + 50;
      s.rect(bx,y,bw,bh,{ r:4 });
      rowsSum.forEach(([a,b],i) => { s.t(a,bx+10,y+17+i*19,{ size:10.5 }); s.t(b,R-10,y+17+i*19,{ size:11, align:'right' }); });
      const ly = y + rowsSum.length*19 + 4;
      s.rect(bx,ly,bw,bh-(ly-y),{ fill:SHADE, stroke:null }); s.line(bx,ly,R,ly,{ width:.8 });
      s.t(tt.balance<0 ? 'บริษัทต้องโอนเพิ่มให้คนขับ' : 'คนขับต้องคืนเงินให้บริษัท',bx+10,ly+18,{ size:11.5, w:700 });
      s.t(money(Math.abs(tt.balance)),R-10,ly+18,{ size:13, w:700, align:'right' });
      s.t(`(${bahtText(Math.abs(tt.balance))})`,R-10,ly+34,{ size:9.5, color:MUTE, align:'right', max:bw-20 });
      s.rect(bx,y,bw,bh,{ r:4 });
    }
    if (last) signs(s,Math.min(y+(type===1?150:70),PAGE_H-90),[['ผู้จัดทำ',f.author,f.date],['ผู้ตรวจสอบ'],['ผู้อนุมัติ'],['ผู้จ่ายเงิน'],['ผู้รับเงิน',f.payee]]);
    if (pages > 1) s.t(`หน้า ${p+1}/${pages}`,R,PAGE_H-24,{ size:8.5, color:MUTE, align:'right' });
    await addCanvas(pdf,s.c);
  }
}

// ใบรับรองแทนใบเสร็จรับเงิน
async function certificate(pdf,f) {
  const s = sheet(), mid = PAGE_W/2;
  s.t(f.company,mid,58,{ size:14, w:700, align:'center', max:W });
  s.t(f.address,mid,75,{ size:10, color:MUTE, align:'center', max:W });
  s.t('เลขประจำตัวผู้เสียภาษีอากร '+f.tax,mid,90,{ size:10, color:MUTE, align:'center' });
  rules(s,102);
  s.t(titles[2],mid,138,{ size:19, w:700, align:'center' });
  docBox(s,154,f.no,'วันที่',f.date);
  s.t('จ่ายให้',L,172,{ size:9.5, color:MUTE }); s.t(f.payee,L+100,172,{ size:12, w:600, max:220 });
  s.t('เลขประจำตัวประชาชน',L,194,{ size:9.5, color:MUTE }); s.t(idCard(f.identity) || '........................................',L+100,194,{ size:11.5, w:600 });
  const value = Number(f.value || 0);
  let y = table(s,220,[['วัน เดือน ปี',92,'center'],['รายละเอียดรายจ่าย',W-92-124,'left'],['จำนวนเงิน (บาท)',124,'right']],
    [[fmtDate(f.end),f.item,money(value)],['','ทะเบียนหัว – หาง  '+(f.plates || '–'),'']],6,0);
  // แถวรวม: ใช้ตัวอักษรที่กรอก (คำนวณให้อัตโนมัติ)
  s.rect(L,y,W,26,{ fill:SHADE }); s.line(R-124,y,R-124,y+26,{ width:.4, color:'#9ca3af' });
  s.t('รวมเงิน',L+8,y+17,{ size:11, w:700 }); s.t(`(${f.words || bahtText(value)})`,L+52,y+17,{ size:11, max:W-190 });
  s.t(money(value),R-8,y+17,{ size:12, w:700, align:'right' });
  s.rect(L,220,W,y+26-220,{ width:.8 });
  y += 58;
  const text = `ข้าพเจ้า ${f.payee} ตำแหน่ง ${f.position || '–'} ขอรับรองว่า รายจ่ายข้างต้นนี้ไม่อาจเรียกเก็บใบเสร็จรับเงินจากผู้รับได้ และข้าพเจ้าได้จ่ายไปในงานของ${companyShort(f.company)} โดยแท้ ตั้งแต่วันที่ ${fmtDate(f.start)} ถึงวันที่ ${fmtDate(f.end)}`;
  s.wrap(text,W-30,{ size:11.5 }).forEach((ln,i) => s.t(ln,i ? L : L+30,y+i*20,{ size:11.5 }));
  signs(s,y+110,[['ผู้เบิกจ่าย',f.payee],['ผู้อนุมัติ']]);
  await addCanvas(pdf,s.c);
}
// ข้อมูลใบรับรองฯ จากใบเบิกของงาน (หน้าใบเบิกส่งแถวใบเบิกมา · หน้าเคลียร์ยอดมีใบเบิกผูกกับรายการเงินทดรอง)
function certFields(job,lines,line) {
  const adv = lines.find((l) => l.kind==='advance');
  const row = job.number != null ? job : { number:adv?.voucher?.number ?? '', issue_date:adv?.voucher?.issue_date || job.pickup_date || todayBkk(),
    plates:adv?.voucher?.plates || '', driver_name:job.driver_name };
  return certDefaults(row,line || {});
}
export function createVoucher(job,lines,line,onFile) {
  const type=line.kind==='advance'?0:line.kind==='expense'?2:1;
  editTemplate(type,type===2 ? certFields(job,lines,line) : defaults(job,line),async(f)=>{
    const pdf=await PDFLib.PDFDocument.create();await voucher(pdf,type,f,job,lines);
    const file=new File([await pdf.save()],titles[type]+'-'+f.no+'.pdf',{type:'application/pdf'});
    onFile(file,f);setTimeout(()=>showPdf(file,file.name)); // หลังปิดหน้ากรอก = Drawer ไม่ modal กรอกหน้าเว็บต่อได้
  },'สร้างและแนบกับรายการ');
}
async function appendFile(pdf,blob) {
  if(blob.type.includes('pdf') || (await blob.slice(0,5).text())==='%PDF-'){
    const source=await PDFLib.PDFDocument.load(await blob.arrayBuffer());
    for(const page of await pdf.copyPages(source,source.getPageIndices())) pdf.addPage(page);
    return;
  }
  const bitmap=await createImageBitmap(blob);const c=document.createElement('canvas');
  const scale=Math.min(1,2400/Math.max(bitmap.width,bitmap.height));c.width=Math.max(1,Math.round(bitmap.width*scale));c.height=Math.max(1,Math.round(bitmap.height*scale));
  const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height);g.drawImage(bitmap,0,0,c.width,c.height);bitmap.close();
  const img=await pdf.embedJpg(c.toDataURL('image/jpeg',.94));const p=pdf.addPage([595.28,841.89]);const s=img.scaleToFit(565,812);
  p.drawImage(img,{x:(595.28-s.width)/2,y:(841.89-s.height)/2,...s});
}
export function openPacket(job,lines,bucket,evidence=[]) {
  const dlg=dialog('จัดลำดับเอกสารและรวม PDF');
  const entries=[];
  const template=(i,line)=>({type:i,label:titles[i],fields:i===2?certFields(job,lines,line):defaults(job,line)});
  const advance=lines.find((l)=>l.kind==='advance');
  const expense=lines.find((l)=>l.kind==='expense' && (l.receipt_type==='ใบรับรองแทนใบเสร็จ'||l.item==='ค่าเที่ยว'));
  const addFiles=(l)=>{for(const f of l.attachments||[]) entries.push({line:l.id,file:f,label:(l.item||l.receipt_type||'หลักฐาน')+' · '+f.name});};
  if(!advance?.attachments.some((f)=>f.name.startsWith(titles[0]+'-'))) entries.push(template(0,advance));
  if(advance)addFiles(advance);
  entries.push(template(1,advance));
  for(const l of lines.filter((l)=>l!==advance)){
    if(l===expense&&!l.attachments.some((f)=>f.name.startsWith(titles[2]+'-')))entries.push(template(2,l));
    addFiles(l);
  }
  // หลักฐานรวมของงาน (ไฟล์สแกน อัปที่หน้าใบเบิก)
  for(const f of evidence) entries.push({line:'evidence',file:f,label:'หลักฐานรวม · '+f.name});
  const render=()=>{
    dlg.lastElementChild.innerHTML=`<div class="advance-actions">${titles.map((t,i)=>`<button class="btn sm" data-add="${i}">+ ${t}</button>`).join('')}</div>
      <ol>${entries.map((v,i)=>`<li style="margin:8px 0">${esc(v.label)} <span class="advance-actions">
      ${v.file?'':'<button class="btn sm" data-edit>กรอกใบ</button><button class="btn sm" data-one>ดาวน์โหลดใบ</button>'}
      <button class="btn sm" data-up ${i?'':'disabled'}>ขึ้น</button><button class="btn sm" data-down ${i+1<entries.length?'':'disabled'}>ลง</button><button class="btn sm" data-del>นำออก</button></span></li>`).join('')}</ol>
      <button class="btn primary" data-build ${entries.length?'':'disabled'}>ดาวน์โหลด PDF ตามลำดับนี้</button>`;
  };
  render();
  dlg.lastElementChild.onclick=async(e)=>{
    const b=e.target.closest('button');if(!b)return;
    const list=[...dlg.querySelectorAll('li')];const i=list.indexOf(b.closest('li'));const v=entries[i];
    if(b.dataset.add!=null){const t=Number(b.dataset.add);entries.push(template(t,t===2?expense:advance));return render();}
    if(b.hasAttribute('data-del')){entries.splice(i,1);return render();}
    if(b.hasAttribute('data-up')||b.hasAttribute('data-down')){const j=i+(b.hasAttribute('data-up')?-1:1);[entries[i],entries[j]]=[entries[j],entries[i]];return render();}
    if(b.hasAttribute('data-edit'))return editTemplate(v.type,v.fields,(f)=>{v.fields=f;},'ใช้ข้อมูลนี้');
    const single=b.hasAttribute('data-one');
    const hasEvidence=entries.some((entry)=>entry.line==='evidence');
    if(!single && lines.some((l)=>!(l.kind==='expense'&&hasEvidence)&&!entries.some((entry)=>entry.file && entry.line===l.id))){
      return toastError(new Error('ชุดสุดท้ายต้องมีหลักฐานอย่างน้อยหนึ่งไฟล์ของทุกรายการ สามารถดาวน์โหลดใบแยกเพื่อแนบก่อนได้'));
    }
    const targets=single?[v]:entries.slice();
    const missing=targets.find((x)=>!x.file&&(!x.fields.no||!x.fields.payee||(x.type===2&&(!x.fields.company||!Number(x.fields.value)))));
    if(missing)return editTemplate(missing.type,missing.fields,(f)=>{missing.fields=f;},'ใช้ข้อมูลนี้');
    b.disabled=true;
    try{
      const pdf=await PDFLib.PDFDocument.create();
      for(const entry of targets){
        if(!entry.file){await voucher(pdf,entry.type,entry.fields,job,lines);continue;}
        const {data,error}=await bucket.download(entry.file.path);if(error)throw error;
        try{await appendFile(pdf,data);}catch{throw new Error('รวมไฟล์ไม่ได้ กรุณาตรวจไฟล์ '+entry.file.name);}
      }
      download(new Blob([await pdf.save()],{type:'application/pdf'}),(targets.length===1?targets[0].label:'ชุดเงินทดรองจ่าย')+'-'+job.job_no+'.pdf');
    }catch(err){toastError(err);}finally{b.disabled=false;}
  };
}

// ใบเบิกเงินทดรองของแถวใบเบิก เป็นไฟล์ PDF (ชื่อ "ใบเบิกเงินทดรอง-เลขที่.pdf" ให้ advance_set_voucher_file เก็บทับใบเดิม)
export async function voucherFile(row) {
  const pdf = await PDFLib.PDFDocument.create();
  const line = {kind:'advance',gross:row.gross};
  await voucher(pdf,0,{no:row.number,date:row.issue_date,author:row.author,payee:row.driver_name,plates:row.plates},row,[line]);
  return new File([await pdf.save()],titles[0]+'-'+row.number+'.pdf',{type:'application/pdf'});
}
export async function downloadAdvanceVoucher(row) {
  const file = await voucherFile(row);
  download(file,file.name);
}

async function addStored(pdf,bucket,file) {
  const {data,error}=await bucket.download(file.path);if(error)throw error;
  try{await appendFile(pdf,data);}catch{throw new Error('รวมไฟล์ไม่ได้ กรุณาตรวจไฟล์ '+file.name);}
}
// ใบเคลียร์เงินทดรอง (เลขเดียวกับใบเบิก) จากหน้าใบเบิก · ส่ง bucket มาด้วย = ชุดเอกสารเต็ม:
// ใบเบิก → สลิปโอน → ใบเคลียร์ → หลักฐานรับคืน/โอนเพิ่ม → หลักฐานแต่ละรายการตามลำดับในใบเคลียร์
export async function downloadClearance(row,items,date,bucket=null,others=[]) {
  const pdf=await PDFLib.PDFDocument.create();
  const expenses=items.map((l)=>({...l,kind:'expense'}));
  const adv={kind:'advance',gross:row.gross,attachments:row.attachments||[]};
  const lines=[adv,...expenses];
  const job={bl_no:row.bl_no,container_no:row.container_no};
  const f={no:row.number,date,author:row.author,payee:row.driver_name,plates:row.plates};
  if(bucket){
    if(!adv.attachments.some((x)=>x.name.startsWith(titles[0]+'-'))) await voucher(pdf,0,{...f,date:row.issue_date},job,lines);
    for(const x of adv.attachments) await addStored(pdf,bucket,x);
  }
  await voucher(pdf,1,f,job,lines);
  if(bucket) for(const l of [...others,...expenses]) for(const x of l.attachments||[]) await addStored(pdf,bucket,x);
  download(new Blob([await pdf.save()],{type:'application/pdf'}),(bucket?'ชุดเคลียร์เงินทดรอง-':'ใบเคลียร์เงินทดรอง-')+row.number+'.pdf');
}

// ── ไฟล์รวมของใบเคลียร์ ตามลำดับที่จัดในหน้าใบเบิก ─────────────────────────────────────────────
// entries: [{kind:'voucher'|'clearance'|'cert'|'file', file?}] · ใบเบิกใช้ไฟล์ที่สร้างเก็บไว้ ถ้าไม่มีสร้างให้ · ใบรับรองฯ สร้างจาก certFields
export async function buildPacket(row,entries,{expenses,date,cert,bucket}) {
  const pdf=await PDFLib.PDFDocument.create();
  const adv={kind:'advance',gross:row.gross,attachments:row.attachments||[]};
  const lines=[adv,...expenses.map((l)=>({...l,kind:'expense'}))];
  const job={bl_no:row.bl_no,container_no:row.container_no};
  const f={no:row.number,date,author:row.author,payee:row.driver_name,plates:row.plates};
  const docs=new Map(); // ไฟล์ที่โหลดแล้ว (แยกหน้าจากไฟล์เดียวกันหลายครั้ง โหลดครั้งเดียว)
  for(const e of entries){
    if(e.kind==='voucher'){
      const stored=adv.attachments.find((x)=>x.name.startsWith(titles[0]+'-'));
      if(stored) await addStored(pdf,bucket,stored); else await voucher(pdf,0,{...f,date:row.issue_date},job,lines);
    } else if(e.kind==='clearance') await voucher(pdf,1,f,job,lines);
    else if(e.kind==='cert'){ if(cert) await voucher(pdf,2,cert,job,lines); }
    else if(e.kind==='page') await addPage(pdf,bucket,e.file,e.page,docs);
    else await addStored(pdf,bucket,e.file);
  }
  return new Blob([await pdf.save()],{type:'application/pdf'});
}
// หน้าเดียวจากไฟล์ที่เก็บไว้ (page 1..n) · page 0 หรือรูป = ทั้งไฟล์
async function addPage(pdf,bucket,file,page,docs) {
  if(!docs.has(file.path)) docs.set(file.path,(async()=>{
    const {data,error}=await bucket.download(file.path);if(error)throw error;
    const pdfFile=data.type.includes('pdf')||(await data.slice(0,5).text())==='%PDF-';
    return {data,src:pdfFile?await PDFLib.PDFDocument.load(await data.arrayBuffer(),{ignoreEncryption:true}):null};
  })());
  try{
    const {data,src}=await docs.get(file.path);
    if(src&&page>0){const [p]=await pdf.copyPages(src,[page-1]);pdf.addPage(p);}
    else await appendFile(pdf,data);
  }catch{throw new Error('รวมไฟล์ไม่ได้ กรุณาตรวจไฟล์ '+file.name+(page?' หน้า '+page:''));}
}
// ข้อมูลใบรับรองแทนใบเสร็จ: ตั้งต้นจากใบเบิก + แถวค่าเที่ยว + เลขบัตร พขร. · แก้ได้ (ใช้กับไฟล์รวม / ปริ้นใบปะหน้า)
export const certFor=(row,line)=>certDefaults(row,line);
export function editCert(fields,done){ editTemplate(2,fields,(f)=>done(f),'ใช้ข้อมูลนี้'); }
