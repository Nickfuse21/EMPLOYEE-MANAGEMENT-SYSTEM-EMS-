/**
 * Payroll tests.
 *
 * Payroll is the module where a rounding slip or a missing permission check
 * costs real money, so the arithmetic is pinned to exact figures and every
 * access rule is exercised from the wrong side as well as the right one.
 *
 * August 2026 is used throughout: the 1st is a Saturday, giving 21 working
 * days (3–7, 10–14, 17–21, 24–28 and 31 August).
 */
import { describe, expect, it } from 'vitest';
import { request, makeEmployee, makeActor, authHeader } from './helpers.js';
import { Holiday, toUtcMidnight } from '../src/models/Holiday.js';
import { LeaveRequest } from '../src/models/LeaveRequest.js';
import { PayrollRun } from '../src/models/PayrollRun.js';
import { Payslip } from '../src/models/Payslip.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Employee } from '../src/models/Employee.js';
import {
  annualTaxCents,
  calculatePay,
  periodBounds,
} from '../src/services/payrollService.js';
import { csvCell } from '../src/utils/csv.js';
import { ROLES } from '../src/utils/roles.js';

const PERIOD = '2026-08';
const JOINED_EARLY = new Date('2025-01-01');

const prepare = (header, period = PERIOD) =>
  request.post('/api/payroll/runs').set(...header).send({ period });

/** Approved leave straight in the database — the leave engine has its own tests. */
const approvedLeave = (employee, startDate, endDate, extra = {}) =>
  LeaveRequest.create({
    employee: employee._id,
    type: 'unpaid',
    status: 'approved',
    startDate,
    endDate,
    days: 1,
    ...extra,
  });

/** HR prepares, a Super Admin finalises — the normal two-person flow. */
async function finalisedRunFor() {
  const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
  const admin = await makeActor(ROLES.SUPER_ADMIN, { salary: 0 });
  const prepared = await prepare(hr.header);
  await request.post(`/api/payroll/runs/${prepared.body.data._id}/finalize`).set(...admin.header);
  return { hr, admin, runId: prepared.body.data._id };
}

describe('payroll arithmetic', () => {
  it('splits the period into its first and last day', () => {
    const { start, end } = periodBounds('2026-02');
    expect(start.toISOString().slice(0, 10)).toBe('2026-02-01');
    expect(end.toISOString().slice(0, 10)).toBe('2026-02-28');
  });

  it('taxes each slice of income only at its own bracket rate', () => {
    // 0% on 12k, 10% on the next 38k, 20% on the next 50k, 30% on the last 17k.
    expect(annualTaxCents(117000_00)).toBe(18900_00);
    expect(annualTaxCents(12000_00)).toBe(0);
    expect(annualTaxCents(0)).toBe(0);
  });

  it('builds a full-month payslip whose parts add up exactly', () => {
    const pay = calculatePay({ annualSalary: 120000, workingDays: 21, lopDays: 0 });

    expect(pay.earnings).toEqual({ basic: 5000, housing: 2000, special: 3000, gross: 10000 });
    expect(pay.deductions).toEqual({ retirement: 250, tax: 1575, total: 1825 });
    expect(pay.netPay).toBe(8175);
    expect(pay.lopAmount).toBe(0);
  });

  it('pays only the payable share of the month and keeps the cents consistent', () => {
    const pay = calculatePay({ annualSalary: 120000, workingDays: 21, lopDays: 5 });

    expect(pay.paidDays).toBe(16);
    expect(pay.earnings.gross).toBe(7619.05); // 10,000 × 16 / 21, to the cent.
    expect(pay.lopAmount).toBe(2380.95);
    const { basic, housing, special, gross } = pay.earnings;
    expect(Math.round((basic + housing + special) * 100)).toBe(Math.round(gross * 100));
    expect(pay.netPay).toBeCloseTo(gross - pay.deductions.total, 2);
  });

  it('never deducts more days than the month has', () => {
    const pay = calculatePay({ annualSalary: 60000, workingDays: 21, lopDays: 40 });
    expect(pay.lopDays).toBe(21);
    expect(pay.netPay).toBe(0);
  });

  it('defuses spreadsheet formulas in CSV cells but leaves numbers alone', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-12.5)).toBe('-12.5');
    expect(csvCell('Smith, Jane')).toBe('"Smith, Jane"');
  });
});

