/**
 * Payroll engine.
 *
 * Turns an annual salary into a month's payslip:
 *
 *   1. Work out the month's *working* days from the company calendar (the same
 *      calendar the leave engine uses, so weekends and public holidays agree).
 *   2. Subtract loss-of-pay days: approved *unpaid* leave inside the month, and
 *      the working days before a mid-month joiner's first day.
 *   3. Pay the monthly gross in proportion to the days actually payable, split
 *      into the components defined by the payroll policy.
 *   4. Deduct the retirement contribution (pre-tax) and income tax.
 *
 * All money arithmetic is done in whole cents and converted back at the end,
 * so a run never accumulates floating-point drift (0.1 + 0.2 problems) and the
 * run totals always equal the sum of the payslips exactly.
 */
import { Employee } from '../models/Employee.js';
import { LeaveRequest } from '../models/LeaveRequest.js';
import { toUtcMidnight } from '../models/Holiday.js';
import { PAYROLL_POLICY } from '../config/payroll.js';
import { countWorkingDays } from './leaveCalendarService.js';

const toCents = (amount) => Math.round(Number(amount) * 100);
const fromCents = (cents) => cents / 100;

/** First and last day (UTC midnight) of a "YYYY-MM" period. */
export function periodBounds(period) {
  const [year, month] = period.split('-').map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0)),
  };
}

