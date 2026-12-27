import { router } from 'expo-router';
import { useState } from 'react';
import { api, device, errorText, FormError } from '../lib/api';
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

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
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
        '/v1/auth/otp/verify',
        { challengeId, code, ...(await device()) },
      );
      if ('credentialToken' in r) {
        setSecret('');
        setStep({ kind: 'set', credentialToken: r.credentialToken });
      } else await done(r);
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
              We sent a 6-digit code on WhatsApp to {mobile}. Tap Copy code there, then paste it
              here. No WhatsApp on this number? Ask the school office to add one that has it.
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
