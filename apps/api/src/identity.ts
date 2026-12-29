/* Aadhaar and APAAR switch (see AppDeps.identityNumbers). */

const IDENTITY_KEYS = new Set(['aadhaar', 'apaarId']);

/** True if a JSON body carries a filled-in Aadhaar or APAAR number anywhere inside it. */
export function hasIdentityNumber(body: unknown, depth = 0): boolean {
  if (depth > 6 || body === null || typeof body !== 'object' || Buffer.isBuffer(body)) {
    return false;
  }
  if (Array.isArray(body)) return body.some((x) => hasIdentityNumber(x, depth + 1));
  return Object.entries(body).some(([k, v]) =>
    IDENTITY_KEYS.has(k)
      ? typeof v === 'string'
        ? v.trim() !== ''
        : v !== null && v !== undefined
      : hasIdentityNumber(v, depth + 1),
  );
}

/** Document types for Aadhaar or APAAR papers, hidden while identity numbers are off. */
export const isIdentityPaper = (name: string) => /aadh?aar|apaar/i.test(name);
