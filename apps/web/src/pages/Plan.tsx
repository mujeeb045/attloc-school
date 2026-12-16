import { useEffect, useState } from 'react';
import { formatRupees } from '@attloc/shared';
import { Link } from 'react-router';
import { api, errorText } from '../api';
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
  'Online fee payment by parents (UPI, cards)',
];

/** Settings > Plan and billing: the school's plan, its student limit and Pro prices (FR-BIL-01). */
export function PlanPage() {
  const [info, setInfo] = useState<PlanInfo | null>(null);
  const [invoices, setInvoices] = useState<InvoiceData[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api<PlanInfo>('GET', '/v1/billing/plan')
      .then(setInfo)
      .catch((err) => setError(errorText(err)));
    api<InvoiceData[]>('GET', '/v1/billing/invoices')
      .then(setInvoices)
      .catch(() => undefined);
  }, []);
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
        <div className="hint">Paid until {formatDate(current.endsOn)}.</div>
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

      <h2 style={{ marginTop: 24 }}>
        Pro plans (yearly{info.gstPercent > 0 ? `, plus ${info.gstPercent}% GST` : ''})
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
                </tr>
              );
            })}
        </tbody>
      </table>
      <p className="hint">
        Online upgrade with UPI or card is coming soon. Until then, call or WhatsApp Attloc to
        upgrade and we will switch your school over the same day.
      </p>
      {invoices.length > 0 && (
        <>
          <h2>Invoices from Attloc</h2>
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>Date</th>
                <th>For</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th>Status</th>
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
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
