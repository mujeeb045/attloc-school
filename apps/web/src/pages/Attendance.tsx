import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, errorText } from '../api';
import { AttendanceTabs } from './Leave';

/* Student attendance on the web (FR-ATT-01 to 03): sections, marking, monthly register. */

type Status = 'present' | 'absent' | 'late' | 'leave' | 'half_day_leave';

interface SectionRow {
  id: string;
  name: string;
  className: string;
  dayStatus: 'open' | 'submitted' | null;
  present: number | null;
  absent: number | null;
  late: number | null;
  leave: number | null;
  students: number;
  offReason: string | null;
}
interface SectionDay {
  section: { id: string; name: string; className: string };
  date: string;
  schoolDay: boolean;
  offReason: string | null;
  day: { status: string; markedByName: string | null; submittedAt: string | null } | null;
  canMark: boolean;
  needsReason: boolean;
  students: {
    id: string;
    firstName: string;
    lastName: string | null;
    admissionNo: string;
    rollNo: number | null;
    status: Status;
    dayPart: 'full' | 'first_half' | 'second_half';
    note: string | null;
    fromLeaveRequest: boolean;
  }[];
}

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const LABEL: Record<Status, string> = {
  present: 'Present',
  absent: 'Absent',
  late: 'Late',
  leave: 'Leave',
  half_day_leave: 'Half day',
};

