// การแจ้งเตือนสีแดง "ขอแก้สถานะ พขร." ที่หัวทุกหน้า — Senior Fleet / Fleet Manager / admin (ผู้ใช้กำหนด 14 ธ.ค. 69)
// Fleet Officer ขอแก้สถานะในวันที่ยืนยันให้ Senior แล้ว (หน้า จัดการ พขร.) → ปุ่มแดงที่หัวหน้า + pop-up เด้งเมื่อมีคำขอที่ยังไม่เคยเห็น
// บอก พขร. / วันที่ / สถานะเดิม → ใหม่ / หมายเหตุ / ผู้ขอ · อนุมัติ = สถานะเปลี่ยนทันที (driver_day_request_decide) · ไม่อนุมัติ = ไม่เปลี่ยน
// คนขับมีตู้ในแพลนแล้ว (สถานะเดิม มีงาน): อนุมัติ = เอาคนขับออกจากตู้ + แพลนวันนั้นกลับเป็นร่าง
// แยกจากกระดิ่ง ERP KOLA (js/kola-notices.js ใช้ร่วมกับ ERP-SHIPME) · "เห็นแล้ว" เก็บในเบราว์เซอร์ต่อผู้ใช้
import { sb, rpc } from './sb.js';
import { esc, toast, toastError } from './ui.js';
import { fmtDate } from './lib/dates.js';
import { unseen, changeText, offContainer, jobsFor, jobText } from './lib/driverRequests.js';

const hhmm = (ts) => new Date(ts).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
const dayOf = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

export function startDriverRequests(header, user) {
  const KEY = `ttn-driver-requests-seen:${user.id}`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dr-bell';
  btn.id = 'dr-bell';
  btn.hidden = true;
  header.querySelector('.who').before(btn);
  let list = [];
  let jobs = null;   // ตู้ในแพลนของคนขับ / วันรับตู้ที่ขอแก้ (null = โหลดไม่ได้ ไม่แสดง)
  let dlg = null;
  let busy = false;

  const seenIds = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
  const markSeen = () => {
    try { localStorage.setItem(KEY, JSON.stringify([...new Set([...list.map((r) => r.id), ...seenIds()])].slice(0, 300))); } catch { /* เก็บไม่ได้ = เด้งอีกครั้ง */ }
  };

  async function load() {
    const { data, error } = await sb.from('driver_day_requests').select('*, drivers(code, name)').eq('state', 'pending').order('at');
    if (error) return;
    list = data;
    jobs = list.length ? await jobsOf(list) : [];
    btn.hidden = !list.length;
    btn.innerHTML = `<span aria-hidden="true">!</span>ขอแก้สถานะ พขร. <b>${list.length}</b>`;
    btn.setAttribute('aria-label', `คำขอแก้สถานะ พขร. รออนุมัติ ${list.length} รายการ`);
    if (dlg && !list.length) dlg.close(); // ไม่มีคำขอเหลือ (อนุมัติครบ / คนอื่นตัดสินแล้ว) = ปิดเอง
    else if (dlg) renderList();
    else if (unseen(list, seenIds()).length) open();
  }

  async function jobsOf(reqs) {
    const { data: rows, error: err } = await sb.from('jobs').select('driver_id, effective_date, customer, service_type, plan_service_type, container_no')
      .eq('kind', 'TR').in('status', ['checked', 'sent'])
      .in('driver_id', [...new Set(reqs.map((r) => r.driver_id))]).in('effective_date', [...new Set(reqs.map((r) => r.day))])
      .order('container_no');
    return err ? null : rows;
  }

  function open() {
    dlg = document.createElement('dialog');
    dlg.className = 'dr-dlg';
    dlg.setAttribute('aria-labelledby', 'dr-h');
    document.body.append(dlg);
    dlg.addEventListener('close', () => { dlg.remove(); dlg = null; });
    dlg.addEventListener('click', onClick);
    renderList();
    dlg.showModal();
    markSeen();
  }

  function renderList() {
    dlg.innerHTML = `<div class="dr-hd"><h2 id="dr-h">คำขอแก้สถานะ พขร. · รออนุมัติ ${list.length}</h2>
        <button type="button" class="dr-x" data-close aria-label="ปิดหน้าต่างคำขอ">✕</button></div>
      <div class="dr-bd"><p class="dr-sub">Fleet Officer ขอแก้สถานะในวันที่ยืนยันให้ Senior แล้ว · อนุมัติแล้วสถานะเปลี่ยนทันที</p>
      ${list.length ? `<ul class="dr-list">${list.map((r) => `<li data-req="${r.id}">
          <div class="dr-who"><b>${esc(r.drivers?.code || '')} · ${esc((r.drivers?.name || '').trim())}</b><span>วันที่รับตู้ ${fmtDate(r.day)}</span></div>
          <div class="dr-chg">${esc(changeText(r))}</div>
          ${jobs ? (jobsFor(r, jobs).map((j) => `<div class="dr-job">${esc(jobText(j))}</div>`).join('') || '<div class="dr-job none">ยังไม่มีตู้ในแพลนวันนั้น</div>') : ''}
          ${r.note ? `<div class="dr-note">หมายเหตุ: ${esc(r.note)}</div>` : ''}
          ${offContainer(r) ? '<div class="dr-warn">คนขับมีตู้ในแพลนแล้ว · อนุมัติแล้วคนขับจะถูกเอาออกจากตู้ และแพลนวันนั้นกลับเป็นร่างให้จัดใหม่</div>' : ''}
          <div class="dr-by">ขอโดย ${esc(r.by_name || '–')} · ${fmtDate(dayOf(r.at))} ${hhmm(r.at)}</div>
          <div class="dr-act"><a class="btn sm" href="/fleet-data?date=${r.day}">ดูตาราง</a><span class="grow"></span>
            <button type="button" class="btn sm" data-reject="${r.id}">ไม่อนุมัติ</button>
            <button type="button" class="btn sm dr-ok" data-approve="${r.id}">อนุมัติ</button></div></li>`).join('')}</ul>`
        : '<p class="dr-empty">ไม่มีคำขอรออนุมัติแล้ว</p>'}</div>`;
  }

  async function onClick(e) {
    if (e.target.closest('[data-close]')) return dlg.close();
    const b = e.target.closest('[data-approve], [data-reject]');
    if (!b || busy) return;
    const approve = !!b.dataset.approve;
    const r = list.find((x) => x.id === (b.dataset.approve || b.dataset.reject));
    busy = true;
    for (const x of b.closest('li').querySelectorAll('button')) x.disabled = true;
    try {
      await rpc('driver_day_request_decide', { p_id: r.id, p_approve: approve });
      toast(`${approve ? 'อนุมัติ' : 'ไม่อนุมัติ'}แล้ว · ${r.drivers?.code || ''} ${fmtDate(r.day)} ${changeText(r)}${approve && offContainer(r) ? ' · เอาคนขับออกจากตู้แล้ว แพลนวันนั้นกลับเป็นร่าง' : ''}`, 'ok');
    } catch (err) { toastError(err); }
    busy = false;
    await load();
  }

  btn.addEventListener('click', () => (dlg ? dlg.close() : open()));
  let timer;
  const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 300); };
  sb.channel(`driver-requests-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_day_requests' }, refresh).subscribe();
  setInterval(load, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  load();
}
