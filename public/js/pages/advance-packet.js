// Compose vouchers locally. Only signed documents explicitly uploaded by accounting carry signatures.
import { esc, toastError } from '../ui.js';
import { todayBkk, fmtDate } from '../lib/dates.js';
import { clearanceTotals } from '../lib/clearance.js';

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
function download(blob,name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),60000);
}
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
  const keys = type === 2 ? ['company','address','tax','no','date','payee','identity','item','value','words','plates','position','start','end'] : ['no','date','author','payee','plates'];
  d.lastElementChild.innerHTML = `<form class="advance-fields">${keys.map((k) => `<label>${labels[k]}<input class="in" name="${k}" value="${esc(data[k])}" type="${['date','start','end'].includes(k) ? 'date' : k === 'value' ? 'number' : 'text'}" ${k === 'value' ? 'min="0.01" step="0.01"' : ''} maxlength="160" ${['date','no','payee','value','company'].includes(k) ? 'required' : ''}></label>`).join('')}
    <button class="btn primary advance-span">${saveLabel}</button></form>`;
  d.querySelector('form').onsubmit = async (e) => {
    e.preventDefault(); const b=e.submitter; b.disabled=true;
    try { await done({...data,...Object.fromEntries(new FormData(e.target))}); d.close(); }
    catch(err){ toastError(err); } finally { b.disabled=false; }
  };
}
async function voucher(pdf,type,f,job,lines) {
  await document.fonts.ready;
  const amounts = lines.filter((l) => l.kind==='expense');
  const adv = lines.find((l) => l.kind==='advance');
  const items = type===0 ? [['เงินทดรองจ่ายรถบริษัท',adv?.gross ?? job.planned]] :
    type===2 ? [[f.item,f.value]] : amounts.map((l) => [l.item + (l.note ? ' · '+l.note : ''),l.gross]);
  const sum = items.reduce((a,[,v]) => a+Math.round(Number(v||0)*100),0)/100;
  const chunk = 8;
  for (let offset=0;offset<Math.max(1,items.length);offset+=chunk) {
    const c=document.createElement('canvas'); c.width=1240; c.height=1754;
    const g=c.getContext('2d'); g.scale(2,2); g.fillStyle='white';g.fillRect(0,0,620,877);g.fillStyle='#111';g.lineWidth=.7;
    const txt=(s,x,y,max=475,align='left',bold=false,size=11) => {
      g.font=`${bold?'bold ':''}${size}px "IBM Plex Sans Thai",sans-serif`;g.textAlign=align;g.fillText(String(s??''),x,y,max);
    };
    const box=(x,y,w,h)=>g.strokeRect(x,y,w,h);
    if(type===2) {
      txt(f.company,310,79,510,'center',true);txt(f.address,310,95,510,'center');txt('เลขประจำตัวผู้เสียภาษีอากร '+f.tax,310,112,510,'center');
      txt(titles[2],310,132,500,'center',true,14);txt('เลขที่ '+f.no,560,155,150,'right');txt('วันที่ '+fmtDate(f.date),560,174,150,'right');
      txt('จ่ายให้    '+f.payee,53,168,315);txt('เลขประจำตัวประชาชน    '+f.identity,53,188,315);
      box(50,207,520,221);box(50,207,442,21);box(492,207,78,21);box(492,228,78,180);
      txt('รายการ',270,222,170,'center',true);txt('จำนวนเงิน',530,222,70,'center',true);
      txt(f.item,56,245,425);txt(money(f.value),565,245,70,'right');txt('ทะเบียนหัว – หาง    '+f.plates,56,321,420);
      txt(f.words,488,422,420,'right');txt(money(sum),565,422,70,'right',true);
      txt('ข้าพเจ้า   '+f.payee,52,455,270);txt('ตำแหน่ง   '+f.position,350,455,215);
      txt('ขอรับรองว่ารายจ่ายข้างต้นนี้ไม่อาจเรียกเก็บใบเสร็จรับเงินจากผู้รับได้ และข้าพเจ้าได้จ่ายไปในนามของบริษัท '+f.company,52,490,510);
      txt('ตั้งแต่วันที่   '+fmtDate(f.start)+'                 ถึงวันที่   '+fmtDate(f.end),52,512);
      txt('ลงชื่อ ........................................ (ผู้เบิกจ่าย)',320,560,245);
      txt('ลงชื่อ ........................................ (ผู้อนุมัติ)',320,612,245);
    } else {
      box(48,55,524,84);txt(titles[type],310,80,500,'center',true,14);
      txt('ชื่อผู้เบิก    '+f.author,53,103,345);txt('เลขที่    '+f.no,566,103,145,'right');
      txt('จ่ายให้      '+f.payee,53,120,345);txt((type?'วันที่เคลียร์  ':'วันที่เบิกเงิน  ')+fmtDate(f.date),566,120,145,'right');
      txt('เลข B/L   '+(job.bl_no||''),53,135,245);txt('เลขตู้   '+(job.container_no||''),310,135,240);
      let y=139;
      const row=(cells,h=20,heading=false)=>{
        let x=48;for(const [i,w] of [65,365,94].entries()){box(x,y,w,h);txt(cells[i],i===2?x+w-4:i===0?x+w/2:x+4,y+h-5,w-8,i===2?'right':i===0?'center':'left',heading);x+=w;}y+=h;
      };
      row(['ลำดับ','รายละเอียด','จำนวนเงิน'],20,true);
      const slice=items.slice(offset,offset+chunk);
      for(let i=0;i<Math.max(type?6:5,slice.length);i++){const item=slice[i];row(item?[offset+i+1,item[0],money(item[1])]:['','','']);}
      box(48,y,524,35);txt('REF   '+f.plates,55,y+22,335);txt('รวมสุทธิ   '+money(sum),564,y+22,170,'right',true);y+=35;
      let x=48;for(const [i,w] of [156,140,76,76,76].entries()){box(x,y,w,65);txt(['ผู้จัดทำ','ผู้ตรวจสอบ','ผู้อนุมัติ','ผู้จ่ายเงิน','ผู้รับเงิน'][i],x+w/2,y+42,w-6,'center');txt(i===0?f.author:'',x+w/2,y+19,w-6,'center');txt(i===0?fmtDate(f.date):'… / … / …',x+w/2,y+58,w-6,'center');x+=w;}
      if(type===1){
        // เงินทดรอง − ค่าใช้จ่ายตามเอกสาร + ส่วนเกินที่ไม่อนุมัติ = ยอดที่คนขับต้องคืน (ลบ = บริษัทโอนเพิ่ม)
        const t=clearanceTotals(adv?.gross,amounts);
        txt('เงินทดรอง '+money(adv?.gross)+'   หักค่าใช้จ่าย '+money(t.spent)+(t.disallowed?'   บวกส่วนเกินไม่อนุมัติ '+money(t.disallowed):'')
          +'   '+(t.balance<0?'บริษัทต้องโอนเพิ่ม ':'คนขับต้องคืน ')+money(Math.abs(t.balance)),565,y+94,510,'right',true);
      }
    }
    const img=await pdf.embedPng(c.toDataURL('image/png'));pdf.addPage([595.28,841.89]).drawImage(img,{x:0,y:0,width:595.28,height:841.89});
  }
}
export function createVoucher(job,lines,line,onFile) {
  const type=line.kind==='advance'?0:line.kind==='expense'?2:1;
  editTemplate(type,defaults(job,line),async(f)=>{
    const pdf=await PDFLib.PDFDocument.create();await voucher(pdf,type,f,job,lines);
    onFile(new File([await pdf.save()],titles[type]+'-'+f.no+'.pdf',{type:'application/pdf'}));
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
export function openPacket(job,lines,bucket) {
  const dlg=dialog('จัดลำดับเอกสารและรวม PDF');
  const entries=[];
  const template=(i,line)=>({type:i,label:titles[i],fields:defaults(job,line)});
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
    if(!single && lines.some((l)=>!entries.some((entry)=>entry.file && entry.line===l.id))){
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

export async function downloadAdvanceVoucher(row) {
  const pdf = await PDFLib.PDFDocument.create();
  const line = {kind:'advance',gross:row.gross};
  await voucher(pdf,0,{no:row.number,date:row.issue_date,author:row.author,payee:row.driver_name,plates:row.plates},row,[line]);
  download(new Blob([await pdf.save()],{type:'application/pdf'}),'ใบเบิกเงินทดรอง-'+row.number+'.pdf');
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
