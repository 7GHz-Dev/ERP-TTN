import { describe, it, expect } from 'vitest';
import { OFFICE_HEADERS, officeRows } from '../../public/js/lib/officeExcel.js';

const job = (over) => ({
  container_no: 'ABCU1000011', bl_no: 'OOLU2300001100', customer: 'KOLA SHIPPING', service_type: 'Import Cons',
  description: 'Used car', origin: 'LCH', destination: 'MSFZ', invoice_note: 'ค้างคืน 500/คืน', ...over,
});

describe('officeRows', () => {
  it('has 22 headers in the agreed order', () => {
    expect(OFFICE_HEADERS).toHaveLength(22);
    expect(OFFICE_HEADERS[0]).toBe('เลขชุด');
    expect(OFFICE_HEADERS[13]).toBe('ราคาต่อหน่วยก่อน VAT');
    expect(OFFICE_HEADERS[21]).toBe('หมายเหตุ');
  });

  it('writes one row per price line with all five amounts', () => {
    const rows = officeRows('SB202612050001', [{
      req_no: 'RQ261205001', credit_days: 7,
      jobs: [
        job({ job_no: 'TR26120001', lines: [{ revenue_type: 'ค่าขนส่ง', unit: 1, unit_price: 23000, vat_rate: 0, wht_rate: 1 }] }),
        job({ job_no: 'SV26120001', container_no: null, lines: [
          { revenue_type: 'ค่าบริการ', unit: 1, unit_price: 750, vat_rate: 7, wht_rate: 3 },
          { revenue_type: 'สำรองจ่ายแทน - Gate fee', unit: 1, unit_price: 230, vat_rate: 0, wht_rate: 0 },
        ] }),
      ],
    }]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual([
      'SB202612050001', 'RQ261205001', 'TR26120001', 'ABCU1000011', 'OOLU2300001100', 'KOLA SHIPPING', 'Import Cons',
      'Used car', 'LCH', 'MSFZ', 7, 'ค่าขนส่ง', 1, 23000, 0, 23000, 0, 23000, 1, 230, 22770, 'ค้างคืน 500/คืน',
    ]);
    expect(rows[1].slice(15, 21)).toEqual([750, 52.5, 802.5, 3, 22.5, 780]);
    expect(rows[2][3]).toBe('');
  });
});
