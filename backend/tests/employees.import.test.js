/**
 * Bulk employee import: reading real-world CSV files, reporting every problem by
 * line, and creating all of a file or none of it.
 */
import { describe, expect, it, vi } from 'vitest';
import { request, makeEmployee, makeActor } from './helpers.js';
import { Employee } from '../src/models/Employee.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { ROLES } from '../src/utils/roles.js';
import { parseCsv } from '../src/utils/csv.js';
import {
  MAX_IMPORT_ROWS, readDate, readSalary, temporaryPassword,
} from '../src/services/employeeImportService.js';

const HEADER = 'Name,Email,Department,Designation,Annual salary,Joining date,Role,Manager';
const file = (...lines) => [HEADER, ...lines].join('\n');

const post = (path, header, csv, extra = {}) =>
  request.post(`/api/employees/import${path}`).set(...header).send({ csv, ...extra });
const preview = (header, csv, extra) => post('/preview', header, csv, extra);
const run = (header, csv, extra) => post('', header, csv, extra);

describe('parseCsv', () => {
  const cells = (text) => parseCsv(text).map((r) => r.cells);

  it('reads quoted commas, doubled quotes and line breaks inside quotes', () => {
    expect(cells('a,b\r\n"Smith, Jane","5"" pipe"\r\n"two\nlines",x\r\n')).toEqual([
      ['a', 'b'], ['Smith, Jane', '5" pipe'], ['two\nlines', 'x'],
    ]);
  });

  it('strips a byte-order mark and detects ; and tab separators', () => {
    expect(cells('\uFEFFname;email\nA, B;x')).toEqual([['name', 'email'], ['A, B', 'x']]);
    expect(cells('name\temail\nA\tx')).toEqual([['name', 'email'], ['A', 'x']]);
  });

  it('skips blank lines but keeps the real line numbers', () => {
    expect(parseCsv('h1,h2\n\n,\n"a\nb",1\nc,2').map((r) => r.line)).toEqual([1, 4, 6]);
  });

  it('says where an unclosed quote starts', () => {
    expect(() => parseCsv('a,b\nc,"d\ne,f')).toThrow(/line 2/);
  });
});

describe('dates and salaries', () => {
  it('reads a slashed date only in the order it was told', () => {
    expect(readDate('03/04/2026')).toBeNull();
    expect(readDate('03/04/2026', 'dmy')).toBe('2026-04-03');
    expect(readDate('03/04/2026', 'mdy')).toBe('2026-03-04');
    expect(readDate('2026-3-4', 'dmy')).toBe('2026-03-04');
  });

  it('rejects days that do not exist', () => {
    expect(readDate('2026-02-31')).toBeNull();
    expect(readDate('31/04/2026', 'dmy')).toBeNull();
    expect(readDate('2026-13-01')).toBeNull();
    expect(readDate('2024-02-29')).toBe('2024-02-29');
  });

  it('accepts thousands separators and refuses anything ambiguous', () => {
    expect(readSalary('85000')).toBe('85000');
    expect(readSalary('$85,000.50')).toBe('85000.50');
    expect(readSalary('1,20,000')).toBe('120000');
    for (const bad of ['85.000,00', '12,50', '-5', '85k', '1e5']) expect(readSalary(bad)).toBeNull();
  });
});

