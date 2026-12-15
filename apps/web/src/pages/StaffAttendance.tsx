import { useEffect, useState } from 'react';
import { BASE, api, errorText, tabFromUrl } from '../api';
import { useSession } from '../session';
import { downloadCsv } from './Fees';
import { AttendanceTabs } from './Leave';

/* Staff attendance (FR-ATT-09): the office check-in screen, the daily list with hand
   corrections, the monthly register, and setting up screens and staff phones. */

type Status = 'present' | 'late' | 'absent' | 'leave' | 'half_day_leave' | 'off' | 'not_in';
interface DayRow {
  staffMemberId: string;
  name: string;
  jobTitle: string | null;
  status: Status;
  inAt: string | null;
  outAt: string | null;
  lateMinutes: number;
  source: 'qr' | 'office' | null;
  reason: string | null;
}
const LABEL: Record<Status, string> = {
  present: 'Present',
  late: 'Late',
  absent: 'Absent',
  leave: 'On leave',
  half_day_leave: 'Half day leave',
  off: 'Day off',
  not_in: 'Not in yet',
};
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const time = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString('en-IN', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Asia/Kolkata',
      })
    : '';

const TOKEN_KEY = 'attloc.checkinScreen';

/** Full-screen QR for the office PC or tablet. Opened once with ?token=…, then remembered. */
export function CheckinScreen() {
  const [token] = useState(() => {
    const fromLink = new URLSearchParams(window.location.search).get('token');
    if (fromLink) {
      localStorage.setItem(TOKEN_KEY, fromLink);
      window.history.replaceState(null, '', '/checkin-screen');
    }
    return fromLink ?? localStorage.getItem(TOKEN_KEY);
  });
  const [code, setCode] = useState<{
    schoolName: string;
    displayName: string;
    svg: string;
    changesInMs: number;
  } | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    if (!token) return;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const res = await fetch(`${BASE}/v1/checkin/display/code`, {
          headers: { 'x-display-token': token },
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message ?? 'The code could not be loaded.');
        setCode(data);
        setError('');
        timer = setTimeout(load, Math.min(data.changesInMs + 300, 30_000));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No connection.');
        timer = setTimeout(load, 5_000);
      }
    };
    void load();
    return () => clearTimeout(timer);
  }, [token]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  if (!token) {
    return (
      <div className="page narrow">
        <div className="card">
          <h1>Check-in screen</h1>
          <p>
            This screen is not set up. An Admin opens Attendance, Staff, Check-in setup, makes a
            screen and opens its link on this PC or tablet.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="checkin-screen">
      <h1>{code?.schoolName ?? 'Attloc'}</h1>
      <div className="checkin-clock">
        {now.toLocaleTimeString('en-IN', {
          hour: 'numeric',
          minute: '2-digit',
          second: '2-digit',
          timeZone: 'Asia/Kolkata',
        })}
      </div>
      {code && (
        <div
          className="checkin-qr"
          role="img"
          aria-label="Check-in code"
          dangerouslySetInnerHTML={{ __html: code.svg }}
        />
      )}
      <p>Open Attloc on your phone and tap Check in. The code changes every 30 seconds.</p>
      {error && <div className="error">{error}</div>}
      <div className="hint">{code?.displayName}</div>
    </div>
  );
}

type Tab = 'day' | 'register' | 'setup';

