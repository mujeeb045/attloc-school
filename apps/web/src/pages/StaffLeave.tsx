import { useEffect, useState } from 'react';
import { AttachPicker, OpenFile } from '../Attach';
import { api, errorText } from '../api';
import { useSession } from '../session';
import { downloadCsv } from './Fees';
import { AttendanceTabs, leaveDays } from './Leave';

/* Staff leave (FR-ATT-08): my leave and balances, requests for Admins to decide (with a
   cover teacher for the sections of a class teacher who is away), who's away, leave types. */

interface LeaveType {
  id: string;
  code: string;
  name: string;
  daysPerYear: number;
  carryForwardMax: number;
  paid: boolean;
  halfDayAllowed: boolean;
  status: 'active' | 'off';
}
interface Balance {
  leaveTypeId: string;
  code: string;
  name: string;
  paid: boolean;
  entitled: number;
  carriedForward: number;
  adjusted: number;
  used: number;
  remaining: number;
  lossOfPay: number;
}
interface Request {
  id: string;
  staffMemberId: string;
  staffName: string;
  jobTitle: string | null;
  leaveTypeCode: string;
  leaveTypeName: string;
  fromDate: string;
  toDate: string;
  dayPart: 'full' | 'first_half' | 'second_half';
  days: number;
  lossOfPayDays: number;
  reason: string;
  hasAttachment?: boolean;
  status: 'waiting' | 'approved' | 'rejected' | 'cancelled' | 'recorded';
  decisionNote: string | null;
  decidedByName: string | null;
  covers: { sectionId: string; className: string; sectionName: string; coverName: string }[];
  classTeacherOf: { id: string; name: string; className: string }[];
}
interface Teacher {
  membershipId: string;
  name: string;
}

const STATUS: Record<Request['status'], string> = {
  waiting: 'Waiting',
  approved: 'Approved',
  rejected: 'Not approved',
  cancelled: 'Cancelled',
  recorded: 'Recorded',
};
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const endOfNextMonth = () => {
  const [y, m] = todayIst().split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
};
const dayText = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

type Tab = 'mine' | 'requests' | 'away' | 'types';

