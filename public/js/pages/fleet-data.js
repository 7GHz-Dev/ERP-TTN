// จัดการ พขร. (แบบ B-10): แท็บหัวข้อแนวนอน 1 ตารางงาน พขร. บริษัท · 2 ข้อมูล พขร. บริษัท · 3 ข้อมูลรถร่วม
// แท็บ 1 = pages/driver-schedule.js (ตารางสถานะ 10 วัน + แถบตั้งค่าด้านขวา + ยืนยันสถานะรายวันให้ Senior · สถานะงานวันนี้ + รูปหน้างาน)
// Data - รถบริษัท = พขร. (หัวลาก + หาง ผูก/สลับในฟอร์ม พขร.) · Data - รถร่วม
// Senior Fleet เพิ่มและแก้ข้อมูลในแท็บ 2–3 ได้ ส่วนตารางงานใช้สิทธิ์ของ driver-schedule.js
import { initPage, hasRole } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { bahtText, parseBaht } from '../lib/planCost.js';
import { moneyInputText } from '../lib/money.js';
import { platePartsOf } from '../lib/planText.js';
import { readFleetBook, exportUrl, splitPlate } from '../lib/fleetSheet.js';
import { WORKING_EMPLOYMENT } from '../lib/freeTrucks.js';
import { idCardName } from '../lib/clearance.js';
import { mount as mountSchedule } from './driver-schedule.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';

const { user } = await initPage({ page: 'fleet-data' });
const canManage = hasRole(user.role, 'admin', 'readiness');
const canEdit = canManage || hasRole(user.role, 'planner');
// ข้อมูลผู้รับเงิน / บัญชีธนาคารของรถร่วม: เห็นเฉพาะ admin, Fleet (Senior / Officer / Manager), บัญชี (ฐานข้อมูลบังคับสิทธิ์ซ้ำ)
const canSeePay = hasRole(user.role, 'admin', 'planner', 'readiness', 'account');

const TOPICS = [
  { key: 'schedule', label: 'ตารางงาน พขร. บริษัท' },
  { key: 'drivers', label: 'ข้อมูล พขร. บริษัท', title: 'ข้อมูล พขร. บริษัท', add: 'เพิ่ม พขร.',
    desc: 'เพิ่มคนขับก่อน จากนั้นกดแก้ไขเพื่อผูกทะเบียนหัวลากและหาง หรือเปลี่ยนสถานะ' },
  { key: 'partners', label: 'ข้อมูลรถร่วม', title: 'ข้อมูลรถร่วม', add: 'เพิ่มรถร่วม',
    desc: canSeePay ? 'Data - รถร่วม · คนขับ ทะเบียนรถร่วม (หัว - หาง) และผู้รับเงิน · ข้อมูลบัญชีเห็นเฉพาะ Fleet บัญชี และผู้ดูแลระบบ' : 'Data - รถร่วม · คนขับและทะเบียนรถร่วม (หัว - หาง) ให้แพลนเลือกใช้' },
];
const topicOf = (k) => TOPICS.find((t) => t.key === k);

const side = document.getElementById('side');
const panel = document.getElementById('panel');
const wanted = new URL(location.href).searchParams.get('topic');
let topic = topicOf(wanted) ? wanted : 'schedule';   // ลิงก์เก่า ?topic=unavail (วันไม่ว่าง) เปิดแท็บ 1
let data = { drivers: [], heads: [], trailers: [], payees: {}, identity: {} };
// เลขประจำตัวประชาชน + สำเนาบัตร พขร. บริษัท (driver_identity · bucket driver-documents) ใช้ในใบรับรองแทนใบเสร็จ / หลักฐานค่าเที่ยว
const driverDocs = sb.storage.from('driver-documents');
const ID_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
let companyDefault;
let editing = null; // null = ปิดฟอร์ม · {} = เพิ่มใหม่ · แถว = แก้ไข
let q = '';
let schedule = null; // แท็บ 1 ที่เปิดอยู่ ({ destroy })

