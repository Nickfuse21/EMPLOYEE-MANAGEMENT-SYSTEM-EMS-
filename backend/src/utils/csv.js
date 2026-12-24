/**
 * CSV reading and writing.
 *
 * The reader follows RFC 4180 (quoted cells, doubled quotes, line breaks inside
 * quotes) and also accepts what spreadsheets really produce: a UTF-8 byte-order
 * mark, and `;` or tab separators, which Excel writes in locales where the comma
 * is the decimal mark.
 */

const DELIMITERS = [',', ';', '\t'];

/** Picks the separator that occurs most often, outside quotes, in the header line. */
function detectDelimiter(text) {
  const counts = new Map(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  return DELIMITERS.reduce((best, d) => (counts.get(d) > counts.get(best) ? d : best));
}

/**
 * Parses CSV text into records. Blank lines are skipped, and every record keeps
 * the line it started on, so an error can point at the line the user sees.
 *
 * @param {string} input
 * @returns {{ line: number, cells: string[] }[]}
 * @throws {SyntaxError} when a quoted cell is never closed.
 */
export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const delimiter = detectDelimiter(text.trimStart());

  const records = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let quoteLine = 0;
  let line = 1;
  let startLine = 1;

  const endRecord = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) records.push({ line: startLine, cells });
    cells = [];
    cell = '';
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') line += 1;

    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      quoteLine = line;
      cell = '';
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n') {
      endRecord();
      startLine = line;
    } else {
      cell += ch;
    }
  }
  if (quoted) throw new SyntaxError(`The quote opened on line ${quoteLine} is never closed`);
  endRecord();

  return records;
}

/**
 * Escapes one CSV cell.
 *
 * Besides the usual quoting, a cell that starts with = + - @ (or a tab / CR) is
 * prefixed with an apostrophe. Spreadsheet apps execute such cells as formulas,
 * so an employee named `=HYPERLINK(...)` would otherwise run code on the
 * machine of whoever opens an export ("CSV injection").
 */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Rows of values → CSV text. */
export function toCsv(rows) {
  return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
