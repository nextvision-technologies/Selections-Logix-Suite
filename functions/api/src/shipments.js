// Shipments and the COD chain: booking, status changes, rider assignment, notes, COD collection,
// rider deposits, reconciliation and merchant payouts. Ported from the app's local store so the
// rules are the same, but now the server prices bookings, numbers AWBs and decides who may act.
//
// Who sees a row (read permissions): Super Admin and accountants everything; branch managers and
// warehouse staff of the origin or destination branch; the merchant who owns it; the assigned riders.
import {
  ApiError, ID, LABEL, Query, Role, T, createRow, customerPerms, getRowOrNull, isActive, isSuper, listAll, nextCode, read, updateRow,
} from './context.js';
import { MSG, assert, checkCnic, checkPhone, isAccount, isBusinessName, last10, normalizeAccount, nz } from './validate.js';
import { CITY_MAP, cnOf, cnPrefix, normalizeCn } from './shared/geo.js';
import { DEFAULT_RATE_CARD, codTaxes, extraTaxes, freeOfCost, planOverride, quote, shippingPlan } from './shared/pricing.js';
import { NEXT_STATUS, STATUS } from './shared/status.js';
import { toPKR } from './shared/fx.js';

const nowISO = () => new Date().toISOString();
const sum = (arr, fn) => arr.reduce((n, x) => n + (Number(fn(x)) || 0), 0);
const SERVICES = ['same-day', 'next-day', 'economy', 'international'];
const PAYMENT_STATUS = { cash: 'Paid in cash', online: 'Paid online', credit: 'Billed to account', 'cod-deduct': 'Deduct from COD', foc: 'Free of cost' };
const TERM_RULES = { cod: { paymentType: 'cod' }, topay: { paymentType: 'topay' }, credit: { paymentType: 'prepaid', method: 'credit' }, debit: { paymentType: 'prepaid' } };

// ---------------------------------------------------------------- row <-> shipment
// Columns hold what is filtered or secured on; `data` (JSON) holds the rest of the shipment.
const COLS = {
  awb: 'awb', merchantId: 'merchant_id', originBranchId: 'origin_branch_id', destBranchId: 'dest_branch_id', originCity: 'origin_city',
  destCity: 'dest_city', status: 'status', service: 'service', paymentType: 'payment_type', payTerm: 'pay_term', plan: 'plan', cod: 'cod',
  codStatus: 'cod_status', currency: 'currency', riderId: 'rider_id', pickupRiderId: 'pickup_rider_id', createdBy: 'created_by', eta: 'eta',
};

function toRow(sh) {
  const row = {};
  const data = { ...sh };
  for (const [k, col] of Object.entries(COLS)) { row[col] = sh[k] ?? null; delete data[k]; }
  delete data.id;
  row.total = Number(sh.charges?.total) || 0;
  row.cod = Number(sh.cod) || 0;
  row.data = JSON.stringify(data);
  return row;
}

export function toShipment(row) {
  let data = {};
  try { data = JSON.parse(row.data || '{}'); } catch { data = {}; }
  const sh = { ...data, id: row.$id };
  for (const [k, col] of Object.entries(COLS)) sh[k] = row[col] ?? null;
  sh.cod = Number(row.cod) || 0;
  return sh;
}

const toTxn = (r) => ({
  id: r.$id, shipmentId: r.shipment_id, awb: r.awb, riderId: r.rider_id, merchantId: r.merchant_id, branchId: r.branch_id,
  amount: Number(r.amount) || 0, currency: r.currency, status: r.status, collectedAt: r.collected_at, depositId: r.deposit_id, payoutId: r.payout_id,
});
const parseIds = (s) => { try { return JSON.parse(s || '[]'); } catch { return []; } };
const toDeposit = (r) => ({
  id: r.$id, riderId: r.rider_id, branchId: r.branch_id, currency: r.currency, expected: Number(r.expected) || 0, deposited: Number(r.deposited) || 0,
  status: r.status, txnIds: parseIds(r.txn_ids), at: r.at, note: r.note || '',
});
const toPayout = (r) => ({
  id: r.$id, batch: r.batch, merchantId: r.merchant_id, txnIds: parseIds(r.txn_ids), shipments: r.shipments, gross: r.gross, shipping: r.shipping,
  codFee: r.cod_fee, returns: r.returns, salesTax: Number(r.sales_tax) || 0, wht: Number(r.wht) || 0, net: r.net, status: r.status, createdAt: r.$createdAt, paidAt: r.paid_at, reference: r.reference || '',
});

// ---------------------------------------------------------------- who may see / act
async function myRiderId(db, me) {
  if (me.role !== 'rider') return null;
  const [r] = await listAll(db, T.riders, [Query.equal('profile_id', me.id)]);
  return r?.$id || null;
}

async function shipmentPerms(db, sh) {
  const cust = sh.merchantId ? await getRowOrNull(db, T.customers, sh.merchantId) : null;
  const riders = await Promise.all([sh.riderId, sh.pickupRiderId].filter(Boolean).map((id) => getRowOrNull(db, T.riders, id)));
  return read([
    Role.label(LABEL.super_admin), Role.label('accountant'),
    ...[sh.originBranchId, sh.destBranchId].filter(Boolean).flatMap((b) => [Role.team(b, 'manager'), Role.team(b, 'warehouse')]),
    cust?.profile_id ? Role.user(cust.profile_id) : null,
    ...riders.map((r) => (r?.profile_id ? Role.user(r.profile_id) : null)),
  ]);
}