export function AttendanceHome() {
  const [search, setSearch] = useSearchParams();
  const date = search.get('date') ?? todayIst();
  const [rows, setRows] = useState<SectionRow[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ sections: SectionRow[] }>('GET', `/v1/attendance/sections?date=${date}`)
      .then((r) => setRows(r.sections))
      .catch((err) => setError(errorText(err)));
  }, [date]);

  const marked = rows?.filter((r) => r.dayStatus === 'submitted') ?? [];
  const due = rows?.filter((r) => !r.offReason && r.dayStatus !== 'submitted') ?? [];
  return (
    <div className="card">
      <h1>Attendance</h1>
      <AttendanceTabs />
      <div className="field" style={{ maxWidth: 220, marginTop: 12 }}>
        <label htmlFor="att-date">Date</label>
        <input
          id="att-date"
          type="date"
          max={todayIst()}
          value={date}
          onChange={(e) => setSearch({ date: e.target.value })}
        />
      </div>
      {error && <div className="error">{error}</div>}
      {rows && rows.length === 0 && (
        <div className="hint">
          You are not class teacher of any section. Admins set class teachers in Classes and
          teachers.
        </div>
      )}
      {rows && rows.length > 0 && (
        <>
          <div>
            {marked.length} of {marked.length + due.length} sections marked
            {marked.length > 0 &&
              ` · ${marked.reduce((t, r) => t + (r.absent ?? 0), 0)} absent, ${marked.reduce((t, r) => t + (r.late ?? 0), 0)} late, ${marked.reduce((t, r) => t + (r.leave ?? 0), 0)} on leave`}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Students</th>
                  <th>State</th>
                  <th>Absent</th>
                  <th>Late</th>
                  <th>Leave</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.className} {r.name}
                    </td>
                    <td>{r.students}</td>
                    <td>
                      {r.offReason ? (
                        <span className="hint">{r.offReason}</span>
                      ) : r.dayStatus === 'submitted' ? (
                        'Marked'
                      ) : (
                        <span className="error">Not marked</span>
                      )}
                    </td>
                    <td>{r.absent ?? ''}</td>
                    <td>{r.late ?? ''}</td>
                    <td>{r.leave ?? ''}</td>
                    <td>
                      <Link to={`/attendance/${r.id}?date=${date}`}>
                        {r.dayStatus === 'submitted' ? 'Open' : 'Mark'}
                      </Link>
                      {' · '}
                      <Link to={`/attendance/${r.id}/register?month=${date.slice(0, 7)}`}>
                        Register
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export function MarkAttendance() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const date = search.get('date') ?? todayIst();
  const [d, setD] = useState<SectionDay | null>(null);
  const [marks, setMarks] = useState<Record<string, { status: Status; dayPart: string }>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  function take(x: SectionDay) {
    setD(x);
    setMarks(
      Object.fromEntries(x.students.map((s) => [s.id, { status: s.status, dayPart: s.dayPart }])),
    );
  }

  useEffect(() => {
    api<SectionDay>('GET', `/v1/attendance/sections/${id}?date=${date}`)
      .then(take)
      .catch((err) => setError(errorText(err)));
  }, [id, date]);

  if (!d) return <div className="card">{error || 'Loading…'}</div>;

  const counts = Object.values(marks).reduce(
    (c, m) => ({ ...c, [m.status]: (c[m.status] ?? 0) + 1 }),
    {} as Record<string, number>,
  );

  async function submit() {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const res = await api<SectionDay>('PUT', `/v1/attendance/sections/${id}`, {
        date,
        marks: Object.entries(marks)
          .filter(([, m]) => m.status !== 'present')
          .map(([studentId, m]) => ({
            studentId,
            status: m.status,
            ...(m.status === 'half_day_leave'
              ? { dayPart: m.dayPart === 'full' ? 'first_half' : m.dayPart }
              : {}),
          })),
        ...(d!.needsReason ? { reason } : {}),
      });
      take(res);
      setReason('');
      setNote('Attendance saved.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <Link to={`/attendance?date=${date}`}>← Attendance</Link>
      <h1>
        {d.section.className} {d.section.name} ·{' '}
        {new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', {
          weekday: 'long',
          day: 'numeric',
          month: 'short',
        })}
      </h1>
      {!d.schoolDay && <div className="hint">Not a school day: {d.offReason}</div>}
      {d.day?.status === 'submitted' && (
        <div className="ok">
          Marked by {d.day.markedByName ?? 'staff'}
          {d.day.submittedAt
            ? ` at ${new Date(d.day.submittedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`
            : ''}
          .
        </div>
      )}
      {d.schoolDay && !d.canMark && (
        <div className="hint">
          You can see this day but not change it. Class teachers mark on the day; an Admin can
          correct earlier days.
        </div>
      )}
      <div className="hint">
        Everyone is present unless you mark them otherwise. {counts.absent ?? 0} absent ·{' '}
        {counts.late ?? 0} late · {(counts.leave ?? 0) + (counts.half_day_leave ?? 0)} on leave
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Roll</th>
              <th>Student</th>
              <th>Today</th>
            </tr>
          </thead>
          <tbody>
            {d.students.map((s) => {
              const m = marks[s.id]!;
              return (
                <tr key={s.id}>
                  <td>{s.rollNo ?? ''}</td>
                  <td>
                    {s.firstName} {s.lastName ?? ''}
                    {s.fromLeaveRequest && <div className="hint">Approved leave</div>}
                  </td>
                  <td>
                    <div
                      className="segmented"
                      role="radiogroup"
                      aria-label={`${s.firstName} attendance`}
                    >
                      {(['present', 'absent', 'late', 'leave', 'half_day_leave'] as Status[]).map(
                        (st) => (
                          <button
                            key={st}
                            type="button"
                            role="radio"
                            aria-checked={m.status === st}
                            className={m.status === st ? `on ${st}` : ''}
                            disabled={!d.canMark}
                            onClick={() => setMarks({ ...marks, [s.id]: { ...m, status: st } })}
                          >
                            {LABEL[st]}
                          </button>
                        ),
                      )}
                    </div>
                    {m.status === 'half_day_leave' && (
                      <select
                        aria-label={`${s.firstName} which half`}
                        value={m.dayPart === 'full' ? 'first_half' : m.dayPart}
                        disabled={!d.canMark}
                        onChange={(e) =>
                          setMarks({ ...marks, [s.id]: { ...m, dayPart: e.target.value } })
                        }
                        style={{ maxWidth: 200, marginTop: 4 }}
                      >
                        <option value="first_half">First half</option>
                        <option value="second_half">Second half</option>
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {d.canMark && d.needsReason && (
        <div className="field">
          <label htmlFor="att-reason">Reason for the correction</label>
          <input id="att-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {note && <div className="ok">{note}</div>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {d.canMark && (
        <div>
          <button
            className="primary"
            disabled={busy || (d.needsReason && reason.trim().length < 3)}
            onClick={() => void submit()}
          >
            {d.day?.status === 'submitted' ? 'Save changes' : 'Submit attendance'}
          </button>
        </div>
      )}
    </div>
  );
}

interface Register {
  section: { id: string; name: string; className: string };
  month: string;
  days: { date: string; offReason: string | null; marked: boolean }[];
  students: {
    id: string;
    firstName: string;
    lastName: string | null;
    rollNo: number | null;
    codes: Record<string, string>;
    present: number;
    workingDays: number;
    percent: number | null;
  }[];
}

export function AttendanceRegister() {
  const { id } = useParams();
  const [search, setSearch] = useSearchParams();
  const month = search.get('month') ?? todayIst().slice(0, 7);
  const [r, setR] = useState<Register | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<Register>('GET', `/v1/attendance/register?sectionId=${id}&month=${month}`)
      .then(setR)
      .catch((err) => setError(errorText(err)));
  }, [id, month]);

  if (!r) return <div className="card">{error || 'Loading…'}</div>;
  return (
    <div className="card">
      <Link to="/attendance">← Attendance</Link>
      <h1>
        Register: {r.section.className} {r.section.name}
      </h1>
      <div className="field" style={{ maxWidth: 220 }}>
        <label htmlFor="reg-month">Month</label>
        <input
          id="reg-month"
          type="month"
          value={month}
          onChange={(e) => setSearch({ month: e.target.value })}
        />
      </div>
      <div className="hint">
        P present · A absent · L late (counts as present) · Lv leave · H half-day leave. Grey days
        are holidays, weekends or still to come.
      </div>
      <div className="table-wrap">
        <table className="register">
          <thead>
            <tr>
              <th>Student</th>
              {r.days.map((d) => (
                <th
                  key={d.date}
                  className={d.offReason ? 'off' : undefined}
                  title={d.offReason ?? ''}
                >
                  {Number(d.date.slice(8))}
                </th>
              ))}
              <th>%</th>
            </tr>
          </thead>
          <tbody>
            {r.students.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.firstName} {s.lastName ?? ''}
                </td>
                {r.days.map((d) => (
                  <td
                    key={d.date}
                    className={`${d.offReason ? 'off' : ''} code-${s.codes[d.date] ?? ''}`}
                  >
                    {s.codes[d.date] ?? ''}
                  </td>
                ))}
                <td>{s.percent == null ? '-' : `${s.percent}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
