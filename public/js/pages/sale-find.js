// Sale แท็บ 5: ค้นหาใบแจ้งหนี้ด้วย BL / Container / Job No. / เลขใบแจ้งหนี้ → แสดงเป็นกลุ่มต่อ BL
// ใบที่ถูกรวมแสดงจาง "ถูกรวมเข้า …" และไม่นับในยอดรวม (นับครั้งเดียวที่ใบใหม่)
import { sb } from '../sb.js';
import { esc, toastError, fmtMoney } from '../ui.js';
import { sumAmounts, rateLabel } from '../lib/money.js';
import { requestLabel, STATUS_LABEL } from '../lib/jobs.js';
import { fmtDate } from '../lib/dates.js';

const PARTS = [['excl', 'ก่อน VAT'], ['vat', 'VAT'], ['incl', 'รวม VAT'], ['wht', 'WHT'], ['net', 'สุทธิ']];
const UNPAID = ['confirmed', 'sent_customer'];
const bkkDate = (ts) => (ts ? fmtDate(new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })) : '');
// ตัดอักขระที่มีความหมายในตัวกรองของ PostgREST
const clean = (s) => String(s || '').replace(/[,()*%\\"']/g, ' ').trim().toUpperCase();

export async function mount(root, ctx) {
  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 16px">
      <div class="t"><small>ค้นด้วย BL / Booking No., Container No., Job No. หรือเลขใบแจ้งหนี้ · แสดงทุกใบของ BL นั้น</small>
        <h1>ค้นหาใบแจ้งหนี้</h1></div>
    </div>
    <section class="card" style="margin-bottom: 16px"><div class="bd">
      <form id="f" class="row" style="gap: 8px">
        <input class="in grow" id="q" type="search" aria-label="ค้นหา" placeholder="เช่น BL202611300003, TCLU1234567, TR26120001, BL202611300001">
        <button class="btn primary" type="submit">ค้นหา</button>
      </form>
      <div class="row" id="chips" style="gap: 6px; margin-top: 8px; font-size: 12px"></div>
    </div></section>
    <div id="out" style="display: flex; flex-direction: column; gap: 16px"></div>`;
  const $ = (s) => root.querySelector(s);

  async function chips() {
    const { data } = await sb.from('jobs').select('bl_no, container_no').eq('desk', ctx.desk).not('bl_no', 'is', null).order('created_at', { ascending: false }).limit(40);
    const bls = [...new Set((data || []).map((j) => j.bl_no))].slice(0, 4);
    const cn = (data || []).find((j) => j.container_no)?.container_no;
    const vals = [...bls, cn].filter(Boolean);
    $('#chips').innerHTML = vals.length ? `<span class="muted">ลองค้น:</span> ${vals.map((v) => `<button type="button" class="btn sm" data-try="${esc(v)}">${esc(v)}</button>`).join('')}` : '';
  }

  async function search(raw) {
    const q = clean(raw);
    const out = $('#out');
    if (!q) { out.innerHTML = ''; return; }
    out.innerHTML = '<span class="muted">กำลังค้นหา…</span>';
    const like = `%${q}%`;
    const [jm, im] = await Promise.all([
      sb.from('jobs').select('id, bl_no').eq('desk', ctx.desk).or(`bl_no.ilike.${like},container_no.ilike.${like},job_no.ilike.${like}`).limit(200),
      sb.from('invoice_requests').select('id').eq('desk', ctx.desk).or(`invoice_no.ilike.${like},req_no.ilike.${like}`).limit(50),
    ]);
    if (jm.error || im.error) return toastError(jm.error || im.error);
    const bls = new Set(jm.data.map((j) => j.bl_no).filter(Boolean));
    const noBl = jm.data.filter((j) => !j.bl_no).map((j) => j.id);
    if (im.data.length) {
      const rj = await sb.from('request_jobs').select('job_id').in('request_id', im.data.map((r) => r.id));
      const ids = [...new Set((rj.data || []).map((x) => x.job_id))];
      if (ids.length) {
        const js = await sb.from('jobs').select('id, bl_no').in('id', ids);
        for (const j of js.data || []) (j.bl_no ? bls.add(j.bl_no) : noBl.push(j.id));
      }
    }
    const blList = [...bls].slice(0, 20);
    const [byBl, byId] = await Promise.all([
      blList.length ? sb.from('jobs').select('*, job_lines(*)').eq('desk', ctx.desk).in('bl_no', blList) : { data: [] },
      noBl.length ? sb.from('jobs').select('*, job_lines(*)').in('id', noBl) : { data: [] },
    ]);
    const jobs = [...(byBl.data || []), ...(byId.data || [])].filter((j) => j.status !== 'cancelled');
    if (!jobs.length) { out.innerHTML = `<div class="card"><div class="bd muted">ไม่พบ "${esc(q)}"</div></div>`; return; }
    const jobIds = jobs.map((j) => j.id);
    const rj = (await sb.from('request_jobs').select('request_id, job_id').in('job_id', jobIds)).data || [];
    const reqIds = [...new Set(rj.map((x) => x.request_id))];
    const reqs = reqIds.length ? (await sb.from('invoice_requests').select('*').in('id', reqIds).neq('status', 'returned')).data || [] : [];
    const reqById = Object.fromEntries(reqs.map((r) => [r.id, r]));
    const jobsOfReq = {};
    const invoiced = new Set();
    for (const x of rj) if (reqById[x.request_id]) { (jobsOfReq[x.request_id] ||= new Set()).add(x.job_id); invoiced.add(x.job_id); }

    const groups = {};
    for (const j of jobs) (groups[j.bl_no || `— ${j.job_no}`] ||= []).push(j);
    out.innerHTML = Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)).map(([bl, gj]) => {
      const ids = new Set(gj.map((j) => j.id));
      const invs = reqs.filter((r) => [...(jobsOfReq[r.id] || [])].some((id) => ids.has(id)))
        .sort((a, b) => (a.status === 'merged') - (b.status === 'merged') || b.requested_at.localeCompare(a.requested_at));
      const amountOf = (r) => sumAmounts(gj.filter((j) => jobsOfReq[r.id].has(j.id)).flatMap((j) => j.job_lines));
      const live = invs.filter((r) => r.status !== 'merged');
      const total = (list) => list.reduce((s, r) => s + amountOf(r).net, 0);
      const pending = gj.filter((j) => !invoiced.has(j.id));
      const customers = [...new Set(gj.map((j) => j.customer))].join(', ');
      return `<section class="card" data-bl="${esc(bl)}">
        <div class="hd"><h2 class="grow">${esc(bl)} <span class="muted" style="font-size: 13px; font-weight: 400">· ${esc(customers)} · ${gj.length} Job</span></h2>
          <span>สุทธิรวม <b data-total="net">${fmtMoney(total(live))}</b></span>
          <span>ยังไม่ได้รับเงิน <b data-total="unpaid" style="color: var(--orange, #c2410c)">${fmtMoney(total(live.filter((r) => UNPAID.includes(r.status))))}</b></span>
          <span>รับเงินแล้ว <b data-total="paid">${fmtMoney(total(live.filter((r) => r.status === 'paid')))}</b></span></div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>เลขใบแจ้งหนี้</th><th>วันที่</th><th>สถานะ</th><th>Job</th>${PARTS.map(([, l]) => `<th class="num">${l}</th>`).join('')}</tr></thead>
          <tbody>${invs.length ? invs.map((r) => {
            const t = amountOf(r);
            const mine = gj.filter((j) => jobsOfReq[r.id].has(j.id));
            const label = requestLabel({ ...r, merged_into_no: reqById[r.merged_into]?.invoice_no || '' });
            return `<tr data-inv="${r.id}" class="${r.status === 'merged' ? 'merged' : ''}" style="${r.status === 'merged' ? 'opacity: .5' : ''}">
              <td><b>${esc(r.invoice_no || '—')}</b><div class="box">${esc(r.req_no)}</div></td>
              <td>${bkkDate(r.confirmed_at || r.numbered_at || r.requested_at)}</td>
              <td><span class="badge">${esc(label)}</span></td>
              <td><details><summary>${mine.length} Job</summary>${mine.map((j) => `<div style="margin-top: 4px"><b>${esc(j.job_no)}</b> ${esc(j.container_no || '')}
                ${[...j.job_lines].sort((a, b) => a.sort - b.sort).map((l) => `<div class="muted" style="font-size: 12px">${esc(l.revenue_type)} · ${fmtMoney(l.unit_price)} × ${l.unit} · VAT ${rateLabel(l.vat_rate)} · WHT ${rateLabel(l.wht_rate)}</div>`).join('')}</div>`).join('')}</details></td>
              ${PARTS.map(([k]) => `<td class="num">${fmtMoney(t[k])}</td>`).join('')}</tr>`;
          }).join('') : `<tr><td colspan="${4 + PARTS.length}" class="muted">ยังไม่มีใบแจ้งหนี้</td></tr>`}</tbody></table></div>
        ${pending.length ? `<div class="bd" data-pending><b>Job ที่ยังไม่มีใบแจ้งหนี้ (${pending.length})</b>
          ${pending.map((j) => `<div data-job="${j.id}" class="row" style="gap: 10px; margin-top: 4px"><b>${esc(j.job_no)}</b><span>${esc(j.container_no || 'งานบริการ')}</span>
            <span class="badge">${esc(STATUS_LABEL[j.status] || j.status)}</span><span class="muted">สุทธิ ${fmtMoney(sumAmounts(j.job_lines).net)}</span></div>`).join('')}</div>` : ''}
      </section>`;
    }).join('');
  }

  $('#f').addEventListener('submit', (e) => { e.preventDefault(); search($('#q').value); });
  $('#chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-try]');
    if (b) { $('#q').value = b.dataset.try; search(b.dataset.try); }
  });
  await chips();
  if (ctx.params?.q) { $('#q').value = ctx.params.q; await search(ctx.params.q); }
}
