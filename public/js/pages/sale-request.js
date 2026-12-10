// Sale แท็บ 3: เลือก Job ที่ตรวจแล้ว (และ/หรือใบแจ้งหนี้ที่ยืนยันแล้ว เพื่อรวมใหม่) → ขอรวมเป็น 1 ใบ
// ส่งแล้ว: บัญชีได้คำขอไปตรวจ + Job TR ขึ้นแพลน Fleet ทันที
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, fmtMoney, confirmDialog } from '../ui.js';
import { sumAmounts, num } from '../lib/money.js';
import { fmtDate } from '../lib/dates.js';
import { openInvoicePreview } from '../invoicePreview.js';
import { WAIT_FLEET_NOTE, groupSummary } from '../lib/jobs.js';

const CREDITS = [0, 7, 15, 30, 45, 60];
// ชุดงาน (BL) ที่ผู้ใช้กดหุบไว้ (ฝั่ง|ชุด) — จำไว้ระหว่างสลับแท็บ · ค่าเริ่มต้น = ขยาย
const shut = new Set();

export async function mount(root, ctx) {
  const canEdit = ctx.canEdit;
  let jobs = [];
  let invoices = [];
  const pickJ = new Set();
  const pickI = new Set();
  let credit = null;

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 16px">
      <div class="t"><small>เลือก Job ที่ตรวจ Draft แล้ว รวมเป็น 1 ใบแจ้งหนี้ · ส่งบัญชีตรวจ และส่ง Fleet ขอรถพร้อมกัน</small>
        <h1>รวมชุดส่งบัญชี</h1></div>
      <button class="btn" type="button" id="to-inv">ดูคำขอที่ส่งแล้ว ›</button>
    </div>
    <section class="card" style="margin-bottom: 16px">
      <div class="hd"><h2 class="grow" id="ready-h">ตรวจ Draft แล้ว · รอรวมชุด</h2>
        <label class="row" style="gap: 6px" ${canEdit ? '' : 'hidden'}><input type="checkbox" id="all"> เลือกทั้งหมด</label>
        <button class="btn sm" type="button" id="open-all">ขยายทั้งหมด</button>
        <button class="btn sm" type="button" id="shut-all">หุบทั้งหมด</button></div>
      <div class="tbl-wrap"><table class="tbl plan-tbl" style="min-width: 1120px">
        <thead><tr><th>เลือก</th><th>Job No. / Container No.</th><th>Service Type</th><th>สินค้า</th><th>วันรับตู้</th>
          <th>Credit Term</th><th>ส่ง Fleet</th><th class="num">ก่อน VAT</th><th class="num">VAT</th><th class="num">รวม VAT</th>
          <th class="num">WHT</th><th class="num">สุทธิ</th><th></th></tr></thead>
        <tbody id="jobs"></tbody></table></div>
    </section>
    <section class="card" style="margin-bottom: 16px">
      <div class="hd"><h2 class="grow">ใบแจ้งหนี้ที่รวมใหม่ได้</h2><span class="muted" style="font-size: 12px">ใบที่บัญชียืนยันแล้วและยังไม่รับเงิน · รวมแล้วใบเดิมจะเป็น "ถูกรวมเข้า" ใบใหม่</span></div>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>เลือก</th><th>เลขใบแจ้งหนี้</th><th>ลูกค้า</th><th>จำนวน Job</th><th>Credit Term</th>
          <th class="num">รวม VAT</th><th class="num">WHT</th><th class="num">สุทธิ</th></tr></thead>
        <tbody id="invoices"></tbody></table></div>
    </section>
    <section class="card" ${canEdit ? '' : 'hidden'}>
      <div class="bd row" style="align-items: flex-end">
        <div class="field"><label for="credit">Credit Term ของใบนี้</label><select id="credit" class="in"></select></div>
        <div class="grow" id="summary" style="font-size: 13px"></div>
        <button class="btn" type="button" id="preview" disabled>ดูใบแจ้งหนี้ฉบับร่าง (0)</button>
        <button class="btn orange" type="button" id="send" disabled>ขอรวมเป็น 1 ใบ · ส่งบัญชี + Fleet (0)</button>
      </div>
    </section>`;
  const $ = (s) => root.querySelector(s);

  async function load() {
    const [j, live] = await Promise.all([
      sb.from('jobs').select('*, job_lines(*)').eq('desk', ctx.desk).eq('status', 'checked').order('job_no'),
      sb.from('invoice_requests').select('id, req_no, invoice_no, customer, credit_days, status').eq('desk', ctx.desk).not('status', 'in', '(returned,merged)'),
    ]);
    if (j.error || live.error) return toastError(j.error || live.error);
    jobs = j.data;
    const liveIds = live.data.map((r) => r.id);
    const cand = live.data.filter((r) => ['confirmed', 'sent_customer'].includes(r.status));
    let taken = new Set();
    let amounts = {};
    if (cand.length) {
      const [items, rj] = await Promise.all([
        sb.from('invoice_request_items').select('request_id, child_request_id').in('child_request_id', cand.map((c) => c.id)),
        sb.from('request_jobs').select('request_id, job_id').in('request_id', cand.map((c) => c.id)),
      ]);
      taken = new Set((items.data || []).filter((i) => liveIds.includes(i.request_id)).map((i) => i.child_request_id));
      const jobIds = [...new Set((rj.data || []).map((r) => r.job_id))];
      const lines = jobIds.length ? (await sb.from('job_lines').select('*').in('job_id', jobIds)).data || [] : [];
      for (const c of cand) {
        const mine = new Set((rj.data || []).filter((r) => r.request_id === c.id).map((r) => r.job_id));
        amounts[c.id] = { n: mine.size, t: sumAmounts(lines.filter((l) => mine.has(l.job_id))) };
      }
    }
    invoices = cand.filter((c) => !taken.has(c.id)).map((c) => ({ ...c, ...amounts[c.id] }));
    for (const id of [...pickJ]) if (!jobs.some((x) => x.id === id)) pickJ.delete(id);
    for (const id of [...pickI]) if (!invoices.some((x) => x.id === id)) pickI.delete(id);
    render();
  }

  function render() {
    $('#ready-h').textContent = `ตรวจ Draft แล้ว · รอรวมชุด ${jobs.length} Job`;
    // ก่อน VAT · VAT · รวม VAT · WHT · สุทธิ
    const amounts = (j) => {
      const t = sumAmounts(j.job_lines);
      return ['excl', 'vat', 'incl', 'wht', 'net'].map((k) => `<td class="num">${fmtMoney(t[k])}</td>`).join('');
    };
    // จัดเป็นชุดตาม BL แบบหน้า Transport plan: หัวชุด = BL · ลูกค้า · Shipper · PIC · จำนวนตู้ (ติ๊กหัวชุด = เลือกทั้งชุด)
    const groups = new Map();
    for (const j of jobs) {
      const k = `${j.bl_no || ''}|${j.customer || ''}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(j);
    }
    const head = (k, list) => {
      const g = list[0];
      const open = !shut.has(`${ctx.desk}|${k}`);
      const sum = groupSummary(list);
      const shippers = sum.shippers.filter((x) => x.toLowerCase() !== String(g.customer || '').toLowerCase());
      const can = list.filter((j) => !j.plan_cancel);
      const all = can.length > 0 && can.every((j) => pickJ.has(j.id));
      return `<tr class="grp" data-bl="${esc(g.bl_no || '')}" data-gk="${esc(k)}">
        <td>${canEdit ? `<input type="checkbox" data-g="${esc(list.map((j) => j.id).join(','))}" aria-label="เลือกชุดงาน BL ${esc(g.bl_no || '(ยังไม่มี)')}"${all ? ' checked' : ''}${can.length ? '' : ' disabled'}>` : ''}</td>
        <td colspan="12"><div class="grp-in">
          <button type="button" class="grp-tog" data-tog aria-expanded="${open}" aria-label="${open ? 'หุบ' : 'ขยาย'} BL ${esc(g.bl_no || '(ยังไม่มี)')}">${open ? '▾' : '▸'}</button>
          <div class="l1 grow">${esc(g.bl_no || '(ยังไม่มี BL)')} · ${esc(g.customer || '')}${shippers.length ? ` · Shipper ${esc(shippers.join(', '))}` : ''} · PIC ${esc(sum.pics.join(', ') || '–')} · ${list.length} ${g.kind === 'TR' ? 'ตู้' : 'งาน'}</div>
        </div></td></tr>`;
    };
    $('#jobs').innerHTML = jobs.length ? [...groups].map(([k, list]) => head(k, list) + list.map((j) => `<tr data-in="${esc(k)}"${shut.has(`${ctx.desk}|${k}`) ? ' hidden' : ''}>
      <td>${canEdit ? `<input type="checkbox" data-j="${j.id}" aria-label="เลือก ${esc(j.job_no)}"${pickJ.has(j.id) ? ' checked' : ''}${j.plan_cancel ? ' disabled title="ERP KOLA ขอยกเลิกแพลนของงานนี้ · รอ Fleet ยกเลิกที่ Transport plan"' : ''}>` : ''}</td>
      <td><div class="jobno">${esc(j.job_no)}</div><div class="cno">${esc(j.container_no || 'งานบริการ')}</div>
        ${j.plan_cancel ? '<div class="tags"><span class="badge err">KOLA ขอยกเลิกแพลน · รอ Fleet</span></div>' : ''}</td>
      <td>${esc(j.service_type || '–')}</td><td>${esc(j.description || '')}</td><td>${fmtDate(j.effective_date)}</td>
      <td>${j.credit_days ?? '–'} วัน</td>
      <td>${j.kind === 'TR' ? '<span class="badge info">ขอรถ</span>' : '<span class="muted">–</span>'}</td>
      ${amounts(j)}
      <td>${canEdit ? `<button class="btn sm" type="button" data-back="${j.id}"${j.plan_cancel ? ` disabled title="${esc(WAIT_FLEET_NOTE)}"` : ''}>ดึงกลับไปแก้</button>` : ''}</td></tr>`).join('')).join('')
      : '<tr><td colspan="13" class="muted">ยังไม่มี Job ที่ตรวจแล้ว · ตรวจ Draft ที่แท็บ 2 ก่อน</td></tr>';
    $('#invoices').innerHTML = invoices.length ? invoices.map((r) => `<tr>
      <td>${canEdit ? `<input type="checkbox" data-i="${r.id}" aria-label="เลือก ${esc(r.invoice_no)}"${pickI.has(r.id) ? ' checked' : ''}>` : ''}</td>
      <td><b>${esc(r.invoice_no || r.req_no)}</b></td><td>${esc(r.customer)}</td><td>${r.n ?? 0}</td><td>${r.credit_days ?? '–'} วัน</td>
      <td class="num">${fmtMoney(r.t?.incl)}</td><td class="num">${fmtMoney(r.t?.wht)}</td><td class="num">${fmtMoney(r.t?.net)}</td></tr>`).join('')
      : '<tr><td colspan="8" class="muted">ไม่มีใบแจ้งหนี้ที่รวมใหม่ได้</td></tr>';
    const can = jobs.filter((j) => !j.plan_cancel);
    $('#all').checked = can.length > 0 && can.every((j) => pickJ.has(j.id));
    summary();
  }

  function summary() {
    const sj = jobs.filter((j) => pickJ.has(j.id));
    const si = invoices.filter((r) => pickI.has(r.id));
    const n = sj.length + si.length;
    const customers = [...new Set([...sj.map((j) => j.customer), ...si.map((r) => r.customer)])];
    const credits = [...new Set([...sj.map((j) => j.credit_days), ...si.map((r) => r.credit_days)].filter((c) => c != null))];
    if (credit == null || !n) credit = credits[0] ?? 30;
    const opts = [...new Set([...CREDITS, ...credits, num(credit)])].sort((a, b) => a - b);
    $('#credit').innerHTML = opts.map((c) => `<option value="${c}"${c === num(credit) ? ' selected' : ''}>${c} วัน</option>`).join('');
    const t = sumAmounts(sj.flatMap((j) => j.job_lines));
    const net = t.net + si.reduce((s, r) => s + num(r.t?.net), 0);
    const tr = sj.filter((j) => j.kind === 'TR').length;
    const warn = [];
    if (customers.length > 1) warn.push('<span class="badge err">เลือกได้เฉพาะลูกค้ารายเดียวกัน</span>');
    if (credits.length > 1) warn.push('<span class="badge warn">Credit Term ใน Job ไม่ตรงกัน · ใบนี้ใช้ตามที่เลือก</span>');
    $('#summary').innerHTML = n ? `เลือก <b>${n}</b> รายการ · สุทธิรวม <b>฿${fmtMoney(net)}</b> · ${esc(customers.join(', '))}<br>
      ส่งแล้ว: บัญชีได้คำขอไปตรวจ · งานขนส่ง <b>TR ${tr} ตู้</b> ส่ง Fleet ขอรถทันที ${warn.join(' ')}` : '<span class="muted">เลือก Job หรือใบแจ้งหนี้ที่จะรวมเป็นใบเดียว</span>';
    const send = $('#send');
    send.textContent = `ขอรวมเป็น 1 ใบ · ส่งบัญชี + Fleet (${n})`;
    send.disabled = !n || customers.length > 1;
    const preview = $('#preview');
    preview.textContent = `ดูใบแจ้งหนี้ฉบับร่าง (${sj.length})`;
    preview.disabled = !sj.length;
  }

  // Job ที่เลือก → ใบแจ้งหนี้ฉบับร่าง 1 ใบในลิ้นชักด้านขวา (ดูอย่างเดียว · ส่งด้วยปุ่มในหน้านี้)
  $('#preview').addEventListener('click', () => {
    const sj = jobs.filter((j) => pickJ.has(j.id));
    const customers = [...new Set(sj.map((j) => j.customer || ''))];
    const notes = [];
    if (customers.length > 1) notes.push('รวมเป็นใบเดียวได้เฉพาะงานของลูกค้ารายเดียวกัน');
    if (pickI.size) notes.push(`ฉบับร่างนี้แสดงเฉพาะ Job ที่เลือก · ยังไม่รวมรายการของใบแจ้งหนี้เดิม ${pickI.size} ใบที่จะรวมเข้ามา`);
    openInvoicePreview({ jobs: sj, customer: customers.join(', '), creditDays: num(credit), seller: ctx.user.display_name || ctx.user.username, notes })
      .catch(toastError);
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'all') { for (const j of jobs) (t.checked && !j.plan_cancel ? pickJ.add(j.id) : pickJ.delete(j.id)); return render(); }
    if (t.id === 'credit') { credit = num(t.value); return; }
    if (t.dataset.g) { for (const id of t.dataset.g.split(',')) (t.checked && !jobs.find((j) => j.id === id)?.plan_cancel ? pickJ.add(id) : pickJ.delete(id)); return render(); }
    if (t.dataset.j) { t.checked ? pickJ.add(t.dataset.j) : pickJ.delete(t.dataset.j); return render(); }
    if (t.dataset.i) { t.checked ? pickI.add(t.dataset.i) : pickI.delete(t.dataset.i); summary(); }
  });

  // หุบ / ขยายชุดงาน (กดที่หัวชุดตรงไหนก็ได้ ยกเว้นช่องติ๊ก) · ขยายทั้งหมด / หุบทั้งหมด
  const setOpen = (k, open) => { (open ? shut.delete(`${ctx.desk}|${k}`) : shut.add(`${ctx.desk}|${k}`)); };
  $('#open-all').addEventListener('click', () => { for (const tr of root.querySelectorAll('#jobs tr.grp')) setOpen(tr.dataset.gk, true); render(); });
  $('#shut-all').addEventListener('click', () => { for (const tr of root.querySelectorAll('#jobs tr.grp')) setOpen(tr.dataset.gk, false); render(); });
  $('#jobs').addEventListener('click', (e) => {
    const head = e.target.closest('tr.grp');
    if (!head || e.target.closest('input')) return;
    setOpen(head.dataset.gk, shut.has(`${ctx.desk}|${head.dataset.gk}`));
    render();
  });

  root.addEventListener('click', async (e) => {
    const back = e.target.closest('[data-back]');
    if (!back) return;
    try {
      await rpc('job_uncheck', { p_id: back.dataset.back });
      toast('ดึงกลับไปแก้ที่แท็บ 2 แล้ว', 'ok');
      await load();
      ctx.refreshCounts();
    } catch (err) { toastError(err); }
  });

  $('#send').addEventListener('click', async () => {
    const ids = [...pickJ];
    const kids = [...pickI];
    if (kids.length && !(await confirmDialog(`รวมใบแจ้งหนี้เดิม ${kids.length} ใบเข้าใบใหม่? เมื่อบัญชียืนยันใบใหม่ ใบเดิมจะใช้ส่งลูกค้าไม่ได้อีก`))) return;
    const btn = $('#send');
    btn.disabled = true;
    try {
      const r = await rpc('request_invoice', { p_job_ids: ids, p_child_ids: kids, p_credit_days: num(credit) });
      toast(`ส่งคำขอ ${r.req_no} ให้บัญชีแล้ว${ids.length ? ' · งาน TR ขึ้นแพลน Fleet แล้ว' : ''}`, 'ok');
      pickJ.clear();
      pickI.clear();
      credit = null;
      await load();
      ctx.refreshCounts();
    } catch (err) {
      toastError(err);
      btn.disabled = false;
    }
  });
  $('#to-inv').addEventListener('click', () => ctx.go('invoices'));

  await load();
}
