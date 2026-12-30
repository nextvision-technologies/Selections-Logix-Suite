// Cities: the delivery network (592 cities from the network list, plus Dubai and Sharjah) in one
// searchable, paged table. The Super Admin can add a city, edit one (code, province, reporting city,
// zone, D-Zone, region, branch, remote charge) or switch it off; switched-off cities leave every
// city list but older shipments still show them. "Reset" undoes a change (or removes an added city).
import { useMemo, useState } from 'react';
import { CheckCircle2, MapPin, Pencil, Plus, RotateCcw, Sparkles, ToggleLeft, ToggleRight } from 'lucide-react';
import DataTable from '../../components/tables/DataTable.jsx';
import { PageHeader, StatCard } from '../../components/ui/index.jsx';
import { FormModal } from '../../components/forms/EntityForm.jsx';
import { useAuth } from '../../store/authStore.js';
import { useData } from '../../store/dataStore.js';
import { confirm, toast } from '../../store/uiStore.js';
import {
  ALL_CITIES, AREAS, D_ZONES, NCL_SERVICE_CITIES, NETWORK_ZONES, PROVINCES, REPORTING_CITIES, applyCityRows,
} from '../../data/geo.js';
import { listCities, resetCity, saveCity } from '../../lib/api.js';

const SOURCE_LABEL = { list: 'Network list', edited: 'Edited', added: 'Added' };
const SOURCE_TONE = { list: 'bg-slate-100 text-slate-600', edited: 'bg-amber-100 text-amber-800', added: 'bg-emerald-100 text-emerald-800' };

const toRow = (c) => ({
  name: c.name, code: c.code, province: c.region, reporting_city: c.reportingCity, hub: c.hub, d_zone: c.dZone, area: c.area,
  branch_id: c.branchId, remote: !!c.remote, active: c.active !== false,
});

/** Reload the cities table and redraw every city list. */
async function refreshCities() {
  const rows = await listCities();
  applyCityRows(rows);
  useData.setState((s) => ({ citiesVersion: s.citiesVersion + 1 }));
}

