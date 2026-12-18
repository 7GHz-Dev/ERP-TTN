import { describe, it, expect } from 'vitest';
import { ocrConfigured, readImage, multipart, MAX_BYTES } from '../../api/_driveOcr.js';

// /api/slip-ocr: อ่านสลิปด้วย Google Drive OCR แบบเดียวกับ SHIPME (v2/src/lib/drive-ocr.ts)
describe('Drive OCR helpers', () => {
  it('needs all three Google OAuth values', () => {
    expect(ocrConfigured({})).toBe(false);
    expect(ocrConfigured({ GOOGLE_OAUTH_CLIENT_ID: 'a', GOOGLE_OAUTH_CLIENT_SECRET: 'b' })).toBe(false);
    expect(ocrConfigured({ GOOGLE_OAUTH_CLIENT_ID: 'a', GOOGLE_OAUTH_CLIENT_SECRET: 'b', GOOGLE_OAUTH_REFRESH_TOKEN: 'c' })).toBe(true);
  });

  it('accepts a JPEG / PNG / WEBP / PDF data URL and returns its bytes', () => {
    const r = readImage(`data:image/jpeg;base64,${Buffer.from('abc').toString('base64')}`);
    expect(r.contentType).toBe('image/jpeg');
    expect(r.bytes.toString()).toBe('abc');
    expect(readImage(`data:application/pdf;base64,${Buffer.from('x').toString('base64')}`).contentType).toBe('application/pdf');
  });

  it('refuses other types, empty data and files over the limit', () => {
    expect(() => readImage('data:text/html;base64,PGh0bWw+')).toThrow('ไฟล์สลิปต้องเป็น JPG, PNG, WEBP หรือ PDF');
    expect(() => readImage('')).toThrow('ไม่มีไฟล์สลิป');
    const big = Buffer.alloc(MAX_BYTES + 1).toString('base64');
    expect(() => readImage(`data:image/png;base64,${big}`)).toThrow('ไฟล์สลิปใหญ่เกิน 4 MB');
  });

  it('builds one multipart/related request: metadata first, then the file', () => {
    const { boundary, body } = multipart({ name: 'slip' }, Buffer.from('IMG'), 'image/png');
    const text = body.toString();
    expect(text.startsWith(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{"name":"slip"}`)).toBe(true);
    expect(text).toContain('Content-Type: image/png\r\n\r\nIMG');
    expect(text.endsWith(`--${boundary}--`)).toBe(true);
  });
});
