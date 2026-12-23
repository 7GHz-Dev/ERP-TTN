// Sale แท็บ 1: ใส่ข้อมูลงาน (แบบ B-02) · ตัวเลขสรุปด้านบนกดกรองได้ · รายการชุดงาน (BL) ด้านซ้าย · รายละเอียดชุดที่เลือกด้านขวา
// (ลูกค้า Shipper PIC สายเรือ เส้นทาง + ตารางตู้) · เปิดงาน TR/SV · วางเลขตู้จาก Excel · งานจาก KOLA
// ติ๊กชุดงาน (หรือเลือกทั้งหมด) แล้วส่งไปหน้า Draft ใบแจ้งหนี้ (แท็บ 2) หรือกดส่งทีละชุดในรายละเอียด — งาน Used car จาก KOLA ลัดไปเอง (lib/jobs.js inDraftStage)
// แสดงเฉพาะงานที่ยังต้องทำในแท็บนี้ (lib/jobs.js inJobsTab) · งานที่ส่งไปแท็บอื่นแล้วและงานยกเลิกไม่แสดงเลย · ไม่มีป้ายสถานะ · ปุ่มในแถวมีแค่ "แก้ไข"
import { sb, rpc } from '../sb.js';
import { KOLA_POKE_URL } from '../config.js';
import { esc, el, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate, todayBkk, addDays } from '../lib/dates.js';
import { missingFields, parsePastedContainers, boxesFromRows, groupSummary, inJobsTab, inDraftStage, shipperOf, searchKey } from '../lib/jobs.js';

