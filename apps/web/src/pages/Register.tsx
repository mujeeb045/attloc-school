import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, device, errorText, type StartResult, type VerifyResult } from '../api';
import { useSession } from '../session';
import { OtpStep, SetCredentialStep } from './AuthSteps';
import { BOARDS, STATES } from './options';

/** Register a school (FR-ACC-01). Every school starts on Free. */
export function Register() {
  const { refresh } = useSession();
  const [form, setForm] = useState({
    schoolName: '',
    board: 'cbse',
    boardName: '',
    city: '',
    state: 'Telangana',
    adminName: '',
    mobile: '',
    email: '',
    acceptTerms: false,
  });
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [credentialToken, setCredentialToken] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (k: keyof typeof form) => (value: string | boolean) =>
    setForm({ ...form, [k]: value });
  const needsBoardName = form.board === 'state' || form.board === 'other';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { email, boardName, ...rest } = form;
      const r = await api<StartResult>('POST', '/v1/auth/register', {
        ...rest,
        ...(email ? { email } : {}),
        ...(needsBoardName ? { boardName } : {}),
        ...device(),
      });
      if (r.next === 'otp') setChallengeId(r.challengeId);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const onVerified = (r: VerifyResult) => {
    if ('credentialToken' in r) setCredentialToken(r.credentialToken);
    else void refresh();
  };

  if (credentialToken) {
    return (
      <div className="page narrow">
        <div className="brand">Attloc</div>
        <SetCredentialStep credentialToken={credentialToken} onDone={() => void refresh()} />
      </div>
    );
  }
  if (challengeId) {
    return (
      <div className="page narrow">
        <div className="brand">Attloc</div>
        <OtpStep
          challengeId={challengeId}
          mobile={form.mobile}
          onVerified={onVerified}
          onBack={() => setChallengeId(null)}
        />
      </div>
    );
  }

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <div className="brand">Attloc</div>
      <form className="card" onSubmit={submit}>
        <h2>Register your school (free)</h2>
        <div className="row">
          <div className="field">
            <label htmlFor="schoolName">School name</label>
            <input
              id="schoolName"
              value={form.schoolName}
              onChange={(e) => set('schoolName')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="board">Board</label>
            <select id="board" value={form.board} onChange={(e) => set('board')(e.target.value)}>
              {BOARDS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {needsBoardName && (
          <div className="field">
            <label htmlFor="boardName">Name of the board</label>
            <input
              id="boardName"
              placeholder="For example: Telangana State Board"
              value={form.boardName}
              onChange={(e) => set('boardName')(e.target.value)}
            />
          </div>
        )}
        <div className="row">
          <div className="field">
            <label htmlFor="city">City</label>
            <input id="city" value={form.city} onChange={(e) => set('city')(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="state">State</label>
            <select id="state" value={form.state} onChange={(e) => set('state')(e.target.value)}>
              {STATES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="adminName">Your name</label>
            <input
              id="adminName"
              value={form.adminName}
              onChange={(e) => set('adminName')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="regMobile">Your mobile</label>
            <input
              id="regMobile"
              inputMode="tel"
              value={form.mobile}
              onChange={(e) => set('mobile')(e.target.value)}
            />
            <span className="hint">We send a code to check it, then you create your PIN.</span>
          </div>
        </div>
        <div className="field">
          <label htmlFor="email">Email (optional)</label>
          <input
            id="email"
            type="email"
            value={form.email}
            onChange={(e) => set('email')(e.target.value)}
          />
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.acceptTerms}
            onChange={(e) => set('acceptTerms')(e.target.checked)}
          />
          I accept the Terms and the Data Processing Agreement. The school controls its students’
          data; Attloc processes it for the school.
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button className="primary" disabled={busy || !form.acceptTerms}>
          Send code and create school
        </button>
        <div className="hint">Every school starts on Free (up to 100 students).</div>
      </form>
      <div className="hint" style={{ textAlign: 'center' }}>
        Already registered? <Link to="/">Sign in</Link>
      </div>
    </div>
  );
}