describe('POST /api/employees/import/preview', () => {
  it('reports every problem in the file, by line, and writes nothing', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    await makeEmployee({ email: 'taken@ems.test' });
    await makeEmployee({ email: 'gone@ems.test', isDeleted: true });
    const before = await Employee.countDocuments();

    const res = await preview(header, file(
      'Asha Verma,asha@ems.test,Engineering,Lead,98000,2026-01-15,Employee,',
      'X,not-an-email,,,85k,15/01/2026,Boss,nobody@ems.test',
      'Dup One,ASHA@ems.test,,,,,,',
      'Taken,taken@ems.test,,,,,,',
      'Gone,gone@ems.test,,,,,,',
      'Smith, Jane,jane@ems.test,,,,,,',
    ));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 6, invalid: 5 });
    const errors = Object.fromEntries(res.body.data.rows.map((r) => [r.line, r.errors.join(' | ')]));
    expect(errors[2]).toBe('');
    expect(errors[3]).toMatch(/Name must be at least 2/);
    expect(errors[3]).toMatch(/valid email/);
    expect(errors[3]).toMatch(/Salary "85k"/);
    expect(errors[3]).toMatch(/not a YYYY-MM-DD date/);
    expect(errors[3]).toMatch(/Role "Boss"/);
    expect(errors[3]).toMatch(/Manager "nobody@ems.test"/);
    expect(errors[4]).toMatch(/already used on line 2/);
    expect(errors[5]).toMatch(/belongs to an employee/);
    expect(errors[6]).toMatch(/removed employee/);
    expect(errors[7]).toMatch(/more cells than there are columns/);
    expect(await Employee.countDocuments()).toBe(before);
  });

  it('never returns a password and lists the columns it ignored', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    const res = await preview(header, 'Full Name,E-mail Address,Password,Shoe size\nAsha Verma,asha@ems.test,Hunter2!!aa,7');

    expect(res.body.data.ignoredColumns).toEqual(['Password', 'Shoe size']);
    expect(res.body.data.rows[0].values).toEqual({ name: 'Asha Verma', email: 'asha@ems.test' });
  });

  it('finds circular reporting inside the file', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    const res = await preview(header, file(
      'Ann Ash,a@ems.test,,,,,,c@ems.test',
      'Bob Bay,b@ems.test,,,,,,a@ems.test',
      'Cat Cole,c@ems.test,,,,,,b@ems.test',
      'Dan Dee,d@ems.test,,,,,,a@ems.test',
      'Eve East,e@ems.test,,,,,,e@ems.test',
    ));
    const errors = res.body.data.rows.map((r) => r.errors[0] ?? '');
    expect(errors.slice(0, 3).every((e) => /circular/.test(e))).toBe(true);
    expect(errors[3]).toBe('');
    expect(errors[4]).toMatch(/Reports to themselves/);
  });

  it.each([
    ['', /Attach a CSV/i],
    ['\n\n', /empty/],
    [HEADER, /no employees/],
    ['Department,Role\nHR,Employee', /Missing: Name, Email/],
    ['Name,Email,Work email\nA,b,c', /Two columns/],
    ['Name,Email\n"Asha,x@y.z', /never closed/],
  ])('refuses an unusable file: %j', async (csv, message) => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    const res = await preview(header, csv);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(message);
  });

  it('caps the number of rows', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    const lines = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `Person ${i},p${i}@ems.test,,,,,,`);
    const res = await preview(header, file(...lines));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/at most 200/);
  });
});

