/** express-validator rules for the payroll endpoints. */
import { body } from 'express-validator';
import { PERIOD_PATTERN } from '../models/PayrollRun.js';

/** POST /api/payroll/runs */
export const prepareRunRules = [
  body('period')
    .isString()
    .matches(PERIOD_PATTERN)
    .withMessage('Period must be a month in YYYY-MM format, e.g. 2026-08'),
];
