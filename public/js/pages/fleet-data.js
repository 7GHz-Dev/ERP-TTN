// ข้อมูลรถ: เมนูหัวข้อทางซ้ายแบบเดียวกับหน้าตั้งค่า
// Data - รถบริษัท = พขร. · หัวลาก · หางกึ่งพ่วง (ผูก/สลับกันได้) · Data - รถร่วม · วันไม่ว่าง
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate, todayBkk } from '../lib/dates.js';
import { readFleetBook, exportUrl } from '../lib/fleetSheet.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';

const { user } = await initPage({ page: 'fleet-data' });
const canEdit = ['admin', 'planner'].includes(user.role);
const canUnavail = ['admin', 'planner', 'readiness'].includes(user.role);

const TOPICS = [
  { grp: 'Data - รถบริษัท' },
  { key: 'drivers', label: 'พขร.', title: 'พขร. รถบริษัท', add: 'เพิ่ม พขร.',
    desc: 'สถานะ เป็นพนักงาน / ลาออกแล้ว และหัวลาก + หางที่ผูกอยู่ · เลือกคันที่ผูกกับคนอื่นอยู่ = สลับกันให้อัตโนมัติ' },
  { key: 'heads', label: 'หัวลาก', title: 'รถหัวลาก', add: 'เพิ่มหัวลาก', desc: 'ทะเบียนหัวลากของบริษัท · ผูกกับ พขร. ที่หัวข้อ พขร.' },
  { key: 'trailers', label: 'หางกึ่งพ่วง', title: 'หางกึ่งพ่วง', add: 'เพิ่มหาง', desc: 'ทะเบียนหางของบริษัท · ผูกกับหัวลากที่หัวข้อ พขร.' },
  { grp: 'Data - รถร่วม' },
  { key: 'partners', label: 'รถร่วม', title: 'รถร่วม', add: 'เพิ่มรถร่วม', desc: 'คนขับและทะเบียนรถร่วม (หัว - หาง) ให้แพลนเลือกใช้' },
  { grp: 'ตารางงาน' },
  { key: 'unavail', label: 'วันไม่ว่าง', title: 'วันไม่ว่าง', add: 'เพิ่มวันไม่ว่าง', desc: 'ลา · ซ่อมรถ · อื่นๆ ที่กำลังจะถึง · ใช้คำนวณรถว่างในหน้าแพลน' },
];
const topicOf = (k) => TOPICS.find((t) => t.key === k);
const editable = (k) => (k === 'unavail' ? canUnavail : canEdit);

const side = document.getElementById('side');
const panel = document.getElementById('panel');
const wanted = new URL(location.href).searchParams.get('topic');
let topic = topicOf(wanted) ? wanted : 'drivers';
let data = { drivers: [], heads: [], trailers: [], unavail: [] };
let editing = null; // null = ปิดฟอร์ม · {} = เพิ่มใหม่ · แถว = แก้ไข
let q = '';

// ---------- ข้อมูลและความสัมพันธ์ ----------
const company = () => data.drivers.filter((d) => d.kind === 'company');
const partners = () => data.drivers.filter((d) => d.kind === 'partner');
const driverOfHead = (hid) => hid && company().find((d) => d.head_id === hid);
const trailerOfHead = (hid) => hid && data.trailers.find((t) => t.head_id === hid);
const headById = (id) => data.heads.find((h) => h.id === id);
const plate = (x) => (x ? `${x.plate} ${x.province || ''}`.trim() : '');
const pair = (d) => [plate(headById(d.head_id)), plate(trailerOfHead(d.head_id))].filter(Boolean).join(' - ');
const status = (on, yes, no) => (on ? `<span class="badge ok">${yes}</span>` : `<span class="badge">${no}</span>`);
const free = '<span class="badge warn">ว่าง</span>';

async function load() {
  const [d, h, t, u] = await Promise.all([
    sb.from('drivers').select('*').order('code'),
    sb.from('heads').select('*').order('plate'),
    sb.from('trailers').select('*').order('plate'),
    sb.from('driver_unavailability').select('*').gte('date_to', todayBkk()).order('date_from'),
  ]);
  const err = d.error || h.error || t.error || u.error;
  if (err) return toastError(err);
  data = { drivers: d.data, heads: h.data, trailers: t.data, unavail: u.data };
  renderSide();
  render();
}