describe('POST /api/employees/import', () => {
  it('creates everyone and links managers in any order, by e-mail or ID', async () => {
    const { user, header } = await makeActor(ROLES.HR_MANAGER);
    const res = await run(header, file(
      'Tom Reed,tom@ems.test,Engineering,Developer,"72,000",02/03/2026,,asha@ems.test',
      `Asha Verma,asha@ems.test,Engineering,Lead,98000,2026-01-15,HR Manager,${user.employeeId.toLowerCase()}`,
    ), { dateFormat: 'dmy' });

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const tom = await Employee.findOne({ email: 'tom@ems.test' });
    const asha = await Employee.findOne({ email: 'asha@ems.test' });
    expect(tom.reportingManager).toEqual(asha._id);
    expect(asha.reportingManager).toEqual(user._id);
    expect(asha.role).toBe(ROLES.HR_MANAGER);
    expect(tom).toMatchObject({ role: ROLES.EMPLOYEE, status: 'active', salary: 72000 });
    expect(tom.joiningDate.toISOString()).toBe('2026-03-02T00:00:00.000Z');
  });

  it('gives each person a working, unique temporary password, stored only as a hash', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    // Gmail ignores dots; login normalises them away, so the import must too.
    const res = await run(header, file('Asha Verma,Asha.Verma@gmail.com,,,,,,', 'Tom Reed,tom@ems.test,,,,,,'));

    const [asha, tom] = res.body.data;
    expect(asha.temporaryPassword).not.toBe(tom.temporaryPassword);
    const login = await request
      .post('/api/auth/login')
      .send({ email: 'Asha.Verma@gmail.com', password: asha.temporaryPassword });
    expect(login.status).toBe(200);

    const trail = JSON.stringify(await AuditLog.find().lean());
    expect(trail).not.toContain(asha.temporaryPassword);
  });

  it('continues the employee ID sequence without gaps or clashes', async () => {
    const { user, header } = await makeActor(ROLES.HR_MANAGER);
    const res = await run(header, file('Asha Verma,asha@ems.test,,,,,,', 'Tom Reed,tom@ems.test,,,,,,'));
    const next = await makeEmployee();

    const num = (id) => Number(id.split('-')[1]);
    const ids = [...res.body.data.map((e) => e.employeeId), next.employeeId].map(num);
    expect(ids).toEqual([1, 2, 3].map((n) => num(user.employeeId) + n));
  });

  it('imports nobody when any row is wrong', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    const res = await run(header, file('Asha Verma,asha@ems.test,,,,,,', 'Tom Reed,nope,,,,,,'));

    expect(res.status).toBe(422);
    expect(res.body.details['line 3']).toMatch(/valid email/);
    expect(await Employee.exists({ email: 'asha@ems.test' })).toBeNull();
  });

  it('removes what it wrote if the insert fails part-way', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    // Someone else takes the second address between the check and the insert.
    const insertMany = Employee.insertMany.bind(Employee);
    const spy = vi.spyOn(Employee, 'insertMany').mockImplementationOnce(async (docs) => {
      await makeEmployee({ email: 'tom@ems.test', name: 'Other Tom' });
      return insertMany(docs);
    });
    const res = await run(header, file('Asha Verma,asha@ems.test,,,,,,', 'Tom Reed,tom@ems.test,,,,,,'));
    spy.mockRestore();

    expect(res.status).toBe(409);
    expect(await Employee.exists({ email: 'asha@ems.test' })).toBeNull();
    expect((await Employee.findOne({ email: 'tom@ems.test' })).name).toBe('Other Tom');
  });

  it('records the import and each new person in the audit trail', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    await run(header, file('Asha Verma,asha@ems.test,,,,,,', 'Tom Reed,tom@ems.test,,,,,,'));

    expect(await AuditLog.countDocuments({ action: 'employee.imported' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'employee.created' })).toBe(2);
  });
});

describe('import permissions', () => {
  const csv = file('Asha Verma,asha@ems.test,,,,,Super Admin,');

  it('is closed to employees and anonymous callers', async () => {
    const { header } = await makeActor(ROLES.EMPLOYEE);
    expect((await run(header, csv)).status).toBe(403);
    expect((await preview(header, csv)).status).toBe(403);
    expect((await request.get('/api/employees/import/template').set(...header)).status).toBe(403);
    expect((await request.post('/api/employees/import').send({ csv })).status).toBe(401);
  });

  it('does not let HR mint a Super Admin, but lets a Super Admin do so', async () => {
    const hr = await makeActor(ROLES.HR_MANAGER);
    const refused = await run(hr.header, csv);
    expect(refused.status).toBe(422);
    expect(refused.body.details['line 2']).toMatch(/Only a Super Admin/);

    const admin = await makeActor(ROLES.SUPER_ADMIN);
    expect((await run(admin.header, csv)).status).toBe(201);
  });
});

describe('template and passwords', () => {
  it('offers a template that imports as it stands', async () => {
    const { header } = await makeActor(ROLES.HR_MANAGER);
    const template = await request.get('/api/employees/import/template').set(...header);
    expect(template.headers['content-type']).toMatch(/text\/csv/);

    const res = await preview(header, template.text);
    expect(res.body.data).toMatchObject({ total: 2, invalid: 0, ignoredColumns: [] });
  });

  it('generates passwords that satisfy the policy', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(temporaryPassword()).toMatch(/^([A-Z][a-z]\d[A-Za-z\d]-){3}[A-Z][a-z]\d[A-Za-z\d]$/);
    }
  });
});
