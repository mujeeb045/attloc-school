import { useEffect, useState } from 'react';
import { formatRupees } from '@attloc/shared';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api';
import { useSession } from '../session';
import { OnlineFeeSettings } from './OnlinePayments';
import { openGatewayCheckout } from './PayOnline';
import { invoiceStatus, type InvoiceData } from './Invoice';
import { formatDate } from './Fees';

interface PlanInfo {
  current: {
    code: string;
    name: string;
    studentLimit: number;
    isPro: boolean;
    status: 'free' | 'trial' | 'active';
    endsOn: string | null;
  };
  students: number;
  gstPercent: number;
  credits: { bundle: number; bundleEndsOn: string | null; topup: number; total: number };
  creditPacks: { id: string; credits: number; pricePaise: number; validityMonths: number }[];
  plans: {
    code: string;
    name: string;
    studentLimit: number;
    isPro: boolean;
    yearlyPricePaise: number;
    monthlyCredits: number;
  }[];
  offers: {
    code: string;
    name: string;
    kind: 'percent' | 'amount';
    value: number;
    firstYearOnly: boolean;
    appliesToPlans: string[];
    validTo: string | null;
  }[];
}

const PRO_FEATURES = [
  'Automatic absence alerts and fee reminders',
  'WhatsApp, SMS backup and email, with a monthly bundle of message credits',
  'Online fee payment by parents (UPI)',
];

