// ข้อมูลรถ (แบบ B-10): แท็บหัวข้อแนวนอน พขร. รถบริษัท · รถร่วม · วันไม่ว่าง
// Data - รถบริษัท = พขร. (หัวลาก + หาง ผูก/สลับในฟอร์ม พขร.) · Data - รถร่วม · วันไม่ว่าง = ตารางวัน (พขร. × 14 วัน) แสดงลา / ซ่อมรถ / อื่นๆ
// และวันที่มีงานในแพลน (วันรับตู้ + วันถัดไป ตาม lib/freeTrucks.js) + ฟอร์มเพิ่มด้านขวา + รายการด้านล่าง (ลบได้)
import { initPage, hasRole } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate, todayBkk, addDays } from '../lib/dates.js';
import { readFleetBook, exportUrl } from '../lib/fleetSheet.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';

const { user } = await initPage({ page: 'fleet-data' });
const canEdit = hasRole(user.role, 'admin', 'planner');
const canUnavail = hasRole(user.role, 'admin', 'planner', 'readiness');
// ข้อมูลผู้รับเงิน / บัญชีธนาคารของรถร่วม: เห็นเฉพาะ admin planner account (ฐานข้อมูลบังคับสิทธิ์ซ้ำ)
const canSeePay = hasRole(user.role, 'admin', 'planner', 'account');

const TOPICS = [
  { key: 'drivers', label: 'พขร. รถบริษัท', title: 'พขร. รถบริษัท', add: 'เพิ่ม พขร.',
    desc: 'Data - รถบริษัท · สถานะ เป็นพนักงาน / ลาออกแล้ว และหัวลาก + หางที่ผูกอยู่ · เลือกคันที่ผูกกับคนอื่นอยู่ = สลับกันให้อัตโนมัติ' },
  { key: 'partners', label: 'รถร่วม', title: 'รถร่วม', add: 'เพิ่มรถร่วม',
    desc: canSeePay ? 'Data - รถร่วม · คนขับ ทะเบียนรถร่วม (หัว - หาง) และผู้รับเงิน · ข้อมูลบัญชีเห็นเฉพาะแพลน บัญชี และผู้ดูแลระบบ' : 'Data - รถร่วม · คนขับและทะเบียนรถร่วม (หัว - หาง) ให้แพลนเลือกใช้' },
  { key: 'unavail', label: 'วันไม่ว่าง', title: 'วันไม่ว่าง', add: 'เพิ่มวันไม่ว่าง', desc: 'ลา · ซ่อมรถ · อื่นๆ ที่กำลังจะถึง · ใช้คำนวณรถว่างในหน้าแพลน' },
];
const topicOf = (k) => TOPICS.find((t) => t.key === k);
const editable = (k) => (k === 'unavail' ? canUnavail : canEdit);

const side = document.getElementById('side');
const panel = document.getElementById('panel');
const wanted = new URL(location.href).searchParams.get('topic');
let topic = topicOf(wanted) ? wanted : 'drivers';
let data = { drivers: [], heads: [], trailers: [], unavail: [], payees: {}, trips: [] };
let editing = null; // null = ปิดฟอร์ม · {} = เพิ่มใหม่ · แถว = แก้ไข
let q = '';

// ตารางวัน: 14 วันเริ่มวันนี้ เลื่อนทีละ 7 วัน (ไปข้างหน้าได้ 12 สัปดาห์ = ช่วงที่โหลดงานในแพลนไว้)
const DAYS = 14;
const AHEAD = 84;
const IN_PLAN = ['checked', 'sent'];   // งานที่อยู่ใน Transport plan (เหมือน plan.js)
let offset = 0;
let withPartners = false;
const KIND_CLASS = { ลา: 'lv', ซ่อมรถ: 'rp', อื่นๆ: 'ot' };
const DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const dayParts = (iso) => {
  const dt = new Date(`${iso}T00:00:00Z`);
  return { d: dt.getUTCDate(), m: MON[dt.getUTCMonth()], w: DOW[dt.getUTCDay()], sun: dt.getUTCDay() === 0 };
};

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
// คนขับที่ลงวันไม่ว่างได้ (เหมือนรายชื่อในฟอร์ม)
const workers = () => data.drivers.filter((d) => d.active && d.employment === 'employed');

