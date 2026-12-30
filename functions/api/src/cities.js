// Cities added, edited or switched off by the Super Admin (Cities page). The network list in
// shared/network.js is the base; rows of the "cities" table are laid over it with applyCityRows(),
// so booking checks, branches, prices and the chatbot use the same cities as the app.
import { ApiError, DB, T, createRow, getRowOrNull, listAll, read, Role, updateRow } from './context.js';
import { assert, nz } from './validate.js';
import { ALL_CITIES, AREAS, CITY_MAP, D_ZONES, NETWORK_ZONES, PROVINCES, REPORTING_CITIES, applyCityRows } from './shared/geo.js';

const TABLE = 'cities';
const CACHE_MS = 60000;
let loadedAt = 0;

/** The table's rows over the network list, refreshed at most once a minute per function instance. */
export async function loadCities(ctx, force = false) {
  if (!force && Date.now() - loadedAt < CACHE_MS) return;
  try {
    const rows = await listAll(ctx.db, TABLE);
    applyCityRows(rows);
    loadedAt = Date.now();
  } catch (e) {
    // Before the table exists (or if it cannot be read) the network list alone is used.
    loadedAt = Date.now();
    if (e?.code !== 404) console.error(`cities: ${e?.message || e}`);
  }
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36);

/** row: { name, code, province, reporting_city, hub, d_zone, area, branch_id, remote, active }. Super Admin only. */
export async function saveCity(ctx, me, { row = {}, isNew = false }) {
  if (me.role !== 'super_admin') throw new ApiError('Only the Super Admin can change cities.', 403);
  await loadCities(ctx, true);
  const name = nz(row.name)?.replace(/\s+/g, ' ');
  assert(name && name.length >= 2 && name.length <= 60 && /^[A-Za-z][A-Za-z0-9 .()'-]*$/.test(name), 'City name must be 2-60 letters (spaces, dots, dashes and brackets allowed)');
  const existing = ALL_CITIES.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (isNew) assert(!existing, `${existing?.name} is already in the list. Search for it and edit it instead.`);
  else assert(existing, 'City not found', 404);
  const finalName = existing ? existing.name : name;

  const code = String(row.code || '').trim().toUpperCase();
  assert(/^[A-Z0-9]{2,5}$/.test(code), 'City code must be 2-5 capital letters or digits, e.g. ARF');
  const clash = ALL_CITIES.find((c) => c.code === code && c.name !== finalName);
  assert(!clash, `Code ${code} is already used by ${clash?.name}`);

  const pick = (v, list, label) => { const x = nz(v); assert(x && list.includes(x), `Choose a valid ${label}`); return x; };
  const data = {
    name: finalName,
    code,
    province: pick(row.province, PROVINCES, 'province'),
    reporting_city: pick(row.reporting_city, REPORTING_CITIES, 'reporting city'),
    hub: pick(row.hub, NETWORK_ZONES, 'zone'),
    d_zone: pick(row.d_zone, D_ZONES, 'D-Zone'),
    area: pick(row.area, AREAS, 'region'),
    branch_id: String(row.branch_id || '').trim().toUpperCase(),
    remote: row.remote === true || row.remote === 'true',
    active: !(row.active === false || row.active === 'false'),
    updated_by: me.id,
  };
  assert(await getRowOrNull(ctx.db, T.branches, data.branch_id), 'Choose a valid branch');
  assert((data.province === 'UAE') === (data.area === 'UAE'), 'UAE cities use the UAE region, and only they do');

  const id = slug(finalName);
  const perms = read([Role.any()]);
  const saved = (await getRowOrNull(ctx.db, TABLE, id))
    ? await updateRow(ctx.db, TABLE, id, data, perms)
    : await createRow(ctx.db, TABLE, data, perms, id);
  await loadCities(ctx, true);
  return { city: { ...saved, id: saved.$id }, known: !!CITY_MAP[finalName] };
}

/** Undo the Super Admin's change: a list city goes back to the network list; an added city is removed. */
export async function resetCity(ctx, me, { name }) {
  if (me.role !== 'super_admin') throw new ApiError('Only the Super Admin can change cities.', 403);
  const id = slug(String(name || ''));
  const row = await getRowOrNull(ctx.db, TABLE, id);
  assert(row, 'Nothing to reset for this city', 404);
  await ctx.db.deleteRow({ databaseId: DB, tableId: TABLE, rowId: id });
  await loadCities(ctx, true);
  return { ok: true };
}

