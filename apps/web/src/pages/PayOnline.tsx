import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { formatRupees } from '@attloc/shared';
import { api, errorText } from '../api';
import { formatDate } from './Fees';
import { UpiPay } from './UpiPayments';

/* Parents paying fees online (FR-FEE-10/11, CHG-19). */

type Method = 'upi' | 'card' | 'netbanking';
interface PayInfo {
  available: boolean;
  reason: string | null;
  upi: { available: boolean; reason: string | null; payeeName: string };
  feeBearer: 'school' | 'parents' | 'parents_cards_only';
  ratesBps: Record<Method, number>;
  dues: { id: string; label: string; dueOn: string; outstandingPaise: number }[];
}
interface Started {
  orderId: string;
  amountPaise: number;
  convenienceFeePaise: number;
  totalPaise: number;
  checkout: Record<string, string | number>;
}

const METHOD: Record<Method, string> = {
  upi: 'UPI',
  card: 'Debit or credit card',
  netbanking: 'Net banking',
};

function fee(info: PayInfo, amount: number, m: Method) {
  if (info.feeBearer === 'school') return 0;
  if (info.feeBearer === 'parents_cards_only' && m === 'upi') return 0;
  return Math.round((amount * info.ratesBps[m]) / 10_000);
}

declare global {
  interface Window {
    Razorpay?: new (o: object) => { open: () => void };
  }
}

/** Razorpay's own checkout, loaded only when the live gateway is on. */
export function openGatewayCheckout(
  checkout: Record<string, string | number>,
  totalPaise: number,
  onPaid: (p: { id: string; signature: string }) => void,
  opts: { method?: Method; onClose?: () => void } = {},
) {
  const run = () =>
    new window.Razorpay!({
      key: checkout.key,
      order_id: checkout.orderId,
      amount: totalPaise,
      currency: 'INR',
      name: 'Attloc',
      // The charges shown were worked out for this way of paying, so open on it.
      ...(opts.method ? { prefill: { method: opts.method } } : {}),
      theme: { color: '#0B6E99' },
      modal: { ondismiss: () => opts.onClose?.() },
      handler: (r: { razorpay_payment_id: string; razorpay_signature: string }) =>
        onPaid({ id: r.razorpay_payment_id, signature: r.razorpay_signature }),
    }).open();
  if (window.Razorpay) return run();
  const tag = document.createElement('script');
  tag.src = 'https://checkout.razorpay.com/v1/checkout.js';
  tag.onload = run;
  tag.onerror = () => opts.onClose?.();
  document.body.appendChild(tag);
}