async function load() {
  const today = todayBkk();
  const [d, h, t, u, y, j] = await Promise.all([
    sb.from('drivers').select('*').order('code'),
    sb.from('heads').select('*').order('plate'),
    sb.from('trailers').select('*').order('plate'),
    sb.from('driver_unavailability').select('*').gte('date_to', today).order('date_from'),
    canSeePay ? sb.from('partner_payees').select('*') : { data: [] },
    sb.from('jobs').select('driver_id, effective_date').eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null)
      .gte('effective_date', addDays(today, -1)).lte('effective_date', addDays(today, AHEAD + DAYS)).limit(5000),
  ]);
  const err = d.error || h.error || t.error || u.error || y.error || j.error;
  if (err) return toastError(err);
  data = { drivers: d.data, heads: h.data, trailers: t.data, unavail: u.data, payees: Object.fromEntries(y.data.map((x) => [x.driver_id, x])), trips: j.data };
  renderSide();
  render();
}

function renderSide() {
  const employed = company().filter((d) => d.employment === 'employed');
  const counts = {
    drivers: employed.length,
    partners: partners().filter((p) => p.active).length, unavail: data.unavail.length,
  };
  side.innerHTML = TOPICS.map((t) => `<button type="button" role="tab" data-topic="${t.key}" aria-selected="${t.key === topic}">${esc(t.label)}<span class="count">${counts[t.key]}</span></button>`).join('');
  const ready = employed.filter((d) => d.head_id && trailerOfHead(d.head_id)).length;
  const away = new Set(data.unavail.filter((u) => u.date_from <= todayBkk()).map((u) => u.driver_id)).size;
  document.getElementById('summary').textContent = `ชุดพร้อมวิ่ง (คน + หัว + หาง) ${ready} ชุด · รถร่วมใช้งาน ${counts.partners} คัน · ไม่ว่างวันนี้ ${away} คน`;
}

// ช่องผู้รับเงินของรถร่วม ตามชีต Data - รถร่วม
const PAY = [['payee_type', 'ประเภทผู้รับเงิน'], ['tax_name', 'ชื่อผู้เสียภาษี'], ['account_name', 'ชื่อบัญชี'], ['bank', 'บัญชีธนาคาร'], ['account_no', 'เลขที่บัญชี']];

