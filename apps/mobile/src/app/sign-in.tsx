import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { api, device, errorText, FormError } from '../lib/api';
import { confirmBackupSms, sendBackupSms, smsBackupOn, smsErrorText } from '../lib/smsBackup';
import { useSession } from '../lib/session';
import { Button, Card, ErrorText, Field, H1, Muted, Screen } from '../lib/ui';

type Step =
  | { kind: 'mobile' }
  | { kind: 'pin' }
  | { kind: 'otp'; challengeId: string }
  | { kind: 'set'; credentialToken: string };

type Session = { signedIn: true; token: string };

/** Mobile, then the PIN, or a code on WhatsApp on a new phone, then a new PIN (CHG-09). */
export default function SignIn() {
  const { signedIn } = useSession();
  const [step, setStep] = useState<Step>({ kind: 'mobile' });
  const [mobile, setMobile] = useState('');
  const [secret, setSecret] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canSms, setCanSms] = useState(false);
  const [sms, setSms] = useState<Awaited<ReturnType<typeof sendBackupSms>> | null>(null);

  // Offer an SMS if the WhatsApp code hasn't come after half a minute.
  const otpFor = step.kind === 'otp' ? step.challengeId : null;
  useEffect(() => {
    setCanSms(false);
    setSms(null);
    if (!otpFor || !smsBackupOn) return;
    const t = setTimeout(() => setCanSms(true), 30_000);
    return () => clearTimeout(t);
  }, [otpFor]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(smsErrorText(err) ?? errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function done(s: Session) {
    await signedIn(s.token);
    router.replace('/');
  }

  const start = () =>
    run(async () => {
      const r = await api<{ next: 'pin' | 'password' | 'otp'; challengeId?: string }>(
        'POST',
        '/v1/auth/start',
        { mobile, ...(await device()) },
      );
      setStep(r.next === 'otp' ? { kind: 'otp', challengeId: r.challengeId! } : { kind: 'pin' });
    });

  const signInWithPin = () =>
    run(async () => {
      await done(
        await api<Session>('POST', '/v1/auth/sign-in', { mobile, secret, ...(await device()) }),
      );
    });

  const forgot = () =>
    run(async () => {
      const r = await api<{ challengeId: string }>('POST', '/v1/auth/forgot', {
        mobile,
        ...(await device()),
      });
      setStep({ kind: 'otp', challengeId: r.challengeId });
    });

  const verify = (challengeId: string) =>
    run(async () => {
      const r = await api<Session | { next: 'set_credential'; credentialToken: string }>(
        'POST',
        sms ? '/v1/auth/otp/verify-sms' : '/v1/auth/otp/verify',
        sms
          ? { challengeId, idToken: await confirmBackupSms(sms, code), ...(await device()) }
          : { challengeId, code, ...(await device()) },
      );
      if ('credentialToken' in r) {
        setSecret('');
        setStep({ kind: 'set', credentialToken: r.credentialToken });
      } else await done(r);
    });

  const askSms = (challengeId: string) =>
    run(async () => {
      const { phoneNumber } = await api<{ phoneNumber: string }>('POST', '/v1/auth/otp/sms', {
        challengeId,
        ...(await device()),
      });
      setSms(await sendBackupSms(phoneNumber));
      setCode('');
    });

  const setPin = (credentialToken: string) =>
    run(async () => {
      if (secret !== again) throw new FormError('The two PINs are different.');
      await done(
        await api<Session>('POST', '/v1/auth/credential', {
          credentialToken,
          kind: 'pin',
          secret,
          ...(await device()),
        }),
      );
    });

  return (
    <Screen>
      <H1>Attloc</H1>
      <Card>
        {step.kind === 'mobile' && (
          <>
            <Field
              label="Mobile number"
              keyboardType="phone-pad"
              autoComplete="tel"
              value={mobile}
              onChangeText={setMobile}
              maxLength={14}
            />
            <Button
              title="Continue"
              disabled={busy || mobile.replace(/\D/g, '').length < 10}
              onPress={() => void start()}
            />
          </>
        )}
        {step.kind === 'pin' && (
          <>
            <Field
              label="Your 6-digit PIN"
              keyboardType="number-pad"
              secureTextEntry
              value={secret}
              onChangeText={setSecret}
              maxLength={64}
            />
            <Button
              title="Sign in"
              disabled={busy || !secret}
              onPress={() => void signInWithPin()}
            />
            <Button kind="link" title="Forgot PIN?" onPress={() => void forgot()} />
          </>
        )}
        {step.kind === 'otp' && (
          <>
            <Muted>
              {sms
                ? `We sent a 6-digit code by SMS to ${mobile}.`
                : `We sent a 6-digit code on WhatsApp to ${mobile}. Tap Copy code there, then paste it here.`}
            </Muted>
            <Field
              label="Code"
              keyboardType="number-pad"
              autoComplete="sms-otp"
              value={code}
              onChangeText={setCode}
              maxLength={6}
            />
            <Button
              title="Check code"
              disabled={busy || code.length !== 6}
              onPress={() => void verify(step.challengeId)}
            />
            {!sms &&
              (canSms ? (
                <Button
                  kind="link"
                  title="Not on WhatsApp? Send the code by SMS"
                  disabled={busy}
                  onPress={() => void askSms(step.challengeId)}
                />
              ) : (
                <Muted>
                  {smsBackupOn
                    ? 'If the code does not come on WhatsApp, you can ask for an SMS in half a minute.'
                    : 'No WhatsApp on this number? Ask the school office to add one that has it.'}
                </Muted>
              ))}
          </>
        )}
        {step.kind === 'set' && (
          <>
            <Muted>Choose a 6-digit PIN. You use it to sign in from now on.</Muted>
            <Field
              label="New PIN"
              keyboardType="number-pad"
              secureTextEntry
              value={secret}
              onChangeText={setSecret}
              maxLength={6}
            />
            <Field
              label="PIN again"
              keyboardType="number-pad"
              secureTextEntry
              value={again}
              onChangeText={setAgain}
              maxLength={6}
            />
            <Button
              title="Save and sign in"
              disabled={busy || secret.length !== 6}
              onPress={() => void setPin(step.credentialToken)}
            />
          </>
        )}
        <ErrorText>{error}</ErrorText>
      </Card>
    </Screen>
  );
}
