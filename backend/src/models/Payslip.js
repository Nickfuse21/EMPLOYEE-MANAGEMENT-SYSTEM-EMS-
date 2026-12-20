/**
 * Payslip model — one employee's pay for one payroll run.
 *
 * The employee's name, department and salary are *copied* onto the payslip
 * rather than referenced. A payslip is a historical document: a raise or a
 * transfer next month must not change what last month's payslip says.
 */
import mongoose from 'mongoose';

const { Schema, model } = mongoose;

const payslipSchema = new Schema(
  {
    run: { type: Schema.Types.ObjectId, ref: 'PayrollRun', required: true, index: true },
    period: { type: String, required: true },
    // Mirrors the run's state so "my payslips" is a single indexed query.
    finalized: { type: Boolean, default: false },

    employee: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    snapshot: {
      name: String,
      employeeId: String,
      email: String,
      department: String,
      designation: String,
    },

    currency: { type: String, default: 'USD' },
    annualSalary: { type: Number, required: true },

    // Attendance for the month, in working days.
    workingDays: { type: Number, required: true },
    paidDays: { type: Number, required: true },
    lopDays: { type: Number, default: 0 },
    lopBreakdown: {
      unpaidLeave: { type: Number, default: 0 },
      beforeJoining: { type: Number, default: 0 },
    },

    earnings: {
      basic: { type: Number, default: 0 },
      housing: { type: Number, default: 0 },
      special: { type: Number, default: 0 },
      gross: { type: Number, default: 0 },
    },
    // Full-month gross before loss of pay, and what loss of pay took off it.
    monthlyGross: { type: Number, default: 0 },
    lopAmount: { type: Number, default: 0 },

    deductions: {
      retirement: { type: Number, default: 0 },
      tax: { type: Number, default: 0 },
      total: { type: Number, default: 0 },
    },
    netPay: { type: Number, required: true },
  },
  { timestamps: true, toJSON: { virtuals: true } },
);

payslipSchema.index({ run: 1, employee: 1 }, { unique: true });
payslipSchema.index({ employee: 1, finalized: 1, period: -1 });

export const Payslip = model('Payslip', payslipSchema);