describe('POST /api/payroll/runs — preparing a draft', () => {
  it('creates a draft with one payslip per active, paid employee', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0, joiningDate: JOINED_EARLY });
    await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await makeEmployee({ salary: 60000, joiningDate: JOINED_EARLY });

    const res = await prepare(hr.header);

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.workingDays).toBe(21);
    expect(res.body.data.headcount).toBe(2);
    // 10,000 + 5,000 gross.
    expect(res.body.data.totals.gross).toBe(15000);
    expect(res.body.data.skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'No salary on record' })]),
    );
  });

  it('lists who was left out and why, instead of silently skipping them', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    await makeEmployee({ name: 'Gone Away', status: 'inactive', joiningDate: JOINED_EARLY });
    await makeEmployee({ name: 'Starts Later', joiningDate: new Date('2026-09-01') });
    await makeEmployee({ name: 'Deleted Person', isDeleted: true, joiningDate: JOINED_EARLY });

    const res = await prepare(hr.header);
    const reasons = Object.fromEntries(res.body.data.skipped.map((s) => [s.name, s.reason]));

    expect(reasons['Gone Away']).toBe('Inactive');
    expect(reasons['Starts Later']).toBe('Joins after this period');
    expect(reasons['Deleted Person']).toBeUndefined(); // Deleted records are not on the books.
  });

  it('charges approved unpaid leave as loss of pay', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await approvedLeave(emp, '2026-08-03', '2026-08-07');

    await prepare(hr.header);
    const slip = await Payslip.findOne({ employee: emp._id });

    expect(slip.lopBreakdown.unpaidLeave).toBe(5);
    expect(slip.paidDays).toBe(16);
    expect(slip.earnings.gross).toBe(7619.05);
  });

  it('ignores paid, pending and rejected leave', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await approvedLeave(emp, '2026-08-03', '2026-08-03', { type: 'annual' });
    await approvedLeave(emp, '2026-08-04', '2026-08-04', { status: 'pending' });
    await approvedLeave(emp, '2026-08-05', '2026-08-05', { status: 'rejected' });

    await prepare(hr.header);
    const slip = await Payslip.findOne({ employee: emp._id });

    expect(slip.lopDays).toBe(0);
    expect(slip.earnings.gross).toBe(10000);
  });

  it('charges only the part of a month-straddling leave that falls in this month', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    // Thu 30 Jul → Tue 4 Aug: only Mon 3 and Tue 4 August belong to August.
    await approvedLeave(emp, '2026-07-30', '2026-08-04');

    await prepare(hr.header);
    const slip = await Payslip.findOne({ employee: emp._id });

    expect(slip.lopBreakdown.unpaidLeave).toBe(2);
  });

  it('counts an unpaid half day as half a day', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await approvedLeave(emp, '2026-08-05', '2026-08-05', { halfDay: 'first_half', days: 0.5 });

    await prepare(hr.header);
    const slip = await Payslip.findOne({ employee: emp._id });

    expect(slip.lopDays).toBe(0.5);
    expect(slip.paidDays).toBe(20.5);
  });

  it('removes public holidays from the working month', async () => {
    await Holiday.create({ date: toUtcMidnight('2026-08-14'), name: 'Founders Day' });
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });

    const res = await prepare(hr.header);

    expect(res.body.data.workingDays).toBe(20);
  });

  it('does not pay a mid-month joiner for the days before they started', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    // Monday 17 August: 3–7 and 10–14 August are before their first day.
    const emp = await makeEmployee({ salary: 120000, joiningDate: new Date('2026-08-17') });

    await prepare(hr.header);
    const slip = await Payslip.findOne({ employee: emp._id });

    expect(slip.lopBreakdown.beforeJoining).toBe(10);
    expect(slip.paidDays).toBe(11);
  });

  it('recomputes a draft when prepared again, replacing the old payslips', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await prepare(hr.header);

    await Employee.updateOne({ _id: emp._id }, { salary: 240000 });
    const res = await prepare(hr.header);

    expect(res.status).toBe(200);
    expect(await Payslip.countDocuments({ employee: emp._id })).toBe(1);
    const slip = await Payslip.findOne({ employee: emp._id });
    expect(slip.earnings.gross).toBe(20000);
  });

  it('rejects a malformed or future period', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER);

    expect((await prepare(hr.header, '2026-13')).status).toBe(400);
    expect((await prepare(hr.header, 'August')).status).toBe(400);
    expect((await prepare(hr.header, '2999-01')).status).toBe(422);
  });

  it('is closed to ordinary employees', async () => {
    const { header } = await makeActor(ROLES.EMPLOYEE);
    expect((await prepare(header)).status).toBe(403);
    expect((await request.get('/api/payroll/runs').set(...header)).status).toBe(403);
  });

  it('writes an audit entry', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER);
    await prepare(hr.header);
    expect(await AuditLog.countDocuments({ action: 'payroll.prepared' })).toBe(1);
  });
});

