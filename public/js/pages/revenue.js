// สร้างรูปแบบรายได้: เงื่อนไข + รายการราคา (ฐานราคา/VAT/WHT) + ทดสอบกับงาน + ตารางทั้งหมด
import { initPage } from '../shell.js';
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, fmtMoney } from '../ui.js';
import { lineAmounts, sumAmounts, unitPriceFromBasis, num, moneyInputText, rateOf, rateOptions, VAT_RATES, WHT_RATES } from '../lib/money.js';
import { matchProfile, profileWhyNot } from '../lib/profileMatch.js';
import { shipperOf } from '../lib/jobs.js';
import { fmtDate } from '../lib/dates.js';
import { groupLines, parseQuote, mapQuote } from '../lib/quoteParser.js';

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';

const { user } = await initPage({ page: 'revenue' });
const canEdit = ['admin', 'sale', 'sale_kola', 'account'].includes(user.role);
const ALL = '*';
const STATUS = { draft: ['ร่าง', ''], active: ['ใช้งาน', 'ok'], inactive: ['ปิดใช้', 'err'] };
const BASIS = [['excl', 'ก่อน VAT'], ['incl', 'รวม VAT'], ['net', 'หลังหักภาษี ณ ที่จ่าย']];
const PARTS = [['excl', 'ก่อน VAT'], ['vat', 'VAT'], ['incl', 'รวม VAT'], ['wht', 'หัก ณ ที่จ่าย'], ['net', 'สุทธิ']];
const $ = (id) => document.getElementById(id);

let lk = {};
let profiles = [];
let current = null; // แถว revenue_profiles ที่เปิดอยู่ (null = ใหม่)
let lines = [];
let pdfFile = null;
let jobs = [];
let pickedJob = null;

const newLine = () => ({ revenue_type: 'ค่าขนส่ง', unit: 1, basis: 'excl', amount: 0, vat_rate: 0, wht_rate: 1 });
const withPrice = (l) => ({ ...l, unit_price: unitPriceFromBasis(l.basis, l.amount, l.vat_rate, l.wht_rate) });
const opts = (list, cur, { value = (x) => x.label, label = (x) => x.label } = {}) =>
  list.map((x) => `<option value="${esc(value(x))}"${value(x) === cur ? ' selected' : ''}>${esc(label(x))}</option>`).join('');
const partsHtml = (a) => PARTS.map(([k, l]) => `<div><span>${l}</span><span data-part="${k}">${fmtMoney(a[k])}</span></div>`).join('');

async function loadLookups() {
  const { data, error } = await sb.from('lookups').select('kind, code, label, detail').eq('active', true).order('sort').order('label');
  if (error) throw error;
  lk = {};
  for (const r of data) (lk[r.kind] ||= []).push(r);
  const place = { value: (x) => x.code || x.label, label: (x) => `${x.code ? x.code + ' · ' : ''}${x.label}` };
  $('customer').innerHTML = `${opts(lk.customer || [], null, { label: (x) => (x.detail ? `${x.label} · ${x.detail}` : x.label) })}<option value="${ALL}">ทุกลูกค้า</option>`;
  $('origin').innerHTML = opts(lk.place || [], null, place);
  $('destination').innerHTML = opts(lk.place || [], null, place);
  $('service_type').innerHTML = opts(lk.service_type || []);
  $('description').innerHTML = opts(lk.description || []);
}

function conditions() {
  const c = $('customer').value;
  return {
    customer: c === ALL ? null : c, origin: $('origin').value, destination: $('destination').value,
    service_type: $('service_type').value, description: $('description').value,
    shipper: $('shipper').value.trim() || null, pic: $('pic').value.trim() || null,
    valid_from: $('valid_from').value || null, valid_to: $('valid_to').value || null,
  };
}

// ช่วงวันที่มีผล: "1/12/2026 – 31/12/2026" · "ตั้งแต่ 1/12/2026" · "ถึง 31/12/2026" · ไม่จำกัด = ''
const rangeText = (c) => (c.valid_from && c.valid_to ? `${fmtDate(c.valid_from)} – ${fmtDate(c.valid_to)}`
  : c.valid_from ? `ตั้งแต่ ${fmtDate(c.valid_from)}` : c.valid_to ? `ถึง ${fmtDate(c.valid_to)}` : '');

