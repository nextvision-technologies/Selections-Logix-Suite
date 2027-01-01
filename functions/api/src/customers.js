// Customer accounts with their pickup addresses, contacts, documents and saved receivers.
import {
  ApiError, BUCKET, Query, T, canEditCustomer, canViewCustomer, createRow, customerPerms, deleteRow, getRowOrNull, isActive, isManagerOf, isSuper, listAll,
  nextCode, norm, requireSuper, updateRow,
} from './context.js';
import { CITY_NAMES, REGIONS } from './shared/geo.js';
import { contactPerms } from './shipments.js';
import { MSG, assert, checkCnic, checkEmail, checkPhone, isBusinessName, isIban, isNtn, isPersonName, last10, normalizeIban, num, nz } from './validate.js';

const PLANS = ['cod', 'ftl', 'cargo']; // 'corporate' was removed; older accounts drop it on save
const MAX_BANK_ACCOUNTS = 5;
const PAYMENT_TYPES = ['cod', 'topay', 'credit', 'debit'];
const DOC_TYPES = ['Company Docs', 'Agreement', 'Other']; // older rows may still carry earlier types
const DOC_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const MAX_DOC_BYTES = 10 * 1024 * 1024;

async function loadCustomer(db, id) {
  const c = id ? await getRowOrNull(db, T.customers, id) : null;
  assert(c, 'Customer not found or not permitted', 404);
  return c;
}

function customerData(c) {
  const data = {
    business_name: nz(c.business_name), owner_name: nz(c.owner_name), cnic: nz(c.cnic), ntn: nz(c.ntn),
    phone: nz(c.phone), email: nz(c.email)?.toLowerCase() || null, office_address: nz(c.office_address), city: nz(c.city), branch_id: nz(c.branch_id),
    bank_name: nz(c.bank_name), account_title: nz(c.account_title), iban: nz(normalizeIban(c.iban || '')),
    rate_card: nz(c.rate_card) || 'Standard', discount_pct: num(c.discount_pct), credit_limit: num(c.credit_limit),
    status: nz(c.status) || 'Active', kyc_status: nz(c.kyc_status) || 'Pending', notes: nz(c.notes),
    // 'shipment' was renamed to Full Truck Load ('ftl').
    payment_types: Array.isArray(c.payment_types) ? [...new Set(c.payment_types.map(String))] : [],
    shipping_plans: Array.isArray(c.shipping_plans) ? [...new Set(c.shipping_plans.map(String).map((x) => (x === 'shipment' ? 'ftl' : x)).filter((x) => x !== 'corporate'))] : [],
  };
  assert(data.business_name && isBusinessName(data.business_name), 'Business name: use letters, numbers and & . , - ( ) only (2-120 characters)');
  assert(data.owner_name && isPersonName(data.owner_name), 'Owner name: use letters only (2-80 characters)');
  assert(data.phone, 'Phone is required');
  checkPhone(data.phone);
  checkEmail(data.email);
  checkCnic(data.cnic);
  assert(data.ntn === null || isNtn(data.ntn), MSG.ntn);
  assert(data.iban === null || isIban(data.iban), MSG.iban);
  assert(data.shipping_plans.every((p) => PLANS.includes(p)), MSG.plans);
  assert(data.payment_types.length >= 1, 'Choose at least one payment type');
  assert(data.payment_types.every((p) => PAYMENT_TYPES.includes(p)), 'Choose a valid payment type');
  assert(data.discount_pct >= 0 && data.discount_pct <= 100, 'Discount must be between 0 and 100');
  assert(data.credit_limit >= 0, 'Credit limit cannot be negative');
  assert(['Active', 'Inactive', 'Suspended'].includes(data.status), 'Choose a valid status');
  assert(['Pending', 'Verified', 'Rejected'].includes(data.kyc_status), 'Choose a valid KYC status');
  if (data.rate_card === 'Custom') data.custom_rates = customRatesJson(c.custom_rates);
  // Account terms: own fuel surcharge and sales tax on delivery charges, and withholding tax on COD.
  data.fuel_pct = pctOrNull(c.fuel_pct, 'Fuel surcharge');
  data.sales_tax_pct = pctOrNull(c.sales_tax_pct, 'Sales tax');
  data.wht_pct = pctOrNull(c.wht_pct, 'Withholding tax');
  data.gst_pct = pctOrNull(c.gst_pct, 'GST');
  data.custom_taxes = customTaxesJson(c.custom_taxes);
  return data;
}

