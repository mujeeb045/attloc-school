import { sql, type SQL, type Tx } from '@attloc/db';
import type { FieldCipher } from '../../crypto.js';
import type { Cell, Sheet } from '../../xlsx.js';

/*
 * The full school export (FR-DAT-01): one Excel file with a sheet per kind of record, so a
 * school can always take its data elsewhere ("schools fear lock-in"). Rupees are plain
 * numbers, dates DD-MM-YYYY. Health notes and identity numbers (Aadhaar, religion, caste
 * category, PEN, APAAR) are left out unless the Admin ticks them (FR-STU-02, FR-STU-09);
 * document scans are never in it (they are files, kept in Attloc).
 */

export interface ExportOptions {
  includeHealth: boolean;
  includeSensitiveIds: boolean;
}

type Row = Record<string, unknown>;

async function rows(tx: Tx, query: SQL): Promise<Row[]> {
  return (await tx.execute<Row>(query)).rows;
}

const d = (col: SQL) => sql`to_char(${col}, 'DD-MM-YYYY')`;
const rupees = (col: SQL) => sql`(${col})::float8 / 100`;

function sheet(name: string, header: string[], data: Row[], keys?: string[]): Sheet {
  const cols = keys ?? Object.keys(data[0] ?? {});
  return {
    name,
    rows: [header, ...data.map((r) => cols.map((k) => r[k] as Cell))],
  };
}

function reveal(cipher: FieldCipher, v: unknown): string | null {
  if (typeof v !== 'string' || v === '') return null;
  try {
    return cipher.decrypt(v);
  } catch {
    return null;
  }
}