function renderSide() {
  const employed = company().filter((d) => d.employment === 'employed');
  const counts = {
    drivers: employed.length, heads: data.heads.length, trailers: data.trailers.length,
    partners: partners().filter((p) => p.active).length, unavail: data.unavail.length,
  };
  side.innerHTML = TOPICS.map((t) => (t.grp ? `<div class="grp" role="presentation">${esc(t.grp)}</div>`
    : `<button type="button" role="tab" data-topic="${t.key}" aria-selected="${t.key === topic}">${esc(t.label)}<small>${counts[t.key]}</small></button>`)).join('');
  const ready = employed.filter((d) => d.head_id && trailerOfHead(d.head_id)).length;
  document.getElementById('summary').textContent = `ชุดพร้อมวิ่ง (คน + หัว + หาง) ${ready} ชุด · รถร่วมใช้งาน ${counts.partners} คัน`;
}

// ---------- ตารางของแต่ละหัวข้อ: หัวตาราง + แถว {id, off, cells, text} ----------
const TABLES = {
  drivers: () => ({
    head: ['No.', 'ชื่อคนขับรถ', 'ทะเบียนรถ (หัว - หาง)', 'โทรศัพท์', 'สถานะ'],
    rows: company().map((d, i) => ({
      id: d.id, off: d.employment === 'resigned',
      cells: [i + 1, `<b>${esc(d.name)}</b>`, pair(d) ? esc(pair(d)) : free, esc(d.phone || '–'),
        status(d.employment === 'employed', 'เป็นพนักงาน', 'ลาออกแล้ว')],
      text: [d.code, d.name, pair(d), d.phone],
    })),
  }),
  heads: () => ({
    head: ['ทะเบียน', 'จังหวัด', 'พขร.', 'ต่อกับหาง', 'สถานะ'],
    rows: data.heads.map((h) => {
      const d = driverOfHead(h.id);
      const t = trailerOfHead(h.id);
      return {
        id: h.id, off: !h.active,
        cells: [`<b>${esc(h.plate)}</b>`, esc(h.province || ''), d ? esc(d.name) : free, esc(plate(t) || '–'), status(h.active, 'ใช้งาน', 'ปิดใช้งาน')],
        text: [h.plate, h.province, d?.name, plate(t)],
      };
    }),
  }),
  trailers: () => ({
    head: ['ทะเบียน', 'จังหวัด', 'พขร.', 'ต่อกับหัว', 'สถานะ'],
    rows: data.trailers.map((t) => {
      const d = driverOfHead(t.head_id);
      const h = headById(t.head_id);
      return {
        id: t.id, off: !t.active,
        cells: [`<b>${esc(t.plate)}</b>`, esc(t.province || ''), d ? esc(d.name) : free, esc(plate(h) || '–'), status(t.active, 'ใช้งาน', 'ปิดใช้งาน')],
        text: [t.plate, t.province, d?.name, plate(h)],
      };
    }),
  }),
  partners: () => ({
    head: ['รหัส', 'ชื่อคนขับรถ', 'ทะเบียนรถ (หัว - หาง)', 'โทรศัพท์', 'หมายเหตุ', 'สถานะ'],
    rows: partners().map((p) => ({
      id: p.id, off: !p.active,
      cells: [esc(p.code), `<b>${esc(p.name)}</b>`, esc(p.plate_text || '–'), esc(p.phone || '–'), `<span class="muted">${esc(p.note || '')}</span>`,
        status(p.active, 'ใช้งาน', 'ปิดใช้งาน')],
      text: [p.code, p.name, p.plate_text, p.phone, p.note],
    })),
  }),
  unavail: () => {
    const byId = Object.fromEntries(data.drivers.map((d) => [d.id, d]));
    return {
      head: ['คนขับ', 'ตั้งแต่', 'ถึง', 'เหตุผล', 'หมายเหตุ'],
      rows: data.unavail.map((u) => {
        const d = byId[u.driver_id];
        return {
          id: u.id,
          cells: [`${esc(d?.code || '')} · <b>${esc(d?.name || '')}</b>`, fmtDate(u.date_from), fmtDate(u.date_to),
            `<span class="badge warn">${esc(u.reason)}</span>`, esc(u.note || '')],
          text: [d?.code, d?.name, u.reason, u.note],
        };
      }),
    };
  },
};

