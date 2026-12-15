import { describe, expect, it } from 'vitest';
import { datesOfMonth, weeklyOff } from './calendar.js';

describe('weeklyOff', () => {
  it('knows Sundays and the Saturday rules', () => {
    // January 2027: Saturdays are 2, 9, 16, 23, 30; Sunday the 3rd.
    expect(weeklyOff('2027-01-03', 'all_working')).toBe('sunday');
    expect(weeklyOff('2027-01-04', 'all_off')).toBeNull();
    expect(weeklyOff('2027-01-09', '2nd_4th_off')).toBe('saturday');
    expect(weeklyOff('2027-01-16', '2nd_4th_off')).toBeNull();
    expect(weeklyOff('2027-01-02', '1st_3rd_off')).toBe('saturday');
    expect(weeklyOff('2027-01-02', 'all_working')).toBeNull();
  });

  it('lists the dates of a month', () => {
    expect(datesOfMonth('2028-02')).toHaveLength(29);
    expect(datesOfMonth('2027-04')[0]).toBe('2027-04-01');
  });
});
