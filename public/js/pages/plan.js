// STEP 1 · Transport plan: Job TR ที่ Sale ตรวจ Draft แล้ว (หรือส่งบัญชีแล้ว) ของวันรับตู้ที่เลือก จัดกลุ่มตาม BL → จับคู่คนขับ → บันทึกร่าง / ยืนยันส่งงาน / แก้ไข
// ERP KOLA ขอยกเลิกแพลน: งานติดป้าย + ปุ่ม "ยกเลิกแพลน" (Fleet กดก่อน) → งานกลับไปแท็บ 2 ของ Sale ให้ยืนยันอีกครั้ง
// ชิป "รถว่าง N คัน" ของวันที่เลือกและอีก 2 วัน (สูตรใน lib/freeTrucks.js) · รถบริษัทเลือกได้เฉพาะคนพร้อมรับงาน: Fleet Officer ตั้งสถานะ
// และส่งยืนยันรายชื่อของวันนั้นที่หน้า จัดการ พขร. ก่อน (ยังไม่ส่ง = ชิป "รอ Officer" ไม่มีรถบริษัทให้เลือก · รถร่วมเลือกได้ตามเดิม)
// บันทึกแพลนแล้วคัดลอกข้อความส่ง SHIPME (ทั้ง BL) / ส่งให้ พขร. รายคน (สูตรใน lib/planText.js)
import { initPage } from '../shell.js';
import { KOLA_POKE_URL } from '../config.js';
import { sb, rpc } from '../sb.js';
import { esc, el, toast, toastError, confirmDialog, copyText } from '../ui.js';
import { todayBkk, addDays, fmtDate, nextWorkDay, isHoliday } from '../lib/dates.js';
import { loadHolidays, watchHolidays } from '../holidays.js';
import { readyCompanyDrivers } from '../lib/freeTrucks.js';
import { platePartsOf, platesOf, shipmeText, driverText, disburseText, companyDisburseText } from '../lib/planText.js';
import { parseBaht, partnerFreight, FREIGHT_EXTRAS, freightExtras, netTransfer, advanceOf, bahtText } from '../lib/planCost.js';
import { moneyInputText } from '../lib/money.js';
import { shipperOf, carryText, carriedOut } from '../lib/jobs.js'; // Shipper ที่ ERP KOLA ส่งมา · งานที่เปิดเองที่ TTN ไม่มี
import { hasRole } from '../lib/roles.js';
import { rateLabel } from '../lib/money.js';
import { accountSummary, openAccountPicker } from '../plan-account-picker.js';
import { parseKg, docWeight } from '../lib/weight.js';
import { weightCheckLink } from '../lib/terminalLinks.js';

const { user } = await initPage({ page: 'plan' });
// สะกิด ERP KOLA ตอนเปิดหน้า: KOLA ส่งชื่อ / เบอร์ชิปปิ้งจาก ERP SHIPME มาเติม plan_shipping_contacts (ขึ้นจอเองทาง realtime · ค่าที่แก้เองไม่ถูกทับ · 17 ธ.ค. 69)
if (KOLA_POKE_URL) fetch(KOLA_POKE_URL, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {});
const root = document.getElementById('root');
const url = new URL(location.href);
const canEdit = hasRole(user.role, 'planner', 'admin');    // Senior Fleet (+ Fleet Manager): จับคู่ / บันทึก / ยืนยันแพลน
const canCost = hasRole(user.role, 'planner', 'admin');   // Senior Fleet (+ Fleet Manager): กรอกค่าขนส่ง / คัดลอกตั้งเบิก — ตรงกับ plan_set_cost (2026121503)
const canReadCost = hasRole(user.role, 'planner', 'readiness', 'account', 'admin');
const canWeigh = hasRole(user.role, 'planner', 'readiness', 'admin'); // Senior Fleet · Fleet Officer (+ Fleet Manager): กรอกน้ำหนักจริง — ตรงกับ plan_set_weight (2026121404)
const DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const dow = (iso) => DOW[new Date(`${iso}T00:00:00Z`).getUTCDay()];
const FREIGHT_HIDDEN = ['service', 'description', 'eta', 'document-weight', 'shipping-line', 'port'];
const FREIGHT_COLUMNS = ['pickup', 'driver', 'freight', 'rate', 'net', 'payee'];
const planRateLabel = (rate) => rate === 0 ? 'ไม่มี' : rateLabel(rate);
const IN_PLAN = ['checked', 'sent'];   // งานที่อยู่ใน Transport plan: Sale ตรวจ Draft แล้ว (ยังไม่ส่งบัญชี) / ส่งบัญชีแล้ว
const PAYMENT_FIELDS = 'job_costs(freight, extra, overweight, overnight, advance, by_name, at), plan_payment_terms(driver_id, wht_rate, payment_accounts(id,tax_name,account_name,bank,account_no))';
const SHIPPING_FIELDS = 'plan_shipping_contacts(name, phone)';
const MESSAGE_SETTINGS_FIELDS = 'backup_name, backup_phone, shipping_names';
const DRIVER_FIELDS = '*, heads(plate, province, trailers(plate, province)), partner_payees(driver_id,tax_name,account_name,bank,account_no)';
const fmtNum = (n) => (n == null || n === '' ? '–' : Number(n).toLocaleString('en-US'));
const kgText = (kg) => (kg == null ? '' : Number(kg).toLocaleString('en-US'));
const whenText = (ts) => new Date(ts).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' });

await mountPlan();

