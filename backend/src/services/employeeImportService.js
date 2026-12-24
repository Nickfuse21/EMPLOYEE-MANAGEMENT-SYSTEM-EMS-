/**
 * Bulk employee import.
 *
 * Turns a spreadsheet export into employees in two steps that share one code
 * path: `checkImport` reads the file and reports every problem by line without
 * writing anything, and `runImport` repeats that check and then creates
 * everybody, or nobody.
 *
 * Field rules are not restated here. Each row runs through the same
 * express-validator chains as POST /api/employees, so the import can never
 * accept something the form refuses. That includes e-mail normalisation, which
 * login applies too: an address stored un-normalised could never sign in.
 */
import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { body, validationResult } from 'express-validator';
import { Employee } from '../models/Employee.js';
import { formatReference, reserveSequence } from '../models/Counter.js';
import { createEmployeeRules } from '../validators/employeeValidators.js';
import { ApiError } from '../utils/ApiError.js';
import { parseCsv, toCsv } from '../utils/csv.js';
import { ROLES, ROLE_LABELS, ROLE_VALUES } from '../utils/roles.js';

/**
 * Rows per file. Every new account costs one bcrypt hash (tens of
 * milliseconds), so this keeps an import within an ordinary request.
 */
export const MAX_IMPORT_ROWS = 200;

