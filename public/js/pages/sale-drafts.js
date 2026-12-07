// Sale แท็บ 2: Draft ใบแจ้งหนี้ · 1 Job = 1 ร่าง · ราคาตั้งต้นจากรูปแบบรายได้ · ตรวจแล้ว → รอรวมชุด
// เลือกหลายงาน (กรองวันที่ Effective · เลือกทั้งหมดที่แสดง) → ดูใบแจ้งหนี้ฉบับร่างในลิ้นชักด้านขวา → ส่งบัญชี + Fleet ทีเดียว
import { sb, rpc } from '../sb.js';
import { esc, toast, toastError, fmtMoney, confirmDialog } from '../ui.js';
import { lineAmounts, sumAmounts, num } from '../lib/money.js';
import { matchProfile, profileWhyNot } from '../lib/profileMatch.js';
import { fmtDate } from '../lib/dates.js';
import { rateText, inEffectiveRange } from '../lib/invoiceDraft.js';
import { openInvoicePreview } from '../invoicePreview.js';

const PARTS = [['excl', 'ก่อน VAT'], ['vat', 'VAT'], ['incl', 'รวม VAT'], ['wht', 'หัก ณ ที่จ่าย'], ['net', 'ยอดสุทธิ']];
const CREDITS = [0, 7, 15, 30, 45, 60];

