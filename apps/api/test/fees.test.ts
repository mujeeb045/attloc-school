import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, applyLateFees, auditLog, eq, message, sql, yearRollover } from '@attloc/db';
import type { Auth } from '../src/auth.js';
import { as, seedSchool, startHarness, type Harness } from './harness.js';

let h: Harness;
let admin: Auth;
let accountant: Auth;
let teacher: Auth;
let yearId: string;
let classId: string;
let tuition: string;
let admission: string;
let transport: string;
let structureId: string;
let asha: string;
let mobile = 9855500000;

const call = (auth: Auth, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as 'GET',
    url: `/v1${url}`,
    headers: as(auth),
    ...(payload ? { payload } : {}),
  });

const addStudent = async (firstName: string, admittedOn?: string) => {
  mobile += 1;
  const res = await call(admin, 'POST', '/students', {
    firstName,
    ...(admittedOn ? { admittedOn } : {}),
    enrolment: { classId },
    guardians: [{ relation: 'father', name: `${firstName} Father`, mobile: String(mobile) }],
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
};

const fees = async (id: string) => (await call(accountant, 'GET', `/students/${id}/fees`)).json();

beforeAll(async () => {
  h = await startHarness();
  [admin, accountant, teacher] = (
    await seedSchool(h.platform, [['admin'], ['accountant'], ['teacher']])
  ).members as [Auth, Auth, Auth];
  yearId = (await call(admin, 'POST', '/academic-years', { startYear: 2026 })).json().id;
  classId = (await call(admin, 'POST', '/classes', { names: ['3'] })).json()[0].id;
  // Asha was admitted before this year, so new-admission fees do not apply to her.
  asha = await addStudent('Asha', '2024-06-01');
});

afterAll(async () => {
  await h.close();
});

describe('fee heads and structures (FR-FEE-01, 02, 03)', () => {
  it('starts each school with the usual fee heads', async () => {
    const res = await call(accountant, 'GET', '/fee-heads');
    expect(res.statusCode).toBe(200);
    const heads = res.json() as { id: string; name: string }[];
    expect(heads.map((x) => x.name)).toEqual([
      'Tuition fee',
      'Admission fee',
      'Transport fee',
      'Exam fee',
    ]);
    [tuition, admission, transport] = heads.map((x) => x.id) as [string, string, string];
    expect((await call(teacher, 'GET', '/fee-heads')).statusCode).toBe(403);
  });

  it('saves a draft structure, then publishing creates every student’s dues', async () => {
    const saved = await call(accountant, 'PUT', '/fee-structures', {
      academicYearId: yearId,
      classId,
      items: [
        {
          feeHeadId: tuition,
          frequency: 'term',
          instalmentLabel: 'Term 1',
          dueOn: '2026-04-15',
          amountPaise: 1_200_000,
        },
        {
          feeHeadId: tuition,
          frequency: 'term',
          instalmentLabel: 'Term 2',
          dueOn: '2026-08-15',
          amountPaise: 1_200_000,
        },
        {
          feeHeadId: admission,
          frequency: 'one_time',
          appliesTo: 'new_admissions',
          dueOn: '2026-04-01',
          amountPaise: 500_000,
        },
        {
          feeHeadId: transport,
          frequency: 'monthly',
          appliesTo: 'opted_in',
          instalmentLabel: 'April',
          dueOn: '2026-04-10',
          amountPaise: 150_000,
        },
      ],
      lateFee: { kind: 'fixed', amountPaise: 50_000, graceDays: 7 },
    });
    expect(saved.statusCode).toBe(200);
    structureId = saved.json().id;
    expect(saved.json()).toMatchObject({ status: 'draft', items: expect.any(Array) });
    expect((await fees(asha)).dues).toHaveLength(0);

    const pub = await call(accountant, 'POST', `/fee-structures/${structureId}/publish`, {});
    expect(pub.statusCode).toBe(200);
    expect(pub.json()).toMatchObject({ status: 'published', duesCreated: 2, studentsBilled: 1 });
    const f = await fees(asha);
    expect(f.dues.map((d: { label: string }) => d.label)).toEqual([
      'Tuition fee – Term 1',
      'Tuition fee – Term 2',
    ]);
    expect(f.balancePaise).toBe(2_400_000);

    const list = (await call(accountant, 'GET', `/fee-structures?academicYearId=${yearId}`)).json();
    expect(list).toEqual([
      expect.objectContaining({ className: '3', status: 'published', totalPaise: 2_400_000 }),
    ]);
  });

  it('refuses to edit a published structure', async () => {
    const res = await call(accountant, 'PUT', '/fee-structures', {
      academicYearId: yearId,
      classId,
      items: [],
    });
    expect(res.statusCode).toBe(409);
  });

  it('gives a student added later their dues, with admission fee when new', async () => {
    const ravi = await addStudent('Ravi');
    const f = await fees(ravi);
    expect(f.dues.map((d: { label: string }) => d.label)).toEqual([
      'Admission fee',
      'Tuition fee – Term 1',
      'Tuition fee – Term 2',
    ]);
    expect(f.balancePaise).toBe(2_900_000);
  });
});

describe('payments, receipts and cancelling (FR-FEE-05 to 08, AC-S2, AC-S7)', () => {
  let paymentId: string;
  let receiptId: string;
  let secondPaymentId: string;
  let secondReceiptId: string;

  it('records cash against the oldest due and issues receipt 000001 (AC-S2)', async () => {
    const res = await call(accountant, 'POST', '/payments', {
      studentId: asha,
      amountPaise: 500_000,
      mode: 'cash',
      paidOn: '2026-04-20',
    });
    expect(res.statusCode).toBe(201);
    ({ paymentId, receiptId } = res.json());
    expect(res.json().receiptNo).toBe('2026-27/000001');
    const f = await fees(asha);
    expect(f.balancePaise).toBe(1_900_000);
    expect(f.dues[0]).toMatchObject({ status: 'part_paid', paidPaise: 500_000 });
    expect(f.ledger.map((e: { entryType: string }) => e.entryType)).toEqual([
      'due',
      'due',
      'payment',
    ]);

    const r = (await call(accountant, 'GET', `/receipts/${receiptId}`)).json();
    expect(r).toMatchObject({
      displayNo: '2026-27/000001',
      studentName: 'Asha',
      className: '3',
      receivedFrom: 'Asha Father',
      amountPaise: 500_000,
      lines: [{ label: 'Tuition fee – Term 1', amountPaise: 500_000 }],
    });

    // The parents get a confirmation with the receipt number (FR-NOT-05).
    const sent = await h.platform
      .select({ title: message.title, body: message.body, link: message.link })
      .from(message)
      .where(and(eq(message.studentId, asha), eq(message.purpose, 'receipt')));
    expect(sent[0]).toMatchObject({
      title: 'Fees received for Asha',
      link: `/receipts/${receiptId}`,
    });
    expect(sent[0]!.body).toContain('₹5,000 for Asha on 20-04-2026. Receipt 2026-27/000001.');
  });

  it('numbers receipts one after another and splits across dues', async () => {
    const res = await call(accountant, 'POST', '/payments', {
      studentId: asha,
      amountPaise: 900_000,
      mode: 'upi',
      reference: 'UPI123',
    });
    expect(res.json().receiptNo).toBe('2026-27/000002');
    secondPaymentId = res.json().paymentId;
    secondReceiptId = res.json().receiptId;
    const f = await fees(asha);
    expect(f.dues.map((d: { status: string }) => d.status)).toEqual(['paid', 'part_paid']);
  });

  it('refuses more than is owed, and UPI without a reference', async () => {
    const tooMuch = await call(accountant, 'POST', '/payments', {
      studentId: asha,
      amountPaise: 5_000_000,
      mode: 'cash',
    });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json().message).toContain('₹10,000');
    const noRef = await call(accountant, 'POST', '/payments', {
      studentId: asha,
      amountPaise: 100,
      mode: 'upi',
    });
    expect(noRef.statusCode).toBe(400);
  });

  it('cancels a receipt with a reason: it stays visible and the ledger reverses (AC-S7)', async () => {
    expect((await call(accountant, 'POST', `/payments/${paymentId}/cancel`, {})).statusCode).toBe(
      400,
    );
    const res = await call(accountant, 'POST', `/payments/${paymentId}/cancel`, {
      reason: 'Wrong student',
    });
    expect(res.statusCode).toBe(200);
    const f = res.json();
    expect(f.balancePaise).toBe(1_500_000);
    expect(f.payments.find((p: { id: string }) => p.id === paymentId)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Wrong student',
      receiptNo: '2026-27/000001',
    });
    expect(f.ledger.at(-1)).toMatchObject({ entryType: 'payment_cancel', debitPaise: 500_000 });
    const [row] = await h.platform
      .select()
      .from(auditLog)
      .where(sql`${auditLog.entity} = 'payment' and ${auditLog.action} = 'cancel'`);
    expect(row!.actorUserId).toBe(accountant.userId);
    expect(
      (await call(accountant, 'POST', `/payments/${paymentId}/cancel`, { reason: 'again' }))
        .statusCode,
    ).toBe(400);
  });

  it('refunds part of a payment against its receipt, reopening the latest due (FR-FEE-12)', async () => {
    const res = await call(accountant, 'POST', `/payments/${secondPaymentId}/refund`, {
      amountPaise: 300_000,
      mode: 'bank_transfer',
      reason: 'Transport not used in May',
    });
    expect(res.statusCode).toBe(201);
    const f = res.json().fees;
    expect(f.balancePaise).toBe(1_800_000);
    expect(f.ledger.at(-1)).toMatchObject({ entryType: 'refund', debitPaise: 300_000 });
    // What the payment paid opens up again.
    expect(f.dues.map((d: { status: string }) => d.status)).toEqual(['part_paid', 'open']);
    const r = (await call(accountant, 'GET', `/receipts/${secondReceiptId}`)).json();
    expect(r.status).toBe('issued');
    expect(r.refunds).toMatchObject([{ amountPaise: 300_000, mode: 'bank_transfer' }]);
    const tooMuch = await call(accountant, 'POST', `/payments/${secondPaymentId}/refund`, {
      amountPaise: 700_000,
      mode: 'cash',
      reason: 'More back',
    });
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json().message).toContain('₹6,000');
    expect(
      (
        await call(accountant, 'POST', `/payments/${paymentId}/refund`, {
          amountPaise: 100,
          mode: 'cash',
          reason: 'Cancelled one',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('keeps the ledger append-only for the app role', async () => {
    const denied = { cause: { code: '42501' } };
    await expect(
      h.app.db.execute(sql`update ledger_entry set credit_paise = 1`),
    ).rejects.toMatchObject(denied);
    await expect(h.app.db.execute(sql`delete from ledger_entry`)).rejects.toMatchObject(denied);
  });
});

describe('concessions (FR-FEE-04)', () => {
  it('gives a percent concession with a reason, and can take it back', async () => {
    const before = await fees(asha);
    const term2 = before.dues.find((d: { label: string }) => d.label.endsWith('Term 2'));
    const res = await call(accountant, 'POST', '/concessions', {
      studentDueId: term2.id,
      kind: 'percent',
      value: 10,
      reason: 'Sibling discount',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().balancePaise).toBe(before.balancePaise - 120_000);
    const c = res.json().concessions[0];
    expect(c).toMatchObject({ amountPaise: 120_000, reason: 'Sibling discount' });

    const undo = await call(accountant, 'POST', `/concessions/${c.id}/cancel`, {
      reason: 'Given by mistake',
    });
    expect(undo.json().balancePaise).toBe(before.balancePaise);
  });
});

describe('late fees (FR-FEE-04)', () => {
  it('charges the fixed late fee once after the grace days, and can be waived', async () => {
    // Asha's Term 2 (due 15 Aug, 7 grace days) is unpaid.
    const term2Of = (f: { dues: { label: string; lateFeePaise: number }[] }) =>
      f.dues.find((d) => d.label.endsWith('Term 2'))!;
    await applyLateFees(h.platform, '2026-08-22');
    expect(term2Of(await fees(asha)).lateFeePaise).toBe(0);
    await applyLateFees(h.platform, '2026-08-23');
    const f = await fees(asha);
    const term2 = term2Of(f) as { id: string; lateFeePaise: number; label: string };
    expect(term2.lateFeePaise).toBe(50_000);
    expect(f.ledger.at(-1)).toMatchObject({ entryType: 'late_fee', debitPaise: 50_000 });
    await applyLateFees(h.platform, '2026-09-30');
    expect((await fees(asha)).balancePaise).toBe(f.balancePaise);

    const waived = await call(accountant, 'POST', `/dues/${term2.id}/waive-late-fee`, {
      reason: 'Parent was in hospital',
    });
    expect(waived.json().balancePaise).toBe(f.balancePaise - 50_000);
    await applyLateFees(h.platform, '2026-10-30');
    expect((await fees(asha)).balancePaise).toBe(f.balancePaise - 50_000);
  });
});

describe('optional fees such as transport', () => {
  it('bills only from the month the student opts in, and stops later instalments', async () => {
    const before = (await fees(asha)).balancePaise;
    const on = await call(accountant, 'POST', `/students/${asha}/fee-options`, {
      feeHeadId: transport,
      fromDate: '2026-04-01',
    });
    expect(on.statusCode).toBe(201);
    // The structure has one transport instalment (April, ₹1,500).
    expect(on.json().balancePaise).toBe(before + 150_000);
    expect(on.json().options).toEqual([
      expect.objectContaining({ headName: 'Transport fee', toDate: null }),
    ]);
    const stop = await call(accountant, 'POST', `/fee-options/${on.json().options[0].id}/stop`, {
      toDate: '2026-04-05',
    });
    expect(stop.json().balancePaise).toBe(before);
  });
});

describe('fee reports (FR-FEE-09)', () => {
  it('totals collection by mode, leaving cancelled receipts out of the total', async () => {
    const r = (
      await call(accountant, 'GET', '/fee-reports/collection?from=2026-01-01&to=2026-12-31')
    ).json();
    expect(r.cancelled).toBe(1);
    expect(r.byMode.upi).toBe(900_000);
    expect(r.rows.length).toBe(r.receipts + 1);
    expect(
      (await call(teacher, 'GET', '/fee-reports/collection?from=2026-01-01&to=2026-12-31'))
        .statusCode,
    ).toBe(403);
  });

  it('lists students who owe, with what is overdue, and class totals', async () => {
    const r = (await call(accountant, 'GET', '/fee-reports/dues')).json();
    expect(r.students.map((s: { studentName: string }) => s.studentName).sort()).toEqual([
      'Asha',
      'Ravi',
    ]);
    expect(r.byClass).toEqual([expect.objectContaining({ className: '3', students: 2 })]);
    expect(r.totalOutstandingPaise).toBe(
      r.students.reduce((s: number, x: { outstandingPaise: number }) => s + x.outstandingPaise, 0),
    );
  });
});

describe('unpublishing', () => {
  it('is refused once money is against the dues', async () => {
    const res = await call(accountant, 'POST', `/fee-structures/${structureId}/unpublish`, {});
    expect(res.statusCode).toBe(409);
  });

  it('cancels unpaid dues and allows editing again when nothing is paid', async () => {
    const c2 = (await call(admin, 'POST', '/classes', { names: ['4'] })).json()[0].id;
    mobile += 1;
    const kid = (
      await call(admin, 'POST', '/students', {
        firstName: 'Kiran',
        admittedOn: '2025-06-01',
        enrolment: { classId: c2 },
        guardians: [{ relation: 'mother', name: 'Mother', mobile: String(mobile) }],
      })
    ).json().id;
    const s = (
      await call(accountant, 'PUT', '/fee-structures', {
        academicYearId: yearId,
        classId: c2,
        items: [
          {
            feeHeadId: tuition,
            frequency: 'annual',
            dueOn: '2026-04-15',
            amountPaise: 3_000_000,
          },
        ],
      })
    ).json();
    await call(accountant, 'POST', `/fee-structures/${s.id}/publish`, {});
    expect((await fees(kid)).balancePaise).toBe(3_000_000);
    const un = await call(accountant, 'POST', `/fee-structures/${s.id}/unpublish`, {});
    expect(un.statusCode).toBe(200);
    expect(un.json().status).toBe('draft');
    const f = await fees(kid);
    expect(f.balancePaise).toBe(0);
    expect(f.dues).toHaveLength(0);
    const again = await call(accountant, 'PUT', '/fee-structures', {
      academicYearId: yearId,
      classId: c2,
      items: [
        { feeHeadId: tuition, frequency: 'annual', dueOn: '2026-04-15', amountPaise: 2_800_000 },
      ],
    });
    expect(again.statusCode).toBe(200);
    await call(accountant, 'POST', `/fee-structures/${s.id}/publish`, {});
    expect((await fees(kid)).balancePaise).toBe(2_800_000);
  });
});

describe('year rollover with fees', () => {
  it('bills the new year, carries the old balance, and blocks undo once paid', async () => {
    const before = (await fees(asha)).balancePaise;
    const next = (await call(admin, 'POST', '/academic-years', { startYear: 2027 })).json().id;
    const s = (
      await call(accountant, 'PUT', '/fee-structures', {
        academicYearId: next,
        classId,
        items: [
          { feeHeadId: tuition, frequency: 'annual', dueOn: '2027-04-15', amountPaise: 2_000_000 },
        ],
      })
    ).json();
    await call(accountant, 'POST', `/fee-structures/${s.id}/publish`, {});
    await call(admin, 'PUT', '/rollover', { toYearId: next, classMap: { [classId]: classId } });
    // Pretend the new year has begun, so confirming runs it at once.
    await h.platform
      .update(yearRollover)
      .set({ startsOn: '2026-12-01' })
      .where(eq(yearRollover.toYearId, next));
    const ran = await call(admin, 'POST', '/rollover/confirm', {});
    expect(ran.json().rollover.status).toBe('started');

    const f = await fees(asha);
    expect(f.balancePaise).toBe(before + 2_000_000);
    expect(f.dues.at(-1)).toMatchObject({ label: 'Tuition fee', yearLabel: '2027-28' });

    await call(accountant, 'POST', '/payments', {
      studentId: asha,
      amountPaise: f.balancePaise,
      mode: 'cash',
    });
    const undo = await call(admin, 'POST', '/rollover/undo', {});
    expect(undo.statusCode).toBe(409);
    expect(undo.json().error).toBe('fees_paid');
  });
});
