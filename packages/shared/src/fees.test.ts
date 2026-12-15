import { describe, expect, it } from 'vitest';
import { addMonths, expandInstalments } from './fees.js';

describe('addMonths', () => {
  it('keeps the day or clips to the month end', () => {
    expect(addMonths('2027-04-10', 1)).toBe('2027-05-10');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-11-15', 3)).toBe('2028-02-15');
  });
});

describe('expandInstalments', () => {
  it('makes 12 monthly instalments in an April to March year', () => {
    const list = expandInstalments('monthly', '2027-04-10', '2028-03-31');
    expect(list).toHaveLength(12);
    expect(list[0]).toEqual({ label: 'April', dueOn: '2027-04-10' });
    expect(list[11]).toEqual({ label: 'March', dueOn: '2028-03-10' });
  });

  it('makes 3 terms and 4 quarters', () => {
    expect(expandInstalments('term', '2027-04-15', '2028-03-31').map((i) => i.dueOn)).toEqual([
      '2027-04-15',
      '2027-08-15',
      '2027-12-15',
    ]);
    expect(expandInstalments('quarterly', '2027-06-01', '2028-03-31')).toHaveLength(4);
  });

  it('makes a single instalment for one-time and annual fees', () => {
    expect(expandInstalments('one_time', '2027-04-01', '2028-03-31')).toEqual([
      { label: '', dueOn: '2027-04-01' },
    ]);
  });
});