async function moneyPerms(db, { merchantId, riderId, branchId }) {
  const cust = merchantId ? await getRowOrNull(db, T.customers, merchantId) : null;
  const rider = riderId ? await getRowOrNull(db, T.riders, riderId) : null;
  return read([
    Role.label(LABEL.super_admin), Role.label('accountant'),
    branchId ? Role.team(branchId, 'manager') : null,
    cust?.branch_id && cust.branch_id !== branchId ? Role.team(cust.branch_id, 'manager') : null,
    cust?.profile_id ? Role.user(cust.profile_id) : null,
    rider?.profile_id ? Role.user(rider.profile_id) : null,
  ]);
}

// COD of a walk-in (Retail) sender has no customer account. Its transactions and payouts carry
// "retail:<sender phone key>" in merchant_id instead, so one sender's parcels are paid together.
const walkInKey = (sh) => `${RETAIL_BOOK}:${last10(sh.sender?.phone)}`;
const isWalkInKey = (id) => String(id || '').startsWith(`${RETAIL_BOOK}:`);

const inBranch = (me, sh) => [sh.originBranchId, sh.destBranchId].includes(me.branch_id);
const isFinance = (me) => isActive(me) && ['super_admin', 'accountant'].includes(me.role);

async function loadShipment(ctx, id) {
  const row = await getRowOrNull(ctx.db, T.shipments, String(id || ''));
  assert(row, `Shipment ${id} not found`, 404);
  return toShipment(row);
}

async function saveShipment(ctx, sh, permsChanged = false) {
  const perms = permsChanged ? await shipmentPerms(ctx.db, sh) : undefined;
  const row = await updateRow(ctx.db, T.shipments, sh.id, toRow(sh), perms);
  return toShipment(row);
}

// ---------------------------------------------------------------- address book
// Every booking keeps its sender and its receiver, so the next booking finds them by phone.
// They share the receivers table; customer_id says whose book a row is in:
//   <customer id>          receivers of that customer account
//   retail                 receivers of walk-in (Retail) bookings
//   sender:<customer id>   senders used on that account
//   sender:retail          walk-in senders
export const RETAIL_BOOK = 'retail';
const CNIC_RE = /^\d{5}-\d{7}-\d$/;
/** Account books are read like the account; walk-in books by booking staff and finance. */
export const contactPerms = (cust) => (cust ? customerPerms(cust) : read([
  Role.label(LABEL.super_admin), Role.label(LABEL.accountant), Role.label(LABEL.branch_manager), Role.label(LABEL.warehouse),
]));

/** Adds or refreshes one contact. Never fails the booking: a problem here is only logged. */
async function keepContact(db, me, book, cust, p) {
  try {
    const key = last10(p.phone);
    if (key.length !== 10 || !nz(p.name) || !nz(p.address) || !nz(p.city)) return;
    const cut = (v, n) => (nz(v) ? String(v).trim().slice(0, n) : null);
    const alt = last10(p.altPhone || p.alt_phone || '');
    const data = {
      customer_id: book, phone: cut(p.phone, 20), phone_key: key, name: cut(p.name, 80), address: cut(p.address, 250), city: cut(p.city, 60),
      alt_phone: alt.length === 10 && alt !== key ? cut(p.altPhone || p.alt_phone, 20) : null,
      landmark: cut(p.landmark, 120), zone: cut(p.zone, 60), last_used_at: nowISO(),
    };
    const cnic = CNIC_RE.test(String(p.cnic || '')) ? p.cnic : null;
    const [existing] = await listAll(db, T.receivers, [Query.equal('customer_id', book), Query.equal('phone_key', key), Query.limit(1)]);
    if (existing) {
      await updateRow(db, T.receivers, existing.$id, { ...data, cnic: cnic || existing.cnic || null, shipments_count: (existing.shipments_count || 0) + 1 }, contactPerms(cust));
    } else {
      await createRow(db, T.receivers, { ...data, cnic, shipments_count: 1, created_by: me.id }, contactPerms(cust));
    }
  } catch (e) {
    console.error(`address book (${book}): ${e?.message || e}`);
  }
}

// ---------------------------------------------------------------- booking
/** A customer's custom plan prices ({ region: { service: price } }), or null on a standard card. */
function customRatesOf(cust) {
  if (cust?.rate_card !== 'Custom' || !cust.custom_rates) return null;
  try { return JSON.parse(cust.custom_rates); } catch { return null; }
}

async function rateCard(db) {
  const row = await getRowOrNull(db, T.pricing, 'default');
  if (!row?.card) return DEFAULT_RATE_CARD;
  try { return { ...DEFAULT_RATE_CARD, ...JSON.parse(row.card) }; } catch { return DEFAULT_RATE_CARD; }
}

// Each city counts from 000001 every day, in its own counter row (e.g. cn-NCL-LHE-311226).

