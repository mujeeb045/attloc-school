import { useEffect, useState } from 'react';
import { formatRupees } from '@attloc/shared';
import { api, errorText } from '../api';

/* Super Admin overview (FR-DSH-04): schools by plan, trial conversions, MRR, messages. */

interface Dashboard {
  month: string;
  schools: number;
  newThisMonth: number;
  byPlan: { code: string; name: string; schools: number; trial: number }[];
  trialled: number;
  convertedFromTrial: number;
  mrrPaise: number;
  messagesThisMonth: Partial<Record<'push' | 'whatsapp' | 'sms' | 'email', number>>;
  smsBackupToday: { sent: number; limit: number; on: boolean };
}

const CHANNEL = { push: 'App notifications', whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' };

export function PlatformDashboard() {
  const [d, setD] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Dashboard>('GET', '/v1/platform/dashboard')
      .then(setD)
      .catch((err) => setError(errorText(err)));
  }, []);
  if (error) return <div className="card error">{error}</div>;
  if (!d) return null;
  const rate = d.trialled ? Math.round((d.convertedFromTrial / d.trialled) * 100) : 0;
  return (
    <div className="card">
      <h1>Overview</h1>
      <div className="stats">
        <div>
          <div className="hint">Schools</div>
          <strong>{d.schools}</strong>
          <div className="hint">{d.newThisMonth} new this month</div>
        </div>
        <div>
          <div className="hint">Monthly recurring revenue</div>
          <strong>{formatRupees(d.mrrPaise)}</strong>
          <div className="hint">Paid plans, yearly price ÷ 12</div>
        </div>
        <div>
          <div className="hint">Trials that became paid</div>
          <strong>
            {d.convertedFromTrial} of {d.trialled}
          </strong>
          <div className="hint">{rate}%</div>
        </div>
      </div>
      <h2>Schools by plan</h2>
      <table>
        <thead>
          <tr>
            <th>Plan</th>
            <th style={{ textAlign: 'right' }}>Schools</th>
            <th style={{ textAlign: 'right' }}>On trial</th>
          </tr>
        </thead>
        <tbody>
          {d.byPlan.map((p) => (
            <tr key={p.code}>
              <td>{p.name}</td>
              <td style={{ textAlign: 'right' }}>{p.schools}</td>
              <td style={{ textAlign: 'right' }}>{p.trial || ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Messages sent this month</h2>
      <table>
        <tbody>
          {(Object.keys(CHANNEL) as (keyof typeof CHANNEL)[]).map((c) => (
            <tr key={c}>
              <td>{CHANNEL[c]}</td>
              <td style={{ textAlign: 'right' }}>{d.messagesThisMonth[c] ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Sign-in codes by SMS today</h2>
      <p>
        {d.smsBackupToday.on
          ? `${d.smsBackupToday.sent} of ${d.smsBackupToday.limit} backup SMS used (about ₹6 each; the first 10 a day are free). Codes go on WhatsApp first.`
          : 'The SMS backup is off. Codes go on WhatsApp only.'}
      </p>
    </div>
  );
}