// ---------- ข้อมูลและความสัมพันธ์ ----------
const company = () => data.drivers.filter((d) => d.kind === 'company');
const partners = () => data.drivers.filter((d) => d.kind === 'partner');
const driverOfHead = (hid) => hid && company().find((d) => d.head_id === hid);
const trailerOfHead = (hid) => hid && data.trailers.find((t) => t.head_id === hid);
const headById = (id) => data.heads.find((h) => h.id === id);
const plate = (x) => (x ? `${x.plate} ${x.province || ''}`.trim() : '');
const companyPlates = (d) => [headById(d.head_id), trailerOfHead(d.head_id)];
function partnerPlates(d) {
  const [head, ...trailer] = platePartsOf(d);
  return [splitPlate(head), splitPlate(trailer.join(' - '))];
}
const plateCell = (vehicle) => vehicle?.plate ? `<span class="mono nw">${esc(vehicle.plate)}</span>
  <small class="fd-province">จังหวัด ${esc(vehicle.province || '–')}</small>` : '–';
const status = (on, yes, no) => (on ? `<span class="badge ok">${yes}</span>` : `<span class="badge">${no}</span>`);
const EMPLOYMENT = {
  employed: { label: 'เป็นพนักงาน', badge: 'ok' },
  temporary: { label: 'พนักงานชั่วคราว', badge: 'ok' },
  resigned: { label: 'ลาออกแล้ว', badge: '' },
  suspended: { label: 'พักงาน', badge: 'warn' },
};

async function load() {
  const [d, h, t, settings, y, ident] = await Promise.all([
    sb.from('drivers').select('*').order('code'),
    sb.from('heads').select('*').order('plate'),
    sb.from('trailers').select('*').order('plate'),
    sb.from('company_freight_settings').select('amount').single(),
    canSeePay ? sb.from('partner_payees').select('*') : { data: [] },
    canSeePay ? sb.from('driver_identity').select('driver_id,national_id,id_card').then((r) => (r.error ? { data: [] } : r)) : { data: [] },
  ]);
  const err = d.error || h.error || t.error || y.error || settings.error;
  if (err) return toastError(err);
  companyDefault = settings.data.amount;
  data = { drivers: d.data, heads: h.data, trailers: t.data, payees: Object.fromEntries(y.data.map((x) => [x.driver_id, x])),
    identity: Object.fromEntries(ident.data.map((x) => [x.driver_id, x])) };
  renderSide();
  render();
}

function renderSide() {
  const employed = company().filter((d) => WORKING_EMPLOYMENT.includes(d.employment));
  const counts = { drivers: employed.length, partners: partners().filter((p) => p.active).length };
  side.innerHTML = TOPICS.map((t) => `<button type="button" role="tab" data-topic="${t.key}" aria-selected="${t.key === topic}">${esc(t.label)}${t.key in counts ? `<span class="count">${counts[t.key]}</span>` : ''}</button>`).join('');
  const ready = employed.filter((d) => d.head_id && trailerOfHead(d.head_id)).length;
  document.getElementById('summary').textContent = `ชุดพร้อมวิ่ง (คน + หัว + หาง) ${ready} ชุด · รถร่วมใช้งาน ${counts.partners} คัน`;
}

// ช่องผู้รับเงินของรถร่วม ตามชีต Data - รถร่วม
const PAY = [['payee_type', 'ประเภทผู้รับเงิน'], ['tax_name', 'ชื่อผู้เสียภาษี'], ['account_name', 'ชื่อบัญชี'], ['bank', 'บัญชีธนาคาร'], ['account_no', 'เลขที่บัญชี']];

