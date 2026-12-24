/**
 * Bulk employee import: a template to fill in, a check that writes nothing, and
 * the import itself. The rules live in services/employeeImportService.js.
 */
import { asyncHandler } from '../utils/asyncHandler.js';
import { checkImport, importTemplate, runImport } from '../services/employeeImportService.js';
import { recordAudit } from '../services/auditService.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/** GET /api/employees/import/template */
export const downloadTemplate = asyncHandler(async (_req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="employees-template.csv"');
  res.send(importTemplate());
});

/** POST /api/employees/import/preview — every row as read, with its problems. */
export const previewImport = asyncHandler(async (req, res) => {
  const { csv, dateFormat } = req.body;
  const { rows, ignoredColumns } = await checkImport(csv, { actor: req.user, dateFormat });

  res.json({
    success: true,
    data: {
      rows: rows.map(({ line, values, errors }) => ({ line, values, errors })),
      total: rows.length,
      invalid: rows.filter((r) => r.errors.length).length,
      ignoredColumns,
    },
  });
});

/**
 * POST /api/employees/import — creates everyone in the file, or nobody.
 *
 * The response is the only place the temporary passwords ever appear: only
 * their hashes are stored, and the audit trail does not mention them.
 */
export const importEmployees = asyncHandler(async (req, res) => {
  const { csv, dateFormat } = req.body;
  const created = await runImport(csv, { actor: req.user, dateFormat });

  await recordAudit({
    action: AUDIT_ACTIONS.EMPLOYEES_IMPORTED,
    actor: req.user,
    summary: `Imported ${created.length} employee(s) from a CSV file`,
    metadata: { employeeIds: created.map((c) => c.employee.employeeId) },
    ip: req.ip,
  });
  // One entry per person as well, so searching the trail for a name finds how
  // that account came to exist, whichever way it was created.
  await Promise.all(
    created.map(({ employee }) =>
      recordAudit({
        action: AUDIT_ACTIONS.EMPLOYEE_CREATED,
        actor: req.user,
        target: employee,
        summary: `Created employee ${employee.name} (${employee.role}) by CSV import`,
        ip: req.ip,
      }),
    ),
  );

  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({
    success: true,
    message: `Imported ${created.length} employee(s)`,
    data: created.map(({ employee, password }) => ({
      employeeId: employee.employeeId,
      name: employee.name,
      email: employee.email,
      temporaryPassword: password,
    })),
  });
});