export function CityList() {
  const user = useAuth((s) => s.user);
  const isAdmin = user.role === 'super_admin';
  const version = useData((s) => s.citiesVersion);
  const branches = useData((s) => s.branches);
  const [editing, setEditing] = useState(null); // null | { isNew, city }

  const rows = useMemo(() => ALL_CITIES.map((c) => ({
    ...c, id: c.name, status: c.active === false ? 'Inactive' : 'Active', service: NCL_SERVICE_CITIES.includes(c.name) ? 'Yes' : '',
  // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [version]);

  const fields = useMemo(() => [
    ...(editing?.isNew ? [{ name: 'name', label: 'City name', required: true, maxLength: 60, placeholder: 'e.g. Battagram' }] : []),
    { name: 'code', label: 'City code', required: true, maxLength: 5, placeholder: 'e.g. BTG', pattern: /^[A-Za-z0-9]{2,5}$/, patternMessage: '2-5 letters or digits' },
    { name: 'province', label: 'Province', type: 'select', required: true, options: PROVINCES, help: 'Decides "same province" / "other province" prices' },
    { name: 'reporting_city', label: 'Reporting city', type: 'select', required: true, options: REPORTING_CITIES },
    { name: 'hub', label: 'Zone', type: 'select', required: true, options: NETWORK_ZONES },
    { name: 'd_zone', label: 'D-Zone', type: 'select', required: true, options: D_ZONES },
    { name: 'area', label: 'Region', type: 'select', required: true, options: AREAS },
    { name: 'branch_id', label: 'Branch', type: 'select', required: true, options: branches.map((b) => ({ value: b.id, label: `${b.id} - ${b.name}` })) },
    { name: 'remote', label: 'Remote area charge', type: 'checkbox' },
    { name: 'active', label: 'Active (can be booked)', type: 'checkbox' },
  ], [editing?.isNew, branches]);

  const save = async (values) => {
    const isNew = !!editing?.isNew;
    const row = { ...values, name: isNew ? values.name : editing.city.name, code: String(values.code || '').toUpperCase() };
    try {
      await saveCity(row, isNew);
      await refreshCities();
      toast.success(isNew ? `${row.name} added` : `${row.name} updated`);
      setEditing(null);
    } catch (e) {
      toast.error(e.message);
    }
  };

  const toggle = async (c) => {
    const on = c.active === false;
    if (!on && !(await confirm({ title: `Switch off ${c.name}?`, message: 'It leaves every city list, so new parcels cannot be booked to or from it. Older shipments still show it.', confirmLabel: 'Switch off', danger: true }))) return;
    try {
      await saveCity({ ...toRow(c), active: on }, false);
      await refreshCities();
      toast.success(`${c.name} switched ${on ? 'on' : 'off'}`);
    } catch (e) { toast.error(e.message); }
  };

  const reset = async (c) => {
    const msg = c.source === 'added' ? 'This removes the city you added.' : 'Its details go back to the network list.';
    if (!(await confirm({ title: `Reset ${c.name}?`, message: msg, confirmLabel: 'Reset', danger: c.source === 'added' }))) return;
    try {
      await resetCity(c.name);
      await refreshCities();
      toast.success(`${c.name} reset`);
    } catch (e) { toast.error(e.message); }
  };

  const columns = [
    { key: 'name', header: 'City', render: (c) => <span className="font-semibold text-ink">{c.name}{c.service && <span className="ms-1.5 rounded-full bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700" title="NCL service city">NCL</span>}</span> },
    { key: 'code', header: 'Code', render: (c) => <span className="font-mono text-xs font-semibold">{c.code}</span> },
    { key: 'region', header: 'Province' },
    { key: 'reportingCity', header: 'Reporting city' },
    { key: 'hub', header: 'Zone' },
    { key: 'dZone', header: 'D-Zone' },
    { key: 'area', header: 'Region' },
    { key: 'branchId', header: 'Branch' },
    { key: 'remote', header: 'Remote', value: (c) => (c.remote ? 'Yes' : ''), hidden: true },
    { key: 'service', header: 'NCL service city', hidden: true },
    { key: 'status', header: 'Status', render: (c) => <span className={c.active === false ? 'text-xs font-semibold text-slate-400' : 'text-xs font-semibold text-emerald-700'}>{c.status}</span> },
    { key: 'source', header: 'Source', value: (c) => SOURCE_LABEL[c.source], render: (c) => <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${SOURCE_TONE[c.source]}`}>{SOURCE_LABEL[c.source]}</span> },
    ...(isAdmin ? [{
      key: 'actions', header: '', export: false, render: (c) => (
        <span className="flex justify-end gap-1">
          <button type="button" className="btn-ghost btn-sm !px-2" onClick={(e) => { e.stopPropagation(); setEditing({ isNew: false, city: c }); }} aria-label={`Edit ${c.name}`} title="Edit"><Pencil size={14} /></button>
          <button type="button" className="btn-ghost btn-sm !px-2" onClick={(e) => { e.stopPropagation(); toggle(c); }} aria-label={`${c.active === false ? 'Switch on' : 'Switch off'} ${c.name}`} title={c.active === false ? 'Switch on' : 'Switch off'}>
            {c.active === false ? <ToggleLeft size={16} /> : <ToggleRight size={16} className="text-emerald-600" />}
          </button>
          {c.source !== 'list' && <button type="button" className="btn-ghost btn-sm !px-2 text-danger" onClick={(e) => { e.stopPropagation(); reset(c); }} aria-label={`Reset ${c.name}`} title="Reset"><RotateCcw size={14} /></button>}
        </span>
      ),
    }] : []),
  ];

  const uniq = (k) => [...new Set(rows.map((r) => r[k]).filter(Boolean))].sort();
  const filters = [
    { key: 'region', label: 'Province', options: PROVINCES.filter((p) => rows.some((r) => r.region === p)) },
    { key: 'reportingCity', label: 'Reporting city', options: uniq('reportingCity') },
    { key: 'hub', label: 'Zone', options: uniq('hub') },
    { key: 'dZone', label: 'D-Zone', options: uniq('dZone') },
    { key: 'area', label: 'Region', options: uniq('area') },
    { key: 'status', label: 'Status', options: ['Active', 'Inactive'] },
    { key: 'source', label: 'Source', options: ['Network list', 'Edited', 'Added'], match: (r, v) => SOURCE_LABEL[r.source] === v },
  ];

  const active = rows.filter((r) => r.active !== false);
  return (
    <div>
      <PageHeader
        title="Cities"
        subtitle="The delivery network: every city with its code, province, reporting city, zone, D-Zone, region and branch."
        actions={isAdmin && <button type="button" className="btn-primary" onClick={() => setEditing({ isNew: true, city: null })}><Plus size={16} aria-hidden /> Add city</button>}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Cities" value={rows.length} icon={MapPin} />
        <StatCard label="Active" value={active.length} icon={CheckCircle2} tone="green" />
        <StatCard label="Provinces" value={new Set(active.map((r) => r.region)).size} icon={MapPin} />
        <StatCard label="Added / edited" value={rows.filter((r) => r.source !== 'list').length} icon={Sparkles} tone="violet" />
      </div>
      <DataTable
        columns={columns}
        data={rows}
        rowKey="id"
        title="Cities"
        exportName="ncl-cities"
        searchPlaceholder="Search city, code, province, reporting city..."
        filters={filters}
        pageSize={25}
        rowClass={(r) => (r.active === false ? 'opacity-55' : undefined)}
        onRowClick={isAdmin ? (c) => setEditing({ isNew: false, city: c }) : undefined}
        emptyTitle="No city matches"
        emptyMessage="Try another spelling, or clear the filters."
      />
      <FormModal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.isNew ? 'Add city' : `Edit ${editing?.city?.name || ''}`}
        fields={fields}
        defaultValues={editing?.isNew
          ? { code: '', province: 'Punjab', reporting_city: 'Lahore', hub: 'Lahore', d_zone: 'Punjab Central', area: 'North', branch_id: 'LHE', remote: false, active: true }
          : editing?.city ? toRow(editing.city) : undefined}
        onSubmit={save}
        submitLabel={editing?.isNew ? 'Add city' : 'Save changes'}
        size="lg"
      />
    </div>
  );
}
