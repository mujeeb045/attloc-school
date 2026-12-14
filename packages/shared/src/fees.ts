/**
 * Fee instalments (FR-FEE-02). The fee structure screen picks a frequency and the first due
 * date; this turns them into one dated instalment per period up to the end of the year. Each
 * date can then be edited on its own.
 */
export type FeeFrequency = 'one_time' | 'monthly' | 'quarterly' | 'term' | 'half_yearly' | 'annual';

const MONTHS_APART: Record<FeeFrequency, number> = {
  one_time: 0,
  annual: 0,
  monthly: 1,
  quarterly: 3,
  term: 4,
  half_yearly: 6,
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Add months to "YYYY-MM-DD", keeping the day where the month allows (31 Jan + 1 = 28/29 Feb). */
export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface Instalment {
  label: string;
  dueOn: string;
}

export function expandInstalments(
  frequency: FeeFrequency,
  firstDueOn: string,
  yearEndsOn: string,
): Instalment[] {
  const step = MONTHS_APART[frequency];
  if (step === 0) {
    return [{ label: frequency === 'annual' ? 'Annual' : '', dueOn: firstDueOn }];
  }
  const out: Instalment[] = [];
  for (let i = 0; ; i++) {
    const dueOn = addMonths(firstDueOn, i * step);
    if (dueOn > yearEndsOn || i >= 12) break;
    const month = MONTH_NAMES[Number(dueOn.slice(5, 7)) - 1]!;
    const label =
      frequency === 'monthly'
        ? month
        : frequency === 'quarterly'
          ? `Quarter ${i + 1}`
          : frequency === 'term'
            ? `Term ${i + 1}`
            : `Half ${i + 1}`;
    out.push({ label, dueOn });
  }
  return out;
}