// ---------- ตารางของแต่ละหัวข้อ: หัวตาราง + แถว {id, off, cells, text} ----------
const TABLES = {
  drivers: () => ({
    head: ['No.', 'ชื่อคนขับรถ', 'ทะเบียนรถ (หัว - หาง)', 'โทรศัพท์', 'สถานะ'],
    rows: company().map((d, i) => ({
      id: d.id, off: d.employment === 'resigned',
      cells: [`<span class="mono muted">${i + 1}</span>`, `<b>${esc(d.name)}</b>`, pair(d) ? `<span class="mono">${esc(pair(d))}</span>` : free,
        `<span class="mono nw">${esc(d.phone || '–')}</span>`, status(d.employment === 'employed', 'เป็นพนักงาน', 'ลาออกแล้ว')],
      text: [d.code, d.name, pair(d), d.phone],
    })),
  }),
  partners: () => ({
    head: ['รหัส', 'ชื่อคนขับรถ', 'ทะเบียนรถ (หัว - หาง)', 'โทรศัพท์', ...(canSeePay ? PAY.map(([, label]) => label) : []), 'หมายเหตุ', 'สถานะ'],
    rows: partners().map((p) => {
      const y = data.payees[p.id] || {};
      const pay = canSeePay ? PAY.map(([k]) => y[k]) : [];
      return {
        id: p.id, off: !p.active,
        cells: [`<span class="mono">${esc(p.code)}</span>`, `<b>${esc(p.name)}</b>`, `<span class="mono">${esc(p.plate_text || '–')}</span>`,
          `<span class="mono nw">${esc(p.phone || '–')}</span>`, ...pay.map((v, i) => (PAY[i][0] === 'account_no' ? `<span class="mono nw">${esc(v || '–')}</span>` : esc(v || '–'))),
          `<span class="muted">${esc(p.note || '')}</span>`, status(p.active, 'ใช้งาน', 'ปิดใช้งาน')],
        text: [p.code, p.name, p.plate_text, p.phone, p.note, ...pay],
      };
    }),
  }),
  unavail: () => {
    const byId = Object.fromEntries(data.drivers.map((d) => [d.id, d]));
    return {
      head: ['คนขับ', 'ตั้งแต่', 'ถึง', 'เหตุผล', 'หมายเหตุ'],
      rows: data.unavail.map((u) => {
        const d = byId[u.driver_id];
        return {
          id: u.id,
          cells: [`<span class="mono muted">${esc(d?.code || '')}</span> · <b>${esc(d?.name || '')}</b>`, `<span class="mono">${fmtDate(u.date_from)}</span>`,
            `<span class="mono">${fmtDate(u.date_to)}</span>`, `<span class="badge ${{ ลา: 'err', ซ่อมรถ: 'warn' }[u.reason] || ''}">${esc(u.reason)}</span>`, esc(u.note || '')],
          text: [d?.code, d?.name, u.reason, u.note],
        };
      }),
    };
  },
};

const tableCard = (t, k, list = false) => `
  <section class="card">
    <div class="hd">
      <div class="grow"><h2>${esc(list ? 'รายการวันไม่ว่าง' : t.title)}</h2><p class="muted">${esc(list ? 'ทุกรายการที่ยังไม่สิ้นสุด · ลบเมื่อยกเลิกวันลา / ซ่อมเสร็จก่อนกำหนด' : t.desc)}</p></div>
      <input class="in" type="search" id="q" aria-label="ค้นหาในหัวข้อนี้" placeholder="ค้นหา">
      ${list ? '' : `<button class="btn primary" type="button" id="add"${editable(k) ? '' : ' hidden'}>+ ${esc(t.add)}</button>`}
    </div>
    ${list ? '' : '<form id="editor" class="bd" autocomplete="off" hidden></form>'}
    <div class="tbl-wrap"><table class="tbl"><thead id="head"></thead><tbody id="rows"></tbody></table></div>
  </section>`;

function open(k) {
  topic = k;
  editing = null;
  q = '';
  const url = new URL(location.href);
  if (k === 'drivers') url.searchParams.delete('topic'); else url.searchParams.set('topic', k);
  history.replaceState(null, '', url);
  for (const b of side.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.topic === k));
  const t = topicOf(k);
  if (k !== 'unavail') {
    panel.innerHTML = tableCard(t, k);
    return render();
  }
  // วันไม่ว่าง: ตารางวัน + ฟอร์มเพิ่ม (ผู้ที่ลงวันไม่ว่างได้) + รายการ
  panel.innerHTML = `
    <div class="fd-split">
      <section class="card">
        <div class="hd">
          <div class="grow"><h2>${esc(t.title)}</h2><p class="muted">${esc(t.desc)} · กดช่องวันเพื่อกรอกฟอร์ม</p></div>
          <span class="fd-legend">
            <span><i class="x lv"></i>ลา</span><span><i class="x rp"></i>ซ่อมรถ</span><span><i class="x ot"></i>อื่นๆ</span><span><i class="x jb"></i>มีงานในแพลน</span>
          </span>
        </div>
        <div class="bd row" style="padding-top: 10px; padding-bottom: 10px; gap: 10px">
          <span class="fd-range" role="group" aria-label="ช่วงวันที่">
            <button class="btn sm" type="button" data-shift="-7" aria-label="ย้อน 7 วัน">‹</button>
            <button class="btn sm" type="button" data-shift="0">วันนี้</button>
            <button class="btn sm" type="button" data-shift="7" aria-label="ถัดไป 7 วัน">›</button>
          </span>
          <b id="range"></b>
          <span class="grow"></span>
          <label class="row" style="gap: 6px; font-size: 13px; cursor: pointer"><input type="checkbox" id="with-partners"${withPartners ? ' checked' : ''}> แสดงรถร่วมทั้งหมด</label>
        </div>
        <div class="tbl-wrap"><table class="dgrid" aria-label="ตารางวันไม่ว่างและงานในแพลนของ พขร."><thead id="g-head"></thead><tbody id="g-rows"></tbody></table></div>
      </section>
      ${canUnavail ? `<form id="editor" class="card fd-form" autocomplete="off" aria-labelledby="ed-h">${unavailForm()}</form>` : ''}
    </div>
    ${tableCard(t, k, true)}`;
  render();
}