// ---------- ตารางของแต่ละหัวข้อ: หัวตาราง + แถว {id, off, cells, text} ----------
const TABLES = {
  drivers: () => ({
    head: ['No.', 'ชื่อคนขับรถ', 'ทะเบียนหัวลาก', 'ทะเบียนหาง', 'โทรศัพท์', 'สถานะ'],
    rows: company().map((d, i) => {
      const vehicles = companyPlates(d);
      const employment = EMPLOYMENT[d.employment];
      return {
        id: d.id, off: d.employment === 'resigned',
        cells: [`<span class="mono muted">${i + 1}</span>`, `<b>${esc(d.name)}</b>`, ...vehicles.map(plateCell),
          `<span class="mono nw">${esc(d.phone || '–')}</span>`, `<span class="badge ${employment.badge}">${employment.label}</span>`],
        text: [d.code, d.name, ...vehicles.map(plate), d.phone, employment.label],
      };
    }),
  }),
  partners: () => ({
    head: ['รหัส', 'ชื่อคนขับรถ', 'ทะเบียนหัวลาก', 'ทะเบียนหาง', 'โทรศัพท์', ...(canSeePay ? PAY.map(([, label]) => label) : []), 'หมายเหตุ', 'สถานะ'],
    rows: partners().map((p) => {
      const y = data.payees[p.id] || {};
      const pay = canSeePay ? PAY.map(([k]) => y[k]) : [];
      return {
        id: p.id, off: !p.active,
        cells: [`<span class="mono">${esc(p.code)}</span>`, `<b>${esc(p.name)}</b>`, ...partnerPlates(p).map(plateCell),
          `<span class="mono nw">${esc(p.phone || '–')}</span>`, ...pay.map((v, i) => (PAY[i][0] === 'account_no' ? `<span class="mono nw">${esc(v || '–')}</span>` : esc(v || '–'))),
          `<span class="muted">${esc(p.note || '')}</span>`, status(p.active, 'ใช้งาน', 'ปิดใช้งาน')],
        text: [p.code, p.name, p.plate_text, p.phone, p.note, ...pay],
      };
    }),
  }),
};

const tableCard = (t) => `
  <section class="card">
    <div class="hd">
      <div class="grow"><h2>${esc(t.title)}</h2><p class="muted">${esc(t.desc)}</p></div>
      <input class="in" type="search" id="q" aria-label="ค้นหาในหัวข้อนี้" placeholder="ค้นหา">
      <button class="btn primary" type="button" id="add"${canEdit ? '' : ' hidden'}>+ ${esc(t.add)}</button>
    </div>
    ${t.key === 'drivers' && companyDefault != null ? `<form id="company-freight" class="bd row">
      <label for="default-freight">เงินทดรองจ่ายรถบริษัท (บาท/ตู้)</label>
      <input class="in" id="default-freight" name="amount" inputmode="decimal" required value="${moneyInputText(companyDefault)}"${canManage ? '' : ' readonly'}>
      ${canManage ? '<button type="submit" class="btn sm">บันทึกค่าเริ่มต้น</button>' : ''}
    </form>` : ''}
    <form id="editor" class="bd" autocomplete="off" hidden></form>
    <div class="tbl-wrap"><table class="tbl"><thead id="head"></thead><tbody id="rows"></tbody></table></div>
  </section>`;

function open(k) {
  topic = k;
  editing = null;
  q = '';
  schedule?.destroy();
  schedule = null;
  const url = new URL(location.href);
  if (k === 'schedule') url.searchParams.delete('topic');
  else {
    url.searchParams.set('topic', k);
    url.searchParams.delete('view');
    url.searchParams.delete('date');
  }
  history.replaceState(null, '', url);
  for (const b of side.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.topic === k));
  if (k === 'schedule') {
    schedule = mountSchedule(panel, { user });
    return;
  }
  panel.innerHTML = tableCard(topicOf(k));
  render();
}

