import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError } from '../ui.js';
import { fmtDate } from '../lib/dates.js';
import { downloadAdvanceVoucher } from './advance-packet.js';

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
    <strong>${esc(r.job_no)} · ${esc(r.container_no||'–')}</strong>
    <span>${esc(r.driver_name)} · ${fmtDate(r.issue_date)}</span>
    <small class="muted">${r.number?'ใบเบิกเลขที่ '+r.number:'รอออกใบเบิก'} · ${r.planned_only?'รอสลิป':'บันทึกโอนแล้ว'}</small></button>`).join('');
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
  $('voucher').innerHTML=`<div class="bd"><div class="desk-bar"><h2>${r.number?'ใบเบิกเลขที่ '+r.number:'ออกใบเบิกเงินทดรองจ่าย'}</h2><span class="badge ${r.planned_only?'warn':'ok'}">${r.planned_only?'รอแนบสลิป':'บันทึกโอนแล้ว'}</span></div>
    <div class="voucher-total"><span>เงินทดรองจ่าย</span><strong>${cash.format(r.gross)} บาท</strong></div>
    <dl class="voucher-kv">${kv('ผู้เบิก',r.author||user.display_name||user.username)}${kv('วันที่เบิก · วันรับงาน',fmtDate(r.issue_date))}
    ${kv('จ่ายให้',r.driver_name)}${kv('ทะเบียนหัว – หาง',r.plates)}${kv('Job No. / เลขตู้',[r.job_no,r.container_no].filter(Boolean).join(' / '))}${kv('B/L',r.bl_no)}</dl>
    <form id="issue"><label>เลขที่ใบเบิก <input class="in" name="number" type="number" min="1" max="999999999" placeholder="อัตโนมัติ · ${nextNumber}" value="${r.number||''}" ${r.office_status!=='pending'&&r.number?'readonly':''}></label>
    <label class="voucher-slip">แนบสลิปโอนเงิน <small class="muted">รูปภาพหรือ PDF · สูงสุด 10 MB</small>
    <input name="slip" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"></label>
    ${(r.attachments||[]).map((f,i)=>`<button type="button" class="btn sm" data-file="${i}">${esc(f.name)}</button>`).join(' ')}
    <div class="advance-actions"><button class="btn primary" type="submit">${r.number?'บันทึกการแก้ไข':'ออกใบเบิก'}</button>
    ${r.number?'<button type="button" class="btn" data-pdf>ดาวน์โหลดใบเบิก PDF</button>':''}</div></form>
</div>`;
}
async function save(form){
  const r=current;
  if(form.id==='counter'){
    await rpc('advance_set_next_number',{p_next:Number(form.elements.start.value)});
    nextNumber=Number(form.elements.start.value);
    form.closest('details').open=false;
    if($('issue')) $('issue').elements.number.placeholder='อัตโนมัติ · '+nextNumber;
    toast('บันทึกเลขรันถัดไปแล้ว','ok');return;
  }
  const file=form.elements.slip.files[0];
  let uploaded=null;
  if(file){
    if(file.size>10485760||!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type)) throw Error('เลือกไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB');
    const path=r.job_id+'/'+crypto.randomUUID();
    checked(await bucket.upload(path,file,{contentType:file.type}));
    uploaded={path,name:file.name};
  }
  try{
    await rpc('advance_issue_voucher',{p_line:r.id,p_number:form.elements.number.value?Number(form.elements.number.value):null,
      p_revision:r.revision,p_file:uploaded});
  }catch(e){if(uploaded)await bucket.remove([uploaded.path]);throw e;}
  await load(r.id);toast(file?'บันทึกใบเบิกและสลิปแล้ว':'บันทึกใบเบิกแล้ว','ok');
}
$('counter').onsubmit=$('voucher').onsubmit=async e=>{
  e.preventDefault();const main=document.querySelector('main');main.inert=true;
  try{await save(e.target);}catch(err){toastError(err);}finally{main.inert=false;}
};
$('voucher').onclick=async e=>{
  const b=e.target.closest('button');if(!b)return;
  try{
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
