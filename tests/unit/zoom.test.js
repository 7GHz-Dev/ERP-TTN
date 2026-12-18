import { describe, it, expect } from 'vitest';
import { stepZoom, ZOOMS } from '../../public/js/lib/zoom.js';

describe('stepZoom (ย่อ / ขยาย Drawer PDF)', () => {
  it('moves to the next preset level', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.75);
  });
  it('snaps an in-between level to the nearest preset in that direction', () => {
    expect(stepZoom(1.1, 1)).toBe(1.25);
    expect(stepZoom(1.1, -1)).toBe(1);
  });
  it('stays within the smallest and largest level', () => {
    expect(stepZoom(ZOOMS[0], -1)).toBe(ZOOMS[0]);
    expect(stepZoom(ZOOMS.at(-1), 1)).toBe(ZOOMS.at(-1));
  });
});
