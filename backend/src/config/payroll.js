/**
 * Payroll policy — the numbers a payroll run is computed from.
 *
 * Kept as data in one file, rather than scattered through the calculation, so
 * that an organisation can adapt the salary structure and tax schedule to its
 * own jurisdiction without touching the payroll engine. Every run stores a copy
 * of the policy it used, so changing these values never rewrites history.
 *
 * Salaries on the Employee record are *annual* gross figures.
 */
export const PAYROLL_POLICY = Object.freeze({
  currency: 'USD',

  // How the monthly gross is split into payslip components. Whatever is left
  // after the listed shares is paid as a "special allowance".
  structure: Object.freeze({
    basic: 0.5,
    housing: 0.2,
  }),

  // Employee retirement contribution, as a share of the basic component.
  // Deducted before tax.
  retirementRate: 0.05,

  // Progressive annual income-tax schedule. Each bracket taxes the slice of
  // income between the previous bracket's ceiling and its own `upTo`; the last
  // bracket has no ceiling. Illustrative defaults — replace with your own.
  taxBrackets: Object.freeze([
    Object.freeze({ upTo: 12000, rate: 0 }),
    Object.freeze({ upTo: 50000, rate: 0.1 }),
    Object.freeze({ upTo: 100000, rate: 0.2 }),
    Object.freeze({ upTo: null, rate: 0.3 }),
  ]),
});