function render() {
  if (topic === 'schedule') return;
  const body = document.getElementById('rows');
  if (!body) return;
  const { head, rows } = TABLES[topic]();
  const s = q.trim().toLowerCase();
  const show = rows.filter((r) => !s || r.text.some((v) => String(v ?? '').toLowerCase().includes(s)));
  const act = '<button class="btn sm" type="button" data-act="edit">แก้ไข</button>';
  document.getElementById('head').innerHTML = `<tr>${head.map((h) => `<th>${h}</th>`).join('')}<th></th></tr>`;
  body.innerHTML = show.length
    ? show.map((r) => `<tr data-id="${r.id}" class="${r.off ? 'off' : ''}">${r.cells.map((c) => `<td>${c}</td>`).join('')}
        <td class="act">${canEdit ? act : ''}</td></tr>`).join('')
    : `<tr><td colspan="${head.length + 1}" class="empty">${s ? 'ไม่พบรายการที่ค้นหา' : 'ยังไม่มีรายการ'}</td></tr>`;
}

// ---------- ฟอร์มเพิ่ม / แก้ไข ----------
const field = (id, label, input) => `<div class="field"><label for="${id}">${label}</label>${input}</div>`;
const text = (id, name, label, value, extra = '') => field(id, label, `<input id="${id}" name="${name}" value="${esc(value ?? '')}"${extra}>`);
const activeBox = (row) => (row.id ? `<div class="field"><label class="row" style="gap: 6px; height: 36px"><input type="checkbox" name="active"${row.active ? ' checked' : ''}> ใช้งาน</label></div>` : '');
const option = (v, label, sel) => `<option value="${v}"${v === sel ? ' selected' : ''}>${esc(label)}</option>`;

function headOptions(cur, me) {
  return option('', '— ไม่ผูก —', cur || '') + data.heads.filter((h) => h.active || h.id === cur).map((h) => {
    const o = driverOfHead(h.id);
    return option(h.id, `${plate(h)} · ${o ? (o.id === me ? 'ผูกอยู่' : o.name) : 'ว่าง'}`, cur);
  }).join('');
}
function trailerOptions(cur, headId) {
  return option('', '— ไม่ผูก —', cur || '') + data.trailers.filter((t) => t.active || t.id === cur).map((t) => {
    const o = t.head_id ? driverOfHead(t.head_id) : null;
    const who = t.head_id === headId ? 'ผูกอยู่' : o ? o.name : t.head_id ? `ต่อกับ ${headById(t.head_id)?.plate}` : 'ว่าง';
    return option(t.id, `${plate(t)} · ${who}`, cur);
  }).join('');
}

function payFields(y) {
  if (!canSeePay) return '';
  const types = ['บุคคล', 'นิติบุคคล'];
  if (y.payee_type && !types.includes(y.payee_type)) types.push(y.payee_type);
  return field('f-ptype', 'ประเภทผู้รับเงิน', `<select id="f-ptype" name="payee_type">${option('', '— ไม่ระบุ —', y.payee_type || '')}${types.map((t) => option(t, t, y.payee_type)).join('')}</select>`)
    + PAY.slice(1).map(([k, label]) => text(`f-${k}`, k, label, y[k])).join('');
}

function partnerPlateFields(driver) {
  const [head, trailer] = partnerPlates(driver);
  return text('f-head-plate', 'head_plate', 'ทะเบียนหัวลาก', head.plate)
    + text('f-head-province', 'head_province', 'จังหวัดหัวลาก', head.province)
    + text('f-trailer-plate', 'trailer_plate', 'ทะเบียนหาง', trailer.plate)
    + text('f-trailer-province', 'trailer_province', 'จังหวัดหาง', trailer.province);
}

