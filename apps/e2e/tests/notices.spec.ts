import { expect, test } from '@playwright/test';
import { addStudent, api, registerSchool, signInParent } from './helpers.js';

test('a notice to the whole school reaches the parent', async ({ page }) => {
  await registerSchool(page);
  const { mother } = await addStudent(page);
  await api(page, 'POST', '/notices', {
    title: 'Sports day on Saturday',
    body: 'Children come in house colours by 8 am.',
    audience: 'school',
  });
  await signInParent(page, mother);
  await page.goto('/notices');
  await expect(page.getByText('Sports day on Saturday')).toBeVisible();
});
