/**
 * Payroll controller.
 *
 * HR and Super Admin prepare a month's payroll as a *draft*, review it, and a
 * second person finalises it. Only finalised payslips are ever shown to
 * employees, and a finalised run can never be recomputed, edited or deleted.
 */
import { PayrollRun, PERIOD_PATTERN } from '../models/PayrollRun.js';
import { Payslip } from '../models/Payslip.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ROLES } from '../utils/roles.js';
import { recordAudit } from '../services/auditService.js';
import { PAYROLL_POLICY } from '../config/payroll.js';
import {
  computePayroll,
  currentPeriod,
  payslipsToCsv,
} from '../services/payrollService.js';

const PERSON = 'name employeeId';

function isHr(user) {
  return user.role === ROLES.SUPER_ADMIN || user.role === ROLES.HR_MANAGER;
}

async function loadRun(id) {
  const run = await PayrollRun.findById(id);
  if (!run) throw ApiError.notFound('Payroll run not found');
  return run;
}

/**
 * POST /api/payroll/runs  { period: "2026-08" }
 *
 * Prepares (or re-prepares) the draft run for a month. Running it again while
 * it is still a draft recomputes every payslip — useful after a late leave
 * approval or a salary correction. A finalised month is refused.
 */
export const prepareRun = asyncHandler(async (req, res) => {
  const { period } = req.body;

  if (!PERIOD_PATTERN.test(period)) {
    throw ApiError.badRequest('Period must be a month in YYYY-MM format');
  }
  if (period > currentPeriod()) {
    throw ApiError.unprocessable('Payroll cannot be prepared for a future month');
  }

  let run = await PayrollRun.findOne({ period });
  if (run?.status === 'finalized') {
    throw ApiError.conflict(`Payroll for ${period} is already finalised and cannot be changed`);
  }

  // Compute everything before writing anything, so a failure part-way through
  // never leaves a half-built run behind.
  const { workingDays, payslips, skipped, totals } = await computePayroll(period);

  const fields = {
    status: 'draft',
    currency: PAYROLL_POLICY.currency,
    workingDays,
    headcount: payslips.length,
    totals,
    skipped,
    policy: JSON.parse(JSON.stringify(PAYROLL_POLICY)),
    preparedBy: req.user._id,
    preparedAt: new Date(),
  };

  const recomputed = Boolean(run);
  if (run) {
    // Guard on status in the update itself: if someone finalised the run while
    // this request was computing, the update matches nothing and we stop.
    run = await PayrollRun.findOneAndUpdate({ _id: run._id, status: 'draft' }, fields, {
      new: true,
    });
    if (!run) throw ApiError.conflict(`Payroll for ${period} was finalised meanwhile`);
    await Payslip.deleteMany({ run: run._id });
  } else {
    run = await PayrollRun.create({ period, ...fields });
  }

  await Payslip.insertMany(payslips.map((p) => ({ ...p, run: run._id, finalized: false })));

  await recordAudit({
    action: AUDIT_ACTIONS.PAYROLL_PREPARED,
    actor: req.user,
    summary: `${recomputed ? 'Recomputed' : 'Prepared'} payroll for ${period}: ${payslips.length} payslip(s), net ${totals.net} ${fields.currency}`,
    metadata: { period, headcount: payslips.length, totals },
    ip: req.ip,
  });

  await run.populate([{ path: 'preparedBy', select: PERSON }]);
  res.status(recomputed ? 200 : 201).json({
    success: true,
    message: recomputed ? 'Draft payroll recomputed' : 'Draft payroll prepared',
    data: run,
  });
});

/** GET /api/payroll/runs — every run, newest month first (no payslips). */
export const listRuns = asyncHandler(async (_req, res) => {
  const runs = await PayrollRun.find()
    .sort({ period: -1 })
    .populate([
      { path: 'preparedBy', select: PERSON },
      { path: 'finalizedBy', select: PERSON },
    ]);
  res.json({ success: true, data: runs });
});

