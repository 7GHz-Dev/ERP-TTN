import { openPacket, createVoucher } from './advance-packet.js';
import { moneyInputText } from '../lib/money.js';
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate, todayBkk } from '../lib/dates.js';
import { parseBaht } from '../lib/planCost.js';

await initPage({ page: 'account', roles: ['account', 'admin'] });

const $ = (id) => document.getElementById(id);
const detail = $('advance-detail');
const editor = $('advance-editor');
const bucket = sb.storage.from('advance-documents');
const tabs = [...document.querySelectorAll('[data-stage]')];
const pageSize = 40;
const kinds = {
  advance: ['เงินทดรองจ่าย', 'Transfer date'],
  expense: ['ค่าใช้จ่าย', 'Offset by Tax receipt'],
  return: ['ยอดคืนบริษัทฯ', 'Received date'],
  top_up: ['บริษัทโอนเพิ่ม', 'Transfer date'],
};
let receiptTypes = [], expenseTypes = [];
async function loadChoices() {
  const list = get(await sb.from('advance_choices').select('*').order('label'));
  receiptTypes = list.filter((v) => v.category === 'receipt').map((v) => v.label);
  expenseTypes = list.filter((v) => v.category === 'item').map((v) => v.label);
}
const originalStates = { waiting: 'รอเอกสารตัวจริง', received: 'รับตัวจริงแล้ว', verified: 'ตรวจตัวจริงแล้ว', not_required: 'ไม่ต้องติดตามตัวจริง' };
const stageLabels = { pending: 'รอส่งสำนักงานบัญชี', sent: 'รอ สนง.บัญชีบันทึก EX', posted: 'สนง.บัญชีบันทึกแล้ว' };
const amount = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (v) => v == null ? '–' : amount.format(v);
const cents = (v) => Math.round(Number(v || 0) * 100);
const checked = (r) => r.transferred != null && r.returned && cents(r.balance) === 0 && Number(r.documents_pending) === 0;
const badge = (label, style = '') => `<span class="badge ${style}">${esc(label)}</span>`;
const date = (value) => value ? fmtDate(value) : '–';
const taxMonth = new Intl.DateTimeFormat('th-TH', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const get = (result) => { if (result.error) throw result.error; return result.data; };

let stage = new URL(location.href).searchParams.get('stage');
if (!tabs.some((b) => b.dataset.stage === stage)) stage = 'follow';
let page = 0;
let loadVersion = 0;
let rows = [];
let selected = new Set();
let job;
let lines = [];
let editing;
let posting = false;
let retained = [];
let saving = false;
let refreshTimer;

function renderSelection() {
  const toggle = $('advance-select-all');
  toggle.checked = rows.length > 0 && rows.every((r) => selected.has(r.job_id));
  toggle.indeterminate = selected.size > 0 && !toggle.checked;
  const button = $('advance-export');
  button.hidden = stage === 'transfer';
  button.disabled = selected.size === 0;
  button.textContent = selected.size ? `Export Excel (${selected.size} งาน)` : 'Export Excel';
  const send = $('advance-send');
  send.hidden = stage !== 'follow' || !selected.size || !rows.filter((r) => selected.has(r.job_id)).every(checked);
  send.textContent = `ยืนยันส่งแล้ว (${selected.size} งาน)`;
}

function queueStatus(r) {
  if (r.transferred == null) return badge('ยืนยันแพลนแล้ว · รอบันทึกโอน', 'warn');
  if (r.office_status !== 'pending') return badge(stageLabels[r.office_status], r.office_status === 'posted' ? 'ok' : 'warn');
  if (!r.returned) return badge('รอคืนตู้', 'warn');
  if (cents(r.balance) > 0) return badge('รอเงินคืน', 'warn');
  if (cents(r.balance) < 0) return badge('รอบริษัทโอนเพิ่ม', 'warn');
  if (Number(r.documents_pending)) return badge('รอหลักฐาน', 'warn');
  return badge('พร้อมส่งสำนักงานบัญชี', 'ok');
}

async function load() {
  const version = ++loadVersion;
  const query = $('advance-search').elements.query.value.trim();
  const data = await rpc('company_advance_queue', { p_stage: stage, p_search: query, p_after: page * pageSize });
  if (version !== loadVersion) return;
  if (!data.length && page) { page -= 1; return load(); }
  rows = data.slice(0, pageSize);
  selected = new Set(rows.filter((r) => selected.has(r.job_id)).map((r) => r.job_id));
  for (const b of tabs) b.setAttribute('aria-pressed', String(b.dataset.stage === stage));
  const showSelect = stage !== 'transfer';
  $('advance-select-column').hidden = !showSelect;
  $('advance-rows').innerHTML = rows.length ? rows.map((r) => `
    <tr>
      ${showSelect ? `<td><input type="checkbox" data-select="${esc(r.job_id)}" aria-label="เลือก ${esc(r.job_no)}"${selected.has(r.job_id) ? ' checked' : ''}></td>` : ''}
      <td><b>${esc(r.job_no)}</b><br>${esc(r.container_no || '–')} <small class="muted">${esc(r.bl_no || '')}</small></td>
      <td class="nw">${date(r.pickup_date)}</td><td>${esc(r.driver_name)}</td>
      <td class="advance-money">${money(r.transferred ?? r.planned)}</td>
      <td>${queueStatus(r)}${Number(r.originals_pending) ? `<br><small class="muted">รอ/ยังไม่ตรวจตัวจริง ${Number(r.originals_pending)} รายการ</small>` : ''}</td>
      <td class="advance-money">${money(r.balance)}</td>
      <td><button class="btn sm nw" type="button" data-job="${esc(r.job_id)}">${showSelect ? 'เปิดรายการ' : 'บันทึกโอน'}</button></td>
    </tr>`).join('') : `<tr><td colspan="${showSelect ? 8 : 7}" class="empty">ไม่พบรายการในคิวนี้</td></tr>`;
  $('advance-pager').hidden = !page && data.length <= pageSize;
  $('advance-prev').disabled = !page;
  $('advance-next').disabled = data.length <= pageSize;
  $('advance-page').textContent = `หน้า ${page + 1}`;
  renderSelection();
}

const lineOrder = { advance: 0, expense: 1, return: 2, top_up: 3 };
const sortLines = (items) => items.sort((a, b) => lineOrder[a.kind] - lineOrder[b.kind] || a.doc_date.localeCompare(b.doc_date) || a.id.localeCompare(b.id));
const lineItem = (l) => l.kind === 'expense' ? (l.item || kinds.expense[0]) : kinds[l.kind][0];
const approved = (l) => (cents(l.gross) - cents(l.disallowed)) / 100;
const fileCount = (l) => l.attachments?.length || 0;
const docStatus = (l) => l.planned_only ? 'รอบันทึกโอน' : fileCount(l) ? `อัปโหลดแล้ว · ${fileCount(l)} ไฟล์`
  : ['received','verified'].includes(l.original) ? 'มีเอกสารจริง'
  : l.kind === 'advance' ? 'บันทึกการโอนแล้ว' : 'รออัปโหลดเอกสาร';
const officeStatus = (l) => l.office_status === 'pending' ? docStatus(l) : stageLabels[l.office_status];
const metric = (label, value) => `<div><small>${esc(label)}</small><strong>${money(value)}</strong></div>`;

async function readLines(ids) {
  return sortLines(get(await sb.from('company_advance_lines').select('*, voucher:advance_vouchers(number,author,issue_date,plates)').in('job_id', ids)));
}

function renderDetail() {
  const balance = cents(job.balance);
  const balanceLabel = balance > 0 ? 'คนขับยังต้องคืน' : balance < 0 ? 'บริษัทยังต้องโอนเพิ่ม' : 'ยอดคงเหลือ';
  detail.innerHTML = `
    <div class="advance-dialog-heading">
      <div><h2 id="advance-detail-title">${esc(job.job_no)} · ${esc(job.container_no || '–')}</h2>
      <p class="muted">${esc(job.driver_name)} · รับตู้ ${date(job.pickup_date)}${job.bl_no ? ` · BL ${esc(job.bl_no)}` : ''}</p></div>
      <button class="btn sm" type="button" data-close aria-label="ปิดรายละเอียด">×</button>
    </div>
    <div class="advance-dialog-body">
      <div class="advance-metrics">${metric(job.transferred == null ? 'เงินทดรองตามแพลน' : 'โอนทดรองแล้ว', job.transferred ?? lines.find((l) => l.kind === 'advance')?.gross)}${metric('ค่าใช้จ่ายที่ใช้เคลียร์', job.expenses)}
        ${metric('รับคืนแล้ว', job.returned_amount)}${metric('บริษัทโอนเพิ่มแล้ว', job.top_up)}${metric(balanceLabel, Math.abs(balance) / 100)}</div>
      <div class="advance-actions">
        ${queueStatus(job)}
        ${job.office_status === 'pending' ? `
          <button type="button" class="btn primary" data-add="expense">+ ค่าใช้จ่าย</button>
          <button type="button" class="btn" data-add="return">+ รับเงินคืน</button>
          <button type="button" class="btn" data-add="top_up">+ บริษัทโอนเพิ่ม</button>` : ''}
        <button type="button" class="btn" data-packet>จัดชุด PDF / สร้างใบ</button>
        <button type="button" class="btn" data-export>Export Excel</button>
        ${job.office_status === 'pending' && checked(job) ? '<button type="button" class="btn" data-send>ยืนยันส่งสำนักงานบัญชีแล้ว</button>' : ''}
        ${lines.some((l) => l.office_status === 'sent') ? '<button type="button" class="btn primary" data-post>บันทึก EXP/JV หลายรายการ</button>' : ''}
        ${job.office_status === 'sent' && lines.every((l) => l.office_status === 'sent') ? '<button type="button" class="btn" data-reopen>กลับไปแก้ยอด</button>' : ''}
      </div>
      ${!job.returned ? '<p class="advance-message muted">บันทึกค่าใช้จ่ายและเอกสารไว้ได้ระหว่างรอคืนตู้</p>' : ''}
      <div class="tbl-wrap"><table class="tbl advance-detail-table">
        <thead><tr><th>รายการ / วันที่ / Ref.</th><th class="advance-money">ก่อนภาษี</th><th class="advance-money">VAT</th>
        <th class="advance-money">ยอดตามเอกสาร</th><th class="advance-money">ใช้เคลียร์</th><th>เอกสาร / บันทึกบัญชี</th><th>จัดการ</th></tr></thead>
        <tbody>${lines.map((l) => `<tr>
          <td><b>${esc(lineItem(l))}</b><small>${date(l.doc_date)} · ${esc(l.ref || '–')}</small>${l.note ? `<small>${esc(l.note)}</small>` : ''}</td>
          <td class="advance-money">${money(l.before_tax)}</td><td class="advance-money">${cents(l.vat) ? money(l.vat) : '–'}</td>
          <td class="advance-money">${money(l.gross)}</td><td class="advance-money">${money(approved(l))}${cents(l.disallowed) ? `<small class="advance-alert">ไม่ใช้เคลียร์ ${money(l.disallowed)}</small>` : ''}</td>
          <td>${badge(officeStatus(l), l.office_status === 'posted' ? 'ok' : '')}
            <small>${esc(l.receipt_type)}${l.receipt_type ? ' · ' : ''}${esc(originalStates[l.original])}</small>
            ${l.office_ref ? `<small>${esc(l.office_ref)} · ${date(l.office_date)}</small>` : ''}</td>
          <td><button type="button" class="btn sm nw" data-line="${esc(l.id)}">${l.office_status === 'pending' ? 'แก้ไข / เอกสาร' : 'เอกสาร / เลขบัญชี'}</button></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>`;
}

async function openJob(r) {
  job = r;

  const data = await readLines([r.job_id]);
  if (job !== r) return;
  lines = data;
  renderDetail();
  if (!detail.open) detail.showModal();
}

async function reloadJob() {
  const id = job.job_id;
  const queue = await rpc('company_advance_queue', {
    p_stage: 'all', p_search: job.job_no, p_after: 0,
  });
  const current = queue.find((r) => r.job_id === id);
  if (current) await openJob(current);
  await load();
}

const options = (list, value, blank) => `${blank ? '<option value="">เลือก</option>' : ''}${list.map(([v, text]) =>
  `<option value="${esc(v)}"${value === v ? ' selected' : ''}>${esc(text)}</option>`).join('')}`;
const plainOptions = (list, value, blank = false) => options([...new Set([...list, ...(value ? [value] : [])])].map((x) => [x, x]), value, blank);
const field = (label, input, wide = false) => `<label${wide ? ' class="advance-span"' : ''}><span>${esc(label)}</span>${input}</label>`;
const input = (name, value, extras = '') => `<input class="in" name="${name}" value="${esc(value ?? '')}" ${extras}>`;
const select = (name, values, extras = '') => `<select class="in" name="${name}" ${extras}>${values}</select>`;
const actions = (l) => `<div class="advance-actions">
  <button class="btn primary" type="submit">บันทึก</button>
  <button class="btn" type="button" data-close>ยกเลิก</button>
  ${l.id && l.kind !== 'advance' && l.office_status === 'pending' ? '<button class="btn advance-alert" type="button" data-remove>ลบรายการ</button>' : ''}
</div>`;

function renderFiles() {
  $('advance-files').innerHTML = retained.map((f, i) => `<li>
    <button type="button" class="btn sm advance-file-name" data-file="${i}">${esc(f.name)}</button>
    <button type="button" class="btn sm" data-unlink="${i}" aria-label="เอา ${esc(f.name)} ออก">เอาออก</button>
  </li>`).join('');
}

function openEditor(l) {
  posting = false;
  editing = l;
  retained = [...(l.attachments || [])];
  const expense = l.kind === 'expense';
  const frozen = l.office_status === 'sent' || l.office_status === 'posted';
  const defaultReceipt = l.kind === 'advance' ? 'ใบเบิกเงินทดรอง' : expense ? '' : 'สลิปโอนเงิน';
  const defaultOriginal = expense ? 'waiting' : 'not_required';
  const title = l.id ? lineItem(l) : l.kind === 'advance' ? 'บันทึกโอนเงินทดรอง' : `เพิ่ม${kinds[l.kind][0]}`;
  const guess = l.kind === 'return' ? Math.max(0,cents(job.balance)) / 100 : l.kind === 'top_up' ? Math.max(0,-cents(job.balance)) / 100 : '';
  editor.innerHTML = `
    <div class="advance-dialog-heading">
      <div><h2 id="advance-editor-title">${esc(title)}</h2><p class="muted">${esc(job.job_no)} · ${esc(job.driver_name)}</p></div>
      <button class="btn sm" type="button" data-close aria-label="ปิดฟอร์ม">×</button>
    </div>
    <form class="advance-dialog-body">
      ${frozen ? `<div class="advance-fields">
        ${field('บันทึกบัญชี', select('office_status', options([['sent',stageLabels.sent],['posted',stageLabels.posted]], l.office_status)))}
        ${field('EXP date', input('office_date', l.office_date, 'type="date"'))}
        ${field('EXP ref. / JV ref.', input('office_ref', l.office_ref, 'maxlength="120"'))}
        ${field('เดือนที่ยื่นภาษี', input('vat_month', l.vat_month?.slice(0,7), 'type="month"'))}
      </div>` : `<div class="advance-fields">
        ${expense ? field('Date type',input('date_type','Offset by Tax receipt','readonly')) : ''}
        ${expense ? field('ประเภทค่าใช้จ่าย', select('item', plainOptions(expenseTypes,l.item,true),'required')) : ''}
        ${field(expense ? 'วันที่เอกสาร' : l.kind === 'return' ? 'วันที่รับเงินคืน' : 'วันที่โอน', input('doc_date',l.doc_date || todayBkk(),'type="date" required'))}
        ${field('Ref. / เลขอ้างอิง', input('ref',l.ref,`maxlength="200" ${expense ? '' : 'required'}`))}
        ${field(expense ? 'ยอดก่อนภาษี (บาท)' : 'ยอดโอน (บาท)', input('before_tax',moneyInputText(l.before_tax ?? guess),'inputmode="decimal" data-money required'))}
        ${expense ? field('VAT (บาท)', input('vat',moneyInputText(l.vat), 'inputmode="decimal" data-money')) : ''}
        ${expense ? field('ยอดที่ไม่ใช้เคลียร์ (บาท)', input('disallowed',moneyInputText(l.disallowed), 'inputmode="decimal" data-money')) : ''}
        ${field('ประเภทเอกสาร',select('receipt_type',plainOptions(receiptTypes,l.receipt_type || defaultReceipt,true),expense ? 'required' : ''))}
        ${expense ? '<div><span>ยอดหลังภาษี / ยอดใช้เคลียร์</span><br><strong id="advance-calc"></strong></div>' : ''}
        ${field('หมายเหตุ', `<textarea class="in" name="note" rows="2" maxlength="500">${esc(l.note)}</textarea>`, true)}
      </div>`}
      ${field('เอกสารตัวจริง',select('original',options(Object.entries(originalStates),l.original || defaultOriginal)))}
      ${field('แนบรูปหรือ PDF', '<input class="in" name="files" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple>')}
      <button type="button" class="btn" data-voucher>สร้างใบเพื่อแนบเป็นหลักฐาน</button>
      <ul id="advance-files" class="advance-files"></ul>
      <p id="advance-editor-error" class="advance-message advance-alert" role="alert" hidden></p>
      ${actions(l)}
    </form>`;
  renderFiles();
  updateEstimate(editor.querySelector('form'));
  if (!editor.open) editor.showModal();
}

function openPosting() {
  posting = true;
  editor.innerHTML = `<div class="advance-dialog-heading">
      <div><h2 id="advance-editor-title">บันทึก EXP/JV หลายรายการ</h2><p class="muted">${esc(job.job_no)}</p></div>
      <button class="btn sm" type="button" data-close aria-label="ปิดฟอร์ม">×</button>
    </div>
    <form class="advance-dialog-body">
      <div class="advance-fields">
        ${field('EXP date',input('office_date',todayBkk(),'type="date" required'))}
        ${field('EXP ref. / JV ref.', input('office_ref','','maxlength="120" required'))}
        ${field('เดือนที่ยื่นภาษี (รายการที่มี VAT)',input('vat_month','','type="month"'))}
      </div>
      <fieldset><legend>รายการที่ใช้เลขอ้างอิงเดียวกัน</legend>
        ${lines.filter((l) => l.office_status === 'sent').map((l) =>
          `<div><label><input type="checkbox" name="line" value="${esc(l.id)}"> ${esc(lineItem(l))} · ${esc(l.ref || '–')} · ${money(l.gross)}</label></div>`).join('')}
      </fieldset>
      <p id="advance-editor-error" class="advance-message advance-alert" role="alert" hidden></p>
      ${actions({})}
    </form>`;
  editor.showModal();
}

async function postLines(form) {
  const values = new FormData(form);
  const ids = values.getAll('line');
  if (!ids.length) throw new Error('กรุณาเลือกรายการที่ใช้เลขอ้างอิงเดียวกัน');
  const month = values.get('vat_month');
  await rpc('company_advance_post',{
    p_job: job.job_id, p_lines: ids, p_date: values.get('office_date'),
    p_ref: values.get('office_ref'), p_vat_month: month ? `${month}-01` : null,
  });
  editor.close();
  toast('บันทึกเลขอ้างอิงแล้ว','ok');
  await reloadJob();
}

function readMoney(form, name, fallback = 0) {
  const r = parseBaht(form.elements[name]?.value);
  if (!r.ok) throw new Error(r.error);
  return r.amount ?? fallback;
}

function updateEstimate(form) {
  const output = $('advance-calc');
  if (!output) return;
  try {
    const total = cents(readMoney(form,'before_tax')) + cents(readMoney(form,'vat'));
    output.textContent = `${money(total / 100)} / ${money((total - cents(readMoney(form,'disallowed'))) / 100)} บาท`;
  } catch {
    output.textContent = '–';
  }
}

function linePayload(form) {
  const values = new FormData(form);
  const data = Object.fromEntries(values);
  delete data.files;
  const base = { ...data, kind: editing.kind, id: editing.id, updated_at: editing.updated_at, driver_id: job.driver_id };
  if (data.office_status) {
    if (data.office_status === 'posted' && (!data.office_ref.trim() || !data.office_date)) {
      throw new Error('กรุณาระบุ EXP date และ EXP ref. หรือ JV ref.');
    }
    if (data.vat_month) base.vat_month += '-01';
    return base;
  }
  base.before_tax = readMoney(form,'before_tax');
  base.vat = readMoney(form,'vat');
  base.disallowed = readMoney(form,'disallowed');
  const total = cents(base.before_tax) + cents(base.vat);
  if (total <= 0) throw new Error('กรุณากรอกยอดมากกว่า 0 บาท');
  if (cents(base.disallowed) > total) throw new Error('ยอดที่ไม่ใช้เคลียร์ต้องไม่เกินยอดตามเอกสาร');
  if (!base.ref.trim() && editing.kind !== 'expense') throw new Error('กรุณากรอกเลขอ้างอิงการโอน');
  return base;
}

async function saveLine(form) {
  if (!form.reportValidity()) return;
  const newFiles = [...form.elements.files.files];
  const payload = linePayload(form);
  // ค่าใช้จ่ายใช้หลักฐานรวมของงานได้ (อัปที่หน้าใบเบิก) · เงินทดรอง / คืน / โอนเพิ่ม ต้องมีสลิป
  if (editing.kind !== 'expense' && !retained.length && !newFiles.length) throw new Error('กรุณาแนบหลักฐานอย่างน้อย 1 ไฟล์');
  if (retained.length + newFiles.length > 20) throw new Error('แนบได้สูงสุด 20 ไฟล์ต่อรายการ');
  if (newFiles.some((file) => !['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type) || file.size > 10 * 1024 * 1024)) {
    throw new Error('ใช้ไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB ต่อไฟล์');
  }
  const uploaded = [];
  try {
    for (const file of newFiles) {
      const path = `${job.job_id}/${crypto.randomUUID()}`;
      get(await bucket.upload(path,file,{ contentType: file.type }));
      uploaded.push({ path, name: file.name });
    }
    await rpc('company_advance_save',{ p_job: job.job_id, p_line: { ...payload, attachments: [...retained,...uploaded] } });
  } catch (error) {
    if (uploaded.length) await bucket.remove(uploaded.map((f) => f.path));
    throw error;
  }
  const removed = (editing.attachments || []).filter((old) => !retained.some((f) => f.path === old.path));
  if (removed.length) await bucket.remove(removed.map((f) => f.path));
  editor.close();
  toast('บันทึกแล้ว','ok');
  await reloadJob();
}

async function busy(btn, work) {
  if (saving) return;
  saving = true;
  btn.disabled = true;
  try { await work(); } catch (error) {
    const message = $('advance-editor-error');
    if (editor.open && message) { message.textContent = error.message; message.hidden = false; }
    else toastError(error);
  } finally { saving = false; btn.disabled = false; }
}

async function exportExcel(jobs) {
  const [XLSX, records] = await Promise.all([
    import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs'),
    readLines(jobs.map((r) => r.job_id)),
  ]);
  const headers = ['Date type','Date','Ref.','รายการ','ยอดก่อนภาษี','VAT','ยอดหลังภาษี','หมายเหตุ','RECEIPT TYPE',
    'บันทึกบัญชี','EXP date.','EXP ref.','เดือนที่ยื่นภาษี','Job No.','Container No.','BL','พขร.',
    'ยอดที่ไม่ใช้เคลียร์','ยอดใช้เคลียร์','สถานะเอกสารตัวจริง','ไฟล์แนบ'];
  const values = jobs.flatMap((r) => records.filter((l) => l.job_id === r.job_id).map((l) => [
    l.planned_only ? 'Plan confirmed' : kinds[l.kind][1],date(l.doc_date),l.ref,lineItem(l),Number(l.before_tax),Number(l.vat) || null,Number(l.gross),l.note,l.receipt_type,
    officeStatus(l),l.office_date ? date(l.office_date) : '',l.office_ref,l.vat_month ? taxMonth.format(new Date(l.vat_month)) : '',
    r.job_no,r.container_no,r.bl_no,r.driver_name,Number(l.disallowed) || null,approved(l),originalStates[l.original],
    (l.attachments || []).map((f) => f.name).join(', '),
  ]));
  const sheet = XLSX.utils.aoa_to_sheet([headers,...values]);
  sheet['!cols'] = [24,14,30,26,16,12,16,28,25,29,14,22,18,17,18,20,25,18,16,24,32].map((wch) => ({wch}));
  sheet['!autofilter'] = { ref: sheet['!ref'] };
  for (let i = 2; i <= values.length + 1; i++) {
    for (const col of ['E','F','G','R','S']) if (sheet[col+i]) sheet[col+i].z = '#,##0.00';
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,'เงินทดรองจ่าย');
  XLSX.writeFile(book,`เงินทดรองจ่าย-${jobs.length === 1 ? jobs[0].job_no : todayBkk()}.xlsx`);
}

for (const button of tabs) button.addEventListener('click', () => {
  stage = button.dataset.stage;
  page = 0;
  selected.clear();
  const url = new URL(location.href);
  url.searchParams.set('stage',stage);
  history.replaceState(null,'',url);
  load().catch(toastError);
});
$('advance-search').addEventListener('submit',(e) => { e.preventDefault(); page = 0; selected.clear(); load().catch(toastError); });
$('advance-refresh').addEventListener('click',() => load().catch(toastError));
$('advance-prev').addEventListener('click',() => { page--; selected.clear(); load().catch(toastError); });
$('advance-next').addEventListener('click',() => { page++; selected.clear(); load().catch(toastError); });
$('advance-select-all').addEventListener('change',(e) => {
  selected = new Set(e.target.checked ? rows.map((r) => r.job_id) : []);
  for (const cb of $('advance-rows').querySelectorAll('[data-select]')) cb.checked = e.target.checked;
  renderSelection();
});
$('advance-rows').addEventListener('change',(e) => {
  const id = e.target.dataset.select;
  if (!id) return;
  if (e.target.checked) selected.add(id); else selected.delete(id);
  renderSelection();
});
$('advance-rows').addEventListener('click',(e) => {
  const btn = e.target.closest('[data-job]');
  if (btn) busy(btn,() => openJob(rows.find((r) => r.job_id === btn.dataset.job)));
});
$('advance-export').addEventListener('click',(e) => busy(e.currentTarget,() => exportExcel(rows.filter((r) => selected.has(r.job_id)))));
$('advance-send').addEventListener('click',(e) => busy(e.currentTarget,async () => {
  if (!await confirmDialog(`ยืนยันว่าได้ส่งไฟล์ให้สำนักงานบัญชีครบ ${selected.size} งานแล้ว?`)) return;
  await rpc('company_advance_send',{ p_jobs: [...selected] });
  toast('ย้ายไปคิวรอสำนักงานบัญชีแล้ว','ok');
  await load();
}));
detail.addEventListener('click',(e) => {
  const b = e.target.closest('button');
  if (!b || saving) return;
  if (b.hasAttribute('data-close')) return detail.close();
  if (b.dataset.add) return openEditor({ kind: b.dataset.add });
  if (b.dataset.line) return openEditor(lines.find((l) => l.id === b.dataset.line));
  if (b.hasAttribute('data-packet')) return busy(b,async () => {
    const res = await sb.from('advance_clearance').select('evidence').eq('job_id',job.job_id).maybeSingle();
    openPacket(job,lines,bucket,res.error ? [] : res.data?.evidence || []);
  });
  if (b.hasAttribute('data-post')) return openPosting();
  if (b.hasAttribute('data-export')) return busy(b,() => exportExcel([job]));
  if (b.hasAttribute('data-send')) busy(b,async () => {
    if (!await confirmDialog('ยืนยันว่าได้ส่งไฟล์ให้สำนักงานบัญชีแล้ว?')) return;
    await rpc('company_advance_send',{ p_jobs: [job.job_id] });
    toast('ย้ายไปคิวรอสำนักงานบัญชีแล้ว','ok');
    await reloadJob();
  });
  if (b.hasAttribute('data-reopen')) busy(b,async () => {
    if (!await confirmDialog('นำรายการกลับมาแก้ยอดใช่ไหม? หลังแก้ไขให้ส่งไฟล์ฉบับใหม่ให้สำนักงานบัญชี')) return;
    await rpc('company_advance_reopen',{ p_job: job.job_id });
    toast('เปิดให้แก้ยอดแล้ว','ok');
    await reloadJob();
  });
});
editor.addEventListener('input',(e) => { if (e.target.form) updateEstimate(e.target.form); });
editor.addEventListener('submit',(e) => { e.preventDefault(); busy(e.submitter,() => posting ? postLines(e.target) : saveLine(e.target)); });
editor.addEventListener('click',(e) => {
  const b = e.target.closest('button');
  if (!b || saving) return;
  if (b.hasAttribute('data-close')) return editor.close();
  if (b.hasAttribute('data-voucher')) {
    const form = editor.querySelector('form');
    const line = editing.office_status && editing.office_status !== 'pending' ? editing : { ...editing, ...Object.fromEntries(new FormData(form)), gross: (readMoney(form,'before_tax') + readMoney(form,'vat')) };
    return createVoucher(job,lines,line,(file) => {
      const dt = new DataTransfer();
      for (const f of form.elements.files.files) dt.items.add(f);
      dt.items.add(file); form.elements.files.files = dt.files;
    });
  }
  if (b.dataset.unlink != null) { retained.splice(Number(b.dataset.unlink),1); renderFiles(); return; }
  if (b.dataset.file != null) {
    const file = retained[Number(b.dataset.file)];
    const tab = window.open('about:blank','_blank');
    if (tab) tab.opener = null;
    return busy(b,async () => {
      try {
        const {signedUrl} = get(await bucket.createSignedUrl(file.path,300));
        if (tab) tab.location.replace(signedUrl); else window.location.assign(signedUrl);
      } catch (error) { tab?.close(); throw error; }
    });
  }
  if (b.hasAttribute('data-remove')) busy(b,async () => {
    if (!await confirmDialog('ลบรายการนี้ออกจากเงินทดรองจ่าย?')) return;
    await rpc('company_advance_remove',{ p_job: job.job_id, p_line: editing.id, p_updated_at: editing.updated_at });
    if (editing.attachments.length) await bucket.remove(editing.attachments.map((f) => f.path));
    editor.close();
    await reloadJob();
  });
});
for (const dialog of [editor,detail]) dialog.addEventListener('cancel',(e) => { if (saving) e.preventDefault(); });
const refresh = () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (!saving && !editor.open && detail.open) reloadJob().catch(toastError);
    else load().catch(toastError);
  },300);
};
sb.channel('company-advance-accounting')
  .on('postgres_changes',{ event: '*', schema: 'public', table: 'company_advance_lines' },refresh)
  .on('postgres_changes',{ event: '*', schema: 'public', table: 'job_status_logs' },refresh)
  .subscribe();
$('advance-choices').onclick = async () => {
  const dlg = $('advance-tools');
  const render = () => {
    dlg.innerHTML = `<div class="advance-dialog-heading"><h2>ตั้งค่ารายการประจำ</h2><button class="btn" data-close>ปิด</button></div><div class="advance-dialog-body">${[['item','ชื่อรายการ',expenseTypes],['receipt','Receipt Type',receiptTypes]].map(([key,title,choices]) => `<form data-key="${key}"><label>${title} <input class="in" name="label" required maxlength="120"></label> <button class="btn">เพิ่ม</button><ul>${choices.map((v) => `<li>${esc(v)} <button type="button" class="btn sm" data-delete="${esc(v)}">ลบ</button></li>`).join('')}</ul></form>`).join('')}</div>`;
  };
  render(); dlg.showModal();
  dlg.onclick = async (e) => {
    if(e.target.hasAttribute('data-close')) dlg.close();
    if(e.target.dataset.delete && await confirmDialog('ลบตัวเลือกนี้จากรายการประจำ?')) {
      try { get(await sb.from('advance_choices').delete().eq('category',e.target.form.dataset.key).eq('label',e.target.dataset.delete)); await loadChoices(); render(); } catch(err){ toastError(err); }
    }
  };
  dlg.onsubmit = async (e) => {
    e.preventDefault();
    try { get(await sb.from('advance_choices').insert({category:e.target.dataset.key,label:e.target.elements.label.value.trim()})); await loadChoices(); render(); } catch(err){ toastError(err); }
  };
};
await Promise.all([load(),loadChoices()]).catch(toastError);
