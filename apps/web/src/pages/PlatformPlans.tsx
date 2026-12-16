import { useEffect, useState } from 'react';
import { formatRupees, parseRupees } from '@attloc/shared';
import { api, ApiError, errorText } from '../api';
import { formatDate } from './Fees';

/* Super Admin: Plans and offers (FR-BIL-07, CHG-15). Every change needs a reason and a code
   sent to the Super Admin's own mobile. */

interface Price {
  id: string;
  validFrom: string;
  validTo: string | null;
  yearlyPricePaise: number;
  monthlyCredits: number;
  reason: string | null;
  inForce: boolean;
}
interface Offer {
  id: string;
  code: string;
  name: string;
  kind: 'percent' | 'amount';
  value: number;
  firstYearOnly: boolean;
  appliesToPlans: string[];
  couponCode: string | null;
  validFrom: string;
  validTo: string | null;
  maxUses: number | null;
  usedCount: number;
  status: 'draft' | 'active' | 'ended';
}
interface Pack {
  id: string;
  credits: number;
  pricePaise: number;
  validityMonths: number;
  validFrom: string;
  validTo: string | null;
  inForce: boolean;
}
interface History {
  id: string;
  entity: string;
  changes: Record<string, unknown> & { reason?: string };
  at: string;
}
interface Data {
  today: string;
  role: 'owner' | 'support';
  plans: { code: string; name: string; studentLimit: number; isPro: boolean; prices: Price[] }[];
  creditPacks: Pack[];
  offers: Offer[];
  history: History[];
}

type Confirmed = { challengeId: string; otp: string; reason: string };

