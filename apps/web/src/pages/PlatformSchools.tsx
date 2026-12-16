import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatRupees } from '@attloc/shared';
import { api, errorText } from '../api';
import { formatDate } from './Fees';
import { invoiceStatus, type InvoiceData } from './Invoice';

interface Plan {
  code: string;
  name: string;
  studentLimit: number;
  isPro: boolean;
  status: 'free' | 'trial' | 'active';
  endsOn: string | null;
}
interface Row {
  id: string;
  name: string;
  city: string | null;
  status: string;
  createdAt: string;
  plan: Plan;
  students: number;
}

const planText = (p: Plan) =>
  p.status === 'free'
    ? 'Free'
    : `${p.name}${p.status === 'trial' ? ' trial' : ''} until ${formatDate(p.endsOn!)}`;

/** Super Admin: all schools with their plan and size. */
export function PlatformSchools() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Row[]>('GET', '/v1/platform/schools')
      .then(setRows)
      .catch((err) => setError(errorText(err)));
  }, []);
  if (!rows) return <div className="card">{error || 'Loading…'}</div>;
  return (
    <div className="card">
      <h1>Schools</h1>
      <table>
        <thead>
          <tr>
            <th>School</th>
            <th>City</th>
            <th>Plan</th>
            <th>Students</th>
            <th>Joined</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>
                <Link to={`/platform/schools/${s.id}`}>{s.name}</Link>
              </td>
              <td>{s.city ?? ''}</td>
              <td>{planText(s.plan)}</td>
              <td>
                {s.students} of {s.plan.studentLimit}
              </td>
              <td>{formatDate(s.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Detail {
  school: {
    id: string;
    name: string;
    city: string | null;
    state: string | null;
    phone: string | null;
    status: string;
  };
  plan: Plan;
  students: number;
  subscriptions: {
    id: string;
    planCode: string;
    status: string;
    startsOn: string;
    endsOn: string;
    pricePaise: number;
    discountPaise: number;
    pendingPlanCode: string | null;
    source: string;
  }[];
  invoices: InvoiceData[];
  credits: { bundle: number; topup: number; total: number };
}

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** Super Admin: one school's plan history and invoices; change plan; record a payment. */
export function PlatformSchool() {
  const { id } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState({
    planCode: 'pro_300',
    startsOn: todayIst(),
    coupon: '',
    reason: '',
  });
  const [pay, setPay] = useState({ mode: 'bank_transfer', reference: '', paidOn: todayIst() });

  async function load() {
    setD(await api<Detail>('GET', `/v1/platform/schools/${id}`));
  }
  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, [id]);
  if (!d) return <div className="card">{error || 'Loading…'}</div>;

  async function changePlan() {
    setError('');
    setMsg('');
    try {
      const r = await api<{ kind: string; renewsOn?: string; invoice?: InvoiceData }>(
        'POST',
        `/v1/platform/schools/${id}/plan`,
        form,
      );
      setMsg(
        r.kind === 'invoiced'
          ? `Done. Invoice ${r.invoice!.invoiceNo} for ${formatRupees(r.invoice!.totalPaise)} issued.`
          : `The school moves down at renewal on ${formatDate(r.renewsOn!)}.`,
      );
      setForm({ ...form, reason: '', coupon: '' });
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function post(path: string, body: object, done: string) {
    setError('');
    setMsg('');
    try {
      await api('POST', path, body);
      setMsg(done);
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function recordPayment(invoiceId: string) {
    setError('');
    try {
      await api('POST', `/v1/platform/invoices/${invoiceId}/payments`, pay);
      setMsg('Payment recorded.');
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <>
      <div className="card">
        <h1>{d.school.name}</h1>
        <div className="hint">
          {[d.school.city, d.school.state].filter(Boolean).join(', ')}
          {d.school.phone ? ` · ${d.school.phone}` : ''}
        </div>
        <p>
          {planText(d.plan)} · {d.students} of {d.plan.studentLimit} students
        </p>
        <SchoolStatus
          status={d.school.status}
          onSave={(status, reason) =>
            post(
              `/v1/platform/schools/${id}/status`,
              { status, reason },
              status === 'suspended' ? 'School suspended.' : 'School restored.',
            )
          }
        />
        <Credits
          credits={d.credits}
          onGrant={(credits, months, reason) =>
            post(
              `/v1/platform/schools/${id}/credits/grant`,
              { credits, months, reason },
              `${credits} credits given.`,
            )
          }
          onSell={(packId) =>
            post(
              `/v1/platform/schools/${id}/credit-packs`,
              { packId },
              'Top-up invoice issued. Credits arrive when it is paid.',
            )
          }
        />
        <h2>Change plan</h2>
        <p className="hint">
          Moving up starts a new year from the date and credits the unused days of the paid plan.
          Moving down waits for renewal. The biggest offer the school qualifies for is applied.
        </p>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor="sp-plan">Plan</label>
            <select
              id="sp-plan"
              value={form.planCode}
              onChange={(e) => setForm({ ...form, planCode: e.target.value })}
            >
              <option value="pro_300">Pro 300</option>
              <option value="pro_500">Pro 500</option>
              <option value="pro_1000">Pro 1000</option>
              <option value="pro_1500">Pro 1500</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="sp-from">Starts on</label>
            <input
              id="sp-from"
              type="date"
              value={form.startsOn}
              onChange={(e) => setForm({ ...form, startsOn: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="sp-coupon">Coupon (optional)</label>
            <input
              id="sp-coupon"
              value={form.coupon}
              onChange={(e) => setForm({ ...form, coupon: e.target.value.toUpperCase() })}
            />
          </div>
          <div className="field" style={{ minWidth: 240 }}>
            <label htmlFor="sp-reason">Reason</label>
            <input
              id="sp-reason"
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
            />
          </div>
          <button
            className="primary"
            disabled={form.reason.trim().length < 3}
            onClick={() => void changePlan()}
          >
            Change plan
          </button>
        </div>
        {msg && <div className="ok">{msg}</div>}
        {error && <div className="error">{error}</div>}
      </div>

      <div className="card">
        <h2>Invoices</h2>
        {d.invoices.length === 0 ? (
          <div className="hint">No invoices yet.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>Date</th>
                <th>For</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.invoices.map((i) => (
                <tr key={i.id}>
                  <td>{i.invoiceNo}</td>
                  <td>{formatDate(i.issuedOn)}</td>
                  <td>{i.description}</td>
                  <td style={{ textAlign: 'right' }}>{formatRupees(i.totalPaise)}</td>
                  <td>{invoiceStatus(i)}</td>
                  <td>
                    {i.status === 'issued' && (
                      <details>
                        <summary>Record payment</summary>
                        <div className="field">
                          <label>Paid by</label>
                          <select
                            value={pay.mode}
                            onChange={(e) => setPay({ ...pay, mode: e.target.value })}
                          >
                            <option value="bank_transfer">Bank transfer</option>
                            <option value="upi">UPI</option>
                            <option value="cheque">Cheque</option>
                            <option value="cash">Cash</option>
                          </select>
                        </div>
                        <div className="field">
                          <label>Reference</label>
                          <input
                            value={pay.reference}
                            onChange={(e) => setPay({ ...pay, reference: e.target.value })}
                          />
                        </div>
                        <div className="field">
                          <label>Paid on</label>
                          <input
                            type="date"
                            value={pay.paidOn}
                            onChange={(e) => setPay({ ...pay, paidOn: e.target.value })}
                          />
                        </div>
                        <button onClick={() => void recordPayment(i.id)}>Save payment</button>
                      </details>
                    )}
                    {i.kind !== 'credit_note' && i.status !== 'cancelled' && (
                      <Correction
                        paid={i.status === 'paid'}
                        onSave={(reason, endPlan) =>
                          post(
                            `/v1/platform/invoices/${i.id}/${i.status === 'paid' ? 'credit-note' : 'cancel'}`,
                            { reason, endPlan },
                            i.status === 'paid' ? 'Credit note issued.' : 'Invoice cancelled.',
                          )
                        }
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <h2>Plan history</h2>
        <table>
          <thead>
            <tr>
              <th>Plan</th>
              <th>From</th>
              <th>To</th>
              <th>How</th>
              <th style={{ textAlign: 'right' }}>Price</th>
            </tr>
          </thead>
          <tbody>
            {d.subscriptions.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.planCode}
                  {s.status !== 'active'
                    ? ` (${s.status === 'suspended' ? 'unpaid, on Free' : s.status})`
                    : ''}
                  {s.pendingPlanCode ? `, then ${s.pendingPlanCode} at renewal` : ''}
                </td>
                <td>{formatDate(s.startsOn)}</td>
                <td>{formatDate(s.endsOn)}</td>
                <td>{s.source}</td>
                <td style={{ textAlign: 'right' }}>
                  {formatRupees(s.pricePaise - s.discountPaise)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Cancel an unpaid invoice, or issue a credit note for a paid one. */
function Correction({
  paid,
  onSave,
}: {
  paid: boolean;
  onSave: (reason: string, endPlan: boolean) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [endPlan, setEndPlan] = useState(false);
  return (
    <details>
      <summary>{paid ? 'Credit note' : 'Cancel invoice'}</summary>
      <div className="field">
        <label>Reason</label>
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <label className="check">
        <input type="checkbox" checked={endPlan} onChange={(e) => setEndPlan(e.target.checked)} />
        Also end the plan year it was for
      </label>
      <button
        className="secondary"
        disabled={reason.trim().length < 3}
        onClick={() => void onSave(reason, endPlan)}
      >
        {paid ? 'Issue credit note for the full amount' : 'Cancel this invoice'}
      </button>
    </details>
  );
}

/** Message credits: balance, Attloc's gift, and selling a top-up pack (FR-NOT-07). */
function Credits({
  credits,
  onGrant,
  onSell,
}: {
  credits: { bundle: number; topup: number; total: number };
  onGrant: (credits: number, months: number, reason: string) => Promise<void>;
  onSell: (packId: string) => Promise<void>;
}) {
  const [packs, setPacks] = useState<{ id: string; credits: number; pricePaise: number }[]>([]);
  const [grant, setGrant] = useState({ credits: '', months: '12', reason: '' });
  const [packId, setPackId] = useState('');
  useEffect(() => {
    api<{
      creditPacks: {
        id: string;
        credits: number;
        pricePaise: number;
        status: string;
        inForce: boolean;
      }[];
    }>('GET', '/v1/platform/plans')
      .then((r) => setPacks(r.creditPacks.filter((p) => p.status === 'active' && p.inForce)))
      .catch(() => undefined);
  }, []);
  return (
    <>
      <h2>Message credits</h2>
      <p>
        {credits.total} left ({credits.bundle} this month&apos;s bundle, {credits.topup} top-ups and
        gifts)
      </p>
      <details>
        <summary>Give credits…</summary>
        <div className="field">
          <label htmlFor="g-credits">Credits</label>
          <input
            id="g-credits"
            type="number"
            min={1}
            value={grant.credits}
            onChange={(e) => setGrant({ ...grant, credits: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="g-months">Valid for (months)</label>
          <input
            id="g-months"
            type="number"
            min={1}
            max={12}
            value={grant.months}
            onChange={(e) => setGrant({ ...grant, months: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="g-reason">Reason</label>
          <input
            id="g-reason"
            value={grant.reason}
            onChange={(e) => setGrant({ ...grant, reason: e.target.value })}
          />
        </div>
        <button
          className="secondary"
          disabled={!(Number(grant.credits) > 0) || grant.reason.trim().length < 3}
          onClick={() =>
            void onGrant(Number(grant.credits), Number(grant.months), grant.reason).then(() =>
              setGrant({ credits: '', months: '12', reason: '' }),
            )
          }
        >
          Give credits
        </button>
      </details>
      {packs.length > 0 && (
        <details>
          <summary>Sell a top-up pack…</summary>
          <select value={packId} onChange={(e) => setPackId(e.target.value)}>
            <option value="">Choose a pack</option>
            {packs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.credits} credits for {formatRupees(p.pricePaise)}
              </option>
            ))}
          </select>{' '}
          <button className="secondary" disabled={!packId} onClick={() => void onSell(packId)}>
            Issue invoice
          </button>
        </details>
      )}
    </>
  );
}

/** Suspend (no one can sign in; data kept) or restore a school. */
function SchoolStatus({
  status,
  onSave,
}: {
  status: string;
  onSave: (status: 'active' | 'suspended', reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const next = status === 'suspended' ? 'active' : 'suspended';
  if (status !== 'active' && status !== 'suspended') {
    return <div className="error">This school is being deleted ({status}).</div>;
  }
  return (
    <details>
      <summary>
        {status === 'suspended' ? 'Suspended: no one can sign in. Restore…' : 'Suspend school…'}
      </summary>
      <div className="field">
        <label>Reason</label>
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <button
        className="secondary"
        disabled={reason.trim().length < 3}
        onClick={() => void onSave(next, reason).then(() => setReason(''))}
      >
        {next === 'suspended' ? 'Suspend' : 'Restore'}
      </button>
    </details>
  );
}
