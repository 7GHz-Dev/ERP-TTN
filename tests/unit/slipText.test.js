import { describe, it, expect } from 'vitest';
import { parseSlipText } from '../../public/js/lib/slipText.js';

describe('slip OCR text', () => {
  it('extracts English transaction labels and Thai dates', () => {
    expect(parseSlipText('Transaction No. TRBS261215364286537\n15 ธ.ค. 2569\n5,000.00 บาท')).toEqual({
      txn: 'TRBS261215364286537', dates: ['2026-12-15'], amounts: [5000],
    });
  });
  it('preserves leading zeroes in a Thai transaction number', () => {
    expect(parseSlipText('เลขที่รายการ: 016351092108DTF04250\n1,540.50').txn).toBe('016351092108DTF04250');
  });
  it('does not infer a transaction number from an unlabeled amount', () => {
    expect(parseSlipText('5,000.00 บาท').txn).toBe('');
  });
});