/** The CN the next booking from this city gets, to show on the form. Nothing is reserved until it is booked. */
export async function nextCn(ctx, me, { city }) {
  if (!isActive(me) || !['super_admin', 'branch_manager', 'warehouse', 'merchant'].includes(me.role)) throw new ApiError('You cannot book shipments.', 403);
  assert(CITY_MAP[city], 'Choose the sender city');
  const prefix = cnPrefix(city);
  const row = await getRowOrNull(ctx.db, T.counters, `cn-${prefix}`);
  return { cn: cnOf(prefix, (Number(row?.value) || 0) + 1) };
}

/**
 * form: the Create Shipment form values. The server prices it and assigns the AWB.
 * Corporate: booked for a customer account (its plan, payment types and rate card).
 * Retail: a walk-in sender with no account, booked at a branch counter on the standard rate card, paid now.
 */
export async function createShipment(ctx, me, { form = {} }) {
  const { db } = ctx;
  const retail = form.bookingType === 'retail';
  const sender = form.sender || {};
  const receiver = form.receiver || {};
  const origin = CITY_MAP[sender.city];
  const dest = CITY_MAP[receiver.city];
  assert(origin && dest, 'Choose the sender and receiver cities');
  assert(origin.active !== false && dest.active !== false, `${origin.active === false ? origin.name : dest.name} is switched off on the Cities page`);

  let cust = null;
  if (retail) {
    // Counter bookings: the Super Admin anywhere, branch staff at their own branch.
    const allowed = isSuper(me) || (['branch_manager', 'warehouse'].includes(me.role) && me.branch_id === origin.branchId);
    if (!allowed) throw new ApiError('Retail bookings are made by staff at the sender city\'s branch.', 403);
  } else {
    cust = form.merchantId ? await getRowOrNull(db, T.customers, form.merchantId) : null;
    assert(cust, 'Choose the customer account');
    assert(cust.status === 'Active', 'This customer account is not active');
    const allowed = isSuper(me) || (me.role === 'merchant' && cust.profile_id === me.id) || (me.role === 'branch_manager' && cust.branch_id === me.branch_id);
    if (!allowed) throw new ApiError('You cannot book for this customer account.', 403);
  }
  assert(nz(sender.name) && nz(sender.address) && nz(receiver.name) && nz(receiver.address), 'Sender and receiver need a name and an address');
  checkPhone(nz(sender.phone));
  checkPhone(nz(sender.altPhone));
  checkCnic(nz(sender.cnic));
  assert(!nz(sender.altPhone) || last10(sender.altPhone) !== last10(sender.phone), 'Sender second phone must be different from the first');
  checkPhone(nz(receiver.phone));
  assert(nz(receiver.phone), 'Receiver phone is required');
  checkNotSenderPhone(sender, receiver);
  // Several pieces come with their own weight and size. Truck and cargo plans price the whole load instead.
  const size = (n) => Math.max(Number(n) || 0, 0);
  const parts = Array.isArray(form.parts) && form.parts.length > 1 && (retail || !shippingPlan(form.plan)?.heavy)
    ? form.parts.map((p) => ({ weight: Number(p?.weight), length: size(p?.length), width: size(p?.width), height: size(p?.height) })) : null;
  if (parts) {
    assert(parts.length <= 50, 'At most 50 pieces per booking');
    assert(parts.length === Number(form.pieces), 'Enter the weight of every piece');
    parts.forEach((p, i) => assert(p.weight > 0 && p.weight <= 40000, `Enter the weight of piece ${i + 1}`));
  }
  const weight = parts ? Math.round(sum(parts, (p) => p.weight) * 1000) / 1000 : Number(form.weight);
  assert(weight > 0 && weight <= 40000, 'Enter a valid weight');

  const international = origin.country !== dest.country;
  const service = international ? 'international' : form.service === 'international' ? 'economy' : form.service;
  assert(SERVICES.includes(service), 'Choose a service');
  const currency = dest.currency;

  // Payment must match a payment type on the account (when the account has them).
  const terms = retail ? [] : Array.isArray(cust.payment_types) ? cust.payment_types : [];
  const payTerm = retail ? null : nz(form.payTerm);
  if (retail) {
    const type = form.paymentType || 'prepaid';
    if (type === 'prepaid') assert(['cash', 'online', 'foc'].includes(form.payment?.method), 'Choose cash, online or free of cost');
    if (type === 'cod') {
      assert(form.payment?.method === 'cod-deduct', 'Delivery charges of a Retail COD booking are deducted from the COD');
      assert(nz(sender.phone), 'Sender phone is required for COD, to pay the money back');
      assert(nz(sender.bankName), 'Choose the bank the COD amount is sent to');
      assert(isBusinessName(sender.accountTitle), 'Enter the title of the bank account the COD amount is sent to');
      assert(isAccount(sender.iban), 'Enter the IBAN or account number the COD amount is sent to');
    }
  }
  if (terms.length) {
    assert(payTerm && terms.includes(payTerm), 'Choose a payment type that is enabled on this customer account');
    const rule = TERM_RULES[payTerm];
    assert(form.paymentType === rule.paymentType, 'Payment type does not match the account');
    if (rule.method) assert(form.payment?.method === rule.method, 'Payment method does not match the account');
  }
  const paymentType = form.paymentType || (Number(form.cod) > 0 ? 'cod' : 'prepaid');
  assert(['prepaid', 'cod', 'topay'].includes(paymentType), 'Choose a payment type');
  const cod = paymentType === 'cod' ? Number(form.cod) || 0 : 0;
  assert(paymentType !== 'cod' || cod > 0, 'Enter the COD amount');

  // Free of Cost is a counter decision for walk-in parcels; nothing is charged, so nothing counts as revenue.
  const foc = form.payment?.method === 'foc' && paymentType === 'prepaid';
  assert(retail || form.payment?.method !== 'foc', 'Free of cost is only for Retail bookings');

  // Retail custom plan: the manager's own prices and taxes for this booking (blank = the rate card's).
  let custom = null;
  if (retail && !foc && form.customPlan) {
    if (!isSuper(me) && me.role !== 'branch_manager') throw new ApiError('Only the Branch Manager or the Super Admin can set a custom plan.', 403);
    const own = form.customPlan;
    custom = {};
    for (const [key, label, max, min] of [['freight', 'base freight', 1000000, 1], ['fuelPct', 'fuel surcharge %', 100, 0], ['remote', 'remote area charge', 1000000, 0], ['codFee', 'COD fee', 1000000, 0], ['taxPct', 'tax %', 100, 0]]) {
      if (nz(own[key]) == null) continue;
      custom[key] = Number(own[key]);
      assert(custom[key] >= min && custom[key] <= max, `Custom plan: enter a valid ${label}`);
    }
    const rows = (list, key, max, message) => (Array.isArray(list) ? list : []).map((x) => {
      const row = { name: String(x?.name ?? '').trim(), [key]: Number(x?.[key]) };
      assert(row.name.length >= 2 && row.name.length <= 30 && row[key] > 0 && row[key] <= max, message);
      return row;
    });
    custom.taxes = rows(own.taxes, 'pct', 100, 'Custom plan: an extra tax needs a name (2-30 letters) and a % up to 100');
    custom.amounts = rows(own.amounts, 'amount', 1000000, 'Custom plan: an extra amount needs a name (2-30 letters) and an amount');
    assert(custom.taxes.length <= 10 && custom.amounts.length <= 10, 'Custom plan: at most 10 extra taxes and 10 extra amounts');
  }

  const plan = retail ? null : nz(form.plan);
  const card = await rateCard(db);
  const priced = quote({
    originCity: sender.city, destCity: receiver.city, service, weight, length: form.length, width: form.width, height: form.height, plan, parts,
    cod, declaredValue: form.declaredValue, insurance: form.insurance, packaging: form.packaging, currency,
  }, card, retail ? planOverride(custom) : {
    account: true, discountPct: Number(cust.discount_pct) || 0, customRates: customRatesOf(cust),
    // The customer's own terms; null keeps the rate card values.
    fuelPct: cust.fuel_pct ?? null,
    extraTaxes: extraTaxes(cust.gst_pct, cust.custom_taxes),
  });

  // A customer pays only the rate set on the account, so without one there is nothing to charge.
  assert(!priced.noRate, `No ${shippingPlan(plan)?.label || 'delivery'} rate is set on this account for this route and weight. ${me.role === 'merchant' ? 'Please contact NCL.' : 'Add it on the customer form.'}`);
  const q = foc ? freeOfCost(priced) : priced;
  // Retail COD: sales tax and withholding tax, a % of the COD, kept on the parcel because there is no customer account.
  let codPct = null;
  if (retail && paymentType === 'cod') {
    const pctOf = (typed, fallback, name) => {
      const value = nz(typed) ?? nz(fallback);
      assert(value != null && Number(value) >= 0 && Number(value) <= 100, `Enter the ${name} % (0 if there is none)`);
      return Number(value);
    };
    codPct = { codSalesPct: pctOf(form.codSalesPct, card.codSalesPct, 'sales tax'), codWhtPct: pctOf(form.codWhtPct, card.codWhtPct, 'withholding tax') };
    const t = codTaxes(plan, cod, codPct.codSalesPct, codPct.codWhtPct);
    assert(cod >= q.total + t.sales + t.wht, 'COD amount is less than the delivery charges and taxes, so they cannot be deducted');
  }

  const days = { 'same-day': 1, 'next-day': 2, economy: 4, international: 7 }[service];
  const created = nowISO();
  const by = me.full_name || 'User';
  const payment = paymentType === 'topay'
    ? { method: 'topay', status: 'Due on delivery', amount: q.total }
    : form.payment?.method ? { ...form.payment, amount: q.total, status: PAYMENT_STATUS[form.payment.method] || 'Paid', ...(foc ? { waived: q.waived } : {}) } : null;
  const prefix = cnPrefix(sender.city);
  const awb = cnOf(prefix, await nextCode(db, `cn-${prefix}`));

  const sh = {
    id: awb, awb, merchantId: cust ? cust.$id : null, bookingType: retail ? 'retail' : 'corporate', originBranchId: origin.branchId, destBranchId: dest.branchId,
    originCity: sender.city, destCity: receiver.city, courier: nz(form.courier) || 'NCL',
    service, status: STATUS.BOOKED, currency,
    sender: { name: nz(sender.name), phone: nz(sender.phone), address: nz(sender.address), city: sender.city, altPhone: nz(sender.altPhone), cnic: nz(sender.cnic),
      // Where a walk-in sender's COD is paid; customer accounts keep theirs on the account.
      ...(retail && paymentType === 'cod' ? { bankName: nz(sender.bankName).slice(0, 80), accountTitle: nz(sender.accountTitle), iban: normalizeAccount(sender.iban) } : {}) },
    receiver: { ...receiver, region: dest.region },
    productType: nz(form.productType) || 'parcel', plan, payTerm,
    parcel: {
      weight, length: Number(form.length) || 0, width: Number(form.width) || 0, height: Number(form.height) || 0,
      declaredValue: Number(form.declaredValue) || 0,
      items: (form.items || []).slice(0, 100).map((i) => ({ ...i, qty: Number(i.qty) || 1, value: Number(i.value) || 0 })),
      packaging: nz(form.packaging) || 'none', pieces: Number(form.pieces) || 1, insurance: !!form.insurance,
      ...(parts ? { parts: parts.map((p, i) => ({ ...p, ...priced.pieceRates[i], ...(foc ? { freight: 0 } : {}) })) } : {}),
    },
    notes: String(form.notes || '').slice(0, 300), paymentType, payment, toPay: paymentType === 'topay' ? q.total : 0,
    cod, codStatus: cod > 0 ? 'Pending' : 'None', createdAt: created, createdBy: me.id,
    eta: new Date(Date.now() + days * 86400000).toISOString(),
    riderId: null, pickupRiderId: null, ndr: null, pod: null, manifestId: null,
    charges: { base: q.base, weight: q.weight, fuel: q.fuel, remote: q.remote, codFee: q.codFee, insurance: q.insurance, packaging: q.packaging, tax: q.tax, total: q.total,
      // salesTaxOnCod: booked since sales tax moved from the delivery charges to the COD (older parcels already paid it).
      ...(cust ? { taxLines: q.taxLines, salesTaxOnCod: true } : {}),
      ...codPct,
      // Custom plan: what was set, by whom, and the freight the rate card would have charged.
      ...(custom ? { extra: q.extra, extraLines: q.extraLines, taxLines: q.taxLines, fuelPct: q.fuelPct, customPlan: custom, customBy: me.id, ...(q.cardFreight != null ? { cardFreight: q.cardFreight } : {}) } : {}) },
    cost: q.cost, chargeableWeight: q.chargeableWeight, zone: q.zone,
    events: [{ status: STATUS.BOOKED, at: created, location: sender.city, by, note: `Booked by ${by}` }],
    activity: [{ at: created, by, text: `Shipment ${awb} created${payment ? ` (${payment.status})` : ''}` },
      ...(custom ? [{ at: created, by, text: `Custom plan: ${[
        custom.freight != null && `freight ${currency} ${q.base} (rate card ${currency} ${q.cardFreight})`,
        custom.fuelPct != null && `fuel ${custom.fuelPct}%`, custom.remote != null && `remote area ${currency} ${custom.remote}`,
        cod > 0 && custom.codFee != null && `COD fee ${currency} ${custom.codFee}`, custom.taxPct != null && `tax ${custom.taxPct}%`,
        ...custom.taxes.map((x) => `${x.name} ${x.pct}%`), ...custom.amounts.map((x) => `${x.name} ${currency} ${x.amount}`),
      ].filter(Boolean).join(', ')}` }] : [])],
  };
  const row = await createRow(db, T.shipments, toRow(sh), await shipmentPerms(db, sh), awb);
  // Keep both people for the next booking (found by phone as it is typed).
  const book = cust ? cust.$id : RETAIL_BOOK;
  await Promise.all([
    keepContact(db, me, `sender:${book}`, cust, sh.sender),
    keepContact(db, me, book, cust, receiver),
  ]);
  return { shipment: toShipment(row) };
}

