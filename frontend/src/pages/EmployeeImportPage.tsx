/**
 * Import employees from a CSV file (Super Admin & HR).
 *
 * Choose a file, see every row checked before anything is saved, import, then
 * download the temporary passwords. An import is all or nothing, so the button
 * stays disabled until every row is clean.
 */
import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, FileSpreadsheet, RefreshCw, Upload, Users } from 'lucide-react';
import { employeeApi } from '../api/employees';
import type { ImportDateFormat, ImportedEmployee, ImportPreview } from '../types';
import { ROLE_LABELS } from '../lib/constants';
import { readCsvFile, saveFile } from '../lib/files';
import { Spinner } from '../components/ui/Spinner';
import { PageTransition } from '../components/ui/PageTransition';

const DATE_FORMATS: { value: ImportDateFormat; label: string }[] = [
  { value: 'ymd', label: '2026-04-03 (year first)' },
  { value: 'dmy', label: '03/04/2026 is 3 April' },
  { value: 'mdy', label: '03/04/2026 is March 4' },
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function EmployeeImportPage() {
  const picker = useRef<HTMLInputElement>(null);
  // Kept so that changing the date order can check the same file again.
  const [file, setFile] = useState<File | null>(null);
  const [csv, setCsv] = useState('');
  const [dateFormat, setDateFormat] = useState<ImportDateFormat>('ymd');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [created, setCreated] = useState<ImportedEmployee[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState<'checking' | 'importing' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');

  const check = async (next: File, format: ImportDateFormat) => {
    setFile(next);
    setPreview(null);
    setError('');
    setBusy('checking');
    try {
      const text = await readCsvFile(next);
      const result = await employeeApi.previewImport(text, format);
      setCsv(text);
      setPreview(result);
      setOnlyErrors(result.invalid > 0);
    } catch (err) {
      // Browsers refuse to re-read a file that changed on disk after it was chosen.
      const changed = err instanceof DOMException;
      const details = (err as { details?: Record<string, string> }).details;
      setError(
        changed
          ? 'The file has changed since you chose it. Choose it again'
          : (details && Object.values(details)[0]) || (err as Error).message,
      );
    } finally {
      setBusy(null);
    }
  };

  const runImport = async () => {
    setBusy('importing');
    setError('');
    try {
      setCreated(await employeeApi.runImport(csv, dateFormat));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped && !busy) check(dropped, dateFormat);
  };

  const downloadPasswords = () => {
    // Names are quoted and defused by hand here because the passwords exist only
    // in this page: the server keeps nothing it could build the file from.
    const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const rows = (created ?? []).map((e) => [e.employeeId, e.name, e.email, e.temporaryPassword]);
    const text = [['Employee ID', 'Name', 'Email', 'Temporary password'], ...rows]
      .map((r) => r.map(cell).join(','))
      .join('\r\n');
    // The byte-order mark makes Excel read accented names correctly.
    saveFile(new Blob(['\uFEFF', text, '\r\n'], { type: 'text/csv;charset=utf-8' }), 'temporary-passwords.csv');
    setSaved(true);
  };

  const rows = preview?.rows.filter((r) => !onlyErrors || r.errors.length) ?? [];

  return (
    <PageTransition>
      <div className="space-y-6">
        <div>
          <Link to="/employees" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand-600 dark:text-slate-400">
            <ArrowLeft size={16} /> Employees
          </Link>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold text-slate-800 dark:text-white sm:text-3xl">Import employees</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Add up to 200 people from a CSV file. Every row is checked before anything is saved.
              </p>
            </div>
            {!created && (
              <button
                className="btn-secondary"
                onClick={() => employeeApi.downloadImportTemplate().catch((err) => setError((err as Error).message))}
              >
                <Download size={16} /> Template
              </button>
            )}
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </div>
        )}

        {created ? (
          <div className="card space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 shrink-0 text-green-600" />
                <div>
                  <h2 className="font-semibold text-slate-800 dark:text-white">{plural(created.length, 'employee')} added</h2>
                  <p className="mt-1 max-w-xl text-sm text-slate-500 dark:text-slate-400">
                    Each person has a temporary password to sign in with. These are shown only now and cannot be
                    recovered later, so download them before you leave, and ask everyone to change theirs.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={saved ? 'btn-secondary' : 'btn-primary'} onClick={downloadPasswords}>
                  <Download size={16} /> {saved ? 'Download again' : 'Download passwords'}
                </button>
                <Link to="/employees" className={saved ? 'btn-primary' : 'btn-secondary'}>
                  <Users size={16} /> View employees
                </Link>
              </div>
            </div>
            <div className="max-h-[28rem] overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    {['ID', 'Name', 'Email', 'Temporary password'].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {created.map((e) => (
                    <tr key={e.employeeId} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-500">{e.employeeId}</td>
                      <td className="px-3 py-2 font-medium">{e.name}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{e.email}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono">{e.temporaryPassword}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <>
            <div className="card grid gap-5 md:grid-cols-[1fr_260px]">
              <button
                type="button"
                disabled={!!busy}
                onClick={() => picker.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
                className={`flex min-h-[8rem] items-center justify-center gap-4 rounded-xl border-2 border-dashed p-5 text-left transition ${
                  dragging
                    ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10'
                    : 'border-slate-300 hover:border-brand-400 dark:border-slate-700'
                }`}
              >
                <FileSpreadsheet size={30} className="shrink-0 text-brand-500" />
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-slate-700 dark:text-slate-200">
                    {file ? file.name : 'Choose a CSV file or drop it here'}
                  </span>
                  <span className="text-sm text-slate-500 dark:text-slate-400">
                    {file ? 'Choose a different file' : 'The first line names the columns. Name and Email are required.'}
                  </span>
                </span>
              </button>
              <input
                ref={picker}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                aria-label="CSV file"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  e.target.value = ''; // So choosing the same file again still fires.
                  if (chosen) check(chosen, dateFormat);
                }}
              />
              <label className="block">
                <span className="label">Dates in the file</span>
                <select
                  className="input"
                  value={dateFormat}
                  disabled={!!busy}
                  onChange={(e) => {
                    const format = e.target.value as ImportDateFormat;
                    setDateFormat(format);
                    if (file) check(file, format);
                  }}
                >
                  {DATE_FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
                <span className="mt-2 block text-xs text-slate-500 dark:text-slate-400">
                  Managers can be given by email or employee ID, and can be in the same file.
                </span>
              </label>
            </div>

            {busy === 'checking' && <Spinner label="Checking the file…" />}

            {preview && (
              <div className="card overflow-hidden p-0">
                <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <div className="flex items-start gap-3">
                    {preview.invalid ? (
                      <AlertTriangle className="mt-0.5 shrink-0 text-amber-500" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 shrink-0 text-green-600" />
                    )}
                    <div>
                      <p className="font-semibold text-slate-800 dark:text-white">
                        {preview.invalid
                          ? `${preview.invalid} of ${plural(preview.total, 'row')} need fixing`
                          : `${plural(preview.total, 'employee')} ready to import`}
                      </p>
                      <p className="text-sm text-slate-500 dark:text-slate-400">
                        {preview.invalid
                          ? 'Correct them in your spreadsheet, save, and choose the file again. Nothing has been saved.'
                          : 'Nothing has been saved yet.'}
                        {preview.ignoredColumns.length > 0 && ` Columns not used: ${preview.ignoredColumns.join(', ')}.`}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {preview.invalid > 0 && (
                      <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                        <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />
                        Only rows to fix
                      </label>
                    )}
                    <button className="btn-primary" disabled={!!busy || preview.invalid > 0} onClick={runImport}>
                      {busy === 'importing' ? <RefreshCw size={16} className="animate-spin" /> : <Upload size={16} />}
                      {busy === 'importing' ? 'Importing…' : `Import ${plural(preview.total, 'employee')}`}
                    </button>
                  </div>
                </div>
                <div className="max-h-[32rem] overflow-auto border-t border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left text-sm">
                    <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      <tr>
                        {['Line', 'Employee', 'Job', 'Role', 'Manager', 'Joining date', 'Salary'].map((h) => (
                          <th key={h} className="whitespace-nowrap px-5 py-3 font-semibold">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(({ line, values: v, errors }) => (
                        <tr key={line} className={`border-b border-slate-100 align-top last:border-0 dark:border-slate-800/60 ${errors.length ? 'bg-red-50/60 dark:bg-red-500/5' : ''}`}>
                          <td className="px-5 py-3 tabular-nums text-slate-500">{line}</td>
                          <td className="min-w-[16rem] px-5 py-3">
                            <p className="font-semibold text-slate-800 dark:text-slate-100">{v.name || 'No name'}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{v.email || 'No email'}</p>
                            {errors.length > 0 && (
                              <ul className="mt-1.5 space-y-0.5 text-xs font-medium text-red-700 dark:text-red-300">
                                {errors.map((e) => <li key={e}>{e}</li>)}
                              </ul>
                            )}
                          </td>
                          <td className="px-5 py-3 text-slate-600 dark:text-slate-300">
                            {v.designation || '—'}
                            <span className="block text-xs text-slate-500 dark:text-slate-400">{v.department}</span>
                          </td>
                          <td className="whitespace-nowrap px-5 py-3 text-slate-600 dark:text-slate-300">{ROLE_LABELS[v.role ?? 'employee']}</td>
                          <td className="px-5 py-3 text-slate-600 dark:text-slate-300">{v.manager || '—'}</td>
                          <td className="whitespace-nowrap px-5 py-3 tabular-nums text-slate-600 dark:text-slate-300">{v.joiningDate ?? (errors.length ? '—' : 'Today')}</td>
                          <td className="px-5 py-3 tabular-nums text-slate-600 dark:text-slate-300">{v.salary?.toLocaleString('en-US') ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </PageTransition>
  );
}
