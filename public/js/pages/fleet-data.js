// ข้อมูลรถบริษัท: พขร. · หัวลาก · หาง (ผูก/สลับ) · รถร่วม · วันไม่ว่าง
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate, todayBkk } from '../lib/dates.js';

const { user } = await initPage({ page: 'fleet-data' });
const canEdit = ['admin', 'planner'].includes(user.role);
const canUnavail = ['admin', 'planner', 'readiness'].includes(user.role);
const dis = canEdit ? '' : ' disabled';

let drivers = [];
let heads = [];
let trailers = [];

async function load() {
  const [d, h, t] = await Promise.all([
    sb.from('drivers').select('*').order('code'),
    sb.from('heads').select('*').order('plate'),
    sb.from('trailers').select('*').order('plate'),
  ]);
  const err = d.error || h.error || t.error;
  if (err) return toastError(err);
  drivers = d.data; heads = h.data; trailers = t.data;
  render();
  await loadUnavail();
}

function render() {
  const company = drivers.filter((d) => d.kind === 'company');
  const partners = drivers.filter((d) => d.kind === 'partner');
  const driverOfHead = (hid) => company.find((d) => d.head_id === hid);
  const trailerOfHead = (hid) => trailers.find((t) => t.head_id === hid);
  const headById = Object.fromEntries(heads.map((h) => [h.id, h]));
  const plate = (x) => (x ? `${x.plate} ${x.province || ''}`.trim() : '–');

  const headOpts = (cur) => heads.map((h) => {
    const o = driverOfHead(h.id);
    return `<option value="${h.id}"${h.id === cur ? ' selected' : ''}>${esc(plate(h))} · ${esc(o ? o.name : 'ว่าง')}</option>`;
  }).join('');
  const trailOpts = (cur) => trailers.map((t) => {
    const o = t.head_id ? driverOfHead(t.head_id) : null;
    return `<option value="${t.id}"${t.id === cur ? ' selected' : ''}>${esc(plate(t))} · ${esc(o ? o.name : 'ว่าง')}</option>`;
  }).join('');

  document.getElementById('drivers').innerHTML = company.map((d, i) => {
    const out = d.employment === 'resigned';
    const tr = d.head_id ? trailerOfHead(d.head_id) : null;
    return `<tr data-id="${d.id}" class="${out ? 'off' : ''}">
      <td>${i + 1}</td>
      <td><span class="badge navy">รถบริษัทฯ</span></td>
      <td><b>${esc(d.name)}</b></td>
      <td>${esc(d.phone || '–')}</td>
      <td><button type="button" class="btn sm" data-act="toggle"${dis} style="${out ? '' : 'background: var(--ok-bg); color: var(--ok); border-color: #A7F3D0'}">${out ? 'ลาออกแล้ว' : 'เป็นพนักงาน'}</button></td>
      <td style="background: #F8FBFF"><select class="in" data-act="head" aria-label="หัวลากของ ${esc(d.name)}"${dis}><option value="">— ไม่ผูก —</option>${headOpts(d.head_id)}</select></td>
      <td style="background: #F8FBFF"><select class="in" data-act="trail" aria-label="หางของ ${esc(d.name)}"${canEdit && d.head_id ? '' : ' disabled'}><option value="">— ไม่ผูก —</option>${trailOpts(tr?.id)}</select></td>
    </tr>`;
  }).join('');

  const who = (d) => (d ? esc(d.name) : '<span class="badge warn">ว่าง</span>');
  document.getElementById('heads').innerHTML = heads.map((h) => {
    const d = driverOfHead(h.id);
    return `<tr><td><b>${esc(h.plate)}</b></td><td class="muted">${esc(h.province || '')}</td><td>${who(d)}</td><td>${esc(plate(trailerOfHead(h.id)))}</td></tr>`;
  }).join('');
  document.getElementById('trails').innerHTML = trailers.map((t) => {
    const d = t.head_id ? driverOfHead(t.head_id) : null;
    return `<tr><td><b>${esc(t.plate)}</b></td><td class="muted">${esc(t.province || '')}</td><td>${who(d)}</td><td>${esc(plate(headById[t.head_id]))}</td></tr>`;
  }).join('');

  document.getElementById('partners').innerHTML = partners.map((p) => `
    <tr data-id="${p.id}" class="${p.active ? '' : 'off'}">
      <td>${esc(p.code)}</td>
      <td><input class="in" data-f="name" value="${esc(p.name)}" aria-label="ชื่อ ${esc(p.code)}"${dis}></td>
      <td><input class="in" data-f="plate_text" value="${esc(p.plate_text)}" aria-label="ทะเบียน ${esc(p.code)}"${dis}></td>
      <td><input class="in" data-f="phone" value="${esc(p.phone)}" aria-label="โทร ${esc(p.code)}"${dis}></td>
      <td><label class="row" style="gap: 6px"><input type="checkbox" data-f="active"${p.active ? ' checked' : ''}${dis}> ใช้งาน</label></td>
      <td>${canEdit ? '<button class="btn sm" data-act="save-partner">บันทึก</button>' : ''}</td>
    </tr>`).join('');

  const active = company.filter((d) => d.employment === 'employed').length;
  const complete = company.filter((d) => d.employment === 'employed' && d.head_id && trailerOfHead(d.head_id)).length;
  const card = (label, value, sub, color) => `<div class="card" style="padding: 12px 14px; display: flex; flex-direction: column; gap: 2px">
    <span class="muted" style="font-size: 12px">${label}</span><span style="font-size: 24px; font-weight: 700; color: ${color}">${value}</span>
    <span class="muted" style="font-size: 12px">${sub}</span></div>`;
  document.getElementById('summary').innerHTML = [
    card('พขร. รถบริษัท', `${company.length} คน`, `เป็นพนักงาน ${active} · ลาออก ${company.length - active}`, '#0F172A'),
    card('หัวลาก', `${heads.length} คัน`, `ว่าง ${heads.filter((h) => !driverOfHead(h.id)).length}`, '#1E3A8A'),
    card('หางกึ่งพ่วง', `${trailers.length} คัน`, `ว่าง ${trailers.filter((t) => !t.head_id).length}`, '#1E3A8A'),
    card('ชุดพร้อมวิ่ง (คน + หัว + หาง)', `${complete} ชุด`, `รถร่วม ${partners.filter((p) => p.active).length} คัน`, '#047857'),
  ].join('');

  document.getElementById('unav-driver').innerHTML = drivers.filter((d) => d.active && d.employment === 'employed')
    .map((d) => `<option value="${d.id}">${esc(d.code)} · ${esc(d.name)}</option>`).join('');
}

