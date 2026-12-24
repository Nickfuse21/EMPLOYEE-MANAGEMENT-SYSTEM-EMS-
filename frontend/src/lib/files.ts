/** Reading and saving files in the browser. */

/** Offers a blob as a download. */
export function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Reads a CSV file as text.
 *
 * Excel's plain "CSV" format on Windows is not UTF-8, so an accented name read
 * as UTF-8 would be silently damaged. Text that is not valid UTF-8 is decoded as
 * Windows-1252 instead. An Excel workbook is a zip archive, not text, and is
 * refused with a message that says what to do.
 */
export async function readCsvFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isWorkbook = (bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf);
  if (isWorkbook) throw new Error('That is an Excel workbook. In Excel, choose Save As and pick CSV, then try again');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