/** Reason + one-time code, then run the change. */
function ConfirmStep({
  onConfirm,
  label,
}: {
  label: string;
  onConfirm: (c: Confirmed) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function send() {
    setError('');
    try {
      setChallengeId(
        (await api<{ challengeId: string }>('POST', '/v1/platform/confirm-code')).challengeId,
      );
    } catch (err) {
      setError(errorText(err));
    }
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      await onConfirm({ challengeId, otp, reason });
      setChallengeId('');
      setOtp('');
      setReason('');
    } catch (err) {
      // Our own form checks throw plain errors with a readable message.
      setError(err instanceof Error && !(err instanceof ApiError) ? err.message : errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="row" style={{ alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
      <div className="field" style={{ minWidth: 260 }}>
        <label>Reason (kept in the history)</label>
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      {!challengeId ? (
        <button type="button" disabled={reason.trim().length < 3} onClick={() => void send()}>
          Send code to my phone
        </button>
      ) : (
        <>
          <div className="field" style={{ maxWidth: 140 }}>
            <label>6-digit code</label>
            <input
              inputMode="numeric"
              maxLength={6}
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
            />
          </div>
          <button type="button" disabled={busy || otp.length !== 6} onClick={() => void save()}>
            {label}
          </button>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const rupeesToPaise = (s: string) => {
  try {
    return parseRupees(s);
  } catch {
    return null;
  }
};

function offerText(o: Offer) {
  const amount = o.kind === 'percent' ? `${o.value}% off` : `${formatRupees(o.value)} off`;
  return `${amount}${o.firstYearOnly ? ', first year' : ', every year'}`;
}

export function PlatformPlans() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [price, setPrice] = useState({
    planCode: 'pro_300',
    validFrom: '',
    rupees: '',
    credits: '',
  });
  const [pack, setPack] = useState({ credits: '500', rupees: '', validFrom: '' });
  const [newOffer, setNewOffer] = useState({
    code: '',
    name: '',
    kind: 'percent' as 'percent' | 'amount',
    value: '',
    firstYearOnly: true,
    plans: [] as string[],
    coupon: '',
    validFrom: '',
    validTo: '',
    maxUses: '',
  });

  async function load() {
    setData(await api<Data>('GET', '/v1/platform/plans'));
  }
  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, []);
  if (!data) return <div className="card">{error || 'Loading…'}</div>;
  const owner = data.role === 'owner';
  const planName = (code: string) => data.plans.find((p) => p.code === code)?.name ?? code;

  return (
    <>
      <div className="card">
        <h1>Plans and offers</h1>
        <p className="hint">
          New prices apply to new sign-ups and renewals from their start date; schools keep their
          price until renewal. A rise needs 30 days&apos; notice.
        </p>
        <table>
          <thead>
            <tr>
              <th>Plan</th>
              <th>Students</th>
              <th>Price a year</th>
              <th>Credits a month</th>
              <th>From</th>
              <th>To</th>
            </tr>
          </thead>
          <tbody>
            {data.plans.flatMap((p) =>
              p.prices.map((x, i) => (
                <tr key={x.id} className={x.inForce ? 'current' : ''}>
                  <td>{i === 0 || x.inForce ? p.name : ''}</td>
                  <td>{i === 0 ? `up to ${p.studentLimit.toLocaleString('en-IN')}` : ''}</td>
                  <td>{formatRupees(x.yearlyPricePaise)}</td>
                  <td>{x.monthlyCredits}</td>
                  <td>{formatDate(x.validFrom)}</td>
                  <td>
                    {x.validTo ? formatDate(x.validTo) : '—'}
                    {x.inForce ? ' (now)' : x.validFrom > data.today ? ' (coming)' : ''}
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
        {owner && (
          <>
            <h2>Change a price</h2>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div className="field">
                <label htmlFor="pp-plan">Plan</label>
                <select
                  id="pp-plan"
                  value={price.planCode}
                  onChange={(e) => setPrice({ ...price, planCode: e.target.value })}
                >
                  {data.plans
                    .filter((p) => p.isPro)
                    .map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pp-from">Starts on</label>
                <input
                  id="pp-from"
                  type="date"
                  min={data.today}
                  value={price.validFrom}
                  onChange={(e) => setPrice({ ...price, validFrom: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="pp-rs">Price a year (₹, GST included)</label>
                <input
                  id="pp-rs"
                  inputMode="decimal"
                  value={price.rupees}
                  onChange={(e) => setPrice({ ...price, rupees: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="pp-cr">Credits a month</label>
                <input
                  id="pp-cr"
                  inputMode="numeric"
                  value={price.credits}
                  onChange={(e) => setPrice({ ...price, credits: e.target.value })}
                />
              </div>
            </div>
            <ConfirmStep
              label="Save price"
              onConfirm={async (c) => {
                const paise = rupeesToPaise(price.rupees);
                if (paise === null || !price.validFrom)
                  throw new Error('Fill in the date and price.');
                await api('POST', '/v1/platform/plan-prices', {
                  ...c,
                  planCode: price.planCode,
                  validFrom: price.validFrom,
                  yearlyPricePaise: paise,
                  monthlyCredits: Number(price.credits || 0),
                });
                setPrice({ ...price, validFrom: '', rupees: '', credits: '' });
                await load();
              }}
            />
          </>
        )}
      </div>

      <div className="card">
        <h2>Offers</h2>
        <p className="hint">
          Offers never stack: a school gets the biggest one it qualifies for. Once a school has used
          an offer its terms are locked; end it and make a new one instead.
        </p>
        <table>
          <thead>
            <tr>
              <th>Offer</th>
              <th>Discount</th>
              <th>Plans</th>
              <th>Coupon</th>
              <th>Dates</th>
              <th>Used</th>
              <th>Status</th>
              {owner && <th />}
            </tr>
          </thead>
          <tbody>
            {data.offers.map((o) => (
              <tr key={o.id}>
                <td>{o.name}</td>
                <td>{offerText(o)}</td>
                <td>
                  {o.appliesToPlans.length ? o.appliesToPlans.map(planName).join(', ') : 'All'}
                </td>
                <td>{o.couponCode ?? '—'}</td>
                <td>
                  {formatDate(o.validFrom)} to {o.validTo ? formatDate(o.validTo) : 'no end'}
                </td>
                <td>
                  {o.usedCount}
                  {o.maxUses ? ` of ${o.maxUses}` : ''}
                </td>
                <td>{o.status === 'ended' ? 'Ended' : 'Active'}</td>
                {owner && (
                  <td>
                    {o.status !== 'ended' && (
                      <details>
                        <summary>End</summary>
                        <ConfirmStep
                          label="End offer"
                          onConfirm={async (c) => {
                            await api('PATCH', `/v1/platform/offers/${o.id}`, {
                              ...c,
                              status: 'ended',
                            });
                            await load();
                          }}
                        />
                      </details>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {owner && (
          <details style={{ marginTop: 12 }}>
            <summary>New offer</summary>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div className="field">
                <label htmlFor="of-name">Name parents and schools see</label>
                <input
                  id="of-name"
                  value={newOffer.name}
                  onChange={(e) => setNewOffer({ ...newOffer, name: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="of-code">Short code (letters, digits, _)</label>
                <input
                  id="of-code"
                  value={newOffer.code}
                  onChange={(e) => setNewOffer({ ...newOffer, code: e.target.value.toLowerCase() })}
                />
              </div>
              <div className="field">
                <label htmlFor="of-kind">Discount</label>
                <select
                  id="of-kind"
                  value={newOffer.kind}
                  onChange={(e) =>
                    setNewOffer({ ...newOffer, kind: e.target.value as 'percent' | 'amount' })
                  }
                >
                  <option value="percent">% off</option>
                  <option value="amount">₹ off</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="of-value">
                  {newOffer.kind === 'percent' ? 'Percent' : 'Rupees'}
                </label>
                <input
                  id="of-value"
                  inputMode="decimal"
                  value={newOffer.value}
                  onChange={(e) => setNewOffer({ ...newOffer, value: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="of-coupon">Coupon (optional)</label>
                <input
                  id="of-coupon"
                  value={newOffer.coupon}
                  onChange={(e) =>
                    setNewOffer({ ...newOffer, coupon: e.target.value.toUpperCase() })
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="of-from">From</label>
                <input
                  id="of-from"
                  type="date"
                  value={newOffer.validFrom}
                  onChange={(e) => setNewOffer({ ...newOffer, validFrom: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="of-to">To (optional)</label>
                <input
                  id="of-to"
                  type="date"
                  value={newOffer.validTo}
                  onChange={(e) => setNewOffer({ ...newOffer, validTo: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="of-max">Most uses (optional)</label>
                <input
                  id="of-max"
                  inputMode="numeric"
                  value={newOffer.maxUses}
                  onChange={(e) => setNewOffer({ ...newOffer, maxUses: e.target.value })}
                />
              </div>
            </div>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label>
                <input
                  type="checkbox"
                  checked={newOffer.firstYearOnly}
                  onChange={(e) => setNewOffer({ ...newOffer, firstYearOnly: e.target.checked })}
                />{' '}
                First year only
              </label>
              {data.plans
                .filter((p) => p.isPro)
                .map((p) => (
                  <label key={p.code}>
                    <input
                      type="checkbox"
                      checked={newOffer.plans.includes(p.code)}
                      onChange={(e) =>
                        setNewOffer({
                          ...newOffer,
                          plans: e.target.checked
                            ? [...newOffer.plans, p.code]
                            : newOffer.plans.filter((x) => x !== p.code),
                        })
                      }
                    />{' '}
                    {p.name}
                  </label>
                ))}
              <span className="hint">No plan ticked = all plans.</span>
            </div>
            <ConfirmStep
              label="Add offer"
              onConfirm={async (c) => {
                const value =
                  newOffer.kind === 'percent'
                    ? Number(newOffer.value)
                    : rupeesToPaise(newOffer.value);
                await api('POST', '/v1/platform/offers', {
                  ...c,
                  code: newOffer.code,
                  name: newOffer.name,
                  kind: newOffer.kind,
                  value,
                  firstYearOnly: newOffer.firstYearOnly,
                  appliesToPlans: newOffer.plans,
                  newSchoolsOnly: false,
                  couponCode: newOffer.coupon || null,
                  validFrom: newOffer.validFrom,
                  validTo: newOffer.validTo || null,
                  maxUses: newOffer.maxUses ? Number(newOffer.maxUses) : null,
                });
                await load();
              }}
            />
          </details>
        )}
      </div>

      <div className="card">
        <h2>Credit top-up packs</h2>
        <table>
          <thead>
            <tr>
              <th>Credits</th>
              <th>Price</th>
              <th>Valid for</th>
              <th>From</th>
              <th>To</th>
            </tr>
          </thead>
          <tbody>
            {data.creditPacks.map((p) => (
              <tr key={p.id} className={p.inForce ? 'current' : ''}>
                <td>{p.credits.toLocaleString('en-IN')}</td>
                <td>{formatRupees(p.pricePaise)}</td>
                <td>{p.validityMonths} months</td>
                <td>{formatDate(p.validFrom)}</td>
                <td>{p.validTo ? formatDate(p.validTo) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {owner && (
          <details style={{ marginTop: 12 }}>
            <summary>Change a pack price</summary>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div className="field">
                <label htmlFor="cp-cr">Credits</label>
                <input
                  id="cp-cr"
                  inputMode="numeric"
                  value={pack.credits}
                  onChange={(e) => setPack({ ...pack, credits: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="cp-rs">Price (₹)</label>
                <input
                  id="cp-rs"
                  inputMode="decimal"
                  value={pack.rupees}
                  onChange={(e) => setPack({ ...pack, rupees: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="cp-from">Starts on</label>
                <input
                  id="cp-from"
                  type="date"
                  min={data.today}
                  value={pack.validFrom}
                  onChange={(e) => setPack({ ...pack, validFrom: e.target.value })}
                />
              </div>
            </div>
            <ConfirmStep
              label="Save pack price"
              onConfirm={async (c) => {
                await api('POST', '/v1/platform/credit-packs', {
                  ...c,
                  credits: Number(pack.credits),
                  pricePaise: rupeesToPaise(pack.rupees),
                  validityMonths: 12,
                  validFrom: pack.validFrom,
                });
                await load();
              }}
            />
          </details>
        )}
      </div>

      <div className="card">
        <h2>Change history</h2>
        {data.history.length === 0 ? (
          <div className="hint">No changes yet.</div>
        ) : (
          <ul className="inbox">
            {data.history.map((h) => (
              <li key={h.id}>
                <b>{new Date(h.at).toLocaleString('en-IN')}</b> ·{' '}
                {h.entity === 'plan_price'
                  ? `Price of ${planName(String(h.changes.plan))}`
                  : h.entity === 'offer'
                    ? 'Offer'
                    : 'Credit pack'}{' '}
                · {h.changes.reason}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