const RATE_KEYS = ['sameDay', 'nextDay', 'economy', 'international'];

/**
 * Custom plan prices as JSON: { plan: { region: { sameDay, nextDay, economy, international } } }
 * (first 0.5 kg, PKR). Blank values are dropped; at least one price is required.
 */
function customRatesJson(value) {
  let input = value;
  if (typeof input === 'string') { try { input = JSON.parse(input || '{}'); } catch { input = null; } }
  assert(input && typeof input === 'object' && !Array.isArray(input), 'Custom prices are not valid');
  const out = {};
  for (const [plan, regions] of Object.entries(input)) {
    if (plan === 'corporate') continue; // removed plan
    assert(PLANS.includes(plan), `Custom prices: unknown shipping plan "${plan}"`);
    if (!regions || typeof regions !== 'object') continue;
    if (Array.isArray(regions.slabs)) {
      const card = slabCardOrNull(regions);
      if (card) out[plan] = card;
      continue;
    }
    for (const [region, prices] of Object.entries(regions)) {
      assert(/^[A-Za-z][A-Za-z ]{1,29}$/.test(region), `Custom prices: unknown region "${region}"`);
      if (!prices || typeof prices !== 'object') continue;
      for (const k of RATE_KEYS) {
        if (prices[k] === '' || prices[k] == null) continue;
        const n = Number(prices[k]);
        assert(Number.isFinite(n) && n >= 0 && n <= 1000000, `${region}: prices must be between 0 and 1,000,000`);
        ((out[plan] ||= {})[region] ||= {})[k] = n;
      }
    }
  }
  assert(Object.keys(out).length, 'Enter at least one custom price');
  const json = JSON.stringify(out);
  assert(json.length <= 16000, 'Too many custom prices: remove some destination columns or weight rows');
  return json;
}

const SLAB_KEYS = ['city', 'province', 'other'];
const MAX_DEST_COLUMNS = 16;
const priceOrNull = (v, where) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  assert(Number.isFinite(n) && n >= 0 && n <= 1000000, `${where}: prices must be between 0 and 1,000,000`);
  return n;
};
/**
 * Weight-slab card: { slabs: [{ upTo, city, province, other, cols }], extra: { step, city, province, other, cols },
 * columns: [{ scope: 'region' | 'city', value }] }. `cols` hold each destination column's price, in `columns` order.
 * Blank prices are dropped (kept as null inside `cols`); a card with no price at all is left out (null).
 */
function slabCardOrNull(card) {
  const columns = [];
  const keepCol = [];
  (Array.isArray(card.columns) ? card.columns : []).slice(0, MAX_DEST_COLUMNS).forEach((c, i) => {
    const scope = c?.scope === 'city' ? 'city' : c?.scope === 'region' ? 'region' : null;
    const value = String(c?.value || '').trim();
    const known = scope === 'city' ? CITY_NAMES.includes(value) : REGIONS.includes(value);
    if (!scope || !known || columns.some((x) => x.scope === scope && x.value === value)) return;
    columns.push({ scope, value });
    keepCol.push(i);
  });
  const colsOf = (r, where) => {
    const out = keepCol.map((i) => priceOrNull(r?.cols?.[i], where));
    while (out.length && out[out.length - 1] == null) out.pop();
    return out;
  };
  const slabs = [];
  const seen = new Set();
  for (const s of card.slabs.slice(0, 12)) {
    const upTo = Number(s?.upTo);
    assert(Number.isFinite(upTo) && upTo > 0 && upTo <= 100000, 'Weight slabs: each weight must be between 0 and 100,000 kg');
    assert(!seen.has(upTo), `Weight slabs: ${upTo} kg is listed twice`);
    seen.add(upTo);
    const row = { upTo };
    for (const k of SLAB_KEYS) { const n = priceOrNull(s[k], `${upTo} kg`); if (n != null) row[k] = n; }
    const cols = colsOf(s, `${upTo} kg`);
    if (cols.length) row.cols = cols;
    if (Object.keys(row).length > 1) slabs.push(row);
  }
  slabs.sort((a, b) => a.upTo - b.upTo);
  const extra = {};
  const step = Number(card.extra?.step);
  extra.step = Number.isFinite(step) && step > 0 && step <= 100 ? step : 0.5;
  for (const k of SLAB_KEYS) { const n = priceOrNull(card.extra?.[k], 'Additional weight'); if (n != null) extra[k] = n; }
  const extraCols = colsOf(card.extra, 'Additional weight');
  if (extraCols.length) extra.cols = extraCols;
  if (!slabs.length) return null;
  const out = columns.length ? { columns, slabs, extra } : { slabs, extra };
  // Full Truck Load: one price per lane, any weight (a single row, no extra weight).
  if (card.flat === true || card.flat === 'true') { out.flat = true; out.slabs = slabs.slice(0, 1); delete out.extra; }
  return out;
}

