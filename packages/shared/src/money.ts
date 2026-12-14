/**
 * Money is always held as whole paise in a safe integer (data model §1, NFR-12).
 * ₹12,000 = 1_200_000 paise. Never use floating point for amounts.
 */
export type Paise = number;

export class MoneyError extends Error {}

function assertPaise(value: number): asserts value is Paise {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`Not a whole number of paise: ${value}`);
  }
}

/**
 * Parse a rupee amount typed by a person ("12,000", "12000.5", "₹ 1,20,000.75")
 * into paise. Rejects more than two decimal places and anything that is not a number.
 */
export function parseRupees(input: string): Paise {
  const cleaned = input.replace(/[₹,\s]/g, '');
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) {
    throw new MoneyError(`Not a valid rupee amount: "${input}"`);
  }
  const [, sign, rupees = '0', fraction = ''] = match;
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, '0'));
  const result = sign ? -paise : paise;
  assertPaise(result);
  return result;
}

/**
 * Format paise the Indian way: 1200000075 → "₹1,20,00,000.75".
 * Whole rupees drop the decimals unless `alwaysShowPaise` is set.
 */
export function formatRupees(paise: Paise, opts: { alwaysShowPaise?: boolean } = {}): string {
  assertPaise(paise);
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rest = abs % 100;

  const digits = String(rupees);
  const last3 = digits.slice(-3);
  const head = digits.slice(0, -3);
  const grouped = head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;

  const showPaise = opts.alwaysShowPaise || rest !== 0;
  const fraction = showPaise ? `.${String(rest).padStart(2, '0')}` : '';
  return `${negative ? '-' : ''}₹${grouped}${fraction}`;
}

/** Add paise amounts, failing loudly instead of losing precision. */
export function sumPaise(values: readonly Paise[]): Paise {
  let total = 0;
  for (const v of values) {
    assertPaise(v);
    total += v;
  }
  assertPaise(total);
  return total;
}
