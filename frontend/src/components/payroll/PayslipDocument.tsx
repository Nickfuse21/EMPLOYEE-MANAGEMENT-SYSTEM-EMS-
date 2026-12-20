/**
 * A single payslip, laid out like the paper document it replaces.
 *
 * Wrapped in `.print-area`, so "Print / Save as PDF" prints just the payslip
 * (see the print rules in index.css) instead of the whole app around it.
 */
import { Printer } from 'lucide-react';
import type { Payslip } from '../../types';
import { formatMoney, formatPeriod } from '../../lib/format';
import { Badge } from '../ui/Badge';

export function PayslipDocument({ payslip }: { payslip: Payslip }) {
  const money = (v: number) => formatMoney(v, payslip.currency);
  const { snapshot: s, earnings: e, deductions: d } = payslip;

  return (
    <div className="card print-area">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Payslip</p>
          <h2 className="text-xl font-bold text-slate-800 dark:text-white">{formatPeriod(payslip.period)}</h2>
        </div>
        <div className="flex items-center gap-2">
          {!payslip.finalized && <Badge tone="amber" dot>Draft</Badge>}
          <button className="btn-secondary no-print" onClick={() => window.print()}>
            <Printer size={16} /> Print / Save as PDF
          </button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 py-4 text-sm sm:grid-cols-3">
        <Info label="Employee" value={s.name} />
        <Info label="Employee ID" value={s.employeeId} />
        <Info label="Department" value={s.department || '—'} />
        <Info label="Designation" value={s.designation || '—'} />
        <Info label="Annual salary" value={money(payslip.annualSalary)} />
        <Info label="Paid days" value={`${payslip.paidDays} of ${payslip.workingDays}`} />
      </dl>

      <div className="grid gap-4 sm:grid-cols-2">
        <Ledger
          title="Earnings"
          rows={[
            ['Basic', money(e.basic)],
            ['Housing allowance', money(e.housing)],
            ['Special allowance', money(e.special)],
          ]}
          total={['Gross earnings', money(e.gross)]}
        />
        <Ledger
          title="Deductions"
          rows={[
            ['Retirement contribution', money(d.retirement)],
            ['Income tax', money(d.tax)],
          ]}
          total={['Total deductions', money(d.total)]}
        />
      </div>

      {payslip.lopDays > 0 && (
        <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          Loss of pay: {payslip.lopDays} working day(s), {money(payslip.lopAmount)} of the{' '}
          {money(payslip.monthlyGross)} monthly gross
          {payslip.lopBreakdown.unpaidLeave > 0 && ` · ${payslip.lopBreakdown.unpaidLeave} day(s) of unpaid leave`}
          {payslip.lopBreakdown.beforeJoining > 0 && ` · ${payslip.lopBreakdown.beforeJoining} day(s) before joining`}
        </p>
      )}

      <div className="mt-4 flex items-center justify-between rounded-xl bg-brand-gradient px-5 py-4 text-white">
        <span className="text-sm font-medium opacity-90">Net pay</span>
        <span className="text-2xl font-bold tabular-nums">{money(payslip.netPay)}</span>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="font-medium text-slate-700 dark:text-slate-200">{value}</dd>
    </div>
  );
}

function Ledger({ title, rows, total }: { title: string; rows: [string, string][]; total: [string, string] }) {
  return (
    <div className="rounded-xl border border-slate-100 p-4 dark:border-slate-800">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{title}</p>
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between py-1 text-sm">
          <span className="text-slate-600 dark:text-slate-300">{label}</span>
          <span className="tabular-nums text-slate-700 dark:text-slate-200">{value}</span>
        </div>
      ))}
      <div className="mt-2 flex justify-between border-t border-slate-100 pt-2 text-sm font-semibold dark:border-slate-800">
        <span>{total[0]}</span>
        <span className="tabular-nums">{total[1]}</span>
      </div>
    </div>
  );
}
