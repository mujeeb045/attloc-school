import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, runDueRollovers, yearRollover } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let oldYear: string;
let newYear: string;
let c1: string;
let c2: string;
const ids: Record<string, string> = {};

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

beforeAll(async () => {
  h = await startHarness();
  [admin, accountant] = (await seedSchool(h.platform, [['admin'], ['accountant']])).members as [
    Auth,
    Auth,
  ];
  oldYear = (await call(admin, 'POST', '/academic-years', { startYear: 2025 })).json().id;
  newYear = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
  [c1, c2] = (await call(admin, 'POST', '/classes', { names: ['1', '2'] }))
    .json()
    .map((c: { id: string }) => c.id);
  const sec = async (year: string, cls: string) =>
    (
      await call(admin, 'POST', '/sections', { academicYearId: year, classId: cls, name: 'A' })
    ).json().id;
  const old1A = await sec(oldYear, c1);
  const old2A = await sec(oldYear, c2);
  await sec(newYear, c2);
  let mobile = 9877700000;
  const add = async (name: string, enrolment: object) => {
    mobile += 1;
    const res = await call(admin, 'POST', '/students', {
      firstName: name,
      enrolment,
      guardians: [{ relation: 'father', name: 'Parent', mobile: String(mobile) }],
    });
    ids[name] = res.json().id;
  };
  await add('Asha', { classId: c1, sectionId: old1A });
  await add('Bilal', { classId: c2, sectionId: old2A });
  await add('Chitra', { classId: c1, sectionId: old1A });
  await add('Dev', { classId: c1, sectionId: old1A });
  await add('Esha', { academicYearId: newYear, classId: c1 });
});

afterAll(async () => {
  await h.close();
});

describe('year rollover (FR-SET-06)', () => {
  it('proposes moving each class up one, the top class leaving', async () => {
    const res = await call(admin, 'GET', '/rollover');
    expect(res.statusCode).toBe(200);
    const o = res.json();
    expect(o).toMatchObject({
      fromYear: { label: '2025-26' },
      toYearId: newYear,
      rollover: null,
      joiningNextYear: 1,
    });
    expect(o.classes).toEqual([
      expect.objectContaining({ name: '1', students: 3, proposedTo: c2, newSections: [] }),
      expect.objectContaining({ name: '2', students: 1, proposedTo: null, newSections: ['A'] }),
    ]);
    expect((await call(accountant, 'GET', '/rollover')).statusCode).toBe(403);
  });

  it('runs at once when the new year has begun: promotes, repeats, leaves, starts joiners', async () => {
    await call(admin, 'PUT', '/rollover', {
      toYearId: newYear,
      classMap: { [c1]: c2, [c2]: null },
      repeat: [ids.Chitra],
      leave: [ids.Dev],
    });
    const res = await call(admin, 'POST', '/rollover/confirm', {});
    expect(res.statusCode).toBe(200);
    expect(res.json().rollover).toMatchObject({ status: 'started', canUndo: true });

    const place = async (name: string) =>
      (await call(admin, 'GET', `/students/${ids[name]}`)).json();
    expect((await place('Asha')).enrolment).toMatchObject({
      className: '2',
      sectionName: 'A',
      yearLabel: '2026-27',
    });
    expect((await place('Chitra')).enrolment).toMatchObject({
      className: '1',
      sectionName: null,
      yearLabel: '2026-27',
    });
    expect(await place('Bilal')).toMatchObject({
      status: 'left',
      leftReason: 'Completed the final class',
    });
    expect(await place('Dev')).toMatchObject({ status: 'left', leftOn: '2026-03-31' });
    expect((await place('Esha')).enrolment).toMatchObject({
      status: 'active',
      yearLabel: '2026-27',
    });

    const years = (await call(admin, 'GET', '/academic-years')).json();
    expect(years.find((y: { id: string }) => y.id === newYear)).toMatchObject({ isCurrent: true });
  });

  it('undoes everything within 7 days', async () => {
    const res = await call(admin, 'POST', '/rollover/undo', {});
    expect(res.statusCode).toBe(200);
    const place = async (name: string) =>
      (await call(admin, 'GET', `/students/${ids[name]}`)).json();
    expect((await place('Asha')).enrolment).toMatchObject({
      className: '1',
      yearLabel: '2025-26',
      status: 'active',
    });
    expect(await place('Bilal')).toMatchObject({ status: 'active', leftOn: null });
    expect((await place('Esha')).enrolment).toMatchObject({ status: 'joining' });
    const years = (await call(admin, 'GET', '/academic-years')).json();
    expect(years.find((y: { id: string }) => y.id === oldYear)).toMatchObject({ isCurrent: true });
    // It can be planned again.
    const again = await call(admin, 'PUT', '/rollover', {
      toYearId: newYear,
      classMap: { [c1]: c2, [c2]: null },
    });
    expect(again.json().rollover).toMatchObject({ status: 'draft' });
  });

  it('runs a confirmed rollover on its start date from the scheduled job', async () => {
    await call(admin, 'PUT', '/rollover', {
      toYearId: newYear,
      classMap: { [c1]: c2, [c2]: null },
    });
    // Pretend the new year starts in the future, so confirming only schedules it.
    const [r] = await h.platform
      .select()
      .from(yearRollover)
      .where(eq(yearRollover.status, 'draft'));
    await h.platform
      .update(yearRollover)
      .set({ startsOn: '2099-04-01' })
      .where(eq(yearRollover.id, r!.id));
    const confirmed = await call(admin, 'POST', '/rollover/confirm', {});
    expect(confirmed.json().rollover.status).toBe('scheduled');
    expect(await runDueRollovers(h.platform, () => undefined)).toBe(0);

    await h.platform
      .update(yearRollover)
      .set({ startsOn: '2026-04-01' })
      .where(eq(yearRollover.id, r!.id));
    expect(await runDueRollovers(h.platform, () => undefined)).toBe(1);
    const o = (await call(admin, 'GET', '/rollover')).json();
    expect(o.rollover).toMatchObject({ status: 'started', canUndo: true });
  });

  it("copies this year's sections into the next year, skipping ones that exist", async () => {
    const y3 = (await call(admin, 'POST', '/academic-years', { startYear: 2027 })).json().id;
    await call(admin, 'POST', '/sections', { academicYearId: newYear, classId: c1, name: 'B' });
    const res = await call(admin, 'POST', '/rollover/copy-sections', { toYearId: y3 });
    expect(res.statusCode).toBe(200);
    expect(res.json().copied).toBe(2);
    const again = await call(admin, 'POST', '/rollover/copy-sections', { toYearId: y3 });
    expect(again.json().copied).toBe(0);
    expect(
      (await call(accountant, 'POST', '/rollover/copy-sections', { toYearId: y3 })).statusCode,
    ).toBe(403);
  });
});
