// วันหยุดบริษัท (ตาราง company_holidays · 2026122602): อ่านให้หน้า จัดการ พขร. / Transport plan และหน้าต่าง "ตั้งค่าวันหยุด"
// วันอาทิตย์หยุดเสมอ · ตั้งวันหยุดเพิ่มเป็นช่วงได้ · เปิดทำงานวันอาทิตย์เป็นรายวัน (กติกาใน lib/dates.js isHoliday)
import { sb, rpc } from './sb.js';
import { esc, el, toast, toastError, confirmDialog } from './ui.js';
import { addDays, fmtDate, holidayRanges, todayBkk } from './lib/dates.js';

const IN_PLAN = ['checked', 'sent'];
const dow = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'short' });
const label = (iso) => `${dow(iso)} ${fmtDate(iso)}`;

async function fetchRows() {
  const { data, error } = await sb.from('company_holidays').select('day, off, name').order('day', { ascending: false }).limit(1000);
  if (error) throw error;
  return data;
}
const toMap = (rows) => new Map(rows.map((r) => [r.day, r]));

// Map ของวันที่ต่างจากปกติ · อ่านไม่ได้ = แจ้งเตือนแล้วใช้กติกาวันอาทิตย์อย่างเดียว (หน้ายังใช้งานได้)
export async function loadHolidays() {
  try { return toMap(await fetchRows()); } catch (err) { toastError(err); return new Map(); }
}

// ใครตั้ง / ลบวันหยุด → เรียก fn · ช่องสัญญาณแยกจากของหน้า: ถ้าตารางนี้มีปัญหา การอัปเดตสดอื่นของหน้ายังทำงาน
export function watchHolidays(fn) {
  const ch = sb.channel(`company-holidays-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'company_holidays' }, fn).subscribe();
  return () => sb.removeChannel(ch);
}

export async function openHolidays({ canEdit, onSaved }) {
  const today = todayBkk();
  const dlg = el(`<dialog class="hol-dlg" aria-labelledby="hol-h">
    <div class="hol-head"><h2 id="hol-h">${canEdit ? 'ตั้งค่าวันหยุด' : 'วันหยุด'}</h2><button class="btn sm" type="button" data-close aria-label="ปิดหน้าต่าง">✕</button></div>
    <p class="muted">วันอาทิตย์เป็นวันหยุดทุกสัปดาห์อยู่แล้ว · วันหยุดตั้งสถานะ พขร. ไม่ได้ และแพลนไม่เสนอรถบริษัท (รถร่วมยังใช้ได้)</p>
    ${canEdit ? `<form novalidate>
      <div class="hol-dates"><label class="field">ตั้งแต่วันที่<input class="in" type="date" name="from" min="${today}"></label>
        <label class="field">ถึงวันที่<input class="in" type="date" name="to" min="${today}"></label></div>
      <label class="field">ชื่อวันหยุด<input class="in" name="title" maxlength="100" placeholder="เช่น วันขึ้นปีใหม่" autocomplete="off"></label>
      <p role="alert" hidden></p>
      <div class="row"><button class="btn primary" type="submit">เพิ่มวันหยุด</button>
        <button class="btn" type="button" data-work title="ใช้ช่อง ตั้งแต่วันที่">เปิดทำงานวันอาทิตย์นี้</button></div>
    </form>` : ''}
    <h3>วันหยุดที่ตั้งไว้</h3><ul class="hol-list"></ul></dialog>`);
  const form = dlg.querySelector('form');
  const alert = dlg.querySelector('[role="alert"]');
  const list = dlg.querySelector('.hol-list');
  const fail = (msg) => { alert.textContent = msg; alert.hidden = !msg; };
  let busy = false;

  async function paint() {
    const ranges = holidayRanges((await fetchRows()).filter((r) => r.day >= today));
    list.innerHTML = ranges.map((r) => {
      const when = r.from === r.to ? label(r.from) : `${label(r.from)} – ${label(r.to)}`;
      return `<li><div><b>${when}</b><span>${r.off ? esc(r.name) : 'เปิดทำงาน'}</span></div>
        ${canEdit ? `<button class="btn sm danger" type="button" data-remove="${r.from}" data-to="${r.to}" aria-label="ลบ ${when}">ลบ</button>` : ''}</li>`;
    }).join('') || '<li class="muted">ยังไม่ได้ตั้งวันหยุดเพิ่ม</li>';
  }

  // วันหยุดที่มีตู้ในแพลนอยู่แล้ว: ถามก่อน (ตู้และคนขับยังอยู่ตามเดิม)
  async function okWithPlan(from, to) {
    const { count, error } = await sb.from('jobs').select('id', { count: 'exact', head: true })
      .eq('kind', 'TR').in('status', IN_PLAN).gte('effective_date', from).lte('effective_date', to);
    if (error) throw error;
    return !count || confirmDialog(`ช่วงนี้มีตู้ในแพลน ${count} ตู้ · ตู้และคนขับที่จัดไว้ยังอยู่ตามเดิม ตั้งเป็นวันหยุดเลยไหม?`);
  }

  async function run(work, done) {
    if (busy) return;
    busy = true;
    if (alert) fail('');
    dlg.setAttribute('aria-busy', 'true');
    try {
      if (await work() === false) return;
      toast(done, 'ok');
      await paint();
      onSaved?.();
    } catch (err) {
      if (alert) fail(err.message); else toastError(err);
    } finally {
      busy = false;
      dlg.removeAttribute('aria-busy');
    }
  }

  form?.elements.from.addEventListener('change', () => {
    const { from, to } = form.elements;
    if (from.value && (!to.value || to.value < from.value)) to.value = from.value;
    to.min = from.value || today;
    to.max = from.value ? addDays(from.value, 30) : '';
  });
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const from = form.elements.from.value;
    const to = form.elements.to.value || from;
    const name = form.elements.title.value.trim();
    if (!from) return fail('กรุณาเลือกวันที่');
    if (!name) return fail('กรุณาใส่ชื่อวันหยุด');
    run(async () => {
      if (!await okWithPlan(from, to)) return false;
      await rpc('holiday_save', { p_from: from, p_to: to, p_name: name, p_off: true });
      form.reset();
    }, `ตั้งวันหยุด ${name} แล้ว`);
  });
  dlg.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (e.target === dlg || b?.hasAttribute('data-close')) return dlg.close();
    if (b?.hasAttribute('data-work')) {
      const from = form.elements.from.value;
      if (!from) return fail('เลือกวันอาทิตย์ที่ช่อง ตั้งแต่วันที่ ก่อน');
      return run(async () => {
        await rpc('holiday_save', { p_from: from, p_to: from, p_name: null, p_off: false });
        form.reset();
      }, `เปิดทำงาน ${label(from)} แล้ว`);
    }
    if (b?.dataset.remove) {
      if (!await confirmDialog(`${b.getAttribute('aria-label')}?`)) return;
      run(() => rpc('holiday_remove', { p_from: b.dataset.remove, p_to: b.dataset.to }).then(() => true), 'ลบแล้ว');
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  await paint();
}
