import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatRupees, parseRupees } from '@attloc/shared';
import { SchoolLogo } from '../Attach';
import { api, errorText, tabFromUrl } from '../api';
import { OnlinePaymentsCheck } from './OnlinePayments';
import { UpiClaims } from './UpiPayments';

/* Collecting fees (FR-FEE-04 to 09): student fees, record a payment, receipts, reports. */

export interface StudentFeesData {
  balancePaise: number;
  overduePaise: number;
  dues: {
    id: string;
    label: string;
    dueOn: string;
    amountPaise: number;
    lateFeePaise: number;
    lateFeeWaived: boolean;
    paidPaise: number;
    concessionPaise: number;
    outstandingPaise: number;
    status: string;
    yearLabel: string;
  }[];
  ledger: {
    id: string;
    postedOn: string;
    entryType: string;
    narration: string;
    debitPaise: number;
    creditPaise: number;
    balancePaise: number;
  }[];
  payments: {
    id: string;
    paidOn: string;
    mode: string;
    amountPaise: number;
    reference: string | null;
    status: string;
    cancelReason: string | null;
    receiptId: string | null;
    receiptNo: string | null;
  }[];
  concessions: {
    id: string;
    dueLabel: string;
    amountPaise: number;
    reason: string;
    status: string;
  }[];
  options: {
    id: string;
    feeHeadId: string;
    headName: string;
    fromDate: string;
    toDate: string | null;
    yearLabel: string;
  }[];
}

const rupees = (p: number) => formatRupees(p);
const MODE: Record<string, string> = {
  cash: 'Cash',
  cheque: 'Cheque',
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  online: 'Online',
};
export const formatDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const toPaise = (s: string): number | null => {
  try {
    const v = parseRupees(s);
    return v > 0 ? v : null;
  } catch {
    return null;
  }
};

