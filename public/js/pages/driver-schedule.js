// จัดการ พขร. › แท็บ 1 ตารางงาน พขร. บริษัท (docs/superpowers/specs/2026-12-14-driver-management-design.md)
// มุมมอง "ตารางสถานะ": ตาราง 10 วัน (พขร. × วัน) แต่ละช่องบอกสถานะเป็นข้อความ
//   กดช่องแล้ว pop-up ข้างช่อง: Fleet Officer ตั้ง รอยืนยัน / ว่างงาน / ลางาน / ซ่อมรถ (ช่วงหลายวันได้) → กด "ยืนยัน" ใต้คอลัมน์วันนั้น ส่งให้ Senior Fleet
//   วันที่ยืนยันแล้วแก้ตรงไม่ได้: "ขอแก้ไข" → Senior / Manager อนุมัติที่การแจ้งเตือนสีแดง (js/driver-requests.js) แล้วสถานะเปลี่ยนทันที
//   ยืนยันแล้ว คนว่าง (อัตโนมัติ / ว่างงาน) ขึ้น "พร้อมรับงาน" และเป็นรถบริษัทกลุ่มเดียวที่แพลนวันนั้นเลือกได้ · ตั้ง "รอยืนยัน" = ยังไม่พร้อม แม้ยืนยันแล้ว
//   มีงาน / ไม่ว่าง คำนวณสดจากแพลนที่ Senior บันทึก (lib/driverDay.js) เปลี่ยนไม่ได้
//   ตู้ตกค้าง: พขร. ตามตู้ไปวันใหม่เอง (2026122401) — ช่องวันใหม่ขึ้น "มีงาน" พร้อมป้าย ตกค้าง · วันเดิมคำนวณใหม่จากแพลน
//   วันหยุด (วันอาทิตย์ + ที่ตั้งเองปุ่ม "ตั้งค่าวันหยุด" · js/holidays.js): ช่องทึบ "วันหยุด" ตั้งสถานะ / ยืนยันไม่ได้ (ถ้ามีงาน / ลา ในวันนั้นยังแสดงตามจริง)
//   Senior จัด พขร. ในแพลนวัน D แล้ว วัน D+1 ขึ้น "ไม่ว่าง" ทันที (ไม่ต้องรอยืนยันแพลน) · วันที่ผ่านมาแล้วอ่านอย่างเดียว
// มุมมอง "สถานะงานวันนี้": อัปเดตสถานะตู้ 6 แบบ + รูปหน้างาน (บังคับ) · ประวัติทุกครั้ง
// Senior Fleet และ Fleet Officer แก้ตารางงานได้ · ทุกจออัปเดตเองเมื่อมีการเปลี่ยนแปลง (Realtime)
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, confirmDialog } from '../ui.js';
import { addDays, fmtDate, todayBkk, isHoliday } from '../lib/dates.js';
import { loadHolidays, openHolidays, watchHolidays } from '../holidays.js';
import { WORKING_EMPLOYMENT } from '../lib/freeTrucks.js';
import { dayState, DAY_STATUS, JOB_STEPS, nextJobStep, JOB_ASK, isFinal, hasNote, noteMissing, shownStatus as shown } from '../lib/driverDay.js';
import { shrinkPhoto } from '../lib/photo.js';
import { platesOf } from '../lib/planText.js';
import { carryText } from '../lib/jobs.js';
import { hasRole } from '../lib/roles.js';

const IN_PLAN = ['checked', 'sent'];   // ตู้ที่อยู่ใน Transport plan (เหมือน plan.js)
const DAYS = 10;
const MAX_RANGE = 31;                  // ตั้งสถานะต่อเนื่องได้ไม่เกิน 31 วันต่อครั้ง
const DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const parts = (iso) => {
  const dt = new Date(`${iso}T00:00:00Z`);
  return { d: dt.getUTCDate(), m: MON[dt.getUTCMonth()], w: DOW[dt.getUTCDay()], y: dt.getUTCFullYear() + 543 };
};
const longDate = (iso) => { const p = parts(iso); return `${p.w} ${p.d} ${p.m} ${p.y}`; };
let holidays = new Map();                 // วันที่ต่างจากปกติ (โหลดใหม่ทุกครั้งที่โหลดตาราง)
const isOff = (iso) => isHoliday(iso, holidays);
const offName = (iso) => holidays.get(iso)?.name || 'วันอาทิตย์';
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const hhmm = (ts) => new Date(ts).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
const ddmm = (iso) => fmtDate(iso).slice(0, 5);


