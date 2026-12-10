// ตัวอย่างใบแจ้งหนี้ฉบับร่าง (Draft) ของชุด Job ที่รวมเป็นใบเดียว — ลิ้นชักด้านขวา หน้าตาแบบใบวางบิล/ใบแจ้งหนี้
// ใบจริงและเลขที่ใบแจ้งหนี้ออกโดยสำนักงานบัญชีจากระบบภายนอก ที่นี่จึงเป็นฉบับร่างสำหรับตรวจเท่านั้น
// ใช้ที่ Sale แท็บ 2 (ดูก่อนส่งทีเดียว) · แท็บ 3 (ดูชุดที่เลือก) · แท็บ 4 / หน้าบัญชี (ดูคำขอที่ส่งแล้ว)
import { sb } from './sb.js';
import { esc, el, toastError, fmtMoney } from './ui.js';
import { buildInvoiceDraft } from './lib/invoiceDraft.js';
import { COMPANY } from './lib/company.js';
import { fmtDate, todayBkk } from './lib/dates.js';
import { num, rateLabel } from './lib/money.js';

const CSS = '/css/invoice-preview.css';
const qty = (n) => num(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

function ensureCss() {
  if (document.querySelector(`link[href="${CSS}"]`)) return;
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: CSS }));
}

function paper({ d, customer, customerDetail, creditDays, docNo, refNo, seller }) {
  const t = d.totals;
  const period = d.period ? (d.period.from === d.period.to ? fmtDate(d.period.from) : `${fmtDate(d.period.from)} – ${fmtDate(d.period.to)}`) : '';
  const sum = (label, v) => `<dt>${label}</dt><dd>${fmtMoney(v)} บาท</dd>`;
  return `<article class="inv-paper" aria-label="ใบวางบิล/ใบแจ้งหนี้ ฉบับร่าง">
    <div class="inv-mark" aria-hidden="true">DRAFT</div>
    <div class="inv-top">
      <div>
        <div class="inv-logo" aria-hidden="true"><b><i>T</i>TN</b><span><i>TTN</i> GLOBAL</span><small>LOGISTICS CO.,LTD.</small></div>
        <p>${esc(COMPANY.name)}<br>${esc(COMPANY.address)}<br>เลขประจำตัวผู้เสียภาษี ${esc(COMPANY.taxId)}<br>โทร. ${esc(COMPANY.phone)}</p>
        <h3>ลูกค้า</h3>
        <p data-inv="customer">${esc(customer || '(ยังไม่ระบุลูกค้า)')}${customerDetail ? `<br>${esc(customerDetail).replace(/\n/g, '<br>')}` : ''}</p>
      </div>
      <div class="inv-meta">
        <h1>ใบวางบิล/ใบแจ้งหนี้</h1>
        <div class="sub">ฉบับร่าง (Draft)</div>
        <dl>
          <dt>เลขที่</dt><dd data-inv="no">${docNo ? esc(docNo) : '<span class="muted">ออกโดยสำนักงานบัญชี</span>'}</dd>
          <dt>วันที่</dt><dd>${fmtDate(d.date)}</dd>
          <dt>เครดิต</dt><dd data-inv="credit">${num(creditDays)} วัน</dd>
          <dt>ครบกำหนด</dt><dd data-inv="due">${fmtDate(d.due)}</dd>
          <dt>ผู้ขาย</dt><dd>${esc(seller || '–')}</dd>
          <dt>อ้างอิง</dt><dd data-inv="ref">${esc(refNo || '–')}</dd>
        </dl>
        <dl><dt>ชื่องาน</dt><dd>Transport Invoice · ${d.jobCount} Job${period ? ` (วันรับตู้ ${period})` : ''}</dd></dl>
      </div>
    </div>
    <table class="inv-items">
      <thead><tr><th class="ctr">#</th><th>รายละเอียด</th><th class="num">จำนวน</th><th></th><th class="num">ราคาต่อหน่วย</th><th class="num">ส่วนลด</th>
        <th class="ctr">ภาษี</th><th class="ctr">หัก ณ ที่จ่าย</th><th class="num">มูลค่า</th></tr></thead>
      <tbody>${d.lines.length ? d.lines.map((l) => `<tr data-inv-line>
        <td class="ctr">${l.no}</td><td>${esc(l.description)}</td><td class="num">${qty(l.qty)}</td><td>${esc(l.unit || 'งาน')}</td>
        <td class="num">${fmtMoney(l.unitPrice)}</td><td class="num"></td>
        <td class="ctr">${l.vat_rate === null ? 'ไม่มี' : l.vat_rate ? `${l.vat_rate}%` : 'ยกเว้น'}</td><td class="ctr">${rateLabel(l.wht_rate)}</td><td class="num">${fmtMoney(l.amount)}</td></tr>`).join('')
        : '<tr><td colspan="9" class="muted">ยังไม่มีรายการราคา</td></tr>'}</tbody>
    </table>
    <div class="inv-sum">
      <p data-inv="words">(${esc(d.words)})</p>
      <dl>
        ${sum('รวมเป็นเงิน', t.excl)}
        <div class="gap"></div>
        ${sum('มูลค่าที่ไม่มี/ยกเว้นภาษี', t.exempt)}${sum('มูลค่าที่คำนวณภาษี', t.taxable)}${sum('ภาษีมูลค่าเพิ่ม', t.vat)}
        <dt>จำนวนเงินรวมทั้งสิ้น</dt><dd data-inv="incl">${fmtMoney(t.incl)} บาท</dd>
        <div class="rule"></div>
        <dt>หักภาษี ณ ที่จ่ายทั้งสิ้น</dt><dd data-inv="wht">${fmtMoney(t.wht)} บาท</dd>
        <dt>ยอดชำระ</dt><dd data-inv="net"><b>${fmtMoney(t.net)} บาท</b></dd>
      </dl>
    </div>
  </article>`;
}

