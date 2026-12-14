import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { badRequest } from '../../errors.js';

/** A long random token for sessions and one-time links: 32 bytes, URL-safe. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 6-digit OTP, uniformly random. */
export function newOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function otpHash(secret: string, challengeId: string, code: string): string {
  return createHmac('sha256', secret).update(`${challengeId}:${code}`).digest('hex');
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type CredentialKind = 'pin' | 'password';

/** Easy PINs anyone could guess: one digit repeated, or a straight run up or down. */
function isWeakPin(pin: string): boolean {
  if (/^(\d)\1{5}$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  const steps = new Set(digits.slice(1).map((d, i) => (d - digits[i]! + 10) % 10));
  return steps.size === 1 && (steps.has(1) || steps.has(9));
}

/** PIN: 6 digits, not an easy one. Password: 8 to 64 characters with a letter and a digit. */
export function checkCredential(kind: CredentialKind, secret: string): void {
  if (kind === 'pin') {
    if (!/^\d{6}$/.test(secret)) throw badRequest('The PIN must be 6 digits.');
    if (isWeakPin(secret)) throw badRequest('That PIN is too easy to guess. Choose another.');
    return;
  }
  if (secret.length < 8 || secret.length > 64) {
    throw badRequest('The password must be 8 to 64 characters.');
  }
  if (!/[A-Za-z]/.test(secret) || !/\d/.test(secret)) {
    throw badRequest('The password needs at least one letter and one digit.');
  }
}

/** Argon2id with the library's defaults (OWASP minimum: 19 MiB, 2 passes). */
export const hashCredential = (secret: string) => hash(secret);
export const verifyCredential = (hashed: string, secret: string) =>
  verify(hashed, secret).catch(() => false);