// ชุดงานที่เลือกดู ตัวกรอง และคำค้นของแต่ละฝั่ง — จำไว้ระหว่างสลับแท็บ
const viewState = new Map();
// รอบการส่งแพลนจาก ERP KOLA ที่รอรับทราบ (kola_plan_rounds · supabase/migrations/2026120715_kola_rounds.sql)
const ROUND_ACTION = { add: ['เพิ่ม', 'ok'], edit: ['แก้', 'info'], move: ['ย้ายวัน', 'warn'], remove: ['ลด', 'err'] };
const ROUND_FIELD = { bl: 'เลข BL', containers: 'ตู้', eta: 'ETA', port: 'ท่า', customer: 'ชิปเปอร์', vessel: 'สายเรือ', vesselName: 'เรือ', sheetCustomer: 'PIC', weightKg: 'น้ำหนัก' };
const dm = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}` : '–');
const roundWhen = (iso) => new Date(iso).toLocaleString('th-TH-u-ca-gregory', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
function roundOpText(op) {
  const out = [op.action === 'move' ? `จาก ${dm(op.fromDate)} → ${dm(op.transportDate)}` : `${op.action === 'remove' ? 'เดิมลาก' : 'ลาก'} ${dm(op.transportDate)}`];
  if (op.action !== 'remove') out.push(`${(op.rows || []).length} ตู้`);
  if (op.prevBl) out.push(`เลข BL เดิม ${op.prevBl}`);
  if (op.fields?.carry) out.push(op.fields.carry[1] || 'ยกเลิกตกค้าง');   // ตู้ตกค้าง (ลากไม่ทันวันเดิม)
  for (const [k, v] of Object.entries(op.fields || {})) {
    if (!ROUND_FIELD[k] || k === 'bl') continue;
    out.push(k === 'containers' ? `ตู้ ${v[0] ? v[0].split(', ').length : 0} → ${v[1] ? v[1].split(', ').length : 0}`
      : k === 'eta' ? `ETA ${dm(v[0])} → ${dm(v[1])}` : `${ROUND_FIELD[k]} ${v[0] || '–'} → ${v[1] || '–'}`);
  }
  return out.join(' · ');
}
const kg = (n) => (n == null ? '–' : Number(n).toLocaleString('en-US'));

export async function mount(root, ctx) {
  const canEdit = ctx.canEdit;
  const canOpen = canEdit && ctx.desk === 'general'; // งานที่เปิดเองเป็นของ Sale งานทั่วไป
  const lk = ctx.lookups;
  let jobs = [];
  const picked = new Set();   // ชุดงาน (กลุ่ม BL) ที่ติ๊กไว้เพื่อส่งไปหน้า Draft ใบแจ้งหนี้
  let groups = new Map();
  let rounds = [];   // รอบจาก ERP KOLA ที่รอรับทราบ (เฉพาะฝั่ง Sale KOLA)

  const view = viewState.get(ctx.desk) || { sel: null, filter: 'all', q: '' };
  viewState.set(ctx.desk, view);

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 14px">
      <div class="t"><small>${ctx.desk === 'kola' ? 'งานที่ ERP KOLA ส่งมา · เติมข้อมูลที่ขาดแล้วทำร่างใบแจ้งหนี้' : 'งานที่เปิดเอง · 1 ตู้ = 1 Job'}</small><h1>Job &amp; Service Information</h1></div>
      <div class="row" ${canOpen ? '' : 'hidden'}>
        <button class="btn" type="button" id="paste">วางจาก Excel</button>
        <button class="btn primary" type="button" id="open" aria-haspopup="dialog">+ เปิดงานใหม่</button>
      </div>
    </div>
    <section class="card" id="kola-rounds" style="margin-bottom: 14px" hidden></section>
    <div class="kpis" id="kpis" role="group" aria-label="กรองชุดงาน"></div>
    <div class="jobs-split">
      <section class="card bl-list" aria-labelledby="bl-h">
        <div class="hd"><h2 id="bl-h" class="grow">ชุดงาน (BL)</h2><span class="muted" id="jobs-sum" style="font-size: 12px"></span></div>
        <div class="bl-tools">
          <input class="in" type="search" id="bl-q" aria-label="ค้นหาชุดงาน" placeholder="ค้นหา BL / เลขตู้ / Job No. / ลูกค้า">
          <label class="row pick-all" ${canEdit ? '' : 'hidden'}><input type="checkbox" id="pick-all" disabled> เลือกทั้งหมด</label>
        </div>
        <ul class="bl-items" id="bl-items" aria-label="รายการชุดงาน"></ul>
        <div class="bl-foot" ${canEdit ? '' : 'hidden'}><button class="btn orange" type="button" id="to-draft" disabled>ส่งไปหน้า Draft ใบแจ้งหนี้ (0)</button></div>
      </section>
      <section class="card bl-detail" id="detail" aria-label="รายละเอียดชุดงาน"></section>
    </div>`;
  root.querySelector('#bl-q').value = view.q;

  async function load() {
    const { data, error } = await sb.from('jobs').select('*').eq('desk', ctx.desk).order('created_at', { ascending: false }).limit(1000);
    if (error) return toastError(error);
    jobs = data;
    render();
    await loadRounds();
  }

  // กด "รับทราบและปรับแพลน" ที่ pop-up กระดิ่ง (shell.js) ขณะเปิดหน้านี้ — โหลดงาน + แถบรอบใหม่ให้เห็นผลทันที
  const onNoticeAck = (e) => {
    if (!root.isConnected) { window.removeEventListener('kola-rounds-acked', onNoticeAck); return; }
    load().then(() => { if (ctx.desk === 'kola') renderRounds(e.detail?.done || []); ctx.refreshCounts?.(); });
  };
  window.addEventListener('kola-rounds-acked', onNoticeAck);

  // ---------- แพลนจาก ERP KOLA รอรับทราบ ----------
  // KOLA เป็นหลัก: การเพิ่ม / แก้ / ย้ายวัน / ลดแพลนมาเป็นรอบ งานในหน้านี้ยังไม่เปลี่ยนจนกว่าจะกดรับทราบ
  async function loadRounds() {
    if (ctx.desk !== 'kola') return;
    const { data, error } = await sb.from('kola_plan_rounds').select('id, sent_at, sent_by, ops').eq('status', 'pending').order('sent_at');
    if (error) return;   // ยังไม่ได้รัน migration kola_rounds — ไม่แสดงแถบ
    rounds = data;
    renderRounds();
  }

  function renderRounds(done = null) {
    const box = root.querySelector('#kola-rounds');
    const total = rounds.reduce((n, r) => n + (r.ops || []).length, 0);
    box.hidden = !rounds.length && !done;
    box.innerHTML = `${done ? `<div class="bd"><div class="banner ok"><b>รับทราบแล้ว ${done.length} รอบ — ปรับงานตาม ERP KOLA แล้ว</b>
        <ul style="margin: 6px 0 0; padding-left: 18px">${done.map((d) => `<li>${esc(d.summary)}</li>`).join('')}</ul></div></div>` : ''}
      ${rounds.length ? `<div class="hd"><h2 class="grow">แพลนจาก ERP KOLA รอรับทราบ · ${rounds.length} รอบ · ${total} รายการ</h2>
        <button class="btn primary" type="button" id="round-ack" ${canEdit ? '' : 'hidden'}>รับทราบและปรับแพลน</button></div>
      <div class="bd rounds-bd">
        ${rounds.map((r, i) => `<div style="margin-top: ${i ? 10 : 0}px"><b>${esc(roundWhen(r.sent_at))}</b> <span class="muted">· ส่งโดย ${esc(r.sent_by || 'KOLA')} · ${(r.ops || []).length} รายการ</span>
          <ul style="margin: 4px 0 0; padding-left: 0; list-style: none">${(r.ops || []).map((op) => `<li style="margin: 4px 0">
            <span class="badge ${(ROUND_ACTION[op.action] || [])[1] || ''}">${esc((ROUND_ACTION[op.action] || [op.action])[0])}</span>
            ${op.test ? '<span class="badge err">ทดสอบ</span>' : ''} <b>${esc(op.bl)}</b>${op.customer ? ` · ${esc(op.customer)}` : ''}
            <span class="muted">· ${esc(roundOpText(op))}</span>
            ${op.action === 'remove' && op.reason ? `<div style="margin-top: 2px; color: #991b1b; font-weight: 600">เหตุผลที่ขอยกเลิก: ${esc(op.reason)}</div>` : ''}</li>`).join('')}</ul></div>`).join('')}
      </div>` : ''}`;
    box.querySelector('#round-ack')?.addEventListener('click', ackRounds);
  }

  async function ackRounds(e) {
    const total = rounds.reduce((n, r) => n + (r.ops || []).length, 0);
    if (!(await confirmDialog(`รับทราบแพลนจาก ERP KOLA ${rounds.length} รอบ (${total} รายการ) แล้วปรับงานตามนี้?`))) return;
    window.kolaNotices?.seen?.(rounds.map((r) => r.id));   // คนกดรับทราบเห็นรอบเหล่านี้แล้ว — กระดิ่งไม่เด้ง pop-up ซ้ำให้คนนี้
    e.target.disabled = true;
    try {
      const res = await rpc('kola_round_ack', { p_ids: rounds.map((r) => r.id) });   // เฉพาะรอบที่เห็นบนหน้าจอ
      // สะกิดหน้ากลางแพลนลากตู้ของ ERP KOLA ให้มาถามสถานะรับทราบทันที (แจ้งเตือน + ลบ BL ที่ยกเลิกครบ) — ไม่รอผล ไม่ส่งข้อมูล ล้มก็ไม่กระทบหน้านี้
      if (KOLA_POKE_URL) fetch(KOLA_POKE_URL, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {});
      toast(`รับทราบแล้ว ${(res?.done || []).length} รอบ`, 'ok');
      rounds = [];
      const { data, error } = await sb.from('jobs').select('*').eq('desk', ctx.desk).order('created_at', { ascending: false }).limit(1000);
      if (!error) { jobs = data; render(); }
      await loadRounds();
      renderRounds(res?.done || []);
      ctx.refreshCounts();
      window.kolaNotices?.refresh();   // กระดิ่งที่หัวหน้าเปลี่ยนเป็น "รับทราบแล้ว" ทันที (shell.js)
    } catch (err) { e.target.disabled = false; toastError(err); }
  }

  const keyOf = (j) => `${j.kind}|${j.bl_no || ''}|${j.customer || ''}`;
  const customerOf = (j) => j.customer || j.source_data?.customer_raw || '(ยังไม่ระบุลูกค้า)';
  const unitOf = (list) => (list[0]?.kind === 'TR' ? 'ตู้' : 'งาน');
  const waiting = (j) => j.status === 'wait_info';
  const uniq = (vals) => [...new Set(vals.map((v) => String(v ?? '').trim()).filter(Boolean))];

  // ตัวเลขสรุปด้านบน = ตัวกรองรายการชุดงาน (ชุดที่มีงานตรงเงื่อนไขอย่างน้อย 1 งาน)
  const FILTERS = {
    all: { label: 'ทุกชุดงาน', job: () => true },
    wait: { label: 'ขาดข้อมูล', dot: 'warn', job: waiting },
    ready: { label: 'พร้อมส่ง Draft', dot: 'ok', job: (j) => j.status === 'draft' && !inDraftStage(j) },
    soon: { label: 'ETA ภายใน 3 วัน', job: (j) => Boolean(j.eta) && j.eta >= todayBkk() && j.eta <= addDays(todayBkk(), 3) },
  };
  const visible = () => {
    const s = searchKey(view.q);
    const f = FILTERS[view.filter] || FILTERS.all;
    return [...groups].filter(([, list]) => list.some(f.job)
      && (!s || list.some((j) => [j.bl_no, j.container_no, j.job_no, customerOf(j), shipperOf(j), j.pic].some((v) => searchKey(v).includes(s)))));
  };
  const sendable = () => visible().filter(([, list]) => groupSummary(list).toSend.length).map(([k]) => k);

  function render() {
    // แท็บนี้แสดงเฉพาะงานที่ยังต้องทำที่นี่ · งานที่ส่งไปแท็บอื่นแล้วและงานยกเลิกไม่แสดงเลย (ไม่มีป้ายสถานะ)
    const show = jobs.filter(inJobsTab);
    groups = new Map();
    for (const j of show) {
      const key = keyOf(j);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(j);
    }
    for (const list of groups.values()) list.sort((a, b) => a.job_no.localeCompare(b.job_no));
    for (const k of [...picked]) if (!groupSummary(groups.get(k) || []).toSend.length) picked.delete(k);
    root.querySelector('#kpis').innerHTML = Object.entries(FILTERS).map(([k, f]) => {
      const n = show.filter(f.job).length;
      return `<button type="button" class="kpi" data-filter="${k}" aria-pressed="${view.filter === k}">
        <span class="lb">${f.dot ? `<i class="dot ${f.dot}"></i>` : ''}${f.label}</span>
        <b>${n} <span>งาน${k === 'all' ? ` · ${groups.size} BL` : ''}</span></b></button>`;
    }).join('');
    root.querySelector('#jobs-sum').textContent = show.length ? `${groups.size} ชุดงาน · ${show.length} งาน` : '';
    renderList();
  }

  // รายการชุดงานด้านซ้าย: BL · ขาดกี่งาน / กี่ตู้ · ลูกค้า · ETA · แถบความครบ (เขียว = ครบ เหลือง = ขาดข้อมูล)
  function renderList() {
    const vis = visible();
    if (!vis.some(([k]) => k === view.sel)) view.sel = vis[0]?.[0] || null;
    const ul = root.querySelector('#bl-items');
    ul.innerHTML = vis.length ? vis.map(([key, list]) => {
      const g = list[0];
      const sum = groupSummary(list);
      const bl = g.bl_no || '(ยังไม่มี BL)';
      const miss = list.filter(waiting).length;
      return `<li class="bl-item" data-g="${esc(key)}" data-bl="${esc(g.bl_no || '')}"${key === view.sel ? ' aria-current="true"' : ''}>
        ${canEdit ? `<input type="checkbox" data-pick-g ${picked.has(key) ? 'checked' : ''} ${sum.toSend.length ? '' : 'disabled'}
          aria-label="เลือกชุดงาน BL ${esc(bl)} เพื่อส่งไปหน้า Draft ใบแจ้งหนี้"
          title="${sum.toSend.length ? `ส่งไปหน้า Draft ใบแจ้งหนี้ได้ ${sum.toSend.length} งาน` : 'ยังไม่มีงานสถานะ Draft ให้ส่ง (กรอกข้อมูลที่ขาดให้ครบก่อน)'}">` : ''}
        <button type="button" class="bl-btn" data-sel>
          <span class="r1"><b class="${g.bl_no ? 'mono' : 'muted'}">${esc(bl)}</b>${miss ? `<span class="miss">ขาด ${miss}</span>` : `<span class="muted">${list.length} ${unitOf(list)}</span>`}</span>
          <span class="r2">${esc(customerOf(g))}${sum.etas[0] ? ` · ETA ${esc(dm(sum.etas[0]))}` : ''}</span>
          <span class="pr" aria-label="ครบ ${list.length - miss} จาก ${list.length} ${unitOf(list)}">${list.map((j) => `<i${waiting(j) ? ' class="w"' : ''}></i>`).join('')}</span>
        </button></li>`;
    }).join('') : `<li class="empty">${groups.size ? 'ไม่พบชุดงานตามที่กรอง / ค้นหา'
      : jobs.length ? 'ไม่มีงานค้างในแท็บนี้ · งานที่ส่งไปหน้า Draft ใบแจ้งหนี้แล้วอยู่ที่แท็บ 2' : 'ยังไม่มีงาน'}</li>`;
    ul.dataset.ready = '1';
    renderDetail();
    renderPick();
  }

  // รายละเอียดชุดที่เลือก: หัว BL + ป้ายความครบ + ปุ่มส่งชุดนี้ · ข้อมูลร่วมของชุด · เส้นทาง · ตารางตู้
  function renderDetail() {
    const box = root.querySelector('#detail');
    const list = groups.get(view.sel);
    if (!list) {
      box.innerHTML = `<div class="empty">${groups.size ? 'เลือกชุดงานทางซ้าย' : 'ไม่มีงานค้างในแท็บนี้'}</div>`;
      return;
    }
    const g = list[0];
    const sum = groupSummary(list);
    const miss = list.filter(waiting).length;
    const unit = unitOf(list);
    const join = (vals) => esc(vals.join(', ') || '–');
    const place = (vals) => `<b>${join(vals)}</b>`;
    const dest = uniq(list.map((j) => j.destination || j.source_data?.destination_raw));
    box.innerHTML = `
      <div class="dt-head">
        <div class="grow"><small class="muted">BL · ${esc(customerOf(g))}</small>
          <div class="row" style="gap: 10px"><b class="dt-bl${g.bl_no ? ' mono' : ' muted'}">${esc(g.bl_no || '(ยังไม่มี BL)')}</b>
            ${miss ? `<span class="badge warn">ขาดข้อมูล ${miss} ${unit}</span>` : `<span class="badge ok">ข้อมูลครบ ${list.length} ${unit}</span>`}</div></div>
        ${canEdit ? `<button class="btn orange" type="button" data-send-g ${sum.toSend.length ? '' : 'disabled'}
          title="${sum.toSend.length ? '' : 'ยังไม่มีงานสถานะ Draft ให้ส่ง (กรอกข้อมูลที่ขาดให้ครบก่อน)'}">ส่งไป Draft · ${sum.toSend.length} ${unit}ที่ครบ →</button>` : ''}
      </div>
      <dl class="dt-facts">
        <div><dt>ลูกค้า</dt><dd>${esc(customerOf(g))}</dd></div>
        <div><dt>Shipper</dt><dd>${join(sum.shippers)}</dd></div>
        <div><dt>PIC</dt><dd>${join(sum.pics)}</dd></div>
        <div><dt>Shipping Line</dt><dd>${join(uniq(list.map((j) => j.shipping_line)))}</dd></div>
        <div><dt>Service Type</dt><dd>${join(sum.services)}</dd></div>
        <div><dt>ETA</dt><dd class="mono">${sum.etas.map(fmtDate).join(', ') || '–'}</dd></div>
      </dl>
      <div class="route">
        <div><span>ORIGIN</span>${place(uniq(list.map((j) => j.origin)))}</div><i aria-hidden="true"></i>
        <div><span>POD</span>${place(uniq(list.map((j) => j.pod)))}</div><i aria-hidden="true"></i>
        <div class="end"><span>DESTINATION</span>${place(dest)}</div>
      </div>
      <div class="tbl-wrap dt-wrap"><table class="tbl dt-tbl plan-tbl" style="min-width: 820px">
        <thead><tr><th>Job No. / Container No.</th><th>Service Type</th><th>Description</th><th>Effective</th>
          <th class="num">Cargo Weight (KG)</th><th>Customer Requirement</th><th>ข้อมูล</th><th></th></tr></thead>
        <tbody data-bl="${esc(g.bl_no || '')}" data-g="${esc(view.sel)}">${list.map(row).join('')}</tbody>
      </table></div>`;
  }

  function renderPick() {
    const n = [...picked].reduce((t, k) => t + groupSummary(groups.get(k) || []).toSend.length, 0);
    const btn = root.querySelector('#to-draft');
    btn.textContent = `ส่งไปหน้า Draft ใบแจ้งหนี้ (${picked.size ? `${picked.size} ชุด · ${n} งาน` : '0'})`;
    btn.disabled = !picked.size;
    const can = sendable();
    const all = root.querySelector('#pick-all');
    all.disabled = !can.length;
    all.checked = can.length > 0 && can.every((k) => picked.has(k));
    all.indeterminate = !all.checked && can.some((k) => picked.has(k));
  }

  function row(j) {
    const miss = missingFields(j);
    const actions = canEdit ? '<button class="btn sm" data-act="edit">แก้ไข</button>' : '';
    return `<tr data-job="${j.id}"${waiting(j) ? ' class="mx"' : ''}>
      <td><div class="jobno">${esc(j.job_no)}</div>
        <div class="cno">${esc(j.container_no || (j.kind === 'SV' ? 'งานบริการ' : '(ยังไม่มีเลขตู้)'))}</div>
        ${j.source_data?.test ? '<div class="tags"><span class="badge err" title="KOLA ส่งมาจากเมนูทดสอบส่งแพลน ไม่ใช่การสั่งลากจริง">ทดสอบ</span></div>' : ''}
        ${waiting(j) && miss.length ? `<div class="box" style="color: var(--warn)">ขาด: ${esc(miss.join(', '))}</div>` : ''}</td>
      <td>${esc(j.service_type || '–')}</td><td>${esc(j.description || '–')}</td><td class="mono">${fmtDate(j.effective_date) || '–'}</td>
      <td class="num">${kg(j.cargo_weight_kg)}</td>
      <td style="max-width: 240px">${esc(j.customer_requirement || '')}</td>
      <td>${waiting(j) ? `<span class="st-miss">ขาด ${miss.length || ''} ช่อง</span>` : '<span class="st-ok">ครบ</span>'}</td>
      <td style="white-space: nowrap">${actions}</td>
    </tr>`;
  }

  // ส่งงานไปหน้า Draft ใบแจ้งหนี้ — เฉพาะงานสถานะ Draft ที่ยังไม่ได้ส่ง (งานรอข้อมูลในชุดเดียวกันค้างไว้ก่อน)
  async function sendToDraft(keys, btn) {
    const ids = keys.flatMap((k) => groupSummary(groups.get(k) || []).toSend.map((j) => j.id));
    if (!ids.length) return;
    btn.disabled = true;
    try {
      const n = await rpc('jobs_to_draft', { p_ids: ids });
      for (const k of keys) picked.delete(k);
      toast(`ส่ง ${n} งานไปหน้า Draft ใบแจ้งหนี้แล้ว · ทำต่อที่แท็บ 2`, 'ok');
      await load();
      ctx.refreshCounts();
    } catch (err) { toastError(err); btn.disabled = false; renderPick(); }
  }

  // เลือกทั้งหมด = ทุกชุดงานที่มีงานพร้อมส่ง (สถานะ Draft) ตามที่แสดงอยู่
  root.querySelector('#pick-all').addEventListener('change', (e) => {
    picked.clear();
    if (e.target.checked) for (const k of sendable()) picked.add(k);
    for (const box of root.querySelectorAll('#bl-items input[data-pick-g]')) box.checked = picked.has(box.closest('li').dataset.g);
    renderPick();
  });
  root.querySelector('#to-draft').addEventListener('click', (e) => sendToDraft([...picked], e.target));
  root.querySelector('#kpis').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    view.filter = b.dataset.filter;
    for (const x of root.querySelectorAll('#kpis [data-filter]')) x.setAttribute('aria-pressed', String(x === b));
    renderList();
  });
  root.querySelector('#bl-q').addEventListener('input', (e) => { view.q = e.target.value; renderList(); });
  root.querySelector('#bl-items').addEventListener('click', (e) => {
    const pick = e.target.closest('input[data-pick-g]');
    if (pick) {
      const k = pick.closest('li').dataset.g;
      if (pick.checked) picked.add(k); else picked.delete(k);
      return renderPick();
    }
    const li = e.target.closest('[data-sel]')?.closest('li');
    if (!li || li.dataset.g === view.sel) return;
    view.sel = li.dataset.g;
    for (const x of root.querySelectorAll('#bl-items li[data-g]')) x.toggleAttribute('aria-current', x === li);
    li.setAttribute('aria-current', 'true');
    renderDetail();
  });
  root.querySelector('#detail').addEventListener('click', (e) => {
    const send = e.target.closest('[data-send-g]');
    if (send) return sendToDraft([view.sel], send);
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const j = jobs.find((x) => x.id === b.closest('tr').dataset.job);
    if (b.dataset.act === 'edit') openForm(j);
  });
  // บันทึกงานแล้ว: แสดงชุดของงานนั้นทันที (ล้างตัวกรอง / คำค้นที่อาจซ่อนไว้)
  function showJob(id) {
    const j = jobs.find((x) => x.id === id);
    if (!j || !inJobsTab(j)) return;
    view.sel = keyOf(j);
    view.filter = 'all';
    view.q = '';
    root.querySelector('#bl-q').value = '';
    render();
  }

  // ---------- ฟอร์มเปิด/แก้งาน ----------
  const opt = (list, cur, { value = (x) => x.label, label = (x) => x.label, empty = '— เลือก —' } = {}) =>
    `<option value="">${empty}</option>` + (list || []).filter((x) => x.active !== false || value(x) === cur)
      .map((x) => `<option value="${esc(value(x))}"${value(x) === cur ? ' selected' : ''}>${esc(label(x))}</option>`).join('');
  const place = { value: (x) => x.code || x.label, label: (x) => `${x.code ? x.code + ' · ' : ''}${x.label}` };

  function openForm(job = null, { pasteFirst = false } = {}) {
    let kind = job?.kind || 'TR';
    const j = job || { effective_date: todayBkk() };
    const raw = j.source_data || {};
    const f = (id, label, html, src = 'imp', cls = '') => `<div class="field ${cls}">
      <label for="f-${id}">${label} <span class="src ${src}">${src === 'ttn' ? "Sale's TTN" : 'Import dept.'}</span></label>${html}</div>`;
    const back = el(`<div class="drawer-back">
      <section class="drawer" role="dialog" aria-modal="true" aria-labelledby="new-h">
        <header>
          <h2 id="new-h" class="grow">${job ? `แก้ไขงาน · ${esc(job.job_no)}` : 'เปิดงานใหม่ · เลข Job ออกให้เมื่อบันทึก'}</h2>
          <div class="seg" role="group" aria-label="ประเภทงาน" ${job ? 'hidden' : ''}>
            <button type="button" data-kind="TR">TR · ขนส่ง</button><button type="button" data-kind="SV">SV · บริการ</button>
          </div>
          <button class="btn sm" type="button" data-close aria-label="ปิด">✕</button>
        </header>
        <div class="body">
          ${job?.source === 'KOLA' ? `<div class="banner warn" style="margin-bottom: 12px">${raw.test ? '<b>งานทดสอบ</b> (KOLA ส่งจากเมนูทดสอบส่งแพลน ไม่ใช่การสั่งลากจริง) · ' : ''}งานจาก KOLA · เลขงาน KOLA ${esc(job.source_job_no || '')}
            ${raw.customer_raw ? ` · ลูกค้าในข้อมูล KOLA: <b>${esc(raw.customer_raw)}</b>` : ''}${raw.destination_raw ? ` · ปลายทางใน KOLA: <b>${esc(raw.destination_raw)}</b>` : ''}${raw.product_raw ? ` · ชนิดสินค้าใน KOLA: <b>${esc(raw.product_raw)}</b>` : ''}${raw.pod_raw ? ` · PORT OF DISCHARGE ใน KOLA: <b>${esc(raw.pod_raw)}</b>` : ''}
            ${raw.job_type ? ` · ประเภทงาน: <b>${esc(raw.job_type)}</b>` : ''}</div>` : ''}
          <form class="g2" id="job-form" autocomplete="off" onsubmit="return false">
            ${f('service_type', 'Service Type', `<select id="f-service_type">${opt(lk.service_type, j.service_type)}</select>`, 'ttn')}
            ${f('description', 'Description', `<select id="f-description">${opt(lk.description, j.description)}</select>`, 'ttn')}
            ${f('customer', 'Customer Name', `<select id="f-customer">${opt(lk.customer, j.customer)}</select>`)}
            ${f('pic', 'Person in Charge (PIC)', `<input id="f-pic" value="${esc(j.pic)}">`)}
            ${f('bl_no', 'BL / Booking No.', `<input id="f-bl_no" value="${esc(j.bl_no)}">`)}
            ${f('eta', 'ETA Date', `<input id="f-eta" type="date" value="${esc(j.eta)}">`)}
            ${f('effective_date', 'Effective Date', `<input id="f-effective_date" type="date" value="${esc(j.effective_date)}">`)}
            ${f('shipping_line', 'Shipping Line', `<input id="f-shipping_line" list="dl-shipline" value="${esc(j.shipping_line)}">
              <datalist id="dl-shipline">${(lk.shipping_line || []).map((x) => `<option value="${esc(x.label)}">`).join('')}</datalist>`)}
            ${f('origin', 'Origin', `<select id="f-origin">${opt(lk.place, j.origin, place)}</select>`)}
            ${f('destination', 'Destination', `<select id="f-destination">${opt(lk.place, j.destination, place)}</select>`)}
            ${f('pod', 'Port of discharge (POD)', `<input id="f-pod" value="${esc(j.pod)}">`)}
            ${f('shipping_agent', 'Shipping (ชิปปิ้ง)', `<input id="f-shipping_agent" value="${esc(j.shipping_agent)}">`)}
            <div class="field s2 boxes" data-tr-only>
              <div class="box-row">
                <label for="f-container_no">Container No. <span class="src imp">Import dept.</span></label>
                <label for="f-cargo_weight_kg">Cargo Weight (KG) <span class="src imp">Import dept.</span></label>
              </div>
              <div id="f-boxes"></div>
              <div class="row" ${job ? 'hidden' : ''}>
                <button class="btn sm" type="button" data-add-box>+ เพิ่มตู้</button>
                <span class="muted" style="font-size: 12px">1 ตู้ = 1 Job · วางหลายบรรทัดจาก Excel ที่ช่อง Container No. ได้ (เลขตู้ + น้ำหนัก)</span>
              </div>
            </div>
            <div class="field s2" data-sv-only hidden>
              <label for="f-weight">Cargo Weight (KG)</label><input id="f-weight" inputmode="decimal" value="${esc(j.cargo_weight_kg)}">
            </div>
            ${f('customer_requirement', 'Customer Requirement', `<textarea id="f-customer_requirement" rows="3">${esc(j.customer_requirement)}</textarea>`, 'imp', 's2')}
          </form>
        </div>
        <footer>
          <span class="muted grow" style="font-size: 12px">ช่องที่ยังไม่ครบ งานจะเป็น "รอข้อมูล"</span>
          <button class="btn" type="button" data-save="stay">บันทึกงาน</button>
          <button class="btn primary" type="button" data-save="draft">บันทึก แล้วทำร่างใบแจ้งหนี้</button>
        </footer>
      </section></div>`);
    document.body.append(back);
    const $ = (id) => back.querySelector(`#f-${id}`);
    const setKind = (k) => {
      kind = k;
      for (const b of back.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === k));
      back.querySelector('[data-tr-only]').hidden = k !== 'TR';
      back.querySelector('[data-sv-only]').hidden = k !== 'SV';
    };
    setKind(kind);

    // ตู้: Container No. กับ Cargo Weight (KG) คนละช่อง · 1 แถว = 1 ตู้ (แก้งานมีแถวเดียว)
    const boxesEl = $('boxes');
    const readBoxes = () => [...boxesEl.querySelectorAll('.box-row')].map((r) => ({
      container_no: r.querySelector('.bx-no').value, cargo_weight_kg: r.querySelector('.bx-kg').value }));
    const drawBoxes = (rows) => {
      const list = rows.length ? rows : [{}];
      boxesEl.innerHTML = list.map((b, i) => `<div class="box-row">
        <input class="bx-no" ${i ? `aria-label="Container No. ตู้ที่ ${i + 1}"` : 'id="f-container_no"'} value="${esc(b.container_no)}" placeholder="ABCU1000048" autocapitalize="characters">
        <div class="bx-w"><input class="bx-kg" ${i ? `aria-label="Cargo Weight (KG) ตู้ที่ ${i + 1}"` : 'id="f-cargo_weight_kg"'} inputmode="decimal" value="${esc(b.cargo_weight_kg)}" placeholder="27,040">
          <button class="btn sm" type="button" data-del-box aria-label="ลบตู้แถวที่ ${i + 1}" ${list.length > 1 ? '' : 'hidden'}>✕</button></div>
      </div>`).join('');
    };
    const pasteBoxes = (text, at = 0) => {
      const got = parsePastedContainers(text);
      if (!got.length) return;
      if (job && got.length > 1) return toastError(new Error('แก้ไขได้ทีละ 1 ตู้'));
      const rows = readBoxes();
      rows.splice(at, 1, ...got);
      drawBoxes(rows);
    };
    drawBoxes(job ? [{ container_no: j.container_no, cargo_weight_kg: j.cargo_weight_kg }] : []);
    boxesEl.addEventListener('paste', (e) => {
      const inp = e.target.closest('.bx-no');
      const text = e.clipboardData?.getData('text') || '';
      const got = parsePastedContainers(text);
      if (!inp || (got.length < 2 && got[0]?.cargo_weight_kg == null)) return; // เลขตู้เดียว วางตามปกติ
      e.preventDefault();
      pasteBoxes(text, [...boxesEl.querySelectorAll('.bx-no')].indexOf(inp));
    });
    back.addEventListener('click', (e) => {
      if (e.target.closest('[data-add-box]')) {
        drawBoxes([...readBoxes(), {}]);
        boxesEl.querySelector('.box-row:last-child .bx-no').focus();
      }
      const del = e.target.closest('[data-del-box]');
      if (del) drawBoxes(readBoxes().filter((_, i) => i !== [...boxesEl.children].indexOf(del.closest('.box-row'))));
    });

    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => {
      if (e.target === back || e.target.closest('[data-close]')) close();
      const k = e.target.closest('[data-kind]');
      if (k) setKind(k.dataset.kind);
    });
    if (pasteFirst) {
      $('container_no').focus();
      const ask = () => toast('กด Ctrl+V ที่ช่อง Container No. เพื่อวางเลขตู้จาก Excel');
      if (navigator.clipboard?.readText) {
        navigator.clipboard.readText().then((t) => { if (t.trim()) pasteBoxes(t); else ask(); }).catch(ask);
      } else ask();
    } else {
      $('service_type').focus();
    }

    back.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-save]');
      if (!b) return;
      const base = {};
      for (const k of ['service_type', 'description', 'customer', 'pic', 'bl_no', 'eta', 'effective_date', 'shipping_line',
        'origin', 'destination', 'pod', 'shipping_agent', 'customer_requirement']) base[k] = $(k).value.trim();
      let boxes = [];
      try { if (kind === 'TR') boxes = boxesFromRows(readBoxes()); } catch (err) { return toastError(err); }
      if (boxes.length > 1 && boxes.some((bx) => !bx.container_no)) return toastError(new Error('มีแถวที่ใส่น้ำหนักแต่ยังไม่มี Container No.'));
      for (const bx of boxes) if (bx.container_no && !/^[A-Z]{4}\d{6,7}$/.test(bx.container_no)) {
        if (!(await confirmDialog(`เลขตู้ "${bx.container_no}" ดูไม่เหมือนรูปแบบปกติ (4 ตัวอักษร + 7 ตัวเลข) บันทึกต่อไหม?`))) return;
        break;
      }
      for (const btn of back.querySelectorAll('button')) btn.disabled = true;
      try {
        const made = [];
        if (job) {
          const p = { ...base, container_no: kind === 'TR' ? boxes[0]?.container_no || '' : null,
            cargo_weight_kg: kind === 'TR' ? boxes[0]?.cargo_weight_kg ?? null : ($('weight').value || null) };
          made.push(await rpc('job_update', { p_id: job.id, p }));
        } else if (kind === 'TR' && boxes.length) {
          for (const bx of boxes) made.push(await rpc('job_create', { p: { kind, ...base, ...bx } }));
        } else {
          made.push(await rpc('job_create', { p: { kind, ...base, cargo_weight_kg: kind === 'SV' ? ($('weight').value || null) : null } }));
        }
        close();
        const wait = made.filter((m) => m.status === 'wait_info').length;
        toast(`${job ? 'บันทึก' : 'เปิดงาน'} ${made.map((m) => m.job_no).join(', ')} แล้ว${wait ? ` · รอข้อมูล ${wait} งาน` : ''}`, 'ok');
        await load();
        if (made[0]?.id) showJob(made[0].id);
        ctx.refreshCounts();
        if (b.dataset.save === 'draft') {
          const firstDraft = made.find((m) => m.status === 'draft');
          if (!firstDraft) return toastError(new Error('งานยังกรอกไม่ครบ จึงยังทำร่างใบแจ้งหนี้ไม่ได้'));
          await rpc('jobs_to_draft', { p_ids: made.filter((m) => m.status === 'draft').map((m) => m.id) });
          ctx.go('drafts', { job: firstDraft.id });
        }
      } catch (err) {
        toastError(err);
        for (const btn of back.querySelectorAll('button')) btn.disabled = false;
      }
    });
  }

  if (canEdit) {
    root.querySelector('#open').addEventListener('click', () => openForm());
    root.querySelector('#paste').addEventListener('click', () => openForm(null, { pasteFirst: true }));
  }

  // งานใหม่จาก KOLA หรือคนอื่นแก้ → โหลดใหม่
  const ch = sb.channel(`sale-jobs-${Math.random()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, () => load())
    .subscribe();
  await load();
  return { unmount: () => { sb.removeChannel(ch); } };
}