/** The customer's own taxes as JSON: [{ name, pct }]. Empty rows are ignored; none at all is null. */
export function customTaxesJson(list) {
  const out = [];
  for (const t of Array.isArray(list) ? list : []) {
    const name = nz(t?.name);
    const pct = pctOrNull(t?.pct, name || 'Custom tax');
    if (!name && pct == null) continue;
    assert(name && pct != null, 'A custom tax needs both a name and a %');
    assert(name.length <= 30, 'Custom tax name must be at most 30 characters');
    assert(!out.some((x) => x.name.toLowerCase() === name.toLowerCase()), `Custom tax "${name}" is added twice`);
    out.push({ name, pct });
  }
  assert(out.length <= 10, 'At most 10 custom taxes');
  return out.length ? JSON.stringify(out) : null;
}

/** Optional percentage: blank keeps the rate card default (null). */
function pctOrNull(value, label) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  assert(Number.isFinite(n) && n >= 0 && n <= 100, `${label} must be between 0 and 100`);
  return n;
}

function pickupData(p, i, customerId) {
  const same = p.return_same_as_pickup !== false && p.return_same_as_pickup !== 'false';
  const row = {
    customer_id: customerId, label: nz(p.label) || `Pickup ${i + 1}`, address: nz(p.address), city: nz(p.city), contact_name: nz(p.contact_name), phone: nz(p.phone),
    return_same_as_pickup: same, return_address: same ? null : nz(p.return_address), return_city: same ? null : nz(p.return_city), return_phone: same ? null : nz(p.return_phone),
    is_default: i === 0, sort_order: i,
  };
  assert(row.address && row.city, 'Each pickup needs an address and a city');
  assert(same || (row.return_address && row.return_city), MSG.returnAddress);
  checkPhone(row.phone);
  checkPhone(row.return_phone);
  return row;
}

function contactData(p, i, customerId) {
  const row = { customer_id: customerId, name: nz(p.name), designation: nz(p.designation), phone: nz(p.phone), email: nz(p.email), is_primary: i === 0, sort_order: i };
  assert(row.name && row.phone, 'Each contact needs a name and a phone number');
  checkPhone(row.phone);
  checkEmail(row.email);
  return row;
}

function bankData(b, i, customerId) {
  const row = {
    customer_id: customerId, bank_name: nz(b.bank_name), account_title: nz(b.account_title), iban: nz(normalizeIban(b.iban || '')),
    is_primary: i === 0, sort_order: i,
  };
  assert(row.bank_name && row.account_title && row.iban, 'Each bank account needs the bank, account title and IBAN');
  assert(isBusinessName(row.account_title), 'Account title: use letters and numbers only');
  assert(isIban(row.iban), MSG.iban);
  return row;
}

