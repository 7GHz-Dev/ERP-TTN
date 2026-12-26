// งานทั้งหมด: ทุกตู้ของวันที่ยืนยันแพลนแล้ว ในตารางเดียวต่อลงมา (วันรับตู้ล่าสุดอยู่บน · เลื่อนลงโหลดต่อ) + ตั้งเบิกรอบ 2 ขึ้นไปของรถร่วม
// กรอง / ค้นหา / ยอดรวมคิดในฐานข้อมูล (all_jobs) · รอบ 1 = ยอดในแพลน ดูอย่างเดียว · รอบเพิ่มผ่าน job_round_save / job_round_cancel (2026122601)
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, el, toast, toastError, confirmDialog, copyText } from '../ui.js';
import { fmtDate } from '../lib/dates.js';
import { parseBaht, netTransfer, bahtText } from '../lib/planCost.js';
import { payLines, payDetail, jobDetail } from '../lib/allJobs.js';
import { moneyInputText } from '../lib/money.js';
import { platePartsOf, extraDisburseText } from '../lib/planText.js';
import { hasRole } from '../lib/roles.js';
import { accountSummary, openAccountPicker } from '../plan-account-picker.js';

const { user } = await initPage({ page: 'all-jobs' });
const canEdit = hasRole(user.role, 'planner', 'admin'); // ตรงกับ job_round_save
const PAGE = 100;
const root = document.getElementById('root');
root.innerHTML = `
  <div class="page-head"><div class="t"><small>ทุกตู้ที่ยืนยันส่งงานแล้ว จากทุกวันรับตู้ · รถร่วมตั้งเบิกครั้งที่ 2 ขึ้นไปได้ที่นี่</small><h1>งานทั้งหมด</h1></div></div>
  <div class="filters">
    <input class="in" type="search" id="q" aria-label="ค้นหา BL, เลขตู้, Shipper, พขร. หรือลูกค้า" placeholder="ค้นหา BL, เลขตู้, Shipper, พขร. หรือลูกค้า" autocomplete="off">
    <select class="in" id="month" aria-label="เดือนที่รับตู้"><option value="">ทุกเดือน</option></select>
    <select class="in" id="kind" aria-label="ประเภทรถ"><option value="">รถทุกประเภท</option><option value="partner">รถร่วม</option><option value="company">รถบริษัทฯ</option></select>
    <label class="check"><input type="checkbox" id="extra"> เฉพาะที่เบิกเพิ่ม</label>
  </div>
  <section class="card"><div class="hd"><div id="sum" aria-live="polite"></div></div>
    <div class="tbl-wrap"><table class="tbl all-jobs-table">
      <thead><tr><th>ลำดับ</th><th>Job No. / Container No.</th><th>BL</th><th>ลูกค้า</th><th>Shipper</th><th>Service Type</th><th>Description</th><th>วันที่รับตู้</th><th>ปลายทาง</th><th>คนขับ</th>
        <th>ยอดรวมหลังภาษี (บาท)</th><th>ยอดชำระ (บาท)</th></tr></thead>
      <tbody id="rows"></tbody></table></div>
    <div id="more" role="status"></div></section>
  <div id="tip" role="tooltip" hidden></div>`;
const $ = (s) => root.querySelector(s);

let rows = [];
let count = 0;
let seq = 0;      // คำขอล่าสุดเท่านั้นที่แสดงผล
let busy = false;

const filters = () => ({ q: $('#q').value.trim(), month: $('#month').value, kind: $('#kind').value, extra: $('#extra').checked });
const sumBaht = (list) => list.reduce((t, v) => t + Math.round(Number(v) * 100), 0) / 100;
const STATE = { reopened: '<span class="badge warn">แพลนกำลังแก้ไข</span>', cancelled: '<span class="badge err">ยกเลิก</span>' };

const shownAmount = (l, v) => (v == null ? '<span class="muted">ยังไม่ใส่ค่าขนส่ง</span>' : `<span class="what">${esc(l.label)}</span> ${bahtText(v)}`);
// ชี้ / แตะ / Tab ที่ [data-tip] = กรอบรายละเอียด (job = ข้อมูลตู้ · เลข = ครั้งที่เบิก)
const tipAttrs = (key) => `data-tip="${key}" tabindex="0" aria-describedby="tip"`;