function open(k) {
  topic = k;
  editing = null;
  q = '';
  const url = new URL(location.href);
  if (k === 'drivers') url.searchParams.delete('topic'); else url.searchParams.set('topic', k);
  history.replaceState(null, '', url);
  for (const b of side.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.topic === k));
  const t = topicOf(k);
  panel.innerHTML = `
    <div class="hd">
      <div class="grow"><h2>${esc(t.title)}</h2><p class="muted">${esc(t.desc)}</p></div>
      <input class="in" type="search" id="q" aria-label="ค้นหาในหัวข้อนี้" placeholder="ค้นหา">
      <button class="btn primary" type="button" id="add"${editable(k) ? '' : ' hidden'}>+ ${esc(t.add)}</button>
    </div>
    <form id="editor" class="bd" autocomplete="off" hidden></form>
    <div class="tbl-wrap"><table class="tbl"><thead id="head"></thead><tbody id="rows"></tbody></table></div>`;
  render();
}

function render() {
  const body = document.getElementById('rows');
  if (!body) return;
  const { head, rows } = TABLES[topic]();
  const s = q.trim().toLowerCase();
  const show = rows.filter((r) => !s || r.text.some((v) => String(v ?? '').toLowerCase().includes(s)));
  const can = editable(topic);
  const act = topic === 'unavail' ? '<button class="btn sm danger" type="button" data-act="delete">ลบ</button>'
    : '<button class="btn sm" type="button" data-act="edit">แก้ไข</button>';
  document.getElementById('head').innerHTML = `<tr>${head.map((h) => `<th>${h}</th>`).join('')}<th></th></tr>`;
  body.innerHTML = show.length
    ? show.map((r) => `<tr data-id="${r.id}" class="${r.off ? 'off' : ''}">${r.cells.map((c) => `<td>${c}</td>`).join('')}
        <td class="act">${can ? act : ''}</td></tr>`).join('')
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

const FORMS = {
  drivers: (r) => text('f-name', 'name', 'ชื่อคนขับรถ', r.name, ' required')
    + text('f-phone', 'phone', 'โทรศัพท์', r.phone)
    + field('f-emp', 'สถานะ', `<select id="f-emp" name="employment">${option('employed', 'เป็นพนักงาน', r.employment || 'employed')}${option('resigned', 'ลาออกแล้ว', r.employment)}</select>`)
    + field('f-head', 'หัวลาก', `<select id="f-head" name="head_id">${headOptions(r.head_id, r.id)}</select>`)
    + field('f-trail', 'หางกึ่งพ่วง', `<select id="f-trail" name="trailer_id"${r.head_id ? '' : ' disabled'}>${trailerOptions(trailerOfHead(r.head_id)?.id, r.head_id)}</select>`)
    + '<p class="hint muted">ลาออกแล้ว = ปลดหัวลากให้คนอื่นใช้ต่อ · หางผูกกับหัวลาก ถ้าสลับหัว หางจะตามหัวไปด้วย</p>',
  heads: (r) => text('f-plate', 'plate', 'ทะเบียน', r.plate, ' required') + text('f-prov', 'province', 'จังหวัด', r.province) + activeBox(r),
  trailers: (r) => text('f-plate', 'plate', 'ทะเบียน', r.plate, ' required') + text('f-prov', 'province', 'จังหวัด', r.province) + activeBox(r),
  partners: (r) => text('f-name', 'name', 'ชื่อคนขับรถ', r.name, ' required')
    + text('f-plate', 'plate_text', 'ทะเบียนรถ (หัว - หาง)', r.plate_text, ' placeholder="70-0000 กรุงเทพฯ - 70-0001"')
    + text('f-phone', 'phone', 'โทรศัพท์', r.phone) + text('f-note', 'note', 'หมายเหตุ', r.note) + activeBox(r),
  unavail: () => field('f-drv', 'คนขับ', `<select id="f-drv" name="driver_id" required>${data.drivers.filter((d) => d.active && d.employment === 'employed')
    .map((d) => option(d.id, `${d.code} · ${d.name}`)).join('')}</select>`)
    + field('f-from', 'ตั้งแต่', `<input id="f-from" name="date_from" type="date" required value="${todayBkk()}">`)
    + field('f-to', 'ถึง', `<input id="f-to" name="date_to" type="date" required value="${todayBkk()}">`)
    + field('f-reason', 'เหตุผล', '<select id="f-reason" name="reason"><option>ลา</option><option>ซ่อมรถ</option><option>อื่นๆ</option></select>')
    + text('f-note', 'note', 'หมายเหตุ', ''),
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
const nextCode = (prefix) => {
  const nums = data.drivers.filter((d) => new RegExp(`^${prefix}\\d+$`).test(d.code)).map((d) => Number(d.code.slice(1)));
  return `${prefix}${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0')}`;
};
const check = (r) => {
  if (r.error) throw /duplicate/i.test(r.error.message) ? new Error('มีทะเบียนนี้อยู่แล้ว') : r.error;
  return r;
};

async function saveDriver(f, row) {
  const resign = f.employment.value === 'resigned';
  const headId = resign ? null : f.head_id.value || null;
  const rec = { name: val(f, 'name'), phone: val(f, 'phone'), employment: f.employment.value };
  let id = row.id;
  if (id) check(await sb.from('drivers').update(rec).eq('id', id));
  else id = check(await sb.from('drivers').insert({ ...rec, code: nextCode('C'), kind: 'company' }).select('id').single()).data.id;
  if (headId !== (row.head_id || null)) await rpc('fleet_set_head', { p_driver: id, p_head: headId });
  if (headId && !f.trailer_id.disabled) {
    const want = f.trailer_id.value || null;
    if (want !== (trailerOfHead(headId)?.id || null)) await rpc('fleet_set_trailer', { p_head: headId, p_trailer: want });
  }
}

async function save(f) {
  if (!f.reportValidity()) return;
  const row = editing;
  const isNew = !row.id;
  const upsert = async (table, rec) => check(isNew ? await sb.from(table).insert(rec) : await sb.from(table).update(rec).eq('id', row.id));
  if (topic === 'drivers') await saveDriver(f, row);
  else if (topic === 'heads' || topic === 'trailers') {
    await upsert(topic, { plate: val(f, 'plate'), province: val(f, 'province'), ...(isNew ? {} : { active: f.active.checked }) });
  } else if (topic === 'partners') {
    const rec = { name: val(f, 'name'), plate_text: val(f, 'plate_text'), phone: val(f, 'phone'), note: val(f, 'note') };
    await upsert('drivers', isNew ? { ...rec, code: nextCode('P'), kind: 'partner' } : { ...rec, active: f.active.checked });
  } else {
    if (f.date_to.value < f.date_from.value) throw new Error('วันสิ้นสุดต้องไม่ก่อนวันเริ่ม');
    await upsert('driver_unavailability', {
      driver_id: f.driver_id.value, date_from: f.date_from.value, date_to: f.date_to.value, reason: f.reason.value, note: val(f, 'note'),
    });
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
  const f = e.target.form;
  if (!f || f.id !== 'editor') return;
  if (e.target.name === 'head_id' || e.target.name === 'employment') {
    // หางเลือกได้เมื่อผูกหัวลากแล้ว · รายการหางตั้งต้นตามหัวที่เลือก
    const headId = f.employment.value === 'resigned' ? '' : f.head_id.value;
    f.trailer_id.disabled = !headId;
    f.trailer_id.innerHTML = trailerOptions(trailerOfHead(headId)?.id, headId);
  }
  if (e.target.name === 'date_from' && f.date_to.value < f.date_from.value) f.date_to.value = f.date_from.value;
});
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
  const id = b.closest('tr').dataset.id;
  if (b.dataset.act === 'edit') {
    const list = topic === 'heads' ? data.heads : topic === 'trailers' ? data.trailers : data.drivers;
    return showEditor(list.find((x) => x.id === id));
  }
  if (!(await confirmDialog('ลบวันไม่ว่างนี้?'))) return;
  const { error } = await sb.from('driver_unavailability').delete().eq('id', id);
  if (error) return toastError(error);
  toast('ลบแล้ว', 'ok');
  await load();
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
  const resign = company().filter((d) => d.employment === 'employed' && !comp.has(key(d.name)));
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
      <li class="muted">ข้อมูลคนขับที่ตรงกันจะอัปเดตเป็นค่าในชีต และผูก พขร. + หัว + หาง ตามชีต</li>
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
await load();
open(topic);
