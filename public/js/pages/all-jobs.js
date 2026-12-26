// งานทั้งหมด: ทุกตู้ของวันที่ยืนยันแพลนแล้ว ในตารางเดียวต่อลงมา (วันรับตู้ล่าสุดอยู่บน · เลื่อนลงโหลดต่อ) + ตั้งเบิกรอบ 2 ขึ้นไปของรถร่วม
// กรอง / ค้นหา / ยอดรวมคิดในฐานข้อมูล (all_jobs) · รอบ 1 = ยอดในแพลน ดูอย่างเดียว · รอบเพิ่มผ่าน job_round_save / job_round_cancel (2026122601)
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, el, toast, toastError, confirmDialog, copyText } from '../ui.js';
import { fmtDate } from '../lib/dates.js';
import { parseBaht, netTransfer, bahtText } from '../lib/planCost.js';
import { moneyInputText } from '../lib/money.js';
import { platePartsOf, extraDisburseText } from '../lib/planText.js';
import { hasRole } from '../lib/roles.js';
import { accountSummary, openAccountPicker } from '../plan-account-picker.js';

const { user } = await initPage({ page: 'all-jobs' });
const canEdit = hasRole(user.role, 'planner', 'admin'); // ตรงกับ job_round_save
const PAGE = 100;
const root = document.getElementById('root');
root.innerHTML = `
  <div class="page-head"><div class="t"><small>ทุกตู้ที่ยืนยันส่งงานแล้ว จากทุกวันรับตู้ · รถร่วมตั้งเบิกรอบ 2 ขึ้นไปได้ที่นี่</small><h1>งานทั้งหมด</h1></div></div>
  <div class="filters">
    <input class="in" type="search" id="q" aria-label="ค้นหา BL, เลขตู้, พขร. หรือลูกค้า" placeholder="ค้นหา BL, เลขตู้, พขร. หรือลูกค้า" autocomplete="off">
    <select class="in" id="month" aria-label="เดือนที่รับตู้"><option value="">ทุกเดือน</option></select>
    <select class="in" id="kind" aria-label="ประเภทรถ"><option value="">รถทุกประเภท</option><option value="partner">รถร่วม</option><option value="company">รถบริษัทฯ</option></select>
    <label class="check"><input type="checkbox" id="extra"> เฉพาะที่เบิกเพิ่ม</label>
  </div>
  <section class="card"><div class="hd"><div id="sum" aria-live="polite"></div></div>
    <div class="tbl-wrap"><table class="tbl all-jobs-table">
      <thead><tr><th>วันรับตู้</th><th>BL</th><th>เลขตู้</th><th>ลูกค้า</th><th>Service Type</th><th>ปลายทาง</th><th>คนขับ</th><th>สถานะตู้</th>
        <th class="num">รอบ 1 (บาท)</th><th>เบิกเพิ่ม (บาท)</th><th class="num">รวม (บาท)</th></tr></thead>
      <tbody id="rows"></tbody></table></div>
    <div id="more" role="status"></div></section>`;
const $ = (s) => root.querySelector(s);

let rows = [];
let count = 0;
let seq = 0;      // คำขอล่าสุดเท่านั้นที่แสดงผล
let busy = false;

const filters = () => ({ q: $('#q').value.trim(), month: $('#month').value, kind: $('#kind').value, extra: $('#extra').checked });
const active = (x) => x.rounds.filter((r) => !r.cancelled_at);
const sumBaht = (list) => list.reduce((t, v) => t + Math.round(Number(v) * 100), 0) / 100;
const STATE = { reopened: '<span class="badge warn">แพลนกำลังแก้ไข</span>', cancelled: '<span class="badge err">ยกเลิก</span>' };

function roundHtml(x, r) {
  const label = `รอบ ${r.no} ${esc(x.container_no || x.job_no)}`;
  const other = x.driver?.name !== r.driver_name ? ` · ${esc(r.driver_name)}` : '';
  const acts = canEdit && !r.cancelled_at
    ? `<div class="acts"><button class="btn sm" type="button" data-copy="${r.id}" aria-label="คัดลอกตั้งเบิก ${label}">คัดลอก</button>
       <button class="btn sm" type="button" data-edit="${r.id}" aria-label="แก้ไข ${label}">แก้ไข</button></div>` : '';
  return `<div class="round${r.cancelled_at ? ' void' : ''}" data-round="${r.id}">
    <div class="what"><b>รอบ ${r.no}</b> <span>${esc(r.item)}</span></div><div class="amt">${bahtText(r.net)}</div>
    <small>${r.cancelled_at ? `ยกเลิกโดย ${esc(r.cancelled_by || '-')} ${fmtDate(bkkDay(r.cancelled_at))}` : `${fmtDate(r.requested_on)} · ${esc(r.by_name || '-')}${other}`}</small>${acts}</div>`;
}
const bkkDay = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(ts));