async function replaceChildren(db, table, customerId, rows, perms) {
  for (const old of await listAll(db, table, [Query.equal('customer_id', customerId)])) await deleteRow(db, table, old.$id);
  for (const row of rows) await createRow(db, table, row, perms);
}

/** payload: { id?, customer: {...}, pickups: [...], contacts: [...] } -> { id } */
export async function saveCustomer(ctx, me, payload) {
  const { db } = ctx;
  const data = customerData(payload.customer || {});
  const existing = payload.id ? await loadCustomer(db, payload.id) : null;
  // Leaving the custom plan clears its prices (only sent when the column already holds some).
  if (data.rate_card !== 'Custom' && existing?.custom_rates) data.custom_rates = null;
  // Create by super admin or a branch manager (own branch only). The merchant reads only.
  const allowed = isSuper(me) || (isManagerOf(me, data.branch_id) && (!existing || isManagerOf(me, existing.branch_id)));
  if (!allowed) throw new ApiError('You do not have permission to make this change.', 403);
  if (data.branch_id) assert(await getRowOrNull(db, T.branches, data.branch_id), 'Branch not found');
  if (data.bank_name) assert(await listAll(db, T.banks, [Query.equal('name', data.bank_name), Query.limit(1)]).then((r) => r.length), 'Choose a bank from the list');

  // Bank accounts: the first is the primary (COD payouts) and is copied onto the customer row.
  const banks = Array.isArray(payload.banks) ? payload.banks.map((b, i) => bankData(b, i, 'pending')) : null;
  if (banks) {
    assert(banks.length <= MAX_BANK_ACCOUNTS, `At most ${MAX_BANK_ACCOUNTS} bank accounts`);
    assert(new Set(banks.map((b) => b.iban)).size === banks.length, 'The same IBAN is entered twice');
    const known = new Set((await listAll(db, T.banks, [])).map((b) => b.name));
    for (const b of banks) assert(known.has(b.bank_name), `Choose a bank from the list (${b.bank_name})`);
    data.bank_name = banks[0]?.bank_name || null;
    data.account_title = banks[0]?.account_title || null;
    data.iban = banks[0]?.iban || null;
  }

  const pickups = Array.isArray(payload.pickups) ? payload.pickups : null;
  const contacts = Array.isArray(payload.contacts) ? payload.contacts : null;
  if (pickups) assert(pickups.length >= 1, 'Add at least one pickup address');

  let customer;
  if (existing) {
    customer = await updateRow(db, T.customers, existing.$id, data, customerPerms({ ...existing, ...data }));
  } else {
    const account_no = `SLX-C${await nextCode(db, 'customer_code', 1000)}`;
    customer = await createRow(db, T.customers, { ...data, account_no, created_by: me.id }, customerPerms(data));
  }
  const perms = customerPerms(customer);
  const branchChanged = existing && existing.branch_id !== customer.branch_id;
  if (pickups) await replaceChildren(db, T.pickups, customer.$id, pickups.map((p, i) => pickupData(p, i, customer.$id)), perms);
  else if (branchChanged) for (const r of await listAll(db, T.pickups, [Query.equal('customer_id', customer.$id)])) await updateRow(db, T.pickups, r.$id, {}, perms);
  if (contacts) await replaceChildren(db, T.contacts, customer.$id, contacts.map((p, i) => contactData(p, i, customer.$id)), perms);
  if (banks) await replaceChildren(db, T.bankAccounts, customer.$id, banks.map((b) => ({ ...b, customer_id: customer.$id })), perms);
  else if (branchChanged) for (const r of await listAll(db, T.bankAccounts, [Query.equal('customer_id', customer.$id)])) await updateRow(db, T.bankAccounts, r.$id, {}, perms);
  else if (branchChanged) for (const r of await listAll(db, T.contacts, [Query.equal('customer_id', customer.$id)])) await updateRow(db, T.contacts, r.$id, {}, perms);
  if (branchChanged) {
    for (const table of [T.documents, T.receivers]) {
      for (const r of await listAll(db, table, [Query.equal('customer_id', customer.$id)])) {
        await updateRow(db, table, r.$id, {}, perms);
        if (table === T.documents) await ctx.storage.updateFile({ bucketId: BUCKET, fileId: r.file_id, permissions: perms }).catch(() => {});
      }
    }
  }
  return { id: customer.$id };
}