// ตารางวัน: แถว = พขร. รถบริษัท (+ รถร่วมที่มีวันไม่ว่าง / งานในช่วงนี้ หรือทั้งหมดถ้าเลือก) · ช่อง = วัน
function renderGrid() {
  const gh = document.getElementById('g-head');
  if (!gh) return;
  const today = todayBkk();
  const start = addDays(today, offset);
  const days = Array.from({ length: DAYS }, (_, i) => addDays(start, i));
  const end = days[days.length - 1];
  const a = dayParts(start);
  const b = dayParts(end);
  document.getElementById('range').textContent = `${a.d} ${a.m} – ${b.d} ${b.m}`;
  for (const btn of panel.querySelectorAll('[data-shift]')) {
    const s = Number(btn.dataset.shift);
    btn.disabled = (s < 0 && offset === 0) || (s > 0 && offset + s > AHEAD) || (s === 0 && offset === 0);
  }
  const off = data.unavail.filter((u) => u.date_from <= end && u.date_to >= start);
  // งานหนึ่งเที่ยวใช้รถ 2 วัน: วันรับตู้ (เต็ม) และวันถัดไป (จาง)
  const trip = new Map();
  for (const x of data.trips) {
    const k1 = `${x.driver_id}|${x.effective_date}`;
    const k2 = `${x.driver_id}|${addDays(x.effective_date, 1)}`;
    trip.set(k1, { n: (trip.get(k1)?.n || 0) + 1, first: true });
    if (!trip.get(k2)?.first) trip.set(k2, { n: 0, first: false });
  }
  const busy = new Set([...off.map((u) => u.driver_id), ...data.trips.filter((x) => x.effective_date >= addDays(start, -1) && x.effective_date <= end).map((x) => x.driver_id)]);
  const comp = workers().filter((d) => d.kind === 'company');
  const part = data.drivers.filter((d) => d.kind === 'partner' && (withPartners ? d.active : busy.has(d.id)));
  gh.innerHTML = `<tr><th scope="col">พขร.</th>${days.map((iso) => {
    const p = dayParts(iso);
    return `<th scope="col" class="${iso === today ? 'today' : ''}${p.sun ? ' sun' : ''}" aria-label="${fmtDate(iso)}"><span class="mono">${p.d}</span><small>${iso === today ? 'วันนี้' : p.w}</small></th>`;
  }).join('')}</tr>`;
  const cell = (d, iso) => {
    const u = off.find((x) => x.driver_id === d.id && x.date_from <= iso && iso <= x.date_to);
    const t = trip.get(`${d.id}|${iso}`);
    const td = `data-day="${iso}" data-drv="${d.id}"${iso === today ? ' class="today"' : ''}`;
    if (u) {
      const tip = `${u.reason}${u.note ? ` · ${u.note}` : ''} (${fmtDate(u.date_from)}–${fmtDate(u.date_to)})${t ? ' · มีงานในแพลนวันนี้' : ''}`;
      return `<td ${td} title="${esc(tip)}"><i class="x ${KIND_CLASS[u.reason] || 'ot'}${t ? ' clash' : ''}"></i></td>`;
    }
    if (t) return `<td ${td} title="${t.first ? `รับตู้ ${t.n} ตู้` : 'วิ่งต่อจากวันรับตู้'}"><i class="x ${t.first ? 'jb' : 'jb2'}"></i></td>`;
    return `<td ${td}></td>`;
  };
  const line = (d) => `<tr><th scope="row" title="${esc(d.name)}"><small>${esc(d.code)}</small>${esc(d.name)}</th>${days.map((iso) => cell(d, iso)).join('')}</tr>`;
  const sep = (label) => `<tr class="sep"><th scope="rowgroup" colspan="${DAYS + 1}">${label}</th></tr>`;
  document.getElementById('g-rows').innerHTML = [
    ...(part.length ? [sep('รถบริษัท')] : []), ...comp.map(line),
    ...(part.length ? [sep('รถร่วม'), ...part.map(line)] : []),
  ].join('') || `<tr><td colspan="${DAYS + 1}" class="empty">ยังไม่มี พขร.</td></tr>`;
}

