import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import {
  CheckHeadline,
  ErrorTable,
  FilePicker,
  MappingTable,
  useImportSheet,
  type CheckSummary,
  type FieldDef,
} from './ImportParts';

/* Import staff from Excel (CHG-06). Admins only. A blank role means no login (record only). */

export const STAFF_FIELDS: FieldDef[] = [
  { key: 'name', label: 'Name', names: ['name', 'staff name', 'employee name', 'teacher name'] },
  {
    key: 'mobile',
    label: 'Mobile',
    names: ['mobile', 'phone', 'mobile no', 'contact', 'contact no'],
  },
  { key: 'jobTitle', label: 'Job title', names: ['job title', 'designation', 'post', 'title'] },
  { key: 'role', label: 'Role in Attloc', names: ['role', 'access', 'attloc role'] },
  {
    key: 'dateOfJoining',
    label: 'Date of joining',
    names: ['date of joining', 'doj', 'joining date', 'joined on'],
    date: true,
  },
];

interface Result extends CheckSummary {
  withLogin: number;
}

export function StaffImport() {
  const navigate = useNavigate();
  const sheet = useImportSheet(STAFF_FIELDS);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function send(commit: boolean) {
    setBusy(true);
    setError('');
    try {
      const res = await api<Result>(
        'POST',
        commit ? '/v1/staff/import' : '/v1/staff/import/check',
        { rows: sheet.rows() },
      );
      if (commit && res.imported > 0) {
        navigate('/settings/staff', { replace: true });
        return;
      }
      setResult(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div className="hint">
        <Link to="/settings/staff">← Staff</Link>
      </div>
      <h1>Import staff from Excel</h1>
      <div className="hint">
        One row per person with their name. Add a role (Admin, Accountant, Teacher, or “Admin +
        Teacher”) and mobile for those who will sign in; they sign in with a WhatsApp code the first
        time. Leave the role blank for drivers, ayahs and others who need no login.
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
            fields={STAFF_FIELDS}
            sheet={sheet}
            onChange={(m) => {
              sheet.setMapping(m);
              setResult(undefined);
            }}
          />
          {!sheet.mapped.has('name') && <div className="hint">Still to match: name.</div>}
          <div>
            <button
              className="secondary"
              disabled={busy || !sheet.mapped.has('name')}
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
          <CheckHeadline result={result} noun="staff" />
          {result.errorCount === 0 && (
            <div className="hint">
              {result.withLogin} will be invited to sign in; {result.valid - result.withLogin} are
              records only.
            </div>
          )}
          <ErrorTable errors={result.errors} />
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => void send(false)}>
              Check again
            </button>
            <button
              className="primary"
              disabled={busy || result.valid === 0 || result.errorCount > 0}
              onClick={() => void send(true)}
            >
              Import {result.valid} staff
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
