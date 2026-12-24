// ลิงก์เช็คน้ำหนักจริงตามเลขท่าเรือ (รายการลิงก์ที่ผู้ใช้ส่งมา 24 ธ.ค. 69)
import { describe, it, expect } from 'vitest';
import { weightCheckLink } from '../../public/js/lib/terminalLinks.js';

const job = (pod, over = {}) => ({ pod, container_no: 'TSTU0000001', bl_no: 'TESTBL0001', ...over });

describe('weightCheckLink', () => {
  it('fills the container number where the site accepts it', () => {
    expect(weightCheckLink(job('A0'))).toMatchObject({ name: 'LCB1', prefilled: true, url: 'https://www.lcb1.com/en/main/quicksearch/container?containerNumber=TSTU0000001' });
    expect(weightCheckLink(job('B1')).name).toBe('LCB1');
    expect(weightCheckLink(job('B5'))).toMatchObject({ name: 'LCIT', url: 'https://www.lcit.com/searchContainer?cntr_no=TSTU0000001' });
    for (const pod of ['A1', 'A4', 'A5', 'C3', 'C4', 'C5', 'A4-A5', 'C3-C5']) expect(weightCheckLink(job(pod)).name).toBe('LCIT');
    expect(weightCheckLink(job('B4'))).toMatchObject({ name: 'TIPS', url: 'https://www.tips.co.th/Mvnt/B4/Cont?mvnt_b4cont=TSTU0000001' });
  });

  it('opens the search page and hands over the container number to paste', () => {
    for (const pod of ['A2', 'A3', 'C1C2', 'D1D2', ' c1c2 ']) {
      expect(weightCheckLink(job(pod))).toMatchObject({ name: 'Hutchison', prefilled: false, copy: 'TSTU0000001' });
    }
    expect(weightCheckLink(job('B2'))).toMatchObject({ prefilled: false, url: 'https://ct.shipmentlink.com/servlet/TDB1_CargoTracking.do' });
    expect(weightCheckLink(job('B3'))).toMatchObject({ name: 'ESCO', prefilled: false });
    expect(weightCheckLink(job('KERRY'))).toMatchObject({ name: 'KERRY', prefilled: false, copy: 'TSTU0000001' });
  });

  it('Siam Commercial searches by BL, using the BL in brackets when there is one', () => {
    expect(weightCheckLink(job('2853 (SiamCSP)', { bl_no: 'AMP0000001' }))).toMatchObject({
      name: 'SIAM COMMERCIAL', prefilled: true, by: 'bl', copy: 'AMP0000001',
      url: 'http://182.52.90.106:7543/track/index.php?container=&booking=&bl=AMP0000001',
    });
    expect(weightCheckLink(job('2809 (SiamCSP)', { bl_no: 'KG0000000-00000-0(AMP0000002B)' })).url).toMatch(/bl=AMP0000002B$/);
    expect(weightCheckLink(job('2853 (SiamCSP)', { bl_no: null }))).toMatchObject({ prefilled: false, url: 'http://182.52.90.106:7543' });
  });

  it('no link for an unknown or missing port', () => {
    expect(weightCheckLink(job('Z9'))).toBeNull();
    expect(weightCheckLink(job(null))).toBeNull();
    expect(weightCheckLink(job('2853 (OTHER)'))).toBeNull();
  });

  it('without a container number the search page still opens', () => {
    expect(weightCheckLink(job('A0', { container_no: '' }))).toMatchObject({ prefilled: false, url: 'https://www.lcb1.com' });
  });
});
