import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import {
  academicYear,
  createDb,
  createPool,
  eq,
  holiday,
  school,
  schoolClass,
  section,
  sql,
  withSchool,
  type Db,
} from '../src/index.js';
import { appUrl, ownerUrl, platformUrl } from './urls.js';

/** Drizzle wraps Postgres errors; check the message and constraint of the underlying error. */
async function expectDbError(work: Promise<unknown>, pattern: RegExp): Promise<void> {
  const err = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err, 'expected the query to fail').toBeInstanceOf(Error);
  const cause = (err as { cause?: { message?: string; constraint?: string } }).cause;
  const text = [(err as Error).message, cause?.message, cause?.constraint].join(' ');
  expect(text).toMatch(pattern);
}

let platformPool: pg.Pool;
let appPool: pg.Pool;
let platform: Db;
let app: Db;
let schoolA: string;
let schoolB: string;

beforeAll(async () => {
  platformPool = createPool(platformUrl);
  appPool = createPool(appUrl);
  platform = createDb(platformPool);
  app = createDb(appPool);

  const [a, b] = await platform
    .insert(school)
    .values([
      { name: 'Al Fatima School', slug: `al-fatima-${Date.now()}`, board: 'state' },
      { name: 'Other School', slug: `other-${Date.now()}`, board: 'cbse' },
    ])
    .returning({ id: school.id });
  schoolA = a!.id;
  schoolB = b!.id;

  for (const schoolId of [schoolA, schoolB]) {
    await platform.insert(academicYear).values({
      schoolId,
      label: '2027-28',
      startsOn: '2027-04-01',
      endsOn: '2028-03-31',
      isCurrent: true,
      status: 'current',
    });
    await platform.insert(schoolClass).values({ schoolId, name: 'Class 1', sortOrder: 3 });
  }
});

afterAll(async () => {
  await platformPool.end();
  await appPool.end();
});

describe('row-level security', () => {
  it('shows a school request only its own rows', async () => {
    const years = await withSchool(app, { schoolId: schoolA }, (tx) =>
      tx.select().from(academicYear),
    );
    expect(years.map((y) => y.schoolId)).toEqual([schoolA]);

    const schools = await withSchool(app, { schoolId: schoolA }, (tx) =>
      tx.select({ id: school.id }).from(school),
    );
    expect(schools).toEqual([{ id: schoolA }]);
  });

  it('shows nothing when no school is set', async () => {
    const years = await app.select().from(academicYear);
    expect(years).toEqual([]);
  });

  it('does not leak the school setting to the next transaction on the same connection', async () => {
    const client = await appPool.connect();
    try {
      const db = createDb(client as unknown as pg.Pool);
      await db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.school_id', ${schoolA}, true)`);
      });
      const after = await db.select().from(academicYear);
      expect(after).toEqual([]);
    } finally {
      client.release();
    }
  });

  it("refuses to write a row into another school's data", async () => {
    await expectDbError(
      withSchool(app, { schoolId: schoolA }, (tx) =>
        tx.insert(schoolClass).values({ schoolId: schoolB, name: 'Sneaky', sortOrder: 1 }),
      ),
      /row-level security/,
    );
  });

  it("cannot link a section to another school's class, even with the right school_id", async () => {
    const [yearA] = await withSchool(app, { schoolId: schoolA }, (tx) =>
      tx.select().from(academicYear),
    );
    const [classB] = await platform
      .select()
      .from(schoolClass)
      .where(eq(schoolClass.schoolId, schoolB));
    await expectDbError(
      withSchool(app, { schoolId: schoolA }, (tx) =>
        tx.insert(section).values({
          schoolId: schoolA,
          academicYearId: yearA!.id,
          classId: classB!.id,
          name: 'A',
        }),
      ),
      /section_class_fk/,
    );
  });

  it('lets the platform role see every school', async () => {
    const years = await platform.select().from(academicYear);
    expect(new Set(years.map((y) => y.schoolId))).toEqual(new Set([schoolA, schoolB]));
  });

  it('keeps one current academic year per school', async () => {
    await expectDbError(
      withSchool(app, { schoolId: schoolA }, (tx) =>
        tx.insert(academicYear).values({
          schoolId: schoolA,
          label: '2028-29',
          startsOn: '2028-04-01',
          endsOn: '2029-03-31',
          isCurrent: true,
        }),
      ),
      /academic_year_one_current_per_school/,
    );
  });

  it('rejects a holiday that ends before it starts', async () => {
    const [yearA] = await withSchool(app, { schoolId: schoolA }, (tx) =>
      tx.select().from(academicYear),
    );
    await expectDbError(
      withSchool(app, { schoolId: schoolA }, (tx) =>
        tx.insert(holiday).values({
          schoolId: schoolA,
          academicYearId: yearA!.id,
          fromDate: '2027-10-20',
          toDate: '2027-10-19',
          name: 'Dussehra',
        }),
      ),
      /holiday_dates/,
    );
  });
});

describe('database rights', () => {
  it('gives the runtime roles no DELETE on school data', async () => {
    await expectDbError(
      withSchool(app, { schoolId: schoolA }, (tx) =>
        tx.delete(schoolClass).where(eq(schoolClass.schoolId, schoolA)),
      ),
      /permission denied/,
    );
  });

  it('never lets a school request read PIN hashes', async () => {
    await expectDbError(
      appPool.query('select credential_hash from user_account'),
      /permission denied/,
    );
    await expect(appPool.query('select id, display_name from user_account')).resolves.toBeDefined();
  });

  it('keeps the audit log append-only', async () => {
    await expectDbError(platformPool.query(`update audit_log set ip = 'x'`), /permission denied/);
  });
});

describe('coverage guard (risk R19)', () => {
  it('has row-level security and a tenant policy on every table with school_id', async () => {
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      const { rows } = await owner.query<{ table_name: string; rls: boolean; policies: string[] }>(`
        select c.relname as table_name,
               c.relrowsecurity as rls,
               coalesce(array_agg(p.polname) filter (where p.polname is not null), '{}') as policies
        from information_schema.columns col
        join pg_class c on c.relname = col.table_name and c.relkind = 'r'
        join pg_namespace n on n.oid = c.relnamespace and n.nspname = col.table_schema
        left join pg_policy p on p.polrelid = c.oid
        where col.table_schema = 'public' and col.column_name = 'school_id'
        group by c.relname, c.relrowsecurity
        order by c.relname`);
      expect(rows.length).toBeGreaterThan(5);
      const missing = rows
        .filter((r) => !r.rls || !r.policies.includes('tenant_isolation'))
        .map((r) => r.table_name);
      expect(missing).toEqual([]);
    } finally {
      await owner.end();
    }
  });
});