function rowHtml(x, i) {
  const d = x.driver;
  const box = esc(x.container_no || x.job_no);
  const lines = payLines(x);
  const canAdd = canEdit && x.state === 'confirmed' && d?.kind === 'partner';
  // สองช่องยอดเงินบรรทัดต่อบรรทัดตรงกัน: ทุกบรรทัดสูงเท่ากัน และเว้นที่ของปุ่ม + เบิกเพิ่ม ไว้ทั้งสองช่อง
  const gross = lines.map((l) => `<div class="pay${l.void ? ' void' : ''}"><span class="no">ครั้งที่ ${l.no} =</span>
    <span class="v${l.parts.length ? ' split' : ''}"${payDetail(x, l).length ? ` ${tipAttrs(l.no)}` : ''}>${shownAmount(l, l.amount)}</span></div>`).join('');
  const paid = lines.map((l) => `<div class="pay${l.void ? ' void' : ''}"${l.round ? ` data-round="${l.round.id}"` : ''}><span class="no">ครั้งที่ ${l.no} =</span>
    <span class="v">${l.amount == null ? '–' : shownAmount(l, l.net)}</span>${l.void ? '<span class="badge err">ยกเลิก</span>' : ''}${canEdit && l.round && !l.void
      ? `<span class="acts"><button class="btn sm" type="button" data-copy="${l.round.id}" title="คัดลอกข้อความตั้งเบิก" aria-label="คัดลอกตั้งเบิก ครั้งที่ ${l.no} ${box}"><i>⧉</i><span>คัดลอก</span></button><button class="btn sm" type="button" data-edit="${l.round.id}" title="แก้ไข" aria-label="แก้ไข ครั้งที่ ${l.no} ${box}"><i>✎</i><span>แก้ไข</span></button></span>` : ''}</div>`).join('');
  return `<tr data-job="${x.id}"${i && rows[i - 1].date !== x.date ? ' class="newday"' : ''}>
    <td class="seq">${i + 1}</td>
    <td class="job" ${tipAttrs('job')}><span class="jobno">${esc(x.job_no)}</span><span class="box">${esc(x.container_no || '–')}</span>${STATE[x.state] || ''}</td>
    <td class="bl">${esc(x.bl_no || '–')}</td>
    <td>${esc(x.customer || '–')}</td><td>${esc(x.shipper || '–')}</td><td>${esc(x.service || '–')}</td><td>${esc(x.description || '–')}</td>
    <td class="date">${fmtDate(x.date)}</td><td>${esc(x.destination || '–')}</td>
    <td class="drv">${d ? `${d.kind === 'partner' ? '<span class="badge partner">รถร่วม</span>' : '<span class="badge navy">รถบริษัทฯ</span>'} ${esc([d.kind === 'company' && d.code, d.name].filter(Boolean).join(' '))}<small>${platePartsOf(d).map((p) => `<span class="nw">${esc(p)}</span>`).join(' - ')}</small>${d.phone?.trim() ? `<small>${esc(d.phone.trim())}</small>` : ''}` : '–'}</td>
    <td class="pays" data-gross>${gross || '–'}${canAdd ? '<div class="pay" aria-hidden="true"></div>' : ''}</td>
    <td class="pays" data-paid>${paid || '–'}${canAdd ? `<div class="pay"><button class="btn sm" type="button" data-add aria-label="+ เบิกเพิ่ม ${box}">+ เบิกเพิ่ม</button></div>` : ''}</td></tr>`;
}

function render(totals) {
  $('#sum').innerHTML = `<span><b>${count.toLocaleString('en-US')}</b> ตู้</span><span>ยอดชำระ ครั้งที่ 1 <b>${bahtText(totals.first)}</b></span>
    <span>ครั้งที่ 2 ขึ้นไป <b>${bahtText(totals.extra)}</b></span><span>รวม <b>${bahtText(sumBaht([totals.first, totals.extra]))}</b> บาท</span>`;
  hideTip();
  $('#rows').innerHTML = rows.map(rowHtml).join('');
  $('#more').textContent = rows.length < count ? 'กำลังโหลดตู้ก่อนหน้า…' : rows.length ? `แสดงครบ ${count.toLocaleString('en-US')} ตู้` : 'ไม่พบตู้ตามที่ค้นหา';
}

// more = โหลดต่อท้าย · ไม่ใช่ = อ่านใหม่เท่าที่แสดงอยู่ (reset = เริ่มชุดแรกตามตัวกรองใหม่)
async function load({ more = false, reset = false } = {}) {
  if (more && (busy || rows.length >= count)) return;
  const id = ++seq;
  busy = true;
  try {
    const p = { ...filters(), limit: more || reset ? PAGE : Math.max(rows.length, PAGE), offset: more ? rows.length : 0 };
    const r = await rpc('all_jobs', { p });
    if (id !== seq) return;
    const known = new Set(more ? rows.map((x) => x.id) : []);
    const fresh = r.rows.filter((x) => !known.has(x.id));
    rows = more ? [...rows, ...fresh] : r.rows;
    // รายการขยับระหว่างเลื่อน (มีคนยืนยัน / เปิดแก้แพลน) จนชุดใหม่ว่าง = จบที่เท่านี้ ไม่ขอซ้ำไม่รู้จบ
    count = more && !fresh.length ? rows.length : r.count;
    render({ first: r.first_total, extra: r.extra_total });
  } catch (err) {
    if (id !== seq) return;
    $('#more').textContent = 'โหลดข้อมูลไม่สำเร็จ ลองโหลดหน้าใหม่';
    toastError(err);
    return;
  } finally {
    if (id === seq) busy = false;
  }
  if (nearEnd()) load({ more: true });
}
const nearEnd = () => rows.length < count && $('#more').getBoundingClientRect().top < innerHeight + 600;
addEventListener('scroll', () => { if (nearEnd()) load({ more: true }); }, { passive: true });
addEventListener('resize', () => { if (nearEnd()) load({ more: true }); });

