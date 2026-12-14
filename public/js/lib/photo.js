// รูปหน้างาน: ย่อในเบราว์เซอร์ก่อนอัปโหลด (ด้านยาวไม่เกิน 1600px, JPEG) — bucket site-photos รับเฉพาะ image/jpeg ไม่เกิน 5 MB

export function fitSize(w, h, max = 1600) {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

export async function shrinkPhoto(file, max = 1600, quality = 0.8) {
  let img;
  try {
    img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('เปิดไฟล์รูปนี้ไม่ได้ · ใช้รูป JPG หรือ PNG');
  }
  const { w, h } = fitSize(img.width, img.height, max);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  img.close?.();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('ย่อรูปไม่สำเร็จ'))), 'image/jpeg', quality));
}
