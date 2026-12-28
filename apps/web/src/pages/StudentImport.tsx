import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { useSession } from '../session';
import {
  CheckHeadline,
  ErrorTable,
  FilePicker,
  MappingTable,
  useImportSheet,
  type CheckSummary,
  type FieldDef,
} from './ImportParts';

/*
 * Import students from Excel (FR-STU-03): pick a file, match its columns to Attloc fields,
 * check it, then import. Nothing is saved until every row is right.
 */

export const STUDENT_FIELDS: FieldDef[] = [
  {
    key: 'admissionNo',
    label: 'Admission no.',
    names: [
      'admission no',
      'adm no',
      'admission number',
      'sr no',
      'gr no',
      'scholar no',
      'enrollment no',
    ],
  },
  {
    key: 'fullName',
    label: 'Student full name',
    names: ['student name', 'name', 'name of student', 'full name', 'student full name'],
  },
  { key: 'firstName', label: 'First name', names: ['first name'] },
  { key: 'lastName', label: 'Last name', names: ['last name', 'surname'] },
  { key: 'dob', label: 'Date of birth', names: ['dob', 'date of birth', 'birth date'], date: true },
  { key: 'gender', label: 'Gender', names: ['gender', 'sex', 'boy/girl'] },
  { key: 'className', label: 'Class', names: ['class', 'std', 'standard', 'grade'] },
  { key: 'sectionName', label: 'Section', names: ['section', 'sec', 'div', 'division'] },
  { key: 'rollNo', label: 'Roll no.', names: ['roll no', 'roll', 'roll number'] },
  { key: 'address', label: 'Address', names: ['address', 'residential address'] },
  {
    key: 'admittedOn',
    label: 'Admission date',
    names: ['admission date', 'date of admission', 'doa'],
  },
  { key: 'bloodGroup', label: 'Blood group', names: ['blood group', 'blood'] },
  {
    key: 'aadhaar',
    label: 'Aadhaar',
    names: ['aadhaar', 'aadhar', 'aadhaar no', 'aadhar no', 'uid'],
  },
  { key: 'fatherName', label: 'Father’s name', names: ['father name', 'fathers name', 'father'] },
  {
    key: 'fatherMobile',
    label: 'Father’s mobile',
    names: [
      'father mobile',
      'fathers mobile',
      'father phone',
      'father contact',
      'mobile',
      'phone',
      'contact no',
    ],
  },
  { key: 'motherName', label: 'Mother’s name', names: ['mother name', 'mothers name', 'mother'] },
  {
    key: 'motherMobile',
    label: 'Mother’s mobile',
    names: ['mother mobile', 'mothers mobile', 'mother phone', 'mother contact'],
  },
  { key: 'guardianName', label: 'Guardian’s name', names: ['guardian name', 'guardian'] },
  {
    key: 'guardianMobile',
    label: 'Guardian’s mobile',
    names: ['guardian mobile', 'guardian phone'],
  },
];

interface CheckResult extends CheckSummary {
  classes: {
    name: string;
    status: 'found' | 'suggested' | 'new';
    suggestion?: { id: string; name: string };
  }[];
  newSections: { className: string; sectionName: string }[];
}

export function StudentImport({ isAdmin }: { isAdmin: boolean }) {
  const navigate = useNavigate();
  const { me } = useSession();
  const [fields] = useState(() =>
    me?.identityNumbers ? STUDENT_FIELDS : STUDENT_FIELDS.filter((f) => f.key !== 'aadhaar'),
  );
  const sheet = useImportSheet(fields);
  const [result, setResult] = useState<CheckResult>();
  const [useSuggestion, setUseSuggestion] = useState<Record<string, boolean>>({});
  const [createMissing, setCreateMissing] = useState(isAdmin);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function payload() {
    const classChoices: Record<string, string> = {};
    for (const c of result?.classes ?? []) {
      if (c.status === 'suggested') {
        classChoices[c.name] = useSuggestion[c.name] === false ? 'new' : c.suggestion!.id;
      }
    }
    return { rows: sheet.rows(), classChoices, createMissing: isAdmin && createMissing };
  }

  async function send(commit: boolean) {
    setBusy(true);
    setError('');
    try {
      const res = await api<CheckResult>(
        'POST',
        commit ? '/v1/students/import' : '/v1/students/import/check',
        payload(),
      );
      if (commit && res.imported > 0) {
        navigate('/students', { replace: true });
        return;
      }
      setResult(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const { mapped } = sheet;
  const hasName = mapped.has('fullName') || mapped.has('firstName');
  const hasClass = mapped.has('className');
  const hasMobile = ['fatherMobile', 'motherMobile', 'guardianMobile'].some((f) => mapped.has(f));
  const suggested = result?.classes.filter((c) => c.status === 'suggested') ?? [];
  const fresh = result?.classes.filter((c) => c.status === 'new') ?? [];

  return (
    <div className="card">
      <div className="hint">
        <Link to="/students">← Students</Link>
      </div>
      <h1>Import students from Excel</h1>
      <div className="hint">
        Use your existing Excel sheet (.xlsx) or a .csv file. The first row should have column
        headings. You need at least the student’s name, class and one parent mobile number.
      </div>
      <FilePicker
        onPick={(f) => {
          setResult(undefined);
          void sheet.pick(f);
        }}
      />

      {sheet.headers.length > 0 && (
        <>
          <MappingTable
            fields={fields}
            sheet={sheet}
            onChange={(m) => {
              sheet.setMapping(m);
              setResult(undefined);
            }}
          />
          {!(hasName && hasClass && hasMobile) && (
            <div className="hint">
              Still to match:{' '}
              {[!hasName && 'student name', !hasClass && 'class', !hasMobile && 'a parent mobile']
                .filter(Boolean)
                .join(', ')}
              .
            </div>
          )}
          <div>
            <button
              className="secondary"
              disabled={busy || !(hasName && hasClass && hasMobile)}
              onClick={() => void send(false)}
            >
              Check the file
            </button>
          </div>
        </>
      )}

      {result && (
        <>
          <h2>Check result</h2>
          <CheckHeadline result={result} noun="students" />
          {suggested.map((c) => (
            <label className="check" key={c.name}>
              <input
                type="checkbox"
                checked={useSuggestion[c.name] !== false}
                onChange={(e) => setUseSuggestion({ ...useSuggestion, [c.name]: e.target.checked })}
              />
              Put “{c.name}” students in class {c.suggestion!.name}
            </label>
          ))}
          {isAdmin && (fresh.length > 0 || result.newSections.length > 0) && (
            <label className="check">
              <input
                type="checkbox"
                checked={createMissing}
                onChange={(e) => setCreateMissing(e.target.checked)}
              />
              Add the missing classes and sections:{' '}
              {[
                ...fresh.map((c) => c.name),
                ...result.newSections.map((s) => `${s.className} ${s.sectionName}`),
              ].join(', ')}
            </label>
          )}
          <ErrorTable errors={result.errors} />
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => void send(false)}>
              Check again
            </button>
            <button
              className="primary"
              disabled={
                busy || result.valid === 0 || result.errorCount > 0 || Boolean(result.limit)
              }
              onClick={() => void send(true)}
            >
              Import {result.valid} students
            </button>
          </div>
        </>
      )}
      {(error || sheet.readError) && (
        <div className="error" role="alert">
          {error || sheet.readError}
        </div>
      )}
    </div>
  );
}