function companyFields(r) {
  const identity = text('f-name', 'name', 'ชื่อคนขับรถ', r.name, ' required') + text('f-phone', 'phone', 'โทรศัพท์', r.phone);
  const states = r.id ? Object.keys(EMPLOYMENT) : WORKING_EMPLOYMENT;
  const options = states.map((value) => option(value, EMPLOYMENT[value].label, r.employment || 'employed')).join('');
  const employee = identity + field('f-emp', 'สถานะ', `<select id="f-emp" name="employment">${options}</select>`);
  if (!r.id) return employee;
  return employee
    + field('f-head', 'ทะเบียนหัวลาก', `<select id="f-head" name="head_id"${WORKING_EMPLOYMENT.includes(r.employment) ? '' : ' disabled'}>${headOptions(r.head_id, r.id)}</select>`)
    + field('f-trail', 'ทะเบียนหาง', `<select id="f-trail" name="trailer_id"${r.head_id ? '' : ' disabled'}>${trailerOptions(trailerOfHead(r.head_id)?.id, r.head_id)}</select>`)
    + identityFields(data.identity[r.id] || {})
    + '<p class="hint muted">พักงานจะปลดหัวลากและหางให้คนอื่นใช้ ส่วนลาออกจะปลดหัวลากจากคนขับ หากเลือกหัวลากที่ผูกกับคนอื่น ระบบจะสลับหัวลากพร้อมหาง</p>';
}

function identityFields(x) {
  if (!canSeePay) return '';
  return text('f-nid', 'national_id', 'เลขประจำตัวประชาชน', x.national_id, ' inputmode="numeric" pattern="[0-9]{13}" maxlength="13" title="ตัวเลข 13 หลัก"')
    + field('f-idcard', 'สำเนาบัตรประชาชน', `<input id="f-idcard" name="id_card" type="file" accept="${ID_TYPES.join(',')}">`
      + (x.id_card ? `<small class="muted">มีไฟล์แล้ว · <button type="button" class="link" data-idcard="${esc(x.id_card.path)}">ดูสำเนาบัตร</button> · เลือกไฟล์ใหม่เพื่อแทน</small>` : '<small class="muted">ยังไม่มีไฟล์ · รูปหรือ PDF ไม่เกิน 10 MB</small>'));
}

// บันทึกเลขบัตร / สำเนาบัตร (เฉพาะที่เปลี่ยน) · ไฟล์ใหม่แทนไฟล์เดิม
async function saveIdentity(f, row) {
  if (!canSeePay || !f.national_id) return;
  const old = data.identity[row.id] || {};
  const nid = f.national_id.value.trim() || null;
  const file = f.id_card.files[0];
  if (!file && nid === (old.national_id || null)) return;
  let card = old.id_card || null;
  let path = null;
  if (file) {
    if (!ID_TYPES.includes(file.type) || file.size > 10485760) throw new Error('สำเนาบัตร: ใช้ไฟล์ JPG, PNG, WEBP หรือ PDF ขนาดไม่เกิน 10 MB');
    path = `${row.id}/${crypto.randomUUID()}`;
    check(await driverDocs.upload(path, file, { contentType: file.type }));
    card = { path, name: idCardName(file.name, file.type) };
  }
  const res = await sb.from('driver_identity').upsert({ driver_id: row.id, national_id: nid, id_card: card, updated_at: new Date().toISOString() });
  if (res.error) {
    if (path) await driverDocs.remove([path]);
    throw new Error('บันทึกข้อมูลคนขับแล้ว แต่บันทึกเลขบัตร/สำเนาบัตรไม่สำเร็จ: ' + res.error.message);
  }
  if (path && old.id_card) await driverDocs.remove([old.id_card.path]);
}

const FORMS = {
  drivers: companyFields,
  partners: (r) => text('f-name', 'name', 'ชื่อคนขับรถ', r.name, ' required')
    + partnerPlateFields(r)
    + text('f-phone', 'phone', 'โทรศัพท์', r.phone) + payFields(data.payees[r.id] || {}) + text('f-note', 'note', 'หมายเหตุ', r.note) + activeBox(r),
};

function showEditor(row) {
  editing = row;
  const f = document.getElementById('editor');
  f.innerHTML = `<div class="form-grid">${FORMS[topic](row)}<div class="actions"><button class="btn primary" type="submit">บันทึก</button>
    <button class="btn" type="button" id="cancel">ยกเลิก</button></div></div>`;
  f.hidden = false;
  f.querySelector('input, select')?.focus();
}

function closeEditor() {
  editing = null;
  const f = document.getElementById('editor');
  f.hidden = true;
  f.innerHTML = '';
}

