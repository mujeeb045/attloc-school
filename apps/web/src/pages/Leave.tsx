import { useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router';
import { AttachPicker, OpenFile } from '../Attach';
import { api, errorText } from '../api';
import { useSession } from '../session';

/* Student leave (FR-ATT-07): requests list for class teachers and the office, and the
   leave section of a student's profile where staff record a leave a parent phoned in. */

export interface LeaveRequest {
  id: string;
  studentId: string;
  studentName: string;
  fromDate: string;
  toDate: string;
  dayPart: 'full' | 'first_half' | 'second_half';
  reason: string;
  hasAttachment?: boolean;
  status: 'waiting' | 'approved' | 'rejected' | 'cancelled' | 'recorded';
  appliedVia: 'app' | 'web' | 'office';
  appliedByName: string | null;
  decisionNote: string | null;
  className: string | null;
  sectionName: string | null;
}

const STATUS: Record<LeaveRequest['status'], string> = {
  waiting: 'Waiting',
  approved: 'Approved',
  rejected: 'Not approved',
  cancelled: 'Cancelled',
  recorded: 'Recorded',
};

const showDate = (d: string) => d.split('-').reverse().join('-');

export function leaveDays(r: Pick<LeaveRequest, 'fromDate' | 'toDate' | 'dayPart'>) {
  if (r.dayPart !== 'full') {
    return `${showDate(r.fromDate)} (${r.dayPart === 'first_half' ? 'first half' : 'second half'})`;
  }
  return r.fromDate === r.toDate
    ? showDate(r.fromDate)
    : `${showDate(r.fromDate)} to ${showDate(r.toDate)}`;
}

/** Tabs shared by the attendance pages. */
export function AttendanceTabs() {
  const { roles } = useSession();
  const office = roles.includes('admin') || roles.includes('accountant');
  return (
    <nav className="tabs" aria-label="Attendance">
      <NavLink end to="/attendance" className={({ isActive }) => (isActive ? 'active' : '')}>
        Sections
      </NavLink>
      {office && (
        <NavLink to="/attendance/staff" className={({ isActive }) => (isActive ? 'active' : '')}>
          Staff
        </NavLink>
      )}
      <NavLink to="/attendance/leave" className={({ isActive }) => (isActive ? 'active' : '')}>
        Student leave
      </NavLink>
      <NavLink
        to="/attendance/staff-leave"
        className={({ isActive }) => (isActive ? 'active' : '')}
      >
        Staff leave
      </NavLink>
    </nav>
  );
}

/** Approve or reject buttons, with the note a rejection needs. */
function Decide({ r, onDone }: { r: LeaveRequest; onDone: (r: LeaveRequest) => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function decide(approve: boolean) {
    setError('');
    try {
      onDone(
        await api<LeaveRequest>('POST', `/v1/leave-requests/${r.id}/decide`, {
          approve,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      );
    } catch (err) {
      setError(errorText(err));
    }
  }
  if (rejecting) {
    return (
      <div>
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
        {error && <div className="error">{error}</div>}
      </div>
    );
  }
  return (
    <div>
      <button className="primary" onClick={() => decide(true)}>
        Approve
      </button>{' '}
      <button onClick={() => setRejecting(true)}>Not approve</button>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

export function LeaveRequestsPage() {
  const [status, setStatus] = useState<'waiting' | 'all'>('waiting');
  const [rows, setRows] = useState<LeaveRequest[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setRows(null);
    api<{ requests: LeaveRequest[] }>('GET', `/v1/leave-requests?status=${status}`)
      .then((r) => setRows(r.requests))
      .catch((err) => setError(errorText(err)));
  }, [status]);

  const replace = (n: LeaveRequest) =>
    setRows((rs) => rs?.map((r) => (r.id === n.id ? n : r)) ?? null);

  return (
    <div className="card">
      <h1>Attendance</h1>
      <AttendanceTabs />
      <div className="segmented" role="group" aria-label="Show" style={{ margin: '12px 0' }}>
        <button
          className={status === 'waiting' ? 'on choice' : 'choice'}
          onClick={() => setStatus('waiting')}
        >
          Waiting for approval
        </button>
        <button
          className={status === 'all' ? 'on choice' : 'choice'}
          onClick={() => setStatus('all')}
        >
          All
        </button>
      </div>
      <p className="hint">
        Parents apply in the app or on the web. Approved days show as Leave when attendance is
        marked, and no absence alert goes out. To record a leave a parent asked for by phone, open
        the student's profile.
      </p>
      {error && <div className="error">{error}</div>}
      {rows && rows.length === 0 && (
        <div className="hint">
          {status === 'waiting' ? 'No leave is waiting for approval.' : 'No leave requests yet.'}
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Student</th>
                <th>Class</th>
                <th>Days</th>
                <th>Reason</th>
                <th>Asked by</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/students/${r.studentId}`}>{r.studentName}</Link>
                  </td>
                  <td>
                    {r.className} {r.sectionName}
                  </td>
                  <td>{leaveDays(r)}</td>
                  <td>
                    {r.reason}
                    {r.hasAttachment && (
                      <>
                        {' '}
                        <OpenFile path={`/v1/leave-requests/${r.id}/attachment`} label="Note" />
                      </>
                    )}
                  </td>
                  <td>
                    {r.appliedByName ?? ''}
                    {r.appliedVia === 'office' ? ' (school)' : ''}
                  </td>
                  <td>
                    {r.status === 'waiting' ? (
                      <Decide r={r} onDone={replace} />
                    ) : (
                      <>
                        {STATUS[r.status]}
                        {r.decisionNote && <div className="hint">{r.decisionNote}</div>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Leave section of a student's profile. */
export function StudentLeave({
  studentId,
  canRecord,
  asParent = false,
}: {
  studentId: string;
  canRecord: boolean;
  /** A parent applies (it waits for the teacher) and may cancel before it starts. */
  asParent?: boolean;
}) {
  const [rows, setRows] = useState<LeaveRequest[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({
    fromDate: '',
    toDate: '',
    dayPart: 'full' as LeaveRequest['dayPart'],
    reason: '',
  });
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ requests: LeaveRequest[] }>('GET', `/v1/leave-requests?studentId=${studentId}`)
      .then((r) => setRows(r.requests))
      .catch((err) => setError(errorText(err)));
  }, [studentId]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const r = await api<LeaveRequest>('POST', `/v1/students/${studentId}/leave`, {
        fromDate: form.fromDate,
        ...(form.dayPart === 'full' && form.toDate ? { toDate: form.toDate } : {}),
        dayPart: form.dayPart,
        reason: form.reason,
        ...(note ? { attachmentFileId: note } : {}),
      });
      setRows((rs) => [r, ...(rs ?? [])]);
      setAdding(false);
      setNote(null);
      setForm({ fromDate: '', toDate: '', dayPart: 'full', reason: '' });
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function act(r: LeaveRequest, fn: () => Promise<LeaveRequest>) {
    setError('');
    try {
      const n = await fn();
      setRows((rs) => rs?.map((x) => (x.id === r.id ? n : x)) ?? null);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <>
      <h2>Leave</h2>
      {error && <div className="error">{error}</div>}
      {rows && rows.length === 0 && !adding && <div className="hint">No leave this year.</div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Days</th>
                <th>Reason</th>
                <th>State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.status === 'cancelled' ? 'muted' : ''}>
                  <td>{leaveDays(r)}</td>
                  <td>
                    {r.reason}
                    {r.hasAttachment && (
                      <>
                        {' '}
                        <OpenFile path={`/v1/leave-requests/${r.id}/attachment`} label="Note" />
                      </>
                    )}
                  </td>
                  <td>
                    {r.status === 'waiting' && canRecord && !asParent ? (
                      <Decide r={r} onDone={(n) => act(r, async () => n)} />
                    ) : (
                      STATUS[r.status]
                    )}
                    {r.decisionNote && <div className="hint">{r.decisionNote}</div>}
                  </td>
                  <td>
                    {(canRecord || asParent) &&
                      (r.status === 'approved' || r.status === 'waiting') && (
                        <button
                          className="link"
                          onClick={() =>
                            act(r, () =>
                              api<LeaveRequest>('POST', `/v1/leave-requests/${r.id}/cancel`),
                            )
                          }
                        >
                          Cancel leave
                        </button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(canRecord || asParent) && !adding && (
        <div>
          <button onClick={() => setAdding(true)}>
            {asParent ? 'Apply for leave' : 'Record leave'}
          </button>
        </div>
      )}
      {adding && (
        <form onSubmit={save}>
          <div className="field">
            <label htmlFor="lv-from">First day</label>
            <input
              id="lv-from"
              type="date"
              required
              value={form.fromDate}
              onChange={(e) => setForm({ ...form, fromDate: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="lv-part">Leave for</label>
            <select
              id="lv-part"
              value={form.dayPart}
              onChange={(e) =>
                setForm({ ...form, dayPart: e.target.value as LeaveRequest['dayPart'] })
              }
            >
              <option value="full">Full days</option>
              <option value="first_half">First half of one day</option>
              <option value="second_half">Second half of one day</option>
            </select>
          </div>
          {form.dayPart === 'full' && (
            <div className="field">
              <label htmlFor="lv-to">Last day (if more than one)</label>
              <input
                id="lv-to"
                type="date"
                min={form.fromDate}
                value={form.toDate}
                onChange={(e) => setForm({ ...form, toDate: e.target.value })}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="lv-reason">Reason</label>
            <input
              id="lv-reason"
              required
              minLength={3}
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
            />
          </div>
          <AttachPicker
            kind="leave_document"
            label="Add a photo of the note (optional)"
            fileId={note}
            onChange={setNote}
          />
          <div className="hint">
            {asParent
              ? 'The class teacher approves it; the days then show as Leave.'
              : 'Leave you record is approved straight away.'}
          </div>
          <button className="primary" type="submit">
            {asParent ? 'Send to the class teacher' : 'Save leave'}
          </button>{' '}
          <button type="button" className="link" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </form>
      )}
    </>
  );
}