/**
 * เปิดลิ้นชักตัวอย่างใบแจ้งหนี้ฉบับร่าง
 *   jobs         [{ job_no, container_no, effective_date, job_lines[] }]
 *   customer     ชื่อลูกค้า (รายละเอียดที่อยู่ / เลขผู้เสียภาษีมาจากช่อง "รายละเอียด" ของลูกค้าในหน้าตั้งค่า)
 *   creditDays   เครดิตเริ่มต้น · creditOptions = ให้เลือกเครดิตได้ (ใช้คู่กับ send)
 *   docNo        เลขใบแจ้งหนี้จริง (ถ้าสำนักงานบัญชีออกแล้ว) · refNo = เลขคำขอ · date = วันที่ของเอกสาร (ค่าเริ่มต้น วันนี้)
 *   notes        ข้อความเตือนเหนือกระดาษ (เช่น เลือกลูกค้าหลายราย)
 *   send         { label(n), run(creditDays) } ปุ่มส่งที่ท้ายลิ้นชัก · run ทำสำเร็จ = ปิดลิ้นชัก
 */
export async function openInvoicePreview({ jobs, customer, creditDays, creditOptions, docNo, refNo, seller, date, notes = [], send }) {
  ensureCss();
  let credit = num(creditDays);
  let customerDetail = '';
  if (customer) {
    const { data } = await sb.from('lookups').select('detail').eq('kind', 'customer').eq('label', customer).limit(1).maybeSingle();
    customerDetail = data?.detail || '';
  }
  const list = [...jobs].sort((a, b) => String(a.job_no).localeCompare(String(b.job_no)));
  const opts = creditOptions ? [...new Set([...creditOptions, credit])].sort((a, b) => a - b) : null;
  const back = el(`<div class="inv-back">
    <section class="inv-drawer" role="dialog" aria-modal="true" aria-labelledby="inv-h">
      <header><h2 id="inv-h">ใบแจ้งหนี้ฉบับร่าง (Draft) · ${list.length} Job</h2>
        <button class="btn sm" type="button" data-close aria-label="ปิดตัวอย่าง">✕</button></header>
      <div class="inv-body">
        <div class="banner warn">ฉบับร่างสำหรับตรวจก่อนส่ง · ใบจริงและเลขที่ใบแจ้งหนี้ออกโดยสำนักงานบัญชีจากระบบภายนอก</div>
        ${notes.map((n) => `<div class="banner err">${esc(n)}</div>`).join('')}
        <div id="inv-paper"></div>
        <details class="inv-jobs"${list.length <= 12 ? ' open' : ''}><summary>Job ในใบนี้ (${list.length})</summary>
          <ul>${list.map((j) => `<li><b>${esc(j.job_no)}</b> ${esc(j.container_no || 'งานบริการ')} · รับตู้ ${fmtDate(j.effective_date) || '–'}</li>`).join('')}</ul></details>
      </div>
      <footer>
        ${opts ? `<div class="field"><label for="inv-credit">Credit Term ของใบนี้</label>
          <select id="inv-credit" class="in">${opts.map((c) => `<option value="${c}"${c === credit ? ' selected' : ''}>${c} วัน</option>`).join('')}</select></div>` : ''}
        <span class="grow"></span>
        <button class="btn" type="button" data-close>ปิด</button>
        ${send ? `<button class="btn orange" type="button" id="inv-send"${send.disabled ? ' disabled' : ''}>${esc(send.label(list.length))}</button>` : ''}
      </footer>
    </section></div>`);
  const draw = () => {
    back.querySelector('#inv-paper').innerHTML = paper({
      d: buildInvoiceDraft({ jobs: list, creditDays: credit, date: date || todayBkk() }), customer, customerDetail, creditDays: credit, docNo, refNo, seller,
    });
  };
  draw();
  document.body.append(back);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
  back.querySelector('#inv-credit')?.addEventListener('change', (e) => { credit = num(e.target.value); draw(); });
  back.querySelector('#inv-send')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      if ((await send.run(credit)) !== false) return close();
    } catch (err) { toastError(err); }
    e.target.disabled = false;
  });
  back.querySelector('[data-close]').focus();
  return { close };
}
