/**
 * PayrollRun model — one month's payroll for the whole organisation.
 *
 * A run moves through two states:
 *
 *   draft      → prepared, can be recomputed or discarded as often as needed.
 *   finalized  → locked. Payslips become visible to employees and the figures
 *                can never be changed again.
 *
 * Finalising needs a second person (see payrollController.finalizeRun): the
 * person who prepared a run may not also approve it, which is the standard
 * "four-eyes" control for anything that moves money.
 */
import mongoose from 'mongoose';

const { Schema, model } = mongoose;

export const PAYROLL_STATUSES = Object.freeze(['draft', 'finalized']);

/** "2026-08" — one calendar month. */
export const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

const moneyTotals = {
  gross: { type: Number, default: 0 },
  lop: { type: Number, default: 0 },
  retirement: { type: Number, default: 0 },
  tax: { type: Number, default: 0 },
  deductions: { type: Number, default: 0 },
  net: { type: Number, default: 0 },
};

const payrollRunSchema = new Schema(
  {
    period: { type: String, required: true, unique: true, match: PERIOD_PATTERN },
    status: { type: String, enum: PAYROLL_STATUSES, default: 'draft', index: true },
    currency: { type: String, default: 'USD' },

    // Company working days in the month (weekends and holidays removed).
    workingDays: { type: Number, default: 0 },
    headcount: { type: Number, default: 0 },
    totals: moneyTotals,

    // People left out of the run, and why — so nobody is silently unpaid.
    skipped: [
      {
        _id: false,
        employee: { type: Schema.Types.ObjectId, ref: 'Employee' },
        name: String,
        employeeId: String,
        reason: String,
      },
    ],

    // The exact policy the figures were computed with.
    policy: { type: Schema.Types.Mixed, default: {} },

    preparedBy: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    preparedAt: { type: Date, default: Date.now },
    finalizedBy: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    finalizedAt: { type: Date, default: null },
  },
  { timestamps: true, toJSON: { virtuals: true } },
);

payrollRunSchema.index({ period: -1 });

export const PayrollRun = model('PayrollRun', payrollRunSchema);
