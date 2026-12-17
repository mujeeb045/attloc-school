import { useEffect, useState } from 'react';
import { api, apiDownload, errorText } from '../api';
import { useSession } from '../session';
import { formatDate } from './Fees';

/*
 * Settings > Data and privacy (Admins): download all school data (FR-DAT-01), answer parents'
 * requests to see, correct or erase their child's data (FR-DAT-04), and ask Attloc to delete
 * the school's account (FR-DAT-02). Settings > Audit log shows who did what (FR-ACC-08).
 */

interface Request {
  id: string;
  kind: 'access' | 'correction' | 'erasure';
  channel: 'parent' | 'office';
  status: 'open' | 'done' | 'declined' | 'cancelled';
  details: string | null;
  response: string | null;
  dueOn: string;
  createdAt: string;
  studentId: string | null;
  admissionNo: string | null;
  studentName: string | null;
  studentStatus: string | null;
  erased: boolean;
  parentName: string | null;
  parentMobile: string | null;
}
interface ExportRow {
  id: string;
  createdAt: string;
  includeHealth: boolean;
  includeSensitiveIds: boolean;
  by: string | null;
  byMobile: string | null;
}
interface Deletion {
  request: { id: string; dueOn: string; createdAt: string; details: string | null } | null;
  cancelDays: number;
}

export const KIND: Record<Request['kind'], string> = {
  access: 'See a copy',
  correction: 'Correct something',
  erasure: 'Erase details',
};
export const REQUEST_STATUS: Record<Request['status'], string> = {
  open: 'Waiting for the school',
  done: 'Done',
  declined: 'Declined',
  cancelled: 'Cancelled',
};
const at = (ts: string) =>
  new Date(ts).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export function DataPrivacyPage() {
  return (
    <>
      <ExportCard />
      <RequestsCard />
      <DeletionCard />
    </>
  );
}

