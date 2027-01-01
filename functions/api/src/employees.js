// Employee records (Super Admin). An employee is saved once here; a staff login is then created
// from the record by its employee code. The record stays the source for a linked login, so
// saving it also updates that login's profile and staff details.
import {
  ApiError, LABEL, Query, Role, T, createRow, deleteRow, getRowOrNull, listAll, norm, read, requireSuper, updateRow,
} from './context.js';
import { pickStaff, updateUser } from './users.js';
import { assert, checkCnic, checkEmail, checkPhone, isPersonName, nz } from './validate.js';

const SHIFTS = ['Morning', 'Evening', 'Night', 'General'];
// Salaries are in here, so only the Super Admin can read the rows.
const employeePerms = () => read([Role.label(LABEL.super_admin)]);

/** The profile of the login made from this record, or null when there is none. */
export const employeeLogin = (db, employee) => (employee.profile_id ? getRowOrNull(db, T.profiles, employee.profile_id) : null);

export async function saveEmployee(ctx, me, { row = {} }) {
  requireSuper(me);
  const { db } = ctx;
  const current = row.id ? await getRowOrNull(db, T.employees, row.id) : null;
  assert(!row.id || current, 'Employee not found', 404);

  const data = {
    ...pickStaff(row), full_name: nz(row.full_name), phone: nz(row.phone), email: nz(row.email)?.toLowerCase() || null,
    cnic: nz(row.cnic), address: nz(row.address), branch_id: nz(row.branch_id),
  };
  data.employee_code = data.employee_code?.toUpperCase() || '';
  assert(/^[A-Z0-9-]{2,20}$/.test(data.employee_code), 'Employee code: letters, numbers and - only (2-20)');
  assert(data.full_name && isPersonName(data.full_name), 'Full name: use letters only (2-80 characters)');
  assert(data.phone, 'Phone is required');
  checkPhone(data.phone);
  checkPhone(data.emergency_contact_phone);
  checkEmail(data.email);
  checkCnic(data.cnic);
  assert(data.shift === null || SHIFTS.includes(data.shift), 'Choose a valid shift');
  assert(data.salary === null || (data.salary >= 0 && data.salary <= 10000000), 'Enter a valid salary');
  if (data.branch_id) assert(await getRowOrNull(db, T.branches, data.branch_id), 'Branch not found');

  const sameCode = [Query.equal('employee_code', data.employee_code), Query.limit(2)];
  assert(!(await listAll(db, T.employees, sameCode)).some((e) => e.$id !== current?.$id), 'An employee with this code already exists');
  // Logins made before employee records existed keep their own code.
  assert(!(await listAll(db, T.staff, sameCode)).some((s) => s.$id !== current?.profile_id), 'This employee code is already used by an existing login');

  if (!current) return norm(await createRow(db, T.employees, data, employeePerms()));

  const login = await employeeLogin(db, current);
  if (login) {
    await updateUser(ctx, me, {
      id: login.$id, full_name: data.full_name, phone: data.phone, cnic: data.cnic, address: data.address, staff: data,
      ...(login.role === 'super_admin' ? {} : { branch_id: data.branch_id }), // a Super Admin is never tied to a branch
    });
  }
  return norm(await updateRow(db, T.employees, current.$id, data));
}

export async function deleteEmployee(ctx, me, { id }) {
  requireSuper(me);
  const employee = id ? await getRowOrNull(ctx.db, T.employees, id) : null;
  assert(employee, 'Employee not found', 404);
  if (await employeeLogin(ctx.db, employee)) throw new ApiError('This employee has a login. Deactivate it in Users & Roles instead.');
  await deleteRow(ctx.db, T.employees, id);
  return { ok: true };
}
