import { Link } from 'react-router';
import { useState } from 'react';
import { excelDate, readSheetFile, type Cell, type Sheet } from '../lib/sheet';

/* Shared pieces of the Excel import pages: read a file, match columns, show problems. */

export interface FieldDef {
  key: string;
  label: string;
  /** Headings that mean this field, lower case without punctuation. */
  names: string[];
  date?: boolean;
}

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[_\-:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Best guess for each column from its heading; each field is used once. */
export function guessMapping(fields: FieldDef[], headers: string[]): string[] {
  const used = new Set<string>();
  return headers.map((h) => {
    const key = normalise(h);
    const field = fields.find((f) => !used.has(f.key) && f.names.includes(key));
    if (!field) return '';
    used.add(field.key);
    return field.key;
  });
}

export function cellText(value: Cell | undefined, field: FieldDef | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return field?.date ? excelDate(value) : String(value);
  return value.trim() === '' ? null : value;
}

/** The chosen file, its column mapping and the rows to send. */
export function useImportSheet(fields: FieldDef[]) {
  const [fileName, setFileName] = useState('');
  const [sheet, setSheet] = useState<Sheet>([]);
  const [mapping, setMapping] = useState<string[]>([]);
  const [readError, setReadError] = useState('');
  const headers = (sheet[0] ?? []).map((h) => String(h ?? ''));
  const data = sheet.slice(1);
  const byKey = new Map(fields.map((f) => [f.key, f]));

  async function pick(file: File | undefined) {
    if (!file) return false;
    setReadError('');
    try {
      const rows = await readSheetFile(file);
      if (rows.length < 2) throw new Error('The file needs a heading row and at least one row.');
      setFileName(file.name);
      setSheet(rows);
      setMapping(
        guessMapping(
          fields,
          rows[0]!.map((h) => String(h ?? '')),
        ),
      );
      return true;
    } catch (err) {
      setReadError(err instanceof Error ? err.message : 'Could not read this file.');
      return false;
    }
  }

  const rows = () =>
    data.map((cells, i) => ({
      row: i + 2,
      values: Object.fromEntries(
        mapping.flatMap((key, col) => (key ? [[key, cellText(cells[col], byKey.get(key))]] : [])),
      ),
    }));

  return {
    fileName,
    headers,
    data,
    mapping,
    setMapping,
    pick,
    readError,
    rows,
    mapped: new Set(mapping.filter(Boolean)),
  };
}

export function FilePicker({ onPick }: { onPick: (file: File | undefined) => void }) {
  return (
    <div className="field">
      <label htmlFor="file">File</label>
      <input
        id="file"
        type="file"
        accept=".xlsx,.csv"
        onChange={(e) => onPick(e.target.files?.[0])}
      />
    </div>
  );
}

/** Each column with a field picker, and the first 5 rows as they will be read. */
export function MappingTable({
  fields,
  sheet,
  onChange,
}: {
  fields: FieldDef[];
  sheet: ReturnType<typeof useImportSheet>;
  onChange: (mapping: string[]) => void;
}) {
  const { headers, data, mapping, fileName } = sheet;
  const byKey = new Map(fields.map((f) => [f.key, f]));
  return (
    <>
      <h2>
        Match the columns ({data.length} rows in {fileName})
      </h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {headers.map((h, col) => (
                <th key={col} style={{ minWidth: 150 }}>
                  <div>{h || `Column ${col + 1}`}</div>
                  <select
                    aria-label={`Column ${h || col + 1}`}
                    value={mapping[col] ?? ''}
                    onChange={(e) =>
                      onChange(mapping.map((m, j) => (j === col ? e.target.value : m)))
                    }
                  >
                    <option value="">Do not import</option>
                    {fields.map((f) => (
                      <option
                        key={f.key}
                        value={f.key}
                        disabled={mapping.includes(f.key) && mapping[col] !== f.key}
                      >
                        {f.label}
                      </option>
                    ))}
                  </select>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.slice(0, 5).map((cells, i) => (
              <tr key={i}>
                {headers.map((_h, col) => (
                  <td key={col} style={mapping[col] ? undefined : { color: 'var(--muted)' }}>
                    {cellText(cells[col], byKey.get(mapping[col] ?? '')) ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export interface CheckSummary {
  total: number;
  valid: number;
  errors: { row: number; messages: string[] }[];
  errorCount: number;
  imported: number;
  /** Set when the file would take the school over its plan's student limit. */
  limit?: string | null;
}

export function CheckHeadline({ result, noun }: { result: CheckSummary; noun: string }) {
  return (
    <div>
      {result.valid} of {result.total} {noun} are ready.
      {result.errorCount > 0 &&
        ` ${result.errorCount} ${result.errorCount === 1 ? 'row needs' : 'rows need'} fixing: correct the file, choose it again, and check. Nothing is imported until every row is right.`}
      {result.limit && (
        <div className="error" role="alert">
          {result.limit} <Link to="/settings/plan">See plans</Link>
        </div>
      )}
    </div>
  );
}

export function ErrorTable({ errors }: { errors: CheckSummary['errors'] }) {
  if (errors.length === 0) return null;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Row</th>
            <th>What to fix</th>
          </tr>
        </thead>
        <tbody>
          {errors.map((e) => (
            <tr key={e.row}>
              <td>{e.row}</td>
              <td>{e.messages.join('; ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
