/**
 * My payslips — every user's own finalised payslips, newest month first.
 * Drafts are never shown here; they appear once payroll is finalised.
 */
import { useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { payrollApi } from '../api/features';
import type { Payslip } from '../types';
import { formatMoney, formatPeriod } from '../lib/format';
import { Spinner } from '../components/ui/Spinner';
import { PageTransition } from '../components/ui/PageTransition';
import { PayslipDocument } from '../components/payroll/PayslipDocument';

export default function PayslipsPage() {
  const [payslips, setPayslips] = useState<Payslip[] | null>(null);
  const [selected, setSelected] = useState<Payslip | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    payrollApi
      .myPayslips()
      .then((list) => {
        setPayslips(list);
        setSelected(list[0] ?? null);
      })
      .catch((err) => setError((err as Error).message));
  }, []);

  return (
    <PageTransition>
      <div className="space-y-6">
        <div className="no-print">
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-800 dark:text-white sm:text-3xl">
            <Wallet className="text-brand-500" /> My Payslips
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Your pay for each finalised month, with every earning and deduction itemised.
          </p>
        </div>

        {error && <p className="card text-sm text-red-600">{error}</p>}
        {!payslips && !error && <Spinner label="Loading payslips…" />}
        {payslips?.length === 0 && (
          <p className="card text-sm text-slate-500">No payslips yet. They appear here once a month's payroll is finalised.</p>
        )}

        {payslips && payslips.length > 0 && (
          <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
            <ul className="no-print space-y-2">
              {payslips.map((p) => (
                <li key={p._id}>
                  <button
                    onClick={() => setSelected(p)}
                    className={`card flex w-full items-center justify-between py-3 text-left transition ${
                      selected?._id === p._id ? 'ring-2 ring-brand-500' : 'hover:shadow-soft'
                    }`}
                  >
                    <span className="font-medium text-slate-700 dark:text-slate-200">{formatPeriod(p.period)}</span>
                    <span className="tabular-nums text-sm text-slate-500">{formatMoney(p.netPay, p.currency)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {selected && <PayslipDocument payslip={selected} />}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