const val = (f, n) => f[n].value.trim() || null;
const check = (r) => {
  if (r.error) throw r.error;
  return r;
};

async function saveDriver(f, row) {
  const identity = { p_name: val(f, 'name'), p_phone: val(f, 'phone') };
  const employment = f.employment.value;
  if (!row.id) return rpc('fleet_add_company_driver', { ...identity, p_employment: employment });
  const headId = WORKING_EMPLOYMENT.includes(employment) ? val(f, 'head_id') : null;
  await rpc('fleet_edit_company_driver', {
    p_id: row.id, ...identity, p_employment: employment,
    p_head: headId, p_trailer: headId ? val(f, 'trailer_id') : null,
  });
  await saveIdentity(f, row);
}

async function save(f) {
  if (!f.reportValidity()) return;
  const row = editing;
  const isNew = !row.id;
  if (topic === 'drivers') await saveDriver(f, row);
  else {
    const head = { plate: val(f, 'head_plate'), province: val(f, 'head_province') };
    const trailer = { plate: val(f, 'trailer_plate'), province: val(f, 'trailer_province') };
    if ((!head.plate && head.province) || (!trailer.plate && trailer.province)) {
      throw new Error('กรุณากรอกทะเบียนรถในช่องที่ระบุจังหวัด');
    }
    if (!head.plate && trailer.plate) throw new Error('กรุณากรอกทะเบียนหัวลาก');
    const rec = {
      name: val(f, 'name'), phone: val(f, 'phone'), note: val(f, 'note'),
      plate_text: [head, trailer].filter((vehicle) => vehicle.plate).map(plate).join(' - ') || null,
    };
    const pay = Object.fromEntries(PAY.map(([k]) => [k, val(f, k)]));
    const details = {
      p_name: rec.name, p_phone: rec.phone, p_note: rec.note, p_plates: rec.plate_text, p_payee: pay,
    };
    if (isNew) await rpc('fleet_add_partner_driver', details);
    else await rpc('fleet_edit_partner_driver', { p_id: row.id, p_active: f.active.checked, ...details });
  }
  toast(isNew ? 'เพิ่มแล้ว' : 'บันทึกแล้ว', 'ok');
  closeEditor();
  await load();
}

// ---------- เหตุการณ์ ----------
side.addEventListener('click', (e) => {
  const b = e.target.closest('[data-topic]');
  if (b && b.dataset.topic !== topic) open(b.dataset.topic);
});
panel.addEventListener('input', (e) => { if (e.target.id === 'q') { q = e.target.value; render(); } });
panel.addEventListener('change', (e) => {
  if (topic === 'schedule') return;
  const f = e.target.form;
  if (!f || f.id !== 'editor' || !f.head_id) return;
  if (e.target.name === 'head_id' || e.target.name === 'employment') {
    // หางเลือกได้เมื่อผูกหัวลากแล้ว · รายการหางตั้งต้นตามหัวที่เลือก
    f.head_id.disabled = !WORKING_EMPLOYMENT.includes(f.employment.value);
    const headId = f.head_id.disabled ? '' : f.head_id.value;
    f.trailer_id.disabled = !headId;
    f.trailer_id.innerHTML = trailerOptions(trailerOfHead(headId)?.id, headId);
  }
});
panel.addEventListener('submit', async (e) => {
  if (topic === 'schedule') return;
  e.preventDefault();
  const btn = e.target.querySelector('[type="submit"]');
  if (!btn || (e.target.id === 'company-freight' ? !canManage : !canEdit)) return;
  btn.disabled = true;
  try {
    if (e.target.id === 'company-freight') {
      const input = e.target.elements.amount;
      const parsed = parseBaht(input.value);
      if (!parsed.ok || parsed.amount == null) throw new Error(parsed.error || 'กรุณากรอกเงินทดรองจ่ายรถบริษัท');
      const result = check(await sb.from('company_freight_settings').update({ amount: parsed.amount }).eq('singleton', true).select('amount').single());
      companyDefault = result.data.amount;
      input.value = moneyInputText(companyDefault);
      toast('บันทึกเงินทดรองจ่ายรถบริษัทแล้ว', 'ok');
    } else await save(e.target);
  } catch (err) { toastError(err); }
  if (btn.isConnected) btn.disabled = false;
});
panel.addEventListener('click', (e) => {
  if (topic === 'schedule') return; // แท็บ 1 จัดการเหตุการณ์ของตัวเอง (driver-schedule.js)
  if (e.target.id === 'add' && canEdit) return showEditor({});
  const card = e.target.closest('[data-idcard]');
  if (card) {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    driverDocs.createSignedUrl(card.dataset.idcard, 300).then(({ data: signed, error }) => {
      if (error) throw error;
      if (tab) tab.location.replace(signed.signedUrl); else location.assign(signed.signedUrl);
    }).catch((err) => { tab?.close(); toastError(err); });
    return;
  }
  if (e.target.id === 'cancel') return closeEditor();
  const b = e.target.closest('button[data-act="edit"]');
  if (b) showEditor(data.drivers.find((x) => x.id === b.closest('tr').dataset.id));
});

