// ตั้งค่า: ผู้ใช้ (ผ่าน /api/users) + ตัวเลือก (lookups)
import { initPage, ROLE_LABEL } from '../shell.js';
import { sb, api } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';

const { user: me } = await initPage({ page: 'settings', roles: ['admin'] });

// ---------- ผู้ใช้ ----------
const roleOpts = Object.entries(ROLE_LABEL).map(([v, l]) => `<option value="${v}">${esc(l)} (${v})</option>`).join('');
document.getElementById('role-select').innerHTML = roleOpts;
const usersBody = document.getElementById('users');

async function loadUsers() {
  const { data, error } = await sb.from('profiles').select('id, username, display_name, role, active').order('username');
  if (error) return toastError(error);
  usersBody.innerHTML = data.map((u) => `
    <tr data-id="${u.id}" class="${u.active ? '' : 'off'}">
      <td><b>${esc(u.username)}</b>${u.id === me.id ? ' <span class="badge info">คุณ</span>' : ''}</td>
      <td><input class="in" data-f="display_name" value="${esc(u.display_name)}" aria-label="ชื่อที่แสดงของ ${esc(u.username)}"></td>
      <td><select class="in" data-f="role" aria-label="บทบาทของ ${esc(u.username)}">${roleOpts.replace(`value="${u.role}"`, `value="${u.role}" selected`)}</select></td>
      <td>${u.active ? '<span class="badge ok">ใช้งาน</span>' : '<span class="badge">ปิดใช้งาน</span>'}</td>
      <td class="row" style="flex-wrap: nowrap">
        <button class="btn sm" data-act="update">บันทึก</button>
        <button class="btn sm" data-act="reset">ตั้งรหัสใหม่</button>
        <button class="btn sm" data-act="${u.active ? 'disable' : 'enable'}">${u.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</button>
        <button class="btn sm danger" data-act="delete">ลบ</button>
      </td>
    </tr>`).join('');
}

usersBody.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const tr = b.closest('tr');
  const id = tr.dataset.id;
  const name = tr.querySelector('b').textContent;
  const act = b.dataset.act;
  const body = { action: act, id };
  if (act === 'update') {
    body.display_name = tr.querySelector('[data-f="display_name"]').value;
    body.role = tr.querySelector('[data-f="role"]').value;
  } else if (act === 'reset') {
    const pw = window.prompt(`รหัสผ่านใหม่ของ ${name} (อย่างน้อย 8 ตัว)`);
    if (!pw) return;
    body.password = pw;
  } else if (act === 'disable' && !(await confirmDialog(`ปิดใช้งาน ${name}? ผู้ใช้จะเข้าระบบและแก้ข้อมูลไม่ได้ทันที`))) return;
  else if (act === 'delete' && !(await confirmDialog(`ลบผู้ใช้ ${name} ถาวร?`))) return;
  b.disabled = true;
  try {
    await api('users', body);
    toast('บันทึกแล้ว', 'ok');
    await loadUsers();
  } catch (err) {
    toastError(err);
    b.disabled = false;
  }
});

document.getElementById('user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  if (!f.reportValidity()) return;
  const btn = f.querySelector('button');
  btn.disabled = true;
  try {
    await api('users', {
      action: 'create', username: f.username.value.trim().toLowerCase(), display_name: f.display_name.value.trim(),
      role: f.role.value, password: f.password.value,
    });
    f.reset();
    toast('เพิ่มผู้ใช้แล้ว', 'ok');
    await loadUsers();
  } catch (err) {
    toastError(err);
  } finally {
    btn.disabled = false;
  }
});

// ---------- ตัวเลือก ----------
const KINDS = [
  ['service_type', 'Service Type'], ['description', 'Description'], ['place', 'สถานที่ (ต้นทาง/ปลายทาง)'],
  ['customer', 'ลูกค้า'], ['shipping_line', 'สายเรือ'], ['revenue_type', 'หัวข้อรายได้'],
];
let kind = 'service_type';
const tabs = document.getElementById('lk-tabs');
tabs.innerHTML = KINDS.map(([k, l]) => `<button type="button" role="tab" data-kind="${k}" aria-selected="${k === kind}">${esc(l)}</button>`).join('');
const lkBody = document.getElementById('lookups');
const lkForm = document.getElementById('lookup-form');

async function loadLookups() {
  const usesCode = kind === 'place';
  document.getElementById('code-field').hidden = !usesCode;
  document.querySelector('.code-col').hidden = !usesCode;
  const { data, error } = await sb.from('lookups').select('*').eq('kind', kind).order('sort').order('label');
  if (error) return toastError(error);
  lkBody.innerHTML = data.map((l) => `
    <tr data-id="${l.id}" class="${l.active ? '' : 'off'}">
      <td><input class="in" style="width: 60px" type="number" data-f="sort" value="${l.sort}" aria-label="ลำดับ"></td>
      <td ${usesCode ? '' : 'hidden'}><input class="in" style="width: 100px" data-f="code" value="${esc(l.code)}" aria-label="รหัส"></td>
      <td><input class="in" data-f="label" value="${esc(l.label)}" aria-label="ชื่อ"><span hidden>${esc(l.label)}</span></td>
      <td><input class="in" data-f="detail" value="${esc(l.detail)}" aria-label="รายละเอียด"></td>
      <td><label class="row" style="gap: 6px"><input type="checkbox" data-f="active" ${l.active ? 'checked' : ''}> ใช้งาน</label></td>
      <td class="row" style="flex-wrap: nowrap">
        <button class="btn sm" data-act="save">บันทึก</button>
        <button class="btn sm danger" data-act="delete">ลบ</button>
      </td>
    </tr>`).join('');
}

tabs.addEventListener('click', (e) => {
  const b = e.target.closest('[role="tab"]');
  if (!b) return;
  kind = b.dataset.kind;
  for (const t of tabs.children) t.setAttribute('aria-selected', String(t === b));
  loadLookups();
});

lkForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!lkForm.reportValidity()) return;
  const sort = (Number(lkBody.querySelectorAll('tr').length) || 0) + 1;
  const { error } = await sb.from('lookups').insert({
    kind, code: kind === 'place' ? lkForm.code.value.trim().toUpperCase() || null : null,
    label: lkForm.label.value.trim(), detail: lkForm.detail.value.trim() || null, sort,
  });
  if (error) return toastError(/duplicate/i.test(error.message) ? new Error('มีชื่อนี้อยู่แล้ว') : error);
  lkForm.reset();
  toast('เพิ่มแล้ว', 'ok');
  loadLookups();
});

lkBody.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const tr = b.closest('tr');
  const v = (f) => tr.querySelector(`[data-f="${f}"]`);
  if (b.dataset.act === 'delete') {
    if (!(await confirmDialog(`ลบ "${v('label').value}"? งานเดิมที่ใช้ชื่อนี้จะยังเก็บข้อความไว้`))) return;
    const { error } = await sb.from('lookups').delete().eq('id', tr.dataset.id);
    if (error) return toastError(error);
  } else {
    const { error } = await sb.from('lookups').update({
      sort: Number(v('sort').value) || 0, code: kind === 'place' ? v('code').value.trim().toUpperCase() || null : null,
      label: v('label').value.trim(), detail: v('detail').value.trim() || null, active: v('active').checked,
    }).eq('id', tr.dataset.id);
    if (error) return toastError(error);
    toast('บันทึกแล้ว', 'ok');
  }
  loadLookups();
});

await Promise.all([loadUsers(), loadLookups()]);
