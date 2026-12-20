/**
 * Payroll routes: /api/payroll/*
 *
 * Running payroll is limited to HR and Super Admin. Every authenticated user
 * can read their own finalised payslips; the controller enforces ownership.
 */
import { Router } from 'express';
import {
  prepareRun,
  listRuns,
  getRun,
  finalizeRun,
  discardRun,
  exportRun,
  myPayslips,
  getPayslip,
} from '../controllers/payrollController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { prepareRunRules } from '../validators/payrollValidators.js';
import { ROLES } from '../utils/roles.js';

const router = Router();
const hrOnly = authorize(ROLES.SUPER_ADMIN, ROLES.HR_MANAGER);

router.use(authenticate);

// Employee self-service.
router.get('/payslips/mine', myPayslips);
router.get('/payslips/:id', getPayslip);

// Payroll administration.
router.get('/runs', hrOnly, listRuns);
router.post('/runs', hrOnly, prepareRunRules, validate, prepareRun);
router.get('/runs/:id', hrOnly, getRun);
router.get('/runs/:id/export', hrOnly, exportRun);
router.post('/runs/:id/finalize', hrOnly, finalizeRun);
router.delete('/runs/:id', hrOnly, discardRun);

export default router;
