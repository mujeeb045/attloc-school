/**
 * Talks to the Attloc API. The session lives in an httpOnly cookie the browser sends by
 * itself; this file never sees it. The chosen school is remembered for the school switcher.
 */

export const BASE = import.meta.env.VITE_API_BASE ?? '/api';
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

/** Send a file as the raw request body (document scans). */
export async function apiUpload(path: string, file: File, method = 'PUT'): Promise<unknown> {
  const headers: Record<string, string> = {
    'content-type': file.type,
    'x-file-name': encodeURIComponent(file.name),
  };
  const school = currentSchool();
  if (school) headers['x-school-id'] = school;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    credentials: 'include',
    body: file,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(
      res.status,
      data.error ?? 'error',
      res.status === 413
        ? 'The file is too big. Use a photo or PDF under 5 MB.'
        : res.status === 415
          ? 'Upload a photo (JPEG or PNG) or a PDF.'
          : (data.message ?? 'Upload failed. Please try again.'),
    );
  }
  return res.json().catch(() => null);
}

/** Upload a photo or PDF to attach to a notice, concern, leave or the school logo. */
export async function uploadFile(
  kind: 'attachment' | 'photo' | 'leave_document' | 'logo',
  file: File,
): Promise<string> {
  const r = (await apiUpload(`/v1/uploads?kind=${kind}`, file, 'POST')) as { fileId: string };
  return r.fileId;
}

/** Fetch a file and open it in a new tab. */
export async function apiOpenFile(path: string): Promise<void> {
  const headers: Record<string, string> = {};
  const school = currentSchool();
  if (school) headers['x-school-id'] = school;
  const tab = window.open('', '_blank');
  const res = await fetch(`${BASE}${path}`, { headers, credentials: 'include' });
  if (!res.ok) {
    tab?.close();
    const data = await res.json().catch(() => ({}));
    throw new ApiError(
      res.status,
      data.error ?? 'error',
      data.message ?? 'Could not open the file.',
    );
  }
  const url = URL.createObjectURL(await res.blob());
  if (tab) tab.location.href = url;
  else window.location.href = url;
}

/** POST and save the answer as a file (the school data export). */
export async function apiDownload(path: string, body: unknown, fallbackName: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const school = currentSchool();
  if (school) headers['x-school-id'] = school;
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Download failed.');
  }
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const errorText = (err: unknown) =>
  err instanceof ApiError
    ? err.message
    : 'Could not reach Attloc. Check your internet and try again.';

// --- Shapes the screens use -------------------------------------------------------------

export interface Me {
  user: { id: string; mobile: string; displayName: string | null; credentialKind: string | null };
  memberships: { membershipId: string; schoolId: string; schoolName: string; roles: string[] }[];
  /** Attloc's own Super Admins only. */
  platformRole?: 'owner' | 'support' | null;
  currentSchoolId: string | null;
  /** Aadhaar and APAAR fields; off until the legal check is done. */
  identityNumbers?: boolean;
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

/** The ?tab= of the address, if it is one of the page's tabs (links from the dashboard). */
export function tabFromUrl<T extends string>(tabs: readonly T[], fallback: T): T {
  const t = new URLSearchParams(window.location.search).get('tab');
  return tabs.includes(t as T) ? (t as T) : fallback;
}