function rowHtml(x, i) {
  const d = x.driver;
  const nets = [x.first?.net, ...active(x).map((r) => r.net)].filter((v) => v != null);
  const add = canEdit && x.state === 'confirmed' && d?.kind === 'partner'
    ? `<button class="btn sm add-round" type="button" data-add aria-label="+ เบิกเพิ่ม ${esc(x.container_no || x.job_no)}">+ เบิกเพิ่ม</button>` : '';
  const extra = x.rounds.map((r) => roundHtml(x, r)).join('') + add;
  return `<tr data-job="${x.id}"${i && rows[i - 1].date !== x.date ? ' class="newday"' : ''}>
    <td class="date">${fmtDate(x.date)}</td>
    <td>${esc(x.bl_no || '–')}<span class="jobno">${esc(x.job_no)}</span></td>
    <td class="box">${esc(x.container_no || '–')}</td>
    <td>${esc(x.customer || '–')}</td><td>${esc(x.service || '–')}</td><td>${esc(x.destination || '–')}</td>
    <td class="drv">${d ? `${esc(d.name)} ${d.kind === 'partner' ? '<span class="badge partner">รถร่วม</span>' : '<span class="badge navy">รถบริษัทฯ</span>'}<small>${platePartsOf(d).map((p) => `<span class="nw">${esc(p)}</span>`).join(' - ')}</small>` : '–'}</td>
    <td>${STATE[x.state] || esc(x.box_status || '–')}</td>
    <td class="num"${x.first?.rate ? ` title="ก่อนหัก ${bahtText(x.first.amount)} · หัก ณ ที่จ่าย ${x.first.rate}%"` : ''}>${x.first ? bahtText(x.first.net) : '–'}</td>
    <td class="extra">${extra || '–'}</td>
    <td class="num total" data-total>${nets.length ? bahtText(sumBaht(nets)) : '–'}</td></tr>`;
}

function render(totals) {
  $('#sum').innerHTML = `<span><b>${count.toLocaleString('en-US')}</b> ตู้</span><span>รอบ 1 <b>${bahtText(totals.first)}</b></span>
    <span>เบิกเพิ่ม <b>${bahtText(totals.extra)}</b></span><span>รวม <b>${bahtText(sumBaht([totals.first, totals.extra]))}</b> บาท</span>`;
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
    <div><h2 id="round-title">${r ? 'แก้ไขตั้งเบิกเพิ่ม' : 'ตั้งเบิกเพิ่ม'} · รอบที่ ${no}</h2>
      <span class="muted">${esc(x.container_no || x.job_no)} · BL ${esc(x.bl_no || '–')} · ${esc(r ? r.driver_name : x.driver.name)}</span></div>
    <label class="field">รายการที่เบิก<input class="in" name="reason" list="round-items" maxlength="200" autocomplete="off" value="${esc(r?.item)}"></label>
    <datalist id="round-items">${items.map((i) => `<option value="${esc(i)}"></option>`).join('')}</datalist>
    <div class="two"><label class="field">ยอดเงินก่อนหัก (บาท)<input class="in" name="amount" data-money inputmode="decimal" autocomplete="off" value="${r ? moneyInputText(r.amount) : ''}"></label>
      <label class="field">หัก ณ ที่จ่าย<select class="in" name="rate">${[0, 1, 3].map((v) => `<option value="${v}"${v === Number(rate) ? ' selected' : ''}>${v ? `${v}%` : 'ไม่มี'}</option>`).join('')}</select></label></div>
    <div class="field">บัญชีรับเงิน<button class="btn sm acct-select" type="button" data-account aria-haspopup="dialog" aria-expanded="false"></button></div>
    <div class="net"><span>ยอดโอน</span><b data-net></b></div>
    <p role="alert" hidden></p>
    <div class="row"><button class="btn primary" type="submit">บันทึก</button><button class="btn" type="button" data-close>ปิด</button>
      <span class="grow"></span>${r ? '<button class="btn danger" type="button" data-void>ยกเลิกรอบนี้</button>' : ''}</div>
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
      p: { item: form.elements.reason.value, amount: p.amount, wht_rate: Number(form.elements.rate.value), account } }), `บันทึกตั้งเบิกรอบ ${no} แล้ว`);
  });
  form.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t || t.closest('.acct-pop')) return;
    if (t.hasAttribute('data-close')) dlg.close();
    if (t.hasAttribute('data-account')) {
      openAccountPicker(t, { host: dlg, partnerAccounts: payees.data, currentAccount: account, defaultAccount: x.account, defaultLabel: 'ใช้บัญชีเดียวกับรอบ 1',
        select: (change, picked) => { account = picked; paint(); } });
    }
    if (t.hasAttribute('data-void') && await confirmDialog(`ยกเลิกตั้งเบิกรอบ ${no} ยอดโอน ${bahtText(r.net)} บาท?`)) {
      submit(() => rpc('job_round_cancel', { p_round: r.id }), `ยกเลิกตั้งเบิกรอบ ${no} แล้ว`);
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  paint();
  dlg.showModal();
  form.elements.reason.focus();
}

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
      toast(`คัดลอกข้อความตั้งเบิกรอบ ${r.no} แล้ว · ${x.container_no || x.job_no}`, 'ok');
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