/** The current calendar month as "YYYY-MM" (UTC). */
export function currentPeriod(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Annual tax on `taxableCents` under a progressive bracket schedule.
 * Each rate applies only to the slice of income inside its own bracket.
 */
export function annualTaxCents(taxableCents, brackets = PAYROLL_POLICY.taxBrackets) {
  let tax = 0;
  let floor = 0;
  for (const { upTo, rate } of brackets) {
    const ceiling = upTo === null ? Infinity : toCents(upTo);
    if (taxableCents <= floor) break;
    const slice = Math.min(taxableCents, ceiling) - floor;
    tax += slice * rate;
    floor = ceiling;
  }
  return Math.round(tax);
}

/**
 * Pure payslip arithmetic — no database access, so it is easy to test and to
 * reason about.
 *
 * @param {object} input
 * @param {number} input.annualSalary  annual gross, in currency units.
 * @param {number} input.workingDays   company working days in the month.
 * @param {number} input.lopDays       unpaid working days in the month.
 * @param {object} [policy]
 */
export function calculatePay({ annualSalary, workingDays, lopDays }, policy = PAYROLL_POLICY) {
  const monthlyGross = Math.round(toCents(annualSalary) / 12);
  const unpaid = Math.min(Math.max(lopDays, 0), workingDays);
  const paidDays = workingDays - unpaid;
  const share = workingDays > 0 ? paidDays / workingDays : 0;

  const basic = Math.round(monthlyGross * policy.structure.basic * share);
  const housing = Math.round(monthlyGross * policy.structure.housing * share);
  const earnedGross = Math.round(monthlyGross * share);
  // The allowance absorbs rounding, so the components always add up to gross.
  const special = earnedGross - basic - housing;

  const retirement = Math.round(basic * policy.retirementRate);
  // Tax is assessed on the month's taxable pay as if it continued all year,
  // then spread back over twelve months.
  const taxableMonthly = earnedGross - retirement;
  const tax = Math.round(annualTaxCents(taxableMonthly * 12, policy.taxBrackets) / 12);
  const totalDeductions = retirement + tax;

  return {
    workingDays,
    paidDays,
    lopDays: unpaid,
    monthlyGross: fromCents(monthlyGross),
    lopAmount: fromCents(monthlyGross - earnedGross),
    earnings: {
      basic: fromCents(basic),
      housing: fromCents(housing),
      special: fromCents(special),
      gross: fromCents(earnedGross),
    },
    deductions: {
      retirement: fromCents(retirement),
      tax: fromCents(tax),
      total: fromCents(totalDeductions),
    },
    netPay: fromCents(earnedGross - totalDeductions),
  };
}

/** The later of two dates. */
const maxDate = (a, b) => (a > b ? a : b);
/** The earlier of two dates. */
const minDate = (a, b) => (a < b ? a : b);

/**
 * Approved unpaid leave that falls inside the month, in working days.
 *
 * A request can straddle two months ("29 Jul → 4 Aug"); only the part inside
 * this month is charged here, so the other part is charged in its own month and
 * nothing is deducted twice.
 */
export async function unpaidLeaveDays(employeeId, start, end) {
  const requests = await LeaveRequest.find({
    employee: employeeId,
    type: 'unpaid',
    status: 'approved',
    startDate: { $lte: end },
    endDate: { $gte: start },
  }).select('startDate endDate halfDay');

  let total = 0;
  for (const req of requests) {
    const from = maxDate(toUtcMidnight(req.startDate), start);
    const to = minDate(toUtcMidnight(req.endDate), end);
    const { days } = await countWorkingDays(from, to);
    total += req.halfDay ? Math.min(days, 0.5) : days;
  }
  return total;
}

/**
 * Working days in the month before the employee's first day. Someone who joins
 * on the 15th is not paid for the 1st to the 14th.
 */
async function daysBeforeJoining(joiningDate, start, end) {
  if (!joiningDate) return 0;
  const joined = toUtcMidnight(joiningDate);
  if (joined <= start) return 0;
  const lastUnpaid = new Date(joined);
  lastUnpaid.setUTCDate(lastUnpaid.getUTCDate() - 1);
  const { days } = await countWorkingDays(start, minDate(lastUnpaid, end));
  return days;
}

/**
 * Computes every payslip for a period, without saving anything.
 *
 * @returns {Promise<{ workingDays, payslips: object[], skipped: object[], totals: object }>}
 */
export async function computePayroll(period, policy = PAYROLL_POLICY) {
  const { start, end } = periodBounds(period);
  const { days: workingDays } = await countWorkingDays(start, end);

  // Everyone on the books who had started by the end of the month.
  const employees = await Employee.find({ isDeleted: false })
    .select('name email employeeId department designation salary joiningDate status')
    .sort({ employeeId: 1 })
    .lean();

  const payslips = [];
  const skipped = [];
  const totals = { gross: 0, lop: 0, retirement: 0, tax: 0, deductions: 0, net: 0 };

  for (const emp of employees) {
    const skip = (reason) =>
      skipped.push({ employee: emp._id, name: emp.name, employeeId: emp.employeeId, reason });

    if (emp.status !== 'active') {
      skip('Inactive');
      continue;
    }
    if (emp.joiningDate && toUtcMidnight(emp.joiningDate) > end) {
      skip('Joins after this period');
      continue;
    }
    if (!emp.salary || emp.salary <= 0) {
      skip('No salary on record');
      continue;
    }

    const unpaidLeave = await unpaidLeaveDays(emp._id, start, end);
    const beforeJoining = await daysBeforeJoining(emp.joiningDate, start, end);
    const pay = calculatePay(
      { annualSalary: emp.salary, workingDays, lopDays: unpaidLeave + beforeJoining },
      policy,
    );

    payslips.push({
      period,
      employee: emp._id,
      snapshot: {
        name: emp.name,
        employeeId: emp.employeeId,
        email: emp.email,
        department: emp.department || '',
        designation: emp.designation || '',
      },
      currency: policy.currency,
      annualSalary: emp.salary,
      lopBreakdown: { unpaidLeave, beforeJoining },
      ...pay,
    });

    totals.gross += toCents(pay.earnings.gross);
    totals.lop += toCents(pay.lopAmount);
    totals.retirement += toCents(pay.deductions.retirement);
    totals.tax += toCents(pay.deductions.tax);
    totals.deductions += toCents(pay.deductions.total);
    totals.net += toCents(pay.netPay);
  }

  for (const key of Object.keys(totals)) totals[key] = fromCents(totals[key]);

  return { workingDays, payslips, skipped, totals };
}

/**
 * Escapes one CSV cell.
 *
 * Besides the usual quoting, a cell that starts with = + - @ (or a tab / CR) is
 * prefixed with an apostrophe. Spreadsheet apps execute such cells as formulas,
 * so an employee named `=HYPERLINK(...)` would otherwise run code on the
 * machine of whoever opens the payroll export ("CSV injection").
 */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Payslips → CSV for the bank / accounting hand-off. */
export function payslipsToCsv(payslips) {
  const header = [
    'Employee ID', 'Name', 'Email', 'Department', 'Designation', 'Period',
    'Working days', 'Paid days', 'LOP days',
    'Basic', 'Housing', 'Special allowance', 'Gross', 'LOP amount',
    'Retirement', 'Tax', 'Total deductions', 'Net pay', 'Currency',
  ];
  const rows = payslips.map((p) => [
    p.snapshot.employeeId, p.snapshot.name, p.snapshot.email, p.snapshot.department,
    p.snapshot.designation, p.period,
    p.workingDays, p.paidDays, p.lopDays,
    p.earnings.basic, p.earnings.housing, p.earnings.special, p.earnings.gross, p.lopAmount,
    p.deductions.retirement, p.deductions.tax, p.deductions.total, p.netPay, p.currency,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
