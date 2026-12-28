import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

export const PIN = '482915';
const LOG = fileURLToPath(new URL('../.api.log', import.meta.url));
let seq = 0;

/** A fresh 10-digit mobile number for each person in a run. */
export const newMobile = (first: '6' | '7' | '8' | '9') =>
  first + String(Date.now() + seq++).slice(-9);

/** The last sign-in code the API sent to this number (development sender writes it to the log). */
export async function otp(mobile: string): Promise<string> {
  const tail = `******${mobile.slice(-4)}`;
  for (let i = 0; i < 50; i++) {
    const line = readFileSync(LOG, 'utf8')
      .split('\n')
      .filter((l) => l.includes(tail))
      .pop();
    if (line) return line.split(': ').pop()!.trim();
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`No code sent to ${tail}`);
}

/** Academic year that contains today (Indian schools: starts in April-June). */
export const currentStartYear = () => {
  const d = new Date();
  return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
};

/** Call the API as the signed-in browser user. */
export function api<T = unknown>(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const r = await fetch(`/api/v1${path}`, {
        method,
        credentials: 'include',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
      return (text ? JSON.parse(text) : null) as T;
    },
    { method, path, body },
  );
}

/** Register a new school from the web sign-up page; leaves the Admin signed in. */
export async function registerSchool(page: Page, name = 'Little Oaks School') {
  const mobile = newMobile('8');
  await page.goto('/register');
  await page.fill('#schoolName', name);
  await page.fill('#city', 'Hyderabad');
  await page.fill('#adminName', 'Principal Ayesha');
  await page.fill('#regMobile', mobile);
  await page.check('input[type=checkbox]');
  await page.click('text=Send code and create school');
  await page.waitForSelector('#otp');
  await page.fill('#otp', await otp(mobile));
  await page.click('text=Check code');
  await page.fill('#secret', PIN);
  await page.fill('#again', PIN);
  await page.click('text=Save and sign in');
  await expect(page.getByText('Welcome')).toBeVisible();
  return mobile;
}

/** A class 4-A in the current year with one student whose mother has her own login. */
export async function addStudent(page: Page, mother = newMobile('7')) {
  const year = await api<{ id: string }>(page, 'POST', '/academic-years', {
    startYear: currentStartYear(),
  });
  const classes = await api<{ id: string }[]>(page, 'POST', '/classes', { names: ['4'] });
  const section = await api<{ id: string }>(page, 'POST', '/sections', {
    academicYearId: year.id,
    classId: classes[0]!.id,
    name: 'A',
  });
  const student = await api<{ id: string }>(page, 'POST', '/students', {
    firstName: 'Ayaan',
    lastName: 'Khan',
    admittedOn: `${currentStartYear()}-06-01`,
    enrolment: { classId: classes[0]!.id, sectionId: section.id },
    guardians: [{ relation: 'mother', name: 'Sana Khan', mobile: mother }],
  });
  return { yearId: year.id, classId: classes[0]!.id, studentId: student.id, mother };
}

/** Bill class fees through the fee structure (one-time fees due in about three weeks). */
export async function billFees(
  page: Page,
  ids: { yearId: string; classId: string },
  fees: { name: string; amountPaise: number }[],
) {
  const soon = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const yearEnd = `${currentStartYear() + 1}-03-31`;
  const dueOn = soon < yearEnd ? soon : yearEnd;
  const items = [];
  const heads = await api<{ id: string; name: string }[]>(page, 'GET', '/fee-heads');
  for (const f of fees) {
    const head =
      heads.find((h) => h.name === f.name) ??
      (await api<{ id: string }>(page, 'POST', '/fee-heads', { name: f.name }));
    items.push({ feeHeadId: head.id, frequency: 'one_time', dueOn, amountPaise: f.amountPaise });
  }
  const s = await api<{ id: string }>(page, 'PUT', '/fee-structures', {
    academicYearId: ids.yearId,
    classId: ids.classId,
    items,
  });
  await api(page, 'POST', `/fee-structures/${s.id}/publish`);
}

/** Sign out, then sign the parent in for the first time on the web and agree to the notice. */
export async function signInParent(page: Page, mobile: string) {
  await page.click('text=Sign out');
  await page.waitForSelector('#mobile');
  await page.fill('#mobile', mobile);
  await page.click('button.primary');
  await page.waitForSelector('#otp');
  await page.fill('#otp', await otp(mobile));
  await page.click('text=Check code');
  await page.fill('#secret', PIN);
  await page.fill('#again', PIN);
  await page.click('text=Save and sign in');
  await expect(page.getByText('Before you start')).toBeVisible();
  await page.check('text=I am the parent or guardian');
  await page.click('button:has-text("I agree")');
  // "My children" is in the menu all along, so wait for the form to go: leaving sooner loses it.
  await expect(page.getByText('Before you start')).toBeHidden();
  await expect(page.getByText('My children')).toBeVisible();
}

/** Sign out, then sign someone who already has a PIN back in on this browser. */
export async function signInAgain(page: Page, mobile: string) {
  await page.click('text=Sign out');
  await page.waitForSelector('#mobile');
  await page.fill('#mobile', mobile);
  await page.click('button.primary');
  await page.waitForSelector('#secret');
  await page.fill('#secret', PIN);
  await page.click('button.primary');
  await page.waitForSelector('text=Sign out');
}
