/**
 * Talks to the Attloc API. The session lives in an httpOnly cookie the browser sends by
 * itself; this file never sees it. The chosen school is remembered for the school switcher.
 */

const BASE = import.meta.env.VITE_API_BASE ?? '/api';
const DEVICE_KEY = 'attloc.deviceId';
const SCHOOL_KEY = 'attloc.schoolId';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly issues: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

/** A random id for this browser, so a returning browser is asked for a PIN, not an OTP. */
export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = `web-${crypto.randomUUID()}`;
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export const device = () => ({ deviceId: deviceId(), platform: 'web' as const });

export function currentSchool(): string | null {
  return localStorage.getItem(SCHOOL_KEY);
}

export function chooseSchool(id: string | null): void {
  if (id) localStorage.setItem(SCHOOL_KEY, id);
  else localStorage.removeItem(SCHOOL_KEY);
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const school = currentSchool();
  if (school) headers['x-school-id'] = school;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    credentials: 'include',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issue = data.issues?.[0]?.message;
    throw new ApiError(
      res.status,
      data.error ?? 'error',
      issue ?? data.message ?? 'Something went wrong. Please try again.',
      data.issues,
    );
  }
  return data as T;
}

export const errorText = (err: unknown) =>
  err instanceof ApiError
    ? err.message
    : 'Could not reach Attloc. Check your internet and try again.';

// --- Shapes the screens use -------------------------------------------------------------

export interface Me {
  user: { id: string; mobile: string; displayName: string | null; credentialKind: string | null };
  memberships: { membershipId: string; schoolId: string; schoolName: string; roles: string[] }[];
  currentSchoolId: string | null;
}

export type StartResult =
  { next: 'pin' | 'password' } | { next: 'otp'; challengeId: string; expiresInSeconds: number };

export type VerifyResult = { next: 'set_credential'; credentialToken: string } | { signedIn: true };

export interface School {
  id: string;
  name: string;
  board: string;
  boardName: string | null;
  affiliationNo: string | null;
  udiseCode: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  phone: string | null;
  email: string | null;
  classLabel: 'class' | 'std' | 'grade';
}

export interface AcademicYear {
  id: string;
  label: string;
  startsOn: string;
  endsOn: string;
  saturdayRule: string;
  schoolStartTime: string | null;
  lateAfterMinutes: number;
  isCurrent: boolean;
  status: string;
}

export interface SchoolClass {
  id: string;
  name: string;
  sortOrder: number;
  status: string;
}

export interface Section {
  id: string;
  academicYearId: string;
  classId: string;
  className: string;
  name: string;
}

export interface Holiday {
  id: string;
  name: string;
  fromDate: string;
  toDate: string;
  audience: 'everyone' | 'students' | 'staff';
}
