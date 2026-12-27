import { useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router';
import { formatRupees } from '@attloc/shared';
import { AttachPicker } from '../Attach';
import { api, errorText } from '../api';
import { ConsentForm, PrivacySettings, useConsent } from './Privacy';
import { useSession } from '../session';
import { formatDate } from './Fees';
import { StudentLeave } from './Leave';
import { PayOnline } from './PayOnline';
import { CATEGORY, CONCERN_STATUS, ConcernThread, Inbox, type ConcernRow } from './Messages';

/* Parent web screens (CHG-07, FR-DSH-02, FR-ATT-04, FR-ATT-07, FR-NOT-12). */

export interface Child {
  id: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  className: string | null;
  sectionName: string | null;
  attendance: {
    month: string;
    percent: number | null;
    present: number;
    workingDays: number;
    absentToday: boolean;
  };
  outstandingPaise: number;
  overduePaise: number;
  nextDue: { label: string; dueOn: string; outstandingPaise: number } | null;
}

const fullName = (c: Pick<Child, 'firstName' | 'lastName'>) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ');

function useChildren() {
  const [kids, setKids] = useState<Child[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Child[]>('GET', '/v1/parent/children')
      .then(setKids)
      .catch((err) => setError(errorText(err)));
  }, []);
  return { kids, error };
}

export function ParentShell({
  children,
  privacy,
}: {
  children: React.ReactNode;
  privacy?: boolean;
}) {
  const { me, schoolId, signOut } = useSession();
  const school = me?.memberships.find((m) => m.schoolId === schoolId);
  const consent = useConsent(schoolId);
  let body: React.ReactNode = children;
  if (!consent.info) body = <div className="card">{consent.error || 'Loading…'}</div>;
  else if (consent.info.needed) body = <ConsentForm info={consent.info} onDone={consent.reload} />;
  else if (privacy) body = <PrivacySettings info={consent.info} onChange={consent.reload} />;
  return (
    <div className="page">
      <div className="topbar">
        <div className="title">Attloc · {school?.schoolName}</div>
        <nav className="nav" aria-label="Main">
          <NavLink to="/children" end>
            My children
          </NavLink>
          <NavLink to="/notices">Notices</NavLink>
          <NavLink to="/concerns">Concerns</NavLink>
          <NavLink to="/privacy">Privacy</NavLink>
          <NavLink to="/help">Help</NavLink>
          {me && me.memberships.length > 1 && <Link to="/schools">Switch school</Link>}
          <button className="link" onClick={() => void signOut()}>
            Sign out
          </button>
        </nav>
      </div>
      {body}
    </div>
  );
}

/** Parent home: each child's month, next due and quick links (FR-DSH-02). */
export function ParentHome() {
  const { kids, error } = useChildren();
  if (!kids) return <div className="card">{error || 'Loading…'}</div>;
  if (kids.length === 0) {
    return (
      <div className="card">
        No children are linked to your number at this school. Please ask the school office.
      </div>
    );
  }
  return (
    <>
      {kids.map((k) => (
        <div className="card" key={k.id}>
          <h2>{fullName(k)}</h2>
          <div className="hint">
            Class {k.className ?? '—'} {k.sectionName ?? ''} · Adm. no {k.admissionNo}
          </div>
          {k.attendance.absentToday && (
            <div className="notice">{k.firstName} was marked absent today.</div>
          )}
          <div className="tiles">
            <div className="tile">
              <div className="hint">Attendance this month</div>
              <div className="big">
                {k.attendance.percent === null ? '—' : `${k.attendance.percent}%`}
              </div>
              <div className="hint">
                {k.attendance.present} of {k.attendance.workingDays} school days
              </div>
            </div>
            <div className="tile">
              <div className="hint">Next fee due</div>
              {k.nextDue ? (
                <>
                  <div className="big">{formatRupees(k.nextDue.outstandingPaise)}</div>
                  <div className={k.overduePaise > 0 ? 'error' : 'hint'}>
                    {k.nextDue.label}, {k.overduePaise > 0 ? 'was due' : 'due'}{' '}
                    {formatDate(k.nextDue.dueOn)}
                  </div>
                </>
              ) : (
                <div className="big">Nothing due</div>
              )}
            </div>
          </div>
          <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
            <Link className="button" to={`/children/${k.id}/attendance`}>
              Attendance
            </Link>
            <Link className="button" to={`/children/${k.id}/fees`}>
              Fees and receipts
            </Link>
            <Link className="button" to={`/children/${k.id}/leave`}>
              Leave
            </Link>
          </div>
        </div>
      ))}
    </>
  );
}

