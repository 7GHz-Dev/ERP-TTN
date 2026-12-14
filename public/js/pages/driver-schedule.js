// จัดการ พขร. › แท็บ 1 ตารางงาน พขร. บริษัท (docs/superpowers/specs/2026-12-14-driver-management-design.md)
// มุมมอง "ตารางสถานะ": ตาราง 10 วัน (พขร. × วัน) แต่ละช่องบอกสถานะเป็นข้อความ · กดช่องแล้วตั้งค่าที่แถบด้านขวา
//   Fleet Officer ตั้ง ว่างงาน / ลางาน / ซ่อมรถ (ช่วงหลายวันได้) → กด "ยืนยันสถานะ" ใต้คอลัมน์วันนั้น ส่งให้ Senior Fleet
//   ยืนยันแล้ว คนว่างขึ้น "พร้อมรับงาน" และเป็นรถบริษัทกลุ่มเดียวที่แพลนวันนั้นเลือกได้ · ยังไม่ยืนยัน คนว่างอัตโนมัติขึ้น "รอยืนยัน"
//   แก้หลังยืนยันมีผลกับ Senior ทันที · มีงาน / ไม่ว่าง คำนวณสดจากแพลนที่ Senior บันทึก (lib/driverDay.js) เปลี่ยนไม่ได้
//   วันอาทิตย์เป็นวันหยุด: ช่องทึบ "วันหยุด" ตั้งสถานะ / ยืนยันไม่ได้ (ถ้ามีงาน / ลา ในวันนั้นยังแสดงตามจริง)
//   Senior จัด พขร. ในแพลนวัน D แล้ว วัน D+1 ขึ้น "ไม่ว่าง" ทันที (ไม่ต้องรอยืนยันแพลน) · วันที่ผ่านมาแล้วอ่านอย่างเดียว
// มุมมอง "สถานะงานวันนี้": อัปเดตสถานะตู้ 6 แบบ + รูปหน้างาน (บังคับ) · ประวัติทุกครั้ง
// Senior Fleet และบทบาทอื่นดูอย่างเดียว · ทุกจออัปเดตเองเมื่อมีการเปลี่ยนแปลง (Realtime)
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError } from '../ui.js';
import { addDays, fmtDate, todayBkk } from '../lib/dates.js';
import { dayState, DAY_STATUS, JOB_STATUS, isFinal } from '../lib/driverDay.js';
import { shrinkPhoto } from '../lib/photo.js';
import { platesOf } from '../lib/planText.js';
import { hasRole } from '../lib/roles.js';

const IN_PLAN = ['checked', 'sent'];   // ตู้ที่อยู่ใน Transport plan (เหมือน plan.js)
const DAYS = 10;
const MAX_RANGE = 31;                  // ตั้งสถานะต่อเนื่องได้ไม่เกิน 31 วันต่อครั้ง
const DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const parts = (iso) => {
  const dt = new Date(`${iso}T00:00:00Z`);
  return { d: dt.getUTCDate(), m: MON[dt.getUTCMonth()], w: DOW[dt.getUTCDay()], sun: dt.getUTCDay() === 0, y: dt.getUTCFullYear() + 543 };
};
const longDate = (iso) => { const p = parts(iso); return `${p.w} ${p.d} ${p.m} ${p.y}`; };
const isSun = (iso) => parts(iso).sun;   // วันอาทิตย์ = วันหยุด
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const hhmm = (ts) => new Date(ts).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
const ddmm = (iso) => fmtDate(iso).slice(0, 5);
const BACK = 3;   // สถานะงานวันนี้: ตู้ย้อนหลังที่ยังไม่คืนตู้ (1 เที่ยวใช้ 2 วัน · เผื่อเที่ยวที่ช้า)

