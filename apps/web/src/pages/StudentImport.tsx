import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { excelDate, readSheetFile, type Cell, type Sheet } from '../lib/sheet';

/*
 * Import students from Excel (FR-STU-03): pick a file, match its columns to Attloc fields,
 * check it, then import. Nothing is saved until every row is right.
 */

const FIELDS: { key: string; label: string; names: string[] }[] = [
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
  { key: 'dob', label: 'Date of birth', names: ['dob', 'date of birth', 'birth date'] },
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

const DATE_FIELDS = new Set(['dob', 'admittedOn']);

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[_\-:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Best guess for each column from its heading; each field is used once. */
export function guessMapping(headers: string[]): string[] {
  const used = new Set<string>();
  return headers.map((h) => {
    const key = normalise(h);
    const field = FIELDS.find((f) => !used.has(f.key) && f.names.includes(key));
    if (!field) return '';
    used.add(field.key);
    return field.key;
  });
}

function cellText(value: Cell | undefined, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return DATE_FIELDS.has(field) ? excelDate(value) : String(value);
  return value.trim() === '' ? null : value;
}

interface CheckResult {
  total: number;
  valid: number;
  errors: { row: number; messages: string[] }[];
  errorCount: number;
  classes: {
    name: string;
    status: 'found' | 'suggested' | 'new';
    suggestion?: { id: string; name: string };
  }[];
  newSections: { className: string; sectionName: string }[];
  imported: number;
}

export function StudentImport({ isAdmin }: { isAdmin: boolean }) {
  const navigate = useNavigate();
  const [fileName, setFileName] = useState('');
  const [sheet, setSheet] = useState<Sheet>([]);
  const [mapping, setMapping] = useState<string[]>([]);
  const [result, setResult] = useState<CheckResult>();
  const [useSuggestion, setUseSuggestion] = useState<Record<string, boolean>>({});
  const [createMissing, setCreateMissing] = useState(isAdmin);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const headers = (sheet[0] ?? []).map((h) => String(h ?? ''));
  const data = sheet.slice(1);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError('');
    setResult(undefined);
    try {
      const rows = await readSheetFile(file);
      if (rows.length < 2)
        throw new Error('The file needs a heading row and at least one student.');
      setFileName(file.name);
      setSheet(rows);
      setMapping(guessMapping(rows[0]!.map((h) => String(h ?? ''))));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this file.');
    }
  }

  function payload() {
    const rows = data.map((cells, i) => ({
      row: i + 2,
      values: Object.fromEntries(
        mapping.flatMap((field, col) => (field ? [[field, cellText(cells[col], field)]] : [])),
      ),
    }));
    const classChoices: Record<string, string> = {};
    for (const c of result?.classes ?? []) {
      if (c.status === 'suggested') {
        classChoices[c.name] = useSuggestion[c.name] === false ? 'new' : c.suggestion!.id;
      }
    }
    return { rows, classChoices, createMissing: isAdmin && createMissing };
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

  const mapped = new Set(mapping.filter(Boolean));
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
      <div className="field">
        <label htmlFor="file">File</label>
        <input
          id="file"
          type="file"
          accept=".xlsx,.csv"
          onChange={(e) => void pick(e.target.files?.[0])}
        />
      </div>

      {headers.length > 0 && (
        <>
          <h2>
            Match the columns ({data.length} rows in {fileName})
          </h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {headers.map((h, col) => (
                    <th key={col} style={{ minWidth: 150 }}>
                      <div>{h || `Column ${col + 1}`}</div>
                      <select
                        aria-label={`Column ${h || col + 1}`}
                        value={mapping[col] ?? ''}
                        onChange={(e) => {
                          setMapping(mapping.map((m, j) => (j === col ? e.target.value : m)));
                          setResult(undefined);
                        }}
                      >
                        <option value="">Do not import</option>
                        {FIELDS.map((f) => (
                          <option
                            key={f.key}
                            value={f.key}
                            disabled={mapping.includes(f.key) && mapping[col] !== f.key}
                          >
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.slice(0, 5).map((cells, i) => (
                  <tr key={i}>
                    {headers.map((_h, col) => (
                      <td key={col} style={mapping[col] ? undefined : { color: 'var(--muted)' }}>
                        {cellText(cells[col], mapping[col] ?? '') ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
          <div>
            {result.valid} of {result.total} students are ready.
            {result.errorCount > 0 &&
              ` ${result.errorCount} ${result.errorCount === 1 ? 'row needs' : 'rows need'} fixing: correct the file, choose it again, and check. Nothing is imported until every row is right.`}
          </div>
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
          {result.errors.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>What to fix</th>
                  </tr>
                </thead>
                <tbody>
                  {result.errors.map((e) => (
                    <tr key={e.row}>
                      <td>{e.row}</td>
                      <td>{e.messages.join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => void send(false)}>
              Check again
            </button>
            <button
              className="primary"
              disabled={busy || result.valid === 0 || result.errorCount > 0}
              onClick={() => void send(true)}
            >
              Import {result.valid} students
            </button>
          </div>
        </>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