function ChildTitle({ id, what }: { id: string; what: string }) {
  const { kids } = useChildren();
  const k = kids?.find((x) => x.id === id);
  return (
    <>
      <Link to="/children">← My children</Link>
      <h1>
        {what}
        {k ? `: ${fullName(k)}` : ''}
      </h1>
    </>
  );
}

const STATUS_TEXT: Record<string, string> = {
  present: 'Present',
  absent: 'Absent',
  late: 'Late',
  leave: 'Leave',
  half_day: 'Half day',
  not_marked: 'Not marked',
  off: 'No school',
};

const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

/** Attendance calendar for one month (FR-ATT-04). */
export function ChildAttendance() {
  const { id } = useParams();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<{
    days: { date: string; status: string; note: string | null }[];
    percent: number | null;
    present: number;
    workingDays: number;
  } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<typeof data>('GET', `/v1/parent/children/${id}/attendance?month=${month}`)
      .then(setData)
      .catch((err) => setError(errorText(err)));
  }, [id, month]);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // weeks start on Monday
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDate = new Map(data?.days.map((d) => [d.date, d]) ?? []);
  const cells = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysIn }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  return (
    <div className="card">
      <ChildTitle id={id!} what="Attendance" />
      <div className="row" style={{ gap: 12, alignItems: 'center' }}>
        <button onClick={() => setMonth(shiftMonth(month, -1))}>← Earlier</button>
        <strong>
          {first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
        </strong>
        <button
          onClick={() => setMonth(shiftMonth(month, 1))}
          disabled={month >= new Date().toISOString().slice(0, 7)}
        >
          Later →
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      {data && (
        <p>
          {data.percent === null
            ? 'No school days marked yet this month.'
            : `${data.percent}% · present ${data.present} of ${data.workingDays} school days`}
        </p>
      )}
      <div className="calendar" role="grid" aria-label="Attendance calendar">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="cal-head">
            {d}
          </div>
        ))}
        {cells.map((date, i) => {
          if (!date) return <div key={`x${i}`} />;
          const day = byDate.get(date);
          const status = day?.status ?? 'future';
          return (
            <div
              key={date}
              className={`cal-day ${status}`}
              title={day ? `${STATUS_TEXT[status]}${day.note ? `: ${day.note}` : ''}` : ''}
            >
              <span>{Number(date.slice(8))}</span>
              {day && day.status !== 'not_marked' && day.status !== 'off' && (
                <small>{STATUS_TEXT[status]}</small>
              )}
              {day?.status === 'off' && day.note?.startsWith('Holiday') && <small>Holiday</small>}
            </div>
          );
        })}
      </div>
      <p className="hint">
        Late counts as present. Leave and absence do not; a half-day leave counts as half.
      </p>
    </div>
  );
}

interface ParentFees {
  balancePaise: number;
  overduePaise: number;
  dues: {
    id: string;
    label: string;
    dueOn: string;
    yearLabel: string;
    amountPaise: number;
    lateFeePaise: number;
    paidPaise: number;
    concessionPaise: number;
    outstandingPaise: number;
    status: string;
  }[];
  payments: {
    id: string;
    paidOn: string;
    mode: string;
    amountPaise: number;
    status: string;
    receiptId: string | null;
    receiptNo: string | null;
  }[];
}

