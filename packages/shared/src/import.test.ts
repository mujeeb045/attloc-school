import { describe, expect, it } from 'vitest';
import { classKey, classSuggestionKey, parseGender, parseLooseDate } from './import.js';

describe('import helpers', () => {
  it('reads dates day first, and refuses impossible ones', () => {
    expect(parseLooseDate('02-06-2019')).toBe('2019-06-02');
    expect(parseLooseDate('2/6/2019')).toBe('2019-06-02');
    expect(parseLooseDate('02.06.2019')).toBe('2019-06-02');
    expect(parseLooseDate('2019-06-02')).toBe('2019-06-02');
    expect(parseLooseDate('31-02-2019')).toBeNull();
    expect(parseLooseDate('June 2019')).toBeNull();
  });

  it('reads genders as schools write them', () => {
    expect(parseGender('M')).toBe('male');
    expect(parseGender('Girl')).toBe('female');
    expect(parseGender('x')).toBeNull();
  });

  it('matches class names and suggests near matches', () => {
    expect(classKey('Class 5')).toBe('5');
    expect(classKey(' STD. 5 ')).toBe('5');
    expect(classKey('LKG')).toBe('lkg');
    expect(classSuggestionKey('5th')).toBe('5');
    expect(classSuggestionKey('V')).toBe('5');
    expect(classSuggestionKey('L.K.G')).toBe('lkg');
    expect(classSuggestionKey('Nursary')).toBe('nursery');
  });
});