export function StaffAttendancePage() {
  const { roles } = useSession();
  const isAdmin = roles.includes('admin');
  const [tab, setTab] = useState<Tab>(() => tabFromUrl(['day', 'register', 'setup'], 'day'));
  const tabs: [Tab, string][] = [
    ['day', 'Today and earlier days'],
    ['register', 'Monthly register'],
    ...(isAdmin ? ([['setup', 'Check-in setup']] as [Tab, string][]) : []),
  ];
  return (
    <div className="card">
      <h1>Attendance</h1>
      <AttendanceTabs />
      <div
        className="segmented"
        role="group"
        aria-label="Staff attendance"
        style={{ margin: '12px 0' }}
      >
        {tabs.map(([k, label]) => (
          <button key={k} className={tab === k ? 'on choice' : 'choice'} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'day' && <StaffDay isAdmin={isAdmin} />}
      {tab === 'register' && <StaffRegister />}
      {tab === 'setup' && <CheckinSetup />}
    </div>
  );
}

function StaffDay({ isAdmin }: { isAdmin: boolean }) {
  const [date, setDate] = useState(todayIst());
  const [day, setDay] = useState<{ offReason: string | null; staff: DayRow[] } | null>(null);
  const [editing, setEditing] = useState<DayRow | null>(null);
  const [form, setForm] = useState({ status: 'present', inTime: '', outTime: '', reason: '' });
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ offReason: string | null; staff: DayRow[] }>(
      'GET',
      `/v1/staff-attendance/daily?date=${date}`,
    )
      .then(setDay)
      .catch((err) => setError(errorText(err)));
  }, [date, key]);
  const weekAgo = new Date(Date.parse(`${todayIst()}T00:00:00Z`) - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError('');
    try {
      await api('PUT', '/v1/staff-attendance', {
        staffMemberId: editing.staffMemberId,
        date,
        status: form.status,
        ...(form.inTime ? { inTime: form.inTime } : {}),
        ...(form.outTime ? { outTime: form.outTime } : {}),
        reason: form.reason,
      });
      setEditing(null);
      setKey((k) => k + 1);
    } catch (err) {
      setError(errorText(err));
    }
  }

  const count = (s: Status) => day?.staff.filter((x) => x.status === s).length ?? 0;
  return (
    <>
      <div className="field" style={{ maxWidth: 220 }}>
        <label htmlFor="sa-date">Date</label>
        <input
          id="sa-date"
          type="date"
          max={todayIst()}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      {error && <div className="error">{error}</div>}
      {day?.offReason && <div className="hint">{day.offReason} for staff.</div>}
      {day && (
        <div>
          {count('present') + count('late')} in ({count('late')} late) ·{' '}
          {count('leave') + count('half_day_leave')} on leave ·{' '}
          {date === todayIst() ? `${count('not_in')} not in yet` : `${count('absent')} absent`}
        </div>
      )}
      {day && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>State</th>
                <th>In</th>
                <th>Out</th>
                <th>How</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {day.staff.map((s) => (
                <tr key={s.staffMemberId}>
                  <td>
                    {s.name}
                    {s.jobTitle && <div className="hint">{s.jobTitle}</div>}
                  </td>
                  <td className={s.status === 'absent' || s.status === 'late' ? 'error' : ''}>
                    {LABEL[s.status]}
                    {s.status === 'late' && s.lateMinutes > 0 && ` (${s.lateMinutes} min)`}
                  </td>
                  <td>{time(s.inAt)}</td>
                  <td>{time(s.outAt)}</td>
                  <td>
                    {s.source === 'qr' ? 'QR scan' : s.source === 'office' ? 'By office' : ''}
                    {s.reason && <div className="hint">{s.reason}</div>}
                  </td>
                  <td>
                    {isAdmin && date >= weekAgo && (
                      <button
                        className="link"
                        onClick={() => {
                          setEditing(s);
                          setForm({
                            status:
                              s.status === 'not_in' || s.status === 'off' ? 'present' : s.status,
                            inTime: '',
                            outTime: '',
                            reason: '',
                          });
                        }}
                      >
                        Change
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <form onSubmit={save}>
          <h2>
            Change {editing.name}, {date.split('-').reverse().join('-')}
          </h2>
          <div className="field">
            <label htmlFor="sa-status">State</label>
            <select
              id="sa-status"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
            >
              {(['present', 'late', 'absent', 'leave', 'half_day_leave'] as const).map((k) => (
                <option key={k} value={k}>
                  {LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          {(form.status === 'present' ||
            form.status === 'late' ||
            form.status === 'half_day_leave') && (
            <div style={{ display: 'flex', gap: 12 }}>
              <div className="field">
                <label htmlFor="sa-in">In at</label>
                <input
                  id="sa-in"
                  type="time"
                  value={form.inTime}
                  onChange={(e) => setForm({ ...form, inTime: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sa-out">Out at</label>
                <input
                  id="sa-out"
                  type="time"
                  value={form.outTime}
                  onChange={(e) => setForm({ ...form, outTime: e.target.value })}
                />
              </div>
            </div>
          )}
          <div className="field">
            <label htmlFor="sa-reason">Reason (kept in the corrections log)</label>
            <input
              id="sa-reason"
              required
              minLength={3}
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
            />
          </div>
          <button className="primary" type="submit">
            Save
          </button>{' '}
          <button type="button" className="link" onClick={() => setEditing(null)}>
            Cancel
          </button>
        </form>
      )}
      <p className="hint">
        Staff check in by scanning the office screen with their registered phone. Approved leave
        shows here by itself. Admins can change the last 7 days, with a reason.
      </p>
    </>
  );
}

interface RegisterRow {
  staffMemberId: string;
  name: string;
  jobTitle: string | null;
  codes: string[];
  present: number;
  late: number;
  absent: number;
  leave: number;
  percent: number | null;
}

function StaffRegister() {
  const [month, setMonth] = useState(todayIst().slice(0, 7));
  const [reg, setReg] = useState<{
    dates: string[];
    workingDays: number;
    staff: RegisterRow[];
  } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ dates: string[]; workingDays: number; staff: RegisterRow[] }>(
      'GET',
      `/v1/staff-attendance/register?month=${month}`,
    )
      .then(setReg)
      .catch((err) => setError(errorText(err)));
  }, [month]);
  function exportCsv() {
    if (!reg) return;
    downloadCsv(
      `staff-register-${month}.csv`,
      [
        'Name',
        'Job title',
        ...reg.dates.map((d) => d.slice(8)),
        'Present',
        'Late',
        'Absent',
        'Leave',
        'Attendance %',
      ],
      reg.staff.map((s) => [
        s.name,
        s.jobTitle ?? '',
        ...s.codes,
        s.present,
        s.late,
        s.absent,
        s.leave,
        s.percent ?? '',
      ]),
    );
  }
  return (
    <>
      <div style={{ display: 'flex', gap: 12, alignItems: 'end' }}>
        <div className="field">
          <label htmlFor="sr-month">Month</label>
          <input
            id="sr-month"
            type="month"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
        </div>
        <button onClick={exportCsv} disabled={!reg?.staff.length} style={{ marginBottom: 12 }}>
          Download for Excel
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      {reg && (
        <>
          <div className="hint">
            {reg.workingDays} working days so far. P present, L late (counts as present), A absent,
            LV leave, HL half-day leave, - day off.
          </div>
          <div className="table-wrap">
            <table className="register">
              <thead>
                <tr>
                  <th>Name</th>
                  {reg.dates.map((d) => (
                    <th key={d}>{Number(d.slice(8))}</th>
                  ))}
                  <th>Present</th>
                  <th>%</th>
                </tr>
              </thead>
              <tbody>
                {reg.staff.map((s) => (
                  <tr key={s.staffMemberId}>
                    <td>{s.name}</td>
                    {s.codes.map((c, i) => (
                      <td key={i} className={c === 'A' ? 'error' : ''}>
                        {c}
                      </td>
                    ))}
                    <td>{s.present}</td>
                    <td>{s.percent ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

function CheckinSetup() {
  const [displays, setDisplays] = useState<
    { id: string; name: string; status: string; lastSeenAt: string | null }[]
  >([]);
  const [phones, setPhones] = useState<
    {
      id: string;
      staffName: string;
      deviceName: string | null;
      status: string;
      createdAt: string;
    }[]
  >([]);
  const [name, setName] = useState('Office tablet');
  const [link, setLink] = useState('');
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ displays: typeof displays }>('GET', '/v1/checkin/displays')
      .then((r) => setDisplays(r.displays))
      .catch((err) => setError(errorText(err)));
    api<{ devices: typeof phones }>('GET', '/v1/checkin/devices')
      .then((r) => setPhones(r.devices))
      .catch((err) => setError(errorText(err)));
  }, [key]);
  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
      setKey((k) => k + 1);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <>
      {error && <div className="error">{error}</div>}
      <h2>Phones waiting for approval</h2>
      <p className="hint">
        Each person checks in from one phone. When they set up Check in in the app, their phone
        shows here. Approve it only if it is their own phone.
      </p>
      {phones.filter((p) => p.status === 'pending_approval').length === 0 && (
        <div className="hint">No phones are waiting.</div>
      )}
      <ul className="picker">
        {phones
          .filter((p) => p.status === 'pending_approval')
          .map((p) => (
            <li key={p.id}>
              {p.staffName} · {p.deviceName ?? 'Phone'}{' '}
              <button
                className="primary"
                onClick={() =>
                  run(() => api('POST', `/v1/checkin/devices/${p.id}/decide`, { approve: true }))
                }
              >
                Approve
              </button>{' '}
              <button
                onClick={() =>
                  run(() => api('POST', `/v1/checkin/devices/${p.id}/decide`, { approve: false }))
                }
              >
                Refuse
              </button>
            </li>
          ))}
      </ul>
      <h2>Registered phones</h2>
      <ul className="picker">
        {phones
          .filter((p) => p.status === 'approved')
          .map((p) => (
            <li key={p.id}>
              {p.staffName} · {p.deviceName ?? 'Phone'}
            </li>
          ))}
      </ul>
      <h2>Check-in screens</h2>
      <p className="hint">
        A PC or tablet in the office shows the code. Make a screen, then open its link on that
        device once; it stays signed in as a screen only and can do nothing else.
      </p>
      <ul className="picker">
        {displays.map((d) => (
          <li key={d.id} className={d.status === 'off' ? 'muted' : ''}>
            {d.name} ·{' '}
            {d.status === 'off'
              ? 'switched off'
              : d.lastSeenAt
                ? `last seen ${new Date(d.lastSeenAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`
                : 'not opened yet'}{' '}
            {d.status === 'active' && (
              <button
                className="link"
                onClick={() => run(() => api('POST', `/v1/checkin/displays/${d.id}/off`))}
              >
                Switch off
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const r = await api<{ token: string }>('POST', '/v1/checkin/displays', { name });
            setLink(
              `${window.location.origin}/checkin-screen?token=${encodeURIComponent(r.token)}`,
            );
          });
        }}
        style={{ display: 'flex', gap: 12, alignItems: 'end' }}
      >
        <div className="field">
          <label htmlFor="cs-name">Screen name</label>
          <input
            id="cs-name"
            required
            minLength={2}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <button type="submit" style={{ marginBottom: 12 }}>
          Make a screen
        </button>
      </form>
      {link && (
        <div className="card" style={{ background: '#f2f8fb' }}>
          Open this link on the office PC or tablet. It is shown only once:
          <div>
            <a href={link} target="_blank" rel="noreferrer">
              {link}
            </a>
          </div>
        </div>
      )}
    </>
  );
}
