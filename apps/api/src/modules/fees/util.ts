let fixedToday: string | null = null;

/** Tests pin "today" so date rules (Sundays, marking on the day) do not depend on the clock. */
export function pinToday(date: string | null): void {
  fixedToday = date;
}

/** Today in India, "YYYY-MM-DD". */
export function todayIst(now = new Date()): string {
  return fixedToday ?? new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