// ---------- ดึงข้อมูลจาก Google Sheet (ชีตเป็นหลัก) ----------
// ลิงก์ชีตเก็บในเบราว์เซอร์ของผู้ใช้เท่านั้น (ชีตมีข้อมูลบัญชีธนาคาร ห้ามใส่ลิงก์ไว้ในโค้ดของเว็บ)
const SHEET_KEY = 'ttn.fleetSheetUrl';
const sync = document.getElementById('sync');
const syncForm = document.getElementById('sync-form');
const preview = document.getElementById('sync-preview');
const applyBtn = document.getElementById('sync-apply');
let sheet = null;
const key = (s) => String(s || '').replace(/\s/g, '');
const names = (list) => list.map((x) => esc(x.name)).join(', ');
const BLOCKING = /^(หัวลาก|หาง) /;

function resetSync() {
  sheet = null;
  preview.innerHTML = '';
  applyBtn.disabled = true;
  document.getElementById('sync-file').value = '';
}

function showPreview(s) {
  sheet = s;
  const inSheet = (list) => new Set(list.map((x) => key(x.name)));
  const comp = inSheet(s.company);
  const part = inSheet(s.partners);
  const newCompany = s.company.filter((x) => !company().some((d) => key(d.name) === key(x.name)));
  const resign = company().filter((d) => WORKING_EMPLOYMENT.includes(d.employment) && !comp.has(key(d.name)));
  const newPartners = s.partners.filter((x) => !partners().some((d) => key(d.name) === key(x.name)));
  const off = partners().filter((d) => d.active && !part.has(key(d.name)));
  const plates = (k) => new Set(s.company.map((x) => x[k]?.plate).filter(Boolean));
  const newPlates = [...plates('head')].filter((pl) => !data.heads.some((h) => h.plate === pl)).length
    + [...plates('trailer')].filter((pl) => !data.trailers.some((t) => t.plate === pl)).length;
  const short = (list) => (list.length <= 10 ? names(list) : `${names(list.slice(0, 10))} และอีก ${list.length - 10}`);
  const line = (n, text, unit, list) => (n ? `<li>${text} ${n} ${unit}${list ? `: ${short(list)}` : ''}</li>` : '');
  const blocking = s.problems.filter((p) => BLOCKING.test(p));
  preview.innerHTML = `
    <p><b>พบในชีต:</b> รถบริษัท ${s.company.length} คน · หัวลาก ${plates('head').size} · หาง ${plates('trailer').size} · รถร่วม ${s.partners.length} คัน</p>
    <ul style="margin: 6px 0 0; padding-left: 20px">
      ${line(newCompany.length, 'เพิ่ม พขร.', 'คน', newCompany)}
      ${line(resign.length, 'ลาออก (ไม่อยู่ในชีต)', 'คน', resign)}
      ${line(newPlates, 'เพิ่มทะเบียนหัว/หางใหม่', 'คัน')}
      ${line(newPartners.length, 'เพิ่มรถร่วม', 'คัน', newPartners)}
      ${line(off.length, 'ปิดใช้งานรถร่วม (ไม่อยู่ในชีต)', 'คัน', off)}
      <li class="muted">อัปเดตข้อมูลและผูกทะเบียนตามชีตสำหรับคนขับที่ตรงกัน ยกเว้นคนขับที่พักงาน</li>
    </ul>
    ${s.problems.length ? `<ul style="margin: 8px 0 0; padding-left: 20px">${s.problems.map((p) => `<li><span class="badge ${BLOCKING.test(p) ? 'err' : 'warn'}">${esc(p)}</span></li>`).join('')}</ul>` : ''}
    ${blocking.length ? '<p class="muted">แก้ในชีตให้หัว / หางหนึ่งคันอยู่กับ พขร. คนเดียว แล้วอ่านใหม่</p>' : ''}`;
  applyBtn.disabled = !s.company.length || !s.partners.length || blocking.length > 0;
}

