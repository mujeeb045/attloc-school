/*
 * Helpers for Excel imports (FR-STU-03, CHG-06): loose dates, genders and class names as
 * schools actually type them.
 */

/** "02-06-2019", "2/6/2019", "02.06.2019" (day first, as in India) or "2019-06-02". */
export function parseLooseDate(value: string): string | null {
  const v = value.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v);
    if (!match) return null;
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

export function parseGender(value: string): 'male' | 'female' | 'other' | null {
  const v = value.trim().toLowerCase();
  if (['m', 'male', 'boy', 'b'].includes(v)) return 'male';
  if (['f', 'female', 'girl', 'g'].includes(v)) return 'female';
  if (['o', 'other', 'others', 'transgender'].includes(v)) return 'other';
  return null;
}

/** The part of a class name that matters: "Class 5" and "class  5" are the same class. */
export function classKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^(class|std\.?|standard|grade)\s*/, '')
    .replace(/[.\s]+/g, ' ')
    .trim();
}

const ROMAN: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
};

const PRE_PRIMARY: Record<string, string> = {
  nur: 'nursery',
  nursary: 'nursery',
  'pre nursery': 'pre-nursery',
  prenursery: 'pre-nursery',
  'l k g': 'lkg',
  'u k g': 'ukg',
  'lower kg': 'lkg',
  'upper kg': 'ukg',
  pp1: 'lkg',
  pp2: 'ukg',
};

/**
 * A likely meaning for a class name the school does not have yet: "5th" -> "5",
 * "V" -> "5", "L.K.G" -> "lkg". Compare the result with classKey() of existing classes.
 */
export function classSuggestionKey(name: string): string {
  const key = classKey(name);
  const ordinal = /^(\d{1,2})\s*(st|nd|rd|th)$/.exec(key);
  if (ordinal) return ordinal[1]!;
  if (ROMAN[key]) return ROMAN[key];
  if (PRE_PRIMARY[key]) return PRE_PRIMARY[key];
  return key.replace(/\s/g, '');
}