export async function buildSchoolExport(
  tx: Tx,
  cipher: FieldCipher,
  opts: ExportOptions,
): Promise<Sheet[]> {
  const sheets: Sheet[] = [];

  const [school] = await rows(
    tx,
    sql`select s.name, s.board, s.board_name, s.affiliation_no, s.udise_code, s.address, s.city,
      s.state, s.pincode, s.phone, s.email
      from school s where s.id = nullif(current_setting('app.school_id', true), '')::uuid`,
  );
  sheets.push({
    name: 'School',
    rows: [
      ['Field', 'Value'],
      ...Object.entries(school ?? {}).map(([k, v]) => [k.replace(/_/g, ' '), v as Cell]),
      ['exported on', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
    ],
  });

  // Current or latest place of each student.
  const students = await rows(
    tx,
    sql`select s.admission_no, s.first_name, s.last_name, s.status, c.name as class_name,
      sec.name as section_name, e.roll_no, ${d(sql`s.dob`)} as dob, s.gender, s.address,
      ${d(sql`s.admitted_on`)} as admitted_on, ${d(sql`s.left_on`)} as left_on, s.left_reason,
      s.form_no, s.place_of_birth, s.birth_state, s.nationality, s.mother_tongue,
      s.id_mark_1, s.id_mark_2, s.student_mobile, ss.blood_group, ss.previous_school,
      ss.previous_school_location, ss.previous_class, ss.previous_year, ss.previous_result,
      ss.aadhaar_encrypted, ss.apaar_id, ss.pen, ss.religion, ss.category, ss.health_encrypted,
      (select string_agg(g.name || ' (' || sg.relation || ') ' || g.mobile, '; ' order by sg.is_primary desc)
         from student_guardian sg join guardian g on g.id = sg.guardian_id
         where sg.student_id = s.id) as parents,
      s.erased_at is not null as erased
      from student s
      left join student_sensitive ss on ss.student_id = s.id
      left join lateral (
        select e.* from enrolment e join academic_year y on y.id = e.academic_year_id
        where e.student_id = s.id order by y.starts_on desc, e.from_date desc limit 1) e on true
      left join class c on c.id = e.class_id
      left join section sec on sec.id = e.section_id
      order by c.sort_order nulls last, sec.name, e.roll_no nulls last, s.first_name`,
  );
  const studentHeader = [
    'Admission no',
    'First name',
    'Last name',
    'Status',
    'Class',
    'Section',
    'Roll no',
    'Date of birth',
    'Gender',
    'Address',
    'Admitted on',
    'Left on',
    'Reason for leaving',
    'Form no',
    'Place of birth',
    'State of birth',
    'Nationality',
    'Mother tongue',
    'Identification mark 1',
    'Identification mark 2',
    'Student mobile',
    'Blood group',
    'Previous school',
    'Previous school place',
    'Previous class',
    'Previous year',
    'Previous result',
    'Parents',
    'Details erased',
  ];
  const studentKeys = [
    'admission_no',
    'first_name',
    'last_name',
    'status',
    'class_name',
    'section_name',
    'roll_no',
    'dob',
    'gender',
    'address',
    'admitted_on',
    'left_on',
    'left_reason',
    'form_no',
    'place_of_birth',
    'birth_state',
    'nationality',
    'mother_tongue',
    'id_mark_1',
    'id_mark_2',
    'student_mobile',
    'blood_group',
    'previous_school',
    'previous_school_location',
    'previous_class',
    'previous_year',
    'previous_result',
    'parents',
    'erased',
  ];
  if (opts.includeSensitiveIds) {
    studentHeader.push('Aadhaar', 'APAAR ID', 'PEN', 'Religion', 'Category');
    studentKeys.push('aadhaar', 'apaar_id', 'pen', 'religion', 'category');
  }
  if (opts.includeHealth) {
    studentHeader.push('Health concerns');
    studentKeys.push('health');
  }
  for (const s of students) {
    s.aadhaar = opts.includeSensitiveIds ? reveal(cipher, s.aadhaar_encrypted) : null;
    s.health = opts.includeHealth ? reveal(cipher, s.health_encrypted) : null;
  }
  sheets.push(sheet('Students', studentHeader, students, studentKeys));

  const parents = await rows(
    tx,
    sql`select g.name, g.mobile, g.email, g.qualification, g.occupation, g.aadhaar_encrypted,
      (select string_agg(s.admission_no || ' ' || s.first_name || ' (' || sg.relation || ')', '; ')
         from student_guardian sg join student s on s.id = sg.student_id
         where sg.guardian_id = g.id) as children,
      bool_or(sg.receives_messages) as receives_messages,
      exists (select 1 from school_membership m where m.user_id = g.user_id
        and m.school_id = g.school_id and m.status = 'active') as on_app
      from guardian g left join student_guardian sg on sg.guardian_id = g.id
      group by g.id order by g.name`,
  );
  const parentHeader = [
    'Name',
    'Mobile',
    'Email',
    'Qualification',
    'Occupation',
    'Children',
    'Gets messages',
    'Signed in to app',
  ];
  const parentKeys = [
    'name',
    'mobile',
    'email',
    'qualification',
    'occupation',
    'children',
    'receives_messages',
    'on_app',
  ];
  if (opts.includeSensitiveIds) {
    parentHeader.push('Aadhaar');
    parentKeys.push('aadhaar');
    for (const p of parents) p.aadhaar = reveal(cipher, p.aadhaar_encrypted);
  }
  sheets.push(sheet('Parents', parentHeader, parents, parentKeys));

  const table = async (name: string, cols: [string, SQL][], from: SQL) => {
    const list = sql.join(
      cols.map(([, expr], i) => sql`${expr} as ${sql.raw(`c${i}`)}`),
      sql`, `,
    );
    const data = await rows(tx, sql`select ${list} ${from}`);
    sheets.push({
      name,
      rows: [cols.map(([h]) => h), ...data.map((r) => cols.map((_, i) => r[`c${i}`] as Cell))],
    });
  };
  const studentName = sql`s.first_name || coalesce(' ' || s.last_name, '')`;

  await table(
    'Class history',
    [
      ['Admission no', sql`s.admission_no`],
      ['Name', studentName],
      ['Year', sql`y.label`],
      ['Class', sql`c.name`],
      ['Section', sql`sec.name`],
      ['Roll no', sql`e.roll_no`],
      ['From', d(sql`e.from_date`)],
      ['To', d(sql`e.to_date`)],
      ['Status', sql`e.status`],
    ],
    sql`from enrolment e join student s on s.id = e.student_id
      join academic_year y on y.id = e.academic_year_id join class c on c.id = e.class_id
      left join section sec on sec.id = e.section_id
      order by y.starts_on, c.sort_order, sec.name, e.roll_no nulls last`,
  );

  await table(
    'Fee dues',
    [
      ['Admission no', sql`s.admission_no`],
      ['Name', studentName],
      ['Year', sql`y.label`],
      ['Fee', sql`sd.label`],
      ['Due on', d(sql`sd.due_on`)],
      ['Amount', rupees(sql`sd.amount_paise`)],
      ['Concession', rupees(sql`sd.concession_paise`)],
      ['Late fee', rupees(sql`case when sd.late_fee_waived then 0 else sd.late_fee_paise end`)],
      ['Paid', rupees(sql`sd.paid_paise`)],
      [
        'Balance',
        rupees(
          sql`sd.amount_paise - sd.concession_paise + case when sd.late_fee_waived then 0 else sd.late_fee_paise end - sd.paid_paise`,
        ),
      ],
      ['Status', sql`sd.status`],
    ],
    sql`from student_due sd join student s on s.id = sd.student_id
      join academic_year y on y.id = sd.academic_year_id
      order by y.starts_on, s.admission_no, sd.due_on`,
  );

  await table(
    'Payments',
    [
      ['Receipt no', sql`r.display_no`],
      ['Paid on', d(sql`p.paid_on`)],
      ['Admission no', sql`s.admission_no`],
      ['Name', studentName],
      ['Mode', sql`p.mode`],
      ['Amount', rupees(sql`p.amount_paise`)],
      ['Convenience fee', rupees(sql`p.convenience_fee_paise`)],
      ['Reference', sql`p.reference`],
      ['Note', sql`p.note`],
      ['Status', sql`p.status`],
      ['Cancel reason', sql`p.cancel_reason`],
    ],
    sql`from payment p join student s on s.id = p.student_id
      left join receipt r on r.payment_id = p.id order by p.paid_on, r.receipt_no`,
  );

  await table(
    'Ledger',
    [
      ['Admission no', sql`s.admission_no`],
      ['Name', studentName],
      ['Year', sql`y.label`],
      ['Date', d(sql`l.posted_on`)],
      ['Entry', sql`l.entry_type`],
      ['Narration', sql`l.narration`],
      ['Debit', rupees(sql`l.debit_paise`)],
      ['Credit', rupees(sql`l.credit_paise`)],
    ],
    sql`from ledger_entry l join student s on s.id = l.student_id
      join academic_year y on y.id = l.academic_year_id order by s.admission_no, l.posted_at`,
  );

  await table(
    'Attendance days',
    [
      ['Date', d(sql`a.on_date`)],
      ['Class', sql`c.name`],
      ['Section', sql`sec.name`],
      ['Status', sql`a.status`],
      ['Present', sql`a.present_count`],
      ['Absent', sql`a.absent_count`],
      ['Late', sql`a.late_count`],
      ['Leave', sql`a.leave_count`],
    ],
    sql`from attendance_day a join section sec on sec.id = a.section_id
      join class c on c.id = sec.class_id order by a.on_date, c.sort_order, sec.name`,
  );

  await table(
    'Attendance marks',
    [
      ['Date', d(sql`a.on_date`)],
      ['Class', sql`c.name`],
      ['Section', sql`sec.name`],
      ['Admission no', sql`s.admission_no`],
      ['Name', studentName],
      ['Mark', sql`m.status`],
      ['Part of day', sql`m.day_part`],
      ['Note', sql`m.note`],
    ],
    sql`from attendance_mark m join attendance_day a on a.id = m.attendance_day_id
      join section sec on sec.id = a.section_id join class c on c.id = sec.class_id
      join student s on s.id = m.student_id order by a.on_date, c.sort_order, sec.name, s.first_name`,
  );

  await table(
    'Student leave',
    [
      ['Admission no', sql`s.admission_no`],
      ['Name', studentName],
      ['From', d(sql`l.from_date`)],
      ['To', d(sql`l.to_date`)],
      ['Part of day', sql`l.day_part`],
      ['Reason', sql`l.reason`],
      ['Status', sql`l.status`],
      ['Decision note', sql`l.decision_note`],
    ],
    sql`from student_leave_request l join student s on s.id = l.student_id order by l.from_date`,
  );

  await table(
    'Staff',
    [
      ['Name', sql`sm.name`],
      ['Mobile', sql`sm.mobile`],
      ['Job title', sql`sm.job_title`],
      ['Roles', sql`array_to_string(m.roles, ', ')`],
      ['Joined on', d(sql`sm.date_of_joining`)],
      ['Status', sql`sm.status`],
    ],
    sql`from staff_member sm left join school_membership m on m.id = sm.membership_id
      order by sm.name`,
  );

  await table(
    'Staff attendance',
    [
      ['Date', d(sql`a.on_date`)],
      ['Name', sql`sm.name`],
      ['Status', sql`a.status`],
      ['Part of day', sql`a.day_part`],
      ['In', sql`to_char(a.in_at at time zone 'Asia/Kolkata', 'HH24:MI')`],
      ['Out', sql`to_char(a.out_at at time zone 'Asia/Kolkata', 'HH24:MI')`],
      ['Late minutes', sql`a.late_minutes`],
      ['Source', sql`a.source`],
      ['Reason', sql`a.reason`],
    ],
    sql`from staff_attendance a join staff_member sm on sm.id = a.staff_member_id
      order by a.on_date, sm.name`,
  );

  await table(
    'Staff leave',
    [
      ['Name', sql`sm.name`],
      ['Leave type', sql`t.name`],
      ['From', d(sql`l.from_date`)],
      ['To', d(sql`l.to_date`)],
      ['Days', sql`l.days::float8`],
      ['Loss of pay days', sql`l.loss_of_pay_days::float8`],
      ['Reason', sql`l.reason`],
      ['Status', sql`l.status`],
    ],
    sql`from staff_leave_request l join staff_member sm on sm.id = l.staff_member_id
      join leave_type t on t.id = l.leave_type_id order by l.from_date`,
  );

  return sheets;
}
