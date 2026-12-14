import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { excelDate, readCsv, readXlsx } from './sheet';

describe('reading spreadsheets', () => {
  it('reads the first sheet of an .xlsx: shared, rich and inline text, numbers, gaps', async () => {
    const file = readFileSync(join(__dirname, 'fixtures/students.xlsx'));
    const rows = await readXlsx(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
    expect(rows).toEqual([
      ['Adm No', 'Student Name', 'DOB', 'Class'],
      [1001, 'Aarav Sharma', 43618, '5th'],
      [],
      [null, 'Diya'],
    ]);
    expect(excelDate(43618)).toBe('2019-06-02');
  });

  it('reads CSV with quotes, commas and line breaks inside cells', () => {
    expect(readCsv('Name,Address\r\n"Khan, Imran","12 ""Lake"" Rd\nHyd"\n')).toEqual([
      ['Name', 'Address'],
      ['Khan, Imran', '12 "Lake" Rd\nHyd'],
    ]);
  });

  it('refuses a file that is not a spreadsheet', async () => {
    await expect(readXlsx(new TextEncoder().encode('hello').buffer)).rejects.toThrow(
      /not an Excel/,
    );
  });
});
