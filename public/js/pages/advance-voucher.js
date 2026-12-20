import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate } from '../lib/dates.js';
import { readSlip, slipPreview, eachPdfPage } from '../lib/slipOCR.js';
import { checkSlip } from '../lib/slipText.js';
import { showPdf } from '../lib/pdfDrawer.js';
import { downloadAdvanceVoucher, downloadClearance, voucherFile, buildPacket, certFor, editCert } from './advance-packet.js';
import { clearanceTotals, rowPayload, defaultReceipt, sortExpenses, ITEM_ORDER, newRow, autoNote, splitVat, applyPreset, defaultRows, isBlankRow, settlement, idCardName, orderPages, orderKeys, moveItem, dueText, fileItems, ID_CARD as ID_CARD_PREFIX } from '../lib/clearance.js';
import { exportSheets, DETAIL_MONEY, SUMMARY_MONEY } from '../lib/advanceExport.js';
import { moneyInputText } from '../lib/money.js';
import { todayBkk } from '../lib/dates.js';

if (new URL(location.href).searchParams.has('stage')) location.replace('/account-clearance'+location.search);
const { user } = await initPage({page:'account',roles:['account','admin']});
const $ = (id) => document.getElementById(id);
const bucket = sb.storage.from('advance-documents');
const driverDocs = sb.storage.from('driver-documents');
// ไฟล์ที่ระบบสร้าง: ชื่อขึ้นต้นแบบนี้ · สร้างใหม่ = ทับไฟล์เดิม
const VOUCHER_PREFIX='ใบเบิกเงินทดรอง-';
const named=(f,prefix)=>String(f.name).startsWith(prefix);
const cash = new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const checked = (r) => { if(r.error) throw r.error; return r.data; };
let rows=[], current, page=0, search='', nextNumber, generation=0;
const pageSize=12;