// ข้อความ + สีของช่องในตาราง / ป้ายใน pop-up
const OFF_LOOK = { ลางาน: { cls: 'lv', badge: 'purple' }, ซ่อมรถ: { cls: 'rp', badge: 'warn' }, อื่นๆ: { cls: 'ot', badge: '' } };
function look(s, iso, today) {
  if (s.kind === 'job') {
    const carried = [...new Set(s.jobs.map(carryText).filter(Boolean))].join(', ');
    return { cls: carried ? 'jb co' : 'jb', badge: 'info', text: carried ? 'มีงาน · ตกค้าง' : 'มีงาน',
      why: [`มีงานในแพลน · ${[...new Set(s.jobs.map((j) => j.bl_no || j.job_no))].join(', ')}`, carried].filter(Boolean).join(' · ') };
  }
  if (s.kind === 'trip') return { cls: 'jb2', badge: 'err', text: 'ไม่ว่าง', why: s.date < iso ? `ต่อเที่ยวจากวันรับตู้ ${ddmm(s.date)}` : `มีงานรับตู้ ${ddmm(s.date)}` };
  if (s.kind === 'off' && s.status === 'รอยืนยัน') return { cls: 'wait', badge: 'warn', text: 'รอยืนยัน', why: 'ตั้งรอยืนยัน · ยังไม่พร้อม รับตู้ไม่ได้' };
  if (s.kind === 'off') return { ...(OFF_LOOK[s.status] || OFF_LOOK['ซ่อมรถ']), text: s.status, why: s.note || '' };
  if (isOff(iso)) return { cls: 'sun', badge: '', text: 'วันหยุด', why: offName(iso) };
  if (s.ready) return { cls: 'ok', badge: 'ok', text: 'พร้อมรับงาน', why: 'ยืนยันให้ Senior Fleet แล้ว' };
  if (iso < today) return { cls: 'past', badge: '', text: '–', why: 'ไม่ได้ยืนยันสถานะ' };
  if (s.set) return { cls: 'free', badge: 'ok', text: 'ว่างงาน', why: 'ตั้งว่างงานแล้ว รอกดยืนยันสถานะ' };
  return { cls: 'wait', badge: 'warn', text: 'รอยืนยัน', why: 'ว่างอัตโนมัติ · ยังไม่ยืนยัน รับตู้ไม่ได้' };
}
// ค่าที่ปุ่มตั้งสถานะเลือกไว้ตอนเปิด pop-up = สถานะตอนนี้ (วันที่ยืนยันแล้ว ว่างอัตโนมัติ = ว่างงาน เพราะเป็นพร้อมรับงานอยู่)
const pickOf = (s, locked) => (s.kind === 'job' ? '' : s.kind === 'off' ? s.status : s.set || locked ? 'ว่างงาน' : 'รอยืนยัน');
const STATE = { pending: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ', cancelled: 'ยกเลิกคำขอแล้ว' };

export function mount(root, { user }) {
  const canEditSchedule = hasRole(user.role, 'planner', 'readiness', 'admin');
  const canEditTrips = hasRole(user.role, 'readiness', 'admin');
  const params = new URL(location.href).searchParams;
  let view = params.get('view') === 'today' ? 'today' : 'next';
  const urlDate = isDate(params.get('date')) ? params.get('date') : null;
  let day = view === 'today' && urlDate ? urlDate : todayBkk();     // สถานะงานวันนี้: วันที่ดู
  let start = view === 'next' && urlDate ? urlDate : todayBkk();    // ตารางสถานะ: วันแรกของตาราง 10 วัน
  let sel = null;       // ช่องที่เปิด pop-up {drv, day}
  let draft = null;     // ค่าที่กำลังตั้งใน pop-up {pick, note, to} (โหลดใหม่ไม่ล้าง)
  let drivers = [];
  let ctx = { jobs: [], pickups: [], off: [], rosters: new Set() };
  let rosterRows = [];
  let reqs = [];        // คำขอแก้ไขของช่วงวันในตาราง (ใหม่สุดก่อน)
  let trips = [];       // สถานะงานวันนี้: ตู้ + ประวัติ (ใหม่สุดก่อน)
  let tripDriver = '';
  let busy = false;     // กำลังบันทึก: ไม่โหลดทับ
  let alive = true;
  let seq = 0;          // การโหลดล่าสุด: ผลของการโหลดเก่าที่มาช้า (เปลี่ยนวัน / มุมมองระหว่างโหลด) ไม่วาดทับ

  function syncUrl() {
    const url = new URL(location.href);
    if (view === 'today') url.searchParams.set('view', 'today'); else url.searchParams.delete('view');
    url.searchParams.set('date', view === 'today' ? day : start);
    history.replaceState(null, '', url);
  }

  async function load() {
    const my = ++seq;
    if (view !== 'next') return loadToday(my);
    const from = addDays(start, -1);
    const to = addDays(start, DAYS);
    const [dv, jb, st, ro, rq, hd] = await Promise.all([
      sb.from('drivers').select('*, heads(plate, province, trailers(plate, province))').eq('kind', 'company').in('employment', WORKING_EMPLOYMENT)
        .eq('active', true).order('code'),
      sb.from('jobs').select('driver_id, effective_date, bl_no, job_no, kola_carry').eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null)
        .gte('effective_date', from).lte('effective_date', to),
      sb.from('driver_day_status').select('driver_id, day, status, note').gte('day', from).lte('day', to),
      sb.from('driver_rosters').select('day, sent_at, by_name').gte('day', from).lte('day', to),
      sb.from('driver_day_requests').select('*').gte('day', start).lte('day', to).order('at', { ascending: false }),
      loadHolidays(),
    ]);
    if (!alive || my !== seq) return;
    const err = [dv, jb, st, ro, rq].find((r) => r.error);
    if (err) return toastError(err.error);
    holidays = hd;
    drivers = dv.data;
    rosterRows = ro.data;
    reqs = rq.data;
    ctx = {
      jobs: jb.data,
      // ทุกตู้ที่ Senior บันทึกในแพลนแล้ว (ไม่ต้องรอยืนยันแพลน): วันก่อน / วันถัดไปของวันรับตู้ขึ้นไม่ว่างทันที
      pickups: jb.data.map((j) => ({ driver_id: j.driver_id, date: j.effective_date })),
      off: st.data,
      rosters: new Set(ro.data.map((r) => r.day)),
    };
    if (sel && !drivers.some((d) => d.id === sel.drv)) sel = draft = null;
    renderNext();
  }

  // ---------- โครงหน้า ----------
  function frame(inner) {
    const today = todayBkk();
    const tomorrow = addDays(today, 1);
    root.innerHTML = `
      <div class="ds-bar">
        <div class="seg" role="group" aria-label="มุมมองตารางงาน">
          <button type="button" data-view="next" aria-pressed="${view === 'next'}">ตารางสถานะ</button>
          <button type="button" data-view="today" aria-pressed="${view === 'today'}">สถานะงานวันนี้</button>
        </div>
        ${view === 'today' ? `<div class="ds-date-nav" role="group" aria-label="เลือกวันรับตู้">
          <button class="btn sm" type="button" data-trip-shift="-1" aria-label="วันก่อนหน้า">‹</button>
          <input class="in" type="date" id="ds-date" aria-label="วันที่" value="${day}">
          <button class="btn sm" type="button" data-trip-shift="1" aria-label="วันถัดไป">›</button>
          <button class="btn sm" type="button" data-trip-offset="0" aria-pressed="${day === today}">วันนี้</button>
          <button class="btn sm" type="button" data-trip-offset="1" aria-pressed="${day === tomorrow}">พรุ่งนี้</button>
        </div>` : `
        <span class="fd-range" role="group" aria-label="ช่วงวันที่">
          <button class="btn sm" type="button" data-shift="-7" aria-label="ย้อน 7 วัน">‹</button>
          <button class="btn sm" type="button" data-shift="0">วันนี้</button>
          <button class="btn sm" type="button" data-shift="7" aria-label="ถัดไป 7 วัน">›</button>
        </span><b id="range"></b><span class="grow"></span>
        <button class="btn sm" type="button" data-holidays>${canEditSchedule ? 'ตั้งค่าวันหยุด' : 'ดูวันหยุด'}</button>`}
      </div>
      ${inner}`;
  }

  // ---------- ตารางสถานะ ----------
  const driverOf = (id) => drivers.find((d) => d.id === id);
  const days = () => Array.from({ length: DAYS }, (_, i) => addDays(start, i));
  const reqsOf = (drv, iso) => reqs.filter((r) => r.driver_id === drv && r.day === iso);
  const pendingOf = (drv, iso) => reqsOf(drv, iso).find((r) => r.state === 'pending');

  function renderNext() {
    frame(`
      <div class="ds-wrap">
        <section class="card ds-main">
          <div class="hd"><div class="grow"><h2>ตารางสถานะ พขร. บริษัท</h2>
            <p class="muted">${canEditSchedule ? 'กดช่องเพื่อตั้งสถานะ · ตั้งเสร็จกด "ยืนยัน" ใต้คอลัมน์วันนั้น เพื่อส่งให้ Senior Fleet จัดเข้าแพลน · วันที่ยืนยันแล้วต้องขอแก้ไข (Senior / Manager อนุมัติ)'
              : 'ดูอย่างเดียว · ฝ่าย Fleet ตั้งสถานะและยืนยันรายชื่อ'}</p></div></div>
          <div class="bd fd-legend" style="padding-top: 0">
            <span><i class="c ok">พร้อมรับงาน</i>ยืนยันแล้ว เลือกในแพลนได้</span><span><i class="c free">ว่างงาน</i><i class="c wait">รอยืนยัน</i>ยังเลือกไม่ได้</span>
            <span><i class="c lv">ลางาน</i></span><span><i class="c rp">ซ่อมรถ</i></span><span><i class="c ot">อื่นๆ</i></span><span><i class="c jb">มีงาน</i>วันรับตู้</span><span><i class="c jb co">มีงาน · ตกค้าง</i>ย้ายมาจากวันก่อน</span><span><i class="c jb2">ไม่ว่าง</i>ต่อเที่ยว</span><span><i class="c sun">วันหยุด</i>วันอาทิตย์ / ที่ตั้งไว้</span>
            <span><i class="req-dot"></i>รออนุมัติขอแก้ไข</span></div>
          <div class="tbl-wrap"><table class="dgrid" aria-label="ตารางสถานะ พขร. บริษัท ${DAYS} วัน">
            <thead id="g-head"></thead><tbody id="g-rows"></tbody><tfoot id="g-foot"></tfoot></table></div>
        </section>
        <div class="ds-pop" id="ds-pop" role="dialog" aria-labelledby="pop-h" tabindex="-1" hidden></div>
      </div>`);
    root.querySelector('.tbl-wrap').addEventListener('scroll', place, { passive: true });
    renderGrid();
    renderPop();
  }

  function renderGrid() {
    const t = todayBkk();
    const ds = days();
    const a = parts(ds[0]);
    const b = parts(ds[DAYS - 1]);
    root.querySelector('#range').textContent = `${a.d} ${a.m} – ${b.d} ${b.m} ${b.y}`;
    root.querySelector('#g-head').innerHTML = `<tr><th scope="col">พขร.</th>${ds.map((iso) => {
      const p = parts(iso);
      const cls = [iso === t && 'today', isOff(iso) && 'sun', iso === sel?.day && 'sel'].filter(Boolean).join(' ');
      return `<th scope="col" class="${cls}" aria-label="${fmtDate(iso)}"${isOff(iso) ? ` title="${esc(offName(iso))}"` : ''}><span class="mono">${p.d}</span> <small class="m">${p.m}</small><small>${iso === t ? 'วันนี้' : p.w}</small></th>`;
    }).join('')}</tr>`;
    const cell = (d, iso) => {
      const s = dayState(d.id, iso, ctx);
      const l = look(s, iso, t);
      const isSel = sel?.drv === d.id && sel?.day === iso;
      const q = pendingOf(d.id, iso);
      const cls = [iso === t && 'today', isOff(iso) && 'sun', isSel && 'sel', q && 'req'].filter(Boolean).join(' ');
      const note = q ? ` · รออนุมัติ ${shown(q.from_status)} → ${shown(q.to_status)}` : '';
      return `<td data-day="${iso}" data-drv="${d.id}"${cls ? ` class="${cls}"` : ''}><button type="button" class="c ${l.cls}" aria-expanded="${isSel}" aria-haspopup="dialog"
        aria-label="${esc(d.code)} ${fmtDate(iso)}: ${l.text}${note}" title="${esc(`${l.text}${l.why ? ` · ${l.why}` : ''}${note}`)}">${l.text}</button></td>`;
    };
    root.querySelector('#g-rows').innerHTML = drivers.map((d) =>
      `<tr><th scope="row" title="${esc(d.name)}"><small>${esc(d.code)}</small>${esc(d.name.trim())}</th>${ds.map((iso) => cell(d, iso)).join('')}</tr>`).join('')
      || `<tr><td colspan="${DAYS + 1}" class="empty">ยังไม่มี พขร. รถบริษัท</td></tr>`;
    root.querySelector('#g-foot').innerHTML = drivers.length ? `<tr><th scope="row" title="ส่งสถานะวันนั้นให้ Senior Fleet">ยืนยันสถานะ</th>${ds.map((iso) => {
      const r = rosterRows.find((x) => x.day === iso);
      if (r) return `<td data-sent="${iso}"><span class="badge ok" title="${esc(`ยืนยันแล้ว ${hhmm(r.sent_at)}${r.by_name ? ` · ${r.by_name}` : ''}`)}">ส่งแล้ว ${hhmm(r.sent_at)}</span></td>`;
      if (iso < t) return '<td><span class="muted">–</span></td>';
      if (isOff(iso)) return '<td class="sun"><span class="muted" style="font-size: 11.5px">วันหยุด</span></td>';
      return canEditSchedule ? `<td><button class="btn sm ds-send" type="button" data-send="${iso}" aria-label="ยืนยันสถานะ ${fmtDate(iso)}">ยืนยัน</button></td>`
        : '<td><span class="muted" style="font-size: 11.5px">รอ Officer</span></td>';
    }).join('')}</tr>` : '';
  }

  // pop-up ตั้งสถานะ ข้างช่องที่กด
  function renderPop() {
    const pop = root.querySelector('#ds-pop');
    const d = sel && driverOf(sel.drv);
    if (!d) { pop.hidden = true; pop.innerHTML = ''; return; }
    const t = todayBkk();
    const s = dayState(d.id, sel.day, ctx);
    const l = look(s, sel.day, t);
    const locked = ctx.rosters.has(sel.day);
    const jobAsk = s.kind === 'job';
    const settable = canEditSchedule && sel.day >= t && !isOff(sel.day) && (s.kind === 'off' || s.kind === 'free' || jobAsk);
    const asking = locked || jobAsk;   // ส่งคำขอให้ Senior / Manager อนุมัติ แทนบันทึกตรง
    const reason = !canEditSchedule ? 'ดูอย่างเดียว · ฝ่าย Fleet เป็นผู้ตั้งสถานะ'
      : sel.day < t ? 'วันที่ผ่านมาแล้ว แก้ไม่ได้'
        : s.kind === 'trip' ? `${l.why} · ใช้รถ 2 วันต่อเที่ยว เปลี่ยนสถานะไม่ได้`
            : isOff(sel.day) ? `${offName(sel.day)}เป็นวันหยุด ตั้งสถานะไม่ได้` : '';
    const [last] = reqsOf(d.id, sel.day);
    const pending = last?.state === 'pending' ? last : null;
    const cur = pickOf(s, locked);
    pop.innerHTML = `<div class="hd"><h2 id="pop-h" class="grow">${canEditSchedule ? 'ตั้งสถานะ พขร.' : 'สถานะ พขร.'}</h2>
        <button class="btn sm" type="button" data-unsel aria-label="ปิดหน้าต่างตั้งสถานะ">✕</button></div>
      <form class="ds-form" novalidate>
        <div><b>${esc(d.code)} · ${esc(d.name.trim())}</b>
          <div class="muted mono nw" style="font-size: 12px">${esc(platesOf(d) || '–')}</div>${d.phone ? `<div class="muted mono nw" style="font-size: 12px">โทร ${esc(d.phone.trim())}</div>` : ''}</div>
        <div class="ds-kv"><span class="muted">วันที่</span><b>${longDate(sel.day)}</b></div>
        <div class="ds-kv"><span class="muted">สถานะตอนนี้</span><span><span class="badge ${l.badge}" id="pop-now">${l.text}</span></span></div>
        ${l.why && s.kind !== 'trip' ? `<p class="muted" style="margin: 0; font-size: 12px">${esc(l.why)}</p>` : ''}
        ${pending ? `<div class="ds-req" id="pop-req"><b>รออนุมัติขอแก้ไข</b>
            <span>${esc(shown(pending.from_status))} → ${esc(shown(pending.to_status))}${pending.note ? ` · ${esc(pending.note)}` : ''}</span><small>ขอโดย ${esc(pending.by_name || '–')} ${hhmm(pending.at)} · รอ Senior / Manager อนุมัติ</small>
            ${canEditSchedule ? `<button class="btn sm danger" type="button" data-cancel-req="${pending.id}">ยกเลิกคำขอ</button>` : ''}</div>`
          : last ? `<p class="muted" style="margin: 0; font-size: 12px" id="pop-last">คำขอล่าสุด ${esc(shown(last.from_status))} → ${esc(shown(last.to_status))}:
            <b>${STATE[last.state]}</b>${last.decided_name ? ` โดย ${esc(last.decided_name)}` : ''}</p>` : ''}
        ${settable && !pending ? `
          <div class="field"><span>ตั้งสถานะ</span>
            <div class="ds-set" role="group" aria-label="ตั้งสถานะ">${(jobAsk ? JOB_ASK : DAY_STATUS).map((k) =>
              `<button type="button" data-set="${k}" aria-pressed="${k === draft.pick}">${k}</button>`).join('')}</div></div>
          ${asking ? '' : `<div class="field"><label for="ds-to">ถึงวันที่ <span class="muted">(ตั้งหลายวันต่อกัน)</span></label>
            <input class="in" type="date" id="ds-to" min="${sel.day}" max="${addDays(sel.day, MAX_RANGE - 1)}" value="${draft.to}"></div>`}
          <div class="field" id="f-note"${hasNote(draft.pick) ? '' : ' hidden'}><label for="ds-note">หมายเหตุ</label>
            <input class="in" id="ds-note" value="${esc(draft.note)}" placeholder="${draft.pick === 'อื่นๆ' ? 'จำเป็น · ระบุเหตุผล' : 'ไม่บังคับ'}"></div>
          ${asking ? `<button class="btn ds-ask" type="submit" id="ds-save"${!draft.pick || draft.pick === cur ? ' disabled' : ''}>ขอแก้ไข</button>
            <p class="muted" style="margin: 0; font-size: 12px">${jobAsk ? 'มีงานในแพลนแล้ว · เมื่อ Senior / Manager อนุมัติ จะเอาคนขับออกจากตู้ และแพลนวันนั้นกลับเป็นร่างให้ Senior จัดใหม่'
              : 'วันนี้ยืนยันให้ Senior แล้ว · เปลี่ยนได้เมื่อ Senior / Manager อนุมัติ'}</p>`
            : '<button class="btn orange" type="submit" id="ds-save">บันทึก</button>'}`
          : !settable && reason ? `<p class="ds-why">${esc(reason)}</p>` : ''}
      </form>`;
    pop.hidden = false;
    place();
  }

  // วาง pop-up ข้างช่องที่กด: ขวาของช่อง → ซ้าย → ใต้ช่อง (จอแคบ)
  function place() {
    const pop = root.querySelector('#ds-pop');
    const wrap = root.querySelector('.ds-wrap');
    const btn = sel && root.querySelector(`td[data-day="${sel.day}"][data-drv="${sel.drv}"] button`);
    if (!pop || pop.hidden || !wrap || !btn) return;
    const w = wrap.getBoundingClientRect();
    const c = btn.getBoundingClientRect();
    const pw = Math.min(320, w.width - 16);
    pop.style.width = `${pw}px`;
    const gap = 8;
    let left = c.right - w.left + gap;
    let top = c.top - w.top - 12;
    if (left + pw > w.width - gap) left = c.left - w.left - pw - gap;
    if (left < gap) {
      left = Math.min(Math.max(gap, c.left - w.left), w.width - pw - gap);
      top = c.bottom - w.top + gap;
    }
    // ไม่ให้ล้นขอบล่างของจอ: เลื่อนขึ้นให้เห็นทั้ง pop-up (ไม่สูงกว่าขอบบนของตาราง)
    const ph = pop.offsetHeight;
    const maxTop = window.innerHeight - w.top - ph - gap;
    top = Math.max(0, Math.min(top, maxTop));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function select(drv, iso) {
    if (sel?.drv === drv && sel?.day === iso) return closePop();
    sel = { drv, day: iso };
    const s = dayState(drv, iso, ctx);
    draft = { pick: pickOf(s, ctx.rosters.has(iso)), note: s.kind === 'off' ? s.note || '' : '', to: iso };
    renderGrid();
    renderPop();
    root.querySelector('#ds-pop').focus({ preventScroll: true });
  }

  function closePop(focusCell = true) {
    if (!sel) return;
    const back = sel;
    sel = draft = null;
    renderGrid();
    renderPop();
    if (focusCell) root.querySelector(`td[data-day="${back.day}"][data-drv="${back.drv}"] button`)?.focus();
  }

  async function save() {
    if (noteMissing(draft.pick, draft.note)) {
      toast('สถานะ อื่นๆ ต้องใส่หมายเหตุ', 'err');
      return root.querySelector('#ds-note')?.focus();
    }
    if (ctx.rosters.has(sel.day) || dayState(sel.drv, sel.day, ctx).kind === 'job') return ask();
    const to = isDate(draft.to) && draft.to >= sel.day ? draft.to : sel.day;
    const list = [];
    for (let d = sel.day; d <= to && list.length < MAX_RANGE; d = addDays(d, 1)) list.push(d);
    // ข้าม: วันหยุด · วันที่ยืนยันแล้ว (ต้องขอแก้ไขทีละวัน) · มีงาน / ไม่ว่างจากแพลน
    const free = list.filter((d) => !isOff(d) && !ctx.rosters.has(d) && ['off', 'free'].includes(dayState(sel.drv, d, ctx).kind));
    const skipped = list.length - free.length;
    const btn = root.querySelector('#ds-save');
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก…';
    busy = true;
    let done = 0;
    try {
      for (const d of free) {
        await rpc('driver_day_set', { p_driver: sel.drv, p_day: d, p_status: draft.pick, p_note: hasNote(draft.pick) ? draft.note.trim() || null : null });
        done += 1;
      }
      const drv = driverOf(sel.drv);
      toast(`บันทึกแล้ว · ${drv.code} ${draft.pick}${list.length > 1 ? ` ${done} วัน` : ` ${ddmm(sel.day)}`}${skipped ? ` · ข้าม ${skipped} วัน (วันหยุด / ยืนยันแล้ว / มีงานในแพลน)` : ''}`, 'ok');
      draft.to = sel.day;
    } catch (err) {
      toastError(err);
    }
    busy = false;
    await load();
  }

  // วันที่ยืนยันแล้ว: ส่งคำขอแก้ไขให้ Senior / Manager อนุมัติ
  async function ask() {
    const btn = root.querySelector('#ds-save');
    btn.disabled = true;
    btn.textContent = 'กำลังส่งคำขอ…';
    busy = true;
    try {
      await rpc('driver_day_request', { p_driver: sel.drv, p_day: sel.day, p_status: draft.pick,
        p_note: hasNote(draft.pick) ? draft.note.trim() || null : null });
      toast(`ส่งคำขอแก้ไขแล้ว · ${driverOf(sel.drv).code} ${ddmm(sel.day)} → ${shown(draft.pick)} · รอ Senior / Manager อนุมัติ`, 'ok');
    } catch (err) {
      toastError(err);
    }
    busy = false;
    await load();
  }

  async function cancelReq(id, btn) {
    btn.disabled = true;
    busy = true;
    try {
      await rpc('driver_day_request_cancel', { p_id: id });
      toast('ยกเลิกคำขอแก้ไขแล้ว', 'ok');
    } catch (err) { toastError(err); }
    busy = false;
    await load();
  }

  async function send(iso, btn) {
    btn.disabled = true;
    busy = true;
    try {
      await rpc('driver_roster_send', { p_day: iso });
      toast(`ยืนยันสถานะ ${fmtDate(iso)} ส่งให้ Senior Fleet แล้ว`, 'ok');
    } catch (err) { toastError(err); }
    busy = false;
    await load();
  }

  // ---------- สถานะงานวันนี้ ----------
  async function loadToday(my) {
    const jb = await sb.from('jobs')
      .select('id, job_no, container_no, bl_no, customer, effective_date, kola_carry, driver_id, drivers(code, name, kind, heads(plate, province, trailers(plate, province)))')
      .eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null).eq('effective_date', day);
    if (my !== seq) return;
    if (jb.error) return toastError(jb.error);
    const mine = jb.data.filter((j) => j.drivers?.kind === 'company');
    const lg = mine.length ? await sb.from('job_status_logs').select('*').in('job_id', mine.map((j) => j.id)).order('at', { ascending: false }).order('id', { ascending: false }) : { data: [] };
    if (!alive || my !== seq) return;
    if (lg.error) return toastError(lg.error);
    trips = mine.map((j) => ({ ...j, logs: lg.data.filter((l) => l.job_id === j.id) }))
      .sort((a, b) => a.drivers.code.localeCompare(b.drivers.code));
    renderToday();
  }

  const whenLabel = (iso) => {
    const t = todayBkk();
    return iso === t ? 'วันนี้' : iso === addDays(t, -1) ? 'เมื่อวาน' : fmtDate(iso);
  };
  const logLine = (l) => `${hhmm(l.at)}${l.by_name ? ` · ${esc(l.by_name)}` : ''}`;
  const tripOf = (id) => trips.find((x) => x.id === id);

  function renderToday() {
    const p = parts(day);
    const tripDrivers = new Map(trips.map((j) => [j.driver_id, j.drivers]));
    if (!tripDrivers.has(tripDriver)) tripDriver = '';
    const driverOptions = [...tripDrivers].sort(([, a], [, b]) => a.code.localeCompare(b.code));
    frame(`
      <section class="card">
        <div class="hd"><div class="grow"><h2>สถานะงาน พขร. บริษัท · ${p.w} ${p.d} ${p.m} ${Number(day.slice(0, 4)) + 543}</h2>
          <p class="muted">ตู้ที่จัด พขร. รถบริษัทไว้ตามวันรับตู้ที่เลือก ·
            ${canEditTrips ? 'อัปเดตสถานะต้องแนบรูปหน้างานทุกครั้ง' : 'ดูอย่างเดียว'}</p></div>
          <div class="field"><label for="ds-trip-driver">กรองคนขับ</label>
            <select class="in" id="ds-trip-driver"${driverOptions.length ? '' : ' disabled'}>
              <option value="">ทุกคนที่มีงาน</option>
              ${driverOptions.map(([id, driver]) => `<option value="${esc(id)}"${id === tripDriver ? ' selected' : ''}>${esc(driver.code)} · ${esc(driver.name.trim())}</option>`).join('')}
            </select>
          </div></div>
        <div class="tbl-wrap"><table class="tbl" style="min-width: 980px"><thead><tr><th>พขร.</th><th>สถานะล่าสุด</th><th></th><th>Job No. / ตู้</th>
          <th>BL · ลูกค้า</th><th>วันรับตู้</th><th>ทะเบียนรถ (หัว - หาง)</th></tr></thead>
        <tbody id="ds-jobs">${trips.map((j) => {
          const last = j.logs.find((log) => !log.reverted_at);
          return `<tr data-job="${j.id}" data-trip-driver="${esc(j.driver_id)}"${tripDriver && j.driver_id !== tripDriver ? ' hidden' : ''}>
            <td class="nw"><span class="mono muted">${esc(j.drivers.code)}</span> · <b>${esc(j.drivers.name.trim())}</b></td>
            <td>${last ? `<span class="badge ${isFinal(last.status) ? 'ok' : 'info'}">${esc(last.status)}</span>
              <div class="muted nw" style="font-size: 12px">${logLine(last)}</div>` : '<span class="muted nw">ยังไม่มีสถานะ</span>'}</td>
            <td class="act"><div class="row" style="gap: 6px; justify-content: center; flex-wrap: nowrap">
              ${canEditTrips && nextJobStep(j.logs) < JOB_STEPS.length ? `<button class="btn sm orange" type="button" data-update="${j.id}">อัปเดตสถานะ</button>` : ''}
              ${j.logs.length ? `<button class="btn sm" type="button" data-hist="${j.id}">ดูรูป</button>` : ''}</div></td>
            <td><div class="mono">${esc(j.job_no)}</div><div class="mono muted">${esc(j.container_no || '')}</div></td>
            <td>${esc(j.bl_no || '–')}<div class="muted">${esc(j.customer || '')}</div></td>
            <td class="nw">${whenLabel(j.effective_date)}${carryText(j) ? `<div><span class="badge warn">${esc(carryText(j))}</span></div>` : ''}</td>
            <td><span class="mono nw">${esc(platesOf(j.drivers) || '–')}</span></td>
          </tr>`;
        }).join('') || `<tr><td colspan="7" class="empty">ไม่มีตู้ของ พขร. รถบริษัทในแพลนวันที่ ${fmtDate(day)}</td></tr>`}</tbody></table></div>
      </section>`);
  }

  // หน้าต่าง (<dialog> ต่อท้าย body: ปิดด้วย Esc / ✕ แล้วลบทิ้ง)
  function openDialog(html, label) {
    const dlg = document.createElement('dialog');
    dlg.className = 'ds-dlg';
    dlg.setAttribute('aria-labelledby', label);
    dlg.innerHTML = html;
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    dlg.showModal();
    return dlg;
  }
  const closeBtn = '<button class="btn sm x-close" type="button" data-close aria-label="ปิดหน้าต่าง">✕</button>';
  const tripTitle = (j) => `${esc(j.drivers.code)} ${esc(j.drivers.name.trim())} · ${esc(j.job_no)} · ${esc(j.bl_no || '')}`;
  const photosOf = (log) => log?.photo_paths || (log?.photo_path ? [log.photo_path] : []);

  async function signedPhotos(paths) {
    if (!paths.length) return new Map();
    const { data, error } = await sb.storage.from('site-photos').createSignedUrls([...new Set(paths)], 300);
    if (error) toastError(error);
    return new Map((data || []).map((photo) => [photo.path, photo.signedUrl]));
  }

  function showFullPhoto(img) {
    openDialog(`${closeBtn}<div class="ds-history">
      <h2 id="pv-h">${esc(img.alt)}</h2><img class="ds-enlarged-photo" src="${esc(img.src)}" alt="${esc(img.alt)}">
      </div>`, 'pv-h');
  }

  function openUpdate(j) {
    const index = nextJobStep(j.logs);
    const step = JOB_STEPS[index];
    if (!step) return openHistory(j);
    const receivedLoaded = j.logs.some((log) => !log.reverted_at && log.status === JOB_STEPS[0].statuses[0] && log.photo_path);
    const statuses = index > 0 && receivedLoaded ? step.statuses.slice(0, 1) : step.statuses;
    openPhotoEditor(j, { index, statuses });
  }

  function openPhotoEditor(j, { index, statuses, log, historyDialog }) {
    const previous = photosOf(log);
    let photos = previous.map((path) => ({ path }));
    let pick = log?.status;
    let submitting = false;
    const dlg = openDialog(`<form>${closeBtn}
      <h2 id="dlg-h">${log ? 'แก้รูปหน้างาน' : 'อัปเดตสถานะตู้'} ${esc(j.container_no || j.job_no)}</h2>
      <p class="muted">${tripTitle(j)}</p>
      ${log ? `<strong>${esc(log.status)}</strong>` : `
        <ol class="ds-steps" aria-label="ขั้นตอนสถานะตู้">${JOB_STEPS.map(({ label }, i) =>
          `<li${i === index ? ' aria-current="step"' : ''}>${i + 1}. ${label}</li>`).join('')}</ol>
        <div class="ds-pick" role="group" aria-label="${JOB_STEPS[index].label}">${statuses.map((status, i) =>
          `<button type="button" data-pick="${status}" aria-pressed="false">${index + 1}.${i + 1} ${status}</button>`).join('')}</div>`}
      <div class="field"><label for="dlg-file">รูปหน้างาน</label><input id="dlg-file" type="file" accept="image/*" multiple></div>
      <div class="ds-photo" id="dlg-prev"></div>
      ${log ? '' : '<div class="field"><label for="dlg-note">หมายเหตุ</label><input class="in" id="dlg-note" placeholder="ไม่บังคับ"></div>'}
      <div class="ds-photo-actions"><p class="muted">แนบรูปหน้างานอย่างน้อย 1 รูป</p>
        <button class="btn orange" type="submit" disabled>บันทึก</button></div>
      </form>`, 'dlg-h');
    const form = dlg.querySelector('form');
    const input = form.querySelector('#dlg-file');
    const preview = form.querySelector('#dlg-prev');
    const save = form.querySelector('[type=submit]');
    const ready = () => { save.disabled = submitting || !pick || !photos.length; };
    const renderPreviews = () => {
      preview.innerHTML = photos.map((photo, i) => `<div>
        ${photo.url ? `<button class="ds-photo-link" type="button" data-preview-photo aria-label="ขยายรูปที่ ${i + 1}">
          <img src="${esc(photo.url)}" alt="ตัวอย่างรูปหน้างาน ${i + 1}"></button>` : `<span>รูปที่ ${i + 1}</span>`}
        <button class="btn sm" type="button" data-remove-photo="${i}"${submitting ? ' disabled' : ''}>เอารูปที่ ${i + 1} ออก</button>
        </div>`).join('');
      ready();
    };
    renderPreviews();
    if (previous.length) signedPhotos(previous).then((urls) => {
      if (!dlg.open) return;
      for (const photo of photos) if (!photo.file) photo.url = urls.get(photo.path);
      renderPreviews();
    });
    dlg.addEventListener('close', () => {
      for (const photo of photos) if (photo.file) URL.revokeObjectURL(photo.url);
    });
    input.addEventListener('change', () => {
      photos.push(...[...input.files].map((file) => ({ file, url: URL.createObjectURL(file) })));
      input.value = '';
      renderPreviews();
    });
    form.addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (!button || submitting) return;
      if (button.hasAttribute('data-preview-photo')) return showFullPhoto(button.querySelector('img'));
      if (button.dataset.pick) {
        pick = button.dataset.pick;
        for (const choice of form.querySelectorAll('[data-pick]')) choice.setAttribute('aria-pressed', String(choice === button));
        ready();
      }
      if (button.hasAttribute('data-remove-photo')) {
        const [removed] = photos.splice(Number(button.dataset.removePhoto), 1);
        if (removed.file) URL.revokeObjectURL(removed.url);
        renderPreviews();
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (save.disabled || busy) return;
      submitting = busy = true;
      input.disabled = true;
      save.textContent = 'กำลังบันทึก…';
      renderPreviews();
      try {
        for (const photo of photos) {
          if (photo.path) continue;
          const blob = await shrinkPhoto(photo.file);
          const path = `${j.id}/${crypto.randomUUID()}.jpg`;
          const up = await sb.storage.from('site-photos').upload(path, blob, { contentType: 'image/jpeg' });
          if (up.error) throw up.error;
          photo.path = path;
        }
        const paths = photos.map((photo) => photo.path);
        const updated = log
          ? await rpc('job_status_edit_photos', { p_log: log.id, p_previous: previous, p_photos: paths })
          : await rpc('job_status_add_photos', { p_job: j.id, p_status: pick, p_photos: paths, p_note: form.querySelector('#dlg-note').value.trim() || null });
        toast(log ? 'บันทึกรูปหน้างานแล้ว' : `บันทึกสถานะแล้ว · ${pick}`, 'ok');
        dlg.close();
        if (historyDialog?.open) {
          historyDialog.close();
          openHistory({ ...j, logs: j.logs.map((entry) => entry.id === updated.id ? updated : entry) });
        }
      } catch (err) {
        toastError(err);
        save.textContent = 'บันทึก';
        submitting = false;
        input.disabled = false;
        renderPreviews();
      } finally {
        busy = false;
        await load();
      }
    });
  }

  async function openHistory(j) {
    const latest = j.logs.find((log) => !log.reverted_at);
    const dlg = openDialog(`${closeBtn}<div class="ds-history">
      <h2 id="hist-h">ประวัติสถานะตู้ ${esc(j.container_no || j.job_no)}</h2>
      <p class="muted">${tripTitle(j)}</p>
      ${JOB_STEPS.map(({ label, statuses }, i) => {
        const entries = j.logs.filter((log) => statuses.includes(log.status)).reverse();
        return `<section class="ds-history-step"><h3>${i + 1}. ${label}</h3>
          ${entries.map((log) => `<div class="ds-history-entry">
            <div class="row"><strong>${esc(log.status)}</strong><span class="muted">${fmtDate(new Date(log.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }))} ${logLine(log)}</span>
              ${log.reverted_at ? `<span class="badge warn" title="${esc(log.reverted_by || '')}">ย้อนสถานะแล้ว</span>` : ''}
              ${canEditTrips && !log.reverted_at ? `<button class="btn sm" type="button" data-edit-log="${esc(log.id)}">แก้รูป</button>` : ''}
              ${canEditTrips && log.id === latest?.id ? '<button class="btn sm danger" type="button" data-undo-log>ย้อนสถานะ</button>' : ''}</div>
            ${log.note ? `<p>${esc(log.note)}</p>` : ''}
            <div class="ds-photo-gallery">${photosOf(log).map((path, index) =>
              `<button class="ds-photo-link" type="button" data-history-photo="${esc(path)}" aria-label="ขยายรูป ${esc(log.status)} ${index + 1}" disabled>
                <img alt="รูป ${esc(log.status)} ${index + 1}" hidden><span>กำลังโหลดรูป…</span>
              </button>`).join('')}</div>
          </div>`).join('') || '<p class="muted">ยังไม่มีสถานะ</p>'}</section>`;
      }).join('')}</div>`, 'hist-h');
    dlg.addEventListener('click', (e) => {
      const undo = e.target.closest('[data-undo-log]');
      if (undo) return undoStatus(j, latest, dlg, undo);
      const edit = e.target.closest('[data-edit-log]');
      if (edit) return openPhotoEditor(j, { log: j.logs.find((log) => log.id === edit.dataset.editLog), historyDialog: dlg });
      const photo = e.target.closest('[data-history-photo]');
      const img = photo?.querySelector('img');
      if (img?.src) showFullPhoto(img);
    });
    const urls = await signedPhotos(j.logs.flatMap(photosOf));
    if (!dlg.open) return;
    for (const button of dlg.querySelectorAll('[data-history-photo]')) {
      const src = urls.get(button.dataset.historyPhoto);
      if (!src) { button.querySelector('span').textContent = 'เปิดรูปไม่ได้'; continue; }
      const img = button.querySelector('img');
      img.src = src;
      img.hidden = false;
      button.querySelector('span').hidden = true;
      button.disabled = false;
    }
  }

  async function undoStatus(j, latest, dlg, button) {
    if (busy || !latest || !await confirmDialog(`ย้อนสถานะ “${latest.status}” ของตู้ ${j.container_no || j.job_no} หรือไม่?`)) return;
    busy = true;
    button.disabled = true;
    try {
      const reverted = await rpc('job_status_undo', { p_job: j.id, p_log: latest.id });
      toast('ย้อนสถานะตู้แล้ว', 'ok');
      if (dlg.open) {
        dlg.close();
        openHistory({ ...j, logs: j.logs.map((log) => log.id === reverted.id ? reverted : log) });
      }
    } catch (err) {
      toastError(err);
      button.disabled = false;
    } finally {
      busy = false;
      await load();
    }
  }

  // ---------- เหตุการณ์ ----------
  function changeTripDate(iso) {
    if (iso === day) return;
    day = iso;
    syncUrl();
    return load();
  }

  async function onClick(e) {
    const b = e.target.closest('button, td[data-day]');
    if (!b) return;
    if (b.dataset.view) {
      if (b.dataset.view === view) return;
      view = b.dataset.view;
      if (view === 'today') day = todayBkk(); else start = todayBkk();
      syncUrl();
      return load();
    }
    if (b.dataset.update) return tripOf(b.dataset.update) && openUpdate(tripOf(b.dataset.update));
    if (b.dataset.hist) return tripOf(b.dataset.hist) && openHistory(tripOf(b.dataset.hist));
    if (b.dataset.tripShift) return changeTripDate(addDays(day, Number(b.dataset.tripShift)));
    if (b.dataset.tripOffset != null) return changeTripDate(addDays(todayBkk(), Number(b.dataset.tripOffset)));
    const td = b.closest('td[data-day][data-drv]');
    if (td) return select(td.dataset.drv, td.dataset.day);
    if (b.dataset.shift != null) {
      const s = Number(b.dataset.shift);
      start = s === 0 ? todayBkk() : addDays(start, s);
      syncUrl();
      return load();
    }
    if (b.dataset.holidays != null) return openHolidays({ canEdit: canEditSchedule, onSaved: load }).catch(toastError);
    if (b.dataset.unsel != null) return closePop();
    if (b.dataset.set) {
      draft.pick = b.dataset.set;
      renderPop();
      return root.querySelector(`#ds-pop [data-set="${draft.pick}"]`)?.focus();
    }
    if (b.dataset.cancelReq) return cancelReq(b.dataset.cancelReq, b);
    if (b.dataset.send) return send(b.dataset.send, b);
  }

  function onInput(e) {
    if (!draft) return;
    if (e.target.id === 'ds-note') draft.note = e.target.value;
    if (e.target.id === 'ds-to') draft.to = e.target.value;
  }
  function onChange(e) {
    if (e.target.id === 'ds-trip-driver') {
      tripDriver = e.target.value;
      for (const row of root.querySelectorAll('#ds-jobs [data-trip-driver]')) {
        row.hidden = Boolean(tripDriver && row.dataset.tripDriver !== tripDriver);
      }
      return;
    }
    if (e.target.id === 'ds-date' && isDate(e.target.value)) {
      changeTripDate(e.target.value);
    }
  }
  function onSubmit(e) {
    if (!e.target.matches('.ds-form')) return;
    e.preventDefault();
    if (sel && draft && !busy) save();
  }

  // pop-up: ปิดด้วย Esc / คลิกนอก pop-up · ย่อขยายจอแล้ววางใหม่
  function onKey(e) {
    if (e.key === 'Escape' && sel && view === 'next') closePop();
  }
  function onDown(e) {
    if (!sel || view !== 'next' || e.target.closest?.('#ds-pop, td[data-day][data-drv]')) return;
    closePop(false);
  }
  const onResize = () => place();

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onDown);
  window.addEventListener('resize', onResize);

  // ---------- Realtime: Senior จัด / ยกเลิกแพลน · Officer คนอื่นตั้งสถานะ / ยืนยัน ----------
  let timer;
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (busy || document.activeElement?.matches?.('#ds-note, #ds-to')) return refresh();
      load();
    }, 400);
  };
  const ch = sb.channel(`driver-schedule-${Math.random().toString(36).slice(2)}`);
  for (const table of ['driver_day_status', 'driver_rosters', 'driver_day_requests', 'jobs', 'plan_days', 'job_status_logs']) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table }, refresh);
  }
  ch.subscribe();
  const unwatchHolidays = watchHolidays(refresh);

  syncUrl();
  load();
  return {
    destroy() {
      alive = false;
      clearTimeout(timer);
      sb.removeChannel(ch);
      unwatchHolidays();
      root.removeEventListener('click', onClick);
      root.removeEventListener('input', onInput);
      root.removeEventListener('change', onChange);
      root.removeEventListener('submit', onSubmit);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', onResize);
    },
  };
}