async function mountPlan() {
  let holidays = await loadHolidays();
  let day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : nextWorkDay(todayBkk(), holidays); // เปิดมาที่วันทำงานถัดไป (ข้ามวันหยุด)
  if (url.searchParams.get('tab') === 'payments') {
    url.searchParams.delete('tab');
    history.replaceState(null, '', url);
  }
  const columnPrefsKey = 'ttn.transport-plan.hidden-columns';
  let hiddenColumns = [];
  try {
    const prefs = JSON.parse(localStorage.getItem(columnPrefsKey));
    const columns = Array.isArray(prefs) ? prefs : prefs?.plan;
    if (Array.isArray(columns)) hiddenColumns = columns.filter((id) => id !== 'job');
  } catch {
    // Column choices still work for the current page if browser storage is unavailable.
  }
  let jobs = [];
  let leftRows = []; // BL ที่ตกค้างออกจากวันนี้ไปแล้ว (แถวทึบ)
  let waitReason;
  let loadId = 0;
  let blJobs = new Map(); // bl_no → ตู้ทั้งหมดของ BL KOLA (หารน้ำหนักตามเอกสาร)
  let drivers = [];
  let planDay = null;
  let fleetCtx = {};
  let cancelDays = [];   // วันที่มีคำขอยกเลิกแพลนจาก KOLA ค้างอยู่ [{ date, n }]
  const assign = new Map(); // job_id -> driver_id (ร่างในหน้าจอ)
  const svc = new Map(); // job_id -> plan_service_type
  let companyDefault;
  let pendingCosts = 0;
  const addedExtras = new Set(); // "ตู้:หัวข้อ" ที่กดเพิ่มแล้วแต่ยังไม่ใส่ยอด
  const messageWrites = new Set();
  let dirty = false;
  let openFor = null; // job_id ของช่องคนขับที่เปิดรายการอยู่

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 12px">
      <div class="t"><small>STEP ที่ 1 · งานลากตู้ที่ Sale ตรวจ Draft แล้ว จับคู่คนขับตามวันรับตู้ · ยืนยันแล้วล็อกแพลนของวันนั้น</small><h1>Transport plan</h1></div>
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
    <section class="card"><div class="hd">
      <b id="sum" aria-live="polite"></b><span class="grow"></span>
      ${canEdit ? '<button class="btn sm" type="button" id="shipping-names">ตั้งค่าชื่อชิปปิ้ง</button> <button class="btn sm" type="button" id="backup-contact">ตั้งค่าเบอร์สำรอง</button>' : ''}
      ${canCost ? '<button class="btn sm" type="button" id="freight-columns" aria-pressed="false">กรอกค่าขนส่ง</button>' : ''}
      <details class="plan-columns">
        <summary class="btn sm">เลือกคอลัมน์</summary>
        <div class="plan-columns-menu" id="column-options"></div>
      </details>
      ${canCost ? '<button class="btn sm" type="button" data-pay="company">คัดลอกตั้งเบิกรถบริษัท</button> <button class="btn sm" type="button" data-pay="partner">คัดลอกตั้งเบิกรถร่วม</button>' : ''}</div><div class="tbl-wrap"><table class="tbl transport-table">
      <thead><tr><th class="seq" data-column="seq">ลำดับ</th><th data-column="job">Job No. / Container No.</th><th data-column="service">Service Type</th><th data-column="description">Description</th><th data-column="eta">ETA</th><th data-column="pickup">วันที่รับตู้</th><th class="num" data-column="document-weight">น้ำหนักตามเอกสาร (KG)</th>
        <th class="num" data-column="actual-weight">น้ำหนักจริง (KG)</th><th data-column="shipping-line">สายเรือ</th><th data-column="origin">ต้นทาง</th><th data-column="port">เลขท่าเรือ</th><th data-column="destination">ปลายทาง</th><th class="drv" data-column="driver">คนขับ</th>
        <th class="num" data-column="freight">ค่าขนส่ง (บาท)</th><th class="num" data-column="rate">หัก ณ ที่จ่าย (%)</th><th class="num" data-column="net">ยอดสุทธิ (บาท)</th><th data-column="payee">บัญชีรับเงิน</th></tr></thead>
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
  // น้ำหนักจริง: Senior Fleet / Fleet Officer / Manager กรอกได้ (บันทึกทันที) · คนอื่นเห็นเป็นตัวเลข · ชี้ = ใครกรอกเมื่อไร
  // น้ำหนักตามเอกสารต่อตู้: งาน KOLA ส่งน้ำหนักรวม BL มาทุกตู้ → แสดงค่าเฉลี่ย (วิธีคำนวณอยู่ใน title ตอนชี้)
  const docWeightCell = (x) => {
    const w = docWeight(x, blJobs.get(x.bl_no) || [x]);
    return w.total == null ? fmtNum(w.kg) : `<span title="น้ำหนักรวมทั้ง BL ${fmtNum(w.total)} กก. เฉลี่ย ${w.boxes} ตู้">${fmtNum(w.kg)}</span>`;
  };
  const weightTitle = (w) => (w ? ` title="กรอกโดย ${esc(w.by_name || '-')} · ${esc(whenText(w.at))}"` : '');
  const weightCell = (x) => (canWeigh
    ? `<input class="in wt" data-weight="${x.id}" inputmode="decimal" aria-label="น้ำหนักจริง ${esc(x.job_no)}" value="${esc(kgText(x.job_weights?.kg))}"${weightTitle(x.job_weights)}>`
    : `<span data-weight-text${weightTitle(x.job_weights)}>${fmtNum(x.job_weights?.kg)}</span>`);
  // ปุ่มเช็คน้ำหนักจริงที่เว็บท่าเรือตามเลขท่าเรือ (lib/terminalLinks.js) · กดแล้วเปิดหน้าต่าง popup + คัดลอกเลขตู้ / BL ไว้วาง
  const checkLinkCell = (x) => {
    const link = weightCheckLink(x);
    if (!link) return '';
    const what = link.by === 'bl' ? 'BL' : 'เลขตู้';
    const hint = link.prefilled ? `ค้น${what}ให้แล้ว` : `คัดลอก${what}ไว้วางในช่องค้นหา`;
    return `<a class="btn sm wt-check" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer" data-check-weight="${x.id}"
      title="เปิดเว็บ ${esc(link.name)} · ${hint}" aria-label="เช็คน้ำหนักจริง ${esc(x.job_no)} ที่เว็บ ${esc(link.name)}">เช็ค ↗</a>`;
  };
  // หน้าต่าง popup ชิดขวาของจอ (ไม่เปิดแท็บใหม่) · เว็บ https ใช้หน้าต่างเดียวซ้ำทุกครั้งที่กด
  // เว็บ http (SIAM COMMERCIAL) อาจถูกแก้ระหว่างทาง → เปิดแบบ noopener (สั่งหน้า ERP ไม่ได้) เป็นหน้าต่างแยก · popup ถูกบล็อก = เปิดแท็บแทน
  function openWeightWindow(href) {
    const width = Math.min(1100, Math.round(screen.availWidth * 0.6));
    const height = Math.round(screen.availHeight * 0.85);
    const left = Math.max(0, (screen.availLeft ?? 0) + screen.availWidth - width);
    const top = (screen.availTop ?? 0) + Math.round((screen.availHeight - height) / 2);
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
    if (!href.startsWith('https:')) { window.open(href, '_blank', `${features},noopener`); return; }
    const w = window.open(href, 'ttn-weight-check', features);
    if (w) w.focus(); else window.open(href, '_blank', 'noopener');
  }
  function patchWeight(jobId, w) {
    const x = jobs.find((j) => j.id === jobId);
    if (!x) return;
    x.job_weights = w;
    const cell = root.querySelector(`tr[data-job="${jobId}"] [data-weight], tr[data-job="${jobId}"] [data-weight-text]`);
    if (!cell || cell === document.activeElement) return; // กำลังพิมพ์ช่องนี้อยู่ ไม่ทับ
    cell.outerHTML = weightCell(x);
  }
  const costTitle = (c) => (c?.by_name ? ` title="กรอกโดย ${esc(c.by_name)} · ${esc(whenText(c.at))}"` : '');
  const moneyText = (v) => (v == null ? '' : moneyInputText(v));
  const costAmount = (x, field) => field === 'advance' ? advanceOf(x.job_costs, companyDefault) : partnerFreight(x.job_costs);
  // รถร่วม: ค่าขนส่ง + รายการเพิ่มเติมแยกหัวข้อ (น้ำหนักเกิน / ค่าค้างคืน) + บรรทัดรวม = ยอดตั้งเบิกครั้งที่ 1
  function partnerCost(x) {
    const cost = x.job_costs;
    const extras = new Map(freightExtras(cost).map((e) => [e.key, e.amount]));
    const shown = FREIGHT_EXTRAS.filter(([key]) => extras.has(key) || (canCost && addedExtras.has(`${x.id}:${key}`)));
    const input = (field, label, value) => `<input class="in money" data-cost="${field}" data-job-cost="${x.id}" inputmode="decimal" aria-label="${label} ${esc(x.job_no)}" value="${moneyText(value)}"${costTitle(cost)}>`;
    const main = canCost ? input('freight', 'ค่าขนส่ง', cost?.freight)
      : `<span data-cost-text="freight"${costTitle(cost)}>${cost?.freight == null ? '–' : bahtText(cost.freight)}</span>`;
    const lines = shown.map(([key, label]) => `<div class="cost-extra"><span>${label}</span>${canCost
      ? `${input(key, label, extras.get(key))}<button class="btn sm" type="button" data-drop-extra="${key}" aria-label="ลบ${label} ${esc(x.job_no)}">×</button>`
      : `<span data-cost-text="${key}">${bahtText(extras.get(key))}</span>`}</div>`).join('');
    const rest = FREIGHT_EXTRAS.filter((e) => !shown.includes(e));
    const add = canCost && rest.length ? `<select class="in cost-add" data-add-extra aria-label="เพิ่มค่าขนส่งเพิ่มเติม ${esc(x.job_no)}">
      <option value="">+ เพิ่มเติม</option>${rest.map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select>` : '';
    const total = shown.length ? `<div class="cost-total">รวม <b data-cost-total>${costTotal(x)}</b></div>` : '';
    return `<div class="cost-box">${main}${lines}${add}${total}</div>`;
  }
  const costTotal = (x) => { const v = partnerFreight(x.job_costs); return v == null ? '–' : bahtText(v); };
  function costContent(x) {
    const driver = driverById(assign.get(x.id));
    if (!driver || !canReadCost) return '–';
    if (driver.kind === 'partner') return partnerCost(x);
    const value = costAmount(x, 'advance');
    const box = canCost
      ? `<input class="in money" data-cost="advance" data-job-cost="${x.id}" inputmode="decimal" aria-label="เงินทดรองจ่าย ${esc(x.job_no)}" value="${moneyText(value)}"${costTitle(x.job_costs)}>`
      : `<span data-cost-text="advance"${costTitle(x.job_costs)}>${bahtText(value)}</span>`;
    return `<small class="muted advance-label">เงินทดรองจ่าย</small>${box}`;
  }
  function paymentOf(x, driver) {
    const terms = x.plan_payment_terms?.find((t) => t.driver_id === driver.id);
    const company = driver.kind === 'company';
    const rate = Number(terms?.wht_rate ?? (company ? 0 : 1));
    const amount = costAmount(x, company ? 'advance' : 'freight');
    return { rate, net: netTransfer(amount, 0, rate), payee: company ? null : terms?.payment_accounts ?? driver.partner_payees };
  }

  const accountButtonContent = (payee) =>
    `${accountSummary(payee) || 'เลือกบัญชีรับเงิน'}<span class="acct-caret" aria-hidden="true">▾</span>`;
  function paymentCells(x, driver) {
    if (!driver || !canReadCost) return '<td>–</td><td>–</td><td>–</td>';
    const { rate, net, payee } = paymentOf(x, driver);
    const dis = saved(x) ? '' : ' disabled title="บันทึกคนขับในแพลนก่อน"';
    const rateOptions = [0, 1, 3].map((option) =>
      `<option value="${option}"${option === rate ? ' selected' : ''}>${planRateLabel(option)}</option>`).join('');
    let account = '–';
    if (driver.kind === 'partner') {
      account = canCost
        ? `<button class="btn sm acct-select" type="button" data-account aria-label="เลือกบัญชีรับเงิน ${esc(x.job_no)}" aria-haspopup="dialog" aria-expanded="false"${dis}>${accountButtonContent(payee)}</button>`
        : accountSummary(payee) || '–';
    }
    return `<td class="num">${canCost
      ? `<select class="in rate" data-rate aria-label="หัก ณ ที่จ่าย (%) ${esc(x.job_no)}"${dis}>${rateOptions}</select>`
      : planRateLabel(rate)}</td><td class="num" data-net>${moneyText(net) || '–'}</td><td data-payee-cell>${account}</td>`;
  }

  async function savePayment(x, driver, change) {
    pendingCosts++;
    updatePayButtons();
    try {
      const terms = await rpc('plan_set_payment', { p_job: x.id, p_driver: driver.id, p_change: change });
      const current = jobs.find((j) => j.id === x.id);
      if (current) {
        current.plan_payment_terms = [...(current.plan_payment_terms || []).filter((t) => t.driver_id !== driver.id), terms];
        patchCost(x.id);
        const tr = root.querySelector(`tr[data-job="${x.id}"]`);
        const d = driverById(assign.get(x.id));
        if (tr && d) {
          const p = paymentOf(current, d);
          tr.querySelector('[data-rate]').value = p.rate;
          const accountButton = tr.querySelector('[data-account]');
          if (accountButton) accountButton.innerHTML = accountButtonContent(p.payee);
        }
      }
      toast('บันทึกการตั้งเบิกแล้ว', 'ok');
    } finally {
      pendingCosts--;
      updatePayButtons();
    }
  }
  function patchCost(jobId) {
    const x = jobs.find((j) => j.id === jobId);
    const cell = root.querySelector(`tr[data-job="${jobId}"] [data-cost-cell]`);
    const d = x && driverById(assign.get(jobId));
    const net = cell?.parentElement.querySelector('[data-net]');
    if (net && d) net.textContent = moneyText(paymentOf(x, d).net) || '–';
    if (!x || !cell) return;
    if (!cell.contains(document.activeElement)) { cell.innerHTML = costContent(x); return; }
    const total = cell.querySelector('[data-cost-total]'); // กำลังพิมพ์อยู่ในช่องนี้: แก้เฉพาะยอดรวม
    if (total) total.textContent = costTotal(x);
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

  async function waitingFor(date) {
    const pendingJobs = (status) => sb.from('jobs').select('id', { count: 'exact', head: true })
      .eq('kind', 'TR').eq('status', status).eq('effective_date', date);
    const [draft, incomplete, kola] = await Promise.all([
      pendingJobs('draft'),
      pendingJobs('wait_info'),
      sb.from('kola_plan_rounds').select('id', { count: 'exact', head: true })
        .eq('status', 'pending').contains('ops', JSON.stringify([{ rows: [{ plan_date: date }] }])),
    ]);
    if (draft.count) return ['รอ Sale ยืนยันงาน', `${draft.count} ตู้รอ Sale ตรวจและยืนยันในหน้า Draft ใบแจ้งหนี้`];
    if (kola.count) return ['รอ Sale KOLA รับทราบงาน', 'ERP KOLA ส่งงานมาแล้ว รอ Sale KOLA รับทราบก่อนนำเข้าแพลน'];
    if (incomplete.count) return ['รอข้อมูลให้ครบ', `${incomplete.count} ตู้รอข้อมูลเพิ่มเติมก่อนที่ Sale จะยืนยันงานได้`];
    if (draft.error || incomplete.error || kola.error) {
      return ['ยังตรวจสอบสถานะที่รอไม่ได้', 'ลองโหลดหน้าใหม่เพื่อดูสถานะล่าสุด'];
    }
    return ['รอลูกค้าแจ้งงาน', 'ยังไม่มีงานลากตู้เข้าระบบสำหรับวันรับตู้ที่เลือก'];
  }

  async function load() {
    const id = ++loadId;
    const date = day;
    const from = addDays(date, -1);
    const to = addDays(date, 3);
    const [j, pd, near, pds, dv, un, rr, settings, pc, co, hd] = await Promise.all([
      sb.from('jobs').select(`*, job_weights(kg, by_name, at), ${PAYMENT_FIELDS}, ${SHIPPING_FIELDS}`).eq('kind', 'TR').in('status', IN_PLAN).eq('effective_date', date).order('bl_no').order('job_no'),
      sb.from('plan_days').select('*').eq('plan_date', date).maybeSingle(),
      sb.from('jobs').select('driver_id, effective_date').eq('kind', 'TR').in('status', IN_PLAN).not('driver_id', 'is', null)
        .gte('effective_date', from).lte('effective_date', to),
      sb.from('plan_days').select('plan_date, status').gte('plan_date', from).lte('plan_date', to),
      sb.from('drivers').select(DRIVER_FIELDS).order('code'),
      sb.from('driver_day_status').select('driver_id, day, status').gte('day', date).lte('day', addDays(date, 2)),
      sb.from('driver_rosters').select('day').gte('day', date).lte('day', addDays(date, 2)),
      canReadCost ? sb.from('company_freight_settings').select('amount').single() : { data: null },
      sb.from('jobs').select('effective_date').eq('kind', 'TR').eq('plan_cancel', 'requested'),
      // ตู้ที่ตกค้างออกจากวันนี้ไปแล้ว (แถวทึบท้ายตาราง — ไม่นับในแพลนของวันนี้)
      sb.from('jobs').select('id, bl_no, customer, effective_date, kola_carry').eq('kind', 'TR').neq('status', 'cancelled')
        .neq('effective_date', date).contains('kola_carry', { log: [{ from: date }] }).order('bl_no'),
      loadHolidays(),
    ]);
    if (id !== loadId) return;
    const err = [j, pd, near, pds, dv, un, rr, pc, co, settings].find((r) => r.error);
    if (err) return toastError(err.error);
    const reason = j.data.length ? null : await waitingFor(date);
    if (id !== loadId) return;
    // น้ำหนักตามเอกสาร: ตู้ทั้งหมดของ BL KOLA (ทุกวัน · ไม่นับที่ยกเลิก) ใช้หารน้ำหนักรวม BL → lib/weight.js docWeight
    const kolaBls = [...new Set(j.data.filter((x) => x.source === 'KOLA' && x.bl_no).map((x) => x.bl_no))];
    const siblingsByBl = new Map();
    if (kolaBls.length) {
      const sib = await sb.from('jobs').select('bl_no, source, cargo_weight_kg').eq('kind', 'TR').eq('source', 'KOLA')
        .neq('status', 'cancelled').in('bl_no', kolaBls);
      if (id !== loadId) return;
      if (sib.error) return toastError(sib.error);
      for (const x of sib.data) siblingsByBl.set(x.bl_no, [...(siblingsByBl.get(x.bl_no) || []), x]);
    }
    holidays = hd;
    jobs = j.data;
    leftRows = carriedOut(co.data, date);
    blJobs = siblingsByBl;
    waitReason = reason;
    companyDefault = settings.data?.amount;
    planDay = pd.data;
    drivers = dv.data;
    const perDay = new Map();
    for (const x of pc.data) perDay.set(x.effective_date, (perDay.get(x.effective_date) || 0) + 1);
    cancelDays = [...perDay].map(([date, n]) => ({ date, n })).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const confirmedDays = new Set(pds.data.filter((p) => p.status === 'confirmed').map((p) => p.plan_date));
    fleetCtx = {
      drivers,
      // รับตู้ของวันอื่นที่ Senior บันทึกแล้วนับทันที (ไม่ต้องรอยืนยันแพลน) · วันนี้นับเมื่อยืนยันแล้ว: ที่ยังไม่ยืนยันกำลังจัดอยู่บนหน้านี้
      pickups: near.data.filter((x) => confirmedDays.has(x.effective_date) || x.effective_date !== day)
        .map((x) => ({ driver_id: x.driver_id, date: x.effective_date })),
      off: un.data,
      rosters: new Set(rr.data.map((r) => r.day)),
    };
    assign.clear();
    svc.clear();
    for (const x of jobs) { assign.set(x.id, x.driver_id || null); svc.set(x.id, x.plan_service_type || x.service_type || ''); }
    dirty = false;
    $('#notice').innerHTML = '';
    render();
  }

  const freeOn = (d) => readyCompanyDrivers(d, fleetCtx);
  const sentOn = (d) => fleetCtx.rosters.has(d);

  function applyColumns() {
    const headers = [...$('thead tr').cells];
    const visible = headers.map((th) => !hiddenColumns.includes(th.dataset.column));
    headers.forEach((th, i) => { th.hidden = !visible[i]; });
    for (const row of root.querySelectorAll('#rows tr[data-job]')) {
      visible.forEach((show, i) => { row.cells[i].hidden = !show; });
    }
    const columnCount = visible.filter(Boolean).length;
    const emptyCell = $('[data-empty-plan]');
    if (emptyCell) emptyCell.colSpan = columnCount;
    for (const cell of root.querySelectorAll('#rows tr.grp > td')) cell.colSpan = columnCount;
    $('.transport-table').classList.toggle('custom-columns', columnCount < headers.length);
    const shortcut = $('#freight-columns');
    if (shortcut) {
      shortcut.setAttribute('aria-pressed', String(
        FREIGHT_HIDDEN.every((id) => hiddenColumns.includes(id)) && FREIGHT_COLUMNS.every((id) => !hiddenColumns.includes(id))));
    }
    for (const checkbox of root.querySelectorAll('#column-options input')) {
      checkbox.checked = !hiddenColumns.includes(checkbox.value);
    }
  }

  function setHiddenColumns(columns) {
    hiddenColumns = [...columns];
    try { localStorage.setItem(columnPrefsKey, JSON.stringify(hiddenColumns)); } catch {}
    closeList();
    applyColumns();
  }

  $('#column-options').addEventListener('change', (e) => {
    const checkbox = e.target;
    const columns = new Set(hiddenColumns);
    if (checkbox.checked) columns.delete(checkbox.value);
    else columns.add(checkbox.value);
    setHiddenColumns(columns);
  });
  $('#freight-columns')?.addEventListener('click', (e) => {
    const columns = new Set(hiddenColumns);
    if (e.currentTarget.getAttribute('aria-pressed') === 'true') {
      FREIGHT_HIDDEN.forEach((id) => columns.delete(id));
    } else {
      FREIGHT_HIDDEN.forEach((id) => columns.add(id));
      FREIGHT_COLUMNS.forEach((id) => columns.delete(id));
    }
    setHiddenColumns(columns);
  });
  const columnMenu = $('.plan-columns');
  document.addEventListener('click', (e) => {
    if (!columnMenu.contains(e.target)) columnMenu.open = false;
  });
  columnMenu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && columnMenu.open) {
      columnMenu.open = false;
      columnMenu.querySelector('summary').focus();
    }
  });

  $('#column-options').innerHTML = [...$('thead tr').cells].map((th) =>
    `<label><input type="checkbox" value="${th.dataset.column}"${th.dataset.column === 'job' ? ' disabled' : ''}> ${esc(th.textContent)}</label>`).join('');
  applyColumns();

  const jobNumber = (x) => `<div class="jobno">${esc(x.job_no)}</div><div class="box">${esc(x.container_no || '')}</div>`;
  const costCells = (x, d) => `<td class="num" data-cost-cell>${costContent(x)}</td>${paymentCells(x, d)}`;
  const contactObserver = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      target.classList.remove('stacked');
      if (target.scrollWidth > target.clientWidth) target.classList.add('stacked');
    }
  });
  function driverContact(driver) {
    const plates = platePartsOf(driver).map((plate) => `<span class="contact-line">${esc(plate)}</span>`);
    const phone = driver.phone?.trim();
    const plateText = plates.join('<span class="contact-separator"> - </span>');
    const phoneText = phone ? `<span class="contact-line">${esc(phone)}</span>` : '';
    const separator = plates.length && phone ? '<span class="contact-separator"> · </span>' : '';
    return `<span class="picked-contact">${plateText}${separator}${phoneText}</span>`;
  }

  function render() {
    $('#date').value = day;
    const t = todayBkk();
    const name = (d) => (d === t ? 'วันนี้' : d === addDays(t, 1) ? 'พรุ่งนี้' : d === addDays(t, 2) ? 'มะรืน' : `${dow(d)} ${fmtDate(d).slice(0, 5)}`);
    $('#chips').innerHTML = [0, 1, 2].map((i) => addDays(day, i)).map((d) =>
      `<button type="button" class="chip" data-chip="${d}" aria-pressed="${d === day}">${name(d)} · ${sentOn(d) ? `รถว่าง <b>${freeOn(d).length}</b> คัน` : isHoliday(d, holidays) ? 'วันหยุด' : 'รอ Officer'}</button>`).join('');

    // คำขอยกเลิกแพลนจาก ERP KOLA ที่ยังค้าง (ทุกวัน) — กดวันที่เพื่อไปดู
    $('#cancel-notice').innerHTML = cancelDays.length ? `<div class="banner err row" style="margin-bottom: 10px"><b>ERP KOLA ขอยกเลิกแพลน</b>
      <span>กด "ยกเลิกแพลน" ที่ตู้นั้น แล้ว Sale จะยืนยันอีกครั้งที่หน้า Draft ใบแจ้งหนี้ ·</span>
      ${cancelDays.map((c) => `<button type="button" class="chip" data-chip="${esc(c.date || '')}"${c.date ? '' : ' disabled'}>${c.date ? fmtDate(c.date) : 'ไม่มีวันรับตู้'} · ${c.n} ตู้</button>`).join('')}</div>` : '';

    const groups = groupsOf();
    // จำนวนตู้รวมบนตาราง · ลำดับงานนับต่อกันทั้งวันตามที่แสดง (ผู้ใช้ขอ 14 ธ.ค. 69)
    const boxes = groups.reduce((n, g) => n + g.list.length, 0);
    $('#sum').textContent = `รวม ${boxes} ตู้ · ${groups.length} BL`;
    let seq = 0;
    const dis = locked() ? ' disabled' : '';
    const rows = groups.map((g) => {
      const f = g.list[0];
      const canCopy = g.list.every(saved) && g.list.some((x) => x.driver_id);
      // Shipper ที่ KOLA ส่งมา อยู่ในแถว BL หน้า PIC (งานที่เปิดเองไม่มี = ไม่แสดง)
      const shippers = [...new Set(g.list.map(shipperOf).filter(Boolean))].join(', ');
      // ตู้ตกค้างที่ KOLA ย้ายมาจากวันก่อน (ตู้ที่รับไปแล้วไม่ย้าย จึงอาจมีป้ายบางตู้)
      const carried = [...new Set(g.list.map(carryText).filter(Boolean))];
      return `<tr class="grp" data-bl="${esc(g.k)}"><td><span class="group-label">${esc(g.k)} · ${esc(f.customer || '')}${shippers ? ` · ${esc(shippers)}` : ''} · PIC ${esc(f.pic || '–')} · ${g.list.length} ตู้</span>
          ${carried.map((t) => `<span class="badge warn">${esc(t)}</span>`).join(' ')}
          <button class="btn sm" type="button" data-copy-bl="${esc(g.k)}"${canCopy ? '' : ' disabled title="จับคู่คนขับและบันทึกแพลนก่อน แล้วจึงคัดลอก"'}>คัดลอกส่ง SHIPME</button></td></tr>` +
        g.list.map((x, i) => {
          const dId = assign.get(x.id);
          const d = dId ? driverById(dId) : null;
          const st = svc.get(x.id);
          const ask = x.plan_cancel === 'requested';
          const cls = [i % 2 ? 'alt' : '', ask ? 'ask-cancel' : ''].filter(Boolean).join(' '); // alt = แถบสลับสีในกลุ่ม BL
          return `<tr data-job="${x.id}"${cls ? ` class="${cls}"` : ''}>
            <td class="seq">${++seq}</td><td>${jobNumber(x)}
              ${ask ? `<div class="row" style="gap: 6px; margin-top: 4px"><span class="badge err">KOLA ขอยกเลิกแพลน</span>
                ${canEdit ? `<button class="btn sm danger" type="button" data-plan-cancel="${x.id}">ยกเลิกแพลน</button>` : ''}</div>` : ''}</td>
            <td>${esc(st || '–')}</td><td>${esc(x.description || '–')}</td>
            <td>${fmtDate(x.eta)}</td><td>${fmtDate(x.effective_date)}</td>
            <td class="num">${docWeightCell(x)}</td><td class="num"><div class="wt-box">${weightCell(x)}${checkLinkCell(x)}</div></td>
            <td>${esc(x.shipping_line || '')}</td><td>${esc(x.origin || '')}</td><td>${esc(x.pod || '')}</td><td>${esc(x.destination || '')}</td>
            <td class="drv"><div class="cb">
              <input class="in" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dd" aria-label="คนขับ ${esc(x.job_no)}"
                placeholder="ค้นหาชื่อ / ทะเบียน / เบอร์" value="${esc(d ? labelOf(d) : '')}"${dis}>
              ${canEdit && d?.kind === 'partner' ? '<button class="btn sm" type="button" data-edit-partner>แก้รถร่วม</button>' : ''}
              <button class="btn sm" type="button" data-clear aria-label="ล้างคนขับ ${esc(x.job_no)}"${dis || (d ? '' : ' disabled')}>×</button>
            </div>${d ? `<div class="picked">${kindBadge(d)}${driverContact(d)}
              <div class="plan-driver-actions">
              ${canEdit ? '<button class="btn sm" type="button" data-edit-shipping>ชิปปิ้งต้นทาง</button>' : ''}
              <button class="btn sm" type="button" data-copy-job="${x.id}" aria-label="คัดลอกข้อความให้ พขร. ${esc(x.job_no)}"${saved(x) ? '' : ' disabled title="บันทึกแพลนก่อน แล้วจึงคัดลอก"'}>คัดลอกให้ พขร.</button></div></div>` : ''}</td>${costCells(x, d)}</tr>`;
        }).join('');
    }).join('');
    contactObserver.disconnect();
    // แถวทึบ: BL ที่ตกค้างไปลากวันอื่น — ไม่มีลำดับ ไม่นับยอด
    const left = leftRows.map((r) => `<tr class="grp left-behind"><td><span class="group-label">${esc(r.bl)} · ${esc(r.customer)} · ${r.boxes} ตู้</span>
      <b>${esc(r.text)}</b></td></tr>`).join('');
    $('#rows').innerHTML = (rows || (waitReason ? `<tr><td data-empty-plan class="plan-empty">
      <div class="plan-wait" role="status">
        <strong>${esc(waitReason[0])}</strong>
        <span class="muted">วันรับตู้ ${fmtDate(day)} · ${esc(waitReason[1])}</span>
      </div></td></tr>` : '')) + left;

    applyColumns();
    for (const contact of root.querySelectorAll('.picked-contact')) contactObserver.observe(contact);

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
    updatePayButtons();
  }

  function updatePayButtons() {
    for (const b of root.querySelectorAll('[data-pay]')) {
      b.disabled = pendingCosts > 0 || !jobs.every(saved) || !jobs.some((x) => driverById(x.driver_id)?.kind === b.dataset.pay);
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
      const wait = o.tag === 'partner' && section !== 'company' && !sentOn(day)
        ? '<li class="sep" role="presentation">รถบริษัท · รอ Fleet Officer ส่งรายชื่อพร้อมรับงาน</li>' : '';
      const head = o.tag !== section ? `${wait}<li class="sep" role="presentation">${o.tag === 'partner' ? 'รถร่วม' : o.tag === 'company' ? 'รถบริษัทพร้อมรับงาน' : 'คนขับปัจจุบัน'}</li>` : '';
      section = o.tag;
      // ชื่อ + ป้ายประเภทรถ / ทะเบียนหัวลาก - หาง / เบอร์โทร · สถานะ
      const state = o.tag === 'company' ? '<span class="free">ว่าง</span>' : o.tag === 'current' ? '<span class="muted">จับคู่อยู่</span>' : '';
      const tel = [o.d.phone ? esc(o.d.phone.trim()) : '', state].filter(Boolean).join(' · ');
      return `${head}<li role="option" data-driver="${o.d.id}" aria-selected="${o.d.id === assign.get(openFor)}">
        <div class="o-name"><b>${esc(o.d.name.trim())}</b> ${kindBadge(o.d)}</div>
        <div class="o-plate">${esc(platesOf(o.d))}</div><div class="o-tel">${tel}</div></li>`;
    }).join('') : `<li class="sep" role="presentation">${sentOn(day) ? 'ไม่พบคนขับที่ว่าง' : 'รถบริษัท · รอ Fleet Officer ส่งรายชื่อพร้อมรับงาน'}</li>`;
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
    if (e.key === 'Enter' && e.target.matches('[data-cost]')) {
      e.preventDefault();
      const all = [...root.querySelectorAll(`[data-cost="${e.target.dataset.cost}"]`)];
      const next = all[all.indexOf(e.target) + 1];
      if (next) { next.focus(); next.select(); } else e.target.blur();
      return;
    }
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
  function trackMessageWrite(write) {
    messageWrites.add(write);
    return write.finally(() => messageWrites.delete(write));
  }
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-rate]')) {
      const input = e.target;
      const x = jobs.find((j) => j.id === input.closest('tr').dataset.job);
      const d = driverById(x.driver_id);
      const before = paymentOf(x, d).rate;
      input.disabled = true;
      return savePayment(x, d, { field: 'rate', value: Number(input.value) })
        .catch((err) => { input.value = before; toastError(err); })
        .finally(() => { input.disabled = false; });
    }
    if (e.target.matches('[data-weight]')) return trackMessageWrite(saveWeight(e.target));
    if (e.target.matches('[data-cost]')) return trackMessageWrite(saveCost(e.target));
    if (e.target.matches('[data-add-extra]')) {
      const key = e.target.value;
      const cell = e.target.closest('[data-cost-cell]');
      const x = jobs.find((j) => j.id === cell.parentElement.dataset.job);
      addedExtras.add(`${x.id}:${key}`);
      const main = cell.querySelector('[data-cost="freight"]').value; // ค่าขนส่งที่เพิ่งพิมพ์ อาจกำลังบันทึกอยู่
      cell.innerHTML = costContent(x);
      cell.querySelector('[data-cost="freight"]').value = main;
      cell.querySelector(`[data-cost="${key}"]`).focus();
    }
  });

  // ----- คัดลอกข้อความ -----
  async function copyBl(key) {
    const g = groupsOf().find((y) => y.k === key);
    if (!g) return;
    const tg = textGroup(g);
    const missing = tg.rows.filter((r) => !r.driver).length;
    await copyText(shipmeText(tg, { places: await placeNames() }));
    toast(`คัดลอกข้อความส่ง SHIPME แล้ว · ${key} · ${tg.rows.length} ตู้${missing ? ` · ยังไม่มีคนขับ ${missing} ตู้` : ''}`, 'ok');
  }
  // รหัสสถานที่ → ชื่อ (ตั้งค่า → สถานที่) ใช้ในข้อความคัดลอก · อ่านใหม่ทุกครั้งที่คัดลอก
  async function placeNames() {
    const { data, error } = await sb.from('lookups').select('code, label').eq('kind', 'place').not('code', 'is', null);
    if (error) throw error;
    return Object.fromEntries(data.map((p) => [p.code.trim().toUpperCase(), p.label]));
  }
  async function driverMessageSettings() {
    const { data, error } = await sb.from('plan_driver_message_settings').select(MESSAGE_SETTINGS_FIELDS).eq('singleton', true).single();
    if (error) throw error;
    return data;
  }

  function openContactEditor(title, fields, save) {
    const dlg = el(`<dialog class="plan-contact-dialog" aria-labelledby="plan-contact-title"><form>
      <h2 id="plan-contact-title">${esc(title)}</h2>
      ${fields.map(({ label, name, value, phone, multiline }) => `<label class="field">${label}
        ${multiline ? `<textarea class="in" name="${name}" rows="6">${esc(value)}</textarea>`
          : `<input class="in" name="${name}" value="${esc(value)}"${phone ? ' type="tel"' : ''} maxlength="160">`}</label>`).join('')}
      <div class="row"><button type="submit" class="btn primary">บันทึก</button><button type="button" class="btn" data-dismiss>ยกเลิก</button></div>
    </form></dialog>`);
    root.append(dlg);
    const form = dlg.querySelector('form');
    const button = form.querySelector('[type=submit]');
    dlg.addEventListener('close', () => dlg.remove());
    dlg.querySelector('[data-dismiss]').addEventListener('click', () => dlg.close());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      try {
        await save(Object.fromEntries(new FormData(form)));
        dlg.close();
        toast('บันทึกแล้ว', 'ok');
      } catch (err) {
        button.disabled = false;
        toastError(err);
      }
    });
    dlg.showModal();
  }

  function editPartner(driver) {
    const [head, ...trailers] = platePartsOf(driver);
    openContactEditor(`แก้รถร่วม · ${driver.name}`, [
      { label: 'ทะเบียนหัวลาก', name: 'head', value: head },
      { label: 'ทะเบียนหาง', name: 'trailer', value: trailers.join(' - ') },
      { label: 'เบอร์โทร พขร.', name: 'phone', value: driver.phone, phone: true },
    ], async (values) => {
      const updated = await rpc('plan_update_partner_vehicle', { p_driver: driver.id, p_head: values.head, p_trailer: values.trailer, p_phone: values.phone });
      Object.assign(driverById(driver.id) || driver, updated);
      render();
    });
  }

  function editShipping(job) {
    openContactEditor(`ชิปปิ้งต้นทาง · ${job.container_no || job.job_no}`, [
      { label: 'ชิปปิ้งต้นทาง', name: 'name', value: job.plan_shipping_contacts?.name || job.shipping_agent },
      { label: 'เบอร์ติดต่อชิปปิ้ง', name: 'phone', value: job.plan_shipping_contacts?.phone, phone: true },
    ], async (values) => {
      const updated = await rpc('plan_set_shipping_contact', { p_job: job.id, p_name: values.name, p_phone: values.phone });
      const current = jobs.find((x) => x.id === job.id);
      if (current) current.plan_shipping_contacts = updated;
    });
  }

  async function updateDriverMessageSettings(values) {
    const { error } = await sb.from('plan_driver_message_settings').update(values)
      .eq('singleton', true).select(MESSAGE_SETTINGS_FIELDS).single();
    if (error) throw error;
  }

  async function editShippingNames() {
    const settings = await driverMessageSettings();
    const value = Object.entries(settings.shipping_names).map(([code, name]) => `${code} = ${name}`).join('\n');
    openContactEditor('ตั้งค่าชื่อชิปปิ้ง', [
      { label: 'ชื่อเดิม = ชื่อที่ใช้ในข้อความ (หนึ่งคู่ต่อบรรทัด)', name: 'aliases', value, multiline: true },
    ], async ({ aliases }) => {
      const names = new Map();
      for (const line of aliases.split('\n').map((line) => line.trim()).filter(Boolean)) {
        const [code, name, extra] = line.split('=').map((part) => part.trim());
        if (!code || !name || extra !== undefined) throw new Error('ใช้รูปแบบ BEST = เบส หนึ่งคู่ต่อบรรทัด');
        const key = code.toUpperCase();
        if (names.has(key)) throw new Error(`ชื่อเดิมซ้ำกัน: ${code}`);
        names.set(key, name);
      }
      await updateDriverMessageSettings({ shipping_names: Object.fromEntries(names) });
    });
  }

  async function editBackupContact() {
    const backup = await driverMessageSettings();
    openContactEditor('ตั้งค่าเบอร์สำรองชิปปิ้งต้นทาง', [
      { label: 'ชื่อผู้ติดต่อสำรอง', name: 'name', value: backup?.backup_name },
      { label: 'เบอร์โทรสำรอง', name: 'phone', value: backup?.backup_phone, phone: true },
    ], (values) => updateDriverMessageSettings({
      backup_name: values.name.trim() || null, backup_phone: values.phone.trim() || null,
    }));
  }

  async function copyJob(jobId) {
    const current = jobs.find((x) => x.id === jobId);
    if (!current?.driver_id || !saved(current)) return;
    await Promise.all(messageWrites);
    const [{ data: job, error }, settings, places] = await Promise.all([
      sb.from('jobs').select(`id, effective_date, bl_no, container_no, description, destination, origin, pod, shipping_agent,
        driver_id, driver:drivers!driver_id(${DRIVER_FIELDS}), job_weights(kg), job_costs(freight, extra), ${SHIPPING_FIELDS}`)
        .eq('id', jobId).in('status', IN_PLAN).maybeSingle(),
      driverMessageSettings(),
      placeNames(),
    ]);
    if (error) throw error;
    if (!job?.driver || job.driver_id !== assign.get(jobId)) throw new Error('คนขับในแพลนมีการเปลี่ยนแปลง');
    const freight = job.driver.kind === 'partner' ? partnerFreight(job.job_costs) : null;
    await copyText(driverText(job, job.driver, { freight, backup: settings, shippingNames: settings.shipping_names, places }));
    toast(`คัดลอกข้อความของ ${job.driver.name.trim()} แล้ว · ${job.container_no || ''}`, 'ok');
  }

  // อ่านยอดและบัญชีพร้อมกันอีกครั้งก่อนคัดลอก เพื่อใช้ข้อมูลที่บันทึกล่าสุด
  async function copyPay(kind) {
    const copyDay = day;
    const { data, error } = await sb.from('jobs')
      .select(`id, bl_no, container_no, driver_id, driver:drivers!driver_id(${DRIVER_FIELDS}), ${PAYMENT_FIELDS}`)
      .eq('kind', 'TR').in('status', IN_PLAN).eq('effective_date', copyDay).order('bl_no').order('job_no');
    if (error) throw error;
    if (day !== copyDay || !jobs.every(saved) || pendingCosts) throw new Error('แพลนมีการเปลี่ยนแปลง กรุณาคัดลอกอีกครั้ง');
    const rows = data.filter((x) => x.driver?.kind === kind).map((x) => ({ x, d: x.driver }));
    if (!rows.length) throw new Error('ไม่มีตู้ของรถประเภทนี้ในแพลนที่บันทึกแล้ว');
    if (kind === 'company') {
      await copyText(companyDisburseText(day, rows.map(({ x, d }) => ({
        bl: x.bl_no, container_no: x.container_no, driver: d, amount: costAmount(x, 'advance'), ...paymentOf(x, d),
      }))));
      return toast(`คัดลอกตั้งเบิกรถบริษัทแล้ว · ${rows.length} ตู้`, 'ok');
    }
    const ready = rows.filter(({ x }) => partnerFreight(x.job_costs) != null);
    if (!ready.length) throw new Error('ยังไม่มีตู้รถร่วมที่ใส่ค่าขนส่ง');
    await copyText(disburseText(day, ready.map(({ x, d }) => ({
      bl: x.bl_no, container_no: x.container_no, driver: d, ...paymentOf(x, d),
    }))));
    const noCost = rows.length - ready.length;
    const noBank = ready.filter(({ x, d }) => !paymentOf(x, d).payee?.account_no).length;
    toast(`คัดลอกข้อความตั้งเบิกแล้ว · ${ready.length} ตู้${noCost ? ` · ยังไม่ใส่ค่าขนส่ง ${noCost} ตู้` : ''}${noBank ? ` · ไม่มีเลขบัญชี ${noBank} ตู้` : ''}`, 'ok');
  }

  // ----- ปุ่ม -----
  async function changeDay(d) {
    if (dirty && !(await confirmDialog('มีการแก้ไขที่ยังไม่บันทึก เปลี่ยนวันโดยไม่บันทึก?'))) return render();
    day = d;
    waitReason = null;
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
    const check = e.target.closest('a[data-check-weight]');
    if (check) {
      const x = jobs.find((j) => j.id === check.dataset.checkWeight);
      const link = x && weightCheckLink(x);
      if (!link?.copy) return;
      if (!link) return;
      e.preventDefault();
      const what = link.by === 'bl' ? 'BL' : 'เลขตู้';
      const copied = link.copy ? copyText(link.copy) : null; // คัดลอกก่อนเปิดหน้าต่าง ตอนหน้านี้ยังโฟกัสอยู่
      openWeightWindow(link.url);
      if (!copied) return;
      return copied
        .then(() => toast(`เปิดเว็บ ${link.name} · คัดลอก${what} ${link.copy} แล้ว${link.prefilled ? '' : ' (วางในช่องค้นหา)'}`, 'ok'))
        .catch(() => toast(`เปิดเว็บ ${link.name} · ${what} ${link.copy}`, 'ok'));
    }
    const t = e.target.closest('button, [data-chip]');
    if (!t) return;
    if (t.dataset.chip) return changeDay(t.dataset.chip);
    if (t.matches('[data-clear]')) return setDriver(t.closest('tr').dataset.job, null);
    if (t.dataset.copyBl != null) return copyBl(t.dataset.copyBl).catch(toastError);
    if (t.id === 'shipping-names' && canEdit) return editShippingNames().catch(toastError);
    if (t.id === 'backup-contact' && canEdit) return editBackupContact().catch(toastError);
    if (canEdit && (t.hasAttribute('data-edit-partner') || t.hasAttribute('data-edit-shipping'))) {
      const job = jobs.find((x) => x.id === t.closest('tr').dataset.job);
      if (!job) return;
      if (t.hasAttribute('data-edit-shipping')) return editShipping(job);
      const driver = driverById(assign.get(job.id));
      if (driver?.kind === 'partner') return editPartner(driver);
      return;
    }
    if (t.dataset.copyJob) return copyJob(t.dataset.copyJob).catch(toastError);
    if (t.dataset.planCancel) return cancelPlan(t.dataset.planCancel);
    if (t.hasAttribute('data-account')) {
      const x = jobs.find((j) => j.id === t.closest('tr').dataset.job);
      const d = driverById(x?.driver_id);
      if (d?.kind !== 'partner' || !saved(x)) return;
      return openAccountPicker(t, {
        partnerAccounts: drivers.map((driver) => driver.partner_payees).filter(Boolean),
        currentAccount: paymentOf(x, d).payee, defaultAccount: d.partner_payees, select: (change) => savePayment(x, d, change),
      });
    }
    if (t.dataset.dropExtra) return dropExtra(t);
    if (t.dataset.pay) return copyPay(t.dataset.pay).catch(toastError);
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

  // ----- ค่าขนส่ง: บันทึกทีละช่องทันที เหมือนน้ำหนักจริง (แก้ได้แม้ยืนยันแพลนแล้ว) -----
  async function saveCost(input) {
    const x = jobs.find((j) => j.id === input.dataset.jobCost);
    if (!x) return;
    const field = input.dataset.cost;
    const amountNow = () => (field === 'advance' ? costAmount(x, field) : x.job_costs?.[field] ?? null);
    const cur = amountNow();
    const back = () => { input.value = moneyText(cur); };
    const p = parseBaht(input.value);
    if (!p.ok) { back(); return toastError(new Error(p.error)); }
    if (p.amount === (cur == null ? null : Number(cur))) return back();
    pendingCosts++;
    updatePayButtons();
    try {
      const c = await rpc('plan_set_cost', { p_job: x.id, p_field: field, p_amount: field === 'advance' ? p.amount ?? companyDefault : p.amount });
      x.job_costs = c;
      addedExtras.delete(`${x.id}:${field}`);
      patchCost(x.id);
      input.value = moneyText(amountNow());
      toast(`บันทึกค่าขนส่งแล้ว · ${x.container_no || x.job_no}`, 'ok');
    } catch (err) {
      back();
      toastError(err);
    } finally {
      pendingCosts--;
      updatePayButtons();
    }
  }

  // × ท้ายรายการเพิ่มเติม: ยังไม่ใส่ยอด = เอาช่องออก · มียอดแล้ว = ลบยอดในฐานข้อมูล
  async function dropExtra(button) {
    const key = button.dataset.dropExtra;
    const cell = button.closest('[data-cost-cell]');
    const x = jobs.find((j) => j.id === cell.parentElement.dataset.job);
    button.disabled = true;
    pendingCosts++;
    updatePayButtons();
    try {
      await Promise.all(messageWrites); // ยอดที่เพิ่งพิมพ์กำลังบันทึก → รอก่อนแล้วจึงลบ
      if (x.job_costs?.[key] != null) {
        x.job_costs = await rpc('plan_set_cost', { p_job: x.id, p_field: key, p_amount: null });
        toast(`ลบค่าขนส่งเพิ่มเติมแล้ว · ${x.container_no || x.job_no}`, 'ok');
      }
      addedExtras.delete(`${x.id}:${key}`);
      document.activeElement?.blur?.();
      patchCost(x.id);
    } catch (err) {
      button.disabled = false;
      toastError(err);
    } finally {
      pendingCosts--;
      updatePayButtons();
    }
  }

  // ----- Realtime: คนอื่นแก้แพลน / Sale ส่งงานเพิ่ม / Fleet Officer ตั้งสถานะ พขร. หรือส่งรายชื่อพร้อมรับงาน -----
  let timer;
  let pendingLoad = false;
  const TYPING = '[data-weight], [data-cost], [data-rate], [data-add-extra]';
  root.addEventListener('focusout', (e) => {
    if (!pendingLoad || !e.target.matches(TYPING)) return;
    setTimeout(() => { if (pendingLoad && !document.activeElement?.matches?.(TYPING) && !dirty && dd.hidden) { pendingLoad = false; load(); } }, 300);
  });
  const onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.activeElement?.matches?.(TYPING)) { pendingLoad = true; return; } // รอพิมพ์น้ำหนักเสร็จ
      if (document.querySelector('.acct-pop:popover-open') || pendingCosts) return onChange();
      if (!dirty && dd.hidden) return load();
      $('#notice').innerHTML = '<div class="banner warn" style="margin-bottom: 10px">มีการเปลี่ยนแปลงจากผู้ใช้อื่น · บันทึกหรือเปลี่ยนวันเพื่อดูข้อมูลล่าสุด</div>';
    }, 400);
  };
  // ทุกตารางในนี้ต้องอยู่ใน supabase_realtime: ขาดตารางเดียว ทั้งช่องจะไม่ได้รับอะไรเลย (เทสต์ tests/db/realtime.test.js)
  sb.channel('plan-page')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'company_freight_settings' }, (p) => {
      companyDefault = p.new.amount;
      for (const x of jobs) if (x.job_costs?.advance == null) patchCost(x.id);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'plan_shipping_contacts' }, (p) => {
      const x = jobs.find((j) => j.id === (p.new?.job_id || p.old?.job_id));
      if (x) x.plan_shipping_contacts = p.eventType === 'DELETE' ? null : p.new;
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'plan_payment_terms' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'plan_days' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_day_status' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_rosters' }, onChange)
    // น้ำหนักจริงที่คนอื่นกรอก: แก้เฉพาะช่องนั้น ไม่รีเฟรชทั้งหน้า ไม่ขึ้นแถบเตือน (คนขับที่เลือกค้างไว้ไม่หาย)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'job_weights' }, (p) => {
      const id = p.new?.job_id || p.old?.job_id;
      if (id) patchWeight(id, p.eventType === 'DELETE' ? null : p.new);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'job_costs' }, (p) => {
      const id = p.new?.job_id || p.old?.job_id;
      const x = id && jobs.find((j) => j.id === id);
      if (!x) return;
      x.job_costs = p.eventType === 'DELETE' ? null : p.new;
      patchCost(id);
    })
    .subscribe();
  watchHolidays(onChange);

  await load();
}