// ข้อความ + สีของช่องในตาราง / ป้ายในแถบด้านขวา
function look(s, iso, today) {
  if (s.kind === 'job') return { cls: 'jb', badge: 'info', text: 'มีงาน', why: `มีงานในแพลน · ${[...new Set(s.jobs.map((j) => j.bl_no || j.job_no))].join(', ')}` };
  if (s.kind === 'trip') return { cls: 'jb2', badge: 'err', text: 'ไม่ว่าง', why: s.date < iso ? `ต่อเที่ยวจากวันรับตู้ ${ddmm(s.date)}` : `มีงานรับตู้ ${ddmm(s.date)}` };
  if (s.kind === 'off') return { cls: s.status === 'ลางาน' ? 'lv' : 'rp', badge: s.status === 'ลางาน' ? 'purple' : 'warn', text: s.status, why: s.note || '' };
  if (isSun(iso)) return { cls: 'sun', badge: '', text: 'วันหยุด', why: 'วันอาทิตย์ · วันหยุด' };
  if (s.ready) return { cls: 'ok', badge: 'ok', text: 'พร้อมรับงาน', why: 'ยืนยันให้ Senior Fleet แล้ว' };
  if (iso < today) return { cls: 'past', badge: '', text: '–', why: 'ไม่ได้ยืนยันสถานะ' };
  if (s.set) return { cls: 'free', badge: 'ok', text: 'ว่างงาน', why: 'ตั้งว่างงานแล้ว รอกดยืนยันสถานะ' };
  return { cls: 'wait', badge: 'warn', text: 'รอยืนยัน', why: 'ว่างอัตโนมัติ · ยังไม่ยืนยัน รับตู้ไม่ได้' };
}