async function act(fn, okMsg = 'บันทึกแล้ว') {
  try {
    await fn();
    toast(okMsg, 'ok');
  } catch (e) {
    toastError(e);
  }
  await load();
}

document.getElementById('drivers').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act="toggle"]');
  if (!b || !canEdit) return;
  const d = drivers.find((x) => x.id === b.closest('tr').dataset.id);
  const resign = d.employment === 'employed';
  act(async () => {
    // ลาออก = ปลดหัวลากออกให้คนอื่นใช้ต่อ
    if (resign && d.head_id) await rpc('fleet_set_head', { p_driver: d.id, p_head: null });
    const { error } = await sb.from('drivers').update({ employment: resign ? 'resigned' : 'employed' }).eq('id', d.id);
    if (error) throw error;
  });
});

document.getElementById('drivers').addEventListener('change', (e) => {
  const s = e.target.closest('select[data-act]');
  if (!s || !canEdit) return;
  const d = drivers.find((x) => x.id === s.closest('tr').dataset.id);
  const v = s.value || null;
  if (s.dataset.act === 'head') act(() => rpc('fleet_set_head', { p_driver: d.id, p_head: v }));
  else act(() => rpc('fleet_set_trailer', { p_head: d.head_id, p_trailer: v }));
});

document.getElementById('partners').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act="save-partner"]');
  if (!b) return;
  const tr = b.closest('tr');
  const v = (f) => tr.querySelector(`[data-f="${f}"]`);
  act(async () => {
    const { error } = await sb.from('drivers').update({
      name: v('name').value.trim(), plate_text: v('plate_text').value.trim() || null, phone: v('phone').value.trim() || null,
      active: v('active').checked,
    }).eq('id', tr.dataset.id);
    if (error) throw error;
  });
});

document.getElementById('partner-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  if (!f.reportValidity()) return;
  const nums = drivers.filter((d) => /^P\d+$/.test(d.code)).map((d) => Number(d.code.slice(1)));
  const code = `P${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0')}`;
  act(async () => {
    const { error } = await sb.from('drivers').insert({
      code, kind: 'partner', name: f.name.value.trim(), plate_text: f.plate_text.value.trim() || null, phone: f.phone.value.trim() || null,
    });
    if (error) throw error;
    f.reset();
  }, `เพิ่มรถร่วม ${code} แล้ว`);
});

// ---------- วันไม่ว่าง ----------
async function loadUnavail() {
  const { data, error } = await sb.from('driver_unavailability').select('*').gte('date_to', todayBkk()).order('date_from');
  if (error) return toastError(error);
  const byId = Object.fromEntries(drivers.map((d) => [d.id, d]));
  document.getElementById('unavail').innerHTML = data.length ? data.map((u) => `
    <tr data-id="${u.id}">
      <td>${esc(byId[u.driver_id]?.code || '')} · <b>${esc(byId[u.driver_id]?.name || '')}</b></td>
      <td>${fmtDate(u.date_from)}</td><td>${fmtDate(u.date_to)}</td>
      <td><span class="badge warn">${esc(u.reason)}</span></td><td>${esc(u.note || '')}</td>
      <td>${canUnavail ? '<button class="btn sm danger" data-act="del">ลบ</button>' : ''}</td>
    </tr>`).join('') : '<tr><td colspan="6" class="muted">ไม่มีวันไม่ว่างที่กำลังจะถึง</td></tr>';
}

const uf = document.getElementById('unavail-form');
uf.date_from.value = todayBkk();
uf.date_to.value = todayBkk();
uf.date_from.addEventListener('change', () => { if (uf.date_to.value < uf.date_from.value) uf.date_to.value = uf.date_from.value; });
uf.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!uf.reportValidity()) return;
  if (uf.date_to.value < uf.date_from.value) return toastError(new Error('วันสิ้นสุดต้องไม่ก่อนวันเริ่ม'));
  const { error } = await sb.from('driver_unavailability').insert({
    driver_id: uf.driver_id.value, date_from: uf.date_from.value, date_to: uf.date_to.value,
    reason: uf.reason.value, note: uf.note.value.trim() || null,
  });
  if (error) return toastError(error);
  uf.note.value = '';
  toast('บันทึกวันไม่ว่างแล้ว', 'ok');
  loadUnavail();
});

document.getElementById('unavail').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act="del"]');
  if (!b || !(await confirmDialog('ลบวันไม่ว่างนี้?'))) return;
  const { error } = await sb.from('driver_unavailability').delete().eq('id', b.closest('tr').dataset.id);
  if (error) return toastError(error);
  loadUnavail();
});

await load();