/** Settings > Plan and billing: the school's plan, its student limit and Pro prices (FR-BIL-01). */
export function PlanPage() {
  const [info, setInfo] = useState<PlanInfo | null>(null);
  const [invoices, setInvoices] = useState<InvoiceData[]>([]);
  const [error, setError] = useState('');
  const [payError, setPayError] = useState('');
  const [ordered, setOrdered] = useState('');
  const isAdmin = useSession().roles.includes('admin');
  const load = () => {
    api<PlanInfo>('GET', '/v1/billing/plan')
      .then(setInfo)
      .catch((err) => setError(errorText(err)));
    api<InvoiceData[]>('GET', '/v1/billing/invoices')
      .then(setInvoices)
      .catch(() => undefined);
  };
  useEffect(load, []);
  const navigate = useNavigate();
  async function upgrade(code: string, name: string) {
    if (!window.confirm(`Move the school to ${name}? The invoice is issued today.`)) return;
    setError('');
    try {
      const r = await api<{ kind: string; renewsOn?: string }>('POST', '/v1/billing/upgrade', {
        planCode: code,
      });
      setOrdered(
        r.kind === 'invoiced'
          ? `You are on ${name} from today. Your invoice is below.`
          : `The school moves to ${name} when this year renews on ${formatDate(r.renewsOn!)}.`,
      );
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }
  async function payInvoice(id: string) {
    setPayError('');
    try {
      const s = await api<{
        paymentId: string;
        totalPaise: number;
        checkout: Record<string, string | number>;
      }>('POST', `/v1/billing/invoices/${id}/pay`);
      if (s.checkout.gateway === 'fake') {
        navigate(`/settings/plan/pay/${s.paymentId}?amount=${s.totalPaise}`);
        return;
      }
      openGatewayCheckout(s.checkout, s.totalPaise, async (p) => {
        try {
          await api('POST', '/v1/billing/payments/confirm', {
            paymentId: s.paymentId,
            gatewayPaymentId: p.id,
            signature: p.signature,
          });
        } catch {
          // The money has moved; Razorpay's own message to the server settles the invoice.
          setPayError(
            `Your payment went through (reference ${p.id}), but this page could not confirm it. ` +
              'Please do not pay again. Refresh in a few minutes, and contact Attloc if the invoice still shows as unpaid.',
          );
          return;
        }
        load();
      });
    } catch (err) {
      setPayError(errorText(err));
    }
  }
  async function order(packId: string) {
    setError('');
    try {
      const inv = await api<InvoiceData>('POST', `/v1/billing/credit-packs/${packId}/order`);
      setOrdered(
        `Invoice ${inv.invoiceNo} is ready below. The credits arrive as soon as Attloc receives the payment.`,
      );
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }
  if (!info) return <div className="card">{error || 'Loading…'}</div>;

  const { current, students } = info;
  const used = Math.min(100, Math.round((students / current.studentLimit) * 100));
  const offerFor = (code: string) => {
    const o = info.offers.find(
      (x) => x.appliesToPlans.length === 0 || x.appliesToPlans.includes(code),
    );
    return o;
  };
  const afterOffer = (paise: number, code: string) => {
    const o = offerFor(code);
    if (!o) return null;
    return o.kind === 'percent' ? Math.round((paise * (100 - o.value)) / 100) : paise - o.value;
  };

  return (
    <div className="card">
      <h1>Plan and billing</h1>
      <h2>
        {current.name}
        {current.status === 'trial' && ' trial'}
      </h2>
      {current.status === 'trial' && current.endsOn && (
        <div className="notice">
          You are trying Pro free until {formatDate(current.endsOn)}. After that the school moves to
          Free unless you upgrade. Nothing is deleted either way.
        </div>
      )}
      {current.status === 'active' && current.endsOn && (
        <div className="hint">Runs until {formatDate(current.endsOn)}.</div>
      )}
      {current.status === 'free' && (
        <div className="hint">
          Free keeps your records, fees, receipts, attendance and app notices for up to{' '}
          {current.studentLimit} students. Automatic alerts and reminders are on Pro.
        </div>
      )}
      <p>
        {students} of {current.studentLimit} students
      </p>
      <div className={`meter ${students >= current.studentLimit ? 'full' : ''}`}>
        <span style={{ width: `${used}%` }} />
      </div>
      {students >= current.studentLimit && (
        <div className="error" role="alert">
          You have reached the limit for this plan. To add more students, choose a bigger plan.
        </div>
      )}

      {current.isPro && (
        <>
          <h2 style={{ marginTop: 24 }}>Message credits</h2>
          <p>
            {info.credits.total} credits left: {info.credits.bundle} from this month&apos;s bundle
            {info.credits.bundleEndsOn &&
              ` (until ${formatDate(info.credits.bundleEndsOn)})`} and {info.credits.topup} from
            top-ups. One WhatsApp or SMS message takes one credit; app notifications and email are
            free. The monthly bundle is used first.
          </p>
          {info.creditPacks.length > 0 && (
            <ul>
              {info.creditPacks.map((p) => (
                <li key={p.id}>
                  {p.credits.toLocaleString('en-IN')} credits for {formatRupees(p.pricePaise)}
                  {info.gstPercent > 0 && ' including GST'}, valid {p.validityMonths} months{' '}
                  {isAdmin && (
                    <button className="link" onClick={() => void order(p.id)}>
                      Order
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {ordered && (
        <div className="notice" role="status">
          {ordered}
        </div>
      )}
      {error && <div className="error">{error}</div>}

      <OnlineFeeSettings />

      <h2 style={{ marginTop: 24 }}>
        Pro plans (yearly{info.gstPercent > 0 ? ', GST included' : ''})
      </h2>
      <ul>
        {PRO_FEATURES.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      {info.offers.map((o) => (
        <div className="notice" key={o.code}>
          {o.name}
          {o.validTo && ` for schools that sign up by ${formatDate(o.validTo)}`}.
        </div>
      ))}
      <table>
        <thead>
          <tr>
            <th>Plan</th>
            <th>Students</th>
            <th>Price a year</th>
            <th>Message credits a month</th>
            {isAdmin && <th />}
          </tr>
        </thead>
        <tbody>
          {info.plans
            .filter((p) => p.isPro)
            .map((p) => {
              const offerPrice = afterOffer(p.yearlyPricePaise, p.code);
              return (
                <tr key={p.code} className={p.code === current.code ? 'current' : ''}>
                  <td>
                    {p.name}
                    {p.code === current.code && ' (yours)'}
                  </td>
                  <td>up to {p.studentLimit.toLocaleString('en-IN')}</td>
                  <td>
                    {offerPrice !== null ? (
                      <>
                        <s>{formatRupees(p.yearlyPricePaise)}</s> {formatRupees(offerPrice)} first
                        year
                      </>
                    ) : (
                      formatRupees(p.yearlyPricePaise)
                    )}
                  </td>
                  <td>{p.monthlyCredits}</td>
                  {isAdmin && (
                    <td>
                      {(current.status !== 'active' || p.code !== current.code) && (
                        <button className="link" onClick={() => void upgrade(p.code, p.name)}>
                          {current.status === 'active' && p.studentLimit < current.studentLimit
                            ? 'Move down at renewal'
                            : `Choose ${p.name}`}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
        </tbody>
      </table>
      <p className="hint">
        Choosing a plan starts it today and sends you the invoice, payable online within 15 days.
        You can also pay by bank transfer and tell Attloc.
      </p>
      {invoices.length > 0 && (
        <>
          <h2>Invoices from Attloc</h2>
          {payError && (
            <div className="error" role="alert">
              {payError}
            </div>
          )}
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
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link to={`/settings/plan/invoices/${i.id}`}>{i.invoiceNo}</Link>
                  </td>
                  <td>{formatDate(i.issuedOn)}</td>
                  <td>{i.description}</td>
                  <td style={{ textAlign: 'right' }}>{formatRupees(i.totalPaise)}</td>
                  <td>{invoiceStatus(i)}</td>
                  <td>
                    {i.status === 'issued' && i.kind !== 'credit_note' && (
                      <button className="link" onClick={() => void payInvoice(i.id)}>
                        Pay online
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