function render() {
  if (topic === 'unavail') renderGrid();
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

function payFields(y) {
  if (!canSeePay) return '';
  const types = ['บุคคล', 'นิติบุคคล'];
  if (y.payee_type && !types.includes(y.payee_type)) types.push(y.payee_type);
  return field('f-ptype', 'ประเภทผู้รับเงิน', `<select id="f-ptype" name="payee_type">${option('', '— ไม่ระบุ —', y.payee_type || '')}${types.map((t) => option(t, t, y.payee_type)).join('')}</select>`)
    + PAY.slice(1).map(([k, label]) => text(`f-${k}`, k, label, y[k])).join('');
}

// ฟอร์มวันไม่ว่าง (กล่องด้านขวาของตารางวัน แสดงตลอด)
function unavailForm(drv = '', day = todayBkk()) {
  const list = workers();
  return `<h2 id="ed-h">เพิ่มวันไม่ว่าง</h2>
    ${field('f-drv', 'พขร.', `<select id="f-drv" name="driver_id" required>${list.filter((d) => d.kind === 'company').map((d) => option(d.id, `${d.code} · ${d.name}`, drv)).join('')}
      ${list.some((d) => d.kind !== 'company') ? `<optgroup label="รถร่วม">${list.filter((d) => d.kind !== 'company').map((d) => option(d.id, `${d.code} · ${d.name}`, drv)).join('')}</optgroup>` : ''}</select>`)}
    <fieldset><legend>ประเภท</legend><div class="kind">
      ${['ลา', 'ซ่อมรถ', 'อื่นๆ'].map((k, i) => `<label><input type="radio" name="reason" value="${k}"${i === 0 ? ' checked' : ''}><span>${k}</span></label>`).join('')}
    </div></fieldset>
    <div class="two">${field('f-from', 'ตั้งแต่', `<input id="f-from" name="date_from" type="date" required value="${day}">`)}
      ${field('f-to', 'ถึง', `<input id="f-to" name="date_to" type="date" required value="${day}">`)}</div>
    ${text('f-note', 'note', 'หมายเหตุ', '', ' placeholder="ไม่บังคับ"')}
    <button class="btn orange" type="submit">บันทึก</button>
    <p class="hint">รถว่างในหน้าแพลนคำนวณใหม่ทันทีหลังบันทึก</p>`;
}

const FORMS = {
  drivers: (r) => text('f-name', 'name', 'ชื่อคนขับรถ', r.name, ' required')
    + text('f-phone', 'phone', 'โทรศัพท์', r.phone)
    + field('f-emp', 'สถานะ', `<select id="f-emp" name="employment">${option('employed', 'เป็นพนักงาน', r.employment || 'employed')}${option('resigned', 'ลาออกแล้ว', r.employment)}</select>`)
    + field('f-head', 'หัวลาก', `<select id="f-head" name="head_id">${headOptions(r.head_id, r.id)}</select>`)
    + field('f-trail', 'หางกึ่งพ่วง', `<select id="f-trail" name="trailer_id"${r.head_id ? '' : ' disabled'}>${trailerOptions(trailerOfHead(r.head_id)?.id, r.head_id)}</select>`)
    + '<p class="hint muted">ลาออกแล้ว = ปลดหัวลากให้คนอื่นใช้ต่อ · หางผูกกับหัวลาก ถ้าสลับหัว หางจะตามหัวไปด้วย</p>',
  partners: (r) => text('f-name', 'name', 'ชื่อคนขับรถ', r.name, ' required')
    + text('f-plate', 'plate_text', 'ทะเบียนรถ (หัว - หาง)', r.plate_text, ' placeholder="70-0000 กรุงเทพฯ - 70-0001"')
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
const nextCode = (prefix) => {
  const nums = data.drivers.filter((d) => new RegExp(`^${prefix}\\d+$`).test(d.code)).map((d) => Number(d.code.slice(1)));
  return `${prefix}${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0')}`;
};
const check = (r) => {
  if (r.error) throw r.error;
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
  if (topic === 'unavail') {
    // ฟอร์มวันไม่ว่างเปิดค้างไว้: บันทึกแล้วล้างหมายเหตุ เก็บ พขร. / วันที่ไว้ลงต่อได้
    if (f.date_to.value < f.date_from.value) throw new Error('วันสิ้นสุดต้องไม่ก่อนวันเริ่ม');
    check(await sb.from('driver_unavailability').insert({
      driver_id: f.driver_id.value, date_from: f.date_from.value, date_to: f.date_to.value, reason: f.reason.value, note: val(f, 'note'),
    }));
    toast('เพิ่มแล้ว', 'ok');
    f.note.value = '';
    await load();
    return;
  }
  const row = editing;
  const isNew = !row.id;
  if (topic === 'drivers') await saveDriver(f, row);
  else {
    const rec = { name: val(f, 'name'), plate_text: val(f, 'plate_text'), phone: val(f, 'phone'), note: val(f, 'note') };
    let id = row.id;
    if (isNew) id = check(await sb.from('drivers').insert({ ...rec, code: nextCode('P'), kind: 'partner' }).select('id').single()).data.id;
    else check(await sb.from('drivers').update({ ...rec, active: f.active.checked }).eq('id', id));
    if (canEdit && canSeePay) {
      const pay = Object.fromEntries(PAY.map(([k]) => [k, val(f, k)]));
      check(Object.values(pay).some(Boolean) ? await sb.from('partner_payees').upsert({ driver_id: id, ...pay, updated_at: new Date().toISOString() })
        : await sb.from('partner_payees').delete().eq('driver_id', id));
    }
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
  if (e.target.id === 'with-partners') { withPartners = e.target.checked; return renderGrid(); }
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
  try { await save(e.target); } catch (err) { toastError(err); }
  if (btn.isConnected) btn.disabled = false;
});
panel.addEventListener('click', async (e) => {
  if (e.target.id === 'add') return showEditor({});
  if (e.target.id === 'cancel') return closeEditor();
  const sh = e.target.closest('[data-shift]');
  if (sh) {
    const s = Number(sh.dataset.shift);
    offset = s === 0 ? 0 : Math.min(AHEAD, Math.max(0, offset + s));
    return renderGrid();
  }
  // กดช่องวันในตาราง → กรอก พขร. และวันนั้นในฟอร์ม
  const td = e.target.closest('td[data-day]');
  if (td) {
    const f = document.getElementById('editor');
    if (!f || topic !== 'unavail') return;
    f.driver_id.value = td.dataset.drv;
    f.date_from.value = td.dataset.day;
    f.date_to.value = td.dataset.day;
    f.reason.value = 'ลา';
    return f.note.focus();
  }
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.closest('tr').dataset.id;
  if (b.dataset.act === 'edit') {
    return showEditor(data.drivers.find((x) => x.id === id));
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
