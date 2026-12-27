import { Platform } from 'react-native';

/**
 * Backup for sign-in codes when WhatsApp doesn't arrive: Firebase phone sign-in sends an SMS
 * (decided 27 Dec 2026; the server caps how many go out each day). Firebase only proves the
 * number; the Attloc session follows. Android only: the web export used for screen checks
 * has no native Firebase.
 */
type Confirmation = {
  confirm(code: string): Promise<{ user: { getIdToken(): Promise<string> } } | null>;
};

export const smsBackupOn = Platform.OS === 'android';

function firebaseAuth() {
  // Loaded only on Android, where the native module exists.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('@react-native-firebase/auth') as typeof import('@react-native-firebase/auth');
}

export async function sendBackupSms(phoneNumber: string): Promise<Confirmation> {
  const a = firebaseAuth();
  return (await a.signInWithPhoneNumber(a.getAuth(), phoneNumber)) as unknown as Confirmation;
}

export async function confirmBackupSms(c: Confirmation, code: string): Promise<string> {
  const cred = await c.confirm(code);
  if (!cred) throw new Error('auth/invalid-verification-code');
  const idToken = await cred.user.getIdToken();
  const a = firebaseAuth();
  await a.signOut(a.getAuth()).catch(() => undefined);
  return idToken;
}

/** Firebase's errors in plain words, or null if it isn't one of Firebase's. */
export function smsErrorText(err: unknown): string | null {
  const code = (err as { code?: string }).code ?? (err as Error).message ?? '';
  if (code.includes('invalid-verification-code')) return 'That code is wrong. Check the SMS.';
  if (code.includes('code-expired') || code.includes('session-expired')) {
    return 'That code has expired. Ask for a new one.';
  }
  if (code.includes('too-many-requests') || code.includes('quota-exceeded')) {
    return 'SMS codes are busy right now. Please use WhatsApp, or try again later.';
  }
  if (code.startsWith('auth/')) return 'The SMS could not be sent. Please use WhatsApp.';
  return null;
}