let typing;
$('#q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => load({ reset: true }), 300); });
for (const id of ['month', 'kind', 'extra']) $(`#${id}`).addEventListener('change', () => load({ reset: true }));

async function loadMonths() {
  const { data, error } = await sb.from('plan_days').select('plan_date').eq('status', 'confirmed').order('plan_date', { ascending: false });
  if (error) return toastError(error);
  const months = [...new Set(data.map((d) => d.plan_date.slice(0, 7)))];
  $('#month').insertAdjacentHTML('beforeend', months.map((m) => `<option value="${m}">${
    new Date(`${m}-01T00:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', month: 'long', year: 'numeric' })}</option>`).join(''));
}

// ----- ตั้งเบิกเพิ่ม -----
async function openRound(x, r) {
  const [payees, used] = await Promise.all([
    sb.from('partner_payees').select('driver_id, tax_name, account_name, bank, account_no'),
    sb.from('job_extra_rounds').select('item').is('cancelled_at', null).order('at', { ascending: false }).limit(200),
  ]);
  if (payees.error || used.error) throw payees.error || used.error;
  let account = r ? r.account : x.account?.account_no ? x.account : null;
  const no = r ? r.no : Math.max(1, ...x.rounds.map((y) => y.no)) + 1;
  const rate = r ? r.rate : x.first?.rate ?? 1;
  const items = [...new Set(used.data.map((y) => y.item))].slice(0, 30);
  const dlg = el(`<dialog class="round-dlg" aria-labelledby="round-title"><form novalidate>
    <div><h2 id="round-title">${r ? 'แก้ไขตั้งเบิกเพิ่ม' : 'ตั้งเบิกเพิ่ม'} · ครั้งที่ ${no}</h2>
      <span class="muted">${esc(x.container_no || x.job_no)} · BL ${esc(x.bl_no || '–')} · ${esc(r ? r.driver_name : x.driver.name)}</span></div>
    <label class="field">รายการที่เบิก<input class="in" name="reason" list="round-items" maxlength="200" autocomplete="off" value="${esc(r?.item)}"></label>
    <datalist id="round-items">${items.map((i) => `<option value="${esc(i)}"></option>`).join('')}</datalist>
    <div class="two"><label class="field">ยอดเงินก่อนหัก (บาท)<input class="in" name="amount" data-money inputmode="decimal" autocomplete="off" value="${r ? moneyInputText(r.amount) : ''}"></label>
      <label class="field">หัก ณ ที่จ่าย<select class="in" name="rate">${[0, 1, 3].map((v) => `<option value="${v}"${v === Number(rate) ? ' selected' : ''}>${v ? `${v}%` : 'ไม่มี'}</option>`).join('')}</select></label></div>
    <div class="field">บัญชีรับเงิน<button class="btn sm acct-select" type="button" data-account aria-haspopup="dialog" aria-expanded="false"></button></div>
    <div class="net"><span>ยอดโอน</span><b data-net></b></div>
    <p role="alert" hidden></p>
    <div class="row"><button class="btn primary" type="submit">บันทึก</button><button class="btn" type="button" data-close>ปิด</button>
      <span class="grow"></span>${r ? '<button class="btn danger" type="button" data-void>ยกเลิกครั้งนี้</button>' : ''}</div>
  </form></dialog>`);
  const form = dlg.querySelector('form');
  const alert = form.querySelector('[role="alert"]');
  const accountButton = form.querySelector('[data-account]');
  const fail = (msg) => { alert.textContent = msg; alert.hidden = !msg; };
  const paint = () => {
    const p = parseBaht(form.elements.amount.value);
    form.querySelector('[data-net]').textContent = p.ok && p.amount ? `${bahtText(netTransfer(p.amount, 0, Number(form.elements.rate.value)))} บาท` : '–';
    accountButton.innerHTML = `${accountSummary(account) || 'เลือกบัญชีรับเงิน'}<span class="acct-caret" aria-hidden="true">▾</span>`;
  };
  const submit = async (work, done) => {
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    fail('');
    try {
      await work();
      dlg.close();
      toast(done, 'ok');
      load();
    } catch (err) {
      fail(err.message);
      buttons.forEach((b) => { b.disabled = false; });
    }
  };
  form.addEventListener('input', paint);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (form.querySelector('[type="submit"]').disabled) return;
    const p = parseBaht(form.elements.amount.value);
    if (!p.ok) return fail(p.error);
    submit(() => rpc('job_round_save', { p_job: x.id, p_round: r?.id ?? null,
      p: { item: form.elements.reason.value, amount: p.amount, wht_rate: Number(form.elements.rate.value), account } }), `บันทึกตั้งเบิกครั้งที่ ${no} แล้ว`);
  });
  form.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t || t.closest('.acct-pop')) return;
    if (t.hasAttribute('data-close')) dlg.close();
    if (t.hasAttribute('data-account')) {
      openAccountPicker(t, { host: dlg, partnerAccounts: payees.data, currentAccount: account, defaultAccount: x.account, defaultLabel: 'ใช้บัญชีเดียวกับครั้งที่ 1',
        select: (change, picked) => { account = picked; paint(); } });
    }
    if (t.hasAttribute('data-void') && await confirmDialog(`ยกเลิกตั้งเบิกครั้งที่ ${no} ยอดโอน ${bahtText(r.net)} บาท?`)) {
      submit(() => rpc('job_round_cancel', { p_round: r.id }), `ยกเลิกตั้งเบิกครั้งที่ ${no} แล้ว`);
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  paint();
  dlg.showModal();
  form.elements.reason.focus();
}

// ----- กรอบรายละเอียดตอนชี้ (แตะ / Tab ได้ด้วย · Esc ปิด) -----
const tip = $('#tip');
let tipTarget = null;
function hideTip() { tip.hidden = true; tipTarget = null; }
function showTip(target) {
  const x = rows.find((y) => y.id === target.closest('tr').dataset.job);
  const lines = target.dataset.tip === 'job' ? jobDetail(x) : payDetail(x, payLines(x).find((l) => l.no === Number(target.dataset.tip)));
  tip.innerHTML = lines.map(([k, v]) => `<div><span>${esc(k)}</span> ${esc(v)}</div>`).join('');
  tip.hidden = false;
  tipTarget = target;
  placeTip();
}
function placeTip() {
  if (!tipTarget) return;
  const at = tipTarget.getBoundingClientRect();
  const box = tip.getBoundingClientRect();
  const below = at.top - box.height - 10 < 60; // ชิดแถบบน → ลงใต้ช่อง
  const mid = at.left + at.width / 2;
  const left = Math.max(root.getBoundingClientRect().left + 8, Math.min(mid - box.width / 2, document.documentElement.clientWidth - box.width - 8));
  tip.classList.toggle('below', below);
  tip.style.left = `${left}px`;
  tip.style.top = `${below ? at.bottom + 10 : at.top - box.height - 10}px`;
  tip.style.setProperty('--arrow', `${mid - left}px`);
}
for (const [on, off] of [['mouseover', 'mouseout'], ['focusin', 'focusout']]) {
  $('#rows').addEventListener(on, (e) => { const t = e.target.closest('[data-tip]'); if (t) showTip(t); });
  $('#rows').addEventListener(off, (e) => { if (!e.relatedTarget?.closest?.('[data-tip]')) hideTip(); });
}
addEventListener('scroll', placeTip, { passive: true, capture: true }); // เลื่อนหน้า / ตาราง → กรอบตามช่องไป
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });

