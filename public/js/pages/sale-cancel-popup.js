// หน้า Sale: ป๊อปอัปแจ้งเมื่อ Fleet กด "ยกเลิกแพลน" ที่ Transport plan ตามคำขอของ ERP KOLA แล้ว (jobs.plan_cancel = 'fleet_done')
// ลำดับบังคับ: KOLA ขอยกเลิก → Fleet ยกเลิกที่ Transport plan ก่อน (plan_cancel_fleet) → Sale กดรับทราบ = ยกเลิกงานสมบูรณ์ (plan_cancel_confirm)
// "ไว้ทีหลัง" ปิดไว้จนกว่าจะมีงานใหม่ที่ Fleet ยกเลิก หรือเปิดหน้าใหม่ · งานยังรอรับทราบอยู่ที่แท็บ 2
import { sb, rpc } from '../sb.js';
import { esc, el, toast, toastError } from '../ui.js';
import { fmtDate } from '../lib/dates.js';
import { shipperOf } from '../lib/jobs.js';

export function watchPlanCancel({ desk, onChange }) {
  const later = new Set();   // งานที่กด "ไว้ทีหลัง" แล้วในการเปิดหน้านี้ครั้งนี้
  let list = [];
  let back = null;
  let busy = false;
  let timer = 0;
  let first = true;

  async function check() {
    if (busy) return;
    const { data, error } = await sb.from('jobs').select('id, job_no, container_no, bl_no, customer, effective_date, source_data')
      .eq('desk', desk).eq('plan_cancel', 'fleet_done').order('effective_date').order('job_no');
    if (error || busy) return;
    const changed = data.map((j) => j.id).join() !== list.map((j) => j.id).join();
    list = data;
    if (changed && !first) onChange?.();
    first = false;
    if (list.some((j) => !later.has(j.id))) show();
    else hide();
  }

  function show() {
    const fresh = !back;
    if (fresh) {
      back = el('<div class="pc-back"><section class="pc-modal" role="dialog" aria-modal="true" aria-labelledby="pc-h" aria-describedby="pc-d"></section></div>');
      back.addEventListener('click', onClick);
      back.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !busy) putOff(); });
      document.body.append(back);
    }
    back.firstElementChild.innerHTML = `
      <header><h2 id="pc-h" class="grow">Fleet ยกเลิกแพลนแล้ว · รอ Sale รับทราบ</h2><span class="badge err">${list.length} ตู้</span></header>
      <div class="body">
        <p id="pc-d">ERP KOLA ขอยกเลิกแพลนของตู้เหล่านี้ และ Fleet กดยกเลิกที่ Transport plan แล้ว (ปลดคนขับแล้ว)
          · กด <b>รับทราบ</b> เพื่อยกเลิกงานฝั่ง Sale ให้สมบูรณ์</p>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>Job No.</th><th>Container No.</th><th>BL</th><th>วันรับตู้</th><th>Shipper</th></tr></thead>
          <tbody>${list.map((j) => `<tr><td>${esc(j.job_no)}</td><td><b>${esc(j.container_no || '–')}</b></td><td>${esc(j.bl_no || '–')}</td>
            <td>${fmtDate(j.effective_date) || '–'}</td><td>${esc(shipperOf(j) || j.customer || '–')}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <footer>
        <span class="grow muted">ไว้ทีหลังได้ · งานรอรับทราบอยู่ที่แท็บ 2 Draft ใบแจ้งหนี้</span>
        <button class="btn" type="button" data-later>ไว้ทีหลัง</button>
        <button class="btn primary" type="button" data-ack>รับทราบ · ยกเลิกงาน (${list.length})</button>
      </footer>`;
    if (fresh) back.querySelector('[data-ack]').focus();
  }

  function hide() {
    back?.remove();
    back = null;
  }

  function putOff() {
    for (const j of list) later.add(j.id);
    hide();
  }

  async function onClick(e) {
    if (e.target.closest('[data-later]')) return putOff();
    const ack = e.target.closest('[data-ack]');
    if (!ack || busy) return;
    busy = true;
    for (const b of back.querySelectorAll('button')) b.disabled = true;
    ack.textContent = 'กำลังยกเลิกงาน…';
    const done = [];
    const failed = [];
    for (const j of list) {
      try { await rpc('plan_cancel_confirm', { p_id: j.id }); done.push(j); } catch (err) { failed.push(`${j.job_no}: ${err.message}`); }
    }
    busy = false;
    hide();
    if (done.length) toast(`รับทราบแล้ว · ยกเลิกงาน ${done.length} ตู้ (${done.slice(0, 5).map((j) => j.job_no).join(', ')}${done.length > 5 ? ' …' : ''})`, 'ok');
    if (failed.length) toastError(new Error(failed.join(' · ')));
    await check();
  }

  // Fleet กดยกเลิกแพลน / Sale คนอื่นรับทราบไปแล้ว → ตรวจใหม่ทันที
  const ch = sb.channel(`sale-plan-cancel-${Math.random()}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'jobs', filter: `desk=eq.${desk}` }, () => {
      clearTimeout(timer);
      timer = setTimeout(check, 400);
    })
    .subscribe();
  const onVisible = () => { if (!document.hidden) check(); };
  document.addEventListener('visibilitychange', onVisible);
  check();
  return () => { sb.removeChannel(ch); document.removeEventListener('visibilitychange', onVisible); hide(); };
}