describe('POST /api/payroll/runs/:id/finalize — the four-eyes rule', () => {
  it('refuses to let the preparer approve their own payroll', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER);
    const prepared = await prepare(hr.header);

    const res = await request
      .post(`/api/payroll/runs/${prepared.body.data._id}/finalize`)
      .set(...hr.header);

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/four-eyes/i);
    expect((await PayrollRun.findById(prepared.body.data._id)).status).toBe('draft');
  });

  it('lets a second person finalise, and releases the payslips', async () => {
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    const { admin, runId } = await finalisedRunFor();

    const run = await PayrollRun.findById(runId);
    expect(run.status).toBe('finalized');
    expect(run.finalizedBy.toString()).toBe(admin.user._id.toString());
    expect((await Payslip.findOne({ employee: emp._id })).finalized).toBe(true);
    expect(await AuditLog.countDocuments({ action: 'payroll.finalized' })).toBe(1);
  });

  it('locks a finalised month against recomputing, re-finalising and deletion', async () => {
    const { hr, admin, runId } = await finalisedRunFor();

    expect((await prepare(hr.header)).status).toBe(409);
    expect(
      (await request.post(`/api/payroll/runs/${runId}/finalize`).set(...hr.header)).status,
    ).toBe(409);
    expect((await request.delete(`/api/payroll/runs/${runId}`).set(...admin.header)).status).toBe(
      409,
    );
  });

  it('keeps a finalised payslip unchanged when the salary changes later', async () => {
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await finalisedRunFor();

    await Employee.updateOne({ _id: emp._id }, { salary: 999999, name: 'Renamed' });
    const slip = await Payslip.findOne({ employee: emp._id });

    expect(slip.annualSalary).toBe(120000);
    expect(slip.snapshot.name).not.toBe('Renamed');
  });
});

describe('DELETE /api/payroll/runs/:id', () => {
  it('discards a draft and its payslips', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER);
    await makeEmployee({ salary: 50000, joiningDate: JOINED_EARLY });
    const prepared = await prepare(hr.header);

    const res = await request.delete(`/api/payroll/runs/${prepared.body.data._id}`).set(...hr.header);

    expect(res.status).toBe(200);
    expect(await PayrollRun.countDocuments()).toBe(0);
    expect(await Payslip.countDocuments()).toBe(0);
  });

  it('returns 404 for a run that does not exist', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER);
    const res = await request.delete('/api/payroll/runs/64b000000000000000000000').set(...hr.header);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/payroll/runs/:id/export', () => {
  it('returns a CSV with a row per payslip and marks drafts in the filename', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    await makeEmployee({ name: '=cmd|calc', salary: 120000, joiningDate: JOINED_EARLY });
    const prepared = await prepare(hr.header);

    const res = await request
      .get(`/api/payroll/runs/${prepared.body.data._id}/export`)
      .set(...hr.header);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toContain('payroll-2026-08-DRAFT.csv');
    const lines = res.text.trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("'=cmd|calc");
    expect(lines[1]).toContain('8175');
  });
});

describe('payslip self-service', () => {
  it('shows an employee their own payslip only once it is finalised', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const admin = await makeActor(ROLES.SUPER_ADMIN, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    const prepared = await prepare(hr.header);

    const draftView = await request.get('/api/payroll/payslips/mine').set(...authHeader(emp));
    expect(draftView.body.data).toHaveLength(0);

    await request.post(`/api/payroll/runs/${prepared.body.data._id}/finalize`).set(...admin.header);

    const res = await request.get('/api/payroll/payslips/mine').set(...authHeader(emp));
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].netPay).toBe(8175);
  });

  it("hides someone else's payslip behind a 404", async () => {
    const owner = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    const nosy = await makeEmployee({ salary: 50000, joiningDate: JOINED_EARLY });
    await finalisedRunFor();
    const slip = await Payslip.findOne({ employee: owner._id });

    const res = await request.get(`/api/payroll/payslips/${slip._id}`).set(...authHeader(nosy));
    const own = await request.get(`/api/payroll/payslips/${slip._id}`).set(...authHeader(owner));

    expect(res.status).toBe(404);
    expect(own.status).toBe(200);
  });

  it('lets HR open any payslip, including drafts', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER, { salary: 0 });
    const emp = await makeEmployee({ salary: 120000, joiningDate: JOINED_EARLY });
    await prepare(hr.header);
    const slip = await Payslip.findOne({ employee: emp._id });

    const res = await request.get(`/api/payroll/payslips/${slip._id}`).set(...hr.header);
    expect(res.status).toBe(200);
  });
});
