import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { formatRupees } from '@attloc/shared';
import { api, errorText } from '../api';
import { useSession } from '../session';
import { UpiSettings } from './UpiPayments';

/* School side of online fee payment (FR-FEE-10/11, CHG-19). */

interface Settings {
  onlineOn: boolean;
  feeBearer: 'school' | 'parents' | 'parents_cards_only';
  gatewayAccountId: string | null;
  isPro: boolean;
  gateway: string;
  feesByGateway: boolean;
  upiId: string | null;
  upiPayeeName: string | null;
}

const BEARER = {
  school: 'The school pays the payment charges (parents pay the fee only)',
  parents_cards_only:
    'Parents pay the charges on cards and net banking; the school pays them on UPI',
  parents: 'Parents pay the payment charges on every way of paying',
} as const;

/** Settings > Plan and billing > Online fee payments. */
export function OnlineFeeSettings() {
  const [s, setS] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const isAdmin = useSession().roles.includes('admin');
  useEffect(() => {
    api<Settings>('GET', '/v1/payment-settings')
      .then(setS)
      .catch(() => undefined);
  }, []);
  if (!s) return null;
  const upi = <UpiSettings upiId={s.upiId} payeeName={s.upiPayeeName} isPro={s.isPro} />;
  // Card and net banking through the gateway are switched off at launch: UPI only.
  if (!s.feesByGateway) return upi;
  async function save() {
    setError('');
    setSaved(false);
    try {
      const r = await api<Settings>('PUT', '/v1/payment-settings', {
        onlineOn: s!.onlineOn,
        feeBearer: s!.feeBearer,
        gatewayAccountId: s!.gatewayAccountId,
      });
      setS({ ...s!, ...r });
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <>
      {upi}
      <h2 style={{ marginTop: 24 }}>Card and net banking payments</h2>
      {!s.isPro && <div className="hint">Parents can pay online on Pro plans.</div>}
      {s.gateway === 'fake' && (
        <div className="notice">
          Test mode: parents see a test checkout and no money moves. Attloc switches on real
          payments once the school&apos;s payment account is ready.
        </div>
      )}
      <label style={{ display: 'block' }}>
        <input
          type="checkbox"
          disabled={!isAdmin}
          checked={s.onlineOn}
          onChange={(e) => setS({ ...s, onlineOn: e.target.checked })}
        />{' '}
        Let parents pay fees online in the app and on the web
      </label>
      <div role="radiogroup" aria-label="Payment charges" style={{ marginTop: 8 }}>
        {(Object.keys(BEARER) as Settings['feeBearer'][]).map((b) => (
          <label key={b} style={{ display: 'block' }}>
            <input
              type="radio"
              name="bearer"
              disabled={!isAdmin}
              checked={s.feeBearer === b}
              onChange={() => setS({ ...s, feeBearer: b })}
            />{' '}
            {BEARER[b]}
          </label>
        ))}
      </div>
      <p className="hint">
        When the school pays the charges, they are kept back from the money paid into the
        school&apos;s account (2% plus GST on UPI, cards and net banking). The receipt and the
        student&apos;s dues always show the full fee.
      </p>
      {s.gateway !== 'fake' && (
        <div className="field" style={{ marginTop: 8 }}>
          <label htmlFor="gw-account">School&apos;s payment account id (from Attloc)</label>
          <input
            id="gw-account"
            disabled={!isAdmin}
            value={s.gatewayAccountId ?? ''}
            onChange={(e) => setS({ ...s, gatewayAccountId: e.target.value })}
          />
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {saved && <div role="status">Saved.</div>}
      {isAdmin && (
        <button className="secondary" onClick={() => void save()}>
          Save online payments
        </button>
      )}
    </>
  );
}

interface Order {
  id: string;
  createdAt: string;
  status: 'created' | 'paid' | 'failed';
  error: string | null;
  amountPaise: number;
  convenienceFeePaise: number;
  gatewayFeePaise: number;
  totalPaise: number;
  method: string;
  gatewayPaymentId: string | null;
  studentName: string;
  receiptId: string | null;
  receiptNo: string | null;
}

/** Fees > Online payments check: each online payment and its receipt. */
export function OnlinePaymentsCheck() {
  const [rows, setRows] = useState<Order[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ orders: Order[] }>('GET', '/v1/online-payments')
      .then((r) => setRows(r.orders))
      .catch((err) => setError(errorText(err)));
  }, []);
  if (error) return <div className="card error">{error}</div>;
  if (!rows) return null;
  return (
    <div className="card">
      {rows.length === 0 ? (
        <div className="hint">No online payments yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Student</th>
                <th>Way</th>
                <th style={{ textAlign: 'right' }}>Fees</th>
                <th style={{ textAlign: 'right' }}>Charges paid by parent</th>
                <th style={{ textAlign: 'right' }}>Charges paid by school</th>
                <th>Status</th>
                <th>Receipt</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id}>
                  <td>{new Date(o.createdAt).toLocaleString('en-IN')}</td>
                  <td>{o.studentName}</td>
                  <td>{o.method}</td>
                  <td style={{ textAlign: 'right' }}>{formatRupees(o.amountPaise)}</td>
                  <td style={{ textAlign: 'right' }}>
                    {o.convenienceFeePaise ? formatRupees(o.convenienceFeePaise) : ''}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {o.gatewayFeePaise ? formatRupees(o.gatewayFeePaise) : ''}
                  </td>
                  <td>
                    {o.status === 'paid' ? (
                      o.error ? (
                        <span className="error">{o.error}</span>
                      ) : (
                        'Paid'
                      )
                    ) : o.status === 'failed' ? (
                      'Not paid'
                    ) : (
                      'Started, not finished'
                    )}
                    {o.gatewayPaymentId && <div className="hint">{o.gatewayPaymentId}</div>}
                  </td>
                  <td>
                    {o.receiptId && <Link to={`/fees/receipts/${o.receiptId}`}>{o.receiptNo}</Link>}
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
