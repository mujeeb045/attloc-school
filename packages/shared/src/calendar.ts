/** School calendar rules (FR-SET-02, FR-SET-05) shared by the API and the apps. */
export type SaturdayRule = 'all_working' | 'all_off' | '2nd_4th_off' | '1st_3rd_off';

/** Why a date is not a school day, or null when it is one (holidays are checked separately). */
export function weeklyOff(isoDate: string, rule: SaturdayRule): 'sunday' | 'saturday' | null {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const weekday = d.getUTCDay();
  if (weekday === 0) return 'sunday';
  if (weekday !== 6) return null;
  const nth = Math.floor((d.getUTCDate() - 1) / 7) + 1;
  if (rule === 'all_off') return 'saturday';
  if (rule === '2nd_4th_off' && (nth === 2 || nth === 4)) return 'saturday';
  if (rule === '1st_3rd_off' && (nth === 1 || nth === 3)) return 'saturday';
  return null;
}

/** Every date of a month, "YYYY-MM" → ["YYYY-MM-01", …]. */
export function datesOfMonth(month: string): string[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
