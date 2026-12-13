// ใบแจ้งหนี้ของฝั่งหนึ่ง (ctx.desk): ใช้ทั้งแท็บ 4 ของ Sale (ctx.mode 'sale') และหน้าบัญชี (ctx.mode 'acc')
// ขั้นตอน: คำขอ · บัญชีตรวจ → Export Excel ส่งสำนักงานบัญชี → ใส่เลข + PDF ข้างลิงก์ Excel ของชุดเดิม → ยืนยัน
// Sale: เปิด PDF · ส่งลูกค้า · บัญชี: รับเงิน · ใบที่ถูกรวมแสดง "ถูกรวมเข้า <เลขใหม่>"
// หน้าบัญชีแยกเป็นแท็บตามขั้นตอน (ctx.stage = คีย์ของ ACC_STAGES) · แท็บ 4 ของ Sale แสดงทั้งหมดเหมือนเดิม
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, fmtMoney, confirmDialog } from '../ui.js';
import { sumAmounts } from '../lib/money.js';
import { requestLabel } from '../lib/jobs.js';
import { OFFICE_HEADERS, officeRows } from '../lib/officeExcel.js';
import { rateText } from '../lib/invoiceDraft.js';
import { openInvoicePreview } from '../invoicePreview.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const STEPS = ['Sale ส่งคำขอ', 'บัญชีตรวจ', 'Excel → สำนักงานบัญชี', 'ได้เลข + PDF · บัญชียืนยัน', 'Sale ส่งลูกค้า · รับเงิน'];
const STEP_OF = { requested: 0, returned: 0, approved: 1, at_office: 2, numbered: 3, confirmed: 3, sent_customer: 4, paid: 4, merged: 4 };
// แท็บของหน้าบัญชี: แต่ละแท็บแสดงคำขอสถานะไหน · count = งานที่รอบัญชีทำในแท็บนั้น (ตัวนับบนแท็บ)
const loose = (r) => !r.office_batch_id;
export const ACC_STAGES = {
  check: { show: (r) => ['requested', 'returned'].includes(r.status), count: (r) => r.status === 'requested' },
  export: { show: (r) => r.status === 'approved' && loose(r), count: (r) => r.status === 'approved' && loose(r) },
  office: { show: (r) => ['at_office', 'numbered'].includes(r.status), count: (r) => ['at_office', 'numbered'].includes(r.status) },
  collect: { show: (r) => ['confirmed', 'sent_customer'].includes(r.status), count: (r) => r.status === 'sent_customer' },
  all: { show: () => true, count: () => false },
};
const PILL = { requested: 'warn', returned: 'err', approved: 'info', at_office: 'info', numbered: 'warn', confirmed: 'ok', sent_customer: 'navy', paid: 'ok', merged: '' };

