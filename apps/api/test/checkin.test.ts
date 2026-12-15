import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  academicYear,
  attendanceChange,
  checkinDisplay,
  checkinEvent,
  eq,
  staffAttendance,
  staffMember,
} from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { qrText, windowOf } from '../src/modules/attendance/checkin.js';
import { pinToday } from '../src/modules/fees/util.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let teacher: Auth;
let other: Auth;
let token: string;
let displayId: string;
let yearId: string;
const staff: Record<string, string> = {};

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

const TODAY = '2027-01-12';

function phone() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey,
  };
}
const signed = (text: string, staffId: string, key: KeyObject) =>
  sign('sha256', Buffer.from(`${text}|${staffId}`), key).toString('base64');

async function screenText() {
  const res = await h.app.inject({
    method: 'GET',
    url: '/v1/checkin/display/code',
    headers: { 'x-display-token': token },
  });
  return res.json().text as string;
}

beforeAll(async () => {
  pinToday(TODAY);
  h = await startHarness();
  [admin, teacher, other] = (await seedSchool(h.platform, [['admin'], ['teacher'], ['teacher']]))
    .members as [Auth, Auth, Auth];
  for (const [n, a] of [
    ['admin', admin],
    ['teacher', teacher],
    ['other', other],
  ] as const) {
    const [s] = await h.platform
      .insert(staffMember)
      .values({ schoolId: admin.schoolId, name: n, membershipId: a.membershipId, userId: a.userId })
      .returning();
    staff[n] = s!.id;
  }
  yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
});

afterAll(async () => {
  pinToday(null);
  await h.close();
});

