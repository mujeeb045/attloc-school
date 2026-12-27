import { expect, test } from '@playwright/test';
import { registerSchool } from './helpers.js';

test('a new school registers, finishes setup and gets the Pro trial', async ({ page }) => {
  await registerSchool(page, 'Riverside Convent');
  await page.click('text=school setup');
  await page.fill('#pincode', '500005');
  await page.click('text=Save and continue');
  await page.waitForSelector('#saturday');
  await page.selectOption('#saturday', '2nd_4th_off');
  await page.click('text=Save and continue');
  await expect(page.getByText('Which classes')).toBeVisible();
  await page.check('[aria-label="Offer Nursery"]');
  await page.check('[aria-label="Offer 1"]');
  await page.fill('[aria-label="Sections of 1"]', 'A, B');
  await page.click('text=Save and finish');
  await expect(page.getByText('Welcome')).toBeVisible();

  await page.goto('/settings/plan');
  await expect(page.getByText(/trial/i).first()).toBeVisible();

  await page.click('nav >> text=Help');
  await expect(page.getByText('How do I record a fee payment?')).toBeVisible();
  await expect(page.getByRole('link', { name: /WhatsApp/ })).toBeVisible();
});
