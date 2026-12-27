import { describe, expect, it } from 'vitest';
import { cleanUpiRef, UPI_ID, UPI_REF, upiPayLink } from './upi.js';

describe('UPI helpers', () => {
  it('checks UPI IDs and reference numbers', () => {
    expect(UPI_ID.test('alfatima@okaxis')).toBe(true);
    expect(UPI_ID.test('9876543210@ybl')).toBe(true);
    expect(UPI_ID.test('no-at-sign')).toBe(false);
    expect(UPI_ID.test('a b@ok')).toBe(false);
    expect(UPI_REF.test(cleanUpiRef('4123 4567 8901'))).toBe(true);
    expect(UPI_REF.test('12345')).toBe(false);
  });

  it('builds a UPI link with the amount in rupees', () => {
    const link = upiPayLink({
      upiId: 'alfatima@okaxis',
      payeeName: 'Al Fatima School',
      amountPaise: 1250050,
      note: 'Fees 1024 Ayesha & co',
    });
    expect(link).toBe(
      'upi://pay?pa=alfatima%40okaxis&pn=Al%20Fatima%20School&am=12500.50&cu=INR&tn=Fees%201024%20Ayesha%20%20co',
    );
  });
});