describe('QR staff check-in (FR-ATT-09)', () => {
  let device: { id: string; publicKey: string; privateKey: KeyObject };

  it('sets up an office screen that shows a code changing every 30 seconds', async () => {
    const res = await call(admin, 'POST', '/checkin/displays', { name: 'Office tablet' });
    expect(res.statusCode).toBe(201);
    token = res.json().token;
    displayId = res.json().id;
    expect((await call(teacher, 'POST', '/checkin/displays', { name: 'x' })).statusCode).toBe(403);
    const code = await h.app.inject({
      method: 'GET',
      url: '/v1/checkin/display/code',
      headers: { 'x-display-token': token },
    });
    expect(code.statusCode).toBe(200);
    expect(code.json()).toMatchObject({ displayName: 'Office tablet' });
    expect(code.json().svg).toContain('<svg');
    expect(code.json().changesInMs).toBeLessThanOrEqual(30_000);
    const wrong = await h.app.inject({
      method: 'GET',
      url: '/v1/checkin/display/code',
      headers: { 'x-display-token': `${token.slice(0, -2)}xx` },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it('accepts scans only from a phone an Admin approved', async () => {
    const p = phone();
    const reg = await call(teacher, 'POST', '/checkin/devices', {
      publicKey: p.publicKey,
      deviceName: 'Redmi Note',
    });
    expect(reg.json().status).toBe('pending_approval');
    device = { id: reg.json().id, ...p };
    const text = await screenText();
    const early = await call(teacher, 'POST', '/checkin/scan', {
      text,
      deviceId: device.id,
      signature: signed(text, staff.teacher!, device.privateKey),
    });
    expect(early.json().error).toBe('wrong_phone');
    const list = (await call(admin, 'GET', '/checkin/devices?status=pending_approval')).json();
    expect(list.devices).toEqual([
      expect.objectContaining({ staffName: 'teacher', deviceName: 'Redmi Note' }),
    ]);
    expect(
      (await call(admin, 'POST', `/checkin/devices/${device.id}/decide`, { approve: true })).json()
        .status,
    ).toBe('approved');
  });

  it('checks in on time, refuses a double tap, then checks out', async () => {
    await h.platform
      .update(academicYear)
      .set({ staffStartTime: '23:59:00' })
      .where(eq(academicYear.id, yearId));
    const text = await screenText();
    const scan = (t: string) =>
      call(teacher, 'POST', '/checkin/scan', {
        text: t,
        deviceId: device.id,
        signature: signed(t, staff.teacher!, device.privateKey),
      });
    const first = await scan(text);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ kind: 'in', record: { status: 'present', source: 'qr' } });
    expect((await scan(await screenText())).json().error).toBe('already_in');

    await h.platform
      .update(staffAttendance)
      .set({ inAt: new Date(Date.now() - 3_600_000) })
      .where(eq(staffAttendance.staffMemberId, staff.teacher!));
    const out = await scan(await screenText());
    expect(out.json().kind).toBe('out');
    expect((await scan(await screenText())).json().error).toBe('already_out');
  });

  it('refuses old codes, forged codes, other phones and unsigned scans, and logs them', async () => {
    const p = phone();
    const reg = (await call(other, 'POST', '/checkin/devices', { publicKey: p.publicKey })).json();
    await call(admin, 'POST', `/checkin/devices/${reg.id}/decide`, { approve: true });
    const [d] = await h.platform
      .select()
      .from(checkinDisplay)
      .where(eq(checkinDisplay.id, displayId));
    const old = qrText(d!.qrSecret, displayId, windowOf(Date.now()) - 4);
    const tryScan = (text: string, deviceId: string, key: KeyObject, staffId = staff.other!) =>
      call(other, 'POST', '/checkin/scan', {
        text,
        deviceId,
        signature: signed(text, staffId, key),
      });

    expect((await tryScan(old, reg.id, p.privateKey)).json().error).toBe('expired_code');
    const forged = qrText('not-the-secret', displayId, windowOf(Date.now()));
    expect((await tryScan(forged, reg.id, p.privateKey)).json().error).toBe('bad_code');
    const text = await screenText();
    // The teacher's phone cannot check in someone else.
    expect((await tryScan(text, device.id, device.privateKey)).json().error).toBe('wrong_phone');
    // Signed by a key that is not this phone's.
    expect((await tryScan(text, reg.id, phone().privateKey)).json().error).toBe('not_verified');

    await h.platform
      .update(academicYear)
      .set({ staffStartTime: '00:00:00', lateAfterMinutes: 0 })
      .where(eq(academicYear.id, yearId));
    const ok = (await tryScan(await screenText(), reg.id, p.privateKey)).json();
    expect(ok.record.status).toBe('late');
    expect(ok.record.lateMinutes).toBeGreaterThan(0);

    const events = await h.platform
      .select()
      .from(checkinEvent)
      .where(eq(checkinEvent.staffMemberId, staff.other!));
    expect(
      events
        .filter((e) => e.result === 'rejected')
        .map((e) => e.rejectReason)
        .sort(),
    ).toEqual(['bad_code', 'expired_code', 'not_verified', 'wrong_phone']);
  });

  it('shows the office the day, and lets an Admin correct it with a reason', async () => {
    const day = (await call(admin, 'GET', '/staff-attendance/daily')).json();
    const by = (n: string) =>
      day.staff.find((s: { staffMemberId: string }) => s.staffMemberId === staff[n]);
    expect(by('teacher').status).toBe('present');
    expect(by('other').status).toBe('late');
    expect(by('admin').status).toBe('not_in');

    expect(
      (
        await call(admin, 'PUT', '/staff-attendance', {
          staffMemberId: staff.admin,
          date: TODAY,
          status: 'present',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call(admin, 'PUT', '/staff-attendance', {
          staffMemberId: staff.admin,
          date: '2027-01-02',
          status: 'present',
          reason: 'Too old',
        })
      ).statusCode,
    ).toBe(400);
    const fixed = await call(admin, 'PUT', '/staff-attendance', {
      staffMemberId: staff.admin,
      date: '2027-01-11',
      status: 'present',
      inTime: '08:20',
      reason: 'Phone battery was dead',
    });
    expect(fixed.json()).toMatchObject({ status: 'present', source: 'office' });
    const changes = await h.platform
      .select()
      .from(attendanceChange)
      .where(eq(attendanceChange.personId, staff.admin!));
    expect(changes).toEqual([
      expect.objectContaining({ kind: 'staff', oldStatus: 'absent', newStatus: 'present' }),
    ]);
    expect((await call(teacher, 'GET', '/staff-attendance/daily')).statusCode).toBe(403);
  });

  it('builds the monthly register', async () => {
    const reg = (await call(admin, 'GET', '/staff-attendance/register?month=2027-01')).json();
    expect(reg.dates.at(-1)).toBe(TODAY);
    const a = reg.staff.find((s: { staffMemberId: string }) => s.staffMemberId === staff.admin);
    // 11 Jan present by hand, 12 Jan not in yet; earlier working days absent.
    expect(a.codes.at(-2)).toBe('P');
    expect(a.codes.at(-1)).toBe('');
    expect(a.codes[2]).toBe('-'); // Sunday 3 January
  });
});
