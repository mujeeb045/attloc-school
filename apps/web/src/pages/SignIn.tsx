import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, device, errorText, type StartResult, type VerifyResult } from '../api';
import { useSession } from '../session';
import { OtpStep, SetCredentialStep } from './AuthSteps';

type Step =
  | { kind: 'mobile' }
  | { kind: 'secret'; credential: 'pin' | 'password' }
  | { kind: 'otp'; challengeId: string }
  | { kind: 'set'; credentialToken: string };

/** One sign-in for everyone: office staff, teachers and parents (FR-ACC-02, CHG-09). */
export function SignIn() {
  const { refresh } = useSession();
  const [step, setStep] = useState<Step>({ kind: 'mobile' });
  const [mobile, setMobile] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const onStart = (r: StartResult) =>
    setStep(
      r.next === 'otp'
        ? { kind: 'otp', challengeId: r.challengeId }
        : { kind: 'secret', credential: r.next },
    );

  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(async () =>
      onStart(await api<StartResult>('POST', '/v1/auth/start', { mobile, ...device() })),
    );
  };

  const forgot = () =>
    run(async () =>
      onStart(await api<StartResult>('POST', '/v1/auth/forgot', { mobile, ...device() })),
    );

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('POST', '/v1/auth/sign-in', { mobile, secret, ...device() });
      await refresh();
    });
  };

  const onVerified = (r: VerifyResult) => {
    if ('credentialToken' in r) setStep({ kind: 'set', credentialToken: r.credentialToken });
    else void refresh();
  };

  return (
    <div className="page narrow">
      <div className="brand">Attloc</div>
      {step.kind === 'mobile' && (
        <form className="card" onSubmit={start}>
          <h2>Sign in</h2>
          <div className="field">
            <label htmlFor="mobile">Mobile number</label>
            <input
              id="mobile"
              inputMode="tel"
              autoComplete="tel"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              autoFocus
            />
          </div>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <button className="primary" disabled={busy || mobile.trim().length < 10}>
            Continue
          </button>
          <div className="hint">
            Everyone signs in here: office staff, teachers and parents. A WhatsApp code is needed
            only the first time, on a new device or to reset a forgotten PIN.
          </div>
        </form>
      )}

      {step.kind === 'secret' && (
        <form className="card" onSubmit={signIn}>
          <h2>Welcome back</h2>
          <div className="field">
            <label htmlFor="secret">{step.credential === 'pin' ? '6-digit PIN' : 'Password'}</label>
            <input
              id="secret"
              type="password"
              inputMode={step.credential === 'pin' ? 'numeric' : 'text'}
              autoComplete="current-password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoFocus
            />
          </div>
          <button type="button" className="link" onClick={() => void forgot()} disabled={busy}>
            Forgot your PIN? Get a code on WhatsApp
          </button>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setStep({ kind: 'mobile' })}>
              Back
            </button>
            <button className="primary" disabled={busy || !secret}>
              Sign in
            </button>
          </div>
        </form>
      )}

      {step.kind === 'otp' && (
        <OtpStep
          challengeId={step.challengeId}
          mobile={mobile}
          onVerified={onVerified}
          onBack={() => setStep({ kind: 'mobile' })}
        />
      )}

      {step.kind === 'set' && (
        <SetCredentialStep credentialToken={step.credentialToken} onDone={() => void refresh()} />
      )}

      <div className="hint" style={{ textAlign: 'center' }}>
        New to Attloc? <Link to="/register">Register your school (free)</Link>
      </div>
    </div>
  );
}
