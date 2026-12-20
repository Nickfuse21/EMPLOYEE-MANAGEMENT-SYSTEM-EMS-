/**
 * Payroll (HR & Super Admin).
 *
 * Prepare a month as a draft, check it, and have a second person finalise it.
 * Drafts can be recomputed (after a late leave approval or a salary fix) or
 * discarded; a finalised month is locked and its payslips go to employees.
 */
import { useCallback, useEffect, useState } from 'react';
import { Banknote, Calculator, CheckCircle2, Download, Lock, RefreshCw, Trash2, UserX } from 'lucide-react';
import { payrollApi } from '../api/features';
import type { PayrollRun, Payslip, PersonRef } from '../types';
import { formatDate, formatMoney, formatPeriod } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { Spinner } from '../components/ui/Spinner';
import { PageTransition } from '../components/ui/PageTransition';
import { PayslipDocument } from '../components/payroll/PayslipDocument';

/** The current month as "YYYY-MM", the default for a new run. */
function thisMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

const personName = (p?: PersonRef | string | null) => (p && typeof p === 'object' ? p.name : '—');
const personId = (p?: PersonRef | string | null) => (p && typeof p === 'object' ? p._id : p ?? '');

export default function PayrollPage() {
  const { user } = useAuth();
  const [runs, setRuns] = useState<PayrollRun[] | null>(null);
  const [period, setPeriod] = useState(thisMonth());
  const [detail, setDetail] = useState<{ run: PayrollRun; payslips: Payslip[] } | null>(null);
  const [slip, setSlip] = useState<Payslip | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmFinalize, setConfirmFinalize] = useState(false);

  const openRun = useCallback(async (id: string) => {
    setSlip(null);
    setDetail(await payrollApi.run(id));
  }, []);

  const refresh = useCallback(async (selectId?: string) => {
    const list = await payrollApi.runs();
    setRuns(list);
    const target = selectId ?? list[0]?._id;
    if (target) await openRun(target);
    else setDetail(null);
  }, [openRun]);

  useEffect(() => {
    refresh().catch((err) => setError((err as Error).message));
  }, [refresh]);

  /** Runs an action, surfacing any error and leaving the button usable again. */
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const prepare = (p: string) => act(async () => {
    const run = await payrollApi.prepare(p);
    await refresh(run._id);
  });

  const run = detail?.run;
  const money = (v: number) => formatMoney(v, run?.currency);
  const preparedByMe = run && user && personId(run.preparedBy) === user._id;

  return (
    <PageTransition>
      <div className="space-y-6">
        <div className="no-print flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-800 dark:text-white sm:text-3xl">
              <Banknote className="text-brand-500" /> Payroll
            </h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Monthly payroll with loss of pay from unpaid leave, and a second person to approve every run.
            </p>
          </div>
          <div className="flex items-end gap-2">
            <label className="block">
              <span className="label">Month</span>
              <input className="input" type="month" value={period} max={thisMonth()} onChange={(e) => setPeriod(e.target.value)} />
            </label>
            <button className="btn-primary" disabled={busy || !period} onClick={() => prepare(period)}>
              <Calculator size={16} /> Prepare payroll
            </button>
          </div>
        </div>

        {error && (
          <div className="no-print rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </div>
        )}

        {!runs && !error && <Spinner label="Loading payroll…" />}
        {runs?.length === 0 && (
          <p className="card text-sm text-slate-500">No payroll yet. Pick a month above and prepare the first run.</p>
        )}

        {runs && runs.length > 0 && (
          <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
            {/* Run history. */}
            <ul className="no-print space-y-2">
              {runs.map((r) => (
                <li key={r._id}>
                  <button
                    onClick={() => act(() => openRun(r._id))}
                    className={`card flex w-full items-center justify-between gap-2 py-3 text-left transition ${
                      run?._id === r._id ? 'ring-2 ring-brand-500' : 'hover:shadow-soft'
                    }`}
                  >
                    <span className="font-medium text-slate-700 dark:text-slate-200">{formatPeriod(r.period)}</span>
                    <Badge tone={r.status === 'finalized' ? 'green' : 'amber'} dot>
                      {r.status === 'finalized' ? 'Final' : 'Draft'}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>

            {run && detail && (
              <div className="space-y-6">
                <div className="no-print card space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-white">
                        {formatPeriod(run.period)}
                        {run.status === 'finalized' ? <Lock size={16} className="text-green-600" /> : null}
                      </h2>
                      <p className="text-xs text-slate-400">
                        Prepared by {personName(run.preparedBy)} on {formatDate(run.preparedAt)}
                        {run.status === 'finalized' &&
                          ` · finalised by ${personName(run.finalizedBy)} on ${formatDate(run.finalizedAt ?? undefined)}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button className="btn-secondary" disabled={busy} onClick={() => act(() => payrollApi.exportCsv(run))}>
                        <Download size={16} /> CSV
                      </button>
                      {run.status === 'draft' && (
                        <>
                          <button className="btn-secondary" disabled={busy} onClick={() => prepare(run.period)}>
                            <RefreshCw size={16} /> Recompute
                          </button>
                          <button
                            className="btn-ghost"
                            disabled={busy}
                            onClick={() => act(async () => {
                              await payrollApi.discard(run._id);
                              await refresh();
                            })}
                          >
                            <Trash2 size={16} /> Discard
                          </button>
                          <button
                            className="btn-primary"
                            disabled={busy || Boolean(preparedByMe)}
                            title={preparedByMe ? 'Someone other than the preparer must finalise this run' : undefined}
                            onClick={() => setConfirmFinalize(true)}
                          >
                            <CheckCircle2 size={16} /> Finalise
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {run.status === 'draft' && preparedByMe && (
                    <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                      You prepared this run, so another HR Manager or the Super Admin has to finalise it.
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                    <Stat label="Employees paid" value={String(run.headcount)} />
                    <Stat label="Working days" value={String(run.workingDays)} />
                    <Stat label="Gross" value={money(run.totals.gross)} />
                    <Stat label="Deductions" value={money(run.totals.deductions)} />
                    <Stat label="Net payout" value={money(run.totals.net)} highlight />
                  </div>

                  {run.skipped.length > 0 && (
                    <div className="text-sm">
                      <p className="mb-1 flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300">
                        <UserX size={15} /> Not included ({run.skipped.length})
                      </p>
                      <p className="text-slate-500">
                        {run.skipped.map((s) => `${s.name} (${s.reason.toLowerCase()})`).join(' · ')}
                      </p>
                    </div>
                  )}
                </div>

                {/* Payslip register. */}
                <div className="no-print card overflow-x-auto p-0">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-left text-xs uppercase tracking-wider text-slate-400 dark:bg-slate-800/50">
                      <tr>
                        <th className="px-4 py-3">Employee</th>
                        <th className="px-4 py-3 text-right">Paid days</th>
                        <th className="px-4 py-3 text-right">Gross</th>
                        <th className="px-4 py-3 text-right">Deductions</th>
                        <th className="px-4 py-3 text-right">Net pay</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.payslips.map((p) => (
                        <tr
                          key={p._id}
                          onClick={() => setSlip(p)}
                          className={`cursor-pointer border-t border-slate-100 transition hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40 ${
                            slip?._id === p._id ? 'bg-brand-50/60 dark:bg-brand-500/10' : ''
                          }`}
                        >
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-700 dark:text-slate-200">{p.snapshot.name}</p>
                            <p className="text-xs text-slate-400">{p.snapshot.employeeId} · {p.snapshot.department || '—'}</p>
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            {p.paidDays}/{p.workingDays}
                            {p.lopDays > 0 && <span className="ml-1 text-xs text-amber-600">(−{p.lopDays})</span>}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">{money(p.earnings.gross)}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{money(p.deductions.total)}</td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">{money(p.netPay)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {slip && <PayslipDocument payslip={slip} />}
              </div>
            )}
          </div>
        )}
      </div>

      <Modal
        open={confirmFinalize}
        title={run ? `Finalise ${formatPeriod(run.period)} payroll?` : 'Finalise payroll?'}
        onClose={() => setConfirmFinalize(false)}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setConfirmFinalize(false)}>Cancel</button>
            <button
              className="btn-primary"
              disabled={busy}
              onClick={() => run && act(async () => {
                await payrollApi.finalize(run._id);
                setConfirmFinalize(false);
                await refresh(run._id);
              })}
            >
              <Lock size={16} /> Finalise
            </button>
          </>
        }
      >
        {run && (
          <p>
            This locks {run.headcount} payslip(s) totalling {money(run.totals.net)} net and releases them to
            employees. A finalised month can't be recomputed or deleted.
          </p>
        )}
      </Modal>
    </PageTransition>
  );
}

function Stat({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-xl p-3 ${highlight ? 'bg-brand-gradient text-white' : 'bg-slate-50 dark:bg-slate-800/50'}`}>
      <p className={`text-xs ${highlight ? 'text-white/80' : 'text-slate-400'}`}>{label}</p>
      <p className={`mt-0.5 text-base font-bold tabular-nums ${highlight ? '' : 'text-slate-800 dark:text-slate-100'}`}>{value}</p>
    </div>
  );
}
