// ระดับย่อ / ขยายของ Drawer PDF (1 = พอดีความกว้าง)
export const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
export function stepZoom(z, dir) {
  if (dir > 0) return ZOOMS.find((v) => v > z + 1e-9) ?? ZOOMS.at(-1);
  return [...ZOOMS].reverse().find((v) => v < z - 1e-9) ?? ZOOMS[0];
}