function renderList(){
  $('jobs').innerHTML=rows.map(r=>`<button class="voucher-job" data-line="${esc(r.id)}" aria-current="${r.id===current?.id}">
    <span class="vj-top"><strong>${esc(r.job_no)}</strong><span class="badge ${r.planned_only?'warn':'ok'}">${r.planned_only?'รอสลิป':'โอนแล้ว'}</span></span>
    <span class="vj-sub">${esc(r.driver_name)} · ${esc(r.container_no||'–')}</span>
    <small class="muted">${fmtDate(r.issue_date)} · ${r.number?'ใบเบิก '+r.number:'รอออกใบเบิก'}</small></button>`).join('');
}
function queueQuery(){
  let query=sb.from('advance_voucher_queue').select('*');
  if(search){
    const pattern='"%'+search.replace(/["\\%_]/g,'\\$&')+'%"';
    query=query.or(['job_no','container_no','bl_no','driver_name'].map(k=>k+'.ilike.'+pattern).join(','));
  }
  return query.order('issue_date',{ascending:false}).order('job_no',{ascending:false});
}
async function load(wanted=current?.id){
  const ticket=++generation;
  const [result,counter]=await Promise.all([queueQuery().range(page*pageSize,(page+1)*pageSize),sb.from('advance_voucher_counter').select('next_no').single()]);
  if(ticket!==generation)return;
  const list=checked(result); nextNumber=checked(counter).next_no;
  $('counter').elements.start.value=nextNumber;
  rows=list.slice(0,pageSize); current=rows.find(r=>r.id===wanted)||rows[0];
  $('prev').disabled=page===0;$('next').disabled=list.length<=pageSize;$('page').textContent='หน้า '+(page+1);
  renderList();renderVoucher();
}
const kv=(label,value)=>`<div><dt>${label}</dt><dd>${esc(value||'–')}</dd></div>`;
function renderVoucher(){
  const r=current;
  if(!r){$('voucher').innerHTML='<div class="bd">ไม่พบงานที่ยืนยันส่งงานแล้วตามคำค้น</div>';return;}
  const ro=r.office_status!=='pending';
  const files=(r.attachments||[]).map((f,i)=>({...f,i}));
  const vfile=files.find(f=>named(f,VOUCHER_PREFIX)), slips=files.filter(f=>!named(f,VOUCHER_PREFIX));
  const ready=r.number&&!r.planned_only;
  $('voucher').innerHTML=`<div class="bd vd">
    <header class="vd-head"><div><h2>${r.number?'ใบเบิกเลขที่ '+r.number:'ออกใบเบิกเงินทดรองจ่าย'}</h2>
      <span class="badge ${r.planned_only?'warn':'ok'}">${r.planned_only?'รอแนบสลิป':'บันทึกโอนแล้ว'}</span>${ro?' <span class="badge info">ส่งสำนักงานบัญชีแล้ว</span>':''}</div>
      <div class="vd-amount"><small>เงินทดรองจ่าย</small><strong>${cash.format(r.gross)}</strong><small>บาท</small></div></header>
    <form id="issue">
      <section class="vd-step"><span class="vd-num">1</span><h3>ใบเบิกและสลิปโอนเงิน</h3>
        <div class="vd-card"><dl class="vd-info">${kv('จ่ายให้',r.driver_name)}${kv('Job No.',r.job_no)}${kv('เลขตู้',r.container_no)}
          ${kv('ทะเบียนหัว – หาง',r.plates)}${kv('B/L',r.bl_no)}${kv('ผู้เบิก',r.author||user.display_name||user.username)}</dl>
        <div class="vd-row vd-card-foot"><label class="vd-field" title="ตั้งต้น = วันที่ลากตู้ · แก้ได้">วันที่เบิก<input class="in" name="issue_date" type="date" required value="${esc(r.issue_date||'')}" ${ro?'readonly':''}></label>
          <label class="vd-field">เลขที่ใบเบิก<input class="in" name="number" type="number" min="1" max="999999999" placeholder="อัตโนมัติ · ${nextNumber}" value="${r.number||''}" ${ro&&r.number?'readonly':''}></label>
          ${ro?'':`<button type="button" class="btn sm ${vfile?'':'primary'}" data-mkvoucher>${vfile?'สร้างใบเบิกใหม่ (ทับใบเดิม)':'สร้างใบเบิกเงินทดรอง'}</button>`}
          ${vfile?`<span class="vd-file"><span class="muted">ไฟล์ใบเบิก</span> <button type="button" class="link" data-file="${vfile.i}" title="เปิดไฟล์ใบเบิก">${esc(vfile.name)}</button></span>`
            :r.number?'<button type="button" class="btn sm" data-pdf>ดาวน์โหลด PDF</button>':'<span class="muted">เว้นเลขที่ว่างไว้ = ใช้เลขรันอัตโนมัติ</span>'}</div></div>
        <div class="vd-slip"><div class="vd-slip-fields"><h4 class="vd-sub">สลิปโอนเงินให้ พขร.</h4>
          ${ro?'':`<label class="vd-drop"><input name="slip" type="file" accept="${FILE_TYPES.join(',')}" hidden><span class="btn sm">${slips.length?'แนบสลิปเพิ่ม':'เลือกไฟล์สลิป'}</span><small id="slip-name" class="muted">รูปภาพหรือ PDF · สูงสุด 10 MB</small></label>`}
          <p id="slip-status" role="status" class="muted" hidden></p>
          <div class="vd-pair"><label class="vd-field">Transaction No.<input class="in" name="transaction" maxlength="120" value="${esc(r.transaction_no||'')}" ${ro?'readonly':''}></label>
          <label class="vd-field">วันที่โอนจริง<input class="in" name="transfer_date" type="date" value="${esc(r.transfer_date||'')}" ${ro?'readonly':''}></label></div>
          ${ro?'':'<div class="vd-submit"><button class="btn primary" type="submit">บันทึกสลิปโอนเงิน</button></div>'}
        </div><div class="vd-slip-view"><div id="slip-preview" class="slip-preview" hidden></div>
          ${slips.length?`<div class="slip-saved">${slips.map(f=>`<figure class="slip-thumb" data-saved="${f.i}"><span class="muted">กำลังโหลด…</span><figcaption><button type="button" class="link" data-file="${f.i}" title="เปิดไฟล์ต้นฉบับ">${esc(f.name)}</button></figcaption></figure>`).join('')}</div>`:'<p class="vd-empty muted">ยังไม่มีสลิป</p>'}
        </div></div></section>
    </form>
    <section class="clearance vd-step" aria-labelledby="clear-title"><span class="vd-num">2</span><h3 id="clear-title">ใบเคลียร์เงินทดรอง${r.number?' <small class="muted">เลขที่ '+r.number+'</small>':''}</h3>
    ${ready?'<form id="clear-form"><p class="muted">กำลังโหลดรายการ…</p></form>':'<p class="muted">สร้างใบเบิกและบันทึกสลิปโอนในขั้น 1 ก่อน แล้วจึงกรอกรายการเคลียร์</p>'}</section>
    <section class="settle vd-step" aria-labelledby="settle-title"><span class="vd-num">3</span><h3 id="settle-title">คืนเงิน / บริษัทโอนเพิ่ม</h3>
      <div id="settle">${ready?'<p class="muted">กำลังโหลด…</p>':'<p class="muted">ทำใบเคลียร์ในขั้น 2 ก่อน</p>'}</div></section>
    <section class="vd-step" aria-labelledby="files-title"><span class="vd-num">4</span><h3 id="files-title">ไฟล์สแกนใบเสร็จ และจัดเรียงหน้าเอกสาร</h3>
      ${ready?'<div id="clear-files"><p class="muted">กำลังโหลด…</p></div>':'<p class="muted">ทำใบเบิกในขั้น 1 ก่อน</p>'}</section>
</div>`;
  showSaved(r);
  if(ready) loadClearance(r).catch(err=>{if(current===r&&$('clear-form'))$('clear-form').innerHTML='<p class="advance-alert">'+esc(err.message)+'</p>';});
}
// ตัวอย่างสลิป: ไฟล์ที่เพิ่งเลือก (ก่อนบันทึก) และสลิปที่บันทึกแล้ว · คลิกรูป = เปิดไฟล์ต้นฉบับใน Drawer ด้านขวา (กรอกหน้าเว็บต่อได้)
let previewUrls=[];
function previewImg(blob,target,alt,open){
  const url=URL.createObjectURL(blob);previewUrls.push(url);
  const img=Object.assign(document.createElement('img'),{src:url,alt,title:'คลิกเพื่อดูไฟล์ใน Drawer'});
  img.onclick=()=>Promise.resolve(open()).catch(toastError);
  target.replaceChildren(img);
}
function clearPreviews(){previewUrls.forEach(u=>URL.revokeObjectURL(u));previewUrls=[];thumbCache=new Map();pageCache=new Map();pageThumbs=new Map();}
async function showSaved(r){
  clearPreviews();
  for(const fig of document.querySelectorAll('[data-saved]')){
    const f=r.attachments[Number(fig.dataset.saved)], slot=fig.firstElementChild;
    try{
      const url=checked(await bucket.createSignedUrl(f.path,300)).signedUrl;
      const res=await fetch(url);if(!res.ok)throw Error('โหลดสลิปไม่สำเร็จ');
      const blob=await slipPreview(await res.blob());
      if(current===r&&fig.isConnected)previewImg(blob,slot,f.name,()=>openStored(f));
    }catch{if(fig.isConnected)slot.textContent='แสดงตัวอย่างไม่ได้ · กดชื่อไฟล์เพื่อเปิด';}
  }
}
async function showPicked(file,box,active){
  if(!file){box.hidden=true;box.replaceChildren();return;}
  box.hidden=false;box.textContent='กำลังเตรียมตัวอย่างสลิป…';
  try{const blob=await slipPreview(file);if(active())previewImg(blob,box,file.name,()=>showBlob(file,file.name));}
  catch{if(active())box.textContent='แสดงตัวอย่างไฟล์นี้ไม่ได้';}
}

// ── ใบเคลียร์เงินทดรอง: ตารางกรอกรายการ (ไม่แนบไฟล์ทีละรายการ) + ไฟล์สแกนหลักฐานรวมของงาน + ลำดับหน้าในไฟล์รวม ────────
// รายการ = company_advance_lines kind='expense' ชุดเดียวกับหน้าเคลียร์ยอด (company_advance_save / company_advance_remove)
// หลักฐานรวม + ลำดับหน้า = advance_clearance (advance_clearance_save)
const FILE_TYPES=['image/jpeg','image/png','image/webp','application/pdf'];
const SCAN_MAX=25*1048576;
let clear={rows:[],removed:[],others:[],locked:false,date:'',ident:null,evidence:[],order:[]};
let certEdit=null; // ข้อมูลใบรับรองฯ ที่แก้เอง {line, fields} · ใช้กับงานนี้จนกว่าจะเปลี่ยนงาน
let itemChoices=ITEM_ORDER, receiptChoices=['ใบเสร็จ/ใบกำกับภาษี','ใบเสร็จรับเงิน','ใบรับรองแทนใบเสร็จ','อื่น ๆ'];
const choicesReady=sb.from('advance_choices').select('*').order('label').then(res=>{
  const list=checked(res);
  const items=list.filter(v=>v.category==='item').map(v=>v.label);
  if(items.length)itemChoices=sortExpenses(items.map(item=>({item,doc_date:'',id:item}))).map(v=>v.item);
  const receipts=list.filter(v=>v.category==='receipt').map(v=>v.label).filter(v=>!['ใบเบิกเงินทดรอง','สลิปโอนเงิน'].includes(v));
  if(receipts.length)receiptChoices=receipts;
}).catch(()=>{});
// รายการประจำ (advance_presets) · โหลดไม่ได้ = ไม่แสดง
let presets=[];
const loadPresets=()=>sb.from('advance_presets').select('*').order('label').then(res=>{presets=res.error?[]:res.data;}).catch(()=>{presets=[];});
const presetsReady=loadPresets();
const blankRow=()=>newRow(clear.date||todayBkk());
// เลขบัตร / สำเนาบัตรประชาชน พขร. (driver_identity · เฉพาะบัญชี Fleet และผู้ดูแลระบบ) · ไม่มีข้อมูล = ไม่แสดงปุ่มใช้สำเนาเดิม
async function loadIdentity(r){
  try{
    const {driver_id}=checked(await sb.from('company_advance_lines').select('driver_id').eq('id',r.id).single());
    if(!driver_id)return null;
    const res=await sb.from('driver_identity').select('national_id,id_card').eq('driver_id',driver_id).maybeSingle();
    return {driver_id,...(res.error?{}:res.data||{})};
  }catch{return null;}
}
async function loadClearance(r){
  await Promise.all([choicesReady,presetsReady]);
  const [result,ident,files]=await Promise.all([sb.from('company_advance_lines').select('id,kind,item,note,ref,doc_date,gross,vat,disallowed,receipt_type,original,attachments,office_status,updated_at')
    .eq('job_id',r.job_id).neq('kind','advance'),loadIdentity(r),
    sb.from('advance_clearance').select('evidence,page_order').eq('job_id',r.job_id).maybeSingle().then(res=>res.error?null:res.data,()=>null)]);
  const lines=checked(result);
  if(current!==r||!$('clear-form'))return;
  const expenses=sortExpenses(lines.filter(l=>l.kind==='expense'));
  const latest=expenses.map(l=>l.doc_date).sort().pop();
  if(certEdit?.line!==r.id)certEdit=null;
  clear={ident,evidence:files?.evidence||[],order:files?.page_order||[],removed:[],others:lines.filter(l=>l.kind!=='expense').sort((a,b)=>String(a.doc_date).localeCompare(String(b.doc_date))),locked:r.office_status!=='pending'||lines.some(l=>l.office_status!=='pending'),
    date:latest||todayBkk(),rows:expenses.map(l=>({id:l.id,updated_at:l.updated_at,item:l.item,note:l.note,ref:l.ref||'',doc_date:l.doc_date,
      gross:String(l.gross),vat:Number(l.vat)?String(l.vat):'',vat_rate:Number(l.vat)?'7':'',disallowed:Number(l.disallowed)?String(l.disallowed):'',
      receipt_type:l.receipt_type,original:l.original,files:[...(l.attachments||[])],pending:[],dirty:false}))};
  // ใบเคลียร์ใหม่: 5 แถวตามชีต (ค่าเที่ยว ค่าเข้าท่า ค่าทางด่วน ×2 ค่าคืนตู้เปล่า) · แถวที่ไม่กรอกยอดไม่ถูกบันทึก
  if(!clear.rows.length&&!clear.locked)clear.rows=defaultRows(clear.date,r.number,r.container_no);
  renderClearance();
}
const opts=(list,value,blank)=>(blank?`<option value="">${blank}</option>`:'')+[...new Set([...list,...(value&&!list.includes(value)?[value]:[])])]
  .map(v=>`<option ${v===value?'selected':''}>${esc(v)}</option>`).join('');
// Date type ไม่แสดงในตาราง: ระบบกำหนดจากชนิดรายการ (kind) เอง และใส่ให้ใน Export Excel
// ── ตารางกรอกใบเคลียร์ แบบ Excel เรียงคอลัมน์ตามชีต: Date · Ref. · รายการ · ยอดก่อนภาษี · VAT · ยอดหลังภาษี · ส่วนเกิน · Receipt type ──
// แถวแรก = เงินทดรองจ่าย (ขั้น 1) · แถวท้าย = คืนเงิน / โอนเพิ่ม (ขั้น 3) แสดงอย่างเดียว · กรอกยอดหลังภาษี (สุทธิ) แล้วระบบคำนวณ VAT ย้อนกลับ
const DATE_TYPE={advance:['Transfer date','xl-chip-out'],expense:['Offset by Tax receipt','xl-chip'],return:['Received date','xl-chip-in'],top_up:['Transfer date','xl-chip-out']};
const money=(v)=>v===''||v==null||Number.isNaN(Number(v))?'':cash.format(Number(v));
const netOf=(x)=>Number(String(x.gross||'').replace(/,/g,''));
const beforeOf=(x)=>netOf(x)>0?netOf(x)-Number(x.vat||0):'';
function infoRow(kind,{date,ref,item,before='',vat='',after,receipt,note=''}){
  return `<tr class="xl-info xl-${kind}" title="${DATE_TYPE[kind][0]}"><td class="xl-no"></td><td class="xl-c">${date?fmtDate(date):'–'}</td><td class="xl-ref">${esc(ref||'–')}</td>
    <td class="xl-item-ro">${esc(item)}</td><td class="xl-num">${money(before)}</td><td class="xl-num">${money(vat)}</td><td class="xl-num"><b>${money(after)}</b></td>
    <td></td><td class="xl-c xl-note"><span class="xl-receipt">${esc(receipt)}</span> <small class="muted">${note}</small></td><td></td></tr>`;
}
function renderClearance(){
  const form=$('clear-form');if(!form)return;
  const ro=clear.locked?'disabled':'';
  const r=current;
  const rows=clear.rows.map((x,i)=>{
    const tag=autoNote(x.item,r.container_no,x.note);
    return `<tr class="xl-row${x.dirty?' dirty':''}" data-row="${i}">
      <td class="xl-no">${i+1}</td>
      <td><input class="xl-in" type="date" ${ro} name="doc_date" value="${esc(x.doc_date)}" required aria-label="Date แถว ${i+1}"></td>
      <td><input class="xl-in" ${ro} name="ref" maxlength="120" value="${esc(x.ref||'')}" placeholder="เลขที่เอกสาร" aria-label="Ref. แถว ${i+1}"></td>
      <td class="xl-item"><select class="xl-in" name="item" required ${ro} aria-label="รายการ แถว ${i+1}">${itemOptions(x.item)}</select>${tag?`<small class="clear-tag" title="เลขตู้ของงานนี้ แสดงในใบเคลียร์">${esc(tag)}</small>`:''}</td>
      <td class="xl-num xl-calc" data-before title="คำนวณจากยอดหลังภาษี − VAT">${money(beforeOf(x))}</td>
      <td class="xl-vat"><select class="xl-in" ${ro} name="vat_rate" aria-label="VAT แถว ${i+1}"><option value="" ${x.vat_rate?'':'selected'}>–</option><option value="7" ${x.vat_rate==='7'?'selected':''}>7%</option></select><small data-vat>${x.vat_rate&&netOf(x)>0?money(x.vat):''}</small></td>
      <td><input class="xl-in xl-num" ${ro} name="gross" inputmode="decimal" data-money value="${esc(moneyInputText(x.gross))}" placeholder="0.00" aria-label="ยอดหลังภาษี แถว ${i+1}"></td>
      <td><input class="xl-in xl-num xl-over" ${ro} name="disallowed" inputmode="decimal" data-money value="${esc(moneyInputText(x.disallowed))}" placeholder="–" title="ส่วนเกิน (ไม่อนุมัติ) เช่น ทางด่วนเกิน 20" aria-label="ส่วนเกิน แถว ${i+1}"></td>
      <td><select class="xl-in" name="receipt_type" ${ro} aria-label="Receipt type แถว ${i+1}">${opts(receiptChoices,x.receipt_type||defaultReceipt(x.item,x.vat))}</select></td>
      <td class="xl-del">${clear.locked?'':`<button type="button" class="xl-x" data-delrow aria-label="ลบรายการแถว ${i+1}" title="ลบรายการนี้">✕</button>`}</td>
    </tr>`;}).join('');
  const others=clear.others.map(l=>infoRow(l.kind,{date:l.doc_date,ref:l.ref,item:l.kind==='return'?'ยอดคืน บริษัทฯ':'บริษัทโอนเพิ่ม',after:l.gross,receipt:'สลิปโอนเงิน',note:'ขั้น 3'})).join('');
  form.innerHTML=`${clear.locked?'<p class="muted">ส่งสำนักงานบัญชีแล้ว แก้รายการได้ที่หน้าเคลียร์ยอด</p>':''}
    <div class="xl-wrap"><table class="xl">
      <colgroup><col class="c-no"><col class="c-date"><col class="c-ref"><col class="c-item"><col class="c-before"><col class="c-vat"><col class="c-net"><col class="c-over"><col class="c-receipt"><col class="c-del"></colgroup>
      <thead><tr><th class="xl-no">#</th><th>Date</th><th>Ref.</th><th>รายการ</th><th>ยอดก่อนภาษี</th><th class="xl-th-vat">VAT</th><th class="xl-th-net">ยอดหลังภาษี</th><th title="ส่วนเกิน (ไม่อนุมัติ)">ส่วนเกิน</th><th>Receipt type</th><th class="xl-del"><span class="sr-only">ลบ</span></th></tr></thead>
      <tbody>${infoRow('advance',{date:r.transfer_date,ref:r.transaction_no,item:'เงินทดรองจ่าย',before:r.gross,after:r.gross,receipt:'ใบเบิกเงินทดรอง',note:'ขั้น 1'})}${rows}${others}</tbody>
      <tfoot><tr><td></td><td colspan="3">รวมค่าใช้จ่าย</td><td class="xl-num" data-total="before"></td><td class="xl-num" data-total="vat"></td><td class="xl-num" data-total="net"></td><td class="xl-num xl-over" data-total="over"></td><td colspan="2"></td></tr></tfoot>
    </table></div>
    ${clear.locked?'':'<div class="clear-add"><button type="button" class="btn sm" data-addrow>+ เพิ่มรายการ</button><button type="button" class="btn sm" data-presets title="รายการที่ใช้บ่อย เลือกแล้วกรอกยอด VAT และประเภทเอกสารให้">ตั้งค่ารายการประจำ</button><small class="muted">กรอกยอดหลังภาษี (สุทธิ) แล้วเลือก VAT · แถวที่ไม่กรอกยอดจะไม่ถูกบันทึก</small></div>'}
    <div class="clear-sum-row"><strong class="clear-due" id="clear-due"></strong><button type="button" class="btn sm" data-copy title="คัดลอกยอดคืน / โอนเพิ่ม">⧉ คัดลอก</button><div class="clear-sum" id="clear-sum"></div></div>
    <div class="clear-actions"><label>วันที่เคลียร์ <input class="in" type="date" name="clear_date" value="${esc(clear.date)}"></label>
      ${clear.locked?'':'<button class="btn primary" type="submit">บันทึกรายการ</button>'}
      <button type="button" class="btn" data-clearpdf>PDF ใบเคลียร์</button>
      <button type="button" class="btn" data-export title="Excel แบบละเอียด: สรุปงาน + ทุกรายการ">Export Excel</button></div>`;
  renderSum();
  renderFiles();
}
// ยอดรวมท้ายตาราง (เฉพาะแถวที่กรอกยอด)
function renderTotals(){
  const live=clear.rows.filter(x=>netOf(x)>0);
  const sum=(f)=>live.reduce((t,x)=>t+Math.round((Number(f(x))||0)*100),0)/100;
  const set=(k,v)=>{const el=document.querySelector(`#clear-form [data-total="${k}"]`);if(el)el.textContent=v?cash.format(v):'–';};
  set('before',sum(beforeOf));set('vat',sum(x=>x.vat_rate?x.vat:0));set('net',sum(netOf));set('over',sum(x=>String(x.disallowed||'').replace(/,/g,'')));
}
// ตัวอย่างไฟล์ (หลักฐานรวม / สลิป): รูปใช้ไฟล์เดิม · PDF แสดงหน้าแรก · เก็บไว้ใน cache (ไฟล์ที่บันทึกแล้วตาม path / ไฟล์ใหม่ตาม File)
let thumbCache=new Map();
const isPdf=(blob,name)=>blob.type==='application/pdf'||/\.pdf$/i.test(String(name||''));
function thumbOf(file,saved){
  const key=saved?file.path:file;
  if(!thumbCache.has(key))thumbCache.set(key,(async()=>{
    let blob=file;
    if(saved){const {data,error}=await bucket.download(file.path);if(error)throw error;blob=data;}
    const img=await slipPreview(isPdf(blob,file.name)?new Blob([blob],{type:'application/pdf'}):blob);
    const url=URL.createObjectURL(img);previewUrls.push(url);return url;
  })());
  return thumbCache.get(key);
}
// ช่องรายการ: รายการประจำ (กรอกหัวข้อให้) อยู่บนสุด แล้วจึงรายการทั้งหมด
const presetText=(p)=>[p.item,p.gross?cash.format(p.gross)+' บาท':'',p.vat_rate?'VAT 7%':'',p.receipt_type].filter(Boolean).join(' · ');
function itemOptions(value){
  const items=opts(itemChoices,value);
  if(!presets.length)return '<option value="">เลือกรายการ</option>'+items;
  return `<option value="">เลือกรายการ</option><optgroup label="รายการประจำ (กรอกให้อัตโนมัติ)">${presets.map(p=>`<option value="preset:${esc(p.id)}">★ ${esc(p.label)}${p.gross?' · '+cash.format(p.gross):''}</option>`).join('')}</optgroup>
    <optgroup label="รายการทั้งหมด">${items}</optgroup>`;
}
// ตั้งค่ารายการประจำ: เพิ่ม / แก้ไข / ลบ · prefill = ค่าจากแถวที่กด "ตั้งเป็นรายการประจำ"
const presetDialog=Object.assign(document.createElement('dialog'),{className:'advance-dialog preset-dialog'});
document.body.append(presetDialog);
let presetEdit=null;
function renderPresets(){
  const p=presetEdit||{};
  presetDialog.innerHTML=`<div class="advance-dialog-heading"><div><h2>ตั้งค่ารายการประจำ</h2><p class="muted">เลือกในช่อง "รายการ" ของใบเคลียร์ แล้วระบบกรอกยอดสุทธิ VAT และประเภทเอกสารให้</p></div><button type="button" class="btn" data-close>ปิด</button></div>
  <div class="advance-dialog-body">
    ${presets.length?`<ul class="preset-list">${presets.map(v=>`<li><div><strong>${esc(v.label)}</strong><small class="muted">${esc(presetText(v))}</small></div>
      <span><button type="button" class="btn sm" data-pedit="${esc(v.id)}">แก้ไข</button> <button type="button" class="btn sm" data-pdel="${esc(v.id)}">ลบ</button></span></li>`).join('')}</ul>`:'<p class="muted">ยังไม่มีรายการประจำ</p>'}
    <form class="advance-fields" id="preset-form"><h3 class="advance-span">${p.id?'แก้ไขรายการประจำ':'เพิ่มรายการประจำ'}</h3>
      <label class="advance-span">ชื่อที่แสดง<input class="in" name="label" required maxlength="120" value="${esc(p.label||'')}" placeholder="เช่น ค่าเข้าท่า LCB"></label>
      <label>รายการ<select class="in" name="item" required>${opts(itemChoices,p.item||'','เลือกรายการ')}</select></label>
      <label>ยอดสุทธิ (บาท) <small class="muted">เว้นว่างได้</small><input class="in" name="gross" inputmode="decimal" data-money value="${esc(moneyInputText(p.gross))}" placeholder="0.00"></label>
      <label>VAT<select class="in" name="vat_rate"><option value="0">ไม่มี VAT</option><option value="7" ${Number(p.vat_rate)===7?'selected':''}>VAT 7% (รวมในยอดสุทธิ)</option></select></label>
      <label>ประเภทเอกสาร<select class="in" name="receipt_type">${opts(receiptChoices,p.receipt_type||'','อัตโนมัติตามรายการ / VAT')}</select></label>
      <div class="advance-span clear-actions">${p.id?'<button type="button" class="btn" data-pnew>ยกเลิกแก้ไข</button>':''}<button class="btn primary">${p.id?'บันทึกการแก้ไข':'เพิ่มรายการประจำ'}</button></div>
    </form></div>`;
}
function openPresets(prefill=null){presetEdit=prefill;renderPresets();if(!presetDialog.open)presetDialog.showModal();}
async function refreshPresets(){await loadPresets();renderPresets();if($('clear-form'))renderClearance();}
presetDialog.onclick=async e=>{
  const b=e.target.closest('button');
  if(e.target===presetDialog||b?.hasAttribute('data-close'))return presetDialog.close();
  if(!b)return;
  try{
    if(b.hasAttribute('data-pnew')){presetEdit=null;return renderPresets();}
    if(b.dataset.pedit){presetEdit=presets.find(v=>v.id===b.dataset.pedit);return renderPresets();}
    if(b.dataset.pdel){
      const v=presets.find(x=>x.id===b.dataset.pdel);
      if(!await confirmDialog('ลบรายการประจำ "'+v.label+'"?'))return;
      checked(await sb.from('advance_presets').delete().eq('id',v.id));
      if(presetEdit?.id===v.id)presetEdit=null;
      await refreshPresets();toast('ลบรายการประจำแล้ว','ok');
    }
  }catch(err){toastError(err);}
};
presetDialog.onsubmit=async e=>{
  e.preventDefault();
  // elements.item เป็นเมธอดของ HTMLFormControlsCollection ต้องใช้ namedItem('item')
  const f=e.target.elements, raw=f.gross.value.trim().replace(/,/g,'');
  try{
    if(raw&&!(/^\d+(\.\d{1,2})?$/.test(raw)&&Number(raw)>0))throw Error('ยอดสุทธิต้องเป็นตัวเลขมากกว่า 0 (ทศนิยมไม่เกิน 2 ตำแหน่ง) หรือเว้นว่าง');
    const rec={label:f.label.value.trim(),item:f.namedItem('item').value,gross:raw?Number(raw):null,vat_rate:Number(f.vat_rate.value),receipt_type:f.receipt_type.value,updated_at:new Date().toISOString()};
    if(!rec.label||!rec.item)throw Error('กรุณากรอกชื่อและเลือกรายการ');
    if(presetEdit?.id)checked(await sb.from('advance_presets').update(rec).eq('id',presetEdit.id));
    else checked(await sb.from('advance_presets').insert(rec));
    const edited=!!presetEdit?.id;presetEdit=null;
    await refreshPresets();toast(edited?'บันทึกรายการประจำแล้ว':'เพิ่มรายการประจำแล้ว','ok');
  }catch(err){toastError(/duplicate|unique/i.test(err.message)?Error('มีชื่อรายการประจำนี้แล้ว'):err);}
};
// ── หลักฐานรวม (ไฟล์สแกน) + ลำดับหน้าในไฟล์รวม ────────────────────────────────────────────
// ใบปะหน้า 3 ใบที่ระบบสร้าง (ใบเบิก ใบเคลียร์ ใบรับรองแทนใบเสร็จ) + สลิป + ไฟล์สแกน · ลาก / ↑ ↓ เรียง · ติ๊กออก = ไม่รวม
let pages=[];
const OTHER_NAME={return:'สลิป พขร. คืนเงิน',top_up:'สลิปบริษัทโอนเพิ่ม'};
function certLine(){
  const list=clear.rows.filter(x=>x.item==='ค่าเที่ยว'||(x.receipt_type||defaultReceipt(x.item,x.vat))==='ใบรับรองแทนใบเสร็จ');
  return list.find(x=>netOf(x)>0)||list[0];
}
// ใบรับรองแทนใบเสร็จ: จากใบเบิก + แถวค่าเที่ยว + เลขบัตร พขร. · แก้เองแล้วใช้ค่าที่แก้
function certFields(){
  const x=certLine();if(!x)return null;
  if(certEdit?.line===current.id)return certEdit.fields;
  return certFor({...current,national_id:clear.ident?.national_id||''},{item:x.item,gross:netOf(x)>0?String(netOf(x)):''});
}
// ไฟล์ที่แยกเป็นหน้า: สลิปโอน (ขั้น 1) · สลิปคืน / โอนเพิ่ม (ขั้น 3) · ไฟล์สแกนใบเสร็จ (ขั้น 4) · ไฟล์เดิมที่เคยแนบทีละรายการ
function fileGroups(){
  return [...(current.attachments||[]).filter(f=>!named(f,VOUCHER_PREFIX)).map(f=>({file:f,label:'สลิปโอนเงินทดรอง',at:'slip'})),
    ...clear.others.flatMap(l=>(l.attachments||[]).map(f=>({file:f,label:OTHER_NAME[l.kind]||'สลิป',at:'other'}))),
    ...clear.evidence.map((f,i)=>({file:f,label:'สแกน '+(i+1),at:'scan'})),
    ...clear.rows.filter(x=>x.id).flatMap(x=>x.files.map(f=>({file:f,label:'ไฟล์เดิม · '+x.item,at:'legacy'})))];
}
// รูปย่อทุกหน้าของไฟล์ (PDF แยกหน้า · รูป = 1 หน้า) · โหลดครั้งเดียวต่อไฟล์ · local = ไฟล์ในเครื่องที่เพิ่งอัป
let pageCache=new Map(), pageThumbs=new Map();
function pagesOf(f,local){
  if(!pageCache.has(f.path))pageCache.set(f.path,(async()=>{
    let blob=local;
    if(!blob){const {data,error}=await bucket.download(f.path);if(error)throw error;blob=data;}
    const urls=[], keep=(img)=>{const u=URL.createObjectURL(img);previewUrls.push(u);urls.push(u);};
    if(isPdf(blob,f.name))await eachPdfPage(new Blob([blob],{type:'application/pdf'}),keep,{maxSide:520});
    else keep(await slipPreview(blob));
    return urls;
  })().catch(()=>[]));
  return pageCache.get(f.path);
}
function pageList(){
  const sys=(key,label)=>({key,kind:key,label,sys:true});
  const groups=fileGroups();
  const files=(at)=>groups.filter(g=>g.at===at).flatMap(g=>fileItems(g.file,(pageThumbs.get(g.file.path)||[]).length,g.label));
  return orderPages([sys('voucher','ใบเบิกเงินทดรอง'),...files('slip'),sys('clearance','ใบเคลียร์เงินทดรอง'),...files('other'),
    ...(certLine()?[sys('cert','ใบรับรองแทนใบเสร็จรับเงิน')]:[]),...files('scan'),...files('legacy')],clear.order);
}
let filesReady=Promise.resolve(), filesTicket=0;
function renderFiles(){
  const box=$('clear-files');if(!box)return;
  const ro=clear.locked, id=clear.ident, accept=FILE_TYPES.join(','), ticket=++filesTicket;
  const count=(f)=>{const n=pageThumbs.get(f.path);return n?n.length?n.length+' หน้า':'แยกหน้าไม่ได้':'กำลังแยกหน้า…';};
  box.innerHTML=`<div class="sc-upload">
      ${ro?'':`<div class="cf-tools"><label class="btn primary">+ อัปไฟล์สแกนใบเสร็จ<input type="file" name="evidence" multiple accept="${accept}" hidden></label>
        ${id?.driver_id&&id.id_card?'<button type="button" class="btn sm" data-idcard title="คัดลอกสำเนาบัตรที่เก็บในข้อมูล พขร. มาเป็นหลักฐานค่าเที่ยว">+ สำเนาบัตร ปชช. จากข้อมูล พขร.</button>':''}
        ${id?.driver_id?`<label class="btn sm" title="เพิ่มเป็นหลักฐาน และเก็บในข้อมูล พขร. แทนไฟล์เดิม">${id.id_card?'อัปสำเนาบัตรใหม่':'อัปสำเนาบัตร ปชช.'}<input type="file" name="idfile" accept="${accept}" hidden></label>`:''}</div>
        <small class="muted">สแกนใบเสร็จทุกรายการรวมเป็นไฟล์เดียว (หรือหลายไฟล์) ระบบแยกเป็นหน้า ๆ ให้ด้านล่าง · PDF หรือรูป ไฟล์ละไม่เกิน 25 MB · สูงสุด 20 ไฟล์</small>`}
      ${clear.evidence.length?`<ul class="sc-files">${clear.evidence.map((f,i)=>`<li><span class="sc-kind">${isPdf(f,f.name)?'PDF':'รูป'}</span>
        <button type="button" class="link" data-ev="${i}" title="ดูทั้งไฟล์">สแกน ${i+1} · ${esc(f.name)}</button><small class="muted">${count(f)}</small>
        ${ro?'':`<button type="button" class="xl-x" data-evdel="${i}" aria-label="นำไฟล์ ${esc(f.name)} ออก" title="นำออก">✕</button>`}</li>`).join('')}</ul>`
        :'<p class="muted sc-empty">ยังไม่มีไฟล์สแกนใบเสร็จ</p>'}</div>
    <div class="pg-head"><h4 class="vd-sub">จัดเรียงหน้าเอกสาร</h4><small class="muted">${ro?'':'ลากการ์ดเพื่อเรียง หรือกด ‹ › · ติ๊กออก = ไม่รวมในไฟล์ · คลิกรูปเพื่อดูหน้านั้น'}</small>
      <span class="pg-actions"><button type="button" class="btn" data-covers title="ใบเบิก + ใบเคลียร์ + ใบรับรองแทนใบเสร็จ ตามลำดับที่จัด แล้วสั่งปริ้น">ปริ้นใบปะหน้า 3 ใบ</button>
      <button type="button" class="btn primary" data-packet title="ทุกหน้าที่ติ๊กไว้ ตามลำดับที่จัด">PDF ไฟล์รวม</button></span></div>
    <div id="pg-sorter"><p class="muted">กำลังแยกหน้าไฟล์…</p></div>`;
  const groups=fileGroups();
  filesReady=Promise.all(groups.map(g=>pagesOf(g.file).then(urls=>pageThumbs.set(g.file.path,urls)))).then(()=>{
    if(ticket!==filesTicket||!box.isConnected)return;
    box.querySelectorAll('.sc-files small').forEach((el,i)=>{const f=clear.evidence[i];if(f)el.textContent=count(f);});
    renderSorter();
  });
}
function renderSorter(){
  const box=$('pg-sorter');if(!box)return;
  const ro=clear.locked;
  pages=pageList();
  box.innerHTML=`<ol class="pg-grid">${pages.map((v,i)=>{
    const src=v.sys?'':(pageThumbs.get(v.file.path)||[])[v.page-1];
    const cap=v.sys?v.label:v.pages>1?`${v.label} · หน้า ${v.page}/${v.pages}`:v.label;
    return `<li class="pg${v.on?'':' off'}${v.sys?' sys':''}" data-page="${i}" draggable="${ro?'false':'true'}">
      <button type="button" class="pg-thumb" data-pgview="${i}" title="ดู ${esc(v.file?.name||v.label)}${v.page?' หน้า '+v.page:''}">${v.sys?`<span class="pg-sys"><small>ใบปะหน้า</small><b>${esc(v.label)}</b><small>ระบบสร้าง</small></span>`
        :src?`<img src="${src}" alt="" draggable="false">`:`<span class="muted">${isPdf(v.file,v.file.name)?'PDF':'ไฟล์'}</span>`}</button>
      <span class="pg-no">${i+1}</span>
      <label class="pg-on" title="รวมในไฟล์"><input type="checkbox" data-pageon="${i}" ${v.on?'checked':''} ${ro?'disabled':''} aria-label="รวม ${esc(cap)} ในไฟล์"></label>
      <span class="pg-cap" title="${esc(v.file?.name||v.label)}">${esc(cap)}</span>
      ${v.key==='cert'?`<button type="button" class="link pg-edit" data-certedit title="ตั้งต้นจากใบเบิก ยอดค่าเที่ยว และเลขบัตร พขร.">${certEdit?.line===current.id?'แก้ข้อมูลแล้ว · แก้อีก':'แก้ข้อมูลใบรับรองฯ'}</button>`:''}
      ${ro?'':`<span class="pg-move"><button type="button" data-pmove="${i}:-1" ${i?'':'disabled'} aria-label="เลื่อน ${esc(cap)} ไปก่อนหน้า">‹</button><button type="button" data-pmove="${i}:1" ${i+1<pages.length?'':'disabled'} aria-label="เลื่อน ${esc(cap)} ไปถัดไป">›</button></span>`}</li>`;}).join('')}</ol>`;
}
// ดูหน้าเดียว (ใบปะหน้าที่ระบบสร้าง หรือหน้าจากไฟล์) ใน Drawer
async function previewPage(v){
  const cert=certFields();
  if(v.kind==='cert'&&!(cert&&Number(cert.value)>0))throw Error('กรอกยอดค่าเที่ยวก่อน จึงสร้างใบรับรองแทนใบเสร็จได้');
  const expenses=clear.rows.filter(x=>!isBlankRow(x)).map(x=>({kind:'expense',item:x.item,note:x.note,gross:netOf(x),disallowed:Number(String(x.disallowed||0).replace(/,/g,'')),attachments:x.files}));
  const blob=await buildPacket(current,[v],{expenses,date:clearDate(),cert,bucket});
  showPdf(blob,v.sys?`${v.label}-${current.number}.pdf`:`${v.label}${v.page?'-หน้า'+v.page:''}.pdf`);
}
// บันทึกหลักฐานรวม + ลำดับหน้า ทีละครั้งตามลำดับ · ไฟล์ที่ถูกนำออก ลบจาก storage
let filesChain=Promise.resolve(), orderTimer=null;
function saveFiles(job,evidence,order){
  const run=filesChain.then(async()=>{
    const removed=await rpc('advance_clearance_save',{p_job:job.job_id,p_evidence:evidence,p_order:order});
    if(removed?.length)await bucket.remove(removed.map(f=>f.path));
  });
  filesChain=run.catch(()=>{});
  return run;
}
function setPages(list){
  pages=list;clear.order=orderKeys(list);renderSorter();
  const job=current, evidence=clear.evidence, order=clear.order;
  clearTimeout(orderTimer);
  orderTimer=setTimeout(()=>saveFiles(job,evidence,order).catch(toastError),500);
}
async function addEvidence(files,replacePrefix){
  const r=current, list=[...files];
  if(clear.locked)throw Error('ส่งสำนักงานบัญชีแล้ว');
  const bad=list.find(f=>!FILE_TYPES.includes(f.type)||f.size>SCAN_MAX);
  if(bad)throw Error('ใช้ไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 25 MB ต่อไฟล์ ('+bad.name+')');
  const kept=replacePrefix?clear.evidence.filter(f=>!String(f.name).startsWith(replacePrefix)):clear.evidence;
  if(kept.length+list.length>20)throw Error('หลักฐานรวมได้สูงสุด 20 ไฟล์');
  const uploaded=[];
  try{
    for(const file of list){
      const path=r.job_id+'/'+crypto.randomUUID();
      checked(await bucket.upload(path,file,{contentType:file.type}));
      uploaded.push({path,name:file.name});
      pagesOf({path,name:file.name},file); // แยกหน้าจากไฟล์ในเครื่อง ไม่ต้องโหลดใหม่
    }
    clearTimeout(orderTimer);
    await saveFiles(r,[...kept,...uploaded],clear.order);
  }catch(e){if(uploaded.length)await bucket.remove(uploaded.map(f=>f.path));throw e;}
  if(current===r){clear.evidence=[...kept,...uploaded];renderFiles();}
  toast(`เพิ่มหลักฐาน ${uploaded.length} ไฟล์แล้ว`,'ok');
}
async function removeEvidence(i){
  const r=current, f=clear.evidence[i];
  if(!await confirmDialog(`นำไฟล์ "${f.name}" ออกจากหลักฐานรวม และลบไฟล์?`))return;
  const next=clear.evidence.filter((_,j)=>j!==i);
  clearTimeout(orderTimer);
  await saveFiles(r,next,clear.order);
  if(current===r){clear.evidence=next;renderFiles();}
  toast('นำไฟล์ออกแล้ว','ok');
}
// สำเนาบัตรประชาชน พขร. (หลักฐานค่าเที่ยว): คัดลอกจากข้อมูล พขร. หรืออัปใหม่ (เก็บเข้าข้อมูล พขร. ด้วย) · มีอยู่แล้ว = ทับไฟล์เดิม
async function useStoredIdCard(){
  const card=clear.ident.id_card;
  const {data,error}=await driverDocs.download(card.path);if(error)throw error;
  const type=data.type||(card.name.endsWith('.pdf')?'application/pdf':'image/jpeg');
  await addEvidence([new File([data],idCardName(card.name,type),{type})],ID_CARD_PREFIX);
}
async function uploadIdCard(file){
  if(!file)return;
  if(!FILE_TYPES.includes(file.type)||file.size>10485760)throw Error('ใช้ไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB');
  const copy=new File([file],idCardName(file.name,file.type),{type:file.type});
  await addEvidence([copy],ID_CARD_PREFIX);
  const id=clear.ident, path=id.driver_id+'/'+crypto.randomUUID();
  try{
    checked(await driverDocs.upload(path,copy,{contentType:copy.type}));
    const res=await sb.from('driver_identity').upsert({driver_id:id.driver_id,id_card:{path,name:copy.name}});
    if(res.error){await driverDocs.remove([path]);throw res.error;}
    if(id.id_card)await driverDocs.remove([id.id_card.path]);
    id.id_card={path,name:copy.name};renderFiles();
    toast('เพิ่มสำเนาบัตรเป็นหลักฐาน และเก็บในข้อมูล พขร. แล้ว','ok');
  }catch(err){throw Error('เพิ่มเป็นหลักฐานแล้ว แต่เก็บในข้อมูล พขร. ไม่สำเร็จ: '+err.message);}
}
function renderSum(){
  const box=$('clear-sum');if(!box)return;
  const t=clearanceTotals(current.gross,clear.rows);
  // ยอดคืน / โอนเพิ่ม ชิดซ้าย (ปุ่มคัดลอกใช้ข้อความนี้) · ที่มาของยอดอยู่ด้านขวา
  const due=$('clear-due');due.textContent=dueText(t);due.classList.toggle('warn',t.balance<0);
  box.innerHTML=`<span>เงินทดรอง <b>${cash.format(current.gross)}</b></span><span>− ค่าใช้จ่าย <b>${cash.format(t.spent)}</b></span>
    ${t.disallowed?`<span>+ ส่วนเกินไม่อนุมัติ <b>${cash.format(t.disallowed)}</b></span>`:''}`;
  renderTotals();
  renderSettle();
}
function rowInput(e){
  const field=e.target, fs=field.closest('[data-row]');if(!fs)return false;
  const x=clear.rows[Number(fs.dataset.row)];
  if(field.name==='item'&&field.value.startsWith('preset:')){
    const p=presets.find(v=>v.id===field.value.slice(7));
    if(!p){field.value=x.item;return true;}
    Object.assign(x,applyPreset(x,p),{dirty:true});
    x.note=autoNote(x.item,current.container_no,x.note);
    if(x.item==='ค่าเที่ยว'&&!String(x.ref||'').trim()&&current.number)x.ref=String(current.number);
    renderClearance();
    // หลังวาดใหม่: ไปช่องถัดไปที่ยังต้องกรอก
    const row=$('clear-form').querySelector(`[data-row="${fs.dataset.row}"]`);
    row?.querySelector(x.gross?'[name=ref]':'[name=gross]')?.focus();
    return true;
  }
  if(!(field.name in x))return false;
  x[field.name]=field.value;x.dirty=true;fs.classList.add('dirty');
  if(field.name==='item'){
    x.note=autoNote(x.item,current.container_no,x.note);
    // ค่าเที่ยว: Ref. = เลขที่ใบเบิก (เลขเดียวกับใบรับรองแทนใบเสร็จ)
    if(x.item==='ค่าเที่ยว'&&!String(x.ref||'').trim()&&current.number){x.ref=String(current.number);fs.querySelector('[name=ref]').value=x.ref;}
  }
  if(field.name==='gross'||field.name==='vat_rate'){ // ยอดสุทธิรวม VAT → คำนวณ VAT ย้อนกลับ
    x.vat=x.vat_rate?String(splitVat(x.gross,Number(x.vat_rate)).vat||''):'';
    fs.querySelector('[data-vat]').textContent=x.vat_rate&&netOf(x)>0?money(x.vat):'';
    fs.querySelector('[data-before]').textContent=money(beforeOf(x));
  }
  if(field.name==='item'||field.name==='vat_rate'){ // ประเภทเอกสารตามรายการ/VAT จนกว่าจะเลือกเอง
    if(!x.receiptManual){x.receipt_type=defaultReceipt(x.item,x.vat_rate?'1':x.vat);fs.querySelector('[name=receipt_type]').value=x.receipt_type;}
    if(field.name==='item'&&e.type==='change')renderClearance();
  }
  if(field.name==='receipt_type'){x.receiptManual=true;renderClearance();}
  renderSum();return true;
}
// ไฟล์ทุกแบบ (PDF / รูป) → Drawer ด้านขวา ไม่บังหน้า กรอกข้อมูลต่อได้
function showBlob(blob,name){ showPdf(blob,name); }
async function saveClearance(){
  const r=current;
  if(clear.locked)throw Error('ส่งสำนักงานบัญชีแล้ว');
  clear.rows=clear.rows.filter(x=>!isBlankRow(x)); // แถวตั้งต้นที่ไม่ได้กรอกยอด ไม่บันทึก
  const payloads=clear.rows.map((x,i)=>rowPayload({...x,note:autoNote(x.item,r.container_no,x.note),receipt_type:x.receipt_type||defaultReceipt(x.item,x.vat)},i+1));
  for(const x of clear.removed){
    await rpc('company_advance_remove',{p_job:r.job_id,p_line:x.id,p_updated_at:x.updated_at});
    if(x.files.length)await bucket.remove(x.files.map(f=>f.path));
  }
  clear.removed=[];
  for(const [i,x] of clear.rows.entries()){
    if(!x.dirty)continue;
    try{
      // ไฟล์เดิมของรายการ (ก่อนเปลี่ยนเป็นหลักฐานรวม) คงไว้ตามเดิม
      const id=await rpc('company_advance_save',{p_job:r.job_id,p_line:{...payloads[i],attachments:x.files}});
      // แถวนี้อยู่ในฐานข้อมูลแล้ว: จำ id/updated_at ไว้ ถ้าแถวถัดไปพัง กดบันทึกใหม่จะไม่เพิ่มแถวซ้ำ
      Object.assign(x,{id,dirty:false,note:payloads[i].note});
      x.updated_at=checked(await sb.from('company_advance_lines').select('updated_at').eq('id',id).single()).updated_at;
    }catch(err){throw Error(`แถว ${i+1}: ${err.message}`);}
  }
  await loadClearance(r);
}
const clearDate=()=>$('clear-form')?.elements.clear_date.value||clear.date||todayBkk();
async function savedExpenses(){
  if(clear.rows.some(x=>x.dirty)||clear.removed.length)await saveClearance();
  const expenses=clear.rows.filter(x=>!isBlankRow(x)).map(x=>({kind:'expense',item:x.item,note:x.note,gross:netOf(x),disallowed:Number(String(x.disallowed||0).replace(/,/g,'')),attachments:x.files}));
  if(!expenses.length)throw Error('กรุณากรอกรายการอย่างน้อย 1 แถว');
  return expenses;
}
async function clearancePdf(){
  const expenses=await savedExpenses();
  await downloadClearance(current,expenses,clearDate(),null,clear.others);
}
// ไฟล์รวมตามลำดับหน้า (เฉพาะที่ติ๊ก) · covers = ใบปะหน้า 3 ใบตามลำดับเดียวกัน แล้วสั่งปริ้นทันที
async function packetPdf(covers){
  const r=current, expenses=await savedExpenses();
  await filesReady;
  const cert=certFields(), certOk=!!cert&&Number(cert.value)>0;
  let entries=pages.filter(v=>covers?v.sys:v.on);
  if(!certOk)entries=entries.filter(v=>v.kind!=='cert');
  if(!entries.length)throw Error('ยังไม่ได้เลือกหน้าที่จะรวมในไฟล์');
  const blob=await buildPacket(r,entries,{expenses,date:clearDate(),cert:certOk?cert:null,bucket});
  showPdf(blob,(covers?'ใบปะหน้า-':'ไฟล์รวมเคลียร์เงินทดรอง-')+r.number+'.pdf',{print:covers});
  if(cert&&!certOk)toast('ยังไม่มียอดค่าเที่ยว จึงไม่มีใบรับรองแทนใบเสร็จในไฟล์');
}
// ข้อความสรุปยอดคืน / โอนเพิ่ม → คลิปบอร์ด
async function copySum(){
  const text=dueText(clearanceTotals(current.gross,clear.rows));
  try{await navigator.clipboard.writeText(text);}
  catch{const t=Object.assign(document.createElement('textarea'),{value:text});document.body.append(t);t.select();document.execCommand('copy');t.remove();}
  toast('คัดลอกแล้ว: '+text,'ok');
}
// Export Excel แบบละเอียด: ชีตสรุปต่องาน + ชีตรายละเอียดทุกรายการ (lib/advanceExport.js)
const XLSX_URL='https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
async function exportExcel(list,name){
  if(!list.length)throw Error('ไม่มีงานให้ Export');
  const ids=list.map(r=>r.job_id), chunks=[];
  for(let i=0;i<ids.length;i+=80)chunks.push(ids.slice(i,i+80));
  const [XLSX,lineParts,evParts]=await Promise.all([import(XLSX_URL),
    Promise.all(chunks.map(c=>sb.from('company_advance_lines').select('job_id,kind,doc_date,ref,item,note,before_tax,vat,gross,disallowed,receipt_type,original,office_status,planned_only,attachments').in('job_id',c).then(checked))),
    Promise.all(chunks.map(c=>sb.from('advance_clearance').select('job_id,evidence').in('job_id',c).then(res=>res.error?[]:res.data)))]);
  const {detail,summary}=exportSheets(list,lineParts.flat(),Object.fromEntries(evParts.flat().map(e=>[e.job_id,e.evidence])));
  const book=XLSX.utils.book_new();
  const add=(rows,title,money,widths)=>{
    const sheet=XLSX.utils.aoa_to_sheet(rows);
    sheet['!cols']=widths.map(wch=>({wch}));
    sheet['!autofilter']={ref:sheet['!ref']};
    const cols=money.map(h=>rows[0].indexOf(h));
    for(let r=1;r<rows.length;r++)for(const c of cols){const cell=sheet[XLSX.utils.encode_cell({r,c})];if(cell?.t==='n')cell.z='#,##0.00';}
    XLSX.utils.book_append_sheet(book,sheet,title);
  };
  add(summary,'สรุปต่องาน',SUMMARY_MONEY,[16,16,16,24,20,12,12,16,14,14,16,14,30,14,16,14,12,40]);
  add(detail,'รายละเอียด',DETAIL_MONEY,[16,16,16,24,20,12,12,22,12,16,24,22,14,12,14,12,14,24,22,24,40]);
  XLSX.writeFile(book,name);
}
// ── ขั้น 3 คืนเงิน / บริษัทโอนเพิ่ม: ยอดต้องตรงผลต่างในใบเคลียร์ (หักที่บันทึกไว้แล้ว) · เก็บเป็นรายการ return / top_up ────────
const OTHER_LABEL={return:'พขร. คืนเงิน',top_up:'บริษัทโอนเพิ่ม'};
let settleKey='';
function renderSettle(force){
  const box=$('settle'), r=current;if(!box||!$('clear-form'))return;
  const saved=clear.rows.filter(x=>x.id);
  const pending=clear.rows.some(x=>x.dirty)||clear.removed.length>0;
  const s=settlement(r.gross,saved,clear.others);
  // วาดใหม่เมื่อสถานะเปลี่ยนเท่านั้น ไม่ล้างสลิปที่กำลังเลือกขณะพิมพ์ในใบเคลียร์
  const key=JSON.stringify([saved.length,pending,s,clear.others.map(l=>l.id),clear.locked]);
  if(!force&&key===settleKey&&box.dataset.ready)return;
  settleKey=key;box.dataset.ready='1';
  const list=clear.others.length?`<ul class="settle-list">${clear.others.map((l,i)=>`<li><span class="badge ${l.kind==='return'?'ok':'info'}">${OTHER_LABEL[l.kind]||l.kind}</span>
    <b>${cash.format(l.gross)}</b> บาท · ${fmtDate(l.doc_date)} · Transaction No. ${esc(l.ref||'–')}
    ${!clear.locked&&l.office_status==='pending'?`<button type="button" class="link danger" data-delother="${i}">ลบ</button>`:''}</li>`).join('')}</ul>`:'';
  const head=`<p class="settle-need">ผลต่างในใบเคลียร์: ${s.balance<0?'บริษัทต้องโอนเพิ่มให้ พขร.':'พขร. ต้องคืนเงินให้บริษัท'} <b>${cash.format(Math.abs(s.balance))}</b> บาท
    ${s.recorded?` · บันทึกแล้ว <b>${cash.format(Math.abs(s.recorded))}</b> บาท`:''}</p>`;
  const canPay=saved.length&&!pending&&s.kind&&!clear.locked;
  let note='';
  if(!saved.length) note='<p class="muted">กรอกและบันทึกรายการใบเคลียร์ในขั้น 2 ก่อน</p>';
  else if(pending) note='<p class="advance-alert">มีรายการใบเคลียร์ที่ยังไม่ได้บันทึก กรุณากดบันทึกรายการในขั้น 2 ก่อน</p>';
  else if(!s.kind) note='<p class="slip-check verified">ยอดตรงกับใบเคลียร์แล้ว ไม่มีเงินคืนหรือโอนเพิ่มค้าง</p>';
  else if(clear.locked) note='<p class="muted">ส่งสำนักงานบัญชีแล้ว แก้ไขได้ที่หน้าเคลียร์ยอด</p>';
  const form=canPay?`<form id="settle-form" class="vd-slip-fields" data-kind="${s.kind}" data-amount="${s.amount}">
      <p class="settle-due ${s.kind}">${s.kind==='return'?'พขร. ต้องคืนเงิน':'บริษัทต้องโอนเพิ่มให้ พขร.'} <b>${cash.format(s.amount)}</b> บาท</p>
      <label class="vd-drop"><input name="settle_slip" type="file" accept="${FILE_TYPES.join(',')}" hidden><span class="btn sm">เลือกไฟล์สลิป${s.kind==='return'?'คืนเงิน':'โอนเพิ่ม'}</span><small id="settle-name" class="muted">ยอดในสลิปต้องเท่ากับ ${cash.format(s.amount)} บาท</small></label>
      <p id="settle-status" role="status" class="muted" hidden></p>
      <div class="vd-pair"><label class="vd-field">Transaction No.<input class="in" name="transaction" maxlength="120"></label>
      <label class="vd-field">วันที่โอน<input class="in" name="transfer_date" type="date"></label></div>
      <div class="vd-submit"><button class="btn primary" type="submit">บันทึกสลิป${s.kind==='return'?'คืนเงิน':'โอนเพิ่ม'}</button></div>
    </form>`:'';
  // ขวา: สลิปที่เพิ่งเลือก + สลิปคืนเงิน / โอนเพิ่มที่บันทึกแล้ว (แบบขั้น 1)
  const slips=clear.others.flatMap((l,i)=>(l.attachments||[]).map((f,j)=>({f,key:i+':'+j,label:OTHER_LABEL[l.kind]})));
  const view=`<div class="vd-slip-view">${canPay?'<div id="settle-preview" class="slip-preview" hidden></div>':''}
    ${slips.length?`<div class="slip-saved">${slips.map(v=>`<figure class="slip-thumb" data-othumb="${v.key}"><span class="muted">กำลังโหลด…</span><figcaption><button type="button" class="link" data-otherfile="${v.key}" title="${esc(v.label)} · ${esc(v.f.name)}">${esc(v.f.name)}</button></figcaption></figure>`).join('')}</div>`
      :(canPay?'<p class="vd-empty muted" id="settle-empty">ยังไม่มีสลิป</p>':'')}</div>`;
  box.innerHTML=`<div class="vd-slip"><div class="vd-slip-fields">${head}${list}${note}${form}</div>${view}</div>`;
  fillOtherThumbs();
}
function fillOtherThumbs(){
  for(const fig of document.querySelectorAll('#settle [data-othumb]')){
    const [i,j]=fig.dataset.othumb.split(':').map(Number), f=clear.others[i]?.attachments?.[j], slot=fig.firstElementChild;
    if(!f)continue;
    thumbOf(f,true).then(url=>{if(!fig.isConnected)return;const img=Object.assign(document.createElement('img'),{src:url,alt:f.name,title:'คลิกเพื่อดูขนาดเต็ม'});img.onclick=()=>openStored(f).catch(toastError);slot.replaceWith(img);})
      .catch(()=>{if(fig.isConnected)slot.textContent='แสดงตัวอย่างไม่ได้ · กดชื่อไฟล์เพื่อเปิด';});
  }
}
async function saveSettle(form){
  const r=current, file=form.elements.settle_slip.files[0];
  if(form.dataset.reading==='true')throw Error('กรุณารออ่านสลิปให้เสร็จ');
  if(!file)throw Error('กรุณาแนบสลิป');
  if(!FILE_TYPES.includes(file.type)||file.size>10485760)throw Error('เลือกไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB');
  if(form.dataset.slipCheck==='mismatch')throw Error($('settle-status').dataset.label||'ยอดเงินในสลิปไม่ตรงกับผลต่างในใบเคลียร์');
  const txn=form.elements.transaction.value.trim(), date=form.elements.transfer_date.value;
  if(!txn)throw Error('กรุณาตรวจและกรอก Transaction No. จากสลิป');
  if(!date)throw Error('กรุณาระบุวันที่โอน');
  const s=settlement(r.gross,clear.rows.filter(x=>x.id),clear.others);
  if(s.kind!==form.dataset.kind||Math.abs(s.amount-Number(form.dataset.amount))>0.001)throw Error('ยอดในใบเคลียร์เปลี่ยนแล้ว กรุณาเลือกสลิปใหม่');
  const path=r.job_id+'/'+crypto.randomUUID();
  checked(await bucket.upload(path,file,{contentType:file.type}));
  try{
    await rpc('company_advance_save',{p_job:r.job_id,p_line:{kind:s.kind,doc_date:date,ref:txn,item:'',before_tax:s.amount,vat:0,disallowed:0,note:'',
      receipt_type:'สลิปโอนเงิน',original:'not_required',attachments:[{path,name:file.name}]}});
  }catch(e){await bucket.remove([path]);throw e;}
  await loadClearance(r);
  toast(s.kind==='return'?'บันทึกสลิปคืนเงินแล้ว':'บันทึกสลิปโอนเพิ่มแล้ว','ok');
}
async function removeOther(l){
  if(!await confirmDialog(`ลบรายการ${OTHER_LABEL[l.kind]} ${cash.format(l.gross)} บาท และไฟล์สลิป?`))return;
  const r=current;
  await rpc('company_advance_remove',{p_job:r.job_id,p_line:l.id,p_updated_at:l.updated_at});
  if(l.attachments?.length)await bucket.remove(l.attachments.map(f=>f.path));
  await loadClearance(r);toast('ลบรายการแล้ว','ok');
}
async function openStored(f){
  const {data,error}=await bucket.download(f.path);if(error)throw error;
  showBlob(data,f.name);
}
// วันที่เบิก (ตั้งต้น = วันที่ลากตู้) · ใช้ได้เมื่อออกเลขที่ใบเบิกแล้ว
async function applyIssueDate(r,date){
  if(!date||date===r.issue_date)return r;
  await rpc('advance_set_voucher_date',{p_line:r.id,p_date:date});
  return checked(await sb.from('advance_voucher_queue').select('*').eq('id',r.id).single());
}
// ขั้น 1: สร้าง PDF ใบเบิก (ออกเลขที่ถ้ายังไม่มี) เก็บเป็นไฟล์ของรายการเงินทดรอง · กดซ้ำ = ทับใบเดิม
async function makeVoucher(form){
  let r=current;
  const vfile=(r.attachments||[]).some(f=>named(f,VOUCHER_PREFIX));
  if(vfile&&!await confirmDialog('สร้างใบเบิกใหม่ทับใบเดิม?'))return;
  const wanted=form.elements.number.value?Number(form.elements.number.value):null;
  if(!r.number||(wanted&&wanted!==r.number)){
    await rpc('advance_issue_voucher_with_slip',{p_line:r.id,p_number:wanted,p_revision:r.revision,p_file:null,p_transaction:null,p_transfer_date:null});
    r=checked(await sb.from('advance_voucher_queue').select('*').eq('id',r.id).single());
  }
  r=await applyIssueDate(r,form.elements.issue_date.value);
  const file=await voucherFile(r);
  const path=r.job_id+'/'+crypto.randomUUID();
  checked(await bucket.upload(path,file,{contentType:file.type}));
  let removed;
  try{removed=await rpc('advance_set_voucher_file',{p_line:r.id,p_file:{path,name:file.name}});}
  catch(e){await bucket.remove([path]);throw e;}
  if(removed?.length)await bucket.remove(removed.map(f=>f.path));
  await load(r.id);
  showPdf(file,file.name);
  toast(removed?.length?'สร้างใบเบิกใหม่ทับใบเดิมแล้ว':'สร้างใบเบิกเงินทดรองแล้ว','ok');
}
async function save(form){
  const r=current;
  if(form.id==='clear-form'){await saveClearance();toast('บันทึกรายการเคลียร์แล้ว','ok');return;}
  if(form.id==='settle-form'){await saveSettle(form);return;}
  if(form.id==='counter'){
    await rpc('advance_set_next_number',{p_next:Number(form.elements.start.value)});
    nextNumber=Number(form.elements.start.value);
    form.closest('details').open=false;
    if($('issue')) $('issue').elements.number.placeholder='อัตโนมัติ · '+nextNumber;
    toast('บันทึกเลขรันถัดไปแล้ว','ok');return;
  }
  const file=form.elements.slip.files[0];
  if(!file&&!(r.attachments||[]).some(f=>!named(f,VOUCHER_PREFIX))) throw Error('กรุณาแนบสลิปโอนเงิน');
  if(file && !form.elements.transaction.value.trim()) throw Error('กรุณาตรวจและกรอก Transaction No. จากสลิป');
  if(form.dataset.reading==='true') throw Error('กรุณารออ่านสลิปให้เสร็จ');
  // ยอดในสลิปไม่ตรงใบเบิก = ใช้สลิปนี้ไม่ได้ (แบบ SHIPME ส่วนปิดบัญชีชิปปิ้ง)
  if(file && form.dataset.slipCheck==='mismatch') throw Error($('slip-status').dataset.label||'ยอดเงินในสลิปไม่ตรงกับยอดใบเบิก');
  let uploaded=null;
  if(file){
    if(file.size>10485760||!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type)) throw Error('เลือกไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB');
    const path=r.job_id+'/'+crypto.randomUUID();
    checked(await bucket.upload(path,file,{contentType:file.type}));
    uploaded={path,name:file.name};
  }
  try{
    await rpc('advance_issue_voucher_with_slip',{p_line:r.id,p_number:form.elements.number.value?Number(form.elements.number.value):null,
      p_revision:r.revision,p_file:uploaded,p_transaction:form.elements.transaction.value.trim()||null,p_transfer_date:form.elements.transfer_date.value||null});
  }catch(e){if(uploaded)await bucket.remove([uploaded.path]);throw e;}
  await applyIssueDate(r,form.elements.issue_date.value);
  await load(r.id);toast(file?'บันทึกสลิปโอนเงินแล้ว':'บันทึกข้อมูลโอนแล้ว','ok');
}
async function busy(task){
  const main=document.querySelector('main');main.inert=true;
  try{await task();}finally{main.inert=false;}
}
$('counter').onsubmit=$('voucher').onsubmit=async e=>{
  e.preventDefault();
  try{await busy(()=>save(e.target));}catch(err){toastError(err);}
};
$('voucher').oninput=e=>{if(e.target.name==='clear_date')clear.date=e.target.value;else rowInput(e);};
let dateTimer=null;
// สลิป: ขั้น 1 (โอนเงินทดรองให้ พขร.) และขั้น 3 (คืนเงิน / โอนเพิ่ม) · อ่าน OCR แล้วตรวจยอดและชื่อผู้รับ
function slipTarget(input){
  const r=current, form=input.form;
  if(input.name==='slip')return {status:'slip-status',preview:'slip-preview',name:'slip-name',hint:'รูปภาพหรือ PDF · สูงสุด 10 MB',
    amount:r.gross,names:String(r.driver_name||'').split(/\s+/),mismatch:null};
  const amount=Number(form.dataset.amount);
  return {status:'settle-status',preview:'settle-preview',name:'settle-name',hint:'ยอดในสลิปต้องเท่ากับ '+cash.format(amount)+' บาท',amount,
    names:form.dataset.kind==='return'?['ทีทีเอ็น','TTN']:String(r.driver_name||'').split(/\s+/),
    mismatch:'ยอดเงินในสลิปไม่ตรงกับผลต่างในใบเคลียร์ '+cash.format(amount)+' บาท'};
}
$('voucher').onchange=async e=>{
  const input=e.target;
  if(input.name==='idfile'||input.name==='evidence'){
    const files=[...input.files];input.value='';
    try{await busy(()=>input.name==='idfile'?uploadIdCard(files[0]):addEvidence(files));}catch(err){toastError(err);}
    return;
  }
  if(input.dataset.pageon!=null){const n=Number(input.dataset.pageon);setPages(pages.map((v,i)=>i===n?{...v,on:input.checked}:v));return;}
  if(input.name==='issue_date'){
    // วันที่เบิก: ออกเลขที่แล้ว = บันทึกทันที (รอพิมพ์เสร็จ) · ยังไม่ออก = ใช้ตอนสร้างใบเบิก / บันทึกสลิป
    const r=current;clearTimeout(dateTimer);
    if(!r.number||!input.value||input.value===r.issue_date)return;
    dateTimer=setTimeout(async()=>{
      if(current!==r||input.value===r.issue_date)return;
      try{
        await busy(async()=>{await applyIssueDate(r,input.value);await load(r.id);});
        toast((r.attachments||[]).some(f=>named(f,VOUCHER_PREFIX))?'บันทึกวันที่เบิกแล้ว · กด "สร้างใบเบิกใหม่" ให้ไฟล์ใบเบิกใช้วันที่นี้':'บันทึกวันที่เบิกแล้ว','ok');
      }catch(err){toastError(err);if(input.isConnected)input.value=r.issue_date||'';}
    },900);
    return;
  }
  if(input.closest('#clear-form')){if(input.type==='file'||input.tagName==='SELECT')rowInput(e);return;}
  if(input.name!=='slip'&&input.name!=='settle_slip')return;
  const form=input.form, file=input.files[0], t=slipTarget(input), status=$(t.status);
  const button=form.querySelector('[type=submit]');
  const version=String(Number(form.dataset.ocrVersion||0)+1);
  form.dataset.ocrVersion=version;
  const active=()=>form.isConnected&&form.dataset.ocrVersion===version;
  const show=(kind,text,label='')=>{status.hidden=false;status.className='slip-check '+kind;status.textContent=text;status.dataset.label=label;form.dataset.slipCheck=kind;};
  showPicked(file,$(t.preview),active);
  $(t.name).textContent=file?file.name:t.hint;
  (input.name==='slip'?form.querySelector('.vd-empty'):$('settle-empty'))?.toggleAttribute('hidden',!!file);
  if(!file){form.dataset.reading='false';form.dataset.slipCheck='';button.disabled=false;status.hidden=true;return;}
  if(file.size>10485760){show('mismatch','ไฟล์เกิน 10 MB','ไฟล์เกิน 10 MB');return;}
  if(!form.elements.transaction.readOnly) { form.elements.transaction.value=''; form.elements.transfer_date.value=''; }
  const oldTxn=form.elements.transaction.value,oldDate=form.elements.transfer_date.value;
  show('reading','กำลังอ่านสลิป…');form.dataset.reading='true';button.disabled=true;
  try{
    const result=await readSlip(file);
    if(!active())return;
    if(result.txn&&form.elements.transaction.value===oldTxn&&!form.elements.transaction.readOnly)form.elements.transaction.value=result.txn;
    if(result.dates.length===1&&form.elements.transfer_date.value===oldDate&&!form.elements.transfer_date.readOnly)form.elements.transfer_date.value=result.dates[0];
    // ตรวจยอดเงิน + ชื่อผู้รับ (lib/slipText.js checkSlip) · ยอดไม่ตรง = บันทึกไม่ได้
    const check=checkSlip(result,{amount:t.amount,names:t.names});
    if(check.status==='mismatch'&&t.mismatch)check.label=t.mismatch;
    const amounts=result.amounts.map(v=>cash.format(v)).join(', ');
    show(check.status,[check.label,result.bank?'ธนาคาร '+result.bank:'',
      check.status!=='unreadable'&&amounts?'ยอดที่อ่านได้ '+amounts+' บาท':'',
      check.status!=='unreadable'?(result.txn?'อ่านเลขรายการแล้ว กรุณาตรวจสอบ':'ไม่พบเลขรายการ กรุณากรอกจากสลิป'):'',
      result.dates.length>1?'พบหลายวันที่ กรุณาเลือกวันที่โอนจริง':''].filter(Boolean).join(' · '),check.label);
  }catch(err){
    if(active())show('unreadable','อ่านข้อมูลในสลิปอัตโนมัติไม่ได้ กรุณากรอก Transaction No. และวันที่จากสลิปเอง'+(err?.message?' ('+err.message+')':''));
  }finally{if(active()){form.dataset.reading='false';button.disabled=false;}}
};
$('voucher').onclick=async e=>{
  const b=e.target.closest('button');if(!b)return;
  const fs=b.closest('[data-row]'), x=fs&&clear.rows[Number(fs.dataset.row)];
  try{
    if(b.hasAttribute('data-addrow')){clear.rows.push(blankRow());renderClearance();[...$('clear-form').querySelectorAll('tr[data-row]')].pop()?.querySelector('[name=item]')?.focus();return;}
    if(b.hasAttribute('data-delrow')){clear.rows.splice(Number(fs.dataset.row),1);if(x.id)clear.removed.push(x);renderClearance();return;}
    if(b.hasAttribute('data-copy')){await copySum();return;}
    if(b.dataset.ev!=null){await openStored(clear.evidence[Number(b.dataset.ev)]);return;}
    if(b.dataset.evdel!=null){await busy(()=>removeEvidence(Number(b.dataset.evdel)));return;}
    if(b.dataset.pgview!=null){b.disabled=true;try{await previewPage(pages[Number(b.dataset.pgview)]);}finally{b.disabled=false;}return;}
    if(b.dataset.pmove){const [i,d]=b.dataset.pmove.split(':').map(Number);setPages(moveItem(pages,i,i+d));
      $('pg-sorter').querySelector(`[data-pmove="${i+d}:${d}"]`)?.focus();return;}
    if(b.hasAttribute('data-certedit')){const r=current;editCert(certFields(),f=>{if(current===r){certEdit={line:r.id,fields:f};renderFiles();}});return;}
    if(b.hasAttribute('data-idcard')){await busy(useStoredIdCard);return;}
    if(b.hasAttribute('data-presets')){openPresets();return;}
    if(b.hasAttribute('data-mkvoucher')){await busy(()=>makeVoucher(b.form));return;}
    if(b.dataset.delother!=null){await busy(()=>removeOther(clear.others[Number(b.dataset.delother)]));return;}
    if(b.dataset.otherfile){const [i,j]=b.dataset.otherfile.split(':').map(Number);await openStored(clear.others[i].attachments[j]);return;}
    for(const [attr,task] of [['data-clearpdf',clearancePdf],['data-covers',()=>packetPdf(true)],['data-packet',()=>packetPdf(false)],
      ['data-export',async()=>{await savedExpenses();await exportExcel([current],`ใบเคลียร์-${current.number}-${current.job_no}.xlsx`);}]]){
      if(!b.hasAttribute(attr))continue;
      b.disabled=true;
      try{await task();}finally{b.disabled=false;}
      return;
    }
    if(b.hasAttribute('data-pdf'))await downloadAdvanceVoucher(current);
    if(b.dataset.file!=null)await openStored(current.attachments[Number(b.dataset.file)]);
  }catch(err){toastError(err);}
};
// ลำดับหน้าในไฟล์รวม: ลากวาง
let dragFrom=null;
const pageRow=(e)=>e.target.closest?.('.pg-grid li[data-page]');
$('voucher').addEventListener('dragstart',e=>{const li=pageRow(e);if(!li||clear.locked)return;dragFrom=Number(li.dataset.page);
  e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',li.dataset.page);li.classList.add('dragging');});
$('voucher').addEventListener('dragover',e=>{const li=pageRow(e);if(!li||dragFrom==null)return;e.preventDefault();
  for(const x of document.querySelectorAll('.pg-grid li.drop'))if(x!==li)x.classList.remove('drop');li.classList.add('drop');});
$('voucher').addEventListener('drop',e=>{const li=pageRow(e);if(!li||dragFrom==null)return;e.preventDefault();
  const from=dragFrom, to=Number(li.dataset.page);dragFrom=null;if(from!==to)setPages(moveItem(pages,from,to));});
$('voucher').addEventListener('dragend',()=>{dragFrom=null;for(const x of document.querySelectorAll('.pg-grid li.dragging,.pg-grid li.drop'))x.classList.remove('dragging','drop');});
$('jobs').onclick=e=>{const b=e.target.closest('[data-line]');if(!b)return;current=rows.find(r=>r.id===b.dataset.line);renderList();renderVoucher();
  if(matchMedia('(max-width:760px)').matches)$('voucher').scrollIntoView({block:'start'});};
$('search').onsubmit=e=>{e.preventDefault();search=e.target.elements.q.value.trim().slice(0,100);page=0;load().catch(toastError);};
$('prev').onclick=()=>{page--;load().catch(toastError);};
$('next').onclick=()=>{page++;load().catch(toastError);};
// Export Excel ทุกงานตามคำค้น (สูงสุด 500 งาน)
$('export-all').onclick=async e=>{
  const b=e.currentTarget;b.disabled=true;
  try{await exportExcel(checked(await queueQuery().limit(500)),`ใบเบิกเงินทดรอง-${search?'ค้นหา-':''}${todayBkk()}.xlsx`);}
  catch(err){toastError(err);}finally{b.disabled=false;}
};
await load().catch(toastError);
