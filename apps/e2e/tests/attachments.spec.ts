import { expect, test } from '@playwright/test';
import { addStudent, registerSchool, signInParent } from './helpers.js';

const PDF = {
  name: 'trip-form.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4\n% e2e\n'),
};
const PNG = {
  name: 'van.png',
  mimeType: 'image/png',
  buffer: Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
      '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
    'hex',
  ),
};

test('a notice goes out with a PDF and the parent raises a concern with a photo', async ({
  page,
}) => {
  await registerSchool(page);
  const { mother } = await addStudent(page);

  await page.goto('/messages');
  await page.click('text=Write a notice');
  await page.fill('#n-title', 'School trip form');
  await page.fill('#n-body', 'Please sign the attached trip form and send it back by Friday.');
  await page.getByLabel('Attach a photo or PDF').setInputFiles(PDF);
  await expect(page.getByText('Attached: trip-form.pdf')).toBeVisible();
  await expect(page.getByText(/Goes to 1 person/)).toBeVisible();
  await page.click('text=Send notice');
  await expect(page.getByText('School trip form').first()).toBeVisible();

  await signInParent(page, mother);
  await page.goto('/notices');
  await page.getByRole('button', { name: 'School trip form' }).click();
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open attachment' }).click();
  await (await popup).close();

  await page.goto('/concerns');
  await page.click('text=Raise a concern');
  await page.fill('#pc-title', 'Van door does not close');
  await page.fill('#pc-desc', 'The van door does not close properly. Photo attached.');
  await page.getByLabel('Add a photo (optional)').setInputFiles(PNG);
  await expect(page.getByText('Attached: van.png')).toBeVisible();
  await page.click('text=Send to the school');
  await expect(page.getByRole('button', { name: 'Open the photo' })).toBeVisible();
});
