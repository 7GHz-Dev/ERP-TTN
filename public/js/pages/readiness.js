// เช็คความพร้อม พขร. รถบริษัท (โหลดจาก plan.js: ปุ่ม "เช็คพขร. รถบริษัท" เปิดเป็นหน้าต่างทับหน้าแพลน (embedded) · ?view=check เปิดเป็นหน้าเต็ม)
// มุมมองไลอ้อน (planner): ติ๊กคนที่ว่างของวัน D → "ส่งให้สตางค์เช็ค" · มุมมองสตางค์ (readiness): พร้อม/ไม่พร้อม + หมายเหตุ + ว่างตั้งแต่ → "ส่งผลยืนยันให้ไลอ้อน"
// คนที่ "ไม่พร้อม" ในรอบล่าสุดของวัน D ถูกตัดออกจากรถว่างและรายชื่อคนขับในแพลนของวันนั้น
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError } from '../ui.js';
import { addDays, fmtDate, todayBkk } from '../lib/dates.js';
import { busyReason } from '../lib/freeTrucks.js';
import { platesOf } from '../lib/planText.js';
import { hasRole } from '../lib/roles.js';

const RESULT = { ready: ['พร้อม', 'ok'], not_ready: ['ไม่พร้อม', 'err'] };

// embedded = อยู่ในหน้าต่างของหน้าแพลน: ไม่มีปุ่มกลับ ไม่เปลี่ยนที่อยู่ของหน้า · คืน { destroy, dirty } ให้ผู้เปิดใช้ตอนปิด
export async function mount(root, { user, date, embedded = false }) {
  const isSenior = hasRole(user.role, 'planner', 'admin');
  const isFleet = hasRole(user.role, 'readiness', 'admin'); // Fleet Manager = ทั้งสองฝั่ง
  let view = isSenior ? 'senior' : 'fleet';
  let day = date;
  let drivers = [];
  let ctx = {};
  let round = null;
  const picked = new Set();
  const answers = new Map(); // driver_id -> {result, note, available_from}
  let dirty = false;

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 12px">
      <div class="t"><small>STEP ที่ 1 · ไลอ้อนเลือกคนที่ว่าง → สตางค์ตอบ พร้อม/ไม่พร้อม → ผลขึ้นหน้าแพลนทันที</small><h1>เช็คความพร้อม พขร. รถบริษัท</h1></div>
      ${embedded ? '' : '<a class="btn" id="back" href="/plan">‹ กลับ Transport plan</a>'}
    </div>
    <div class="row" style="gap: 8px; margin-bottom: 12px">
      <div class="field"><label for="rd-date">วันรับตู้</label><input class="in" type="date" id="rd-date"></div>
      <span class="grow"></span>
      <div class="tabs compact" role="tablist" aria-label="มุมมอง" ${isSenior && isFleet ? '' : 'hidden'}>
        <button type="button" role="tab" data-view="senior">มุมมองไลอ้อน</button>
        <button type="button" role="tab" data-view="fleet">มุมมองสตางค์</button>
      </div>
    </div>
    <div id="rd-body"></div>`;
  const $ = (s) => root.querySelector(s);

  async function load() {
    const from = addDays(day, -1);
    const to = addDays(day, 1);
    const [dv, near, pds, un, rr] = await Promise.all([
      sb.from('drivers').select('*, heads(plate, province, trailers(plate, province))').eq('kind', 'company').eq('employment', 'employed').eq('active', true).order('code'),
      sb.from('jobs').select('driver_id, effective_date').eq('kind', 'TR').in('status', ['checked', 'sent']).not('driver_id', 'is', null)
        .gte('effective_date', from).lte('effective_date', to),
      sb.from('plan_days').select('plan_date, status').gte('plan_date', from).lte('plan_date', to),
      sb.from('driver_unavailability').select('driver_id, date_from, date_to, reason').lte('date_from', day).gte('date_to', day),
      sb.from('readiness_rounds').select('*, readiness_items(*)').eq('plan_date', day).order('sent_at', { ascending: false }).limit(1),
    ]);
    const err = [dv, near, pds, un, rr].find((r) => r.error);
    if (err) return toastError(err.error);
    drivers = dv.data;
    const confirmed = new Set(pds.data.filter((p) => p.status === 'confirmed').map((p) => p.plan_date));
    ctx = { pickups: near.data.filter((x) => confirmed.has(x.effective_date)).map((x) => ({ driver_id: x.driver_id, date: x.effective_date })), unavailability: un.data };
    round = rr.data[0] || null;
    answers.clear();
    for (const i of round?.readiness_items || []) answers.set(i.driver_id, { result: i.result, note: i.note || '', available_from: i.available_from || '' });
    dirty = false;
    render();
  }

  const plate = platesOf; // หัวลาก + จังหวัด - หาง + จังหวัด
  // เหตุผลที่ไม่ว่างของวัน D (ไม่นับผลเช็คความพร้อม เพราะไลอ้อนส่งเช็คซ้ำได้)
  function busyText(d) {
    const why = busyReason(d.id, day, { ...ctx, notReady: [] });
    if (why === 'pickup') {
      const last = ctx.pickups.filter((p) => p.driver_id === d.id).map((p) => p.date).sort().pop();
      return `ไม่ว่าง · มีงานรับตู้ ${fmtDate(last).slice(0, 5)} · ว่าง ${fmtDate(addDays(last, 2)).slice(0, 5)}`;
    }
    if (why === 'unavailable') {
      const u = ctx.unavailability.find((x) => x.driver_id === d.id);
      return `ไม่ว่าง · ${u.reason} · ว่าง ${fmtDate(addDays(u.date_to, 1)).slice(0, 5)}`;
    }
    return '';
  }

  function resultCell(a) {
    if (!a?.result) return '<span class="badge">รอคำตอบ</span>';
    const [t, k] = RESULT[a.result];
    return `<span class="badge ${k}">${t}</span>${a.note ? ` <span>${esc(a.note)}</span>` : ''}${a.available_from ? ` <span class="muted">ว่างตั้งแต่ ${fmtDate(a.available_from)}</span>` : ''}`;
  }

  function render() {
    $('#rd-date').value = day;
    if (!embedded) $('#back').href = `/plan?date=${day}`;
    for (const b of root.querySelectorAll('[data-view]')) b.setAttribute('aria-selected', String(b.dataset.view === view));
    const when = round ? new Date(round.sent_at).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' }) : '';
    const roundInfo = round
      ? `รอบล่าสุดส่งเมื่อ ${when} · ${round.readiness_items.length} คน · ${round.replied_at ? '<span class="badge ok">สตางค์ส่งผลแล้ว</span>' : '<span class="badge warn">รอสตางค์ตอบ</span>'}`
      : 'ยังไม่ได้ส่งรายชื่อสำหรับวันนี้';
    const body = $('#rd-body');
    if (view === 'senior') {
      const inRound = new Map((round?.readiness_items || []).map((i) => [i.driver_id, i]));
      body.innerHTML = `<section class="card"><div class="hd"><h2 class="grow">รถบริษัท · วันรับตู้ ${fmtDate(day)}</h2>
          <span class="muted" style="font-size: 12px">${roundInfo}</span></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>เลือก</th><th>พขร.</th><th>ทะเบียน</th><th>เบอร์โทร</th><th>สถานะวันนี้</th><th>ผลเช็คล่าสุด</th></tr></thead>
        <tbody>${drivers.map((d) => {
          const busy = busyText(d);
          return `<tr data-item="${d.id}"${busy ? ' style="opacity: .55"' : ''}>
            <td><input type="checkbox" data-pick="${d.id}" aria-label="เลือก ${esc(d.code)}"${busy ? ' disabled' : ''}${picked.has(d.id) ? ' checked' : ''}></td>
            <td><b>${esc(d.code)}</b> ${esc(d.name)}</td><td>${esc(plate(d))}</td><td>${esc(d.phone || '')}</td>
            <td>${busy ? `<span class="badge warn">${esc(busy)}</span>` : '<span class="badge ok">ว่าง</span>'}</td>
            <td>${inRound.has(d.id) ? resultCell(answers.get(d.id)) : '<span class="muted">–</span>'}</td></tr>`;
        }).join('')}</tbody></table></div>
        <div class="bd row" style="gap: 8px">
          <button class="btn sm" type="button" id="pick-free">เลือกทุกคนที่ว่าง</button><span class="grow"></span>
          <button class="btn orange" type="button" id="send"${picked.size ? '' : ' disabled'}>ส่งให้สตางค์เช็ค (${picked.size})</button>
        </div></section>`;
      return;
    }
    const items = round?.readiness_items || [];
    const byId = Object.fromEntries(drivers.map((d) => [d.id, d]));
    body.innerHTML = `<section class="card"><div class="hd"><h2 class="grow">รายชื่อที่ไลอ้อนส่งมาเช็ค · วันรับตู้ ${fmtDate(day)}</h2>
        <span class="muted" style="font-size: 12px">${roundInfo}</span></div>
      <div class="bd" style="display: flex; flex-direction: column; gap: 8px">${items.length ? items.map((i) => {
        const d = byId[i.driver_id] || { code: '', name: 'ไม่พบข้อมูลคนขับ' };
        const a = answers.get(i.driver_id) || {};
        return `<div data-item="${i.driver_id}" class="row" style="gap: 8px; border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px">
          <div style="min-width: 220px"><b>${esc(d.code)}</b> ${esc(d.name)}<div class="muted" style="font-size: 12px">${esc(plate(d))} · ${esc(d.phone || '')}</div></div>
          <button type="button" class="btn sm${a.result === 'ready' ? ' primary' : ''}" data-res="ready" aria-pressed="${a.result === 'ready'}"${isFleet ? '' : ' disabled'}>พร้อม</button>
          <button type="button" class="btn sm${a.result === 'not_ready' ? ' danger' : ''}" data-res="not_ready" aria-pressed="${a.result === 'not_ready'}"${isFleet ? '' : ' disabled'}>ไม่พร้อม</button>
          <input class="in grow" data-f="note" aria-label="หมายเหตุ" placeholder="หมายเหตุ" value="${esc(a.note || '')}"${isFleet ? '' : ' disabled'}>
          <label class="row" style="gap: 4px; font-size: 12px"><span>ว่างตั้งแต่</span>
            <input class="in" type="date" data-f="available_from" aria-label="ว่างตั้งแต่" value="${esc(a.available_from || '')}"${isFleet ? '' : ' disabled'}></label>
        </div>`;
      }).join('') : '<span class="muted">ยังไม่มีรายชื่อที่ต้องเช็คสำหรับวันนี้</span>'}</div>
      ${items.length && isFleet ? '<div class="bd row"><span class="grow"></span><button class="btn orange" type="button" id="reply">ส่งผลยืนยันให้ไลอ้อน</button></div>' : ''}
    </section>`;
  }

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'rd-date' && t.value) {
      day = t.value;
      picked.clear();
      if (!embedded) history.replaceState(null, '', `/plan?view=check&date=${day}`);
      return load();
    }
    if (t.dataset.pick) {
      t.checked ? picked.add(t.dataset.pick) : picked.delete(t.dataset.pick);
      const b = $('#send');
      b.disabled = !picked.size;
      b.textContent = `ส่งให้สตางค์เช็ค (${picked.size})`;
    }
  });
  root.addEventListener('input', (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    const id = e.target.closest('[data-item]').dataset.item;
    answers.set(id, { ...(answers.get(id) || {}), [f]: e.target.value });
    dirty = true;
  });

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.view) { view = t.dataset.view; return render(); }
    if (t.dataset.res) {
      const id = t.closest('[data-item]').dataset.item;
      answers.set(id, { ...(answers.get(id) || {}), result: t.dataset.res });
      dirty = true;
      const box = t.closest('[data-item]');
      for (const b of box.querySelectorAll('[data-res]')) {
        const on = b.dataset.res === t.dataset.res;
        b.setAttribute('aria-pressed', String(on));
        b.classList.toggle('primary', on && b.dataset.res === 'ready');
        b.classList.toggle('danger', on && b.dataset.res === 'not_ready');
      }
      return;
    }
    if (t.id === 'pick-free') {
      for (const d of drivers) if (!busyText(d)) picked.add(d.id);
      return render();
    }
    if (t.id === 'send') {
      t.disabled = true;
      try {
        await rpc('readiness_send', { p_date: day, p_driver_ids: [...picked] });
        toast(`ส่งรายชื่อ ${picked.size} คนให้สตางค์เช็คแล้ว`, 'ok');
        picked.clear();
        await load();
      } catch (err) { toastError(err); t.disabled = false; }
      return;
    }
    if (t.id === 'reply') {
      const list = [...answers.entries()].filter(([, a]) => a.result).map(([driver_id, a]) => ({ driver_id, ...a }));
      if (!list.length) return toastError(new Error('ยังไม่ได้ตอบ พร้อม/ไม่พร้อม'));
      const missing = (round?.readiness_items.length || 0) - list.length;
      t.disabled = true;
      try {
        await rpc('readiness_answer', { p_round: round.id, p_answers: list });
        toast(`ส่งผลยืนยันให้ไลอ้อนแล้ว${missing > 0 ? ` · ยังไม่ได้ตอบ ${missing} คน` : ''}`, 'ok');
        await load();
      } catch (err) { toastError(err); t.disabled = false; }
    }
  });

  let timer;
  const channel = sb.channel('readiness-page')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'readiness_rounds' }, () => refresh())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'readiness_items' }, () => refresh())
    .subscribe();
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!(view === 'fleet' && dirty)) load(); }, 300);
  }

  if (!day) day = todayBkk();
  await load();
  return {
    destroy() { clearTimeout(timer); sb.removeChannel(channel); },
    dirty: () => picked.size > 0 || dirty,
  };
}
