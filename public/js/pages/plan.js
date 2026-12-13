// STEP 1 · Transport plan: Job TR ที่ Sale ตรวจ Draft แล้ว (หรือส่งบัญชีแล้ว) ของวันรับตู้ที่เลือก จัดกลุ่มตาม BL → จับคู่คนขับ → บันทึกร่าง / ยืนยันส่งงาน / แก้ไข
// ERP KOLA ขอยกเลิกแพลน: งานติดป้าย + ปุ่ม "ยกเลิกแพลน" (Fleet กดก่อน) → งานกลับไปแท็บ 2 ของ Sale ให้ยืนยันอีกครั้ง
// ชิป "รถว่าง N คัน" ของวันที่เลือกและอีก 2 วัน (สูตรใน lib/freeTrucks.js) · ปุ่ม "เช็คพขร. รถบริษัท" เปิดหน้าเช็คความพร้อมเป็นหน้าต่างทับหน้าแพลน
// (?view=check ยังเปิดเป็นหน้าเต็มได้) · บันทึกแพลนแล้วคัดลอกข้อความส่ง SHIPME (ทั้ง BL) / ส่งให้ พขร. รายคน (สูตรใน lib/planText.js)
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, el, toast, toastError, confirmDialog } from '../ui.js';
import { todayBkk, addDays, fmtDate } from '../lib/dates.js';
import { freeCompanyDrivers } from '../lib/freeTrucks.js';
import { platesOf, shipmeText, driverText } from '../lib/planText.js';
import { shipperOf } from '../lib/jobs.js';
import { hasRole } from '../lib/roles.js';
import { parseKg } from '../lib/weight.js'; // Shipper ที่ ERP KOLA ส่งมา · งานที่เปิดเองที่ TTN ไม่มี

const { user } = await initPage({ page: 'plan' });
const root = document.getElementById('root');
const url = new URL(location.href);
const canEdit = hasRole(user.role, 'planner', 'admin');    // Senior Fleet (+ Fleet Manager): จับคู่ / บันทึก / ยืนยันแพลน
const canWeigh = hasRole(user.role, 'readiness', 'admin'); // Fleet Officer (+ Fleet Manager): กรอกน้ำหนักจริง
const DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const dow = (iso) => DOW[new Date(`${iso}T00:00:00Z`).getUTCDay()];
const IN_PLAN = ['checked', 'sent'];   // งานที่อยู่ใน Transport plan: Sale ตรวจ Draft แล้ว (ยังไม่ส่งบัญชี) / ส่งบัญชีแล้ว
const fmtNum = (n) => (n == null || n === '' ? '–' : Number(n).toLocaleString('en-US'));
const kgText = (kg) => (kg == null ? '' : Number(kg).toLocaleString('en-US'));
const whenText = (ts) => new Date(ts).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' });

if (url.searchParams.get('view') === 'check') {
  try {
    const mod = await import('./readiness.js');
    await mod.mount(root, { user, date: url.searchParams.get('date') || todayBkk() });
  } catch (e) {
    console.error(e);
    root.innerHTML = '<div class="page-head"><div class="t"><h1>เช็คความพร้อม พขร.</h1></div></div><p class="muted">หน้านี้กำลังสร้าง</p>';
  }
} else {
  await mountPlan();
}