// ---------------------------------------------------------------- status
function mayChangeStatus(me, sh, status, riderId) {
  if (isSuper(me)) return true;
  if (['branch_manager', 'warehouse'].includes(me.role)) return inBranch(me, sh);
  if (me.role === 'merchant') return status === STATUS.CANCELLED && sh.status === STATUS.BOOKED; // ownership checked by caller
  if (me.role === 'rider' && riderId) {
    if (status === STATUS.PICKED) return sh.pickupRiderId === riderId;
    return sh.riderId === riderId && [STATUS.OFD, STATUS.DELIVERED, STATUS.FAILED].includes(status);
  }
  return false;
}

export async function changeStatus(ctx, me, { ids, status, opts = {} }) {
  const { db } = ctx;
  const list = (Array.isArray(ids) ? ids : [ids]).slice(0, 200);
  assert(Object.values(STATUS).includes(status), 'Unknown status');
  const riderId = await myRiderId(db, me);
  const by = me.full_name || 'User';
  const at = nowISO();
  let ok = 0;
  let skipped = 0;
  const shipments = [];
  const codTransactions = [];
  for (const id of list) {
    const sh = await loadShipment(ctx, id);
    const ownMerchant = me.role === 'merchant' ? (await getRowOrNull(db, T.customers, sh.merchantId))?.profile_id === me.id : true;
    if (!ownMerchant || !mayChangeStatus(me, sh, status, riderId) || !NEXT_STATUS[sh.status]?.includes(status)) { skipped += 1; continue; }
    ok += 1;
    const location = [STATUS.BOOKED, STATUS.PICKED, STATUS.ORIGIN, STATUS.RETURNED, STATUS.CANCELLED].includes(status) ? sh.originCity : sh.destCity;
    const note = String(opts.note || status).slice(0, 300);
    sh.status = status;
    sh.events = [...(sh.events || []), { status, at, location: nz(opts.location) || location, by, note }];
    sh.activity = [...(sh.activity || []), { at, by, text: `Status changed to ${status}${opts.note ? `: ${note}` : ''}` }];
    let permsChanged = false;
    if (status === STATUS.CANCELLED) { sh.riderId = null; sh.pickupRiderId = null; permsChanged = true; if (sh.cod) sh.codStatus = 'None'; }
    if (status === STATUS.FAILED) sh.ndr = { reason: nz(opts.reason) || 'Customer not available', attempts: (sh.ndr?.attempts || 0) + 1, nextAttempt: null };
    if (status === STATUS.REATTEMPT) sh.ndr = { ...(sh.ndr || { reason: 'Rescheduled', attempts: 1 }), nextAttempt: nz(opts.nextAttempt) };
    if (status === STATUS.RTO && sh.cod) sh.codStatus = 'None';
    if (status === STATUS.DELIVERED) {
      sh.pod = { receivedBy: nz(opts.receivedBy) || sh.receiver?.name, method: nz(opts.method) || 'Signature', at };
      if (sh.cod > 0) {
        // Delivery creates the cash trail: the rider now holds this COD.
        sh.codStatus = 'Collected';
        const txn = {
          shipment_id: sh.id, awb: sh.awb, rider_id: sh.riderId, merchant_id: sh.merchantId || walkInKey(sh), branch_id: sh.destBranchId,
          amount: sh.cod, currency: sh.currency, status: 'Collected', collected_at: at, deposit_id: null, payout_id: null,
        };
        const row = await createRow(db, T.codTxns, txn, await moneyPerms(db, { merchantId: sh.merchantId, riderId: sh.riderId, branchId: sh.destBranchId }));
        codTransactions.push(toTxn(row));
      }
    }
    shipments.push(await saveShipment(ctx, sh, permsChanged));
  }
  return { ok, skipped, shipments, codTransactions };
}