export function mount(root, { user }) {
  const canEdit = hasRole(user.role, 'readiness', 'admin');
  const params = new URL(location.href).searchParams;
  let view = params.get('view') === 'today' ? 'today' : 'next';
  const urlDate = isDate(params.get('date')) ? params.get('date') : null;
  let day = view === 'today' && urlDate ? urlDate : todayBkk();     // สถานะงานวันนี้: วันที่ดู
  let start = view === 'next' && urlDate ? urlDate : todayBkk();    // ตารางสถานะ: วันแรกของตาราง 10 วัน
  let sel = null;       // ช่องที่เลือก {drv, day}
  let draft = null;     // ค่าที่กำลังตั้งในแถบด้านขวา {pick, note, to} (โหลดใหม่ไม่ล้าง)
  let drivers = [];
  let ctx = { jobs: [], pickups: [], off: [], rosters: new Set() };
  let rosterRows = [];
  let trips = [];       // สถานะงานวันนี้: ตู้ + ประวัติ (ใหม่สุดก่อน)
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
    const [dv, jb, st, ro] = await Promise.all([
      sb.from('drivers').select('*, heads(plate, province, trailers(plate, province))').eq('kind', 'company').eq('employment', 'employed')
        .eq('active', true).order('code'),
      sb.from('jobs').select('driver_id, effective_date, bl_no, job_no').eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null)
        .gte('effective_date', from).lte('effective_date', to),
      sb.from('driver_day_status').select('driver_id, day, status, note').gte('day', from).lte('day', to),
      sb.from('driver_rosters').select('day, sent_at, by_name').gte('day', from).lte('day', to),
    ]);
    if (!alive || my !== seq) return;
    const err = [dv, jb, st, ro].find((r) => r.error);
    if (err) return toastError(err.error);
    drivers = dv.data;
    rosterRows = ro.data;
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
    root.innerHTML = `
      <div class="ds-bar">
        <div class="seg" role="group" aria-label="มุมมองตารางงาน">
          <button type="button" data-view="next" aria-pressed="${view === 'next'}">ตารางสถานะ</button>
          <button type="button" data-view="today" aria-pressed="${view === 'today'}">สถานะงานวันนี้</button>
        </div>
        ${view === 'today' ? `<div class="field"><label for="ds-date">วันที่</label><input class="in" type="date" id="ds-date" value="${day}"></div>` : `
        <span class="fd-range" role="group" aria-label="ช่วงวันที่">
          <button class="btn sm" type="button" data-shift="-7" aria-label="ย้อน 7 วัน">‹</button>
          <button class="btn sm" type="button" data-shift="0">วันนี้</button>
          <button class="btn sm" type="button" data-shift="7" aria-label="ถัดไป 7 วัน">›</button>
        </span><b id="range"></b>`}
      </div>
      ${inner}`;
  }

  // ---------- ตารางสถานะ ----------
  const driverOf = (id) => drivers.find((d) => d.id === id);
  const days = () => Array.from({ length: DAYS }, (_, i) => addDays(start, i));

  function renderNext() {
    frame(`
      <div class="ds-split">
        <section class="card ds-main">
          <div class="hd"><div class="grow"><h2>ตารางสถานะ พขร. บริษัท</h2>
            <p class="muted">${canEdit ? 'กดช่องเพื่อตั้งสถานะที่แถบด้านขวา · ตั้งเสร็จกด "ยืนยันสถานะ" ใต้คอลัมน์วันนั้น เพื่อส่งให้ Senior Fleet จัดเข้าแพลน'
              : 'ดูอย่างเดียว · Fleet Officer ตั้งสถานะและยืนยันให้ Senior Fleet'}</p></div></div>
          <div class="bd fd-legend" style="padding-top: 0">
            <span><i class="c ok">พร้อมรับงาน</i>ยืนยันแล้ว เลือกในแพลนได้</span><span><i class="c free">ว่างงาน</i><i class="c wait">รอยืนยัน</i>ยังเลือกไม่ได้</span>
            <span><i class="c lv">ลางาน</i></span><span><i class="c rp">ซ่อมรถ</i></span><span><i class="c jb">มีงาน</i>วันรับตู้</span><span><i class="c jb2">ไม่ว่าง</i>ต่อเที่ยว</span><span><i class="c sun">วันหยุด</i>วันอาทิตย์</span></div>
          <div class="tbl-wrap"><table class="dgrid" aria-label="ตารางสถานะ พขร. บริษัท ${DAYS} วัน">
            <thead id="g-head"></thead><tbody id="g-rows"></tbody><tfoot id="g-foot"></tfoot></table></div>
        </section>
        <aside class="card ds-side" id="ds-side" aria-labelledby="side-h"></aside>
      </div>`);
    renderGrid();
    renderSide();
  }

  function renderGrid() {
    const t = todayBkk();
    const ds = days();
    const a = parts(ds[0]);
    const b = parts(ds[DAYS - 1]);
    root.querySelector('#range').textContent = `${a.d} ${a.m} – ${b.d} ${b.m} ${b.y}`;
    root.querySelector('#g-head').innerHTML = `<tr><th scope="col">พขร.</th>${ds.map((iso) => {
      const p = parts(iso);
      const cls = [iso === t && 'today', p.sun && 'sun', iso === sel?.day && 'sel'].filter(Boolean).join(' ');
      return `<th scope="col" class="${cls}" aria-label="${fmtDate(iso)}"><span class="mono">${p.d}</span> <small class="m">${p.m}</small><small>${iso === t ? 'วันนี้' : p.w}</small></th>`;
    }).join('')}</tr>`;
    const cell = (d, iso) => {
      const s = dayState(d.id, iso, ctx);
      const l = look(s, iso, t);
      const isSel = sel?.drv === d.id && sel?.day === iso;
      const cls = [iso === t && 'today', isSun(iso) && 'sun', isSel && 'sel'].filter(Boolean).join(' ');
      return `<td data-day="${iso}" data-drv="${d.id}"${cls ? ` class="${cls}"` : ''}><button type="button" class="c ${l.cls}" aria-pressed="${isSel}"
        aria-label="${esc(d.code)} ${fmtDate(iso)}: ${l.text}" title="${esc(`${l.text}${l.why ? ` · ${l.why}` : ''}`)}">${l.text}</button></td>`;
    };
    root.querySelector('#g-rows').innerHTML = drivers.map((d) =>
      `<tr><th scope="row" title="${esc(d.name)}"><small>${esc(d.code)}</small>${esc(d.name.trim())}</th>${ds.map((iso) => cell(d, iso)).join('')}</tr>`).join('')
      || `<tr><td colspan="${DAYS + 1}" class="empty">ยังไม่มี พขร. รถบริษัท</td></tr>`;
    root.querySelector('#g-foot').innerHTML = drivers.length ? `<tr><th scope="row" title="ส่งสถานะวันนั้นให้ Senior Fleet">ยืนยันสถานะ</th>${ds.map((iso) => {
      const r = rosterRows.find((x) => x.day === iso);
      if (r) return `<td data-sent="${iso}"><span class="badge ok" title="${esc(`ยืนยันแล้ว ${hhmm(r.sent_at)}${r.by_name ? ` · ${r.by_name}` : ''}`)}">ส่งแล้ว ${hhmm(r.sent_at)}</span></td>`;
      if (iso < t) return '<td><span class="muted">–</span></td>';
      if (isSun(iso)) return '<td class="sun"><span class="muted" style="font-size: 11.5px">วันหยุด</span></td>';
      return canEdit ? `<td><button class="btn sm ds-send" type="button" data-send="${iso}" aria-label="ยืนยันสถานะ ${fmtDate(iso)}">ยืนยัน</button></td>`
        : '<td><span class="muted" style="font-size: 11.5px">รอ Officer</span></td>';
    }).join('')}</tr>` : '';
  }

  function renderSide() {
    const side = root.querySelector('#ds-side');
    const d = sel && driverOf(sel.drv);
    if (!d) {
      side.innerHTML = `<div class="hd"><h2 id="side-h">${canEdit ? 'ตั้งสถานะ พขร.' : 'สถานะ พขร.'}</h2></div>
        <div class="bd"><p class="muted" style="margin: 0">กดช่องในตารางเพื่อ${canEdit ? 'ตั้งสถานะของ พขร. วันนั้น' : 'ดูรายละเอียด'}</p></div>`;
      return;
    }
    const t = todayBkk();
    const s = dayState(d.id, sel.day, ctx);
    const l = look(s, sel.day, t);
    const sent = rosterRows.some((r) => r.day === sel.day);
    const settable = canEdit && sel.day >= t && !isSun(sel.day) && (s.kind === 'off' || s.kind === 'free');
    const reason = !canEdit ? 'ดูอย่างเดียว · Fleet Officer เป็นผู้ตั้งสถานะ'
      : sel.day < t ? 'วันที่ผ่านมาแล้ว แก้ไม่ได้'
        : s.kind === 'job' ? 'มีงานในแพลนวันนั้น เปลี่ยนสถานะไม่ได้ · ต้องให้ Senior Fleet ยกเลิกในแพลนก่อน'
          : s.kind === 'trip' ? `${l.why} · ใช้รถ 2 วันต่อเที่ยว เปลี่ยนสถานะไม่ได้`
            : isSun(sel.day) ? 'วันอาทิตย์เป็นวันหยุด ตั้งสถานะไม่ได้' : '';
    side.innerHTML = `<div class="hd"><h2 id="side-h" class="grow">${canEdit ? 'ตั้งสถานะ พขร.' : 'สถานะ พขร.'}</h2>
        <button class="btn sm" type="button" data-unsel aria-label="ปิดแถบตั้งสถานะ">✕</button></div>
      <form class="bd ds-form" novalidate>
        <div><b>${esc(d.code)} · ${esc(d.name.trim())}</b>
          <div class="muted mono nw" style="font-size: 12px">${esc(platesOf(d) || '–')}</div>${d.phone ? `<div class="muted mono nw" style="font-size: 12px">โทร ${esc(d.phone.trim())}</div>` : ''}</div>
        <div class="ds-kv"><span class="muted">วันที่</span><b>${longDate(sel.day)}</b></div>
        <div class="ds-kv"><span class="muted">สถานะตอนนี้</span><span><span class="badge ${l.badge}" id="side-now">${l.text}</span></span></div>
        ${l.why && s.kind !== 'trip' ? `<p class="muted" style="margin: 0; font-size: 12px">${esc(l.why)}</p>` : ''}
        ${settable ? `
          <div class="field"><span class="lbl">ตั้งสถานะ</span>
            <div class="ds-set" role="group" aria-label="ตั้งสถานะ">${DAY_STATUS.map((k) =>
              `<button type="button" data-set="${k}" aria-pressed="${k === draft.pick}">${k}</button>`).join('')}</div></div>
          <div class="field"><label for="ds-to">ถึงวันที่ <span class="muted">(ตั้งหลายวันต่อกัน)</span></label>
            <input class="in" type="date" id="ds-to" min="${sel.day}" max="${addDays(sel.day, MAX_RANGE - 1)}" value="${draft.to}"></div>
          <div class="field" id="f-note"${draft.pick === 'ว่างงาน' ? ' hidden' : ''}><label for="ds-note">หมายเหตุ</label>
            <input class="in" id="ds-note" value="${esc(draft.note)}" placeholder="ไม่บังคับ"></div>
          <button class="btn orange" type="submit" id="ds-save">บันทึก</button>
          <p class="muted" style="margin: 0; font-size: 12px">${sent ? 'วันนั้นยืนยันให้ Senior แล้ว · บันทึกแล้วมีผลกับแพลนทันที'
            : 'บันทึกแล้วกด "ยืนยันสถานะ" ใต้คอลัมน์วันนั้น เพื่อส่งให้ Senior Fleet'}</p>`
          : `<p class="ds-why">${esc(reason)}</p>`}
      </form>`;
  }

  function select(drv, iso) {
    if (sel?.drv === drv && sel?.day === iso) return;
    sel = { drv, day: iso };
    const s = dayState(drv, iso, ctx);
    draft = { pick: s.kind === 'off' ? s.status : 'ว่างงาน', note: s.kind === 'off' ? s.note || '' : '', to: iso };
    renderGrid();
    renderSide();
    root.querySelector(`td[data-day="${iso}"][data-drv="${drv}"] button`)?.focus();
    if (matchMedia('(max-width: 1100px)').matches) root.querySelector('#ds-side').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function save() {
    const to = isDate(draft.to) && draft.to >= sel.day ? draft.to : sel.day;
    const list = [];
    for (let d = sel.day; d <= to && list.length < MAX_RANGE; d = addDays(d, 1)) list.push(d);
    const free = list.filter((d) => !isSun(d) && ['off', 'free'].includes(dayState(sel.drv, d, ctx).kind));
    const skipped = list.length - free.length;
    const btn = root.querySelector('#ds-save');
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก…';
    busy = true;
    let done = 0;
    try {
      for (const d of free) {
        await rpc('driver_day_set', { p_driver: sel.drv, p_day: d, p_status: draft.pick, p_note: draft.pick === 'ว่างงาน' ? null : draft.note.trim() || null });
        done += 1;
      }
      const drv = driverOf(sel.drv);
      toast(`บันทึกแล้ว · ${drv.code} ${draft.pick}${list.length > 1 ? ` ${done} วัน` : ` ${ddmm(sel.day)}`}${skipped ? ` · ข้าม ${skipped} วัน (วันหยุด / มีงานในแพลน)` : ''}`, 'ok');
      draft.to = sel.day;
    } catch (err) {
      toastError(err);
    }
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
      .select('id, job_no, container_no, bl_no, customer, effective_date, driver_id, drivers(code, name, kind, heads(plate, province, trailers(plate, province)))')
      .eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null).gte('effective_date', addDays(day, -BACK)).lte('effective_date', day)
      .order('effective_date', { ascending: false });
    if (my !== seq) return;
    if (jb.error) return toastError(jb.error);
    const mine = jb.data.filter((j) => j.drivers?.kind === 'company');
    const lg = mine.length ? await sb.from('job_status_logs').select('*').in('job_id', mine.map((j) => j.id)).order('at', { ascending: false }) : { data: [] };
    if (!alive || my !== seq) return;
    if (lg.error) return toastError(lg.error);
    trips = mine.map((j) => ({ ...j, logs: lg.data.filter((l) => l.job_id === j.id) }))
      .filter((j) => j.effective_date === day || !isFinal(j.logs[0]?.status))
      .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || a.drivers.code.localeCompare(b.drivers.code));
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
    frame(`
      <section class="card">
        <div class="hd"><div class="grow"><h2>สถานะงาน พขร. บริษัท · ${p.w} ${p.d} ${p.m} ${Number(day.slice(0, 4)) + 543}</h2>
          <p class="muted">ตู้ที่ Senior Fleet จัด พขร. รถบริษัทไว้ วันรับตู้วันนี้ และตู้ย้อนหลัง ${BACK} วันที่ยังไม่คืนตู้ ·
            ${canEdit ? 'อัปเดตสถานะต้องแนบรูปหน้างานทุกครั้ง' : 'ดูอย่างเดียว'}</p></div></div>
        <div class="tbl-wrap"><table class="tbl" style="min-width: 980px"><thead><tr><th>พขร.</th><th>สถานะล่าสุด</th><th></th><th>Job No. / ตู้</th>
          <th>BL · ลูกค้า</th><th>วันรับตู้</th><th>ทะเบียนรถ (หัว - หาง)</th></tr></thead>
        <tbody id="ds-jobs">${trips.map((j) => {
          const last = j.logs[0];
          return `<tr data-job="${j.id}">
            <td class="nw"><span class="mono muted">${esc(j.drivers.code)}</span> · <b>${esc(j.drivers.name.trim())}</b></td>
            <td>${last ? `<span class="badge ${isFinal(last.status) ? 'ok' : 'info'}">${esc(last.status)}</span>
              <div class="muted nw" style="font-size: 12px">${logLine(last)}</div>` : '<span class="muted nw">ยังไม่มีสถานะ</span>'}</td>
            <td class="act"><div class="row" style="gap: 6px; justify-content: center; flex-wrap: nowrap">
              ${canEdit ? `<button class="btn sm orange" type="button" data-update="${j.id}">อัปเดตสถานะ</button>` : ''}
              ${last ? `<button class="btn sm" type="button" data-photo="${last.id}" aria-label="รูป ${esc(j.container_no || j.job_no)}">รูป</button>` : ''}
              ${j.logs.length > 1 || (!canEdit && j.logs.length) ? `<button class="btn sm" type="button" data-hist="${j.id}">ประวัติ ${j.logs.length}</button>` : ''}</div></td>
            <td><div class="mono">${esc(j.job_no)}</div><div class="mono muted">${esc(j.container_no || '')}</div></td>
            <td>${esc(j.bl_no || '–')}<div class="muted">${esc(j.customer || '')}</div></td>
            <td class="nw">${whenLabel(j.effective_date)}</td>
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
  const histList = (j) => (j.logs.length ? `<ul class="ds-hist">${j.logs.map((l) => `<li><span class="badge ${isFinal(l.status) ? 'ok' : 'info'}">${esc(l.status)}</span>
    <span class="muted">${fmtDate(new Date(l.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }))} ${logLine(l)}</span>${l.note ? `<span>${esc(l.note)}</span>` : ''}
    <button class="btn sm" type="button" data-photo="${l.id}" aria-label="รูป ${esc(l.status)} ${hhmm(l.at)}">รูป</button></li>`).join('')}</ul>`
    : '<p class="muted" style="margin: 0">ยังไม่มีสถานะ</p>');
  const tripTitle = (j) => `${esc(j.drivers.code)} ${esc(j.drivers.name.trim())} · ${esc(j.job_no)} · ${esc(j.bl_no || '')}`;

  function openUpdate(j) {
    let pick = null;
    let file = null;
    const dlg = openDialog(`<form novalidate>${closeBtn}
        <h2 id="dlg-h">อัปเดตสถานะตู้ ${esc(j.container_no || j.job_no)}</h2>
        <p class="muted" style="margin: 0">${tripTitle(j)}</p>
        <div class="ds-pick" role="group" aria-label="สถานะตู้">${JOB_STATUS.map((k) => `<button type="button" data-pick="${k}" aria-pressed="false">${k}</button>`).join('')}</div>
        <div class="field"><label for="dlg-file">รูปหน้างาน</label><input id="dlg-file" type="file" accept="image/*"></div>
        <div class="ds-photo" id="dlg-prev"></div>
        <div class="field"><label for="dlg-note">หมายเหตุ</label><input class="in" id="dlg-note" placeholder="ไม่บังคับ"></div>
        <button class="btn orange" type="submit" id="dlg-save" disabled>บันทึก</button>
        <p class="muted" style="margin: 0" id="dlg-hint">เลือกสถานะและแนบรูปหน้างานก่อนบันทึก</p>
        <h3 style="margin: 4px 0 0; font-size: 14px">ประวัติ</h3>${histList(j)}</form>`, 'dlg-h');
    const save = dlg.querySelector('#dlg-save');
    const ready = () => { save.disabled = !(pick && file); dlg.querySelector('#dlg-hint').hidden = !save.disabled; };
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (b) {
        pick = b.dataset.pick;
        for (const x of dlg.querySelectorAll('[data-pick]')) x.setAttribute('aria-pressed', String(x === b));
        return ready();
      }
      const ph = e.target.closest('[data-photo]');
      if (ph) showPhoto(j, j.logs.find((l) => l.id === ph.dataset.photo));
    });
    dlg.querySelector('#dlg-file').addEventListener('change', (e) => {
      const prev = dlg.querySelector('#dlg-prev');
      prev.querySelector('img') && URL.revokeObjectURL(prev.querySelector('img').src);
      file = e.target.files[0] || null;
      prev.innerHTML = file ? `<img src="${URL.createObjectURL(file)}" alt="ตัวอย่างรูปหน้างาน"><span class="muted">${esc(file.name)}</span>` : '';
      ready();
    });
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pick || !file) return;
      save.disabled = true;
      save.textContent = 'กำลังบันทึก…';
      busy = true;
      try {
        const blob = await shrinkPhoto(file);
        const path = `${j.id}/${crypto.randomUUID()}.jpg`;
        const up = await sb.storage.from('site-photos').upload(path, blob, { contentType: 'image/jpeg' });
        if (up.error) throw up.error;
        await rpc('job_status_add', { p_job: j.id, p_status: pick, p_photo: path, p_note: dlg.querySelector('#dlg-note').value.trim() || null });
        toast(`บันทึกสถานะแล้ว · ${pick} · ${j.container_no || j.job_no}`, 'ok');
        dlg.close();
      } catch (err) {
        toastError(err);
        save.textContent = 'บันทึก';
        ready();
      }
      busy = false;
      await load();
    });
  }

  function openHistory(j) {
    const dlg = openDialog(`${closeBtn}<div style="padding: 18px 20px; display: flex; flex-direction: column; gap: 10px">
      <h2 id="hist-h">ประวัติสถานะตู้ ${esc(j.container_no || j.job_no)}</h2><p class="muted" style="margin: 0">${tripTitle(j)}</p>${histList(j)}</div>`, 'hist-h');
    dlg.addEventListener('click', (e) => {
      const ph = e.target.closest('[data-photo]');
      if (ph) showPhoto(j, j.logs.find((l) => l.id === ph.dataset.photo));
    });
  }

  async function showPhoto(j, l) {
    if (!l) return;
    const { data, error } = await sb.storage.from('site-photos').createSignedUrl(l.photo_path, 300);
    if (error) return toastError(error);
    openDialog(`${closeBtn}<div style="padding: 18px 20px; display: flex; flex-direction: column; gap: 10px">
      <h2 id="pv-h">รูปหน้างาน ${esc(j.container_no || j.job_no)} · ${esc(l.status)}</h2>
      <img src="${esc(data.signedUrl)}" alt="รูปหน้างาน ${esc(l.status)}" style="width: 100%; border-radius: 8px; border: 1px solid var(--line)">
      <p class="muted" style="margin: 0">${fmtDate(new Date(l.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }))} ${logLine(l)}${l.note ? ` · ${esc(l.note)}` : ''}</p>
      <a class="btn sm" href="${esc(data.signedUrl)}" target="_blank" rel="noopener">เปิดรูปขนาดเต็ม</a></div>`, 'pv-h');
  }

  // ---------- เหตุการณ์ ----------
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
    if (b.dataset.photo) {
      const j = trips.find((x) => x.logs.some((l) => l.id === b.dataset.photo));
      return j && showPhoto(j, j.logs.find((l) => l.id === b.dataset.photo));
    }
    const td = b.closest('td[data-day][data-drv]');
    if (td) return select(td.dataset.drv, td.dataset.day);
    if (b.dataset.shift != null) {
      const s = Number(b.dataset.shift);
      start = s === 0 ? todayBkk() : addDays(start, s);
      syncUrl();
      return load();
    }
    if (b.dataset.unsel != null) {
      sel = draft = null;
      renderGrid();
      return renderSide();
    }
    if (b.dataset.set) {
      draft.pick = b.dataset.set;
      for (const x of root.querySelectorAll('[data-set]')) x.setAttribute('aria-pressed', String(x === b));
      root.querySelector('#f-note').hidden = draft.pick === 'ว่างงาน';
      return;
    }
    if (b.dataset.send) return send(b.dataset.send, b);
  }

  function onInput(e) {
    if (!draft) return;
    if (e.target.id === 'ds-note') draft.note = e.target.value;
    if (e.target.id === 'ds-to') draft.to = e.target.value;
  }
  function onChange(e) {
    if (e.target.id === 'ds-date' && isDate(e.target.value)) {
      day = e.target.value;
      syncUrl();
      load();
    }
  }
  function onSubmit(e) {
    if (!e.target.matches('.ds-form')) return;
    e.preventDefault();
    if (sel && draft && !busy) save();
  }

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);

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
  for (const table of ['driver_day_status', 'driver_rosters', 'jobs', 'plan_days', 'job_status_logs']) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table }, refresh);
  }
  ch.subscribe();

  syncUrl();
  load();
  return {
    destroy() {
      alive = false;
      clearTimeout(timer);
      sb.removeChannel(ch);
      root.removeEventListener('click', onClick);
      root.removeEventListener('input', onInput);
      root.removeEventListener('change', onChange);
      root.removeEventListener('submit', onSubmit);
    },
  };
}
