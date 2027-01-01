// Employee records (Super Admin). Each person is saved once here; Users & Roles then creates
// their login from the employee code.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import DataTable from '../../components/tables/DataTable.jsx';
import { PageHeader, PageSkeleton, RefreshButton } from '../../components/ui/index.jsx';
import { FormModal, buildSchema } from '../../components/forms/EntityForm.jsx';
import { confirm, toast } from '../../store/uiStore.js';
import { ROLE_LABELS } from '../../data/config.js';
import { PERSON_NAME_MESSAGE, isPersonName, notFuture } from '../../utils/validation.js';
import { syncFromDb } from '../../hooks/useDbSync.js';
import { SHIFTS, deleteEmployee, listBranches, listEmployees, saveEmployee } from '../../lib/api.js';

const NAME = { maxLength: 80, pattern: { test: isPersonName }, patternMessage: PERSON_NAME_MESSAGE };

const fields = (branches) => [
  { name: 'employee_code', label: 'Employee code', required: true, placeholder: 'e.g. EMP-0012', pattern: /^[A-Za-z0-9-]{2,20}$/, patternMessage: 'Letters, numbers and - only (2-20)' },
  { name: 'full_name', label: 'Full name', required: true, placeholder: 'e.g. Bilal Ahmed', ...NAME },
  { name: 'phone', label: 'Phone #', required: true, phone: true },
  { name: 'email', label: 'Email', email: true, help: 'Suggested as the login email' },
  { name: 'cnic', label: 'CNIC', cnic: true },
  { name: 'branch_id', label: 'Branch', type: 'select', options: branches.map((b) => ({ value: b.id, label: `${b.name} (${b.id})` })), help: 'Needed for Branch Manager and Warehouse Staff' },
  { name: 'address', label: 'Address', full: true, maxLength: 250 },
  { name: 'designation', label: 'Designation', maxLength: 60, placeholder: 'e.g. Branch Manager' },
  { name: 'department', label: 'Department', maxLength: 60, placeholder: 'e.g. Operations' },
  { name: 'joining_date', label: 'Joining date', type: 'date' },
  { name: 'shift', label: 'Shift', type: 'select', options: SHIFTS },
  { name: 'salary', label: 'Monthly salary (PKR)', type: 'number', min: 0, max: 10000000, full: true },
  { name: 'emergency_contact_name', label: 'Emergency contact name', ...NAME },
  { name: 'emergency_contact_phone', label: 'Emergency contact phone #', phone: true },
];

const last10 = (v) => v.replace(/\D/g, '').slice(-10);
const schema = buildSchema(fields([])).superRefine((v, ctx) => {
  const add = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (!notFuture(v.joining_date)) add('joining_date', 'Joining date cannot be in the future');
  if (v.emergency_contact_phone && last10(v.emergency_contact_phone) === last10(v.phone)) add('emergency_contact_phone', 'Use a different number from the employee\'s own phone');
});

export function EmployeeList() {
  const [rows, setRows] = useState(null);
  const [branches, setBranches] = useState([]);
  const [edit, setEdit] = useState(null); // null closed, {} new, row to edit
  const load = useCallback(() => Promise.all([listEmployees(), listBranches()])
    .then(([e, b]) => { setBranches(b); setRows(e); })
    .catch((e) => { toast.error(e.message); setRows([]); }), []);
  useEffect(() => { load(); }, [load]);
  const formFields = useMemo(() => fields(branches), [branches]);
  if (!rows) return <PageSkeleton />;

  const isNew = edit && !edit.id;
  const remove = async (e) => {
    if (!(await confirm({ title: `Delete ${e.full_name}?`, message: `The employee record ${e.employee_code} will be removed.`, confirmLabel: 'Delete' }))) return;
    try { await deleteEmployee(e.id); toast.success('Employee deleted'); load(); } catch (err) { toast.error(err.message); }
  };

  return (
    <div>
      <PageHeader
        title="Employees"
        subtitle="Save staff here first, then create their login in Users & Roles with the employee code"
        actions={(
          <>
            <RefreshButton onRefresh={load} />
            <button type="button" className="btn-primary" onClick={() => setEdit({})}><Plus size={16} aria-hidden /> Add employee</button>
          </>
        )}
      />
      <DataTable
        data={rows}
        exportName="employees"
        filters={[{ key: 'branch_id', label: 'Branch', options: branches.map((b) => ({ value: b.id, label: b.name })) }]}
        onRowClick={setEdit}
        emptyTitle="No employees yet"
        columns={[
          { key: 'employee_code', header: 'Code', render: (e) => <span className="font-mono text-xs">{e.employee_code}</span> },
          { key: 'full_name', header: 'Name', render: (e) => <span className="font-medium">{e.full_name}</span> },
          { key: 'phone', header: 'Phone' },
          { key: 'branch', header: 'Branch', value: (e) => branches.find((b) => b.id === e.branch_id)?.name || e.branch_id || '-' },
          { key: 'designation', header: 'Designation', value: (e) => e.designation || '-' },
          { key: 'login', header: 'Login', value: (e) => (e.login ? ROLE_LABELS[e.login.role] : 'No login') },
          {
            key: 'actions', header: '', export: false, render: (e) => (
              <div className="flex justify-end gap-1" onClick={(ev) => ev.stopPropagation()} role="presentation">
                <button type="button" className="btn-ghost btn-sm !p-1.5" aria-label={`Edit ${e.full_name}`} onClick={() => setEdit(e)}><Pencil size={14} /></button>
                {!e.login && <button type="button" className="btn-ghost btn-sm !p-1.5 text-danger" aria-label={`Delete ${e.full_name}`} onClick={() => remove(e)}><Trash2 size={14} /></button>}
              </div>
            ),
          },
        ]}
      />
      <FormModal
        drawer
        open={!!edit}
        onClose={() => setEdit(null)}
        title={isNew ? 'Add employee' : `Edit ${edit?.full_name || ''}`}
        fields={formFields}
        schema={schema}
        defaultValues={edit || undefined}
        onSubmit={async (v) => {
          try {
            await saveEmployee({ ...v, id: edit.id });
            toast.success(isNew ? 'Employee added' : 'Employee updated');
            setEdit(null);
            load();
            if (edit.login) syncFromDb().catch(() => {});
          } catch (e) { toast.error(e.message); }
        }}
      />
    </div>
  );
}
