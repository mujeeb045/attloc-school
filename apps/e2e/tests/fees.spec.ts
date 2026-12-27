import { expect, test } from '@playwright/test';
import { addStudent, api, billFees, registerSchool, signInParent } from './helpers.js';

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

test('a parent pays online (test gateway) and gets a receipt', async ({ page }) => {
  await registerSchool(page);
  const ids = await addStudent(page);
  const { studentId, mother } = ids;
  await api(page, 'PUT', '/payment-settings', { onlineOn: true, feeBearer: 'parents_cards_only' });
  await billFees(page, ids, [
    { name: 'Term 3 tuition', amountPaise: 1_250_000 },
    { name: 'Exam fee', amountPaise: 150_000 },
  ]);

  await signInParent(page, mother);
  await page.goto(`/children/${studentId}/fees`);
  await expect(page.getByText('Pay online')).toBeVisible();
  // Cards carry the 2% + GST charge when the school passes it on; the school pays it on UPI.
  await page.selectOption('#pay-method', 'card');
  await expect(page.getByRole('button', { name: 'Pay ₹14,330.40' })).toBeVisible();
  await page.selectOption('#pay-method', 'upi');
  await page.getByRole('button', { name: 'Pay ₹14,000' }).click();
  await expect(page.getByText('Test payment')).toBeVisible();
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  await page.waitForURL(/receipts/);
  await expect(page.getByText(/\/000001/).first()).toBeVisible();
});
