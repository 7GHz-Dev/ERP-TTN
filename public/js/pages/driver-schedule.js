// จัดการ พขร. › แท็บ 1 ตารางงาน พขร. บริษัท (docs/superpowers/specs/2026-12-14-driver-management-design.md)
// มุมมอง "ตั้งค่าวันถัดไป": Fleet Officer ตั้ง ว่างงาน / ลางาน / ซ่อมรถ ของแต่ละคน (บันทึกทันที) → ส่งยืนยันให้ Senior Fleet
//   ส่งแล้ว คนว่างขึ้น "พร้อมรับงาน" และเป็นรถบริษัทกลุ่มเดียวที่แพลนวันนั้นเลือกได้ · แก้หลังส่งมีผลกับ Senior ทันที
//   มีงาน / ต่อเที่ยว คำนวณสดจากแพลน (lib/driverDay.js) เปลี่ยนไม่ได้ · วันที่ผ่านมาแล้วอ่านอย่างเดียว · ด้านล่างเป็นตาราง 14 วัน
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
const DAYS = 14;
const DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const parts = (iso) => {
  const dt = new Date(`${iso}T00:00:00Z`);
  return { d: dt.getUTCDate(), m: MON[dt.getUTCMonth()], w: DOW[dt.getUTCDay()], sun: dt.getUTCDay() === 0 };
};
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const hhmm = (ts) => new Date(ts).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
const ddmm = (iso) => fmtDate(iso).slice(0, 5);
const BACK = 3;   // สถานะงานวันนี้: ตู้ย้อนหลังที่ยังไม่คืนตู้ (1 เที่ยวใช้ 2 วัน · เผื่อเที่ยวที่ช้า)

