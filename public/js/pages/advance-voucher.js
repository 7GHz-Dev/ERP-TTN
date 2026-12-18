import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError } from '../ui.js';
import { fmtDate } from '../lib/dates.js';
import { readSlip, slipPreview } from '../lib/slipOCR.js';
import { checkSlip } from '../lib/slipText.js';
import { downloadAdvanceVoucher, downloadClearance, createVoucher } from './advance-packet.js';
import { clearanceTotals, rowPayload, defaultReceipt, sortExpenses, ITEM_ORDER, newRow, droppedFiles, autoNote } from '../lib/clearance.js';
import { todayBkk } from '../lib/dates.js';

if (new URL(location.href).searchParams.has('stage')) location.replace('/account-clearance'+location.search);
const { user } = await initPage({page:'account',roles:['account','admin']});
const $ = (id) => document.getElementById(id);
const bucket = sb.storage.from('advance-documents');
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
async function load(wanted=current?.id){
  const ticket=++generation;
  let query=sb.from('advance_voucher_queue').select('*');
  if(search){
    const pattern='"%'+search.replace(/["\\%_]/g,'\\$&')+'%"';
    query=query.or(['job_no','container_no','bl_no','driver_name'].map(k=>k+'.ilike.'+pattern).join(','));
  }
  const [result,counter]=await Promise.all([query.order('issue_date',{ascending:false}).order('job_no',{ascending:false})
    .range(page*pageSize,(page+1)*pageSize),sb.from('advance_voucher_counter').select('next_no').single()]);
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
  const files=r.attachments||[];
  $('voucher').innerHTML=`<div class="bd vd">
    <header class="vd-head"><div><h2>${r.number?'ใบเบิกเลขที่ '+r.number:'ออกใบเบิกเงินทดรองจ่าย'}</h2>
      <span class="badge ${r.planned_only?'warn':'ok'}">${r.planned_only?'รอแนบสลิป':'บันทึกโอนแล้ว'}</span>${ro?' <span class="badge info">ส่งสำนักงานบัญชีแล้ว</span>':''}</div>
      <div class="vd-amount"><small>เงินทดรองจ่าย</small><strong>${cash.format(r.gross)}</strong><small>บาท</small></div></header>
    <form id="issue">
      <section class="vd-step"><span class="vd-num">1</span><h3>ใบเบิก</h3>
        <div class="vd-card"><dl class="vd-info">${kv('จ่ายให้',r.driver_name)}${kv('Job No.',r.job_no)}${kv('เลขตู้',r.container_no)}
          ${kv('ทะเบียนหัว – หาง',r.plates)}${kv('B/L',r.bl_no)}${kv('วันที่เบิก · ผู้เบิก',fmtDate(r.issue_date)+' · '+(r.author||user.display_name||user.username))}</dl>
        <div class="vd-row vd-card-foot"><label class="vd-field">เลขที่ใบเบิก<input class="in" name="number" type="number" min="1" max="999999999" placeholder="อัตโนมัติ · ${nextNumber}" value="${r.number||''}" ${ro&&r.number?'readonly':''}></label>
        ${r.number?'<button type="button" class="btn sm" data-pdf>ดาวน์โหลดใบเบิก PDF</button>':'<span class="muted">เว้นว่างเพื่อใช้เลขรันอัตโนมัติ</span>'}</div></div></section>
      <section class="vd-step"><span class="vd-num">2</span><h3>สลิปโอนเงิน</h3>
        <div class="vd-slip"><div class="vd-slip-fields">
          ${ro?'':`<label class="vd-drop"><input name="slip" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden><span class="btn sm">${files.length?'แนบสลิปเพิ่ม':'เลือกไฟล์สลิป'}</span><small id="slip-name" class="muted">รูปภาพหรือ PDF · สูงสุด 10 MB</small></label>`}
          <p id="slip-status" role="status" class="muted" hidden></p>
          <div class="vd-pair"><label class="vd-field">Transaction No.<input class="in" name="transaction" maxlength="120" value="${esc(r.transaction_no||'')}" ${ro?'readonly':''}></label>
          <label class="vd-field">วันที่โอนจริง<input class="in" name="transfer_date" type="date" value="${esc(r.transfer_date||'')}" ${ro?'readonly':''}></label></div>
          ${ro?'':`<div class="vd-submit"><button class="btn primary" type="submit">${r.number?'บันทึกใบเบิกและสลิป':'ออกใบเบิก'}</button></div>`}
        </div><div class="vd-slip-view"><div id="slip-preview" class="slip-preview" hidden></div>
          ${files.length?`<div class="slip-saved">${files.map((f,i)=>`<figure class="slip-thumb" data-saved="${i}"><span class="muted">กำลังโหลด…</span><figcaption><button type="button" class="link" data-file="${i}" title="เปิดไฟล์ต้นฉบับ">${esc(f.name)}</button></figcaption></figure>`).join('')}</div>`:'<p class="vd-empty muted">ยังไม่มีสลิป</p>'}
        </div></div></section>
    </form>
    <section class="clearance vd-step" aria-labelledby="clear-title"><span class="vd-num">3</span><h3 id="clear-title">ใบเคลียร์เงินทดรอง${r.number?' <small class="muted">เลขที่ '+r.number+'</small>':''}</h3>
    ${r.number&&!r.planned_only?'<form id="clear-form"><p class="muted">กำลังโหลดรายการ…</p></form>':'<p class="muted">ออกใบเบิกและแนบสลิปโอนก่อน แล้วจึงกรอกรายการเคลียร์</p>'}</section>
</div>`;
  showSaved(r);
  if(r.number&&!r.planned_only) loadClearance(r).catch(err=>{if(current===r)$('clear-form').innerHTML='<p class="advance-alert">'+esc(err.message)+'</p>';});
}
// ตัวอย่างสลิป: ไฟล์ที่เพิ่งเลือก (ก่อนบันทึก) และสลิปที่บันทึกแล้ว · คลิกรูปเพื่อดูขนาดเต็ม
let previewUrls=[];
const lightbox=Object.assign(document.createElement('dialog'),{className:'slip-lightbox',innerHTML:'<button type="button" class="btn sm" aria-label="ปิด">ปิด ✕</button><img alt="สลิปโอนเงิน">'});
document.body.append(lightbox);
lightbox.onclick=()=>lightbox.close();
function previewImg(blob,target,alt){
  const url=URL.createObjectURL(blob);previewUrls.push(url);
  const img=Object.assign(document.createElement('img'),{src:url,alt,title:'คลิกเพื่อดูขนาดเต็ม'});
  img.onclick=()=>{lightbox.querySelector('img').src=url;lightbox.showModal();};
  target.replaceChildren(img);
}
function clearPreviews(){previewUrls.forEach(u=>URL.revokeObjectURL(u));previewUrls=[];}
async function showSaved(r){
  clearPreviews();
  for(const fig of document.querySelectorAll('[data-saved]')){
    const f=r.attachments[Number(fig.dataset.saved)], slot=fig.firstElementChild;
    try{
      const url=checked(await bucket.createSignedUrl(f.path,300)).signedUrl;
      const res=await fetch(url);if(!res.ok)throw Error('โหลดสลิปไม่สำเร็จ');
      const blob=await slipPreview(await res.blob());
      if(current===r&&fig.isConnected)previewImg(blob,slot,f.name);
    }catch{if(fig.isConnected)slot.textContent='แสดงตัวอย่างไม่ได้ · กดชื่อไฟล์เพื่อเปิด';}
  }
}
async function showPicked(file,box,active){
  if(!file){box.hidden=true;box.replaceChildren();return;}
  box.hidden=false;box.textContent='กำลังเตรียมตัวอย่างสลิป…';
  try{const blob=await slipPreview(file);if(active())previewImg(blob,box,file.name);}
  catch{if(active())box.textContent='แสดงตัวอย่างไฟล์นี้ไม่ได้';}
}

// ── ใบเคลียร์เงินทดรอง: กรอกรายการ (+ เพิ่มแถว) แต่ละแถวแนบหลักฐาน รูปหรือ PDF → บันทึก → สร้าง PDF ────────
// เก็บเป็น company_advance_lines kind='expense' ชุดเดียวกับหน้าเคลียร์ยอด (company_advance_save / company_advance_remove)
const FILE_TYPES=['image/jpeg','image/png','image/webp','application/pdf'];
let clear={rows:[],removed:[],others:[],locked:false,date:''};
let itemChoices=ITEM_ORDER, receiptChoices=['ใบเสร็จ/ใบกำกับภาษี','ใบเสร็จรับเงิน','ใบรับรองแทนใบเสร็จ','อื่น ๆ'];
const choicesReady=sb.from('advance_choices').select('*').order('label').then(res=>{
  const list=checked(res);
  const items=list.filter(v=>v.category==='item').map(v=>v.label);
  if(items.length)itemChoices=sortExpenses(items.map(item=>({item,doc_date:'',id:item}))).map(v=>v.item);
  const receipts=list.filter(v=>v.category==='receipt').map(v=>v.label).filter(v=>!['ใบเบิกเงินทดรอง','สลิปโอนเงิน'].includes(v));
  if(receipts.length)receiptChoices=receipts;
}).catch(()=>{});
const blankRow=()=>newRow(clear.date||todayBkk());
async function loadClearance(r){
  await choicesReady;
  const lines=checked(await sb.from('company_advance_lines').select('id,kind,item,note,doc_date,gross,vat,disallowed,receipt_type,original,attachments,office_status,updated_at')
    .eq('job_id',r.job_id).neq('kind','advance'));
  if(current!==r||!$('clear-form'))return;
  const expenses=sortExpenses(lines.filter(l=>l.kind==='expense'));
  const latest=expenses.map(l=>l.doc_date).sort().pop();
  clear={removed:[],others:lines.filter(l=>l.kind!=='expense'),locked:r.office_status!=='pending'||lines.some(l=>l.office_status!=='pending'),
    date:latest||todayBkk(),rows:expenses.map(l=>({id:l.id,updated_at:l.updated_at,item:l.item,note:l.note,doc_date:l.doc_date,
      gross:String(l.gross),vat:Number(l.vat)?String(l.vat):'',disallowed:Number(l.disallowed)?String(l.disallowed):'',
      receipt_type:l.receipt_type,original:l.original,files:[...(l.attachments||[])],saved:l.attachments||[],pending:[],dirty:false}))};
  if(!clear.rows.length&&!clear.locked)clear.rows.push(blankRow());
  renderClearance();
}
const opts=(list,value,blank)=>(blank?`<option value="">${blank}</option>`:'')+[...new Set([...list,...(value&&!list.includes(value)?[value]:[])])]
  .map(v=>`<option ${v===value?'selected':''}>${esc(v)}</option>`).join('');
function renderClearance(){
  const form=$('clear-form');if(!form)return;
  const ro=clear.locked?'disabled':'';
  form.innerHTML=`${clear.locked?'<p class="muted">ส่งสำนักงานบัญชีแล้ว แก้รายการได้ที่หน้าเคลียร์ยอด</p>':''}
    <div class="clear-rows">${clear.rows.map((x,i)=>`<fieldset class="clear-row" data-row="${i}">
      <span class="clear-no">${i+1}</span>
      <label class="clear-item"><span>รายการ${autoNote(x.item,current.container_no,x.note)?` <small class="clear-tag" title="เลขตู้ของงานนี้ แสดงในใบเคลียร์">${esc(autoNote(x.item,current.container_no,x.note))}</small>`:''}</span><select class="in" name="item" required ${ro}>${opts(itemChoices,x.item,'เลือกรายการ')}</select></label>
      <label class="clear-amt">จำนวนเงิน (บาท)<input class="in" ${ro} name="gross" inputmode="decimal" value="${esc(x.gross)}" placeholder="0.00" required></label>
      <label>ประเภทเอกสาร<select class="in" name="receipt_type" ${ro}>${opts(receiptChoices,x.receipt_type||defaultReceipt(x.item,x.vat))}</select></label>
      ${clear.locked?'':`<button type="button" class="btn sm clear-del" data-delrow aria-label="ลบแถว ${i+1}">ลบ</button>`}
      <label>วันที่เอกสาร<input class="in" type="date" ${ro} name="doc_date" value="${esc(x.doc_date)}" required></label>
      <label>VAT<input class="in" ${ro} name="vat" inputmode="decimal" value="${esc(x.vat)}" placeholder="0.00"></label>
      <label>ส่วนเกิน (ไม่อนุมัติ)<input class="in" ${ro} name="disallowed" inputmode="decimal" value="${esc(x.disallowed)}" placeholder="0.00"></label>
      <div class="clear-files"><span class="muted">หลักฐาน</span>
        ${x.files.map((f,j)=>`<span class="clear-file"><button type="button" class="link" data-view="saved:${j}">${esc(f.name)}</button>${clear.locked?'':`<button type="button" class="link" data-unfile="saved:${j}" aria-label="นำไฟล์ออก">✕</button>`}</span>`).join('')}
        ${x.pending.map((f,j)=>`<span class="clear-file new"><button type="button" class="link" data-view="new:${j}">${esc(f.name)}</button><button type="button" class="link" data-unfile="new:${j}" aria-label="นำไฟล์ออก">✕</button></span>`).join('')}
        ${clear.locked?'':`<label class="btn sm">+ แนบไฟล์<input type="file" name="rowfiles" multiple accept="${FILE_TYPES.join(',')}" hidden></label>
        ${(x.receipt_type||defaultReceipt(x.item,x.vat))==='ใบรับรองแทนใบเสร็จ'?'<button type="button" class="btn sm" data-cert>สร้างใบรับรองแทนใบเสร็จ</button>':''}`}
        ${x.files.length+x.pending.length?'':'<span class="advance-alert">ยังไม่มีไฟล์</span>'}</div>
    </fieldset>`).join('')}</div>
    ${clear.locked?'':'<button type="button" class="btn" data-addrow>+ เพิ่มรายการ</button>'}
    <div class="clear-sum" id="clear-sum"></div>
    <div class="clear-actions"><label>วันที่เคลียร์ <input class="in" type="date" name="clear_date" value="${esc(clear.date)}"></label>
      ${clear.locked?'':'<button class="btn primary" type="submit">บันทึกรายการ</button>'}
      <button type="button" class="btn" data-clearpdf>PDF ใบเคลียร์</button>
      <button type="button" class="btn" data-clearpacket title="ใบเบิก + สลิป + ใบเคลียร์ + หลักฐานทุกรายการ ในไฟล์เดียว">PDF ชุดเอกสาร</button></div>`;
  renderSum();
}
function renderSum(){
  const box=$('clear-sum');if(!box)return;
  const t=clearanceTotals(current.gross,clear.rows);
  box.innerHTML=`<span>เงินทดรอง <b>${cash.format(current.gross)}</b></span><span>− ค่าใช้จ่าย <b>${cash.format(t.spent)}</b></span>
    ${t.disallowed?`<span>+ ส่วนเกินไม่อนุมัติ <b>${cash.format(t.disallowed)}</b></span>`:''}
    <span class="${t.balance<0?'warn':''}">= ${t.balance<0?'บริษัทต้องโอนเพิ่ม':'คนขับต้องคืน'} <b>${cash.format(Math.abs(t.balance))}</b> บาท</span>`;
}
function rowInput(e){
  const field=e.target, fs=field.closest('[data-row]');if(!fs)return false;
  const x=clear.rows[Number(fs.dataset.row)];
  if(field.name==='rowfiles'){
    const bad=[...field.files].find(f=>!FILE_TYPES.includes(f.type)||f.size>10485760);
    if(bad)toastError(Error('ใช้ไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB ต่อไฟล์ ('+bad.name+')'));
    else{x.pending.push(...field.files);x.dirty=true;renderClearance();}
    return true;
  }
  if(!(field.name in x))return false;
  x[field.name]=field.value;x.dirty=true;
  if(field.name==='item')x.note=autoNote(x.item,current.container_no,x.note);
  if(field.name==='item'||field.name==='vat'){ // ประเภทเอกสารตามรายการ/VAT จนกว่าจะเลือกเอง
    if(!x.receiptManual){x.receipt_type=defaultReceipt(x.item,x.vat);fs.querySelector('[name=receipt_type]').value=x.receipt_type;}
    if(field.name==='item'&&e.type==='change')renderClearance();
  }
  if(field.name==='receipt_type'){x.receiptManual=true;renderClearance();}
  renderSum();return true;
}
async function viewFile(x,key){
  const [kind,j]=key.split(':');
  let blob;
  if(kind==='new')blob=x.pending[Number(j)];
  else{const {data,error}=await bucket.download(x.files[Number(j)].path);if(error)throw error;blob=data;}
  const img=await slipPreview(blob.type?blob:new Blob([blob],{type:'application/pdf'}));
  const url=URL.createObjectURL(img);previewUrls.push(url);
  lightbox.querySelector('img').src=url;lightbox.showModal();
}
async function saveClearance(){
  const r=current;
  if(clear.locked)throw Error('ส่งสำนักงานบัญชีแล้ว');
  clear.rows=clear.rows.filter(x=>x.id||x.item||x.gross||x.pending.length);
  const payloads=clear.rows.map((x,i)=>{
    const p=rowPayload({...x,note:autoNote(x.item,r.container_no,x.note),receipt_type:x.receipt_type||defaultReceipt(x.item,x.vat)},i+1);
    if(!x.files.length&&!x.pending.length)throw Error(`แถว ${i+1}: กรุณาแนบหลักฐานอย่างน้อย 1 ไฟล์`);
    if(x.files.length+x.pending.length>20)throw Error(`แถว ${i+1}: แนบได้สูงสุด 20 ไฟล์`);
    return p;
  });
  for(const x of clear.removed){
    await rpc('company_advance_remove',{p_job:r.job_id,p_line:x.id,p_updated_at:x.updated_at});
    if(x.saved.length)await bucket.remove(x.saved.map(f=>f.path));
  }
  clear.removed=[];
  for(const [i,x] of clear.rows.entries()){
    if(!x.dirty)continue;
    const uploaded=[];
    try{
      for(const file of x.pending){
        const path=r.job_id+'/'+crypto.randomUUID();
        checked(await bucket.upload(path,file,{contentType:file.type}));
        uploaded.push({path,name:file.name});
      }
      const id=await rpc('company_advance_save',{p_job:r.job_id,p_line:{...payloads[i],attachments:[...x.files,...uploaded]}});
      // แถวนี้อยู่ในฐานข้อมูลแล้ว: จำ id/updated_at ไว้ ถ้าแถวถัดไปพัง กดบันทึกใหม่จะไม่เพิ่มแถวซ้ำ
      const dropped=droppedFiles(x);
      Object.assign(x,{id,files:[...x.files,...uploaded],pending:[],dirty:false,note:payloads[i].note});
      x.saved=x.files;uploaded.length=0;
      x.updated_at=checked(await sb.from('company_advance_lines').select('updated_at').eq('id',id).single()).updated_at;
      if(dropped.length)await bucket.remove(dropped.map(f=>f.path));
    }catch(err){
      if(uploaded.length)await bucket.remove(uploaded.map(f=>f.path));
      throw Error(`แถว ${i+1}: ${err.message}`);
    }
  }
  await loadClearance(r);
}
async function clearancePdf(packet){
  const r=current;
  if(clear.rows.some(x=>x.dirty)||clear.removed.length)await saveClearance();
  const expenses=clear.rows.map(x=>({kind:'expense',item:x.item,note:x.note,gross:Number(x.gross),disallowed:Number(x.disallowed||0),attachments:x.files}));
  if(!expenses.length)throw Error('กรุณากรอกรายการอย่างน้อย 1 แถว');
  await downloadClearance(r,expenses,$('clear-form').elements.clear_date.value||todayBkk(),packet?bucket:null,clear.others);
}
async function save(form){
  const r=current;
  if(form.id==='clear-form'){await saveClearance();toast('บันทึกรายการเคลียร์แล้ว','ok');return;}
  if(form.id==='counter'){
    await rpc('advance_set_next_number',{p_next:Number(form.elements.start.value)});
    nextNumber=Number(form.elements.start.value);
    form.closest('details').open=false;
    if($('issue')) $('issue').elements.number.placeholder='อัตโนมัติ · '+nextNumber;
    toast('บันทึกเลขรันถัดไปแล้ว','ok');return;
  }
  const file=form.elements.slip.files[0];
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
  await load(r.id);toast(file?'บันทึกใบเบิกและสลิปแล้ว':'บันทึกใบเบิกแล้ว','ok');
}
$('counter').onsubmit=$('voucher').onsubmit=async e=>{
  e.preventDefault();const main=document.querySelector('main');main.inert=true;
  try{await save(e.target);}catch(err){toastError(err);}finally{main.inert=false;}
};
$('voucher').oninput=e=>{if(e.target.name==='clear_date')clear.date=e.target.value;else if(e.target.name!=='rowfiles')rowInput(e);};
$('voucher').onchange=async e=>{
  const input=e.target;
  if(input.closest('#clear-form')){if(input.type==='file'||input.tagName==='SELECT')rowInput(e);return;}
  if(input.name!=='slip')return;
  const form=input.form, file=input.files[0], status=$('slip-status'), r=current;
  const button=form.querySelector('[type=submit]');
  const version=String(Number(form.dataset.ocrVersion||0)+1);
  form.dataset.ocrVersion=version;
  const active=()=>form.isConnected&&form.dataset.ocrVersion===version;
  const show=(kind,text,label='')=>{status.hidden=false;status.className='slip-check '+kind;status.textContent=text;status.dataset.label=label;form.dataset.slipCheck=kind;};
  showPicked(file,$('slip-preview'),active);
  $('slip-name').textContent=file?file.name:'รูปภาพหรือ PDF · สูงสุด 10 MB';
  form.querySelector('.vd-empty')?.toggleAttribute('hidden',!!file);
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
    // ตรวจเทียบใบเบิก: ยอดเงิน + ชื่อ พขร. ผู้รับ (lib/slipText.js checkSlip)
    const check=checkSlip(result,{amount:r.gross,names:String(r.driver_name||'').split(/\s+/)});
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
    if(b.hasAttribute('data-addrow')){clear.rows.push(blankRow());renderClearance();$('clear-form').querySelector('.clear-row:last-of-type select')?.focus();return;}
    if(b.hasAttribute('data-delrow')){clear.rows.splice(Number(fs.dataset.row),1);if(x.id)clear.removed.push(x);renderClearance();return;}
    if(b.dataset.unfile){const [k,j]=b.dataset.unfile.split(':');(k==='new'?x.pending:x.files).splice(Number(j),1);x.dirty=true;renderClearance();return;}
    if(b.dataset.view){await viewFile(x,b.dataset.view);return;}
    if(b.hasAttribute('data-cert')){
      createVoucher({driver_name:current.driver_name,pickup_date:current.issue_date},[],{kind:'expense',item:x.item,gross:x.gross,doc_date:x.doc_date,ref:String(current.number||'')},
        file=>{x.pending.push(file);x.dirty=true;renderClearance();toast('แนบใบรับรองแทนใบเสร็จกับแถว '+(Number(fs.dataset.row)+1)+' แล้ว กดบันทึกเพื่อเก็บ','ok');});
      return;
    }
    if(b.hasAttribute('data-clearpdf')||b.hasAttribute('data-clearpacket')){
      b.disabled=true;
      try{await clearancePdf(b.hasAttribute('data-clearpacket'));}finally{b.disabled=false;}
      return;
    }
    if(b.hasAttribute('data-pdf'))await downloadAdvanceVoucher(current);
    if(b.dataset.file!=null){
      const f=current.attachments[Number(b.dataset.file)];
      const tab=window.open('about:blank','_blank');if(tab)tab.opener=null;
      try{const url=checked(await bucket.createSignedUrl(f.path,300)).signedUrl;if(tab)tab.location.replace(url);else location.assign(url);}
      catch(err){tab?.close();throw err;}
    }
  }catch(err){toastError(err);}
};
$('jobs').onclick=e=>{const b=e.target.closest('[data-line]');if(!b)return;current=rows.find(r=>r.id===b.dataset.line);renderList();renderVoucher();
  if(matchMedia('(max-width:760px)').matches)$('voucher').scrollIntoView({block:'start'});};
$('search').onsubmit=e=>{e.preventDefault();search=e.target.elements.q.value.trim().slice(0,100);page=0;load().catch(toastError);};
$('prev').onclick=()=>{page--;load().catch(toastError);};
$('next').onclick=()=>{page++;load().catch(toastError);};
await load().catch(toastError);