/** Dues and receipts (parent web: fees and ledger). */
export function ChildFees() {
  const { id } = useParams();
  const [f, setF] = useState<ParentFees | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<ParentFees>('GET', `/v1/parent/children/${id}/fees`)
      .then(setF)
      .catch((err) => setError(errorText(err)));
  }, [id]);
  return (
    <div className="card">
      <ChildTitle id={id!} what="Fees" />
      {error && <div className="error">{error}</div>}
      {f && (
        <>
          <p>
            Balance <strong>{formatRupees(Math.max(0, f.balancePaise))}</strong>
            {f.overduePaise > 0 && (
              <span className="error"> · {formatRupees(f.overduePaise)} overdue</span>
            )}
          </p>
          <PayOnline studentId={id!} />
          <h2>Dues</h2>
          {f.dues.length === 0 ? (
            <div className="hint">No fees billed yet.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Fee</th>
                    <th>Due on</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th style={{ textAlign: 'right' }}>Paid</th>
                    <th style={{ textAlign: 'right' }}>To pay</th>
                  </tr>
                </thead>
                <tbody>
                  {f.dues.map((d) => (
                    <tr key={d.id}>
                      <td>
                        {d.label}
                        <div className="hint">{d.yearLabel}</div>
                      </td>
                      <td>{formatDate(d.dueOn)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {formatRupees(d.amountPaise + d.lateFeePaise)}
                        {d.lateFeePaise > 0 && (
                          <div className="hint">incl. late fee {formatRupees(d.lateFeePaise)}</div>
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {formatRupees(d.paidPaise + d.concessionPaise)}
                      </td>
                      <td style={{ textAlign: 'right' }}>{formatRupees(d.outstandingPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h2>Payments</h2>
          {f.payments.length === 0 ? (
            <div className="hint">No payments yet.</div>
          ) : (
            <ul className="inbox">
              {f.payments.map((p) => (
                <li key={p.id} className={p.status === 'cancelled' ? 'muted' : ''}>
                  {formatDate(p.paidOn)} · {formatRupees(p.amountPaise)}
                  {p.status === 'cancelled' && ' · cancelled'}
                  {p.receiptId && (
                    <>
                      {' · '}
                      <Link to={`/receipts/${p.receiptId}`}>Receipt {p.receiptNo}</Link>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function ChildLeave() {
  const { id } = useParams();
  return (
    <div className="card">
      <ChildTitle id={id!} what="Leave" />
      <StudentLeave studentId={id!} canRecord={false} asParent />
    </div>
  );
}

export function ParentNotices() {
  return (
    <div className="card">
      <h1>Notices</h1>
      <Inbox />
    </div>
  );
}

/** Raise a concern about a child, and follow the replies (FR-NOT-12). */
export function ParentConcerns() {
  const { kids } = useChildren();
  const [rows, setRows] = useState<ConcernRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    studentId: '',
    category: 'academics',
    title: '',
    description: '',
  });
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => {
    api<{ concerns: ConcernRow[] }>('GET', '/v1/concerns?status=all')
      .then((r) => setRows(r.concerns))
      .catch((err) => setError(errorText(err)));
  }, [key]);

  async function raise(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const c = await api<{ id: string }>('POST', '/v1/concerns', {
        ...form,
        studentId: form.studentId || kids?.[0]?.id,
        ...(photo ? { photoFileId: photo } : {}),
      });
      setAdding(false);
      setPhoto(null);
      setForm({ studentId: '', category: 'academics', title: '', description: '' });
      setOpen(c.id);
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (open) {
    return (
      <div className="card">
        <ConcernThread
          id={open}
          asParent
          onBack={() => {
            setOpen(null);
            setKey((k) => k + 1);
          }}
        />
      </div>
    );
  }
  return (
    <div className="card">
      <h1>Concerns</h1>
      <p className="hint">
        Tell the school about a worry: it goes to the class teacher, and to the principal if no one
        replies within 2 days.
      </p>
      {error && <div className="error">{error}</div>}
      {!adding && (
        <div>
          <button className="primary" onClick={() => setAdding(true)}>
            Raise a concern
          </button>
        </div>
      )}
      {adding && (
        <form onSubmit={raise}>
          {kids && kids.length > 1 && (
            <div className="field">
              <label htmlFor="pc-child">Child</label>
              <select
                id="pc-child"
                value={form.studentId}
                onChange={(e) => setForm({ ...form, studentId: e.target.value })}
              >
                {kids.map((k) => (
                  <option key={k.id} value={k.id}>
                    {fullName(k)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="pc-cat">About</label>
            <select
              id="pc-cat"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            >
              {Object.entries(CATEGORY).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pc-title">In a few words</label>
            <input
              id="pc-title"
              required
              minLength={3}
              maxLength={120}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="pc-desc">What happened</label>
            <textarea
              id="pc-desc"
              rows={4}
              required
              minLength={10}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <AttachPicker
            kind="photo"
            photosOnly
            label="Add a photo (optional)"
            fileId={photo}
            onChange={setPhoto}
          />
          <button className="primary" type="submit">
            Send to the school
          </button>{' '}
          <button type="button" className="link" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </form>
      )}
      {rows && rows.length === 0 && !adding && (
        <p className="hint">You have not raised any concerns.</p>
      )}
      {rows && rows.length > 0 && (
        <ul className="inbox">
          {rows.map((c) => (
            <li key={c.id}>
              <button className="link" onClick={() => setOpen(c.id)}>
                {c.title}
              </button>
              <div className="hint">
                {c.studentName} · {CATEGORY[c.category]} · {CONCERN_STATUS[c.status]}
                {c.firstReplyAt ? '' : ' · waiting for a reply'}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