/** GET /api/payroll/runs/:id — one run with all of its payslips. */
export const getRun = asyncHandler(async (req, res) => {
  const run = await loadRun(req.params.id);
  await run.populate([
    { path: 'preparedBy', select: PERSON },
    { path: 'finalizedBy', select: PERSON },
  ]);
  const payslips = await Payslip.find({ run: run._id }).sort({ 'snapshot.employeeId': 1 });
  res.json({ success: true, data: { run, payslips } });
});

/**
 * POST /api/payroll/runs/:id/finalize
 *
 * Locks the run and releases payslips to employees. The person who prepared
 * the draft may not finalise it: a second pair of eyes on every payroll is the
 * single most effective control against both mistakes and fraud.
 */
export const finalizeRun = asyncHandler(async (req, res) => {
  const existing = await loadRun(req.params.id);

  if (existing.status === 'finalized') {
    throw ApiError.conflict('This payroll run is already finalised');
  }
  if (existing.preparedBy.toString() === req.user._id.toString()) {
    throw ApiError.forbidden(
      'Four-eyes check: payroll must be finalised by someone other than the person who prepared it',
    );
  }

  // Conditional update so two simultaneous finalise clicks cannot both win.
  const run = await PayrollRun.findOneAndUpdate(
    { _id: existing._id, status: 'draft' },
    { status: 'finalized', finalizedBy: req.user._id, finalizedAt: new Date() },
    { new: true },
  );
  if (!run) throw ApiError.conflict('This payroll run is already finalised');

  await Payslip.updateMany({ run: run._id }, { finalized: true });

  await recordAudit({
    action: AUDIT_ACTIONS.PAYROLL_FINALIZED,
    actor: req.user,
    summary: `Finalised payroll for ${run.period}: ${run.headcount} payslip(s), net ${run.totals.net} ${run.currency}`,
    metadata: { period: run.period, totals: run.totals },
    ip: req.ip,
  });

  await run.populate([
    { path: 'preparedBy', select: PERSON },
    { path: 'finalizedBy', select: PERSON },
  ]);
  res.json({ success: true, message: 'Payroll finalised', data: run });
});

/** DELETE /api/payroll/runs/:id — discard a draft. Finalised runs are permanent. */
export const discardRun = asyncHandler(async (req, res) => {
  const run = await PayrollRun.findOneAndDelete({ _id: req.params.id, status: 'draft' });
  if (!run) {
    await loadRun(req.params.id); // 404 if it never existed…
    throw ApiError.conflict('A finalised payroll run cannot be deleted'); // …409 otherwise.
  }
  await Payslip.deleteMany({ run: run._id });

  await recordAudit({
    action: AUDIT_ACTIONS.PAYROLL_DISCARDED,
    actor: req.user,
    summary: `Discarded draft payroll for ${run.period}`,
    metadata: { period: run.period },
    ip: req.ip,
  });

  res.json({ success: true, message: 'Draft payroll discarded' });
});

/** GET /api/payroll/runs/:id/export — the run as CSV for the bank / accountant. */
export const exportRun = asyncHandler(async (req, res) => {
  const run = await loadRun(req.params.id);
  const payslips = await Payslip.find({ run: run._id }).sort({ 'snapshot.employeeId': 1 }).lean();
  const suffix = run.status === 'draft' ? '-DRAFT' : '';

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="payroll-${run.period}${suffix}.csv"`);
  res.send(payslipsToCsv(payslips));
});

/** GET /api/payroll/payslips/mine — the signed-in user's finalised payslips. */
export const myPayslips = asyncHandler(async (req, res) => {
  const payslips = await Payslip.find({ employee: req.user._id, finalized: true }).sort({
    period: -1,
  });
  res.json({ success: true, data: payslips });
});

/**
 * GET /api/payroll/payslips/:id
 *
 * HR can open any payslip. Everyone else can open only their own, and only
 * once it is finalised; anything else is a 404, so the endpoint never confirms
 * that somebody else's payslip exists.
 */
export const getPayslip = asyncHandler(async (req, res) => {
  const payslip = await Payslip.findById(req.params.id);
  const visible =
    payslip &&
    (isHr(req.user) ||
      (payslip.finalized && payslip.employee.toString() === req.user._id.toString()));
  if (!visible) throw ApiError.notFound('Payslip not found');

  res.json({ success: true, data: payslip });
});