async function mountPlan() {
  let day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : todayBkk();
  let jobs = [];
  let drivers = [];
  let planDay = null;
  let fleetCtx = {};
  let serviceTypes = [];
  let cancelDays = [];   // วันที่มีคำขอยกเลิกแพลนจาก KOLA ค้างอยู่ [{ date, n }]
  const assign = new Map(); // job_id -> driver_id (ร่างในหน้าจอ)
  const svc = new Map(); // job_id -> plan_service_type
  let dirty = false;
  let openFor = null; // job_id ของช่องคนขับที่เปิดรายการอยู่

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 12px">
      <div class="t"><small>STEP ที่ 1 · งานลากตู้ที่ Sale ตรวจ Draft แล้ว จับคู่คนขับตามวันรับตู้ · ยืนยันแล้วล็อกแพลนของวันนั้น</small><h1>Transport plan</h1></div>
      <button class="btn orange" type="button" id="to-check">เช็คพขร. รถบริษัท</button>
    </div>
    <div class="datebar">
      <button class="btn sm" type="button" id="prev" aria-label="วันก่อนหน้า">‹</button>
      <input class="in" type="date" id="date" aria-label="วันรับตู้">
      <button class="btn sm" type="button" id="next" aria-label="วันถัดไป">›</button>
      <button class="btn sm" type="button" id="today">วันนี้</button>
      <span class="grow"></span>
      <div class="row" id="chips" style="gap: 6px"></div>
    </div>
    <div id="notice"></div>
    <div id="cancel-notice"></div>
    <section class="card"><div class="tbl-wrap"><table class="tbl" style="min-width: 1520px">
      <thead><tr><th>Job No. / Container No.</th><th>Shipper</th><th>Service Type</th><th>ETA</th><th>วันที่รับตู้</th><th class="num">น้ำหนักตามเอกสาร</th>
        <th class="num">น้ำหนักจริง</th><th>สายเรือ</th><th>ต้นทาง</th><th>เลขท่าเรือ</th><th>ปลายทาง</th><th>ชิปปิ้ง</th><th class="drv">คนขับ</th></tr></thead>
      <tbody id="rows"></tbody></table></div></section>
    <div class="foot">
      <span id="plan-status" class="badge"></span><span class="muted" id="plan-meta" style="font-size: 12px"></span><span class="grow"></span>
      <span id="plan-count" class="muted" style="font-size: 13px"></span>
      ${canEdit ? `<button class="btn" type="button" id="save">บันทึกร่าง</button>
        <button class="btn" type="button" id="reopen">แก้ไข</button>
        <button class="btn orange" type="button" id="confirm">ยืนยันส่งงาน</button>` : ''}
    </div>
    <ul id="dd" role="listbox" aria-label="เลือกคนขับ" hidden></ul>`;
  const $ = (s) => root.querySelector(s);
  const dd = $('#dd');

  const locked = () => planDay?.status === 'confirmed' || !canEdit;
  const labelOf = (d) => `${d.code} ${d.name.trim()}`; // ทะเบียนและเบอร์โทรอยู่บรรทัดใต้ช่อง
  const driverById = (id) => drivers.find((d) => d.id === id);
  // น้ำหนักจริง: Fleet Officer / Manager กรอกได้ (บันทึกทันที) · คนอื่นเห็นเป็นตัวเลข · ชี้ = ใครกรอกเมื่อไร
  const weightTitle = (w) => (w ? ` title="กรอกโดย ${esc(w.by_name || '-')} · ${esc(whenText(w.at))}"` : '');
  const weightCell = (x) => (canWeigh
    ? `<input class="in wt" data-weight="${x.id}" inputmode="decimal" aria-label="น้ำหนักจริง ${esc(x.job_no)}" value="${esc(kgText(x.job_weights?.kg))}"${weightTitle(x.job_weights)}>`
    : `<span data-weight-text${weightTitle(x.job_weights)}>${fmtNum(x.job_weights?.kg)}</span>`);
  function patchWeight(jobId, w) {
    const x = jobs.find((j) => j.id === jobId);
    if (!x) return;
    x.job_weights = w;
    const cell = root.querySelector(`tr[data-job="${jobId}"] [data-weight], tr[data-job="${jobId}"] [data-weight-text]`);
    if (!cell || cell === document.activeElement) return; // กำลังพิมพ์ช่องนี้อยู่ ไม่ทับ
    cell.outerHTML = weightCell(x);
  }
  const kindBadge = (d) => (d.kind === 'partner' ? '<span class="badge partner">รถร่วม</span>' : '<span class="badge navy">รถบริษัทฯ</span>');
  // คัดลอกได้เมื่อคนขับของแถวนั้นบันทึกแล้ว (ที่เลือกบนจอ = ที่บันทึกไว้)
  const saved = (x) => (x.driver_id || null) === (assign.get(x.id) || null);
  function groupsOf() {
    const groups = [];
    for (const x of jobs) {
      const k = x.bl_no || `— ${x.job_no}`;
      let g = groups.find((y) => y.k === k);
      if (!g) groups.push((g = { k, list: [] }));
      g.list.push(x);
    }
    return groups;
  }
  // กลุ่ม BL ในรูปที่ lib/planText.js ใช้ · คนขับ = ที่บันทึกแล้ว
  const textGroup = (g) => ({
    bl: g.list[0].bl_no, port: g.list[0].pod, destination: g.list[0].destination,
    rows: g.list.map((x) => ({ job_id: x.id, container_no: x.container_no, driver: x.driver_id ? driverById(x.driver_id) : null })),
  });

  async function load() {
    const from = addDays(day, -1);
    const to = addDays(day, 3);
    const [j, pd, near, pds, dv, un, rr, lk, pc] = await Promise.all([
      sb.from('jobs').select('*, job_weights(kg, by_name, at)').eq('kind', 'TR').in('status', IN_PLAN).eq('effective_date', day).order('bl_no').order('job_no'),
      sb.from('plan_days').select('*').eq('plan_date', day).maybeSingle(),
      sb.from('jobs').select('driver_id, effective_date').eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null)
        .gte('effective_date', from).lte('effective_date', to),
      sb.from('plan_days').select('plan_date, status').gte('plan_date', from).lte('plan_date', to),
      sb.from('drivers').select('*, heads(plate, province, trailers(plate, province))').order('code'),
      sb.from('driver_unavailability').select('driver_id, date_from, date_to').lte('date_from', addDays(day, 2)).gte('date_to', day),
      sb.from('readiness_rounds').select('id, plan_date, sent_at, readiness_items(driver_id, result)').gte('plan_date', day).lte('plan_date', addDays(day, 2))
        .order('sent_at', { ascending: false }),
      sb.from('lookups').select('label').eq('kind', 'service_type').eq('active', true).order('sort'),
      sb.from('jobs').select('effective_date').eq('kind', 'TR').eq('plan_cancel', 'requested'),
    ]);
    const err = [j, pd, near, pds, dv, un, rr, lk, pc].find((r) => r.error);
    if (err) return toastError(err.error);
    jobs = j.data;
    planDay = pd.data;
    drivers = dv.data;
    serviceTypes = lk.data.map((x) => x.label);
    const perDay = new Map();
    for (const x of pc.data) perDay.set(x.effective_date, (perDay.get(x.effective_date) || 0) + 1);
    cancelDays = [...perDay].map(([date, n]) => ({ date, n })).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const confirmedDays = new Set(pds.data.filter((p) => p.status === 'confirmed').map((p) => p.plan_date));
    const latest = {};
    for (const r of rr.data) latest[r.plan_date] ||= r;
    fleetCtx = {
      drivers,
      pickups: near.data.filter((x) => confirmedDays.has(x.effective_date)).map((x) => ({ driver_id: x.driver_id, date: x.effective_date })),
      unavailability: un.data,
      notReadyOn: (d) => (latest[d]?.readiness_items || []).filter((i) => i.result === 'not_ready').map((i) => i.driver_id),
    };
    assign.clear();
    svc.clear();
    for (const x of jobs) { assign.set(x.id, x.driver_id || null); svc.set(x.id, x.plan_service_type || x.service_type || ''); }
    dirty = false;
    $('#notice').innerHTML = '';
    render();
  }

  const freeOn = (d) => freeCompanyDrivers(d, { ...fleetCtx, notReady: fleetCtx.notReadyOn(d) });

  function render() {
    $('#date').value = day;
    const t = todayBkk();
    const name = (d) => (d === t ? 'วันนี้' : d === addDays(t, 1) ? 'พรุ่งนี้' : d === addDays(t, 2) ? 'มะรืน' : `${dow(d)} ${fmtDate(d).slice(0, 5)}`);
    $('#chips').innerHTML = [0, 1, 2].map((i) => addDays(day, i)).map((d) =>
      `<button type="button" class="chip" data-chip="${d}" aria-pressed="${d === day}">${name(d)} · รถว่าง <b>${freeOn(d).length}</b> คัน</button>`).join('');

    // คำขอยกเลิกแพลนจาก ERP KOLA ที่ยังค้าง (ทุกวัน) — กดวันที่เพื่อไปดู
    $('#cancel-notice').innerHTML = cancelDays.length ? `<div class="banner err row" style="margin-bottom: 10px"><b>ERP KOLA ขอยกเลิกแพลน</b>
      <span>กด "ยกเลิกแพลน" ที่ตู้นั้น แล้ว Sale จะยืนยันอีกครั้งที่หน้า Draft ใบแจ้งหนี้ ·</span>
      ${cancelDays.map((c) => `<button type="button" class="chip" data-chip="${esc(c.date || '')}"${c.date ? '' : ' disabled'}>${c.date ? fmtDate(c.date) : 'ไม่มีวันรับตู้'} · ${c.n} ตู้</button>`).join('')}</div>` : '';

    const groups = groupsOf();
    const dis = locked() ? ' disabled' : '';
    $('#rows').innerHTML = groups.length ? groups.map((g) => {
      const f = g.list[0];
      const canCopy = g.list.every(saved) && g.list.some((x) => x.driver_id);
      return `<tr class="grp" data-bl="${esc(g.k)}"><td colspan="12">${esc(g.k)} · ${esc(f.customer || '')} · PIC ${esc(f.pic || '–')} · ${g.list.length} ตู้</td>
          <td class="drv"><button class="btn sm" type="button" data-copy-bl="${esc(g.k)}"${canCopy ? '' : ' disabled title="จับคู่คนขับและบันทึกแพลนก่อน แล้วจึงคัดลอก"'}>คัดลอกส่ง SHIPME</button></td></tr>` +
        g.list.map((x) => {
          const dId = assign.get(x.id);
          const d = dId ? driverById(dId) : null;
          const st = svc.get(x.id);
          const opts = [...new Set([...serviceTypes, st].filter(Boolean))];
          const ask = x.plan_cancel === 'requested';
          return `<tr data-job="${x.id}"${ask ? ' class="ask-cancel"' : ''}>
            <td><div class="jobno">${esc(x.job_no)}</div><div class="box">${esc(x.container_no || '')}</div>
              ${ask ? `<div class="row" style="gap: 6px; margin-top: 4px"><span class="badge err">KOLA ขอยกเลิกแพลน</span>
                ${canEdit ? `<button class="btn sm danger" type="button" data-plan-cancel="${x.id}">ยกเลิกแพลน</button>` : ''}</div>` : ''}</td>
            <td>${esc(shipperOf(x))}</td>
            <td><select class="in" data-svc aria-label="Service Type ${esc(x.job_no)}"${dis}>${opts.map((o) => `<option${o === st ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></td>
            <td>${fmtDate(x.eta)}</td><td>${fmtDate(x.effective_date)}</td>
            <td class="num">${fmtNum(x.cargo_weight_kg)}</td><td class="num">${weightCell(x)}</td>
            <td>${esc(x.shipping_line || '')}</td><td>${esc(x.origin || '')}</td><td>${esc(x.pod || '')}</td><td>${esc(x.destination || '')}</td><td>${esc(x.shipping_agent || '')}</td>
            <td class="drv"><div class="cb">
              <input class="in" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dd" aria-label="คนขับ ${esc(x.job_no)}"
                placeholder="ค้นหาชื่อ / ทะเบียน / เบอร์" value="${esc(d ? labelOf(d) : '')}"${dis}>
              <button class="btn sm" type="button" data-clear aria-label="ล้างคนขับ ${esc(x.job_no)}"${dis || (d ? '' : ' disabled')}>×</button>
            </div>${d ? `<div class="picked">${kindBadge(d)}<span class="grow">${esc(platesOf(d))}${d.phone ? ` · <span class="nw">${esc(d.phone.trim())}</span>` : ''}</span>
              <button class="btn sm" type="button" data-copy-job="${x.id}" aria-label="คัดลอกข้อความให้ พขร. ${esc(x.job_no)}"${saved(x) ? '' : ' disabled title="บันทึกแพลนก่อน แล้วจึงคัดลอก"'}>คัดลอกให้ พขร.</button></div>` : ''}</td></tr>`;
        }).join('');
    }).join('') : `<tr><td colspan="13" class="muted">ไม่มีงานลากตู้ที่ Sale ตรวจแล้วสำหรับวันรับตู้ ${fmtDate(day)}</td></tr>`;

    const st = planDay?.status;
    const pill = $('#plan-status');
    pill.textContent = st === 'confirmed' ? 'ยืนยันแล้ว' : st === 'draft' ? 'ร่าง' : 'ใหม่';
    pill.className = `badge ${st === 'confirmed' ? 'ok' : st === 'draft' ? 'warn' : 'info'}`;
    const when = (ts) => (ts ? new Date(ts).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' }) : '');
    $('#plan-meta').textContent = st === 'confirmed' ? `ยืนยันเมื่อ ${when(planDay.confirmed_at)}` : planDay?.saved_at ? `บันทึกล่าสุด ${when(planDay.saved_at)}` : '';
    const n = jobs.filter((x) => assign.get(x.id)).length;
    $('#plan-count').textContent = jobs.length ? `จับคู่แล้ว ${n}/${jobs.length} ตู้` : '';
    if (canEdit) {
      $('#save').hidden = st === 'confirmed';
      $('#confirm').hidden = st === 'confirmed';
      $('#reopen').hidden = st !== 'confirmed';
      $('#save').disabled = $('#confirm').disabled = !jobs.length;
    }
  }

  // ----- ช่องค้นหาคนขับ -----
  function options(jobId, q) {
    const used = new Set(jobs.filter((x) => x.id !== jobId).map((x) => assign.get(x.id)).filter(Boolean));
    const cur = assign.get(jobId);
    const free = freeOn(day).filter((d) => !used.has(d.id));
    const partners = drivers.filter((d) => d.kind === 'partner' && d.active !== false && !used.has(d.id));
    const list = [...free.map((d) => ({ d, tag: 'company' })), ...partners.map((d) => ({ d, tag: 'partner' }))];
    if (cur && !list.some((o) => o.d.id === cur)) list.unshift({ d: driverById(cur), tag: 'current' });
    const s = q.trim().toLowerCase().replace(/[\s-]/g, '');
    return list.filter((o) => o.d && (!s || [o.d.code, o.d.name, platesOf(o.d), o.d.phone].join(' ').toLowerCase().replace(/[\s-]/g, '').includes(s)));
  }

  function openList(input) {
    const tr = input.closest('tr[data-job]');
    openFor = tr.dataset.job;
    const list = options(openFor, input.dataset.typed === '1' ? input.value : '');
    let section = '';
    dd.innerHTML = list.length ? list.map((o) => {
      const head = o.tag !== section ? `<li class="sep" role="presentation">${o.tag === 'partner' ? 'รถร่วม' : o.tag === 'company' ? 'รถบริษัทที่ว่าง' : 'คนขับปัจจุบัน'}</li>` : '';
      section = o.tag;
      // ชื่อ + ป้ายประเภทรถ / ทะเบียนหัวลาก - หาง / เบอร์โทร · สถานะ
      const state = o.tag === 'company' ? '<span class="free">ว่าง</span>' : o.tag === 'current' ? '<span class="muted">จับคู่อยู่</span>' : '';
      const tel = [o.d.phone ? esc(o.d.phone.trim()) : '', state].filter(Boolean).join(' · ');
      return `${head}<li role="option" data-driver="${o.d.id}" aria-selected="${o.d.id === assign.get(openFor)}">
        <div class="o-name"><b>${esc(o.d.name.trim())}</b> ${kindBadge(o.d)}</div>
        <div class="o-plate">${esc(platesOf(o.d))}</div><div class="o-tel">${tel}</div></li>`;
    }).join('') : '<li class="sep" role="presentation">ไม่พบคนขับที่ว่าง</li>';
    const r = input.getBoundingClientRect();
    Object.assign(dd.style, { top: `${Math.min(r.bottom + 4, window.innerHeight - 240)}px`, left: `${Math.max(8, Math.min(r.left, window.innerWidth - 360))}px` });
    dd.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function closeList() {
    if (dd.hidden) return;
    dd.hidden = true;
    const input = openFor && root.querySelector(`tr[data-job="${openFor}"] [role="combobox"]`);
    if (input) {
      input.setAttribute('aria-expanded', 'false');
      const d = assign.get(openFor) && driverById(assign.get(openFor));
      input.value = d ? labelOf(d) : '';
      delete input.dataset.typed;
    }
    openFor = null;
  }

  function setDriver(jobId, driverId) {
    assign.set(jobId, driverId);
    dirty = true;
    openFor = null;
    dd.hidden = true;
    render();
  }

  root.addEventListener('focusin', (e) => { if (e.target.matches('[role="combobox"]') && !e.target.disabled) openList(e.target); });
  root.addEventListener('click', (e) => { if (e.target.matches('[role="combobox"]') && dd.hidden && !e.target.disabled) openList(e.target); });
  root.addEventListener('input', (e) => {
    if (e.target.matches('[role="combobox"]')) { e.target.dataset.typed = '1'; openList(e.target); }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-weight]')) {
      e.preventDefault();
      const all = [...root.querySelectorAll('[data-weight]')];
      const next = all[all.indexOf(e.target) + 1];
      if (next) { next.focus(); next.select(); } else e.target.blur();
      return;
    }
    if (e.key === 'Escape') return closeList();
    if (e.key === 'Enter' && e.target.matches('[role="combobox"]')) {
      e.preventDefault();
      const first = dd.querySelector('[role="option"]');
      if (first && openFor) setDriver(openFor, first.dataset.driver);
    }
  });
  dd.addEventListener('mousedown', (e) => {
    e.preventDefault(); // ไม่ให้ช่องค้นหาเสียโฟกัสก่อนเลือก
    const li = e.target.closest('[role="option"]');
    if (li && openFor) setDriver(openFor, li.dataset.driver);
  });
  document.addEventListener('mousedown', (e) => { if (!dd.hidden && !e.target.closest('#dd, .cb')) closeList(); });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-weight]')) return saveWeight(e.target);
    if (e.target.matches('[data-svc]')) { svc.set(e.target.closest('tr').dataset.job, e.target.value); dirty = true; }
  });

  // ----- คัดลอกข้อความ -----
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // เบราว์เซอร์ที่ไม่ให้ใช้ clipboard API: คัดลอกผ่านช่องข้อความชั่วคราว
      const ta = el('<textarea style="position: fixed; opacity: 0"></textarea>');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      const done = document.execCommand('copy');
      ta.remove();
      if (!done) throw new Error('เบราว์เซอร์ไม่อนุญาตให้คัดลอก');
    }
  }
  async function copyBl(key) {
    const g = groupsOf().find((y) => y.k === key);
    if (!g) return;
    const tg = textGroup(g);
    const missing = tg.rows.filter((r) => !r.driver).length;
    await copyText(shipmeText(tg));
    toast(`คัดลอกข้อความส่ง SHIPME แล้ว · ${key} · ${tg.rows.length} ตู้${missing ? ` · ยังไม่มีคนขับ ${missing} ตู้` : ''}`, 'ok');
  }
  async function copyJob(jobId) {
    const g = groupsOf().find((y) => y.list.some((x) => x.id === jobId));
    if (!g) return;
    const tg = textGroup(g);
    const row = tg.rows.find((r) => r.job_id === jobId);
    if (!row?.driver) return;
    await copyText(driverText(tg, row));
    toast(`คัดลอกข้อความของ ${row.driver.name.trim()} แล้ว · ${row.container_no || ''}`, 'ok');
  }

  // ----- เช็ค พขร. รถบริษัท: หน้าต่างทับหน้าแพลน (ไม่เปลี่ยนหน้า ไม่เปิดแท็บใหม่) -----
  let checkOpen = false;
  async function openCheck() {
    if (checkOpen) return;
    checkOpen = true;
    const back = el(`<div class="modal-back"><section class="modal" role="dialog" aria-modal="true" aria-label="เช็คความพร้อม พขร. รถบริษัท">
      <button class="btn sm modal-x" type="button" data-close aria-label="ปิดหน้าต่าง">✕</button><div class="modal-body"></div></section></div>`);
    document.body.append(back);
    let view = null;
    const close = async () => {
      if (view?.dirty() && !(await confirmDialog('มีรายการที่ยังไม่ได้ส่ง ปิดหน้าต่างโดยไม่ส่ง?'))) return;
      view?.destroy();
      back.remove();
      document.removeEventListener('keydown', onKey);
      checkOpen = false;
      if (!dirty) await load(); // ผลเช็คล่าสุดมีผลกับรถว่างและรายชื่อคนขับ
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
    back.querySelector('[data-close]').focus();
    try {
      const mod = await import('./readiness.js');
      view = await mod.mount(back.querySelector('.modal-body'), { user, date: day, embedded: true });
    } catch (err) {
      toastError(err);
    }
  }

  // ----- ปุ่ม -----
  async function changeDay(d) {
    if (dirty && !(await confirmDialog('มีการแก้ไขที่ยังไม่บันทึก เปลี่ยนวันโดยไม่บันทึก?'))) return render();
    day = d;
    url.searchParams.set('date', day);
    history.replaceState(null, '', url);
    await load();
  }
  // Fleet ยกเลิกแพลนของตู้ที่ ERP KOLA ขอยกเลิก (ทำได้แม้แพลนวันนั้นยืนยันแล้ว) → งานกลับไปหน้า Draft ใบแจ้งหนี้ให้ Sale ยืนยัน
  async function cancelPlan(jobId) {
    const x = jobs.find((y) => y.id === jobId);
    if (!x) return;
    if (dirty) return toastError(new Error('มีการแก้ไขแพลนที่ยังไม่บันทึก · กด "บันทึกร่าง" ก่อน แล้วจึงยกเลิกแพลน'));
    const d = x.driver_id ? driverById(x.driver_id) : null;
    if (!(await confirmDialog(`ยกเลิกแพลน ${x.job_no} (${x.container_no || ''}) ตามที่ ERP KOLA ขอ?${d ? ` คนขับ ${d.name.trim()} จะถูกปลดจากตู้นี้` : ''}`))) return;
    try {
      await rpc('plan_cancel_fleet', { p_id: jobId });
      toast(`ยกเลิกแพลน ${x.job_no} แล้ว · แจ้ง Sale ให้กดรับทราบแล้ว`, 'ok');
      await load();
    } catch (err) { toastError(err); }
  }
  const rowsPayload = () => jobs.map((x) => ({ job_id: x.id, driver_id: assign.get(x.id) || '', plan_service_type: svc.get(x.id) || '' }));

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button, [data-chip]');
    if (!t) return;
    if (t.dataset.chip) return changeDay(t.dataset.chip);
    if (t.matches('[data-clear]')) return setDriver(t.closest('tr').dataset.job, null);
    if (t.id === 'to-check') return openCheck();
    if (t.dataset.copyBl != null) return copyBl(t.dataset.copyBl).catch(toastError);
    if (t.dataset.copyJob) return copyJob(t.dataset.copyJob).catch(toastError);
    if (t.dataset.planCancel) return cancelPlan(t.dataset.planCancel);
    if (t.id === 'prev') return changeDay(addDays(day, -1));
    if (t.id === 'next') return changeDay(addDays(day, 1));
    if (t.id === 'today') return changeDay(todayBkk());
    if (!['save', 'confirm', 'reopen'].includes(t.id)) return;
    t.disabled = true;
    try {
      if (t.id === 'save') {
        await rpc('plan_save', { p_date: day, p_rows: rowsPayload() });
        toast(`บันทึกร่างแพลน ${fmtDate(day)} แล้ว`, 'ok');
      } else if (t.id === 'confirm') {
        await rpc('plan_save', { p_date: day, p_rows: rowsPayload() });
        await rpc('plan_confirm', { p_date: day });
        const missing = jobs.filter((x) => !assign.get(x.id)).length;
        toast(`ยืนยันส่งงาน ${fmtDate(day)} แล้ว${missing ? ` · ยังไม่มีคนขับ ${missing} ตู้` : ''}`, 'ok');
      } else {
        await rpc('plan_reopen', { p_date: day });
        toast('ปลดล็อกแพลนแล้ว · แก้ไขได้', 'ok');
      }
      await load();
    } catch (err) {
      toastError(err);
      t.disabled = false;
    }
  });
  $('#date').addEventListener('change', (e) => { if (e.target.value) changeDay(e.target.value); });

  // ----- น้ำหนักจริง: บันทึกทีละช่องทันที (ไม่ผูกกับปุ่มบันทึกร่าง — Senior จัดแพลนไปพร้อมกันได้) -----
  async function saveWeight(input) {
    const x = jobs.find((j) => j.id === input.dataset.weight);
    if (!x) return;
    const back = () => { input.value = kgText(x.job_weights?.kg); };
    const p = parseKg(input.value);
    if (!p.ok) { back(); return toastError(new Error(p.error)); }
    if (p.kg === (x.job_weights?.kg == null ? null : Number(x.job_weights.kg))) return back();
    let w;
    try { w = await rpc('plan_set_weight', { p_job: x.id, p_kg: p.kg }); } catch (err) { back(); return toastError(err); }
    x.job_weights = w.kg == null ? null : w;
    if (document.activeElement !== input) input.outerHTML = weightCell(x); else input.value = kgText(w.kg);
    toast(`บันทึกน้ำหนักจริงแล้ว · ${x.container_no || x.job_no}`, 'ok');
  }

  // ----- Realtime: คนอื่นแก้แพลน / Sale ส่งงานเพิ่ม / ผลเช็คความพร้อม -----
  let timer;
  let pendingLoad = false;
  root.addEventListener('focusout', (e) => {
    if (!pendingLoad || !e.target.matches('[data-weight]')) return;
    setTimeout(() => { if (pendingLoad && !document.activeElement?.matches?.('[data-weight]') && !dirty && dd.hidden) { pendingLoad = false; load(); } }, 300);
  });
  const onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.activeElement?.matches?.('[data-weight]')) { pendingLoad = true; return; } // รอพิมพ์น้ำหนักเสร็จ
      if (!dirty && dd.hidden) return load();
      $('#notice').innerHTML = '<div class="banner warn" style="margin-bottom: 10px">มีการเปลี่ยนแปลงจากผู้ใช้อื่น · บันทึกหรือเปลี่ยนวันเพื่อดูข้อมูลล่าสุด</div>';
    }, 400);
  };
  sb.channel('plan-page')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'plan_days' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'readiness_items' }, onChange)
    // น้ำหนักจริงที่คนอื่นกรอก: แก้เฉพาะช่องนั้น ไม่รีเฟรชทั้งหน้า ไม่ขึ้นแถบเตือน (คนขับที่เลือกค้างไว้ไม่หาย)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'job_weights' }, (p) => {
      const id = p.new?.job_id || p.old?.job_id;
      if (id) patchWeight(id, p.eventType === 'DELETE' ? null : p.new);
    })
    .subscribe();

  await load();
}