/** Fees section of a student's profile (office only). */
export function StudentFees({ studentId }: { studentId: string }) {
  const [f, setF] = useState<StudentFeesData | null>(null);
  const [error, setError] = useState('');
  const [showLedger, setShowLedger] = useState(false);
  const [concessionFor, setConcessionFor] = useState('');
  const [cform, setCform] = useState({ kind: 'amount', value: '', reason: '' });
  const [cancelling, setCancelling] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<StudentFeesData>('GET', `/v1/students/${studentId}/fees`)
      .then(setF)
      .catch((err) => setError(errorText(err)));
  }, [studentId]);

  async function run(fn: () => Promise<StudentFeesData>) {
    setBusy(true);
    setError('');
    try {
      setF(await fn());
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!f) return <div className="card">{error || 'Loading fees…'}</div>;
  const today = todayIst();
  const open = f.dues.filter((d) => d.outstandingPaise > 0);

  return (
    <div className="card">
      <h2>Fees</h2>
      <div className="row" style={{ alignItems: 'center' }}>
        <div>
          Balance <strong>{rupees(f.balancePaise)}</strong>
          {f.overduePaise > 0 && <span className="error"> · {rupees(f.overduePaise)} overdue</span>}
        </div>
        {f.balancePaise > 0 && (
          <Link className="button primary" to={`/fees/pay?student=${studentId}`}>
            Record a payment
          </Link>
        )}
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {f.dues.length === 0 ? (
        <div className="hint">
          No fees yet. They are added when the class&apos;s fee structure is published.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Fee</th>
                <th>Due on</th>
                <th>Amount</th>
                <th>Paid</th>
                <th>Concession</th>
                <th>Left to pay</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {f.dues.map((d) => (
                <tr key={d.id}>
                  <td>
                    {d.label}
                    {d.yearLabel !== f.dues.at(-1)?.yearLabel && (
                      <span className="hint"> ({d.yearLabel})</span>
                    )}
                    {d.lateFeePaise > 0 && (
                      <div className="hint">+ late fee {rupees(d.lateFeePaise)}</div>
                    )}
                  </td>
                  <td className={d.outstandingPaise > 0 && d.dueOn < today ? 'error' : undefined}>
                    {formatDate(d.dueOn)}
                  </td>
                  <td>{rupees(d.amountPaise)}</td>
                  <td>{d.paidPaise ? rupees(d.paidPaise) : '-'}</td>
                  <td>{d.concessionPaise ? rupees(d.concessionPaise) : '-'}</td>
                  <td>{d.outstandingPaise > 0 ? rupees(d.outstandingPaise) : 'Paid'}</td>
                  <td>
                    {d.outstandingPaise > 0 && (
                      <button className="link" onClick={() => setConcessionFor(d.id)}>
                        Concession
                      </button>
                    )}
                    {d.lateFeePaise > 0 && d.outstandingPaise > 0 && !d.lateFeeWaived && (
                      <>
                        {' · '}
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              api('POST', `/v1/dues/${d.id}/waive-late-fee`, {
                                reason: 'Waived by office',
                              }),
                            )
                          }
                        >
                          Waive late fee
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {concessionFor && (
        <form
          className="card"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            const value =
              cform.kind === 'percent' ? Number(cform.value) : (toPaise(cform.value) ?? 0);
            void run(() =>
              api('POST', '/v1/concessions', {
                studentDueId: concessionFor,
                kind: cform.kind,
                value,
                reason: cform.reason,
              }),
            ).then((ok) => {
              if (ok) {
                setConcessionFor('');
                setCform({ kind: 'amount', value: '', reason: '' });
              }
            });
          }}
        >
          <h2>Concession on {open.find((d) => d.id === concessionFor)?.label}</h2>
          <div className="row">
            <div className="field">
              <label htmlFor="c-kind">Type</label>
              <select
                id="c-kind"
                value={cform.kind}
                onChange={(e) => setCform({ ...cform, kind: e.target.value })}
              >
                <option value="amount">Amount (₹)</option>
                <option value="percent">Percent of the fee</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="c-value">{cform.kind === 'percent' ? 'Percent' : 'Amount (₹)'}</label>
              <input
                id="c-value"
                inputMode="decimal"
                value={cform.value}
                onChange={(e) => setCform({ ...cform, value: e.target.value })}
              />
            </div>
            <div className="field" style={{ flex: '2 1 240px' }}>
              <label htmlFor="c-reason">Reason</label>
              <input
                id="c-reason"
                placeholder="Sibling discount, staff child…"
                value={cform.reason}
                onChange={(e) => setCform({ ...cform, reason: e.target.value })}
              />
            </div>
          </div>
          <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
            <button className="primary" disabled={busy || !cform.value || cform.reason.length < 3}>
              Give concession
            </button>
            <button type="button" className="secondary" onClick={() => setConcessionFor('')}>
              Close
            </button>
          </div>
        </form>
      )}

      {f.payments.length > 0 && (
        <>
          <h2>Payments</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Date</th>
                  <th>Mode</th>
                  <th>Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {f.payments.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.receiptId ? (
                        <Link to={`/fees/receipts/${p.receiptId}`}>{p.receiptNo}</Link>
                      ) : (
                        '-'
                      )}
                      {p.status === 'cancelled' && (
                        <div className="error">Cancelled: {p.cancelReason}</div>
                      )}
                    </td>
                    <td>{formatDate(p.paidOn)}</td>
                    <td>
                      {MODE[p.mode]}
                      {p.reference ? ` (${p.reference})` : ''}
                    </td>
                    <td>{rupees(p.amountPaise)}</td>
                    <td>
                      {p.status === 'completed' && p.mode !== 'online' && (
                        <button className="link" onClick={() => setCancelling(p.id)}>
                          Cancel receipt
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {cancelling && (
        <div className="card">
          <h2>Cancel receipt {f.payments.find((p) => p.id === cancelling)?.receiptNo}</h2>
          <div className="hint">
            The receipt stays on record as Cancelled and the amount is added back to the balance.
            Who cancelled it and why is logged.
          </div>
          <div className="field">
            <label htmlFor="cancel-reason">Reason</label>
            <input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
            <button
              className="primary"
              disabled={busy || reason.trim().length < 3}
              onClick={() =>
                void run(() => api('POST', `/v1/payments/${cancelling}/cancel`, { reason })).then(
                  (ok) => {
                    if (ok) {
                      setCancelling('');
                      setReason('');
                    }
                  },
                )
              }
            >
              Cancel receipt
            </button>
            <button className="secondary" onClick={() => setCancelling('')}>
              Keep it
            </button>
          </div>
        </div>
      )}

      {f.concessions.some((c) => c.status === 'active') && (
        <>
          <h2>Concessions</h2>
          <ul>
            {f.concessions
              .filter((c) => c.status === 'active')
              .map((c) => (
                <li key={c.id}>
                  {rupees(c.amountPaise)} on {c.dueLabel}: {c.reason}{' '}
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        api('POST', `/v1/concessions/${c.id}/cancel`, {
                          reason: 'Removed by office',
                        }),
                      )
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}

      <OptionalFees f={f} studentId={studentId} busy={busy} run={run} />

      <button className="link" onClick={() => setShowLedger(!showLedger)}>
        {showLedger ? 'Hide ledger' : 'Show ledger'}
      </button>
      {showLedger && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Details</th>
                <th>Charged</th>
                <th>Paid or reduced</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              {f.ledger.map((e) => (
                <tr key={e.id}>
                  <td>{formatDate(e.postedOn)}</td>
                  <td>{e.narration}</td>
                  <td>{e.debitPaise ? rupees(e.debitPaise) : ''}</td>
                  <td>{e.creditPaise ? rupees(e.creditPaise) : ''}</td>
                  <td>{rupees(e.balancePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Optional fees such as transport: on from a date, stopped from a date. */
function OptionalFees({
  f,
  studentId,
  busy,
  run,
}: {
  f: StudentFeesData;
  studentId: string;
  busy: boolean;
  run: (fn: () => Promise<StudentFeesData>) => Promise<boolean>;
}) {
  const [heads, setHeads] = useState<{ id: string; name: string; status: string }[]>([]);
  const [add, setAdd] = useState({ feeHeadId: '', fromDate: todayIst() });
  const [stopDate, setStopDate] = useState(todayIst());
  useEffect(() => {
    api<{ id: string; name: string; status: string; kind: string }[]>('GET', '/v1/fee-heads')
      .then((hs) => {
        const usable = hs.filter((h) => h.status === 'active' && h.kind !== 'tuition');
        setHeads(usable);
        setAdd((a) => ({
          ...a,
          feeHeadId: usable.find((h) => h.kind === 'transport')?.id ?? usable[0]?.id ?? '',
        }));
      })
      .catch(() => undefined);
  }, []);
  return (
    <>
      <h2>Optional fees</h2>
      <div className="hint">
        For fees only some students pay, such as transport. Set them as &quot;Only students who opt
        in&quot; in the fee structure.
      </div>
      {f.options.length > 0 && (
        <ul>
          {f.options.map((o) => (
            <li key={o.id}>
              {o.headName} from {formatDate(o.fromDate)}
              {o.toDate ? ` to ${formatDate(o.toDate)}` : ''} ({o.yearLabel})
              {!o.toDate && (
                <>
                  {' · stop after '}
                  <input
                    type="date"
                    aria-label={`Stop ${o.headName} after`}
                    value={stopDate}
                    onChange={(e) => setStopDate(e.target.value)}
                    style={{ maxWidth: 170 }}
                  />{' '}
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        api('POST', `/v1/fee-options/${o.id}/stop`, { toDate: stopDate }),
                      )
                    }
                  >
                    Stop
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <div className="field">
          <label htmlFor="opt-head">Fee</label>
          <select
            id="opt-head"
            value={add.feeHeadId}
            onChange={(e) => setAdd({ ...add, feeHeadId: e.target.value })}
          >
            {heads.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="opt-from">From</label>
          <input
            id="opt-from"
            type="date"
            value={add.fromDate}
            onChange={(e) => setAdd({ ...add, fromDate: e.target.value })}
          />
        </div>
        <button
          className="secondary"
          disabled={busy || !add.feeHeadId}
          onClick={() => void run(() => api('POST', `/v1/students/${studentId}/fee-options`, add))}
        >
          Start this fee
        </button>
      </div>
    </>
  );
}

interface Found {
  id: string;
  firstName: string;
  lastName: string | null;
  admissionNo: string;
  className: string | null;
  sectionName: string | null;
  parentName: string | null;
}

/** Record a payment (FR-FEE-05): find the student, enter what was paid, get the receipt. */
export function RecordPayment() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const [studentId, setStudentId] = useState(search.get('student') ?? '');
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const [who, setWho] = useState<Found | null>(null);
  const [f, setF] = useState<StudentFeesData | null>(null);
  const [form, setForm] = useState({ amount: '', mode: 'cash', reference: '', paidOn: todayIst() });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!q.trim()) {
      setFound([]);
      return;
    }
    const t = setTimeout(() => {
      api<{ students: Found[] }>('GET', `/v1/students?q=${encodeURIComponent(q)}&limit=8`)
        .then((r) => setFound(r.students))
        .catch((err) => setError(errorText(err)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!studentId) return;
    Promise.all([
      api<StudentFeesData>('GET', `/v1/students/${studentId}/fees`),
      api<Found & { enrolment?: { className: string; sectionName: string | null } }>(
        'GET',
        `/v1/students/${studentId}`,
      ),
    ])
      .then(([fees, s]) => {
        setF(fees);
        setWho({
          ...s,
          className: s.enrolment?.className ?? null,
          sectionName: s.enrolment?.sectionName ?? null,
        });
        const suggest = fees.overduePaise || fees.balancePaise;
        setForm((x) => ({ ...x, amount: suggest > 0 ? String(suggest / 100) : '' }));
      })
      .catch((err) => setError(errorText(err)));
  }, [studentId]);

  const amountPaise = toPaise(form.amount);
  // Show how the money will be split: oldest dues first.
  const split = useMemo(() => {
    if (!f || !amountPaise) return [];
    let left = amountPaise;
    const out: { label: string; amountPaise: number; full: boolean }[] = [];
    for (const d of f.dues.filter((x) => x.outstandingPaise > 0)) {
      if (left <= 0) break;
      const take = Math.min(left, d.outstandingPaise);
      out.push({ label: d.label, amountPaise: take, full: take === d.outstandingPaise });
      left -= take;
    }
    return out;
  }, [f, amountPaise]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!amountPaise) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<{ receiptId: string }>('POST', '/v1/payments', {
        studentId,
        amountPaise,
        mode: form.mode,
        paidOn: form.paidOn,
        ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
      });
      navigate(`/fees/receipts/${res.receiptId}?new=1`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h1>Record a payment</h1>
      {!studentId ? (
        <>
          <div className="field">
            <label htmlFor="pay-search">Student</label>
            <input
              id="pay-search"
              placeholder="Name, admission number or parent mobile"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoFocus
            />
          </div>
          <ul className="picker">
            {found.map((s) => (
              <li key={s.id}>
                <button className="link" onClick={() => setStudentId(s.id)}>
                  {s.firstName} {s.lastName ?? ''} · {s.admissionNo}
                  {s.className ? ` · ${s.className} ${s.sectionName ?? ''}` : ''}
                  {s.parentName ? ` · ${s.parentName}` : ''}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        who &&
        f && (
          <form onSubmit={save}>
            <div>
              <strong>
                {who.firstName} {who.lastName ?? ''}
              </strong>{' '}
              · {who.admissionNo}
              {who.className ? ` · ${who.className} ${who.sectionName ?? ''}` : ''}{' '}
              <button type="button" className="link" onClick={() => setStudentId('')}>
                Change
              </button>
            </div>
            <div>
              Balance {rupees(f.balancePaise)}
              {f.overduePaise > 0 && (
                <span className="error"> · {rupees(f.overduePaise)} overdue</span>
              )}
            </div>
            <div className="row">
              <div className="field">
                <label htmlFor="pay-amount">Amount received (₹)</label>
                <input
                  id="pay-amount"
                  inputMode="decimal"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="pay-mode">Mode</label>
                <select
                  id="pay-mode"
                  value={form.mode}
                  onChange={(e) => setForm({ ...form, mode: e.target.value })}
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="cheque">Cheque</option>
                  <option value="bank_transfer">Bank transfer</option>
                </select>
              </div>
              {form.mode !== 'cash' && (
                <div className="field">
                  <label htmlFor="pay-ref">
                    {form.mode === 'cheque' ? 'Cheque number' : 'Transaction reference'}
                  </label>
                  <input
                    id="pay-ref"
                    value={form.reference}
                    onChange={(e) => setForm({ ...form, reference: e.target.value })}
                  />
                </div>
              )}
              <div className="field">
                <label htmlFor="pay-date">Date</label>
                <input
                  id="pay-date"
                  type="date"
                  max={todayIst()}
                  value={form.paidOn}
                  onChange={(e) => setForm({ ...form, paidOn: e.target.value })}
                />
              </div>
            </div>
            {split.length > 0 && (
              <div className="hint">
                Goes to:{' '}
                {split
                  .map((s) => `${s.label} ${rupees(s.amountPaise)}${s.full ? '' : ' (part)'}`)
                  .join(', ')}
              </div>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <div>
              <button
                className="primary"
                disabled={busy || !amountPaise || (form.mode !== 'cash' && !form.reference.trim())}
              >
                Save and print receipt
              </button>
            </div>
          </form>
        )
      )}
      {error && !f && <div className="error">{error}</div>}
    </div>
  );
}

interface ReceiptData {
  id: string;
  paymentId: string;
  displayNo: string;
  status: string;
  schoolName: string;
  schoolAddress: string | null;
  schoolCity: string | null;
  schoolPhone: string | null;
  gstin: string | null;
  paidOn: string;
  mode: string;
  amountPaise: number;
  reference: string | null;
  cancelReason: string | null;
  studentId: string;
  studentName: string;
  admissionNo: string;
  className: string | null;
  sectionName: string | null;
  receivedFrom: string | null;
  yearLabel: string;
  lines: { label: string; amountPaise: number }[];
  refunds: { id: string; amountPaise: number; mode: string; reason: string; refundedOn: string }[];
}

/** A printable receipt (FR-FEE-07). The browser's print saves it as PDF. */
export function Receipt({
  path = '/v1/receipts',
  asParent = false,
}: {
  path?: string;
  asParent?: boolean;
}) {
  const { id } = useParams();
  const [search] = useSearchParams();
  const [r, setR] = useState<ReceiptData | null>(null);
  const [error, setError] = useState('');

  const load = () =>
    api<ReceiptData>('GET', `${path}/${id}`)
      .then(setR)
      .catch((err) => setError(errorText(err)));
  useEffect(() => {
    void load();
  }, [id, path]);

  if (!r) return <div className="card">{error || 'Loading…'}</div>;
  return (
    <>
      <div className="card no-print">
        {search.get('new') && <div className="ok">Payment saved. Receipt {r.displayNo}.</div>}
        <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
          <button className="primary" onClick={() => window.print()}>
            Print or save as PDF
          </button>
          {asParent ? (
            <Link className="button" to={`/children/${r.studentId}/fees`}>
              Back to fees
            </Link>
          ) : (
            <>
              <Link className="button" to={`/students/${r.studentId}`}>
                Student profile
              </Link>
              <Link className="button" to="/fees/pay">
                Next payment
              </Link>
            </>
          )}
        </div>
      </div>
      <div className="card receipt">
        {r.status === 'cancelled' && (
          <div className="stamp" role="status">
            CANCELLED: {r.cancelReason}
          </div>
        )}
        <div className="receipt-head">
          <SchoolLogo />
          <div style={{ flex: 1 }}>
            <h1>{r.schoolName}</h1>
            <div className="hint">
              {[r.schoolAddress, r.schoolCity].filter(Boolean).join(', ')}
              {r.schoolPhone ? ` · ${r.schoolPhone}` : ''}
              {r.gstin ? ` · GSTIN ${r.gstin}` : ''}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <strong>Fee receipt</strong>
            <div>No. {r.displayNo}</div>
            <div>{formatDate(r.paidOn)}</div>
          </div>
        </div>
        <table>
          <tbody>
            <tr>
              <th>Student</th>
              <td>
                {r.studentName} (Adm. no {r.admissionNo})
              </td>
            </tr>
            <tr>
              <th>Class</th>
              <td>
                {r.className ?? ''} {r.sectionName ?? ''}
              </td>
            </tr>
            {r.receivedFrom && (
              <tr>
                <th>Received from</th>
                <td>{r.receivedFrom}</td>
              </tr>
            )}
          </tbody>
        </table>
        <table>
          <thead>
            <tr>
              <th>Fee</th>
              <th style={{ textAlign: 'right' }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.label}</td>
                <td style={{ textAlign: 'right' }}>{rupees(l.amountPaise)}</td>
              </tr>
            ))}
            <tr>
              <td>
                <strong>Total</strong>
              </td>
              <td style={{ textAlign: 'right' }}>
                <strong>{rupees(r.amountPaise)}</strong>
              </td>
            </tr>
          </tbody>
        </table>
        <div>
          Paid by {MODE[r.mode]}
          {r.reference ? `, reference ${r.reference}` : ''}.
        </div>
        {(r.refunds ?? []).length > 0 && (
          <div>
            <strong>Refunded</strong>
            <ul>
              {r.refunds.map((x) => (
                <li key={x.id}>
                  {rupees(x.amountPaise)} on {formatDate(x.refundedOn)} by {MODE[x.mode]}:{' '}
                  {x.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="hint">This is a computer-generated receipt from Attloc.</div>
      </div>
      {!asParent && r.status === 'issued' && (
        <RefundForm
          paymentId={r.paymentId}
          left={r.amountPaise - (r.refunds ?? []).reduce((a, x) => a + x.amountPaise, 0)}
          onDone={() => void load()}
        />
      )}
    </>
  );
}

/** Record money given back against this receipt (FR-FEE-12). */
function RefundForm({
  paymentId,
  left,
  onDone,
}: {
  paymentId: string;
  left: number;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('cash');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  if (left <= 0) return null;
  async function save() {
    setError('');
    const amountPaise = toPaise(amount);
    if (!amountPaise) return setError('Enter the amount refunded.');
    try {
      await api('POST', `/v1/payments/${paymentId}/refund`, { amountPaise, mode, reason });
      setOpen(false);
      setAmount('');
      setReason('');
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div className="card no-print">
      {!open ? (
        <button className="secondary" onClick={() => setOpen(true)}>
          Record a refund
        </button>
      ) : (
        <>
          <h2>Record a refund</h2>
          <div className="hint">
            Up to {rupees(left)}. The receipt stays as it is; the refund is shown on it and the
            amount is added back to what the student owes.
          </div>
          <div className="field">
            <label htmlFor="refund-amount">Amount (₹)</label>
            <input id="refund-amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="refund-mode">Paid back by</label>
            <select id="refund-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              {Object.entries(MODE).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="refund-reason">Reason</label>
            <input id="refund-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          {error && <div className="error">{error}</div>}
          <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
            <button
              className="primary"
              disabled={reason.trim().length < 3}
              onClick={() => void save()}
            >
              Save refund
            </button>
            <button className="secondary" onClick={() => setOpen(false)}>
              Back
            </button>
          </div>
        </>
      )}
    </div>
  );
}

interface Collection {
  totalPaise: number;
  receipts: number;
  cancelled: number;
  byMode: Record<string, number>;
  byDay: { day: string; amountPaise: number }[];
  rows: {
    paymentId: string;
    paidOn: string;
    mode: string;
    amountPaise: number;
    reference: string | null;
    status: string;
    receiptId: string | null;
    receiptNo: string | null;
    studentId: string;
    studentName: string;
    admissionNo: string;
  }[];
}
interface DuesReport {
  asOf: string;
  totalOutstandingPaise: number;
  totalOverduePaise: number;
  byClass: {
    classId: string;
    className: string;
    students: number;
    outstandingPaise: number;
    overduePaise: number;
  }[];
  students: {
    studentId: string;
    studentName: string;
    admissionNo: string;
    className: string;
    sectionName: string | null;
    outstandingPaise: number;
    overduePaise: number;
    oldestDueOn: string;
  }[];
}

/** Opens a CSV file in Excel: rupees as plain numbers, dates as written. */
export function downloadCsv(name: string, header: string[], rows: (string | number)[][]) {
  const cell = (v: string | number) => {
    // A typed-in name starting with = + - @ would run as a formula in Excel: keep it as text.
    const formula = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) && !/^-\d+(\.\d+)?$/.test(v);
    const s = formula ? `'${v}` : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
const plain = (p: number) => (p / 100).toFixed(2);

/** Fees home: collection and dues reports (FR-FEE-09). */
export function FeesHome() {
  const [tab, setTab] = useState(() =>
    tabFromUrl(['collection', 'dues', 'upi', 'online'] as const, 'collection'),
  );
  return (
    <>
      <div className="card">
        <h1>Fees</h1>
        <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
          <Link className="button primary" to="/fees/pay">
            Record a payment
          </Link>
          <Link className="button" to="/fees/structure">
            Fee structure
          </Link>
        </div>
        <nav className="tabs" aria-label="Fee reports">
          <button
            className={tab === 'collection' ? 'active' : ''}
            onClick={() => setTab('collection')}
          >
            Collection
          </button>
          <button className={tab === 'dues' ? 'active' : ''} onClick={() => setTab('dues')}>
            Dues and defaulters
          </button>
          <button className={tab === 'upi' ? 'active' : ''} onClick={() => setTab('upi')}>
            UPI payments to check
          </button>
          <button className={tab === 'online' ? 'active' : ''} onClick={() => setTab('online')}>
            Card payments check
          </button>
        </nav>
      </div>
      {tab === 'collection' && <CollectionReport />}
      {tab === 'dues' && <DuesReportView />}
      {tab === 'upi' && <UpiClaims />}
      {tab === 'online' && <OnlinePaymentsCheck />}
    </>
  );
}

function CollectionReport() {
  const [from, setFrom] = useState(todayIst());
  const [to, setTo] = useState(todayIst());
  const [r, setR] = useState<Collection | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<Collection>('GET', `/v1/fee-reports/collection?from=${from}&to=${to}`)
      .then((x) => {
        setR(x);
        setError('');
      })
      .catch((err) => setError(errorText(err)));
  }, [from, to]);

  return (
    <div className="card">
      <div className="row">
        <div className="field">
          <label htmlFor="col-from">From</label>
          <input id="col-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="col-to">To</label>
          <input id="col-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      {r && (
        <>
          <div>
            Collected <strong>{rupees(r.totalPaise)}</strong> on {r.receipts} receipts
            {r.cancelled ? ` (${r.cancelled} cancelled, not counted)` : ''}.
          </div>
          <div className="hint">
            {Object.entries(r.byMode)
              .map(([m, p]) => `${MODE[m]} ${rupees(p)}`)
              .join(' · ')}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Date</th>
                  <th>Student</th>
                  <th>Mode</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((x) => (
                  <tr key={x.paymentId} className={x.status === 'cancelled' ? 'muted' : undefined}>
                    <td>
                      {x.receiptId ? (
                        <Link to={`/fees/receipts/${x.receiptId}`}>{x.receiptNo}</Link>
                      ) : (
                        '-'
                      )}
                      {x.status === 'cancelled' && <span className="error"> Cancelled</span>}
                    </td>
                    <td>{formatDate(x.paidOn)}</td>
                    <td>
                      <Link to={`/students/${x.studentId}`}>{x.studentName}</Link>
                    </td>
                    <td>{MODE[x.mode]}</td>
                    <td>{rupees(x.amountPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className="secondary"
            disabled={r.rows.length === 0}
            onClick={() =>
              downloadCsv(
                `collection-${from}-to-${to}.csv`,
                [
                  'Receipt',
                  'Date',
                  'Student',
                  'Admission no',
                  'Mode',
                  'Reference',
                  'Amount (Rs)',
                  'Status',
                ],
                r.rows.map((x) => [
                  x.receiptNo ?? '',
                  x.paidOn,
                  x.studentName,
                  x.admissionNo,
                  MODE[x.mode] ?? x.mode,
                  x.reference ?? '',
                  plain(x.amountPaise),
                  x.status,
                ]),
              )
            }
          >
            Download for Excel
          </button>
        </>
      )}
    </div>
  );
}

function DuesReportView() {
  const [overdueOnly, setOverdueOnly] = useState(true);
  const [r, setR] = useState<DuesReport | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<DuesReport>('GET', `/v1/fee-reports/dues?overdueOnly=${overdueOnly}`)
      .then(setR)
      .catch((err) => setError(errorText(err)));
  }, [overdueOnly]);

  return (
    <div className="card">
      <label className="check">
        <input
          type="checkbox"
          checked={overdueOnly}
          onChange={(e) => setOverdueOnly(e.target.checked)}
        />
        Only students with overdue fees (defaulters)
      </label>
      {error && <div className="error">{error}</div>}
      {r && (
        <>
          <div>
            Still to collect <strong>{rupees(r.totalOutstandingPaise)}</strong>, of which{' '}
            <strong>{rupees(r.totalOverduePaise)}</strong> is overdue.
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Class</th>
                  <th>Students</th>
                  <th>Overdue</th>
                  <th>Still to collect</th>
                </tr>
              </thead>
              <tbody>
                {r.byClass.map((c) => (
                  <tr key={c.classId}>
                    <td>{c.className}</td>
                    <td>{c.students}</td>
                    <td>{rupees(c.overduePaise)}</td>
                    <td>{rupees(c.outstandingPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h2>Students</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Class</th>
                  <th>Oldest due</th>
                  <th>Overdue</th>
                  <th>Still to collect</th>
                </tr>
              </thead>
              <tbody>
                {r.students.map((s) => (
                  <tr key={s.studentId}>
                    <td>
                      <Link to={`/students/${s.studentId}`}>{s.studentName}</Link>{' '}
                      <span className="hint">{s.admissionNo}</span>
                    </td>
                    <td>
                      {s.className} {s.sectionName ?? ''}
                    </td>
                    <td>{formatDate(s.oldestDueOn)}</td>
                    <td>{rupees(s.overduePaise)}</td>
                    <td>{rupees(s.outstandingPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className="secondary"
            disabled={r.students.length === 0}
            onClick={() =>
              downloadCsv(
                `dues-${r.asOf}.csv`,
                [
                  'Student',
                  'Admission no',
                  'Class',
                  'Section',
                  'Oldest due',
                  'Overdue (Rs)',
                  'Still to collect (Rs)',
                ],
                r.students.map((s) => [
                  s.studentName,
                  s.admissionNo,
                  s.className,
                  s.sectionName ?? '',
                  s.oldestDueOn,
                  plain(s.overduePaise),
                  plain(s.outstandingPaise),
                ]),
              )
            }
          >
            Download for Excel
          </button>
        </>
      )}
    </div>
  );
}