export async function mount(root, ctx) {
  const role = ctx.user.role;
  const mode = ctx.mode === 'acc' ? 'acc' : 'sale';
  const acc = mode === 'acc' && ['account', 'admin'].includes(role); // ทำรายการฝั่งบัญชีได้
  const saleEdit = mode === 'sale' && ctx.canEdit; // Sale ของฝั่งนี้ส่งลูกค้าได้
  let reqs = [];
  let byId = {};
  let batches = {};
  let jobsOf = {}; // request_id -> [job + job_lines]
  let childrenOf = {}; // request_id -> [child request]
  const picked = new Set();
  let stage = ACC_STAGES[ctx.stage] ? ctx.stage : 'all';

  root.innerHTML = `
    ${ctx.stage ? '' : `<ol class="steps" aria-label="ขั้นตอนใบแจ้งหนี้" style="margin-bottom: 14px">
      ${STEPS.map((s, i) => `<li><b>${i + 1}</b>${s}</li>`).join('')}
    </ol>`}
    <div id="body" class="inv-body"></div>`;
  const body = root.querySelector('#body');

  async function load() {
    const r = await sb.from('invoice_requests').select('*').eq('desk', ctx.desk).order('requested_at', { ascending: false }).limit(300);
    if (r.error) return toastError(r.error);
    reqs = r.data;
    byId = Object.fromEntries(reqs.map((x) => [x.id, x]));
    const ids = reqs.map((x) => x.id);
    const bIds = [...new Set(reqs.map((x) => x.office_batch_id).filter(Boolean))];
    const [items, rj, b] = await Promise.all([
      ids.length ? sb.from('invoice_request_items').select('request_id, child_request_id').in('request_id', ids).not('child_request_id', 'is', null) : { data: [] },
      ids.length ? sb.from('request_jobs').select('request_id, job_id').in('request_id', ids) : { data: [] },
      bIds.length ? sb.from('office_batches').select('*').in('id', bIds) : { data: [] },
    ]);
    batches = Object.fromEntries((b.data || []).map((x) => [x.id, x]));
    childrenOf = {};
    for (const it of items.data || []) (childrenOf[it.request_id] ||= []).push(it.child_request_id);
    const jobIds = [...new Set((rj.data || []).map((x) => x.job_id))];
    const jobs = jobIds.length ? (await sb.from('jobs').select('*, job_lines(*)').in('id', jobIds)).data || [] : [];
    const jobById = Object.fromEntries(jobs.map((j) => [j.id, j]));
    jobsOf = {};
    for (const x of rj.data || []) if (jobById[x.job_id]) (jobsOf[x.request_id] ||= []).push(jobById[x.job_id]);
    for (const k of Object.keys(jobsOf)) jobsOf[k].sort((a, c) => a.job_no.localeCompare(c.job_no));
    for (const id of [...picked]) if (byId[id]?.status !== 'approved' || byId[id]?.office_batch_id) picked.delete(id);
    ctx.onCounts?.(Object.fromEntries(Object.entries(ACC_STAGES).map(([k, st]) => [k, reqs.filter(st.count).length])));
    render();
  }

  const label = (r) => requestLabel({ ...r, merged_into_no: byId[r.merged_into]?.invoice_no || '' });

  function reqCard(r) {
    const jobs = jobsOf[r.id] || [];
    const t = sumAmounts(jobs.flatMap((j) => j.job_lines));
    const kids = (childrenOf[r.id] || []).map((id) => byId[id]).filter(Boolean);
    const act = [];
    if (acc && r.status === 'requested') act.push('<button class="btn sm primary" data-act="approve">ตรวจผ่าน</button>');
    if (acc && ['requested', 'approved'].includes(r.status)) act.push('<button class="btn sm danger" data-act="return">ส่งคืนให้ Sale แก้</button>');
    if (acc && r.status === 'numbered') act.push('<button class="btn sm primary" data-act="confirm">ยืนยัน</button>');
    if (acc && r.status === 'sent_customer') act.push('<button class="btn sm primary" data-act="paid">รับเงินแล้ว</button>');
    if (saleEdit && r.status === 'confirmed') act.push('<button class="btn sm orange" data-act="send">ส่งลูกค้า</button>');
    if (jobs.length) act.push('<button class="btn sm" data-act="draft">ดูฉบับร่าง</button>');
    if (r.pdf_path) act.push('<button class="btn sm" data-act="pdf">เปิด PDF</button>');
    const upload = acc && ['at_office', 'numbered'].includes(r.status) ? `
      <div class="row num-in">
        <input class="in mono" style="width: 230px" aria-label="เลขใบแจ้งหนี้" placeholder="เลขใบแจ้งหนี้ เช่น BL202611300001" value="${esc(r.invoice_no || '')}">
        <input type="file" accept="application/pdf" aria-label="ไฟล์ PDF ใบแจ้งหนี้">
        <button class="btn sm primary" data-act="number">บันทึกเลข + PDF</button>
      </div>` : '';
    const pick = acc && r.status === 'approved' && !r.office_batch_id
      ? `<input type="checkbox" data-pick="${r.id}" aria-label="เลือก ${esc(r.req_no)}"${picked.has(r.id) ? ' checked' : ''}>` : '';
    return `<div data-req="${r.id}" class="req${r.status === 'merged' ? ' merged' : ''}">
      <div class="row" style="gap: 8px">
        ${pick}<b class="mono">${esc(r.req_no)}</b>${r.invoice_no ? ` · <b class="mono">${esc(r.invoice_no)}</b>` : ''}
        <span class="badge ${PILL[r.status]}">${esc(label(r))}</span>
        <span class="muted">${esc(r.customer)} · Credit ${r.credit_days ?? '–'} วัน</span>
        <span class="grow"></span>${act.join(' ')}
      </div>
      ${r.status === 'returned' && r.return_reason ? `<div class="banner err">เหตุผลที่ส่งคืน: ${esc(r.return_reason)}</div>` : ''}
      <div class="box">${kids.length ? `รวมใบเดิม: ${kids.map((k) => esc(k.invoice_no || k.req_no)).join(', ')} · ` : ''}
        ${jobs.length} Job: ${jobs.map((j) => `${esc(j.job_no)}${j.container_no ? ` (${esc(j.container_no)})` : ''}`).join(', ')}</div>
      <div class="amts">
        <span>ก่อน VAT <b>${fmtMoney(t.excl)}</b></span><span>VAT <b>${fmtMoney(t.vat)}</b></span><span>รวม VAT <b>${fmtMoney(t.incl)}</b></span>
        <span>WHT <b>${fmtMoney(t.wht)}</b></span><span>สุทธิ <b>${fmtMoney(t.net)}</b></span>
        <span class="muted" data-rates>% VAT <b>${rateText(jobs.flatMap((j) => j.job_lines), 'vat_rate')}</b> · % WHT <b>${rateText(jobs.flatMap((j) => j.job_lines), 'wht_rate')}</b></span>
      </div>
      ${upload}
    </div>`;
  }

  function render() {
    const st = ACC_STAGES[stage];
    const inStage = (r) => st.show(r);
    const section = (title, list, extra = '') => `<section class="card"><div class="hd"><h2 class="grow">${title}</h2>${extra}</div>
      <div class="bd inv-list">${list.length ? list.map(reqCard).join('') : '<span class="muted">ไม่มีรายการ</span>'}</div></section>`;
    const batchList = Object.values(batches).sort((a, b) => b.batch_no.localeCompare(a.batch_no));
    const loosePick = reqs.filter((r) => r.status === 'approved' && !r.office_batch_id);
    const exportBtn = acc
      ? `${loosePick.length ? `<label class="row pick-all" style="gap: 6px; font-size: 13px; cursor: pointer"><input type="checkbox" id="pick-all"${picked.size && picked.size === loosePick.length ? ' checked' : ''}> เลือกทั้งหมด</label>` : ''}
        <button class="btn orange" type="button" id="export"${picked.size ? '' : ' disabled'}>Export Excel ส่งสำนักงานบัญชี (${picked.size})</button>` : '';
    const batchSection = (b) => {
      const list = reqs.filter((r) => r.office_batch_id === b.id && inStage(r));
      if (!list.length) return '';
      return `<section class="card"><div class="hd"><h2 class="grow">ชุด <span class="mono">${esc(b.batch_no)}</span></h2>
          ${b.excel_path ? `<a href="#" data-xlsx="${esc(b.excel_path)}">⬇ ${esc(b.excel_path)}</a>`
            : `<span class="muted">ยังไม่มีไฟล์ Excel</span>${acc ? ` <button class="btn sm orange" type="button" data-rebuild="${b.id}" aria-label="สร้างไฟล์ Excel ${esc(b.batch_no)}">สร้างไฟล์ Excel</button>` : ''}`}
          <span class="muted" style="font-size: 12px">${list.length} คำขอ</span></div>
          <div class="bd inv-list">${list.map(reqCard).join('')}</div></section>`;
    };
    const returned = reqs.filter((r) => r.status === 'returned').slice(0, 30);
    let parts;
    if (stage === 'check') {
      parts = [section('คำขอใหม่ · รอบัญชีตรวจ', reqs.filter((r) => r.status === 'requested')),
        ...(returned.length ? [section('ส่งคืน Sale แก้ · รอ Sale ส่งใหม่', returned)] : [])];
    } else if (stage === 'export') {
      parts = [section('บัญชีตรวจผ่าน · รอส่งสำนักงานบัญชี', loosePick, exportBtn)];
    } else if (stage === 'office') {
      parts = batchList.map(batchSection).filter(Boolean);
      if (!parts.length) parts = [section('ส่งสำนักงานบัญชีแล้ว · รอเลข + PDF', [])];
    } else if (stage === 'collect') {
      parts = [section('ยืนยันแล้ว · รอ Sale ส่งลูกค้า', reqs.filter((r) => r.status === 'confirmed')),
        section('ส่งลูกค้าแล้ว · รอรับเงิน', reqs.filter((r) => r.status === 'sent_customer'))];
    } else {
      parts = [
        section('คำขอใหม่ · รอบัญชีตรวจ', reqs.filter((r) => r.status === 'requested' && !r.office_batch_id)),
        section('บัญชีตรวจผ่าน · รอส่งสำนักงานบัญชี', loosePick, exportBtn),
        ...batchList.map(batchSection),
        // ส่วนที่ว่างไม่ต้องแสดง ให้หน้าไม่รก
        ...(returned.length ? [section('ส่งคืน Sale แก้', returned)] : []),
      ];
    }
    body.innerHTML = parts.join('');
  }

  async function run(fn, ok) {
    try { await fn(); if (ok) toast(ok, 'ok'); } catch (e) { toastError(e); }
    await load();
    ctx.refreshCounts();
  }

  root.addEventListener('click', async (e) => {
    const x = e.target.closest('[data-xlsx]');
    if (x) {
      e.preventDefault();
      const { data, error } = await sb.storage.from('exports').createSignedUrl(x.dataset.xlsx, 300, { download: true });
      if (error) return toastError(error);
      return window.open(data.signedUrl, '_blank');
    }
    if (e.target.id === 'export') return exportBatch();
    const rb = e.target.closest('[data-rebuild]');
    if (rb) { rb.disabled = true; return rebuildExcel(rb.dataset.rebuild); }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const cardEl = b.closest('[data-req]');
    const r = byId[cardEl.dataset.req];
    const a = b.dataset.act;
    if (a === 'draft') {
      // ฉบับร่างของคำขอนี้ (ใบจริง = PDF จากสำนักงานบัญชี) — ลิ้นชักด้านขวา
      return openInvoicePreview({
        jobs: jobsOf[r.id] || [], customer: r.customer, creditDays: r.credit_days ?? 0, docNo: r.invoice_no, refNo: r.req_no,
        date: r.requested_at ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(r.requested_at)) : undefined,
      }).catch(toastError);
    }
    if (a === 'approve') return run(() => rpc('request_approve', { p_id: r.id }), `ตรวจผ่าน ${r.req_no}`);
    if (a === 'return') {
      const reason = window.prompt(`เหตุผลที่ส่งคืน ${r.req_no} ให้ Sale แก้`);
      if (!reason) return;
      return run(() => rpc('request_return', { p_id: r.id, p_reason: reason }), `ส่งคืน ${r.req_no} แล้ว · Job กลับไปเป็น Draft`);
    }
    if (a === 'confirm') {
      const kids = childrenOf[r.id] || [];
      if (kids.length && !(await confirmDialog(`ยืนยัน ${r.invoice_no}? ใบเดิม ${kids.length} ใบจะเป็น "ถูกรวมเข้า ${r.invoice_no}"`))) return;
      return run(() => rpc('request_confirm', { p_id: r.id }), `ยืนยัน ${r.invoice_no} แล้ว`);
    }
    if (a === 'send') return run(() => rpc('request_send_customer', { p_id: r.id }), `ส่ง ${r.invoice_no} ให้ลูกค้าแล้ว`);
    if (a === 'paid') {
      if (!(await confirmDialog(`บันทึกว่า ${r.invoice_no} รับเงินแล้ว?`))) return;
      return run(() => rpc('request_mark_paid', { p_id: r.id }), `${r.invoice_no} รับเงินแล้ว`);
    }
    if (a === 'pdf') {
      const { data, error } = await sb.storage.from('invoices').createSignedUrl(r.pdf_path, 300);
      if (error) return toastError(error);
      return window.open(data.signedUrl, '_blank');
    }
    if (a === 'number') {
      const no = cardEl.querySelector('[aria-label="เลขใบแจ้งหนี้"]').value.trim().toUpperCase();
      const file = cardEl.querySelector('input[type="file"]').files[0];
      if (!no) return toastError(new Error('กรุณาใส่เลขใบแจ้งหนี้'));
      if (!file && !r.pdf_path) return toastError(new Error('กรุณาแนบไฟล์ PDF ใบแจ้งหนี้'));
      return run(async () => {
        const taken = await sb.from('invoice_requests').select('id').eq('invoice_no', no).neq('id', r.id).maybeSingle();
        if (taken.data) throw new Error('เลขใบแจ้งหนี้นี้มีในระบบแล้ว');
        let path = r.pdf_path;
        if (file) {
          path = `${r.id}/${no.replace(/[^\w.-]+/g, '_')}.pdf`;
          const up = await sb.storage.from('invoices').upload(path, file, { upsert: true, contentType: 'application/pdf' });
          if (up.error) throw up.error;
        }
        await rpc('request_set_invoice', { p_id: r.id, p_invoice_no: no, p_pdf_path: path });
      }, `บันทึก ${no} แล้ว · รอยืนยัน`);
    }
  });

  root.addEventListener('change', (e) => {
    if (e.target.id === 'pick-all') {
      for (const box of root.querySelectorAll('[data-pick]')) {
        box.checked = e.target.checked;
        if (box.checked) picked.add(box.dataset.pick); else picked.delete(box.dataset.pick);
      }
    } else {
      const p = e.target.dataset.pick;
      if (!p) return;
      if (e.target.checked) picked.add(p); else picked.delete(p);
    }
    const btn = root.querySelector('#export');
    if (btn) { btn.disabled = !picked.size; btn.textContent = `Export Excel ส่งสำนักงานบัญชี (${picked.size})`; }
  });

  // สร้าง Excel ของชุด → เก็บใน exports/<batch_no>.xlsx → ผูกกับชุด → ดาวน์โหลดให้ทันที
  async function makeExcel(XLSX, batch, ids) {
    const rows = officeRows(batch.batch_no, ids.map((id) => ({
      ...byId[id], jobs: (jobsOf[id] || []).map((j) => ({ ...j, lines: [...j.job_lines].sort((a, b) => a.sort - b.sort) })),
    })));
    const ws = XLSX.utils.aoa_to_sheet([OFFICE_HEADERS, ...rows]);
    ws['!cols'] = OFFICE_HEADERS.map((h) => ({ wch: Math.max(10, h.length + 2) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, batch.batch_no);
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    const path = `${batch.batch_no}.xlsx`;
    const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const up = await sb.storage.from('exports').upload(path, blob, { upsert: true });
    if (up.error) throw up.error;
    await rpc('office_batch_set_excel', { p_batch: batch.id, p_path: path });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: path });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`สร้างชุด ${batch.batch_no} แล้ว · ส่งไฟล์ ${path} ให้สำนักงานบัญชี`, 'ok');
  }

  async function exportBatch() {
    const ids = [...picked];
    root.querySelector('#export').disabled = true;
    await run(async () => {
      const XLSX = await import(XLSX_URL); // โหลดก่อนสร้างชุด: ถ้าโหลดไม่ได้จะยังไม่มีชุดค้าง
      const batch = await rpc('office_batch_create', { p_request_ids: ids });
      picked.clear();
      await makeExcel(XLSX, batch, ids);
    });
  }

  // ชุดที่สร้างแล้วแต่อัปโหลด Excel ไม่สำเร็จ (เช่น เน็ตหลุด) สร้างไฟล์ใหม่จากคำขอในชุดเดิม
  async function rebuildExcel(batchId) {
    const batch = batches[batchId];
    const ids = reqs.filter((r) => r.office_batch_id === batchId).map((r) => r.id);
    await run(async () => makeExcel(await import(XLSX_URL), batch, ids));
  }

  await load();
  // หน้าบัญชีเปลี่ยนแท็บ = วาดรายการเดิมใหม่ตามขั้นตอน ไม่ต้องโหลดใหม่
  return { setStage(k) { stage = ACC_STAGES[k] ? k : 'all'; render(); } };
}