export function StaffLeavePage() {
  const { roles } = useSession();
  const isAdmin = roles.includes('admin');
  const office = isAdmin || roles.includes('accountant');
  const [tab, setTab] = useState<Tab>(office ? 'requests' : 'mine');
  const tabs: [Tab, string][] = [
    ...(office ? ([['requests', 'Requests']] as [Tab, string][]) : []),
    ['mine', 'My leave'],
    ['away', "Who's away"],
    ...(isAdmin ? ([['types', 'Leave types']] as [Tab, string][]) : []),
  ];
  return (
    <div className="card">
      <h1>Attendance</h1>
      <AttendanceTabs />
      <div className="segmented" role="group" aria-label="Staff leave" style={{ margin: '12px 0' }}>
        {tabs.map(([k, label]) => (
          <button key={k} className={tab === k ? 'on choice' : 'choice'} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'mine' && <MyLeave />}
      {tab === 'requests' && <Requests isAdmin={isAdmin} />}
      {tab === 'away' && <WhosAway />}
      {tab === 'types' && <LeaveTypes />}
    </div>
  );
}

function useTypes() {
  const [types, setTypes] = useState<LeaveType[]>([]);
  useEffect(() => {
    api<{ types: LeaveType[] }>('GET', '/v1/leave-types')
      .then((r) => setTypes(r.types))
      .catch(() => undefined);
  }, []);
  return [types, setTypes] as const;
}

function Balances({ staffMemberId }: { staffMemberId?: string }) {
  const [b, setB] = useState<{ yearStart: string | null; balances: Balance[] } | null>(null);
  useEffect(() => {
    api<{ yearStart: string | null; balances: Balance[] }>(
      'GET',
      `/v1/leave-balances${staffMemberId ? `?staffMemberId=${staffMemberId}` : ''}`,
    )
      .then(setB)
      .catch(() => undefined);
  }, [staffMemberId]);
  if (!b?.yearStart) return null;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Leave type</th>
            <th>For the year</th>
            <th>Carried over</th>
            <th>Changed by office</th>
            <th>Taken</th>
            <th>Left</th>
            <th>Without pay</th>
          </tr>
        </thead>
        <tbody>
          {b.balances.map((x) => (
            <tr key={x.leaveTypeId}>
              <td>
                {x.name} ({x.code})
              </td>
              <td>{x.paid ? x.entitled : '-'}</td>
              <td>{x.paid ? x.carriedForward : '-'}</td>
              <td>{x.paid ? x.adjusted : '-'}</td>
              <td>{x.used}</td>
              <td>
                <strong>{x.paid ? x.remaining : '-'}</strong>
              </td>
              <td>{x.lossOfPay || ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint">Leave year from {b.yearStart.split('-').reverse().join('-')}.</div>
    </div>
  );
}

function ApplyForm({
  types,
  staff,
  onSaved,
}: {
  types: LeaveType[];
  staff?: { id: string; name: string }[];
  onSaved: (r: Request) => void;
}) {
  const [f, setF] = useState({
    staffMemberId: '',
    leaveTypeId: '',
    fromDate: '',
    toDate: '',
    dayPart: 'full' as Request['dayPart'],
    reason: '',
  });
  const [letter, setLetter] = useState<string | null>(null);
  const [error, setError] = useState('');
  const active = types.filter((t) => t.status === 'active');
  const type = active.find((t) => t.id === f.leaveTypeId);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      onSaved(
        await api<Request>('POST', '/v1/staff-leave', {
          ...(f.staffMemberId ? { staffMemberId: f.staffMemberId } : {}),
          leaveTypeId: f.leaveTypeId,
          fromDate: f.fromDate,
          ...(f.dayPart === 'full' && f.toDate ? { toDate: f.toDate } : {}),
          dayPart: f.dayPart,
          reason: f.reason,
          ...(letter ? { attachmentFileId: letter } : {}),
        }),
      );
      setLetter(null);
      setF({ ...f, fromDate: '', toDate: '', reason: '', dayPart: 'full' });
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <form onSubmit={save}>
      {staff && (
        <div className="field">
          <label htmlFor="sl-who">Staff member</label>
          <select
            id="sl-who"
            required
            value={f.staffMemberId}
            onChange={(e) => setF({ ...f, staffMemberId: e.target.value })}
          >
            <option value="">Choose</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor="sl-type">Leave type</label>
        <select
          id="sl-type"
          required
          value={f.leaveTypeId}
          onChange={(e) => setF({ ...f, leaveTypeId: e.target.value, dayPart: 'full' })}
        >
          <option value="">Choose</option>
          {active.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.code})
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="sl-from">First day</label>
        <input
          id="sl-from"
          type="date"
          required
          value={f.fromDate}
          onChange={(e) => setF({ ...f, fromDate: e.target.value })}
        />
      </div>
      {type?.halfDayAllowed !== false && (
        <div className="field">
          <label htmlFor="sl-part">Leave for</label>
          <select
            id="sl-part"
            value={f.dayPart}
            onChange={(e) => setF({ ...f, dayPart: e.target.value as Request['dayPart'] })}
          >
            <option value="full">Full days</option>
            <option value="first_half">First half of one day</option>
            <option value="second_half">Second half of one day</option>
          </select>
        </div>
      )}
      {f.dayPart === 'full' && (
        <div className="field">
          <label htmlFor="sl-to">Last day (if more than one)</label>
          <input
            id="sl-to"
            type="date"
            min={f.fromDate}
            value={f.toDate}
            onChange={(e) => setF({ ...f, toDate: e.target.value })}
          />
        </div>
      )}
      <div className="field">
        <label htmlFor="sl-reason">Reason</label>
        <input
          id="sl-reason"
          required
          minLength={3}
          value={f.reason}
          onChange={(e) => setF({ ...f, reason: e.target.value })}
        />
      </div>
      <AttachPicker
        kind="leave_document"
        label="Add a letter or medical certificate (optional)"
        fileId={letter}
        onChange={setLetter}
      />
      <div className="hint">
        Sundays, Saturdays off and staff holidays are not counted. Days beyond what is left become
        leave without pay.
      </div>
      {error && <div className="error">{error}</div>}
      <button className="primary" type="submit">
        {staff ? 'Record leave' : 'Apply for leave'}
      </button>
    </form>
  );
}

function RequestTable({
  rows,
  children,
}: {
  rows: Request[];
  children: (r: Request) => React.ReactNode;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Who</th>
            <th>Type</th>
            <th>Days</th>
            <th>Reason</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={r.status === 'cancelled' ? 'muted' : ''}>
              <td>
                {r.staffName}
                {r.jobTitle && <div className="hint">{r.jobTitle}</div>}
              </td>
              <td>{r.leaveTypeCode}</td>
              <td>
                {leaveDays(r)}
                <div className="hint">
                  {dayText(r.days)}
                  {r.lossOfPayDays > 0 && `, ${r.lossOfPayDays} without pay`}
                </div>
              </td>
              <td>
                {r.reason}
                {r.hasAttachment && (
                  <>
                    {' '}
                    <OpenFile path={`/v1/staff-leave/${r.id}/attachment`} label="Letter" />
                  </>
                )}
              </td>
              <td>{children(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function stateText(r: Request) {
  return (
    <>
      {STATUS[r.status]}
      {r.decidedByName && r.status !== 'waiting' && r.status !== 'cancelled' && (
        <div className="hint">by {r.decidedByName}</div>
      )}
      {r.decisionNote && <div className="hint">{r.decisionNote}</div>}
      {r.covers.map((c) => (
        <div key={c.sectionId} className="hint">
          {c.className} {c.sectionName}: {c.coverName} covers
        </div>
      ))}
    </>
  );
}

function MyLeave() {
  const [types] = useTypes();
  const [rows, setRows] = useState<Request[] | null>(null);
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ requests: Request[] }>('GET', '/v1/staff-leave?mine=1')
      .then((r) => setRows(r.requests))
      .catch((err) => setError(errorText(err)));
  }, [key]);
  async function cancel(r: Request) {
    setError('');
    try {
      await api('POST', `/v1/staff-leave/${r.id}/cancel`);
      setKey((k) => k + 1);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <>
      <h2>What I have left</h2>
      <Balances key={key} />
      <h2>Apply for leave</h2>
      <ApplyForm types={types} onSaved={() => setKey((k) => k + 1)} />
      <h2>My requests</h2>
      {error && <div className="error">{error}</div>}
      {rows && rows.length === 0 && <div className="hint">No leave yet.</div>}
      {rows && rows.length > 0 && (
        <RequestTable rows={rows}>
          {(r) => (
            <>
              {stateText(r)}
              {(r.status === 'waiting' ||
                (r.status !== 'cancelled' &&
                  r.status !== 'rejected' &&
                  r.fromDate > todayIst())) && (
                <button className="link" onClick={() => cancel(r)}>
                  Cancel
                </button>
              )}
            </>
          )}
        </RequestTable>
      )}
    </>
  );
}

function Decide({
  r,
  teachers,
  onDone,
}: {
  r: Request;
  teachers: Teacher[];
  onDone: (r: Request) => void;
}) {
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function decide(approve: boolean) {
    setError('');
    try {
      onDone(
        await api<Request>('POST', `/v1/staff-leave/${r.id}/decide`, {
          approve,
          ...(note.trim() ? { note: note.trim() } : {}),
          covers: approve
            ? Object.entries(covers)
                .filter(([, m]) => m)
                .map(([sectionId, coverMembershipId]) => ({ sectionId, coverMembershipId }))
            : [],
        }),
      );
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div>
      {r.classTeacherOf.map((s) => (
        <div key={s.id} className="field">
          <label htmlFor={`cover-${r.id}-${s.id}`}>
            Cover teacher for {s.className} {s.name}
          </label>
          <select
            id={`cover-${r.id}-${s.id}`}
            value={covers[s.id] ?? ''}
            onChange={(e) => setCovers({ ...covers, [s.id]: e.target.value })}
          >
            <option value="">No cover (office marks)</option>
            {teachers
              .filter((t) => t.name !== r.staffName)
              .map((t) => (
                <option key={t.membershipId} value={t.membershipId}>
                  {t.name}
                </option>
              ))}
          </select>
        </div>
      ))}
      {rejecting ? (
        <>
          <input
            aria-label="Why not approved"
            placeholder="Why not approved"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />{' '}
          <button disabled={!note.trim()} onClick={() => decide(false)}>
            Not approve
          </button>{' '}
          <button className="link" onClick={() => setRejecting(false)}>
            Back
          </button>
        </>
      ) : (
        <>
          <button className="primary" onClick={() => decide(true)}>
            Approve
          </button>{' '}
          <button onClick={() => setRejecting(true)}>Not approve</button>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function Requests({ isAdmin }: { isAdmin: boolean }) {
  const [types] = useTypes();
  const [waiting, setWaiting] = useState<Request[] | null>(null);
  const [all, setAll] = useState<Request[] | null>(null);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [staff, setStaff] = useState<{ id: string; name: string; status: string }[]>([]);
  const [recording, setRecording] = useState(false);
  const [range, setRange] = useState({
    from: `${todayIst().slice(0, 7)}-01`,
    to: endOfNextMonth(),
  });
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ requests: Request[] }>('GET', '/v1/staff-leave?status=waiting')
      .then((r) => setWaiting(r.requests))
      .catch((err) => setError(errorText(err)));
  }, [key]);
  useEffect(() => {
    api<{ requests: Request[] }>('GET', `/v1/staff-leave?from=${range.from}&to=${range.to}`)
      .then((r) => setAll(r.requests))
      .catch((err) => setError(errorText(err)));
  }, [range, key]);
  useEffect(() => {
    if (!isAdmin) return;
    api<Teacher[]>('GET', '/v1/staff/teachers')
      .then(setTeachers)
      .catch(() => undefined);
    api<{ id: string; name: string; status: string }[]>('GET', '/v1/staff')
      .then((s) => setStaff(s.filter((x) => x.status === 'active')))
      .catch(() => undefined);
  }, [isAdmin]);

  function exportCsv() {
    downloadCsv(
      `staff-leave-${range.from}-to-${range.to}.csv`,
      [
        'Name',
        'Job title',
        'Leave type',
        'From',
        'To',
        'Part',
        'Days',
        'Without pay',
        'Reason',
        'State',
      ],
      (all ?? [])
        .filter((r) => r.status === 'approved' || r.status === 'recorded')
        .map((r) => [
          r.staffName,
          r.jobTitle ?? '',
          r.leaveTypeName,
          r.fromDate,
          r.toDate,
          r.dayPart === 'full' ? 'Full' : r.dayPart === 'first_half' ? 'First half' : 'Second half',
          r.days,
          r.lossOfPayDays,
          r.reason,
          STATUS[r.status],
        ]),
    );
  }

  return (
    <>
      <h2>Waiting for approval</h2>
      {error && <div className="error">{error}</div>}
      {waiting && waiting.length === 0 && <div className="hint">No staff leave is waiting.</div>}
      {waiting && waiting.length > 0 && (
        <RequestTable rows={waiting}>
          {(r) =>
            isAdmin ? (
              <Decide r={r} teachers={teachers} onDone={() => setKey((k) => k + 1)} />
            ) : (
              'Waiting for an Admin'
            )
          }
        </RequestTable>
      )}
      {isAdmin && (
        <>
          {!recording ? (
            <div style={{ marginTop: 12 }}>
              <button onClick={() => setRecording(true)}>Record leave for a staff member</button>
            </div>
          ) : (
            <>
              <h2>Record leave</h2>
              <p className="hint">
                For leave asked for by phone, or for staff who do not sign in (drivers, ayahs). It
                is approved straight away.
              </p>
              <ApplyForm
                types={types}
                staff={staff}
                onSaved={() => {
                  setRecording(false);
                  setKey((k) => k + 1);
                }}
              />
            </>
          )}
        </>
      )}
      <h2>All staff leave</h2>
      <div style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
        <div className="field">
          <label htmlFor="sl-range-from">From</label>
          <input
            id="sl-range-from"
            type="date"
            value={range.from}
            onChange={(e) => setRange({ ...range, from: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="sl-range-to">To</label>
          <input
            id="sl-range-to"
            type="date"
            value={range.to}
            onChange={(e) => setRange({ ...range, to: e.target.value })}
          />
        </div>
        <button onClick={exportCsv} disabled={!all?.length} style={{ marginBottom: 12 }}>
          Download for Excel
        </button>
      </div>
      {all && all.length === 0 && <div className="hint">No leave in these dates.</div>}
      {all && all.length > 0 && <RequestTable rows={all}>{stateText}</RequestTable>}
    </>
  );
}

function WhosAway() {
  const [month, setMonth] = useState(todayIst().slice(0, 7));
  const [away, setAway] = useState<
    | {
        id: string;
        staffName: string;
        leaveTypeCode: string;
        fromDate: string;
        toDate: string;
        dayPart: Request['dayPart'];
      }[]
    | null
  >(null);
  useEffect(() => {
    api<{ away: NonNullable<typeof away> }>('GET', `/v1/staff-leave/away?month=${month}`)
      .then((r) => setAway(r.away))
      .catch(() => undefined);
  }, [month]);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dates = Array.from(
    { length: days },
    (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`,
  );
  const onDay = (d: string) => (away ?? []).filter((a) => a.fromDate <= d && a.toDate >= d);
  return (
    <>
      <div className="field" style={{ maxWidth: 220 }}>
        <label htmlFor="away-month">Month</label>
        <input
          id="away-month"
          type="month"
          value={month}
          onChange={(e) => e.target.value && setMonth(e.target.value)}
        />
      </div>
      {away && away.length === 0 && <div className="hint">Nobody is on leave this month.</div>}
      {away && away.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Away</th>
              </tr>
            </thead>
            <tbody>
              {dates
                .filter((d) => onDay(d).length > 0)
                .map((d) => (
                  <tr key={d}>
                    <td>
                      {new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', {
                        weekday: 'short',
                        day: 'numeric',
                        month: 'short',
                        timeZone: 'UTC',
                      })}
                    </td>
                    <td>
                      {onDay(d)
                        .map(
                          (a) =>
                            `${a.staffName} (${a.leaveTypeCode}${a.dayPart === 'full' ? '' : a.dayPart === 'first_half' ? ', first half' : ', second half'})`,
                        )
                        .join(', ')}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function LeaveTypes() {
  const [types, setTypes] = useTypes();
  const [form, setForm] = useState({
    name: '',
    code: '',
    daysPerYear: '',
    carryForwardMax: '0',
    paid: true,
  });
  const [error, setError] = useState('');
  async function patch(t: LeaveType, change: Partial<LeaveType>) {
    setError('');
    try {
      const n = await api<LeaveType>('PATCH', `/v1/leave-types/${t.id}`, change);
      setTypes((ts) => ts.map((x) => (x.id === t.id ? n : x)));
    } catch (err) {
      setError(errorText(err));
    }
  }
  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const n = await api<LeaveType>('POST', '/v1/leave-types', {
        name: form.name,
        code: form.code,
        daysPerYear: Number(form.daysPerYear || 0),
        carryForwardMax: Number(form.carryForwardMax || 0),
        paid: form.paid,
      });
      setTypes((ts) => [...ts, n]);
      setForm({ name: '', code: '', daysPerYear: '', carryForwardMax: '0', paid: true });
    } catch (err) {
      setError(errorText(err));
    }
  }
  const num = (t: LeaveType, k: 'daysPerYear' | 'carryForwardMax') => (
    <input
      type="number"
      min={0}
      step={0.5}
      style={{ width: 80 }}
      aria-label={`${t.code} ${k === 'daysPerYear' ? 'days a year' : 'carry over'}`}
      defaultValue={t[k]}
      onBlur={(e) => Number(e.target.value) !== t[k] && patch(t, { [k]: Number(e.target.value) })}
    />
  );
  return (
    <>
      <p className="hint">
        Days a year apply from the next leave year to people who already have a balance; change one
        person's balance from their requests if needed.
      </p>
      {error && <div className="error">{error}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Leave type</th>
              <th>Days a year</th>
              <th>Most carried over</th>
              <th>Paid</th>
              <th>Half days</th>
              <th>In use</th>
            </tr>
          </thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.id} className={t.status === 'off' ? 'muted' : ''}>
                <td>
                  {t.name} ({t.code})
                </td>
                <td>{t.paid ? num(t, 'daysPerYear') : '-'}</td>
                <td>{t.paid ? num(t, 'carryForwardMax') : '-'}</td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t.code} paid`}
                    checked={t.paid}
                    onChange={(e) => patch(t, { paid: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t.code} half days`}
                    checked={t.halfDayAllowed}
                    onChange={(e) => patch(t, { halfDayAllowed: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t.code} in use`}
                    checked={t.status === 'active'}
                    onChange={(e) => patch(t, { status: e.target.checked ? 'active' : 'off' })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2>Add a leave type</h2>
      <form
        onSubmit={add}
        style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}
      >
        <div className="field">
          <label htmlFor="lt-name">Name</label>
          <input
            id="lt-name"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="lt-code">Short code</label>
          <input
            id="lt-code"
            required
            maxLength={8}
            style={{ width: 90 }}
            value={form.code}
            onChange={(e) => setForm({ ...form, code: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="lt-days">Days a year</label>
          <input
            id="lt-days"
            type="number"
            min={0}
            step={0.5}
            style={{ width: 90 }}
            value={form.daysPerYear}
            onChange={(e) => setForm({ ...form, daysPerYear: e.target.value })}
          />
        </div>
        <div className="field">
          <label>
            <input
              type="checkbox"
              checked={form.paid}
              onChange={(e) => setForm({ ...form, paid: e.target.checked })}
            />{' '}
            Paid
          </label>
        </div>
        <button type="submit" style={{ marginBottom: 12 }}>
          Add
        </button>
      </form>
    </>
  );
}
