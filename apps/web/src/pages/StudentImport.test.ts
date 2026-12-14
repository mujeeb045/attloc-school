import { describe, expect, it } from 'vitest';
import { guessMapping } from './ImportParts';
import { STUDENT_FIELDS } from './StudentImport';

describe('column matching', () => {
  it('guesses fields from the headings schools use, each field once', () => {
    expect(
      guessMapping(STUDENT_FIELDS, [
        'S.No',
        'Adm. No',
        'Student Name',
        'Class',
        'Sec',
        "Father's Name",
        'Mobile',
        'Contact No',
        'D.O.B',
      ]),
    ).toEqual([
      '',
      'admissionNo',
      'fullName',
      'className',
      'sectionName',
      'fatherName',
      'fatherMobile',
      '',
      'dob',
    ]);
  });
});
