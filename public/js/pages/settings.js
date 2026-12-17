// ตั้งค่า (แบบ B-12): แท็บหัวข้อแนวนอนพร้อมจำนวน · ทุกหัวข้อใช้รูปแบบเดียวกัน (ค้นหา + เพิ่ม → ฟอร์มเดียว → ตาราง + แก้ไข/ลบ)
// หัวข้อผู้ใช้มีกล่อง "บทบาทแก้อะไรได้บ้าง" ด้านขวา (PERMS)
// ผู้ใช้จัดการผ่าน /api/users · หัวข้ออื่นคือรายการตั้งต้น (lookups)
import { initPage, ROLE_LABEL } from '../shell.js';
import { sb, api } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';

const { user: me } = await initPage({ page: 'settings' });

const TOPICS = [
  { key: 'users', label: 'ผู้ใช้', desc: 'ผู้ที่เข้าระบบได้และบทบาทของแต่ละคน', add: 'เพิ่มผู้ใช้' },
  { key: 'customer', label: 'ลูกค้า', desc: 'รายชื่อลูกค้าที่ให้ Sale เลือก และใช้จับคู่ชื่อลูกค้าจาก KOLA' },
  { key: 'place', label: 'สถานที่', desc: 'ต้นทาง / ปลายทาง · รหัสใช้จับคู่ปลายทางจาก KOLA (เช่น MSFZ)', code: true },
  { key: 'service_type', label: 'Service Type', desc: 'ประเภทบริการของงาน' },
  { key: 'description', label: 'Description', desc: 'ประเภทสินค้า' },
  { key: 'shipping_line', label: 'สายเรือ', desc: 'ตัวเลือกช่วยกรอกสายเรือ' },
  { key: 'revenue_type', label: 'หัวข้อรายได้', desc: 'หัวข้อรายการในร่างใบแจ้งหนี้และรูปแบบรายได้' },
  { key: 'unit', label: 'หน่วย (Unit)', desc: 'หน่วยของรายการราคาในร่างใบแจ้งหนี้ เช่น ตู้ · BL' },
];
const topicOf = (k) => TOPICS.find((t) => t.key === k);
// สิทธิ์แก้ไขของแต่ละบทบาทต่อหน้า — ต้องตรงกับที่แต่ละหน้าตรวจ: — = เปิดไม่ได้ (lib/roles.js PAGE_ROLES) · Sale = lib/desk.js canEditDesk · บัญชี = sale-invoices.js (acc)
// แพลน = plan.js (กฎบทบาท = lib/roles.js hasRole) · จัดการ พขร. = fleet-data.js / driver-schedule.js (canEdit) · รายได้ = revenue.js · ตั้งค่า = admin เท่านั้น
const PAGES = ['Sale', 'บัญชี', 'แพลน', 'พขร.', 'รายได้', 'ตั้งค่า'];
const PERMS = {
  admin: ['แก้', 'แก้', 'แก้', 'แก้', 'แก้', 'แก้'],
  sale_kola: ['แก้¹', '—', 'ดู', '—', 'แก้', '—'],
  sale: ['แก้¹', '—', 'ดู', '—', 'แก้', '—'],
  account: ['ดู', 'แก้', 'ดู', 'ดู²', 'แก้', '—'],
  manager: ['ดู', 'ดู', 'แก้⁴', 'แก้', 'ดู', '—'],
  planner: ['—', '—', 'แก้', 'แก้⁵', '—', '—'],
  readiness: ['—', '—', 'น้ำหนัก³', 'แก้', '—', '—'],
};
const permBox = (role) => `
  <h2 id="perm-h">บทบาทแก้อะไรได้บ้าง</h2>
  <p><span class="e">แก้</span> = แก้ได้ · ดู = ดูอย่างเดียว · — = เปิดหน้านั้นไม่ได้ (ไม่มีในเมนู)</p>
  <table class="perm">
    <thead><tr><th scope="col">บทบาท</th>${PAGES.map((p) => `<th scope="col">${p}</th>`).join('')}</tr></thead>
    <tbody>${Object.entries(PERMS).map(([r, list]) => `<tr${r === role ? ' class="me"' : ''}><th scope="row">${esc(ROLE_LABEL[r])}</th>
      ${list.map((v) => `<td${v.startsWith('แก้') ? ' class="e"' : ''}>${v}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>
  <p>¹ Sale KOLA แก้ได้เฉพาะฝั่ง KOLA · Sale งานทั่วไปแก้ได้เฉพาะฝั่งงานทั่วไป</p>
  <p>² บัญชีเห็นข้อมูลผู้รับเงินและบัญชีธนาคารของรถร่วม (แก้ไม่ได้)</p>
  <p>³ Fleet Officer กรอกน้ำหนักจริงในหน้าแพลน (Senior Fleet แก้น้ำหนักจริงได้ด้วย) · เมนูจัดการ พขร. แก้ได้ทั้งหมด (ตั้งสถานะ พขร. ส่งยืนยันให้ Senior อัปเดตสถานะตู้ ข้อมูล พขร. / รถร่วม)</p>
  <p>⁴ Fleet Manager ทำได้ทุกอย่างของ Senior Fleet และ Fleet Officer</p>
  <p>⁵ Senior Fleet แก้ข้อมูล พขร. บริษัท และเพิ่มหรือแก้รถร่วมพร้อมบัญชีรับเงินได้</p>`;
const roleOpts = (sel) => Object.entries(ROLE_LABEL).map(([v, l]) => `<option value="${v}"${v === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');

const side = document.getElementById('side');
const panel = document.getElementById('panel');
const wanted = new URL(location.href).searchParams.get('topic');
let topic = topicOf(wanted) ? wanted : 'users';
let rows = [];
let editing = null; // null = ปิดฟอร์ม · {} = เพิ่มใหม่ · row = แก้ไข
let q = '';

const aside = document.getElementById('aside');
let counts = {};

// แท็บหัวข้อพร้อมจำนวนรายการ (ผู้ใช้ = จำนวนบัญชี · หัวข้ออื่น = จำนวนรายการตั้งต้น)
async function loadCounts() {
  const [p, l] = await Promise.all([sb.from('profiles').select('id'), sb.from('lookups').select('kind')]);
  counts = { users: (p.data || []).length };
  for (const r of l.data || []) counts[r.kind] = (counts[r.kind] || 0) + 1;
  side.innerHTML = TOPICS.map((t) => `<button type="button" role="tab" data-topic="${t.key}" aria-selected="${t.key === topic}">${esc(t.label)}<span class="count">${counts[t.key] || 0}</span></button>`).join('');
}

async function open(k) {
  topic = k;
  editing = null;
  q = '';
  const url = new URL(location.href);
  if (k === 'users') url.searchParams.delete('topic'); else url.searchParams.set('topic', k);
  history.replaceState(null, '', url);
  for (const b of side.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.topic === k));
  const t = topicOf(k);
  aside.hidden = k !== 'users';
  aside.innerHTML = k === 'users' ? permBox(me.role) : '';
  panel.innerHTML = `
    <div class="hd">
      <div class="grow"><h2>${esc(t.label)}</h2><p class="muted">${esc(t.desc)}</p></div>
      <input class="in" type="search" id="q" aria-label="ค้นหาในหัวข้อนี้" placeholder="ค้นหา">
      <button class="btn orange" type="button" id="add">+ ${esc(t.add || `เพิ่ม ${t.label}`)}</button>
    </div>
    <form id="editor" class="bd" autocomplete="off" hidden></form>
    <div class="tbl-wrap"><table class="tbl"><thead id="head"></thead><tbody id="rows"></tbody></table></div>`;
  await load();
}

async function load() {
  const r = topic === 'users'
    ? await sb.from('profiles').select('id, username, display_name, role, active').order('username')
    : await sb.from('lookups').select('*').eq('kind', topic).order('sort').order('label');
  if (r.error) return toastError(r.error);
  rows = r.data;
  if (counts[topic] !== rows.length) {   // เพิ่ม / ลบแล้ว จำนวนบนแท็บเปลี่ยนตาม
    counts[topic] = rows.length;
    const c = side.querySelector(`[data-topic="${topic}"] .count`);
    if (c) c.textContent = rows.length;
  }
  render();
}

function render() {
  const t = topicOf(topic);
  const s = q.trim().toLowerCase();
  const show = rows.filter((x) => !s || Object.values(x).some((v) => String(v ?? '').toLowerCase().includes(s)));
  const head = document.getElementById('head');
  const body = document.getElementById('rows');
  if (topic === 'users') {
    head.innerHTML = '<tr><th>ชื่อผู้ใช้</th><th>ชื่อที่แสดง</th><th>บทบาท</th><th>สถานะ</th><th></th></tr>';
    body.innerHTML = show.map((u) => `<tr data-id="${u.id}" class="${u.active ? '' : 'off'}">
      <td><b class="mono">${esc(u.username)}</b>${u.id === me.id ? ' <span class="badge info">คุณ</span>' : ''}</td>
      <td>${esc(u.display_name)}</td><td>${esc(ROLE_LABEL[u.role] || u.role)}</td>
      <td>${u.active ? '<span class="badge ok">ใช้งาน</span>' : '<span class="badge">ปิดใช้งาน</span>'}</td>
      <td class="act"><button class="btn sm" type="button" data-act="edit">แก้ไข</button>
        <button class="btn sm" type="button" data-act="reset">ตั้งรหัสใหม่</button>
        <button class="btn sm" type="button" data-act="${u.active ? 'disable' : 'enable'}">${u.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</button>
        <button class="btn sm danger" type="button" data-act="delete">ลบ</button></td></tr>`).join('');
  } else {
    head.innerHTML = `<tr>${t.code ? '<th>รหัส</th>' : ''}<th>ชื่อ</th><th>รายละเอียด</th><th>สถานะ</th><th></th></tr>`;
    body.innerHTML = show.map((l) => `<tr data-id="${l.id}" class="${l.active ? '' : 'off'}">
      ${t.code ? `<td><b class="mono">${esc(l.code || '–')}</b></td>` : ''}<td>${esc(l.label)}</td><td class="muted">${esc(l.detail || '')}</td>
      <td>${l.active ? '<span class="badge ok">ใช้งาน</span>' : '<span class="badge">ไม่ใช้</span>'}</td>
      <td class="act"><button class="btn sm" type="button" data-act="edit">แก้ไข</button>
        <button class="btn sm danger" type="button" data-act="delete">ลบ</button></td></tr>`).join('');
  }
  if (!show.length) body.innerHTML = `<tr><td colspan="5" class="empty">${s ? 'ไม่พบรายการที่ค้นหา' : 'ยังไม่มีรายการ'}</td></tr>`;
}

function showEditor(row) {
  editing = row;
  const f = document.getElementById('editor');
  const t = topicOf(topic);
  const isNew = !row.id;
  const field = (id, label, input) => `<div class="field"><label for="${id}">${label}</label>${input}</div>`;
  let fields;
  if (topic === 'users') {
    fields = field('f-username', 'ชื่อผู้ใช้', `<input id="f-username" name="username" required pattern="[a-z0-9._\\-]{2,32}" autocapitalize="none" spellcheck="false"
        value="${esc(row.username || '')}"${isNew ? '' : ' disabled'}>`)
      + field('f-name', 'ชื่อที่แสดง', `<input id="f-name" name="display_name" required value="${esc(row.display_name || '')}">`)
      + field('f-role', 'บทบาท', `<select id="f-role" name="role">${roleOpts(row.role || 'sale')}</select>`)
      + (isNew ? field('f-pw', 'รหัสผ่าน', '<input id="f-pw" name="password" type="password" minlength="8" autocomplete="new-password" required>') : '');
  } else {
    fields = (t.code ? field('f-code', 'รหัส', `<input id="f-code" name="code" value="${esc(row.code || '')}">`) : '')
      + field('f-label', 'ชื่อ', `<input id="f-label" name="label" required value="${esc(row.label || '')}">`)
      + field('f-detail', 'รายละเอียด', `<input id="f-detail" name="detail" value="${esc(row.detail || '')}">`)
      + field('f-sort', 'ลำดับ', `<input id="f-sort" name="sort" type="number" value="${row.sort ?? rows.length + 1}">`)
      + (isNew ? '' : `<div class="field"><label class="row" style="gap: 6px; height: 36px"><input type="checkbox" name="active"${row.active ? ' checked' : ''}> ใช้งาน</label></div>`);
  }
  f.innerHTML = `<div class="form-grid">${fields}<div class="actions"><button class="btn primary" type="submit">บันทึก</button>
    <button class="btn" type="button" id="cancel">ยกเลิก</button></div></div>`;
  f.hidden = false;
  f.querySelector('input:not([disabled]), select')?.focus();
}

function closeEditor() {
  editing = null;
  const f = document.getElementById('editor');
  f.hidden = true;
  f.innerHTML = '';
}

async function save(f) {
  if (!f.reportValidity()) return;
  const isNew = !editing.id;
  if (topic === 'users') {
    await api('users', isNew
      ? { action: 'create', username: f.username.value.trim().toLowerCase(), display_name: f.display_name.value.trim(), role: f.role.value, password: f.password.value }
      : { action: 'update', id: editing.id, display_name: f.display_name.value.trim(), role: f.role.value });
  } else {
    const rec = {
      code: topicOf(topic).code ? f.code.value.trim().toUpperCase() || null : null,
      label: f.label.value.trim(), detail: f.detail.value.trim() || null, sort: Number(f.sort.value) || 0,
    };
    const r = isNew ? await sb.from('lookups').insert({ kind: topic, ...rec })
      : await sb.from('lookups').update({ ...rec, active: f.active.checked }).eq('id', editing.id);
    if (r.error) throw /duplicate/i.test(r.error.message) ? new Error('มีชื่อนี้อยู่แล้ว') : r.error;
  }
  toast(isNew ? 'เพิ่มแล้ว' : 'บันทึกแล้ว', 'ok');
  closeEditor();
  await load();
}

async function rowAction(act, row) {
  const name = row.username || row.label;
  if (act === 'edit') return showEditor(row);
  if (topic !== 'users') {
    if (!(await confirmDialog(`ลบ "${name}"? งานเดิมที่ใช้ชื่อนี้จะยังเก็บข้อความไว้`))) return;
    const { error } = await sb.from('lookups').delete().eq('id', row.id);
    if (error) throw error;
    toast('ลบแล้ว', 'ok');
    return load();
  }
  const body = { action: act, id: row.id };
  if (act === 'reset') {
    const pw = window.prompt(`รหัสผ่านใหม่ของ ${name} (อย่างน้อย 8 ตัว)`);
    if (!pw) return;
    body.password = pw;
  } else if (act === 'disable' && !(await confirmDialog(`ปิดใช้งาน ${name}? ผู้ใช้จะเข้าระบบและแก้ข้อมูลไม่ได้ทันที`))) return;
  else if (act === 'delete' && !(await confirmDialog(`ลบผู้ใช้ ${name} ถาวร?`))) return;
  await api('users', body);
  toast('บันทึกแล้ว', 'ok');
  await load();
}

side.addEventListener('click', (e) => {
  const b = e.target.closest('[data-topic]');
  if (b && b.dataset.topic !== topic) open(b.dataset.topic);
});
panel.addEventListener('input', (e) => { if (e.target.id === 'q') { q = e.target.value; render(); } });
panel.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('[type="submit"]');
  btn.disabled = true;
  try { await save(e.target); } catch (err) { toastError(err); btn.disabled = false; }
});
panel.addEventListener('click', async (e) => {
  if (e.target.id === 'add') return showEditor({});
  if (e.target.id === 'cancel') return closeEditor();
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const row = rows.find((x) => x.id === b.closest('tr').dataset.id);
  b.disabled = true;
  try { await rowAction(b.dataset.act, row); } catch (err) { toastError(err); }
  b.disabled = false;
});

await loadCounts();
await open(topic);
