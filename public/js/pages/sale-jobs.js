// Sale แท็บ 1: ใส่ข้อมูลงาน · จัดกลุ่มตาม Bill of Lading · เปิดงาน TR/SV · วางเลขตู้จาก Excel · งานจาก KOLA
import { sb, rpc } from '../sb.js';
import { KOLA_POKE_URL } from '../config.js';
import { esc, el, toast, toastError, confirmDialog } from '../ui.js';
import { fmtDate, todayBkk } from '../lib/dates.js';
import { STATUS_LABEL, missingFields, parsePastedContainers, boxesFromRows } from '../lib/jobs.js';

const FILTERS = [
  ['all', 'ทั้งหมด', () => true],
  ['wait_info', 'รอข้อมูล', (j) => j.status === 'wait_info'],
  ['draft', 'Draft', (j) => j.status === 'draft'],
  ['checked', 'ตรวจแล้ว', (j) => j.status === 'checked'],
  ['sent', 'ส่งแล้ว', (j) => j.status === 'sent'],
  ['cancelled', 'ยกเลิก', (j) => j.status === 'cancelled'],
  ['kola', 'จาก KOLA', (j) => j.source === 'KOLA'],
];
const BADGE = { wait_info: 'warn', draft: 'info', checked: 'ok', sent: 'navy', cancelled: 'err' };
// รอบการส่งแพลนจาก ERP KOLA ที่รอรับทราบ (kola_plan_rounds · supabase/migrations/2026120715_kola_rounds.sql)
const ROUND_ACTION = { add: ['เพิ่ม', 'ok'], edit: ['แก้', 'info'], move: ['ย้ายวัน', 'warn'], remove: ['ลด', 'err'] };
const ROUND_FIELD = { bl: 'เลข BL', containers: 'ตู้', eta: 'ETA', port: 'ท่า', customer: 'ชิปเปอร์', vessel: 'สายเรือ', vesselName: 'เรือ', sheetCustomer: 'PIC', weightKg: 'น้ำหนัก' };
const dm = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}` : '–');
const roundWhen = (iso) => new Date(iso).toLocaleString('th-TH-u-ca-gregory', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
function roundOpText(op) {
  const out = [op.action === 'move' ? `จาก ${dm(op.fromDate)} → ${dm(op.transportDate)}` : `${op.action === 'remove' ? 'เดิมลาก' : 'ลาก'} ${dm(op.transportDate)}`];
  if (op.action !== 'remove') out.push(`${(op.rows || []).length} ตู้`);
  if (op.prevBl) out.push(`เลข BL เดิม ${op.prevBl}`);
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
  let filter = 'all';
  let rounds = [];   // รอบจาก ERP KOLA ที่รอรับทราบ (เฉพาะฝั่ง Sale KOLA)

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 16px">
      <div class="t"><small>${ctx.desk === 'kola' ? 'งานที่ ERP KOLA ส่งมา · เติมข้อมูลที่ขาดแล้วทำร่างใบแจ้งหนี้' : 'งานที่เปิดเอง · 1 ตู้ = 1 Job'}</small><h1>Job &amp; Service Information</h1></div>
      <div class="row" ${canOpen ? '' : 'hidden'}>
        <button class="btn" type="button" id="paste">วางจาก Excel</button>
        <button class="btn primary" type="button" id="open" aria-haspopup="dialog">+ เปิดงานใหม่</button>
      </div>
    </div>
    <section class="card" id="kola-rounds" style="margin-bottom: 16px" hidden></section>
    <section class="card">
      <div class="hd"><h2 class="grow">ข้อมูลงาน</h2><div class="filters" role="group" aria-label="กรอง" id="filters"></div></div>
      <div class="tbl-wrap">
        <table class="tbl" style="min-width: 1200px">
          <thead><tr><th>Job No. / Container No.</th><th>Description</th><th>PIC</th><th>ETA</th><th>Effective</th>
            <th class="num">Cargo Weight (KG)</th><th>Shipping Line</th><th>Origin</th><th>Destination</th><th>POD</th>
            <th>Customer Requirement</th><th></th></tr></thead>
          <tbody id="empty"></tbody>
        </table>
      </div>
    </section>`;
  const table = root.querySelector('table');

  async function load() {
    const { data, error } = await sb.from('jobs').select('*').eq('desk', ctx.desk).order('created_at', { ascending: false }).limit(1000);
    if (error) return toastError(error);
    jobs = data;
    render();
    await loadRounds();
  }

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
      <div class="bd">
        <div class="banner warn" style="margin-bottom: 10px">งานในหน้านี้ยังไม่เปลี่ยนจนกว่าจะกดรับทราบ — กดแล้วระบบปรับงานจาก KOLA ตามทุกรอบด้านล่าง (เรียงตามเวลาที่ KOLA ส่ง):
          เพิ่ม / แก้ / ย้ายวันตามที่ KOLA ส่ง · BL หรือตู้ที่ KOLA ลดออก = ยกเลิกงาน (งานที่ส่งบัญชีแล้วไม่ยกเลิก)</div>
        ${rounds.map((r) => `<div style="margin-top: 10px"><b>${esc(roundWhen(r.sent_at))}</b> <span class="muted">· ส่งโดย ${esc(r.sent_by || 'KOLA')} · ${(r.ops || []).length} รายการ</span>
          <ul style="margin: 4px 0 0; padding-left: 0; list-style: none">${(r.ops || []).map((op) => `<li style="margin: 4px 0">
            <span class="badge ${(ROUND_ACTION[op.action] || [])[1] || ''}">${esc((ROUND_ACTION[op.action] || [op.action])[0])}</span>
            ${op.test ? '<span class="badge err">ทดสอบ</span>' : ''} <b>${esc(op.bl)}</b>${op.customer ? ` · ${esc(op.customer)}` : ''}
            <span class="muted">· ${esc(roundOpText(op))}</span></li>`).join('')}</ul></div>`).join('')}
      </div>` : ''}`;
    box.querySelector('#round-ack')?.addEventListener('click', ackRounds);
  }

  async function ackRounds(e) {
    const total = rounds.reduce((n, r) => n + (r.ops || []).length, 0);
    if (!(await confirmDialog(`รับทราบแพลนจาก ERP KOLA ${rounds.length} รอบ (${total} รายการ) แล้วปรับงานตามนี้?`))) return;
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
    } catch (err) { e.target.disabled = false; toastError(err); }
  }

  function render() {
    root.querySelector('#filters').innerHTML = FILTERS.map(([k, label, f]) =>
      `<button type="button" data-f="${k}" aria-pressed="${k === filter}">${label} · ${jobs.filter(f).length}</button>`).join('');
    const show = jobs.filter(FILTERS.find((f) => f[0] === filter)[2]);
    for (const tb of table.querySelectorAll('tbody[data-bl]')) tb.remove();
    table.querySelector('#empty').innerHTML = show.length ? '' : '<tr><td colspan="12" class="muted">ไม่มีงานในตัวกรองนี้</td></tr>';
    const groups = new Map();
    for (const j of show) {
      const key = `${j.kind}|${j.bl_no || ''}|${j.customer || ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(j);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.job_no.localeCompare(b.job_no));
      const g = list[0];
      const counts = {};
      for (const j of list) counts[j.status] = (counts[j.status] || 0) + 1;
      const tb = document.createElement('tbody');
      tb.dataset.bl = g.bl_no || '';
      tb.innerHTML = `<tr class="grp"><td colspan="12"><b>${g.kind === 'TR' ? 'TR · ขนส่ง' : 'SV · บริการ'}</b>
        · BL ${esc(g.bl_no || '(ยังไม่มี)')} · ${esc(g.customer || g.source_data?.customer_raw || '(ยังไม่ระบุลูกค้า)')} · ${list.length} ${g.kind === 'TR' ? 'ตู้' : 'งาน'}
        <span class="muted">· ${Object.entries(counts).map(([s, n]) => `${STATUS_LABEL[s]} ${n}`).join(' · ')}</span></td></tr>`
        + list.map(row).join('');
      table.append(tb);
    }
  }

  function row(j) {
    const miss = missingFields(j);
    const actions = canEdit ? [
      ['wait_info', 'draft'].includes(j.status) ? `<button class="btn sm" data-act="edit">แก้ไข</button>` : '',
      ['wait_info', 'draft', 'checked'].includes(j.status) ? `<button class="btn sm danger" data-act="cancel">ยกเลิกงาน</button>` : '',
    ].join(' ') : '';
    const place = (code) => esc(code || '–');
    return `<tr data-job="${j.id}">
      <td><div class="jobno">${esc(j.job_no)} <span class="badge ${BADGE[j.status]}">${STATUS_LABEL[j.status]}</span>
        ${j.source === 'KOLA' ? '<span class="badge warn">จาก KOLA</span>' : ''}${j.source_data?.test ? ' <span class="badge err" title="KOLA ส่งมาจากเมนูทดสอบส่งแพลน ไม่ใช่การสั่งลากจริง">ทดสอบ</span>' : ''}</div>
        <div class="box">${esc(j.container_no || (j.kind === 'SV' ? 'งานบริการ' : '(ยังไม่มีเลขตู้)'))}</div>
        ${j.status === 'wait_info' && miss.length ? `<div class="box" style="color: var(--warn)">ขาด: ${esc(miss.join(', '))}</div>` : ''}</td>
      <td>${esc(j.description || '–')}</td><td>${esc(j.pic || '–')}</td><td>${fmtDate(j.eta) || '–'}</td><td>${fmtDate(j.effective_date) || '–'}</td>
      <td class="num">${kg(j.cargo_weight_kg)}</td><td>${esc(j.shipping_line || '–')}</td><td>${place(j.origin)}</td>
      <td>${place(j.destination || j.source_data?.destination_raw)}</td><td>${esc(j.pod || '–')}</td>
      <td style="max-width: 220px">${esc(j.customer_requirement || '')}</td><td style="white-space: nowrap">${actions}</td>
    </tr>${j.kola_resent_after_cancel ? `<tr class="kola-warn"><td colspan="12">⚠ KOLA ส่งตู้ ${esc(j.container_no)} มาอีกครั้งหลังงานนี้ถูกยกเลิก · ระบบไม่เปิดงานกลับเอง ถ้าต้องทำต่อให้เปิดงานใหม่</td></tr>` : ''}`;
  }

  root.querySelector('#filters').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    render();
  });

  table.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const j = jobs.find((x) => x.id === b.closest('tr').dataset.job);
    if (b.dataset.act === 'edit') return openForm(j);
    if (!(await confirmDialog(`ยกเลิกงาน ${j.job_no}? เลข Job นี้จะถูกข้าม ไม่นำกลับมาใช้`))) return;
    try {
      await rpc('job_cancel', { p_id: j.id });
      toast(`ยกเลิก ${j.job_no} แล้ว`, 'ok');
      await load();
      ctx.refreshCounts();
    } catch (err) { toastError(err); }
  });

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
          <span class="muted grow" style="font-size: 12px">ถ้ายกเลิกงาน เลข Job เดิมจะถูกข้าม ไม่นำกลับมาใช้ · ช่องที่ยังไม่ครบ งานจะเป็น "รอข้อมูล"</span>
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
        const waiting = made.filter((m) => m.status === 'wait_info').length;
        toast(`${job ? 'บันทึก' : 'เปิดงาน'} ${made.map((m) => m.job_no).join(', ')} แล้ว${waiting ? ` · รอข้อมูล ${waiting} งาน` : ''}`, 'ok');
        await load();
        ctx.refreshCounts();
        if (b.dataset.save === 'draft') {
          const firstDraft = made.find((m) => m.status === 'draft');
          if (!firstDraft) return toastError(new Error('งานยังกรอกไม่ครบ จึงยังทำร่างใบแจ้งหนี้ไม่ได้'));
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
  return { unmount: () => sb.removeChannel(ch) };
}