/** patch: { status } and/or { kyc_status } */
export async function setCustomerStatus(ctx, me, { id, patch = {} }) {
  const c = await loadCustomer(ctx.db, id);
  if (!(isSuper(me) || isManagerOf(me, c.branch_id))) throw new ApiError('You do not have permission to make this change.', 403);
  const data = {};
  if (patch.status !== undefined) { assert(['Active', 'Inactive', 'Suspended'].includes(patch.status), 'Choose a valid status'); data.status = patch.status; }
  if (patch.kyc_status !== undefined) { assert(['Pending', 'Verified', 'Rejected'].includes(patch.kyc_status), 'Choose a valid KYC status'); data.kyc_status = patch.kyc_status; }
  await updateRow(ctx.db, T.customers, id, data);
  return { ok: true };
}

export async function deleteCustomer(ctx, me, { id }) {
  requireSuper(me);
  const { db, storage } = ctx;
  const c = await loadCustomer(db, id);
  for (const doc of await listAll(db, T.documents, [Query.equal('customer_id', id)])) {
    await storage.deleteFile({ bucketId: BUCKET, fileId: doc.file_id }).catch(() => {});
    await deleteRow(db, T.documents, doc.$id);
  }
  for (const table of [T.pickups, T.contacts, T.bankAccounts, T.receivers]) {
    for (const r of await listAll(db, table, [Query.equal('customer_id', id)])) await deleteRow(db, table, r.$id);
  }
  await deleteRow(db, T.customers, c.$id);
  return { ok: true };
}

// ---------------------------------------------------------------- documents
/** The browser uploads the file first; this records it and sets who may read it. */
export async function registerDocument(ctx, me, b) {
  const { db, storage } = ctx;
  const c = await loadCustomer(db, b.customer_id);
  if (!canEditCustomer(me, c)) throw new ApiError('You do not have permission to make this change.', 403);
  assert(DOC_TYPES.includes(b.doc_type), 'Choose a valid document type');
  let file;
  try { file = await storage.getFile({ bucketId: BUCKET, fileId: String(b.file_id || '') }); } catch { throw new ApiError('The uploaded file was not found'); }
  assert(file.sizeOriginal > 0 && file.sizeOriginal <= MAX_DOC_BYTES, `${file.name} is larger than 10 MB`);
  assert(DOC_MIME.includes(file.mimeType), `${file.name}: only PDF, JPG, PNG or WEBP files are allowed`);
  const perms = customerPerms(c);
  await storage.updateFile({ bucketId: BUCKET, fileId: file.$id, permissions: perms });
  const row = await createRow(db, T.documents, {
    customer_id: c.$id, doc_type: b.doc_type, file_name: nz(b.file_name) || file.name, file_id: file.$id, mime_type: file.mimeType, size_bytes: file.sizeOriginal, uploaded_by: me.id,
  }, perms);
  return { ...norm(row), uploaded_at: row.$createdAt };
}

export async function deleteDocument(ctx, me, { id }) {
  const { db, storage } = ctx;
  const doc = await getRowOrNull(db, T.documents, id);
  assert(doc, 'Document not found', 404);
  const c = await loadCustomer(db, doc.customer_id);
  if (!canEditCustomer(me, c)) throw new ApiError('You do not have permission to make this change.', 403);
  await storage.deleteFile({ bucketId: BUCKET, fileId: doc.file_id }).catch((e) => { if (e.code !== 404) throw e; });
  await deleteRow(db, T.documents, doc.$id);
  return { ok: true };
}

/** Short-lived token for viewing / downloading one document. */
export async function documentLink(ctx, me, { id }) {
  const doc = await getRowOrNull(ctx.db, T.documents, id);
  assert(doc, 'Document not found', 404);
  const c = await loadCustomer(ctx.db, doc.customer_id);
  if (!canViewCustomer(me, c)) throw new ApiError('You do not have permission to open this document.', 403);
  const token = await ctx.tokens.createFileToken({ bucketId: BUCKET, fileId: doc.file_id, expire: new Date(Date.now() + 2 * 60 * 1000).toISOString() });
  return { token: token.secret, file_id: doc.file_id, bucket: BUCKET };
}

