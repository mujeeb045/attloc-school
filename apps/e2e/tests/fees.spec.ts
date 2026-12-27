import { expect, test } from '@playwright/test';
import { addStudent, billFees, registerSchool, signInAgain, signInParent } from './helpers.js';

test('the office records a cash payment and prints the receipt', async ({ page }) => {
  await registerSchool(page);
  const ids = await addStudent(page);
  const { studentId } = ids;
  await billFees(page, ids, [{ name: 'Term 1 tuition', amountPaise: 1_200_000 }]);

  await page.goto(`/students/${studentId}`);
  await expect(page.getByText('₹12,000').first()).toBeVisible();
  await page.click('text=Record a payment');
  await page.fill('#pay-amount', '5000');
  await expect(page.getByText('Goes to:')).toBeVisible();
  await page.click('text=Save and print receipt');
  await expect(page.getByText('Fee receipt')).toBeVisible();
  await expect(page.getByText('Received from')).toBeVisible();
  await expect(page.getByText(/\/000001/).first()).toBeVisible();
});

test('a parent pays the school UPI ID and the office confirms it', async ({ page }) => {
  const admin = await registerSchool(page);
  const ids = await addStudent(page);
  const { studentId, mother } = ids;
  // New schools start on the Pro trial, so UPI is offered once the UPI ID is saved.
  await page.goto('/settings/plan');
  await page.fill('#upi-id', 'littleoaks@okaxis');
  await page.click('text=Save UPI ID');
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await billFees(page, ids, [
    { name: 'Term 3 tuition', amountPaise: 1_250_000 },
    { name: 'Exam fee', amountPaise: 150_000 },
  ]);

  await signInParent(page, mother);
  await page.goto(`/children/${studentId}/fees`);
  // No charges on UPI: the parent pays the fees only.
  await page.getByRole('button', { name: 'Pay ₹14,000 by UPI' }).click();
  await expect(page.getByAltText(/UPI QR code/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open my UPI app' })).toHaveAttribute(
    'href',
    /^upi:\/\/pay\?pa=littleoaks%40okaxis&.*am=14000\.00/,
  );
  await page.fill('#upi-ref', '4123 4567 8901');
  await page.click('text=I have paid');
  await expect(page.getByText('waiting for the school to check')).toBeVisible();

  await signInAgain(page, admin);
  await page.goto('/fees?tab=upi');
  await expect(page.getByText('412345678901')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm, it is in the bank' }).click();
  await expect(page.getByText('Nothing here.')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmed', exact: true }).click();
  await page.getByRole('link', { name: 'Receipt' }).click();
  await expect(page.getByText(/\/000001/).first()).toBeVisible();
});