// ---------------------------------------------------------------- rider, notes, edits
export async function assignRider(ctx, me, { ids, riderId }) {
  const { db } = ctx;
  const rider = await getRowOrNull(db, T.riders, String(riderId || ''));
  assert(rider && rider.status !== 'Inactive', 'Choose an active rider');
  const by = me.full_name || 'User';
  const at = nowISO();
  const shipments = [];
  for (const id of (Array.isArray(ids) ? ids : [ids]).slice(0, 200)) {
    const sh = await loadShipment(ctx, id);
    if (!(isSuper(me) || (me.role === 'branch_manager' && inBranch(me, sh)))) throw new ApiError('You cannot assign riders to this shipment.', 403);
    const pickup = sh.status === STATUS.BOOKED;
    if (pickup) sh.pickupRiderId = rider.$id; else sh.riderId = rider.$id;
    sh.activity = [...(sh.activity || []), { at, by, text: `${pickup ? 'Pickup' : 'Delivery'} assigned to ${rider.full_name}` }];
    shipments.push(await saveShipment(ctx, sh, true));
  }
  return { shipments };
}

async function canSee(ctx, me, sh) {
  if (isFinance(me)) return true;
  if (['branch_manager', 'warehouse'].includes(me.role)) return inBranch(me, sh);
  if (me.role === 'merchant') return (await getRowOrNull(ctx.db, T.customers, sh.merchantId))?.profile_id === me.id;
  if (me.role === 'rider') { const r = await myRiderId(ctx.db, me); return Boolean(r) && [sh.riderId, sh.pickupRiderId].includes(r); }
  return false;
}

