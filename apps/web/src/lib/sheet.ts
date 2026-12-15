/*
 * Reads the first sheet of an .xlsx file, or a .csv file, into rows of cell text.
 * No library: an .xlsx file is a zip of XML files, and browsers unzip with
 * DecompressionStream. Dates typed as dates in Excel arrive as day numbers (serials);
 * excelDate() turns them into "YYYY-MM-DD".
 */

export type Cell = string | number | null;
export type Sheet = Cell[][];

const MAX_ROWS = 5000;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Response(data as BodyInit).body!.pipeThrough(
    new DecompressionStream('deflate-raw'),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files inside a zip, by name. Only stored and deflated entries (all that Excel writes). */
async function unzip(buf: ArrayBuffer, wanted: (name: string) => boolean) {
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This is not an Excel (.xlsx) file.');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, await inflate(raw));
    else
      throw new Error('This Excel file uses a format Attloc cannot read. Save it again as .xlsx.');
  }
  return out;
}

function xml(data: Uint8Array | undefined): Document | null {
  if (!data) return null;
  return new DOMParser().parseFromString(new TextDecoder().decode(data), 'application/xml');
}

/** All text in an element, joining rich-text runs. */
const textOf = (el: Element) =>
  Array.from(el.getElementsByTagName('t'))
    .map((t) => t.textContent ?? '')
    .join('');

/** "C12" -> column index 2. */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export async function readXlsx(buf: ArrayBuffer): Promise<Sheet> {
  const files = await unzip(
    buf,
    (n) =>
      n === 'xl/workbook.xml' ||
      n === 'xl/_rels/workbook.xml.rels' ||
      n === 'xl/sharedStrings.xml' ||
      n.startsWith('xl/worksheets/sheet'),
  );
  // The first sheet in the workbook's order, wherever its file is.
  const workbook = xml(files.get('xl/workbook.xml'));
  const rels = xml(files.get('xl/_rels/workbook.xml.rels'));
  const firstRid = workbook?.getElementsByTagName('sheet')[0]?.getAttribute('r:id');
  const target = Array.from(rels?.getElementsByTagName('Relationship') ?? [])
    .find((r) => r.getAttribute('Id') === firstRid)
    ?.getAttribute('Target');
  const path = target
    ? `xl/${target.replace(/^\/?xl\//, '').replace(/^\//, '')}`
    : 'xl/worksheets/sheet1.xml';
  const sheet = xml(files.get(path) ?? files.get('xl/worksheets/sheet1.xml'));
  if (!sheet) throw new Error('No sheet found in this file.');

  const shared = Array.from(
    xml(files.get('xl/sharedStrings.xml'))?.getElementsByTagName('si') ?? [],
  ).map(textOf);
  const rows: Sheet = [];
  for (const row of Array.from(sheet.getElementsByTagName('row'))) {
    const r = Number(row.getAttribute('r') ?? rows.length + 1) - 1;
    if (r >= MAX_ROWS) throw new Error(`A file can have up to ${MAX_ROWS} rows.`);
    const cells: Cell[] = [];
    for (const c of Array.from(row.getElementsByTagName('c'))) {
      const col = columnIndex(c.getAttribute('r') ?? '');
      const type = c.getAttribute('t');
      const v = c.getElementsByTagName('v')[0]?.textContent ?? null;
      let value: Cell = null;
      if (type === 's') value = v === null ? null : (shared[Number(v)] ?? null);
      else if (type === 'inlineStr') value = textOf(c);
      else if (type === 'str' || type === 'b' || type === 'e') value = v;
      else if (v !== null && v !== '') value = Number(v);
      cells[col >= 0 ? col : cells.length] = value;
    }
    rows[r] = Array.from(cells, (x) => x ?? null);
  }
  return Array.from(rows, (x) => x ?? []);
}

/** CSV with quotes, as Excel and Google Sheets save it. */
export function readCsv(text: string): Sheet {
  const rows: Sheet = [];
  let row: Cell[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length > MAX_ROWS) throw new Error(`A file can have up to ${MAX_ROWS} rows.`);
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export async function readSheetFile(file: File): Promise<Sheet> {
  const rows = /\.csv$/i.test(file.name)
    ? readCsv(await file.text())
    : await readXlsx(await file.arrayBuffer());
  // Drop rows with nothing in them.
  return rows.filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
}

/** An Excel day number to "YYYY-MM-DD" (1900 date system). */
export function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}
