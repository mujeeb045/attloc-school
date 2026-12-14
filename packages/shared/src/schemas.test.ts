import { describe, expect, it } from 'vitest';
import { academicYearLabelSchema, mobileSchema } from './schemas.js';
import { isUuid, newId } from './ids.js';

describe('mobileSchema', () => {
  it.each(['9876543210', '+91 98765 43210', '09876543210', '98765-43210'])('accepts %s', (m) => {
    expect(mobileSchema.parse(m)).toBe('9876543210');
  });
  it.each(['12345', '5876543210', '98765432101'])('rejects %s', (m) => {
    expect(mobileSchema.safeParse(m).success).toBe(false);
  });
});

describe('academicYearLabelSchema', () => {
  it('accepts consecutive years, including the century turn', () => {
    expect(academicYearLabelSchema.safeParse('2027-28').success).toBe(true);
    expect(academicYearLabelSchema.safeParse('2099-00').success).toBe(true);
  });
  it('rejects non-consecutive years', () => {
    expect(academicYearLabelSchema.safeParse('2027-29').success).toBe(false);
  });
});

describe('newId', () => {
  it('makes time-ordered UUID v7 ids', () => {
    const a = newId();
    const b = newId();
    expect(isUuid(a)).toBe(true);
    expect(a[14]).toBe('7');
    expect(a < b).toBe(true);
  });
});