/** On a child's Fees page: choose fees and a way to pay. */
export function PayOnline({ studentId }: { studentId: string }) {
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [method, setMethod] = useState<Method>('upi');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    api<PayInfo>('GET', `/v1/parent/children/${studentId}/pay`)
      .then((i) => {
        setInfo(i);
        setChosen(i.dues.map((d) => d.id));
      })
      .catch(() => undefined);
  }, [studentId]);
  if (!info || info.dues.length === 0) return null;
  // At launch parents pay the school's UPI ID directly; the gateway is switched off.
  if (info.upi.available) return <UpiPay studentId={studentId} dues={info.dues} />;
  if (!info.available) {
    return <p className="hint">{info.upi.reason ?? info.reason ?? 'Pay at the school office.'}</p>;
  }
  const amount = info.dues
    .filter((d) => chosen.includes(d.id))
    .reduce((t, d) => t + d.outstandingPaise, 0);
  const extra = fee(info, amount, method);
  async function pay() {
    setError('');
    setBusy(true);
    try {
      const s = await api<Started>('POST', `/v1/parent/children/${studentId}/pay`, {
        dueIds: chosen,
        method,
      });
      if (s.checkout.gateway === 'fake') {
        navigate(`/pay/test/${s.orderId}?amount=${s.totalPaise}`);
        return;
      }
      openGatewayCheckout(
        s.checkout,
        s.totalPaise,
        async (p) => {
          try {
            const r = await api<{ receiptId: string | null; error: string | null }>(
              'POST',
              '/v1/parent/payments/confirm',
              { orderId: s.orderId, gatewayPaymentId: p.id, signature: p.signature },
            );
            if (r.receiptId) navigate(`/receipts/${r.receiptId}`);
            else setError(r.error ?? 'Paid. The school will confirm the receipt.');
          } catch (err) {
            setError(errorText(err));
          }
        },
        { method },
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="notice" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Pay online</h2>
      {info.dues.map((d) => (
        <label key={d.id} style={{ display: 'block' }}>
          <input
            type="checkbox"
            checked={chosen.includes(d.id)}
            onChange={() =>
              setChosen((xs) => (xs.includes(d.id) ? xs.filter((x) => x !== d.id) : [...xs, d.id]))
            }
          />{' '}
          {d.label} (due {formatDate(d.dueOn)}) {formatRupees(d.outstandingPaise)}
        </label>
      ))}
      <div className="field" style={{ marginTop: 8 }}>
        <label htmlFor="pay-method">Pay by</label>
        <select
          id="pay-method"
          value={method}
          onChange={(e) => setMethod(e.target.value as Method)}
        >
          {(Object.keys(METHOD) as Method[]).map((m) => (
            <option key={m} value={m}>
              {METHOD[m]}
              {fee(info, amount, m) > 0 ? ` (+${formatRupees(fee(info, amount, m))} charges)` : ''}
            </option>
          ))}
        </select>
      </div>
      {extra > 0 && (
        <p className="hint">
          The school passes on the payment charges for this way of paying: {formatRupees(extra)}.
          They are not part of the fees.
        </p>
      )}
      {error && <div className="error">{error}</div>}
      <button className="primary" disabled={busy || amount === 0} onClick={() => void pay()}>
        Pay {formatRupees(amount + extra)}
      </button>
    </div>
  );
}

/** The test gateway's checkout (no real money), used until the live gateway is set up. */
export function TestCheckout({ school = false }: { school?: boolean }) {
  const { orderId } = useParams();
  const [q] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  async function go(outcome: 'pay' | 'fail') {
    setError('');
    try {
      if (outcome === 'fail' && school) return navigate('/settings/plan');
      const r = await api<{ paymentId?: string; signature?: string }>(
        'POST',
        school ? `/v1/billing/test-gateway/${orderId}` : `/v1/parent/test-gateway/${orderId}`,
        school ? undefined : { outcome },
      );
      if (outcome === 'fail') return navigate(-1);
      if (school) {
        const done = await api<{ invoiceId: string }>('POST', '/v1/billing/payments/confirm', {
          paymentId: orderId,
          gatewayPaymentId: r.paymentId,
          signature: r.signature,
        });
        return navigate(`/settings/plan/invoices/${done.invoiceId}`);
      }
      const done = await api<{ receiptId: string | null; error: string | null }>(
        'POST',
        '/v1/parent/payments/confirm',
        { orderId, gatewayPaymentId: r.paymentId, signature: r.signature },
      );
      if (done.receiptId) navigate(`/receipts/${done.receiptId}`);
      else setError(done.error ?? 'Paid. The school will confirm the receipt.');
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div className="card">
      <h1>Test payment</h1>
      <div className="notice">
        This is a test checkout: no money moves. The real one opens once the school&apos;s payment
        account is set up.
      </div>
      <p>
        Amount <strong>{formatRupees(Number(q.get('amount') ?? 0))}</strong>
      </p>
      {error && <div className="error">{error}</div>}
      <button className="primary" onClick={() => void go('pay')}>
        Pay
      </button>{' '}
      <button className="secondary" onClick={() => void go('fail')}>
        Cancel
      </button>
    </div>
  );
}