export async function mount(root, ctx) {
  const canEdit = ctx.canEdit;
  const types = (ctx.lookups.revenue_type || []).filter((x) => x.active);
  let drafts = [];
  let profiles = [];
  let cur = null; // { job, lines, credit, note, dirty }
  let search = '';
  let chip = '';
  let effFrom = '';
  let effTo = '';
  const picked = new Set();

  root.innerHTML = `
    <div class="page-head" style="margin-bottom: 16px">
      <div class="t"><small>1 Job No. = 1 ตู้ = 1 ร่างใบแจ้งหนี้ · กด "ตรวจแล้ว" จะย้ายไปรอรวมชุดส่งบัญชี</small>
        <h1>สร้าง Draft ใบแจ้งหนี้ (Invoice)</h1></div>
      <button class="btn" type="button" id="to-request">ไปแท็บรวมชุดส่งบัญชี ›</button>
    </div>
    <div style="display: grid; grid-template-columns: minmax(280px, 360px) minmax(0, 1fr); gap: 16px; align-items: start">
      <section class="card">
        <div class="hd" style="flex-direction: column; align-items: stretch">
          <input class="in" id="search" type="search" placeholder="ค้นหา Job No. / เลขตู้ / BL" aria-label="ค้นหา Draft">
          <div class="filters" id="chips" role="group" aria-label="Description"></div>
          <div class="field"><span>วันที่ Effective (วันรับตู้)</span>
            <div style="display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 6px; align-items: center">
              <input type="date" id="eff-from" aria-label="วันที่ Effective ตั้งแต่"><span>–</span><input type="date" id="eff-to" aria-label="วันที่ Effective ถึง">
            </div></div>
          <label class="row" style="gap: 6px; font-size: 13px" ${canEdit ? '' : 'hidden'}><input type="checkbox" id="all" aria-label="เลือกทั้งหมดที่แสดง"> เลือกทั้งหมดที่แสดง <span class="muted" id="shown"></span></label>
        </div>
        <div id="list" style="max-height: 70vh; overflow: auto"></div>
        <div class="bd" style="display: flex; flex-direction: column; gap: 8px" ${canEdit ? '' : 'hidden'}>
          <button class="btn orange" type="button" id="preview" disabled style="width: 100%; justify-content: center">ดูใบแจ้งหนี้ฉบับร่าง · ส่งทีเดียว (0)</button>
          <button class="btn" type="button" id="bulk" disabled style="width: 100%; justify-content: center">ตรวจแล้ว · ย้ายไปรวมชุด (0)</button>
        </div>
      </section>
      <section class="card" id="editor"><div class="bd muted">เลือกงานทางซ้าย</div></section>
    </div>`;
  const $ = (s) => root.querySelector(s);

  async function loadAll() {
    const [d, p] = await Promise.all([
      sb.from('jobs').select('*, job_lines(*)').eq('desk', ctx.desk).eq('status', 'draft').order('job_no'),
      sb.from('revenue_profiles').select('*, revenue_profile_lines(*)').eq('status', 'active'),
    ]);
    if (d.error || p.error) return toastError(d.error || p.error);
    drafts = d.data;
    profiles = p.data;
    for (const id of [...picked]) if (!drafts.some((j) => j.id === id)) picked.delete(id);
    renderList();
  }

  // งานที่แสดงตามตัวกรอง (Description · ค้นหา · วันที่ Effective)
  function visible() {
    const q = search.trim().toLowerCase();
    return drafts.filter((j) => (!chip || j.description === chip) && inEffectiveRange(j, effFrom, effTo)
      && (!q || [j.job_no, j.container_no, j.bl_no].some((v) => String(v || '').toLowerCase().includes(q))));
  }

  // เปลี่ยนตัวกรอง: งานที่เลือกไว้แต่ไม่แสดงแล้วถูกเอาออก — ที่ส่งคือที่เห็นบนจอเท่านั้น
  function refilter() {
    const ids = new Set(visible().map((j) => j.id));
    for (const id of [...picked]) if (!ids.has(id)) picked.delete(id);
    renderList();
  }

  function renderList() {
    const descs = [...new Set(drafts.map((j) => j.description).filter(Boolean))];
    $('#chips').innerHTML = ['', ...descs].map((d) => `<button type="button" data-chip="${esc(d)}" aria-pressed="${d === chip}">${esc(d || 'ทั้งหมด')}</button>`).join('');
    const show = visible();
    $('#list').innerHTML = show.length ? show.map((j) => {
      const t = sumAmounts(j.job_lines);
      const m = matchProfile(j, profiles);
      return `<div class="row" style="padding: 10px 14px; border-bottom: 1px solid var(--line-soft); gap: 8px; flex-wrap: nowrap; ${cur?.job.id === j.id ? 'background: #EFF6FF' : ''}">
        ${canEdit ? `<input type="checkbox" data-pick="${j.id}" ${picked.has(j.id) ? 'checked' : ''} aria-label="เลือก ${esc(j.job_no)}">` : ''}
        <button type="button" data-open="${j.id}" style="all: unset; cursor: pointer; flex: 1; display: flex; flex-direction: column; gap: 2px">
          <span class="jobno">${esc(j.job_no)} <span class="box">${esc(j.container_no || '')}</span></span>
          <span class="box">${esc(j.customer || '')} · ${esc(j.description || '')} · BL ${esc(j.bl_no || '')}</span>
          <span class="box">รับตู้ ${fmtDate(j.effective_date) || '–'} · ${j.job_lines.length ? `สุทธิ ${fmtMoney(t.net)} · VAT ${rateText(j.job_lines, 'vat_rate')} · WHT ${rateText(j.job_lines, 'wht_rate')}` : 'ยังไม่มีราคา'}</span>
          <span class="box"><span class="badge ${m ? 'ok' : 'warn'}">${m ? 'มีรูปแบบรายได้' : 'ไม่มีรูปแบบ'}</span></span>
        </button></div>`;
    }).join('') : '<div class="bd muted">ไม่มี Draft</div>';
    const bulk = $('#bulk');
    bulk.textContent = `ตรวจแล้ว · ย้ายไปรวมชุด (${picked.size})`;
    bulk.disabled = !picked.size;
    const preview = $('#preview');
    preview.textContent = `ดูใบแจ้งหนี้ฉบับร่าง · ส่งทีเดียว (${picked.size})`;
    preview.disabled = !picked.size;
    $('#all').checked = show.length > 0 && show.every((j) => picked.has(j.id));
    $('#shown').textContent = `(${show.length})`;
  }

  async function open(id) {
    if (cur?.dirty && !window.confirm('ยังไม่ได้บันทึกการแก้ไข ทิ้งการแก้ไขนี้?')) return;
    let job = drafts.find((j) => j.id === id);
    if (!job) {
      const { data } = await sb.from('jobs').select('*, job_lines(*)').eq('id', id).maybeSingle();
      if (!data) return toastError(new Error('ไม่พบงาน'));
      job = data;
    }
    // เปิดครั้งแรกยังไม่มีราคา → ใส่ราคาตามรูปแบบรายได้ที่ตรง (หรือราคาตั้งต้น)
    if (canEdit && job.status === 'draft' && !job.job_lines.length) {
      try {
        await rpc('job_apply_profile', { p_job: job.id, p_profile: matchProfile(job, profiles)?.id ?? null });
        const { data } = await sb.from('jobs').select('*, job_lines(*)').eq('id', id).single();
        job = data;
        const i = drafts.findIndex((j) => j.id === id);
        if (i >= 0) drafts[i] = job;
      } catch (e) { toastError(e); }
    }
    cur = {
      job, dirty: false, credit: job.credit_days ?? 30, note: job.invoice_note || '',
      lines: [...job.job_lines].sort((a, b) => a.sort - b.sort).map((l) => ({ ...l })),
    };
    renderList();
    renderEditor();
  }

  function renderEditor() {
    const { job } = cur;
    const ro = !canEdit || job.status !== 'draft';
    const dis = ro ? ' disabled' : '';
    const m = matchProfile(job, profiles);
    const nearest = !m && profiles.map((p) => ({ p, why: profileWhyNot(job, p) })).sort((a, b) => a.why.length - b.why.length)[0];
    const credits = CREDITS.includes(num(cur.credit)) ? CREDITS : [...CREDITS, num(cur.credit)].sort((a, b) => a - b);
    $('#editor').innerHTML = `
      <div class="hd"><h2 class="grow">${esc(job.job_no)} · ${esc(job.container_no || 'งานบริการ')}</h2>
        <span class="muted" style="font-size: 13px">${esc(job.customer || '')} · BL ${esc(job.bl_no || '')} · ${esc(job.origin || '')}→${esc(job.destination || '')} · ${esc(job.service_type || '')} · ${esc(job.description || '')} · รับตู้ ${fmtDate(job.effective_date)}</span></div>
      <div class="bd" style="display: flex; flex-direction: column; gap: 14px">
        ${m ? `<div class="banner ok row">ราคาตั้งต้นจากรูปแบบรายได้: <b>${esc(m.name)}</b>${m.quote_ref ? ` · ${esc(m.quote_ref)}` : ''}
              <span class="grow"></span><button class="btn sm" type="button" id="reset"${dis}>รีเซ็ตตาม Profile</button></div>`
          : `<div class="banner warn row">ไม่มีรูปแบบรายได้ที่ตรงกับงานนี้ · ใช้ราคาตั้งต้น แก้ได้ตามจริง
              ${nearest ? `<span class="muted">(ใกล้สุด: ${esc(nearest.p.name)} · ต่างที่ ${esc(nearest.why.join(', '))})</span>` : ''}
              <span class="grow"></span><button class="btn sm" type="button" id="reset"${dis}>รีเซ็ตเป็นราคาตั้งต้น</button></div>`}
        <div class="row">
          <div class="field"><label for="d-credit">Credit Term</label>
            <select id="d-credit" class="in"${dis}>${credits.map((c) => `<option value="${c}"${c === num(cur.credit) ? ' selected' : ''}>${c} วัน</option>`).join('')}</select></div>
        </div>
        <div class="tbl-wrap"><table class="tbl" style="min-width: 980px">
          <thead><tr><th>Revenue Type</th><th class="num">Unit</th><th class="num">Unit Price (ก่อน VAT)</th><th>VAT</th><th>WHT</th>
            <th class="num">ก่อน VAT</th><th class="num">VAT</th><th class="num">รวม VAT</th><th class="num">WHT</th><th class="num">สุทธิ</th><th></th></tr></thead>
          <tbody id="lines"></tbody>
        </table></div>
        <div><button class="btn" type="button" id="add"${dis}>+ เพิ่มรายการ</button></div>
        <div class="field"><label for="d-note">หมายเหตุในใบแจ้งหนี้</label><textarea id="d-note" rows="3"${dis}>${esc(cur.note)}</textarea></div>
        <div id="totals" class="parts" style="display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px"></div>
        <div class="row" ${ro ? 'hidden' : ''}>
          <span class="grow muted" id="dirty" style="font-size: 12px"></span>
          <button class="btn" type="button" id="save">บันทึกร่าง</button>
          <button class="btn primary" type="button" id="check">ตรวจแล้ว</button>
        </div>
      </div>`;
    renderLines();
    const ed = $('#editor');
    ed.querySelector('#d-credit').addEventListener('change', (e) => { cur.credit = num(e.target.value); markDirty(); });
    ed.querySelector('#d-note').addEventListener('input', (e) => { cur.note = e.target.value; markDirty(); });
    ed.querySelector('#add').addEventListener('click', () => {
      cur.lines.push({ revenue_type: types[0]?.label || '', unit: 1, unit_price: 0, vat_rate: 0, wht_rate: 0 });
      markDirty();
      renderLines();
    });
    ed.querySelector('#reset').addEventListener('click', async () => {
      if (!window.confirm('ล้างรายการราคาแล้วใส่ใหม่ตามรูปแบบรายได้?')) return;
      try {
        await rpc('job_apply_profile', { p_job: job.id, p_profile: m?.id ?? null });
        cur.dirty = false;
        await loadAll();
        await open(job.id);
        toast('รีเซ็ตแล้ว', 'ok');
      } catch (e) { toastError(e); }
    });
    ed.querySelector('#save')?.addEventListener('click', () => save().then((ok) => ok && toast(`บันทึกร่าง ${job.job_no} แล้ว`, 'ok')));
    ed.querySelector('#check')?.addEventListener('click', async () => {
      if (!(await save())) return;
      try {
        await rpc('job_check', { p_ids: [job.id] });
        toast(`ตรวจแล้ว ${job.job_no} · รอรวมชุดส่งบัญชี`, 'ok');
        cur = null;
        $('#editor').innerHTML = '<div class="bd muted">เลือกงานทางซ้าย</div>';
        await loadAll();
        ctx.refreshCounts();
        if (drafts[0]) open(drafts[0].id);
      } catch (e) { toastError(e); }
    });
  }

  function markDirty() {
    cur.dirty = true;
    const d = $('#dirty');
    if (d) d.textContent = 'มีการแก้ไขที่ยังไม่บันทึก';
  }

  function renderLines() {
    const ro = !canEdit || cur.job.status !== 'draft';
    const dis = ro ? ' disabled' : '';
    const sel = (vals, cur_, label) => `<select class="in" aria-label="${label}"${dis} data-f="${label === 'VAT' ? 'vat_rate' : 'wht_rate'}">${vals.map((v) => `<option value="${v}"${num(cur_) === v ? ' selected' : ''}>${v}%</option>`).join('')}</select>`;
    $('#lines').innerHTML = cur.lines.map((l, i) => {
      const a = lineAmounts(l);
      const typeOpts = [...new Set([l.revenue_type, ...types.map((t) => t.label)])].filter(Boolean)
        .map((t) => `<option${t === l.revenue_type ? ' selected' : ''}>${esc(t)}</option>`).join('');
      return `<tr data-line="${i}">
        <td><select class="in" aria-label="Revenue Type" data-f="revenue_type"${dis}>${typeOpts}</select></td>
        <td class="num"><input class="in" style="width: 70px; text-align: right" aria-label="Unit" data-f="unit" inputmode="decimal" value="${esc(l.unit)}"${dis}></td>
        <td class="num"><input class="in" style="width: 120px; text-align: right" aria-label="Unit Price" data-f="unit_price" inputmode="decimal" value="${esc(l.unit_price)}"${dis}></td>
        <td>${sel([0, 7], l.vat_rate, 'VAT')}</td><td>${sel([0, 1, 3, 5], l.wht_rate, 'WHT')}</td>
        ${['excl', 'vat', 'incl', 'wht', 'net'].map((k) => `<td class="num" data-amt="${k}">${fmtMoney(a[k])}</td>`).join('')}
        <td><button class="btn sm danger" type="button" data-del aria-label="ลบรายการ ${i + 1}"${dis}>×</button></td></tr>`;
    }).join('') || '<tr><td colspan="11" class="muted">ยังไม่มีรายการ</td></tr>';
    renderTotals();
  }

  function renderTotals() {
    const t = sumAmounts(cur.lines);
    $('#totals').innerHTML = PARTS.map(([k, l]) => `<div class="card" style="padding: 8px 10px; ${k === 'net' ? 'background: #ECFDF5' : ''}">
      <div class="muted" style="font-size: 11px">${l}</div><div data-part="${k}" style="font-weight: 700; font-variant-numeric: tabular-nums">${fmtMoney(t[k])}</div></div>`).join('');
  }

  root.addEventListener('input', (e) => {
    const f = e.target.dataset.f;
    const tr = e.target.closest('tr[data-line]');
    if (!f || !tr || !cur) return;
    const l = cur.lines[Number(tr.dataset.line)];
    l[f] = f === 'revenue_type' ? e.target.value : e.target.value;
    const a = lineAmounts(l);
    for (const k of Object.keys(a)) tr.querySelector(`[data-amt="${k}"]`).textContent = fmtMoney(a[k]);
    markDirty();
    renderTotals();
  });
  root.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT' && e.target.closest('tr[data-line]')) e.target.dispatchEvent(new Event('input', { bubbles: true })); });

  root.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del && cur) {
      cur.lines.splice(Number(del.closest('tr').dataset.line), 1);
      markDirty();
      renderLines();
      return;
    }
    const o = e.target.closest('[data-open]');
    if (o) return open(o.dataset.open);
    const c = e.target.closest('[data-chip]');
    if (c) { chip = c.dataset.chip; refilter(); }
  });
  $('#list').addEventListener('change', (e) => {
    const p = e.target.dataset.pick;
    if (!p) return;
    if (e.target.checked) picked.add(p); else picked.delete(p);
    renderList();
  });
  $('#search').addEventListener('input', (e) => { search = e.target.value; refilter(); });
  $('#eff-from').addEventListener('change', (e) => { effFrom = e.target.value; refilter(); });
  $('#eff-to').addEventListener('change', (e) => { effTo = e.target.value; refilter(); });
  $('#all').addEventListener('change', (e) => {
    for (const j of visible()) (e.target.checked ? picked.add(j.id) : picked.delete(j.id));
    renderList();
  });
  $('#to-request').addEventListener('click', () => ctx.go('request'));

  async function save() {
    const { job } = cur;
    if (!cur.lines.length) { toastError(new Error('ต้องมีรายการราคาอย่างน้อย 1 รายการ')); return false; }
    try {
      const del = await sb.from('job_lines').delete().eq('job_id', job.id);
      if (del.error) throw del.error;
      const ins = await sb.from('job_lines').insert(cur.lines.map((l, i) => ({
        job_id: job.id, sort: i + 1, revenue_type: l.revenue_type, unit: num(l.unit), unit_price: num(l.unit_price),
        vat_rate: num(l.vat_rate), wht_rate: num(l.wht_rate),
      })));
      if (ins.error) throw ins.error;
      await rpc('job_update', { p_id: job.id, p: { credit_days: num(cur.credit), invoice_note: cur.note.trim() } });
      cur.dirty = false;
      await loadAll();
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  }

  $('#bulk').addEventListener('click', async () => {
    const ids = [...picked];
    try {
      for (const id of ids) {
        const j = drafts.find((x) => x.id === id);
        if (j && !j.job_lines.length) await rpc('job_apply_profile', { p_job: id, p_profile: matchProfile(j, profiles)?.id ?? null });
      }
      await rpc('job_check', { p_ids: ids });
      toast(`ตรวจแล้ว ${ids.length} งาน · รอรวมชุดส่งบัญชี`, 'ok');
      picked.clear();
      if (cur && ids.includes(cur.job.id)) { cur = null; $('#editor').innerHTML = '<div class="bd muted">เลือกงานทางซ้าย</div>'; }
      await loadAll();
      ctx.refreshCounts();
    } catch (e) { toastError(e); await loadAll(); }
  });

  // งานที่เลือก → ใบแจ้งหนี้ฉบับร่าง 1 ใบในลิ้นชักด้านขวา → ส่งทีเดียว (ตรวจแล้ว + ขอรวมเป็น 1 ใบ · ส่งบัญชี + Fleet)
  $('#preview').addEventListener('click', async () => {
    if (cur?.dirty) return toastError(new Error('มีการแก้ไขที่ยังไม่บันทึก · กด "บันทึกร่าง" ก่อนแล้วค่อยส่ง'));
    const ids = [...picked];
    const btn = $('#preview');
    btn.disabled = true;
    try {
      // งานที่ยังไม่มีราคา → ใส่ราคาตามรูปแบบรายได้ก่อน ให้ฉบับร่างตรงกับที่จะส่ง
      let applied = false;
      for (const id of ids) {
        const j = drafts.find((x) => x.id === id);
        if (j && !j.job_lines.length) { await rpc('job_apply_profile', { p_job: id, p_profile: matchProfile(j, profiles)?.id ?? null }); applied = true; }
      }
      if (applied) await loadAll();
      const list = drafts.filter((j) => picked.has(j.id));
      if (!list.length) return;
      const customers = [...new Set(list.map((j) => j.customer || ''))];
      const credits = [...new Set(list.map((j) => j.credit_days).filter((c) => c != null))];
      const notes = [];
      if (customers.length > 1) notes.push(`รวมเป็นใบเดียวได้เฉพาะงานของลูกค้ารายเดียวกัน · ที่เลือกมี ${customers.length} ราย: ${customers.join(', ')}`);
      if (credits.length > 1) notes.push(`Credit Term ใน Job ไม่ตรงกัน (${credits.map((c) => `${c} วัน`).join(', ')}) · ใบนี้ใช้ตามที่เลือกด้านล่าง`);
      const sendIds = list.map((j) => j.id);
      await openInvoicePreview({
        jobs: list, customer: customers.join(', '), creditDays: credits[0] ?? 30, creditOptions: CREDITS,
        seller: ctx.user.display_name || ctx.user.username, notes,
        send: {
          disabled: customers.length !== 1,
          label: (n) => `ตรวจแล้ว · ขอรวมเป็น 1 ใบ · ส่งบัญชี + Fleet (${n})`,
          run: async (credit) => {
            const tr = list.filter((j) => j.kind === 'TR').length;
            if (!(await confirmDialog(`ส่ง ${sendIds.length} Job เป็นใบแจ้งหนี้ 1 ใบให้บัญชีตรวจ${tr ? ` และส่งงาน TR ${tr} ตู้ให้ Fleet ขอรถ` : ''}?`))) return false;
            await rpc('job_check', { p_ids: sendIds });
            try {
              const r = await rpc('request_invoice', { p_job_ids: sendIds, p_child_ids: [], p_credit_days: credit });
              toast(`ส่งคำขอ ${r.req_no} ให้บัญชีแล้ว (${sendIds.length} Job)${tr ? ' · งาน TR ขึ้นแพลน Fleet แล้ว' : ''}`, 'ok');
            } catch (e) {
              // ตรวจแล้วสำเร็จแต่ส่งคำขอไม่ผ่าน: งานไปรออยู่ที่แท็บ 3 ไม่หาย
              toastError(new Error(`ตรวจแล้ว ${sendIds.length} งาน แต่ส่งคำขอไม่สำเร็จ: ${e.message} · งานรออยู่ที่แท็บ 3 รวมชุดส่งบัญชี`));
            }
            picked.clear();
            if (cur && sendIds.includes(cur.job.id)) { cur = null; $('#editor').innerHTML = '<div class="bd muted">เลือกงานทางซ้าย</div>'; }
            await loadAll();
            ctx.refreshCounts();
            return true;
          },
        },
      });
    } catch (e) { toastError(e); await loadAll(); } finally { btn.disabled = !picked.size; }
  });

  await loadAll();
  const start = ctx.params.job || drafts[0]?.id;
  if (start) await open(start);
}