function ExportCard() {
  const [health, setHealth] = useState(false);
  const [ids, setIds] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [log, setLog] = useState<ExportRow[]>([]);
  const load = () =>
    api<{ exports: ExportRow[] }>('GET', '/v1/data/exports')
      .then((r) => setLog(r.exports))
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    void load();
  }, []);
  async function download() {
    setBusy(true);
    setError('');
    try {
      await apiDownload(
        '/v1/data/export',
        { includeHealth: health, includeSensitiveIds: ids },
        'school-data.xlsx',
      );
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card">
      <h1>Download all school data</h1>
      <p className="hint">
        One Excel file with students, parents, class history, fee dues, payments, the ledger,
        attendance, leave and staff. It is your data: download it whenever you like, on any plan.
        Document scans are not included.
      </p>
      <label className="check">
        <input type="checkbox" checked={ids} onChange={(e) => setIds(e.target.checked)} />
        Include Aadhaar numbers, religion and caste category
      </label>
      <label className="check">
        <input type="checkbox" checked={health} onChange={(e) => setHealth(e.target.checked)} />
        Include health concerns
      </label>
      {(health || ids) && (
        <div className="notice">
          This file will hold sensitive details. Keep it safe and do not share it on WhatsApp or
          email. Every download is recorded.
        </div>
      )}
      {error && <div className="error">{error}</div>}
      <button className="primary" disabled={busy} onClick={() => void download()}>
        {busy ? 'Preparing…' : 'Download Excel file'}
      </button>
      {log.length > 0 && (
        <>
          <h2>Recent downloads</h2>
          <ul>
            {log.map((x) => (
              <li key={x.id}>
                {at(x.createdAt)} by {x.by ?? x.byMobile ?? 'someone'}
                {(x.includeHealth || x.includeSensitiveIds) && (
                  <span className="hint">
                    {' '}
                    · with{' '}
                    {[x.includeSensitiveIds && 'identity details', x.includeHealth && 'health']
                      .filter(Boolean)
                      .join(' and ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function RequestsCard() {
  const [list, setList] = useState<Request[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ id: string; mode: 'done' | 'decline' | 'erase' } | null>(null);
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const load = () =>
    api<{ requests: Request[] }>('GET', '/v1/data/requests')
      .then((r) => setList(r.requests))
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    void load();
  }, []);
  async function act(r: Request, mode: 'done' | 'decline' | 'erase') {
    setError('');
    try {
      if (mode === 'erase') {
        await api('POST', `/v1/data/requests/${r.id}/erase`, { admissionNo: text });
      } else {
        await api('POST', `/v1/data/requests/${r.id}/${mode}`, { response: text });
      }
      setOpen(null);
      setText('');
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }
  const waiting = list?.filter((r) => r.status === 'open').length ?? 0;
  return (
    <div className="card">
      <h1>Parents&apos; data requests</h1>
      <p className="hint">
        Parents can ask, in the app or at the office, to see a copy of their child&apos;s details,
        correct them, or erase them. Answer within 30 days. Erasing keeps fee receipts and the
        ledger under the admission number only, and is possible once the child has left.
      </p>
      {error && <div className="error">{error}</div>}
      <p>
        {waiting} waiting{' '}
        <button className="secondary" onClick={() => setAdding((x) => !x)}>
          Record a request made at the office
        </button>
      </p>
      {adding && (
        <AddRequest
          onDone={() => {
            setAdding(false);
            void load();
          }}
        />
      )}
      {!list ? (
        'Loading…'
      ) : list.length === 0 ? (
        <div className="hint">No requests yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Student</th>
                <th>Asked by</th>
                <th>Request</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.studentName}
                    <div className="hint">
                      {r.admissionNo}
                      {r.studentStatus && r.studentStatus !== 'active' && ` · ${r.studentStatus}`}
                    </div>
                  </td>
                  <td>
                    {r.channel === 'office' ? 'Recorded by the office' : r.parentName}
                    <div className="hint">{formatDate(r.createdAt)}</div>
                  </td>
                  <td>
                    <strong>{KIND[r.kind]}</strong>
                    {r.details && <div>{r.details}</div>}
                  </td>
                  <td>
                    {REQUEST_STATUS[r.status]}
                    <div className="hint">
                      {r.status === 'open' ? `Answer by ${formatDate(r.dueOn)}` : r.response}
                    </div>
                  </td>
                  <td>
                    {r.status === 'open' &&
                      (open?.id === r.id ? (
                        <div>
                          <input
                            aria-label={
                              open.mode === 'erase' ? 'Admission number' : 'Answer to the parent'
                            }
                            placeholder={
                              open.mode === 'erase'
                                ? `Type ${r.admissionNo} to confirm`
                                : open.mode === 'done'
                                  ? 'What was done'
                                  : 'Reason for the parent'
                            }
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                          />{' '}
                          <button className="primary" onClick={() => void act(r, open.mode)}>
                            {open.mode === 'erase' ? 'Erase for good' : 'Save'}
                          </button>{' '}
                          <button className="link" onClick={() => setOpen(null)}>
                            Back
                          </button>
                          {open.mode === 'erase' && (
                            <div className="hint">
                              Removes names, birth date, address, identity numbers, health notes,
                              document scans and message texts. This cannot be undone.
                            </div>
                          )}
                        </div>
                      ) : (
                        <>
                          {r.kind === 'erasure' ? (
                            <button
                              className="secondary"
                              disabled={r.studentStatus === 'active'}
                              title={
                                r.studentStatus === 'active'
                                  ? 'Mark the student as left first, or decline with a reason'
                                  : undefined
                              }
                              onClick={() => {
                                setText('');
                                setOpen({ id: r.id, mode: 'erase' });
                              }}
                            >
                              Erase details
                            </button>
                          ) : (
                            <button
                              className="secondary"
                              onClick={() => {
                                setText('');
                                setOpen({ id: r.id, mode: 'done' });
                              }}
                            >
                              Mark done
                            </button>
                          )}{' '}
                          <button
                            className="link"
                            onClick={() => {
                              setText('');
                              setOpen({ id: r.id, mode: 'decline' });
                            }}
                          >
                            Decline
                          </button>
                        </>
                      ))}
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

interface Found {
  id: string;
  admissionNo: string;
  firstName: string;
  lastName: string | null;
  status: string;
  className: string | null;
}

function AddRequest({ onDone }: { onDone: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const [chosen, setChosen] = useState<Found | null>(null);
  const [kind, setKind] = useState<Request['kind']>('access');
  const [details, setDetails] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (q.trim().length < 2) return setFound([]);
    const t = setTimeout(() => {
      api<{ students: Found[] }>(
        'GET',
        `/v1/students?status=all&limit=8&q=${encodeURIComponent(q.trim())}`,
      )
        .then((r) => setFound(r.students))
        .catch((e) => setError(errorText(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  async function save() {
    if (!chosen) return;
    setError('');
    try {
      await api('POST', '/v1/data/requests', { studentId: chosen.id, kind, details });
      onDone();
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <div className="notice">
      {chosen ? (
        <p>
          <strong>
            {chosen.firstName} {chosen.lastName ?? ''}
          </strong>{' '}
          ({chosen.admissionNo}){' '}
          <button className="link" onClick={() => setChosen(null)}>
            Change
          </button>
        </p>
      ) : (
        <label>
          Student
          <input
            value={q}
            placeholder="Name or admission number"
            onChange={(e) => setQ(e.target.value)}
          />
          {found.map((s) => (
            <div key={s.id}>
              <button className="link" onClick={() => setChosen(s)}>
                {s.firstName} {s.lastName ?? ''} · {s.admissionNo}
                {s.status !== 'active' ? ` · ${s.status}` : s.className ? ` · ${s.className}` : ''}
              </button>
            </div>
          ))}
        </label>
      )}
      <label>
        Request
        <select value={kind} onChange={(e) => setKind(e.target.value as Request['kind'])}>
          {Object.entries(KIND).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label>
        Details
        <textarea
          value={details}
          placeholder="For example: letter from the father dated 09-02-2027"
          onChange={(e) => setDetails(e.target.value)}
        />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="primary" disabled={!chosen} onClick={() => void save()}>
        Save request
      </button>
    </div>
  );
}

function DeletionCard() {
  const { me, schoolId } = useSession();
  const schoolName = me?.memberships.find((m) => m.schoolId === schoolId)?.schoolName ?? '';
  const [d, setD] = useState<Deletion | null>(null);
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const load = () =>
    api<Deletion>('GET', '/v1/data/deletion')
      .then(setD)
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    void load();
  }, []);
  async function request() {
    setError('');
    try {
      await api('POST', '/v1/data/deletion', { schoolName: typed, reason });
      setAsking(false);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }
  async function cancel() {
    setError('');
    try {
      await api('POST', '/v1/data/deletion/cancel');
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }
  if (!d) return null;
  return (
    <div className="card">
      <h1>Delete the school&apos;s account</h1>
      {error && <div className="error">{error}</div>}
      {d.request ? (
        <>
          <div className="error">
            Deletion requested on {formatDate(d.request.createdAt)}. Everything will be erased after{' '}
            {formatDate(d.request.dueOn)}: students, parents, staff, documents and every sign-in.
            Download your data before then.
          </div>
          <button className="primary" onClick={() => void cancel()}>
            Cancel the deletion
          </button>
        </>
      ) : asking ? (
        <>
          <p>
            You will have {d.cancelDays} days to change your mind and download your data. After
            that, Attloc erases the school&apos;s records and nobody can sign in to it. Attloc keeps
            only its own invoices to the school, as tax law requires.
          </p>
          <label>
            Type the school&apos;s name to confirm: <strong>{schoolName}</strong>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <label>
            Why are you leaving? (optional)
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            className="primary"
            disabled={typed.trim().toLowerCase() !== schoolName.trim().toLowerCase()}
            onClick={() => void request()}
          >
            Delete the account
          </button>{' '}
          <button className="link" onClick={() => setAsking(false)}>
            Back
          </button>
        </>
      ) : (
        <>
          <p className="hint">
            Leaving Attloc? Download your data first. Deletion can be cancelled for {d.cancelDays}{' '}
            days.
          </p>
          <button className="secondary" onClick={() => setAsking(true)}>
            Delete the school&apos;s account…
          </button>
        </>
      )}
    </div>
  );
}

/* ---------- Audit log (FR-ACC-08) ---------- */

interface Entry {
  id: string;
  at: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  changes: unknown;
  ip: string | null;
  actorName: string | null;
  actorMobile: string | null;
}

const ACTIONS: Record<string, string> = {
  login: 'Signed in',
  failed_login: 'Wrong PIN or code',
  lockout: 'Locked out',
  pin_change: 'Changed PIN',
  view_health: 'Viewed health notes',
  view_document: 'Opened a document',
  reveal_aadhaar: 'Viewed Aadhaar',
  create: 'Added',
  update: 'Changed',
  cancel: 'Cancelled',
  approve: 'Approved',
  reject: 'Declined',
  correct: 'Corrected',
  export: 'Downloaded data',
  support_access: 'Attloc support access',
  price_change: 'Price change',
  delete_request: 'Erased or asked to delete',
  purge: 'Removed by retention rule',
};

const ENTITY: Record<string, string> = {
  student: 'student',
  guardian: 'parent',
  payment: 'payment',
  receipt: 'receipt',
  student_due: 'fee due',
  concession: 'concession',
  fee_structure: 'fee structure',
  attendance_day: 'attendance',
  staff_member: 'staff',
  school_membership: 'staff role',
  data_request: 'data request',
  export_job: '',
  school: 'school',
};

function summary(changes: unknown): string {
  if (!changes || typeof changes !== 'object') return '';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const text = Object.entries(changes as Record<string, unknown>)
    // Internal ids mean nothing to a reader.
    .filter(([, v]) => !(typeof v === 'string' && uuid.test(v)) && v !== null)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(', ');
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

export function AuditLogPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [action, setAction] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  async function load(p: number) {
    setError('');
    const qs = new URLSearchParams({ page: String(p) });
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    if (action) qs.set('action', action);
    try {
      const r = await api<{ entries: Entry[]; more: boolean }>('GET', `/v1/audit-log?${qs}`);
      setEntries((xs) => (p === 1 ? r.entries : [...xs, ...r.entries]));
      setMore(r.more);
      setPage(p);
    } catch (e) {
      setError(errorText(e));
    }
  }
  useEffect(() => {
    void load(1);
  }, [from, to, action]);
  return (
    <div className="card">
      <h1>Audit log</h1>
      <p className="hint">
        Who did what and when: sign-ins, changes to students, fees, payments and attendance, data
        downloads and views of sensitive details. Entries can never be changed or removed.
      </p>
      <div className="row">
        <label>
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          What
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">Everything</option>
            <option value="login,failed_login,lockout,pin_change">Sign-ins</option>
            <option value="create,update,cancel,correct">Changes</option>
            <option value="approve,reject">Approvals</option>
            <option value="view_health,view_document,reveal_aadhaar,export">
              Sensitive views and downloads
            </option>
            <option value="delete_request,purge">Erasures</option>
          </select>
        </label>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td>{at(e.at)}</td>
                <td>
                  {e.actorName ?? (e.actorMobile ? e.actorMobile : 'Attloc')}
                  {e.actorName && e.actorMobile && <div className="hint">{e.actorMobile}</div>}
                </td>
                <td>
                  {ACTIONS[e.action] ?? e.action}
                  {e.entity && ` ${ENTITY[e.entity] ?? e.entity.replace(/_/g, ' ')}`.trimEnd()}
                </td>
                <td className="hint">{summary(e.changes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {entries.length === 0 && <div className="hint">Nothing in this period.</div>}
      {more && (
        <button className="secondary" onClick={() => void load(page + 1)}>
          Show older
        </button>
      )}
    </div>
  );
}
