import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText, type AcademicYear, type Holiday } from '../api';

const AUDIENCE = { everyone: 'Everyone', students: 'Students', staff: 'Staff' } as const;

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Holiday calendar (FR-SET-05, CHG-10). */
export function Holidays() {
  const [year, setYear] = useState<AcademicYear | null>(null);
  const [list, setList] = useState<Holiday[]>([]);
  const [form, setForm] = useState({
    name: '',
    fromDate: '',
    toDate: '',
    audience: 'everyone',
    notifyOnAdd: true,
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const years = await api<AcademicYear[]>('GET', '/v1/academic-years');
    const cur = years.find((y) => y.isCurrent) ?? null;
    setYear(cur);
    if (cur) setList(await api<Holiday[]>('GET', `/v1/holidays?academicYearId=${cur.id}`));
  }

  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, []);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!year) return;
    setBusy(true);
    setError('');
    try {
      await api('POST', '/v1/holidays', {
        academicYearId: year.id,
        name: form.name,
        fromDate: form.fromDate,
        ...(form.toDate ? { toDate: form.toDate } : {}),
        audience: form.audience,
        notifyOnAdd: form.notifyOnAdd,
      });
      setForm({ ...form, name: '', fromDate: '', toDate: '' });
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(h: Holiday) {
    setError('');
    try {
      await api('DELETE', `/v1/holidays/${h.id}`);
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (!year) {
    return <div className="card">{error || 'Set up the academic year first, in Setup.'}</div>;
  }

  return (
    <div className="card">
      <h1>Holidays {year.label}</h1>
      <div className="hint">
        Student holidays block attendance and move fee reminders to the next school day. Staff
        holidays show on the staff calendar.
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Holiday</th>
              <th>Dates</th>
              <th>For</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.length === 0 && (
              <tr>
                <td colSpan={4} className="hint">
                  No holidays yet.
                </td>
              </tr>
            )}
            {list.map((h) => (
              <tr key={h.id}>
                <td>{h.name}</td>
                <td>
                  {formatDate(h.fromDate)}
                  {h.toDate !== h.fromDate && ` to ${formatDate(h.toDate)}`}
                </td>
                <td>{AUDIENCE[h.audience]}</td>
                <td style={{ textAlign: 'right' }}>
                  <button
                    className="link"
                    onClick={() => void remove(h)}
                    aria-label={`Remove ${h.name}`}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form
        onSubmit={add}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          borderTop: '1px solid var(--line-soft)',
          paddingTop: 14,
        }}
      >
        <h2>Add a holiday</h2>
        <div className="row">
          <div className="field" style={{ flex: '2 1 220px' }}>
            <label htmlFor="hname">Name</label>
            <input
              id="hname"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="from">From</label>
            <input
              id="from"
              type="date"
              min={year.startsOn}
              max={year.endsOn}
              value={form.fromDate}
              onChange={(e) => setForm({ ...form, fromDate: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="to">To (if more than one day)</label>
            <input
              id="to"
              type="date"
              min={form.fromDate || year.startsOn}
              max={year.endsOn}
              value={form.toDate}
              onChange={(e) => setForm({ ...form, toDate: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="aud">For</label>
            <select
              id="aud"
              value={form.audience}
              onChange={(e) => setForm({ ...form, audience: e.target.value })}
            >
              <option value="everyone">Everyone</option>
              <option value="students">Students only</option>
              <option value="staff">Staff only</option>
            </select>
          </div>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.notifyOnAdd}
            onChange={(e) => setForm({ ...form, notifyOnAdd: e.target.checked })}
          />
          Send a free app notice to{' '}
          {form.audience === 'staff'
            ? 'staff'
            : form.audience === 'students'
              ? 'parents'
              : 'parents and staff'}{' '}
          (sent once notices are switched on)
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div>
          <button className="primary" disabled={busy || !form.name || !form.fromDate}>
            Add holiday
          </button>
        </div>
      </form>
    </div>
  );
}