export async function addNote(ctx, me, { id, text }) {
  const sh = await loadShipment(ctx, id);
  if (!(await canSee(ctx, me, sh))) throw new ApiError('You cannot see this shipment.', 403);
  const t = String(text || '').trim().slice(0, 500);
  assert(t, 'Write a note');
  sh.activity = [...(sh.activity || []), { at: nowISO(), by: me.full_name || 'User', text: t }];
  return { shipment: await saveShipment(ctx, sh) };
}

/** Sender and receiver are different people, so they can never share a number. */
function checkNotSenderPhone(sender, receiver) {
  const keys = [sender?.phone, sender?.altPhone].map((p) => last10(nz(p) || '')).filter(Boolean);
  assert(!keys.includes(last10(receiver.phone)), 'Receiver phone cannot be the same as the sender phone');
  assert(!nz(receiver.altPhone) || !keys.includes(last10(receiver.altPhone)), 'Receiver second phone cannot be the same as the sender phone');
}

/** patch: { eta } and/or { receiver: { name, phone, address, landmark } } */
export async function updateShipment(ctx, me, { id, patch = {} }) {
  const sh = await loadShipment(ctx, id);
  // Only staff edit a booking; merchants cannot change it once it is booked.
  if (!(isSuper(me) || (me.role === 'branch_manager' && inBranch(me, sh)))) throw new ApiError('You cannot edit this shipment.', 403);
  const notes = [];
  const oldKey = last10(sh.receiver?.phone);
  if (patch.eta) { assert(!Number.isNaN(new Date(patch.eta).getTime()), 'Enter a valid date'); sh.eta = new Date(patch.eta).toISOString(); notes.push(`Rescheduled to ${sh.eta.slice(0, 10)}`); }
  if (patch.receiver) {
    const r = patch.receiver;
    for (const k of ['name', 'phone', 'address', 'landmark', 'altPhone']) if (r[k] !== undefined) sh.receiver[k] = nz(r[k]);
    checkPhone(sh.receiver.phone);
    checkNotSenderPhone(sh.sender, sh.receiver);
    notes.push('Receiver details edited');
  }
  sh.activity = [...(sh.activity || []), ...notes.map((text) => ({ at: nowISO(), by: me.full_name || 'User', text }))];
  const shipment = await saveShipment(ctx, sh);
  if (patch.receiver) {
    // The shipment is already saved; a failed address-book update must not undo the edit.
    try { await syncSavedReceiver(ctx.db, sh, oldKey); } catch (e) { console.error(`Saved receiver not updated for ${sh.awb}: ${e.message}`); }
  }
  return { shipment };
}