$('#rows').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const x = rows.find((y) => y.id === t.closest('tr').dataset.job);
  const r = x.rounds.find((y) => y.id === (t.dataset.copy || t.dataset.edit));
  t.disabled = true;
  try {
    if (t.dataset.copy) {
      await copyText(extraDisburseText({ no: r.no, requested_on: r.requested_on, bl: x.bl_no, container_no: x.container_no, date: x.date,
        driver: { name: r.driver_name, plate_text: r.plate_text }, item: r.item, payee: r.account, net: r.net }));
      toast(`คัดลอกข้อความตั้งเบิกครั้งที่ ${r.no} แล้ว · ${x.container_no || x.job_no}`, 'ok');
    } else await openRound(x, r);
  } catch (err) { toastError(err); } finally { t.disabled = false; }
});

// ----- คนอื่นยืนยันแพลน / แก้ค่าขนส่ง / ตั้งเบิกเพิ่ม → อ่านใหม่เท่าที่แสดงอยู่ -----
let timer;
const onChange = () => { clearTimeout(timer); timer = setTimeout(() => load(), 800); };
let live = sb.channel('all-jobs');
for (const table of ['job_extra_rounds', 'plan_days', 'jobs', 'job_costs', 'plan_payment_terms', 'job_status_logs']) {
  live = live.on('postgres_changes', { event: '*', schema: 'public', table }, onChange);
}
live.subscribe();

loadMonths();
load({ reset: true });
