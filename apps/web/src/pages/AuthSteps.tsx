import { useEffect, useState, type FormEvent } from 'react';
import type { ConfirmationResult } from 'firebase/auth';
import { api, device, errorText, type VerifyResult } from '../api';
import { confirmBackupSms, sendBackupSms, smsBackupOn, smsErrorText } from '../lib/smsBackup';

/** How long to wait for WhatsApp before offering an SMS (the server waits 20 seconds). */
const SMS_AFTER_SECONDS = 30;

/** Enter the 6-digit code sent on WhatsApp. Calls onVerified with what the server wants next. */
export function OtpStep(props: {
  challengeId: string;
  mobile: string;
  onVerified(result: VerifyResult): void;
  onBack(): void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canSms, setCanSms] = useState(false);
  const [sms, setSms] = useState<ConfirmationResult | null>(null);

  useEffect(() => {
    if (!smsBackupOn) return;
    const t = setTimeout(() => setCanSms(true), SMS_AFTER_SECONDS * 1000);
    return () => clearTimeout(t);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      props.onVerified(
        sms
          ? await api<VerifyResult>('POST', '/v1/auth/otp/verify-sms', {
              challengeId: props.challengeId,
              idToken: await confirmBackupSms(sms, code),
              ...device(),
            })
          : await api<VerifyResult>('POST', '/v1/auth/otp/verify', {
              challengeId: props.challengeId,
              code,
              ...device(),
            }),
      );
    } catch (err) {
      setError(smsErrorText(err) ?? errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function sendSms() {
    setBusy(true);
    setError('');
    try {
      const { phoneNumber } = await api<{ phoneNumber: string }>('POST', '/v1/auth/otp/sms', {
        challengeId: props.challengeId,
        ...device(),
      });
      setSms(await sendBackupSms(phoneNumber, 'sms-instead'));
      setCode('');
    } catch (err) {
      setError(smsErrorText(err) ?? errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Enter the code</h2>
      <div className="hint">
        {sms
          ? `We sent a 6-digit code by SMS to ${props.mobile}.`
          : `We sent a 6-digit code on WhatsApp to ${props.mobile}. It works for 5 minutes.`}
      </div>
      <div className="field">
        <label htmlFor="otp">{sms ? 'SMS code' : 'WhatsApp code'}</label>
        <input
          id="otp"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          autoFocus
        />
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button type="button" className="secondary" onClick={props.onBack}>
          Back
        </button>
        <button className="primary" disabled={busy || code.length !== 6}>
          Check code
        </button>
      </div>
      {!sms && (
        <p className="hint">
          {canSms ? (
            <>
              Not on WhatsApp, or the code hasn't come?{' '}
              <button
                type="button"
                id="sms-instead"
                className="link"
                disabled={busy}
                onClick={() => void sendSms()}
              >
                Send the code by SMS instead
              </button>
            </>
          ) : smsBackupOn ? (
            'If the code does not come on WhatsApp, you can ask for an SMS in half a minute.'
          ) : (
            'No WhatsApp on this number? Ask the school office to add a number that has WhatsApp.'
          )}
        </p>
      )}
    </form>
  );
}

/** Create a PIN (or a password) after the code is checked. */
export function SetCredentialStep(props: { credentialToken: string; onDone(): void }) {
  const [kind, setKind] = useState<'pin' | 'password'>('pin');
  const [secret, setSecret] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (secret !== again) {
      setError(kind === 'pin' ? 'The two PINs do not match.' : 'The two passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('POST', '/v1/auth/credential', {
        credentialToken: props.credentialToken,
        kind,
        secret,
        ...device(),
      });
      props.onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const isPin = kind === 'pin';
  return (
    <form className="card" onSubmit={submit}>
      <h2>{isPin ? 'Create your 6-digit PIN' : 'Create your password'}</h2>
      <div className="hint">
        {isPin
          ? 'You will use this PIN to sign in from now on. Avoid easy ones like 123456.'
          : 'At least 8 characters, with a letter and a digit.'}
      </div>
      <div className="field">
        <label htmlFor="secret">{isPin ? 'PIN' : 'Password'}</label>
        <input
          id="secret"
          type="password"
          inputMode={isPin ? 'numeric' : 'text'}
          maxLength={isPin ? 6 : 64}
          autoComplete="new-password"
          value={secret}
          onChange={(e) => setSecret(isPin ? e.target.value.replace(/\D/g, '') : e.target.value)}
          autoFocus
        />
      </div>
      <div className="field">
        <label htmlFor="again">Type it again</label>
        <input
          id="again"
          type="password"
          inputMode={isPin ? 'numeric' : 'text'}
          maxLength={isPin ? 6 : 64}
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(isPin ? e.target.value.replace(/\D/g, '') : e.target.value)}
        />
      </div>
      <button
        type="button"
        className="link"
        onClick={() => {
          setKind(isPin ? 'password' : 'pin');
          setSecret('');
          setAgain('');
          setError('');
        }}
      >
        {isPin ? 'Use a password instead' : 'Use a 6-digit PIN instead'}
      </button>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <button className="primary" disabled={busy || !secret}>
        Save and sign in
      </button>
    </form>
  );
}
