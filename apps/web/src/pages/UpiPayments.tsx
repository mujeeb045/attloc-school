import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { cleanUpiRef, formatRupees, UPI_REF } from '@attloc/shared';
import { api, errorText } from '../api';
import { AttachPicker, OpenFile } from '../Attach';
import { useSession } from '../session';
import { formatDate } from './Fees';

/*
 * Direct UPI fee payment (decided 27 Dec 2026): parents pay the school's own UPI ID; the
 * office checks its bank and confirms before any receipt is made.
 */

/* ---- Settings > Plan: the school's UPI ID ---- */

export function UpiSettings(props: {
  upiId: string | null;
  payeeName: string | null;
  isPro: boolean;
}) {
  const isAdmin = useSession().roles.includes('admin');
  const [upiId, setUpiId] = useState(props.upiId ?? '');
  const [payeeName, setPayeeName] = useState(props.payeeName ?? '');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setError('');
    setSaved(false);
    try {
      await api('PUT', '/v1/payment-settings/upi', { upiId: upiId.trim(), payeeName });
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <>
      <h2 style={{ marginTop: 24 }}>Fees by UPI</h2>
      {!props.isPro && <div className="hint">Parents can pay by UPI on Pro plans.</div>}
      <p className="hint">
        Parents pay straight into the school&apos;s bank account through its UPI ID, with no charges
        from Attloc. Each payment waits for the office to check the bank and confirm it. Leave the
        UPI ID empty to stop UPI payments.
      </p>
      <div className="field">
        <label htmlFor="upi-id">School UPI ID</label>
        <input
          id="upi-id"
          placeholder="e.g. alfatimaschool@okaxis"
          disabled={!isAdmin}
          value={upiId}
          onChange={(e) => setUpiId(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="upi-name">Name parents see in their UPI app (optional)</label>
        <input
          id="upi-name"
          maxLength={50}
          disabled={!isAdmin}
          value={payeeName}
          onChange={(e) => setPayeeName(e.target.value)}
        />
      </div>
      <p className="hint">
        Use the UPI ID of the school&apos;s current account, from its bank or a business UPI app.
        Some UPI apps limit payments to personal UPI IDs, so parents always get a QR code too.
      </p>
      {error && <div className="error">{error}</div>}
      {saved && <div role="status">Saved.</div>}
      {isAdmin && (
        <button className="secondary" onClick={() => void save()}>
          Save UPI ID
        </button>
      )}
    </>
  );
}

/* ---- Parents: pay by UPI, then say so ---- */

interface Due {
  id: string;
  label: string;
  dueOn: string;
  outstandingPaise: number;
}
interface UpiRequest {
  amountPaise: number;
  upiId: string;
  payeeName: string;
  link: string;
  qrPng: string;
}
interface Claim {
  id: string;
  createdAt: string;
  amountPaise: number;
  upiRef: string | null;
  status: 'waiting' | 'confirmed' | 'rejected';
  rejectReason: string | null;
  receiptId: string | null;
}

export function UpiPay({ studentId, dues }: { studentId: string; dues: Due[] }) {
  const [chosen, setChosen] = useState<string[]>(dues.map((d) => d.id));
  const [req, setReq] = useState<UpiRequest | null>(null);
  const [ref, setRef] = useState('');
  const [shot, setShot] = useState<string | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<{ claims: Claim[] }>('GET', `/v1/parent/children/${studentId}/upi-claims`)
      .then((r) => setClaims(r.claims))
      .catch(() => undefined);
  useEffect(() => {
    void load();
  }, [studentId]);
  const waiting = claims.find((c) => c.status === 'waiting');
  const amount = dues
    .filter((d) => chosen.includes(d.id))
    .reduce((t, d) => t + d.outstandingPaise, 0);

  async function run(fn: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const show = () =>
    run(async () => {
      setReq(
        await api<UpiRequest>('POST', `/v1/parent/children/${studentId}/upi`, { dueIds: chosen }),
      );
    });
  const tell = () =>
    run(async () => {
      await api('POST', `/v1/parent/children/${studentId}/upi-claims`, {
        dueIds: chosen,
        ...(ref ? { upiRef: ref } : {}),
        ...(shot ? { screenshotFileId: shot } : {}),
      });
      setReq(null);
      setRef('');
      setShot(null);
      await load();
    });
  const refOk = ref === '' || UPI_REF.test(cleanUpiRef(ref));

  return (
    <div className="notice" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Pay by UPI</h2>
      {claims.slice(0, 3).map((c) => (
        <p key={c.id} className={c.status === 'rejected' ? 'error' : 'hint'}>
          {formatRupees(c.amountPaise)} by UPI on{' '}
          {new Date(c.createdAt).toLocaleDateString('en-IN')}:{' '}
          {c.status === 'waiting' && 'waiting for the school to check.'}
          {c.status === 'confirmed' &&
            (c.receiptId ? (
              <Link to={`/receipts/${c.receiptId}`}>confirmed, see receipt</Link>
            ) : (
              'confirmed.'
            ))}
          {c.status === 'rejected' &&
            `not confirmed: ${c.rejectReason}. Please contact the school.`}
        </p>
      ))}
      {waiting ? null : !req ? (
        <>
          {dues.map((d) => (
            <label key={d.id} style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={chosen.includes(d.id)}
                onChange={() =>
                  setChosen((xs) =>
                    xs.includes(d.id) ? xs.filter((x) => x !== d.id) : [...xs, d.id],
                  )
                }
              />{' '}
              {d.label} (due {formatDate(d.dueOn)}) {formatRupees(d.outstandingPaise)}
            </label>
          ))}
          {error && <div className="error">{error}</div>}
          <button className="primary" disabled={busy || amount === 0} onClick={() => void show()}>
            Pay {formatRupees(amount)} by UPI
          </button>
        </>
      ) : (
        <>
          <p>
            Pay <strong>{formatRupees(req.amountPaise)}</strong> to <strong>{req.payeeName}</strong>{' '}
            (UPI ID {req.upiId}). Scan the QR code with any UPI app, or on your phone tap the
            button.
          </p>
          <img
            src={req.qrPng}
            alt={`UPI QR code to pay ${formatRupees(req.amountPaise)}`}
            width={240}
            height={240}
          />
          <p>
            <a className="button" href={req.link}>
              Open my UPI app
            </a>
          </p>
          <h3>After paying</h3>
          <div className="field">
            <label htmlFor="upi-ref">UPI reference number (12 digits, in your UPI app)</label>
            <input
              id="upi-ref"
              inputMode="numeric"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
            />
            {!refOk && <div className="error">The UPI reference number has 12 digits.</div>}
          </div>
          <AttachPicker
            kind="photo"
            photosOnly
            label="Or add a screenshot of the payment"
            fileId={shot}
            onChange={setShot}
          />
          {error && <div className="error">{error}</div>}
          <div className="actions" style={{ justifyContent: 'flex-start' }}>
            <button className="secondary" onClick={() => setReq(null)}>
              Back
            </button>
            <button
              className="primary"
              disabled={busy || !refOk || (!ref && !shot)}
              onClick={() => void tell()}
            >
              I have paid
            </button>
          </div>
          <p className="hint">The school checks its bank, then your receipt appears here.</p>
        </>
      )}
    </div>
  );
}

/* ---- Office: Fees > UPI payments ---- */

interface OfficeClaim {
  id: string;
  createdAt: string;
  amountPaise: number;
  upiRef: string | null;
  hasScreenshot: boolean;
  status: 'waiting' | 'confirmed' | 'rejected';
  rejectReason: string | null;
  studentName: string;
  admissionNo: string;
  receiptId: string | null;
}

export function UpiClaims() {
  const [status, setStatus] = useState<'waiting' | 'confirmed' | 'rejected'>('waiting');
  const [rows, setRows] = useState<OfficeClaim[] | null>(null);
  const [error, setError] = useState('');
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);
  const load = () =>
    api<{ claims: OfficeClaim[] }>('GET', `/v1/upi-claims?status=${status}`)
      .then((r) => setRows(r.claims))
      .catch((err) => setError(errorText(err)));
  useEffect(() => {
    setRows(null);
    void load();
  }, [status]);

  async function decide(c: OfficeClaim, ok: boolean) {
    setError('');
    try {
      if (ok) {
        const upiRef = refs[c.id];
        await api('POST', `/v1/upi-claims/${c.id}/confirm`, upiRef ? { upiRef } : {});
      } else {
        await api('POST', `/v1/upi-claims/${c.id}/reject`, { reason: rejecting?.reason ?? '' });
        setRejecting(null);
      }
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="card">
      <div className="notice">
        Before confirming, find the payment in the school&apos;s <strong>bank account</strong> by
        its reference number and amount. A screenshot alone is not proof: screenshots can be made
        up.
      </div>
      <nav className="tabs" aria-label="UPI payments">
        {(['waiting', 'confirmed', 'rejected'] as const).map((s) => (
          <button key={s} className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>
            {s === 'waiting' ? 'To check' : s === 'confirmed' ? 'Confirmed' : 'Not confirmed'}
          </button>
        ))}
      </nav>
      {error && <div className="error">{error}</div>}
      {rows && rows.length === 0 && <div className="hint">Nothing here.</div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Student</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>UPI reference</th>
                <th>Screenshot</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>{new Date(c.createdAt).toLocaleString('en-IN')}</td>
                  <td>
                    {c.studentName} <span className="hint">({c.admissionNo})</span>
                  </td>
                  <td style={{ textAlign: 'right' }}>{formatRupees(c.amountPaise)}</td>
                  <td>
                    {c.upiRef ??
                      (c.status === 'waiting' ? (
                        <input
                          aria-label={`Reference from the bank for ${c.studentName}`}
                          placeholder="From the bank (optional)"
                          value={refs[c.id] ?? ''}
                          onChange={(e) => setRefs({ ...refs, [c.id]: e.target.value })}
                        />
                      ) : (
                        ''
                      ))}
                  </td>
                  <td>
                    {c.hasScreenshot && (
                      <OpenFile path={`/v1/upi-claims/${c.id}/screenshot`} label="Open" />
                    )}
                  </td>
                  <td>
                    {c.status === 'waiting' && rejecting?.id !== c.id && (
                      <>
                        <button className="primary" onClick={() => void decide(c, true)}>
                          Confirm, it is in the bank
                        </button>{' '}
                        <button
                          className="secondary"
                          onClick={() => setRejecting({ id: c.id, reason: '' })}
                        >
                          Not received
                        </button>
                      </>
                    )}
                    {rejecting?.id === c.id && (
                      <>
                        <input
                          aria-label="Why it is not confirmed (the parent sees this)"
                          placeholder="Why? The parent sees this."
                          value={rejecting.reason}
                          onChange={(e) => setRejecting({ id: c.id, reason: e.target.value })}
                        />{' '}
                        <button
                          className="primary"
                          disabled={rejecting.reason.trim().length < 3}
                          onClick={() => void decide(c, false)}
                        >
                          Tell the parent
                        </button>{' '}
                        <button className="secondary" onClick={() => setRejecting(null)}>
                          Cancel
                        </button>
                      </>
                    )}
                    {c.receiptId && <Link to={`/fees/receipts/${c.receiptId}`}>Receipt</Link>}
                    {c.rejectReason && <span className="hint">{c.rejectReason}</span>}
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