/** Accepted headings per field, compared without case, spaces or punctuation. */
const COLUMNS = {
  name: ['name', 'fullname', 'employeename'],
  email: ['email', 'emailaddress', 'workemail'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilenumber'],
  department: ['department', 'dept', 'team'],
  designation: ['designation', 'jobtitle', 'title', 'position'],
  salary: ['salary', 'annualsalary'],
  joiningDate: ['joiningdate', 'joindate', 'datejoined', 'startdate', 'hiredate'],
  role: ['role', 'accessrole'],
  status: ['status'],
  manager: ['manager', 'manageremail', 'reportingmanager', 'reportsto', 'managerid'],
};
const REQUIRED = { name: 'Name', email: 'Email' };

const FIELD_BY_HEADING = new Map(
  Object.entries(COLUMNS).flatMap(([field, names]) => names.map((n) => [n, field])),
);

const headingKey = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A file to start from: the headings, and two rows that show the formats. */
export function importTemplate() {
  return toCsv([
    ['Name', 'Email', 'Phone', 'Department', 'Designation', 'Annual salary', 'Joining date', 'Role', 'Status', 'Manager'],
    ['Asha Verma', 'asha.verma@example.com', '555 0110', 'Engineering', 'Team Lead', 98000, '2026-01-15', 'Employee', 'Active', ''],
    ['Tom Reed', 'tom.reed@example.com', '555 0111', 'Engineering', 'Developer', 72000, '2026-02-02', 'Employee', 'Active', 'asha.verma@example.com'],
  ]);
}

/** Maps the heading row to fields, or throws if it cannot be used. */
function readHeader(cells) {
  const fields = [];
  const ignored = [];
  for (const cell of cells) {
    const field = FIELD_BY_HEADING.get(headingKey(cell));
    if (field && fields.includes(field)) {
      throw ApiError.badRequest(`Two columns both hold the ${field}: remove or rename "${cell.trim()}"`);
    }
    if (!field && cell.trim()) ignored.push(cell.trim());
    fields.push(field ?? null);
  }
  const missing = Object.keys(REQUIRED).filter((f) => !fields.includes(f));
  if (missing.length) {
    throw ApiError.badRequest(
      `The first line must name the columns. Missing: ${missing.map((f) => REQUIRED[f]).join(', ')}`,
    );
  }
  return { fields, ignored };
}

/**
 * Reads a calendar date as YYYY-MM-DD, or null if it is not one.
 *
 * 03/04/2026 is a different day in London and New York, and a wrong joining
 * date silently changes pay. So such dates are read only in the order the user
 * chose, never guessed. ISO dates are unambiguous and always accepted.
 */
export function readDate(text, format = 'ymd') {
  let year;
  let month;
  let day;
  const iso = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  const local = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (iso) [, year, month, day] = iso;
  else if (local && format === 'dmy') [, day, month, year] = local;
  else if (local && format === 'mdy') [, month, day, year] = local;
  else return null;

  const value = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(`${value}T00:00:00Z`);
  // An impossible day such as 31 February rolls over or fails to parse.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

/** "85,000", "$85,000.50" and "1,20,000" → plain number text; otherwise null. */
export function readSalary(text) {
  const plain = text.replace(/^[$€£₹]\s*/, '');
  if (!/^(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.\d+)?$/.test(plain)) return null;
  return plain.replace(/,/g, '');
}

function readRole(text) {
  const key = headingKey(text);
  return ROLE_VALUES.find((r) => headingKey(r) === key || headingKey(ROLE_LABELS[r]) === key) ?? null;
}

// Satisfies the shared rules' password check while a row is being validated.
// The real password is generated only when the import runs.
const PLACEHOLDER_PASSWORD = 'Placeholder-1-for-validation';

const rowRules = [
  ...createEmployeeRules,
  body('manager').if(body('manager').contains('@')).normalizeEmail(),
];

/** Validates one record on its own: formats and the rules of the create form. */
async function readRow(record, fields, { actor, dateFormat }) {
  const raw = {};
  fields.forEach((field, i) => {
    const text = (record.cells[i] ?? '').trim();
    if (field && text) raw[field] = text;
  });

  const errors = [];
  const values = { ...raw };
  if (raw.joiningDate) {
    values.joiningDate = readDate(raw.joiningDate, dateFormat) ?? undefined;
    if (!values.joiningDate) {
      const wanted = { ymd: 'YYYY-MM-DD', dmy: 'DD/MM/YYYY', mdy: 'MM/DD/YYYY' }[dateFormat];
      errors.push(`Joining date "${raw.joiningDate}" is not a ${wanted} date`);
    }
  }
  if (raw.salary) {
    values.salary = readSalary(raw.salary) ?? undefined;
    if (!values.salary) errors.push(`Salary "${raw.salary}" is not a plain amount`);
  }
  if (raw.role) {
    values.role = readRole(raw.role) ?? undefined;
    if (!values.role) errors.push(`Role "${raw.role}" is not Employee, HR Manager or Super Admin`);
    else if (values.role === ROLES.SUPER_ADMIN && actor.role !== ROLES.SUPER_ADMIN) {
      errors.push('Only a Super Admin can assign the Super Admin role');
    }
  }
  if (raw.status) values.status = raw.status.toLowerCase();

  // Run the create form's rules over the row as if it were a request body.
  const req = { body: { ...values, password: PLACEHOLDER_PASSWORD } };
  for (const rule of rowRules) await rule.run(req);
  errors.push(...validationResult(req).array({ onlyFirstError: true }).map((e) => e.msg));

  // An unquoted comma ("Smith, Jane") shifts every later cell one to the right.
  // Say so first, since the errors it causes elsewhere only mislead. Spare empty
  // cells at the end of an otherwise good row are harmless.
  const spare = record.cells.slice(fields.length);
  if (spare.some((c) => c.trim()) || (spare.length && errors.length)) {
    errors.unshift('Has more cells than there are columns. Put quotes around text that contains a comma');
  }

  const { password: _unused, ...clean } = req.body;
  if (clean.salary !== undefined) clean.salary = Number(clean.salary);
  return { line: record.line, values: clean, errors };
}

/** Adds errors for e-mail addresses used twice in the file or already taken. */
async function checkEmails(rows) {
  const firstLine = new Map();
  for (const row of rows) {
    const { email } = row.values;
    if (!email) continue;
    if (firstLine.has(email)) row.errors.push(`Email is already used on line ${firstLine.get(email)}`);
    else firstLine.set(email, row.line);
  }

  // Removed employees keep their address (the unique index covers them), so
  // they are looked up too and named for what they are.
  const taken = await Employee.find({ email: { $in: [...firstLine.keys()] } })
    .select('email employeeId isDeleted')
    .lean();
  const byEmail = new Map(taken.map((e) => [e.email, e]));
  for (const row of rows) {
    const owner = byEmail.get(row.values.email);
    if (owner) {
      row.errors.push(
        `Email already belongs to ${owner.isDeleted ? 'a removed employee' : 'an employee'} (${owner.employeeId})`,
      );
    }
  }
}

/**
 * Resolves each row's manager, given as an e-mail or an employee ID, to someone
 * already in the system or to another row of the file, in any order. Sets
 * `managerId` for the former and `managerRow` for the latter.
 */
async function linkManagers(rows) {
  const wanted = [...new Set(rows.map((r) => r.values.manager).filter(Boolean))];
  const existing = await Employee.find({
    isDeleted: false,
    $or: [{ email: { $in: wanted } }, { employeeId: { $in: wanted.map((w) => w.toUpperCase()) } }],
  })
    .select('email employeeId')
    .lean();
  const known = new Map(existing.flatMap((e) => [[e.email, e._id], [e.employeeId, e._id]]));
  const inFile = new Map(rows.filter((r) => r.values.email).map((r) => [r.values.email, r]));

  for (const row of rows) {
    const { manager } = row.values;
    if (!manager) continue;
    row.managerRow = inFile.get(manager);
    row.managerId = known.get(manager) ?? known.get(manager.toUpperCase());
    if (!row.managerRow && !row.managerId) {
      row.errors.push(`Manager "${manager}" is neither an employee nor in this file`);
    }
  }

  // Existing people cannot report to someone who does not exist yet, so a loop
  // can only be made of rows in this file.
  for (const row of rows) {
    const seen = new Set();
    let cursor = row.managerRow;
    while (cursor && cursor !== row && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = cursor.managerRow;
    }
    if (cursor === row) {
      row.errors.push(
        row.managerRow === row ? 'Reports to themselves' : 'Is part of a circular reporting chain',
      );
    }
  }
}

/**
 * Checks a file without writing anything.
 *
 * @param {string} csv
 * @param {{ actor: object, dateFormat?: string }} options
 * @returns {Promise<{ rows: object[], ignoredColumns: string[] }>}
 * @throws {ApiError} 400 when the file as a whole cannot be read.
 */
export async function checkImport(csv, { actor, dateFormat = 'ymd' }) {
  let records;
  try {
    records = parseCsv(csv);
  } catch (err) {
    if (err instanceof SyntaxError) throw ApiError.badRequest(err.message);
    throw err;
  }
  if (!records.length) throw ApiError.badRequest('The file is empty');

  const [header, ...data] = records;
  const { fields, ignored } = readHeader(header.cells);
  if (!data.length) throw ApiError.badRequest('The file has column names but no employees');
  if (data.length > MAX_IMPORT_ROWS) {
    throw ApiError.badRequest(
      `The file has ${data.length} employees. Import at most ${MAX_IMPORT_ROWS} at a time, managers first`,
    );
  }

  const rows = [];
  for (const record of data) rows.push(await readRow(record, fields, { actor, dateFormat }));
  await checkEmails(rows);
  await linkManagers(rows);
  return { rows, ignoredColumns: ignored };
}

const pick = (alphabet) => alphabet[randomInt(alphabet.length)];

/**
 * A random first password such as "Kx7m-Qp4v-Tz9w-Hd3k": meets the password
 * policy, and leaves out characters that are easily misread (0/O, 1/l/I).
 */
export function temporaryPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const group = () => pick(upper) + pick(lower) + pick(digits) + pick(upper + lower + digits);
  return [group(), group(), group(), group()].join('-');
}

/**
 * Creates every employee in the file, or none of them.
 *
 * Works on a standalone MongoDB, where transactions are unavailable: everything
 * slow or likely to fail happens before the single insert, and if that insert is
 * refused part-way (someone else took an address meanwhile) the rows it did
 * write are removed again.
 *
 * @returns {Promise<{ employee: object, password: string }[]>}
 * @throws {ApiError} 422 with the checked rows if any has an error.
 */
export async function runImport(csv, options) {
  const { rows } = await checkImport(csv, options);
  const invalid = rows.filter((r) => r.errors.length);
  if (invalid.length) {
    throw ApiError.unprocessable(
      `Nothing was imported: ${invalid.length} of ${rows.length} rows need fixing`,
      Object.fromEntries(invalid.map((r) => [`line ${r.line}`, r.errors.join('. ')])),
    );
  }

  for (const row of rows) {
    row.id = new mongoose.Types.ObjectId();
    row.password = temporaryPassword();
    row.hash = await bcrypt.hash(row.password, 10);
  }

  const lastSeq = await reserveSequence('employee', rows.length);
  const docs = rows.map((row, i) => {
    const { manager: _unused, ...values } = row.values;
    return {
      ...values,
      _id: row.id,
      employeeId: formatReference('EMP', lastSeq - rows.length + 1 + i),
      password: row.hash,
      reportingManager: row.managerRow?.id ?? row.managerId ?? null,
    };
  });

  try {
    // insertMany validates against the schema but skips the save hooks, which
    // is why the hash and the employee ID are set above.
    const employees = await Employee.insertMany(docs);
    return employees.map((employee, i) => ({ employee, password: rows[i].password }));
  } catch (err) {
    await Employee.deleteMany({ _id: { $in: rows.map((r) => r.id) } });
    if (err.code === 11000) {
      throw ApiError.conflict(
        'Nothing was imported: one of these people was added by someone else just now. Check the file again',
      );
    }
    throw err;
  }
}
