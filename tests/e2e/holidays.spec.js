import { test, expect } from '@playwright/test';
import { loginAs, cleanup } from './fixtures.js';

// ตั้งค่าวันหยุดที่ จัดการ พขร. (ผู้ใช้กำหนด 26 ธ.ค. 69): วันที่ตั้งทำงานเหมือนวันอาทิตย์ · เปิดทำงานวันอาทิตย์เป็นรายวันได้
const TUE = '2099-08-04';
const WED = '2099-08-05';
const SUN = '2099-08-09';
test.afterAll(cleanup);

const send = (page, day) => page.locator(`[data-send="${day}"]`);
const cells = (page, day) => page.locator(`#g-rows td[data-day="${day}"] button`);

test('Fleet Officer sets a holiday range: the grid locks those days, the plan says วันหยุด, and removing it brings the days back', async ({ page }) => {
  await loginAs(page, 'readiness');
  await page.goto(`/fleet-data?date=${TUE}`);
  await expect(send(page, TUE)).toBeVisible();
  await page.getByRole('button', { name: 'ตั้งค่าวันหยุด' }).click();
  const dlg = page.getByRole('dialog', { name: 'ตั้งค่าวันหยุด' });
  await dlg.getByLabel('ตั้งแต่วันที่').fill(TUE);
  await expect(dlg.getByLabel('ถึงวันที่')).toHaveValue(TUE);
  await dlg.getByLabel('ถึงวันที่').fill(WED);
  await dlg.getByRole('button', { name: 'เพิ่มวันหยุด' }).click();
  await expect(dlg.getByRole('alert')).toHaveText('กรุณาใส่ชื่อวันหยุด');
  await dlg.getByLabel('ชื่อวันหยุด').fill('TEST หยุดยาว');
  await dlg.getByRole('button', { name: 'เพิ่มวันหยุด' }).click();
  const item = dlg.locator('li', { hasText: 'TEST หยุดยาว' });
  await expect(item).toContainText('04/08/2099');
  await expect(item).toContainText('05/08/2099');
  await page.screenshot({ path: 'test-results/holidays-dialog.png' });
  await dlg.getByRole('button', { name: 'ปิดหน้าต่าง' }).click();

  for (const day of [TUE, WED]) {
    await expect(send(page, day)).toHaveCount(0);
    await expect(cells(page, day).first()).toHaveText('วันหยุด');
  }
  await expect(send(page, '2099-08-06')).toBeVisible();
  await cells(page, TUE).first().click();
  await expect(page.locator('#ds-pop')).toContainText('TEST หยุดยาวเป็นวันหยุด ตั้งสถานะไม่ได้');
  await page.keyboard.press('Escape');
  await page.screenshot({ path: 'test-results/holidays-grid.png' });

  await page.goto(`/plan?date=${TUE}`);
  await expect(page.locator(`[data-chip="${WED}"]`)).toContainText('วันหยุด');
  await expect(page.locator('[data-chip="2099-08-06"]')).toContainText('รอ Officer');

  await page.goto(`/fleet-data?date=${TUE}`);
  await page.getByRole('button', { name: 'ตั้งค่าวันหยุด' }).click();
  page.once('dialog', (d) => d.accept());
  await item.getByRole('button', { name: /^ลบ/ }).click();
  await expect(item).toHaveCount(0);
  await dlg.getByRole('button', { name: 'ปิดหน้าต่าง' }).click();
  await expect(send(page, TUE)).toBeVisible();
});

test('one Sunday can be opened for work; a weekday cannot', async ({ page }) => {
  await loginAs(page, 'planner');
  await page.goto(`/fleet-data?date=${TUE}`);
  await expect(cells(page, SUN).first()).toHaveText('วันหยุด');
  await page.getByRole('button', { name: 'ตั้งค่าวันหยุด' }).click();
  const dlg = page.getByRole('dialog', { name: 'ตั้งค่าวันหยุด' });
  await dlg.getByLabel('ตั้งแต่วันที่').fill(WED);
  await dlg.getByRole('button', { name: 'เปิดทำงานวันอาทิตย์นี้' }).click();
  await expect(dlg.getByRole('alert')).toHaveText('เปิดทำงานได้เฉพาะวันอาทิตย์');
  await dlg.getByLabel('ตั้งแต่วันที่').fill(SUN);
  await dlg.getByRole('button', { name: 'เปิดทำงานวันอาทิตย์นี้' }).click();
  await expect(dlg.locator('li', { hasText: '09/08/2099' })).toContainText('เปิดทำงาน');
  await dlg.getByRole('button', { name: 'ปิดหน้าต่าง' }).click();
  await expect(send(page, SUN)).toBeVisible();
});

test('account sees the list but cannot change it', async ({ page }) => {
  await loginAs(page, 'account');
  await page.goto(`/fleet-data?date=${TUE}`);
  await page.getByRole('button', { name: 'ดูวันหยุด' }).click();
  const dlg = page.getByRole('dialog', { name: 'วันหยุด' });
  await expect(dlg).toContainText('วันอาทิตย์เป็นวันหยุดทุกสัปดาห์');
  await expect(dlg.getByRole('button', { name: /เพิ่มวันหยุด|เปิดทำงาน|^ลบ/ })).toHaveCount(0);
});