/** When staff correct a shipment's receiver, the saved receiver (address book) under the old number follows. */
async function syncSavedReceiver(db, sh, oldKey) {
  if (!sh.merchantId || !oldKey) return;
  const find = async (key) => (await listAll(db, T.receivers, [Query.equal('customer_id', sh.merchantId), Query.equal('phone_key', key), Query.limit(1)]))[0];
  const row = await find(oldKey);
  if (!row) return;
  const r = sh.receiver;
  const newKey = last10(r.phone);
  // If the new number is already saved as its own receiver, leave both rows alone rather than duplicate it.
  if (newKey !== oldKey && await find(newKey)) return;
  await updateRow(db, T.receivers, row.$id, {
    phone: r.phone, phone_key: newKey, alt_phone: nz(r.altPhone), name: r.name, address: r.address, landmark: nz(r.landmark),
  });
}

/** Public tracking: only what a receiver may see. */
export async function track(ctx, { awb }) {
  const row = await getRowOrNull(ctx.db, T.shipments, normalizeCn(awb) || '-');
  if (!row) return { shipment: null };
  const sh = toShipment(row);
  return {
    shipment: {
      awb: sh.awb, status: sh.status, originCity: sh.originCity, destCity: sh.destCity, service: sh.service, eta: sh.eta,
      events: (sh.events || []).map((e) => ({ status: e.status, at: e.at, location: e.location })),
    },
  };
}

// ---------------------------------------------------------------- COD: deposits and reconciliation
async function setCodStatus(ctx, shipmentIds, codStatus) {
  const out = [];
  for (const id of new Set(shipmentIds)) {
    const sh = await loadShipment(ctx, id).catch(() => null);
    if (sh) { sh.codStatus = codStatus; out.push(await saveShipment(ctx, sh)); }
  }
  return out;
}

/** Rider hands in today's cash. Collected COD moves to Deposited until an accountant reconciles it. */
export async function recordDeposit(ctx, me, { riderId, deposited, note = '' }) {
  const { db } = ctx;
  const rider = await getRowOrNull(db, T.riders, String(riderId || ''));
  assert(rider, 'Rider not found');
  const self = me.role === 'rider' && rider.profile_id === me.id;
  if (!(self || isFinance(me) || (me.role === 'branch_manager' && rider.branch_id === me.branch_id))) throw new ApiError('You cannot record this deposit.', 403);
  const amount = Number(deposited);
  assert(Number.isFinite(amount) && amount >= 0, 'Enter the amount handed in');
  const txns = await listAll(db, T.codTxns, [Query.equal('rider_id', rider.$id), Query.equal('status', 'Collected')]);
  if (!txns.length) return { deposit: null };
  const dep = {
    rider_id: rider.$id, branch_id: rider.branch_id, currency: txns[0].currency, expected: sum(txns, (t) => t.amount), deposited: amount,
    status: 'Pending', txn_ids: JSON.stringify(txns.map((t) => t.$id)), at: nowISO(), note: String(note || '').slice(0, 300),
  };
  const depRow = await createRow(db, T.deposits, dep, await moneyPerms(db, { riderId: rider.$id, branchId: rider.branch_id }));
  const codTransactions = [];
  for (const t of txns) codTransactions.push(toTxn(await updateRow(db, T.codTxns, t.$id, { status: 'Deposited', deposit_id: depRow.$id })));
  const shipments = await setCodStatus(ctx, txns.map((t) => t.shipment_id), 'Deposited');
  return { deposit: toDeposit(depRow), codTransactions, shipments };
}

export async function reconcileDeposit(ctx, me, { depositId }) {
  if (!isFinance(me)) throw new ApiError('Only an accountant or the Super Admin can reconcile.', 403);
  const { db } = ctx;
  const dep = await getRowOrNull(db, T.deposits, String(depositId || ''));
  assert(dep, 'Deposit not found');
  assert(dep.status === 'Pending', 'This deposit is already reconciled');
  const ids = parseIds(dep.txn_ids);
  const codTransactions = [];
  const shipIds = [];
  for (const id of ids) {
    const t = await getRowOrNull(db, T.codTxns, id);
    if (!t) continue;
    shipIds.push(t.shipment_id);
    codTransactions.push(toTxn(await updateRow(db, T.codTxns, id, { status: 'Reconciled' })));
  }
  const depRow = await updateRow(db, T.deposits, dep.$id, { status: 'Reconciled' });
  return { deposit: toDeposit(depRow), codTransactions, shipments: await setCodStatus(ctx, shipIds, 'Reconciled') };
}

