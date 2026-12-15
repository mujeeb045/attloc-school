import { p256 } from '@noble/curves/nist.js';
import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { getItem, removeItem, setItem } from './store';

/*
 * The check-in key (FR-ATT-09). Registering this phone makes a P-256 key pair: the public
 * half goes to the school for an Admin to approve, the private half stays in the phone's
 * secure store and can only be read after the phone's fingerprint or screen lock. A scan
 * signs "<QR text>|<staffMemberId>"; the server checks it against the approved public key.
 */

const web = Platform.OS === 'web';
const keyName = (schoolId: string) => `checkin_key_${schoolId}`;
const deviceName = (schoolId: string) => `checkin_device_${schoolId}`;
const LOCKED: SecureStore.SecureStoreOptions = {
  requireAuthentication: true,
  authenticationPrompt: 'Confirm it is you to check in',
};

// SubjectPublicKeyInfo header for an uncompressed P-256 point (what the server reads).
const SPKI_P256 = '3059301306072a8648ce3d020106082a8648ce3d030107034200';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63]! : '=';
    out += i + 2 < bytes.length ? B64[n & 63]! : '=';
  }
  return out;
}
const utf8 = (s: string) => new TextEncoder().encode(s);

/** Makes a new key pair, keeps the private half locked, returns the public key (SPKI, base64). */
export async function makeKey(schoolId: string): Promise<string> {
  const secret = p256.utils.randomSecretKey(getRandomBytes(48));
  const pub = p256.getPublicKey(secret, false);
  if (web) await setItem(keyName(schoolId), hex(secret));
  else await SecureStore.setItemAsync(keyName(schoolId), hex(secret), LOCKED);
  await removeItem(deviceName(schoolId));
  return base64(fromHex(SPKI_P256 + hex(pub)));
}

export const saveDeviceId = (schoolId: string, id: string) => setItem(deviceName(schoolId), id);
export const storedDeviceId = (schoolId: string) => getItem(deviceName(schoolId));

/** Signs a scan. Asks for the fingerprint or screen lock; null if it was not confirmed. */
export async function signScan(
  schoolId: string,
  text: string,
  staffMemberId: string,
): Promise<string | null> {
  let secret: string | null;
  try {
    secret = web
      ? await getItem(keyName(schoolId))
      : await SecureStore.getItemAsync(keyName(schoolId), LOCKED);
  } catch {
    return null;
  }
  if (!secret) return null;
  const sig = p256.sign(utf8(`${text}|${staffMemberId}`), fromHex(secret), { format: 'der' });
  return base64(sig);
}
