import { describe, expect, it } from 'vitest';
import { formatRupees, MoneyError, parseRupees, sumPaise } from './money.js';

describe('parseRupees', () => {
  it.each([
    ['12000', 1_200_000],
    ['12,000', 1_200_000],
    ['₹ 1,20,000.75', 12_000_075],
    ['0.5', 50],
    ['5.05', 505],
    ['-250', -25_000],
  ])('%s → %i paise', (input, expected) => {
    expect(parseRupees(input)).toBe(expected);
  });

  it.each(['', 'abc', '12.345', '1e5', '12..0'])('rejects %j', (input) => {
    expect(() => parseRupees(input)).toThrow(MoneyError);
  });
});

describe('formatRupees', () => {
  it.each([
    [0, '₹0'],
    [50, '₹0.50'],
    [1_200_000, '₹12,000'],
    [12_000_075, '₹1,20,000.75'],
    [1_000_000_000, '₹1,00,00,000'],
    [-25_000, '-₹250'],
  ])('%i → %s', (paise, expected) => {
    expect(formatRupees(paise)).toBe(expected);
  });

  it('can always show paise for receipts', () => {
    expect(formatRupees(1_200_000, { alwaysShowPaise: true })).toBe('₹12,000.00');
  });

  it('rejects fractional paise', () => {
    expect(() => formatRupees(1.5)).toThrow(MoneyError);
  });
});

describe('sumPaise', () => {
  it('adds whole paise', () => {
    expect(sumPaise([1_200_000, -500_000, 5])).toBe(700_005);
  });
});