const autoName = (c) => [`${c.customer || 'ทุกลูกค้า'}`, `${c.origin}→${c.destination}`, c.service_type, c.description,
  c.shipper && `Shipper ${c.shipper}`, c.pic && `PIC ${c.pic}`, rangeText(c) && `มีผล ${rangeText(c)}`].filter(Boolean).join(' · ');

function renderLines() {
  const types = lk.revenue_type || [];
  $('lines').innerHTML = lines.map((l, i) => `
    <div class="line" data-line="${i}">
      <div class="form-grid" style="grid-template-columns: 2fr 1fr auto">
        <div class="field"><label for="l${i}-revenue_type">หัวข้อรายได้</label><select id="l${i}-revenue_type" data-f="revenue_type">${opts(types, l.revenue_type)}</select></div>
        <div class="field"><label for="l${i}-unit">จำนวน</label><input id="l${i}-unit" data-f="unit" type="number" min="0" step="any" value="${esc(l.unit)}"></div>
        <button class="btn sm danger" type="button" data-act="remove" aria-label="ลบหัวข้อ ${esc(l.revenue_type)}"${lines.length < 2 ? ' disabled' : ''}>×</button>
      </div>
      <div class="form-grid">
        <div class="field"><label for="l${i}-basis">ราคาที่กรอกเป็นแบบ</label><select id="l${i}-basis" data-f="basis">${BASIS.map(([v, t]) => `<option value="${v}"${v === l.basis ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="field"><label for="l${i}-amount">ราคา</label><input id="l${i}-amount" data-f="amount" inputmode="decimal" data-money value="${esc(moneyInputText(l.amount))}"></div>
        <div class="field"><label for="l${i}-vat_rate">VAT</label><select id="l${i}-vat_rate" data-f="vat_rate">${rateOptions(VAT_RATES, l.vat_rate)}</select></div>
        <div class="field"><label for="l${i}-wht_rate">หัก ณ ที่จ่าย</label><select id="l${i}-wht_rate" data-f="wht_rate">${rateOptions(WHT_RATES, l.wht_rate)}</select></div>
      </div>
      ${l.source_text ? `<div class="box">จากใบเสนอราคา: ${esc(l.source_text)}</div>` : ''}
      <div class="parts">${partsHtml(lineAmounts(withPrice(l)))}</div>
    </div>`).join('');
  renderTotals();
}

function renderTotals() {
  for (const [i, l] of lines.entries()) {
    const a = lineAmounts(withPrice(l));
    const box = document.querySelector(`[data-line="${i}"] .parts`);
    if (box) box.innerHTML = partsHtml(a);
  }
  $('total').innerHTML = lines.length > 1 ? partsHtml(sumAmounts(lines.map(withPrice))).replace(/<span>/g, '<span>รวม ') : '';
  if (!$('name').dataset.touched) $('name').value = autoName(conditions());
  renderPreview();
}

$('lines').addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  if (!f) return;
  const i = Number(e.target.closest('[data-line]').dataset.line);
  lines[i][f] = ['revenue_type', 'basis'].includes(f) ? e.target.value : e.target.value;
  renderTotals();
});
$('lines').addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') $('lines').dispatchEvent(new Event('input')); });
$('lines').addEventListener('click', (e) => {
  if (e.target.dataset.act !== 'remove') return;
  lines.splice(Number(e.target.closest('[data-line]').dataset.line), 1);
  renderLines();
});
$('add-line').addEventListener('click', () => { lines.push({ ...newLine(), revenue_type: (lk.revenue_type || [])[0]?.label || '' }); renderLines(); });
for (const id of ['customer', 'origin', 'destination', 'service_type', 'description', 'shipper', 'pic', 'valid_from', 'valid_to']) {
  $(id).addEventListener('change', renderTotals);
  if ($(id).tagName === 'INPUT') $(id).addEventListener('input', renderTotals);
}
$('name').addEventListener('input', () => { $('name').dataset.touched = '1'; });
$('pdf-input').addEventListener('change', async (e) => {
  pdfFile = e.target.files[0] || null;
  $('quote-read').hidden = true;
  if (!pdfFile) return;
  if (!$('quote_ref').value) $('quote_ref').value = pdfFile.name.replace(/\.pdf$/i, '');
  await readQuote(pdfFile);
});

// ข้อความทุกหน้าของ PDF (เลื่อน y ต่อหน้าให้เรียงบนลงล่างต่อกันได้)
async function pdfItems(file) {
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS.replace('pdf.min.mjs', 'pdf.worker.min.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const out = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const { items } = await (await doc.getPage(n)).getTextContent();
    for (const it of items) out.push({ str: it.str, transform: [0, 0, 0, 0, it.transform[4], it.transform[5] - (n - 1) * 10000] });
  }
  return out;
}

// อ่านใบเสนอราคา → เติมฟอร์ม (ช่องที่จับคู่ไม่ได้คงค่าเดิมไว้และแจ้งให้เลือกเอง)
async function readQuote(file) {
  const box = $('quote-read');
  const show = (kind, html) => { box.innerHTML = `<div class="banner ${kind}">${html}</div>`; box.hidden = false; };
  if ($('fs').disabled) return;
  try {
    show('', 'กำลังอ่านใบเสนอราคา…');
    const q = parseQuote(groupLines(await pdfItems(file)));
    if (!q.quote_ref && !q.lines.length) return show('warn', 'อ่านค่าจากไฟล์นี้ไม่ได้ (ไม่ใช่แบบฟอร์มใบเสนอราคาของ TTN) · กรอกเอง ไฟล์ยังแนบได้ตามปกติ');
    const m = mapQuote(q, lk);
    const p = m.profile;
    if (p.quote_ref) $('quote_ref').value = p.quote_ref;
    for (const k of ['customer', 'origin', 'destination', 'service_type', 'description']) if (p[k]) $(k).value = p[k];
    if (p.credit_days != null) $('credit_days').value = p.credit_days;
    if (p.notes) $('notes').value = p.notes;
    if (m.lines.length) {
      const first = (lk.revenue_type || [])[0]?.label || '';
      lines = m.lines.map((l) => ({ ...l, revenue_type: l.revenue_type || first }));
    }
    renderLines();
    const head = `อ่านจากใบเสนอราคา ${esc(q.quote_ref || file.name)} แล้ว · ${m.lines.length} รายการ`;
    const check = q.total_due == null ? 'ไม่พบยอดชำระในไฟล์ให้เทียบ'
      : m.netMatches ? `สุทธิ ${fmtMoney(m.net)} ตรงกับยอดชำระในไฟล์`
        : `สุทธิที่คำนวณ ${fmtMoney(m.net)} ไม่ตรงกับยอดชำระในไฟล์ ${fmtMoney(q.total_due)} · ตรวจรายการ`;
    const warn = m.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
    show(m.netMatches && !warn ? 'ok' : 'warn', `${head} · ${check}${warn ? `<ul style="margin: 6px 0 0; padding-left: 18px">${warn}</ul>` : ''}<div style="margin-top: 4px">ตรวจสอบแล้วกด "บันทึกร่าง"</div>`);
  } catch (err) {
    console.error(err);
    show('err', `อ่านไฟล์ไม่สำเร็จ: ${esc(err.message || err)} · กรอกเอง ไฟล์ยังแนบได้`);
  }
}

function setStatus() {
  const s = current?.status;
  const [label, kind] = s ? STATUS[s] : ['ใหม่', 'info'];
  $('status').textContent = label;
  $('status').className = `badge ${kind}`;
  const locked = !canEdit || s === 'active';
  $('fs').disabled = locked;
  $('quote_ref').disabled = locked;
  $('pdf-input').disabled = locked;
  $('save').disabled = locked;
  $('activate').hidden = s === 'active';
  $('deactivate').hidden = s !== 'active';
  $('pdf-current').innerHTML = current?.quote_pdf_path
    ? `ไฟล์ที่แนบ: <a href="#" id="open-pdf">${esc(current.quote_pdf_path.split('/').pop())}</a>` : '';
  $('open-pdf')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const { data, error } = await sb.storage.from('quotes').createSignedUrl(current.quote_pdf_path, 300);
    if (error) return toastError(error);
    window.open(data.signedUrl, '_blank');
  });
}

function openProfile(p, pLines) {
  current = p;
  pdfFile = null;
  $('pdf-input').value = '';
  $('quote_ref').value = p?.quote_ref || '';
  $('customer').value = p ? (p.customer ?? ALL) : ($('customer').options[0]?.value || ALL);
  for (const k of ['origin', 'destination', 'service_type', 'description']) if (p) $(k).value = p[k];
  for (const k of ['shipper', 'pic', 'valid_from', 'valid_to']) $(k).value = p?.[k] || '';
  $('credit_days').value = p?.credit_days ?? 30;
  $('notes').value = p?.notes || '';
  $('name').value = p?.name || '';
  delete $('name').dataset.touched;
  if (p?.name && p.name !== autoName(p)) $('name').dataset.touched = '1';
  lines = pLines?.length ? pLines.map((l) => ({ ...l })) : [newLine()];
  setStatus();
  renderLines();
}

async function save() {
  const c = conditions();
  if (!lines.length) throw new Error('ต้องมีรายการราคาอย่างน้อย 1 รายการ');
  if (c.valid_from && c.valid_to && c.valid_from > c.valid_to) throw new Error('วันที่มีผล: วันเริ่มต้องไม่หลังวันสิ้นสุด');
  const row = {
    ...c, name: $('name').value.trim() || autoName(c), quote_ref: $('quote_ref').value.trim() || null,
    credit_days: Math.max(0, Math.round(num($('credit_days').value))), notes: $('notes').value.trim() || null, updated_at: new Date().toISOString(),
  };
  const res = current
    ? await sb.from('revenue_profiles').update(row).eq('id', current.id).select().single()
    : await sb.from('revenue_profiles').insert(row).select().single();
  if (res.error) throw res.error;
  let p = res.data;
  if (pdfFile) {
    const path = `${p.id}/${pdfFile.name.replace(/[^\w.\-]+/g, '_')}`;
    const up = await sb.storage.from('quotes').upload(path, pdfFile, { upsert: true, contentType: 'application/pdf' });
    if (up.error) throw up.error;
    const u = await sb.from('revenue_profiles').update({ quote_pdf_path: path }).eq('id', p.id).select().single();
    if (u.error) throw u.error;
    p = u.data;
    pdfFile = null;
  }
  const del = await sb.from('revenue_profile_lines').delete().eq('profile_id', p.id);
  if (del.error) throw del.error;
  const ins = await sb.from('revenue_profile_lines').insert(lines.map((l, i) => {
    const w = withPrice(l);
    return {
      profile_id: p.id, sort: i + 1, revenue_type: w.revenue_type, unit: num(w.unit), basis: w.basis, amount: num(w.amount),
      unit_price: w.unit_price, vat_rate: rateOf(w.vat_rate), wht_rate: rateOf(w.wht_rate),
    };
  })).select();
  if (ins.error) throw ins.error;
  current = p;
  lines = ins.data;
  setStatus();
  await loadProfiles();
}

async function run(fn, ok) {
  try { await fn(); if (ok) toast(ok, 'ok'); } catch (e) { toastError(e); }
}

$('new').addEventListener('click', () => openProfile(null));
$('save').addEventListener('click', () => run(save, 'บันทึกร่างแล้ว'));
$('activate').addEventListener('click', () => run(async () => {
  if (!current || current.status !== 'active') await save();
  await rpc('profile_activate', { p_id: current.id });
  current = { ...current, status: 'active' };
  setStatus();
  await loadProfiles();
}, 'เปิดใช้งานแล้ว'));
$('deactivate').addEventListener('click', () => run(async () => {
  const { data, error } = await sb.from('revenue_profiles').update({ status: 'inactive' }).eq('id', current.id).select().single();
  if (error) throw error;
  current = data;
  setStatus();
  await loadProfiles();
}, 'ปิดใช้งานแล้ว'));

// ---------- ตารางทั้งหมด ----------
async function loadProfiles() {
  const { data, error } = await sb.from('revenue_profiles').select('*, revenue_profile_lines(*)').order('updated_at', { ascending: false });
  if (error) return toastError(error);
  profiles = data;
  $('profiles').innerHTML = data.length ? data.map((p) => {
    const t = sumAmounts(p.revenue_profile_lines);
    const [label, kind] = STATUS[p.status];
    return `<tr data-id="${p.id}" style="cursor: pointer"${current?.id === p.id ? ' class="sel"' : ''}>
      <td><a href="#" data-open>${esc(p.name)}</a></td><td>${esc(p.quote_ref || '–')}</td><td>${esc(p.customer || 'ทุกลูกค้า')}</td>
      <td>${esc(p.origin)} → ${esc(p.destination)}</td><td>${esc(p.service_type)}</td><td>${esc(p.description)}</td>
      <td>${esc(p.shipper || 'ทุก Shipper')}<div class="muted" style="font-size: 12px">PIC ${esc(p.pic || 'ทุกคน')}</div></td>
      <td>${esc(rangeText(p) || 'ไม่จำกัด')}</td>
      <td class="num">${fmtMoney(t.net)}</td><td>${p.credit_days} วัน</td><td><span class="badge ${kind}">${label}</span></td></tr>`;
  }).join('') : '<tr><td colspan="11" class="muted">ยังไม่มีรูปแบบรายได้</td></tr>';
  renderJobs();
}

$('profiles').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  e.preventDefault();
  const p = profiles.find((x) => x.id === tr.dataset.id);
  openProfile(p, [...p.revenue_profile_lines].sort((a, b) => a.sort - b.sort));
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// ---------- ทดสอบกับงาน ----------
async function loadJobs() {
  const { data, error } = await sb.from('jobs').select('id, job_no, kind, customer, bl_no, container_no, origin, destination, service_type, description, status, pic, effective_date, source_data')
    .neq('status', 'cancelled').order('created_at', { ascending: false }).limit(40);
  if (error) return toastError(error);
  jobs = data;
  renderJobs();
}

function renderJobs() {
  $('jobs').innerHTML = jobs.length ? jobs.map((j) => {
    const m = matchProfile(j, profiles);
    return `<button type="button" data-id="${j.id}" aria-pressed="${pickedJob === j.id}">
      <span><b>${esc(j.container_no || j.job_no)}</b> · BL ${esc(j.bl_no || '–')}<br>
      <span class="muted" style="font-size: 12px">${esc(j.customer || '–')} · ${esc(j.origin || '–')}→${esc(j.destination || '–')} · ${esc(j.service_type || '–')} · ${esc(j.description || '–')}
        · Shipper ${esc(shipperOf(j) || '–')} · PIC ${esc(j.pic || '–')} · Effective ${fmtDate(j.effective_date) || '–'}</span></span>
      <span class="badge ${m ? 'ok' : 'warn'}">${m ? 'มีรูปแบบ' : 'ไม่มีรูปแบบ'}</span></button>`;
  }).join('') : '<span class="muted">ยังไม่มีงานในระบบ</span>';
  renderPreview();
}

$('jobs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]');
  if (!b) return;
  pickedJob = b.dataset.id;
  renderJobs();
});

function renderPreview() {
  const j = jobs.find((x) => x.id === pickedJob);
  if (!j) { $('preview').innerHTML = ''; return; }
  const draft = { ...conditions(), status: 'active' };
  const why = profileWhyNot(j, draft);
  const t = sumAmounts(lines.map(withPrice));
  $('preview').innerHTML = why.length
    ? `<div class="banner warn">รูปแบบที่กำลังแก้ไม่ตรงกับงาน ${esc(j.job_no)}: ต่างกันที่ ${esc(why.join(', '))}</div>`
    : `<div class="banner ok">ตรงเงื่อนไข · Draft ใบแจ้งหนี้ของ ${esc(j.job_no)} จะได้ราคานี้</div>
       <div class="parts" style="margin-top: 8px">${partsHtml(t)}</div>`;
}

// ตัวเลือก Shipper / PIC จากงานที่มีในระบบ (พิมพ์ชื่ออื่นเองได้)
async function loadNames() {
  const { data } = await sb.from('jobs').select('pic, shipper:source_data->>shipper').limit(2000);
  const uniq = (vals) => [...new Set(vals.map((v) => String(v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  $('shipper-list').innerHTML = uniq((data || []).map((r) => r.shipper)).map((v) => `<option value="${esc(v)}">`).join('');
  $('pic-list').innerHTML = uniq((data || []).map((r) => r.pic)).map((v) => `<option value="${esc(v)}">`).join('');
}

try {
  await loadLookups();
  loadNames();
  openProfile(null);
  await loadProfiles();
  await loadJobs();
} catch (e) {
  toastError(e);
}