// ---------------------------------------------------------------- receivers
/** Checked receiver columns from an app payload (shared by save after booking and edit). */
function receiverFields(p) {
  const phone = nz(p.phone);
  assert(phone, 'Receiver phone is required');
  checkPhone(phone);
  const key = last10(phone);
  assert(key.length === 10, MSG.phone);
  const name = nz(p.name);
  const address = nz(p.address);
  assert(name && name.length >= 2 && name.length <= 80, 'Receiver name must be 2-80 characters');
  assert(address && address.length >= 5 && address.length <= 250, 'Receiver address must be 5-250 characters');
  const city = nz(p.city);
  assert(city, 'Receiver city is required');
  const altPhone = nz(p.alt_phone);
  checkPhone(altPhone);
  assert(!altPhone || last10(altPhone) !== key, 'Second number must be different from the first');
  const cnic = nz(p.cnic);
  checkCnic(cnic);
  const landmark = nz(p.landmark);
  assert(!landmark || landmark.length <= 120, 'Landmark must be at most 120 characters');
  return { phone, phone_key: key, alt_phone: altPhone, name, address, landmark, city, zone: nz(p.zone), cnic };
}

/** Edit a saved receiver: an admin, the customer's branch manager, or the user who first saved it. */
export async function updateReceiver(ctx, me, p) {
  const { db } = ctx;
  const row = await getRowOrNull(db, T.receivers, String(p.id || ''));
  assert(row, 'Receiver not found', 404);
  // Books: a customer id, "retail" (walk-in), or "sender:<either>" for senders.
  const owner = String(row.customer_id).replace(/^sender:/, '');
  const c = owner === 'retail' ? null : await loadCustomer(db, owner);
  const allowed = isActive(me) && (isSuper(me) || (c ? isManagerOf(me, c.branch_id) : me.role === 'branch_manager') || row.created_by === me.id);
  if (!allowed) throw new ApiError('You cannot edit this receiver.', 403);
  const data = receiverFields(p);
  // One receiver per phone and per CNIC within a book, so lookups at booking stay unambiguous.
  const others = async (col, value) => (await listAll(db, T.receivers, [Query.equal('customer_id', row.customer_id), Query.equal(col, value), Query.limit(2)]))
    .find((r) => r.$id !== row.$id);
  const samePhone = await others('phone_key', data.phone_key);
  assert(!samePhone, `${data.phone} is already saved for ${samePhone?.name}`);
  const sameCnic = data.cnic ? await others('cnic', data.cnic) : null;
  assert(!sameCnic, `This CNIC is already saved for ${sameCnic?.name}`);
  await updateRow(db, T.receivers, row.$id, data, contactPerms(c));
  return { id: row.$id };
}

/** Save after a booking: a new number creates a receiver, a known number updates it and counts the shipment. */
export async function saveReceiver(ctx, me, p) {
  const { db } = ctx;
  const c = await loadCustomer(db, p.customer_id);
  if (!canEditCustomer(me, c)) throw new ApiError('You do not have permission to make this change.', 403);
  const { cnic, ...fields } = receiverFields(p);
  const key = fields.phone_key;
  const data = { customer_id: c.$id, ...fields, last_used_at: new Date().toISOString() };

  const existing = (await listAll(db, T.receivers, [Query.equal('customer_id', c.$id), Query.equal('phone_key', key), Query.limit(1)]))[0];
  if (existing) {
    const row = await updateRow(db, T.receivers, existing.$id, { ...data, cnic: cnic || existing.cnic || null, shipments_count: (existing.shipments_count || 0) + 1 }, customerPerms(c));
    return { id: row.$id };
  }
  const row = await createRow(db, T.receivers, { ...data, cnic, shipments_count: 1, created_by: me.id }, customerPerms(c));
  return { id: row.$id };
}