export function mount(root, { user }) {
  const canEdit = hasRole(user.role, 'readiness', 'admin');
  const params = new URL(location.href).searchParams;
  let view = params.get('view') === 'today' ? 'today' : 'next';
  const defaultDay = (v) => (v === 'today' ? todayBkk() : addDays(todayBkk(), 1));
  let day = isDate(params.get('date')) ? params.get('date') : defaultDay(view);
  let start = addDays(day, -1);   // วันแรกของตาราง 14 วัน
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
    url.searchParams.set('date', day);
    history.replaceState(null, '', url);
  }

  async function load() {
    const my = ++seq;
    if (view !== 'next') return loadToday(my);
    if (day < start || day > addDays(start, DAYS - 1)) start = addDays(day, -1);
    const from = addDays(start, -1);
    const to = addDays(start, DAYS);
    const [dv, jb, pd, st, ro] = await Promise.all([
      sb.from('drivers').select('*, heads(plate, province, trailers(plate, province))').eq('kind', 'company').eq('employment', 'employed')
        .eq('active', true).order('code'),
      sb.from('jobs').select('driver_id, effective_date, bl_no, job_no').eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null)
        .gte('effective_date', from).lte('effective_date', to),
      sb.from('plan_days').select('plan_date, status').gte('plan_date', from).lte('plan_date', to),
      sb.from('driver_day_status').select('driver_id, day, status, note').gte('day', from).lte('day', to),
      sb.from('driver_rosters').select('day, sent_at, by_name').gte('day', from).lte('day', to),
    ]);
    if (!alive || my !== seq) return;
    const err = [dv, jb, pd, st, ro].find((r) => r.error);
    if (err) return toastError(err.error);
    drivers = dv.data;
    const confirmed = new Set(pd.data.filter((p) => p.status === 'confirmed').map((p) => p.plan_date));
    rosterRows = ro.data;
    ctx = {
      jobs: jb.data,
      pickups: jb.data.filter((j) => confirmed.has(j.effective_date)).map((j) => ({ driver_id: j.driver_id, date: j.effective_date })),
      off: st.data,
      rosters: new Set(ro.data.map((r) => r.day)),
    };
    renderNext();
  }

  // ---------- โครงหน้า ----------
  function frame(inner) {
    const t = todayBkk();
    const chips = view === 'next' ? [1, 2].map((i) => addDays(t, i)).map((d, i) =>
      `<button type="button" class="chip" data-go="${d}" aria-pressed="${d === day}">${i ? 'มะรืน' : 'พรุ่งนี้'} · ${ddmm(d)}</button>`).join('') : '';
    root.innerHTML = `
      <div class="ds-bar">
        <div class="seg" role="group" aria-label="มุมมองตารางงาน">
          <button type="button" data-view="next" aria-pressed="${view === 'next'}">ตั้งค่าวันถัดไป</button>
          <button type="button" data-view="today" aria-pressed="${view === 'today'}">สถานะงานวันนี้</button>
        </div>
        <div class="field"><label for="ds-date">วันที่</label><input class="in" type="date" id="ds-date" value="${day}"></div>
        ${chips}
        <span class="grow"></span>
        <span id="ds-sent"></span>
      </div>
      ${inner}`;
  }

  // ---------- ตั้งค่าวันถัดไป ----------
  const editableDay = () => canEdit && day >= todayBkk();
  function stateBadge(s) {
    if (s.kind === 'job') return `<span class="badge info">มีงาน · ${esc([...new Set(s.jobs.map((j) => j.bl_no || j.job_no))].join(', '))}</span>`;
    if (s.kind === 'trip') return `<span class="badge">ไม่ว่าง · ${s.date < day ? `ต่อเที่ยวจาก ${ddmm(s.date)}` : `มีงานรับตู้ ${ddmm(s.date)}`}</span>`;
    if (s.kind === 'off') return `<span class="badge ${s.status === 'ลางาน' ? 'err' : 'warn'}">${esc(s.status)}</span>`;
    return s.ready ? '<span class="badge ok">พร้อมรับงาน</span>' : '<span class="badge">ว่างงาน</span>';
  }

  function renderNext() {
    const p = parts(day);
    const sent = rosterRows.find((r) => r.day === day);
    const edit = editableDay();
    const states = drivers.map((d) => [d, dayState(d.id, day, ctx)]);
    const n = (k) => states.filter(([, s]) => (k === 'busy' ? s.kind === 'job' || s.kind === 'trip' : k === 'free' ? s.kind === 'free' : s.kind === 'off' && s.status === k)).length;
    frame(`
      <section class="card">
        <div class="hd"><div class="grow"><h2>สถานะ พขร. บริษัท · ${p.w} ${p.d} ${p.m} ${Number(day.slice(0, 4)) + 543}</h2>
          <p class="muted">${edit ? 'กดสถานะแล้วบันทึกทันที · ส่งยืนยันแล้ว คนว่างงานขึ้น "พร้อมรับงาน" ให้ Senior Fleet เลือกจัดเข้าแพลนวันนั้น · แก้หลังส่งมีผลทันที'
            : 'ดูอย่างเดียว · Fleet Officer ตั้งสถานะและส่งยืนยันให้ Senior Fleet'}</p></div></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>No.</th><th>พขร.</th><th>ทะเบียนรถ (หัว - หาง)</th><th>โทรศัพท์</th><th>สถานะ</th>
          ${edit ? '<th>ตั้งค่า</th>' : ''}<th>หมายเหตุ</th></tr></thead>
        <tbody id="ds-rows">${states.map(([d, s], i) => {
          const settable = edit && (s.kind === 'off' || s.kind === 'free');
          const cur = s.kind === 'off' ? s.status : 'ว่างงาน';
          const note = s.kind === 'off' ? s.note || '' : '';
          return `<tr data-drv="${d.id}">
            <td><span class="mono muted">${i + 1}</span></td><td class="nw"><span class="mono muted">${esc(d.code)}</span> · <b>${esc(d.name.trim())}</b></td>
            <td><span class="mono">${esc(platesOf(d) || '–')}</span></td><td><span class="mono nw">${esc((d.phone || '–').trim())}</span></td>
            <td>${stateBadge(s)}</td>
            ${edit ? `<td>${settable ? `<div class="ds-set" role="group" aria-label="ตั้งสถานะ ${esc(d.code)}">${DAY_STATUS.map((k) =>
              `<button type="button" data-set="${k}" aria-pressed="${k === cur}">${k}</button>`).join('')}</div>` : '<span class="muted">–</span>'}</td>
              <td>${settable && s.kind === 'off' ? `<input class="in ds-note" data-note aria-label="หมายเหตุ ${esc(d.code)}" value="${esc(note)}" placeholder="ไม่บังคับ">` : ''}</td>`
              : `<td>${esc(note)}</td>`}
          </tr>`;
        }).join('') || `<tr><td colspan="${edit ? 7 : 6}" class="empty">ยังไม่มี พขร. รถบริษัท</td></tr>`}</tbody></table></div>
        <div class="bd ds-foot">
          <span>${sent ? 'พร้อมรับงาน' : 'ว่างงาน'} <b>${n('free')}</b></span><span>ลางาน <b>${n('ลางาน')}</b></span><span>ซ่อมรถ <b>${n('ซ่อมรถ')}</b></span>
          <span>มีงาน / ไม่ว่าง <b>${n('busy')}</b></span><span class="grow"></span>
          ${edit && !sent ? '<button class="btn orange" type="button" id="ds-send">ส่งยืนยันให้ Senior Fleet →</button>' : ''}
        </div>
      </section>
      <section class="card">
        <div class="hd"><div class="grow"><h2>ตาราง 14 วัน</h2><p class="muted">กดช่องวันเพื่อเปิดวันนั้นด้านบน</p></div>
          <span class="fd-legend"><span><i class="x lv"></i>ลางาน</span><span><i class="x rp"></i>ซ่อมรถ</span><span><i class="x jb"></i>มีงาน (วันรับตู้)</span>
            <span><i class="x jb2"></i>ต่อเที่ยว</span><span><i class="sent-dot"></i>ส่งยืนยันแล้ว</span></span></div>
        <div class="bd row" style="padding-top: 8px; padding-bottom: 8px; gap: 10px">
          <span class="fd-range" role="group" aria-label="ช่วงวันที่">
            <button class="btn sm" type="button" data-shift="-7" aria-label="ย้อน 7 วัน">‹</button>
            <button class="btn sm" type="button" data-shift="0">วันนี้</button>
            <button class="btn sm" type="button" data-shift="7" aria-label="ถัดไป 7 วัน">›</button>
          </span><b id="range"></b>
        </div>
        <div class="tbl-wrap"><table class="dgrid" aria-label="ตารางงาน พขร. บริษัท 14 วัน"><thead id="g-head"></thead><tbody id="g-rows"></tbody></table></div>
      </section>`);
    root.querySelector('#ds-sent').innerHTML = sent
      ? `<span class="badge ok">ส่งให้ Senior แล้ว ${hhmm(sent.sent_at)}${sent.by_name ? ` · ${esc(sent.by_name)}` : ''}</span>`
      : `<span class="badge warn">ยังไม่ส่ง${day < todayBkk() ? '' : 'ให้ Senior'}</span>`;
    renderGrid();
  }

  function renderGrid() {
    const t = todayBkk();
    const days = Array.from({ length: DAYS }, (_, i) => addDays(start, i));
    const a = parts(days[0]);
    const b = parts(days[DAYS - 1]);
    root.querySelector('#range').textContent = `${a.d} ${a.m} – ${b.d} ${b.m}`;
    root.querySelector('#g-head').innerHTML = `<tr><th scope="col">พขร.</th>${days.map((iso) => {
      const p = parts(iso);
      const cls = [iso === t && 'today', p.sun && 'sun', iso === day && 'sel'].filter(Boolean).join(' ');
      return `<th scope="col" class="${cls}" aria-label="${fmtDate(iso)}"><span class="mono">${p.d}</span>${ctx.rosters.has(iso) ? ' <i class="sent-dot" title="ส่งยืนยันแล้ว"></i>' : ''}<small>${iso === t ? 'วันนี้' : p.w}</small></th>`;
    }).join('')}</tr>`;
    const cell = (d, iso) => {
      const cls = [iso === t && 'today', iso === day && 'sel'].filter(Boolean).join(' ');
      const td = `data-day="${iso}" data-drv="${d.id}"${cls ? ` class="${cls}"` : ''}`;
      const o = ctx.off.find((x) => x.driver_id === d.id && x.day === iso);
      if (o) return `<td ${td} title="${esc(`${o.status}${o.note ? ` · ${o.note}` : ''}`)}"><i class="x ${o.status === 'ลางาน' ? 'lv' : 'rp'}"></i></td>`;
      const j = ctx.jobs.filter((x) => x.driver_id === d.id && x.effective_date === iso);
      if (j.length) return `<td ${td} title="${esc(`มีงาน · ${j.map((x) => x.bl_no || x.job_no).join(', ')}`)}"><i class="x jb"></i></td>`;
      if (ctx.pickups.some((x) => x.driver_id === d.id && x.date === addDays(iso, -1))) return `<td ${td} title="ต่อเที่ยวจากวันรับตู้"><i class="x jb2"></i></td>`;
      return `<td ${td}></td>`;
    };
    root.querySelector('#g-rows').innerHTML = drivers.map((d) =>
      `<tr><th scope="row" title="${esc(d.name)}"><small>${esc(d.code)}</small>${esc(d.name.trim())}</th>${days.map((iso) => cell(d, iso)).join('')}</tr>`).join('')
      || `<tr><td colspan="${DAYS + 1}" class="empty">ยังไม่มี พขร.</td></tr>`;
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
  async function go(d) {
    day = d;
    syncUrl();
    await load();
  }

  async function setStatus(tr, status) {
    const note = tr.querySelector('[data-note]');
    busy = true;
    for (const b of tr.querySelectorAll('[data-set]')) b.disabled = true;
    try {
      await rpc('driver_day_set', { p_driver: tr.dataset.drv, p_day: day, p_status: status, p_note: status === 'ว่างงาน' ? null : note?.value || null });
    } catch (err) { toastError(err); }
    busy = false;
    await load();
  }

  async function onClick(e) {
    const b = e.target.closest('button, td[data-day]');
    if (!b) return;
    if (b.dataset.view && b.dataset.view !== view) {
      view = b.dataset.view;
      day = defaultDay(view);
      syncUrl();
      return load();
    }
    if (b.dataset.go) return go(b.dataset.go);
    if (b.dataset.update) return tripOf(b.dataset.update) && openUpdate(tripOf(b.dataset.update));
    if (b.dataset.hist) return tripOf(b.dataset.hist) && openHistory(tripOf(b.dataset.hist));
    if (b.dataset.photo) {
      const j = trips.find((x) => x.logs.some((l) => l.id === b.dataset.photo));
      return j && showPhoto(j, j.logs.find((l) => l.id === b.dataset.photo));
    }
    if (b.matches('td[data-day]')) return go(b.dataset.day);
    if (b.dataset.shift != null) {
      const s = Number(b.dataset.shift);
      start = s === 0 ? addDays(todayBkk(), -1) : addDays(start, s);
      return renderGrid();
    }
    if (b.dataset.set) {
      if (b.getAttribute('aria-pressed') === 'true') return;
      return setStatus(b.closest('tr[data-drv]'), b.dataset.set);
    }
    if (b.id === 'ds-send') {
      b.disabled = true;
      try {
        await rpc('driver_roster_send', { p_day: day });
        toast(`ส่งรายชื่อพร้อมรับงาน ${fmtDate(day)} ให้ Senior Fleet แล้ว`, 'ok');
      } catch (err) { toastError(err); }
      return load();
    }
  }

  async function onChange(e) {
    if (e.target.id === 'ds-date' && isDate(e.target.value)) return go(e.target.value);
    if (e.target.matches('[data-note]')) {
      const tr = e.target.closest('tr[data-drv]');
      const cur = tr.querySelector('[data-set][aria-pressed="true"]')?.dataset.set;
      if (cur && cur !== 'ว่างงาน') await setStatus(tr, cur);
    }
  }
  function onKey(e) {
    if (e.key === 'Enter' && e.target.matches('[data-note]')) { e.preventDefault(); e.target.blur(); }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKey);

  // ---------- Realtime: Senior จัด / ยกเลิกแพลน · Officer คนอื่นตั้งสถานะ / ส่งยืนยัน ----------
  let timer;
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (busy || document.activeElement?.matches?.('[data-note]')) return refresh();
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
      root.removeEventListener('change', onChange);
      root.removeEventListener('keydown', onKey);
    },
  };
}
