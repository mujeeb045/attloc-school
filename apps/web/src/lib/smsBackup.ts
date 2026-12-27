import type { ConfirmationResult } from 'firebase/auth';

/**
 * Backup for sign-in codes when WhatsApp doesn't arrive: Firebase phone sign-in sends an SMS
 * (decided 27 Dec 2026, with a daily limit on the server). Firebase is only used to prove the
 * number; Attloc's own session follows. Loaded only when someone asks for an SMS.
 */
const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const smsBackupOn = Boolean(config.apiKey && config.projectId && config.appId);

/** Sends the SMS. `buttonId` is the element Firebase's invisible reCAPTCHA attaches to. */
export async function sendBackupSms(
  phoneNumber: string,
  buttonId: string,
): Promise<ConfirmationResult> {
  const [{ initializeApp, getApps }, auth] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
  ]);
  const app = getApps()[0] ?? initializeApp(config);
  const a = auth.getAuth(app);
  a.languageCode = 'en';
  const captcha = new auth.RecaptchaVerifier(a, buttonId, { size: 'invisible' });
  try {
    return await auth.signInWithPhoneNumber(a, phoneNumber, captcha);
  } catch (err) {
    captcha.clear();
    throw err;
  }
}

/** Checks the typed SMS code with Firebase and returns its proof for the Attloc server. */
export async function confirmBackupSms(c: ConfirmationResult, code: string): Promise<string> {
  const cred = await c.confirm(code);
  const idToken = await cred.user.getIdToken();
  const { signOut, getAuth } = await import('firebase/auth');
  await signOut(getAuth()).catch(() => undefined);
  return idToken;
}

/** Firebase's errors in plain words. */
export function smsErrorText(err: unknown): string | null {
  const code = (err as { code?: string }).code ?? '';
  if (code === 'auth/invalid-verification-code') return 'That code is wrong. Check the SMS.';
  if (code === 'auth/code-expired') return 'That code has expired. Ask for a new one.';
  if (code === 'auth/too-many-requests' || code === 'auth/quota-exceeded') {
    return 'SMS codes are busy right now. Please use WhatsApp, or try again later.';
  }
  if (code.startsWith('auth/')) return 'The SMS could not be sent. Please use WhatsApp.';
  return null;
}