async function readBook(buf) {
  preview.innerHTML = '<p class="muted">กำลังอ่านชีต…</p>';
  applyBtn.disabled = true;
  try {
    const XLSX = await import(XLSX_URL);
    await ready;   // เทียบกับข้อมูลในระบบ — ถ้ายังโหลดไม่เสร็จ สรุปจะบอกผิดว่าทุกคนเป็นคนใหม่
    showPreview(readFleetBook(XLSX, XLSX.read(buf, { type: 'array' })));
  } catch (e) {
    sheet = null;
    preview.innerHTML = `<p><span class="badge err">${esc(e.message)}</span></p>`;
  }
}

document.getElementById('sync-open').addEventListener('click', () => {
  resetSync();
  syncForm.url.value = localStorage.getItem(SHEET_KEY) || '';
  sync.hidden = false;
  sync.scrollIntoView({ block: 'nearest' });
});
document.getElementById('sync-close').addEventListener('click', () => { resetSync(); sync.hidden = true; });
syncForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const url = exportUrl(syncForm.url.value);
    localStorage.setItem(SHEET_KEY, syncForm.url.value.trim());
    preview.innerHTML = '<p class="muted">กำลังดาวน์โหลดชีต…</p>';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`ดาวน์โหลดชีตไม่ได้ (${res.status}) · ตรวจว่าชีตเปิดให้ทุกคนที่มีลิงก์ดูได้`);
    await readBook(await res.arrayBuffer());
  } catch (err) {
    preview.innerHTML = `<p><span class="badge err">${esc(err.message === 'Failed to fetch' ? 'ดาวน์โหลดชีตไม่ได้ · ตรวจว่าชีตเปิดให้ทุกคนที่มีลิงก์ดูได้' : err.message)}</span></p>`;
  }
});
document.getElementById('sync-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) await readBook(await f.arrayBuffer());
});
applyBtn.addEventListener('click', async () => {
  if (!sheet || !(await confirmDialog('ปรับข้อมูลรถในระบบให้ตรงกับชีต? คนขับ / รถที่ไม่อยู่ในชีตจะถูกปิดใช้งาน'))) return;
  applyBtn.disabled = true;
  try {
    const r = await rpc('fleet_sync', { p: { company: sheet.company, partners: sheet.partners } });
    toast(`นำเข้าแล้ว · พขร. เพิ่ม ${r.company_added} ลาออก ${r.company_resigned} · รถร่วม เพิ่ม ${r.partners_added} ปิดใช้งาน ${r.partners_off}`, 'ok');
    resetSync();
    sync.hidden = true;
    await load();
    open(topic);
  } catch (err) {
    toastError(err);
    applyBtn.disabled = false;
  }
});

// โหลดข้อมูลก่อนเปิดหัวข้อ ฟอร์มจะได้มีรายชื่อคนขับ / ทะเบียนครบ
const ready = load();
await ready;
open(topic);