// ---------------------------------------------------------------- payouts
/** merchantId: a customer account, or the walk-in key of a Retail sender. */
export async function createPayout(ctx, me, { merchantId, returns = 0 }) {
  const { db } = ctx;
  const walkIn = isWalkInKey(merchantId);
  const cust = walkIn ? null : await getRowOrNull(db, T.customers, String(merchantId || ''));
  assert(walkIn || cust, 'Customer account not found');
  const payee = walkIn ? String(merchantId) : cust.$id;
  if (!(isFinance(me) || (me.role === 'merchant' && cust?.profile_id === me.id))) throw new ApiError('You cannot create this payout.', 403);
  // Reconciled COD that is not already in an open payout.
  const txns = (await listAll(db, T.codTxns, [Query.equal('merchant_id', payee), Query.equal('status', 'Reconciled')])).filter((t) => !t.payout_id);
  if (!txns.length) return { payout: null };
  const ships = {};
  for (const t of txns) ships[t.shipment_id] = await loadShipment(ctx, t.shipment_id).catch(() => null);
  const gross = Math.round(sum(txns, (t) => toPKR(t.amount, t.currency)));
  const shipping = Math.round(sum(txns, (t) => { const x = ships[t.shipment_id]; return x ? toPKR(x.charges.total - x.charges.codFee, x.currency) : 0; }));
  const codFee = Math.round(sum(txns, (t) => { const x = ships[t.shipment_id]; return x ? toPKR(x.charges.codFee, x.currency) : 0; }));
  const ret = Math.max(Number(returns) || 0, 0);
  // Sales tax and withholding tax (set on the account, or on the booking for Retail) are taken from the COD collected on COD services (not truck or cargo loads).
  const taxes = txns.map((t) => {
    const x = ships[t.shipment_id];
    if (walkIn) return codTaxes(x?.plan, toPKR(t.amount, t.currency), x?.charges?.codSalesPct, x?.charges?.codWhtPct);
    return codTaxes(x?.plan, toPKR(t.amount, t.currency), x?.charges?.salesTaxOnCod ? cust?.sales_tax_pct : 0, cust?.wht_pct);
  });
  const salesTax = sum(taxes, (t) => t.sales);
  const wht = sum(taxes, (t) => t.wht);
  const po = {
    batch: `BATCH-${nowISO().slice(2, 10).replace(/-/g, '')}`, merchant_id: payee, txn_ids: JSON.stringify(txns.map((t) => t.$id)), shipments: txns.length,
    gross, shipping, cod_fee: codFee, returns: ret, sales_tax: salesTax, wht, net: gross - shipping - codFee - ret - salesTax - wht, status: 'Pending', paid_at: null, reference: null,
  };
  const row = await createRow(db, T.payouts, po, await moneyPerms(db, { merchantId: cust?.$id, branchId: cust ? cust.branch_id : ships[txns[0].shipment_id]?.originBranchId }), ID.unique());
  const codTransactions = [];
  for (const t of txns) codTransactions.push(toTxn(await updateRow(db, T.codTxns, t.$id, { payout_id: row.$id })));
  return { payout: toPayout(row), codTransactions };
}

/** Approve or reject. A rejected payout frees its COD for the next batch. */
export async function setPayoutStatus(ctx, me, { id, status }) {
  if (!isFinance(me)) throw new ApiError('Only an accountant or the Super Admin can do this.', 403);
  assert(['Approved', 'Rejected'].includes(status), 'Choose approve or reject');
  const { db } = ctx;
  const po = await getRowOrNull(db, T.payouts, String(id || ''));
  assert(po, 'Payout not found');
  assert(!['Paid', 'Rejected'].includes(po.status), `This payout is already ${po.status.toLowerCase()}`);
  const codTransactions = [];
  if (status === 'Rejected') {
    for (const tid of parseIds(po.txn_ids)) codTransactions.push(toTxn(await updateRow(db, T.codTxns, tid, { payout_id: null })));
  }
  return { payout: toPayout(await updateRow(db, T.payouts, po.$id, { status })), codTransactions };
}

export async function markPayoutPaid(ctx, me, { id, reference }) {
  if (!isFinance(me)) throw new ApiError('Only an accountant or the Super Admin can do this.', 403);
  const { db } = ctx;
  const po = await getRowOrNull(db, T.payouts, String(id || ''));
  assert(po, 'Payout not found');
  assert(po.status !== 'Paid', 'This payout is already paid');
  assert(po.status !== 'Rejected', 'A rejected payout cannot be paid');
  const ref = String(reference || '').trim().slice(0, 100);
  assert(ref, 'Enter the payment reference');
  const codTransactions = [];
  const shipIds = [];
  for (const tid of parseIds(po.txn_ids)) {
    const t = await getRowOrNull(db, T.codTxns, tid);
    if (!t) continue;
    shipIds.push(t.shipment_id);
    codTransactions.push(toTxn(await updateRow(db, T.codTxns, tid, { status: 'Paid' })));
  }
  const row = await updateRow(db, T.payouts, po.$id, { status: 'Paid', paid_at: nowISO(), reference: ref });
  return { payout: toPayout(row), codTransactions, shipments: await setCodStatus(ctx, shipIds, 'Paid') };
}
