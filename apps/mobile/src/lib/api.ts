import { getItem, removeItem, setItem } from './store';

/** API address: set EXPO_PUBLIC_API_BASE at build time; the Android emulator reaches the PC at 10.0.2.2. */
export const BASE = process.env.EXPO_PUBLIC_API_BASE ?? 'http://10.0.2.2:3000';

const TOKEN = 'attloc.session';
const DEVICE = 'attloc.device';
const SCHOOL = 'attloc.school';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Our own checks throw a plain Error with a readable message. */
export class FormError extends Error {}

export const errorText = (err: unknown) =>
  err instanceof ApiError || err instanceof FormError
    ? err.message
    : 'Could not reach Attloc. Check your internet and try again.';

let token: string | null = null;
let schoolId: string | null = null;

export async function loadStored() {
  token = await getItem(TOKEN);
  schoolId = await getItem(SCHOOL);
  return { token, schoolId };
}

export async function saveToken(t: string | null) {
  token = t;
  if (t) await setItem(TOKEN, t);
  else await removeItem(TOKEN);
}

export async function saveSchool(id: string | null) {
  schoolId = id;
  if (id) await setItem(SCHOOL, id);
  else await removeItem(SCHOOL);
}

export async function device() {
  let id = await getItem(DEVICE);
  if (!id) {
    id = `and-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    await setItem(DEVICE, id);
  }
  return { deviceId: id, platform: 'android' as const, appVersion: '1.0.0' };
}

/** Sign-in and school headers, for requests made outside api() (file uploads). */
export function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (schoolId) headers['x-school-id'] = schoolId;
  return headers;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = authHeaders();
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach Attloc. Check your internet and try again.');
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error ?? 'error',
      data?.message ?? 'Something went wrong. Please try again.',
    );
  }
  return data as T;
}

export interface Me {
  user: { id: string; mobile: string; displayName: string | null };
  memberships: { membershipId: string; schoolId: string; schoolName: string; roles: string[] }[];
}

export const formatDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
