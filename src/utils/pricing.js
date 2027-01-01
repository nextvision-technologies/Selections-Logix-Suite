// Pricing engine shared by the booking form, bulk import and seed data.
// Everything is computed in PKR and converted to the shipment currency at the end.
import { CITY_MAP } from '../data/geo.js';
import { FX } from './format.js';

export const SERVICES = [
  { value: 'same-day', label: 'Same Day', days: 1 },
  { value: 'next-day', label: 'Next Day', days: 2 },
  { value: 'economy', label: 'Standard', days: 4 },
  { value: 'international', label: 'International', days: 7 },
];
export const serviceLabel = (v) => SERVICES.find((s) => s.value === v)?.label || v;

export const PACKAGING = [
  { value: 'none', label: 'Own packaging', fee: 0 },
  { value: 'flyer', label: 'Flyer', fee: 40 },
  { value: 'box-s', label: 'Small box', fee: 120 },
  { value: 'box-l', label: 'Large box', fee: 280 },
  { value: 'fragile', label: 'Fragile wrap', fee: 350 },
];

// What is inside the parcel. Rules in the booking form read these flags.
export const PRODUCT_TYPES = [
  { value: 'parcel', label: 'General Parcel', hint: 'Everyday goods with no special handling' },
  { value: 'document', label: 'Documents', hint: 'Papers, cheques, certificates in an envelope', document: true },
  { value: 'clothing', label: 'Clothing & Textile', hint: 'Garments, fabric, shoes' },
  { value: 'electronics', label: 'Electronics', hint: 'Phones, laptops, accessories. Insurance recommended', insure: true },
  { value: 'fragile', label: 'Fragile', hint: 'Glass, ceramics, decor. Fragile wrap recommended', fragile: true },
  { value: 'cosmetics', label: 'Cosmetics & Beauty', hint: 'Creams, perfumes, makeup' },
  { value: 'food', label: 'Food / Perishable', hint: 'Same Day or Next Day only', perishable: true },
  { value: 'liquid', label: 'Liquids', hint: 'Sealed containers only. Not allowed cross-border', liquid: true },
  { value: 'valuables', label: 'Valuables', hint: 'Jewellery, watches. Insurance is mandatory', insure: true, mustInsure: true },
  { value: 'other', label: 'Other', hint: 'Describe the goods in the product name' },
];
export const productTypeLabel = (v) => PRODUCT_TYPES.find((p) => p.value === v)?.label || v || '-';

export const UNITS = ['Pcs', 'Box', 'Pack', 'Pair', 'Set', 'Dozen', 'Kg', 'Litre', 'Envelope'];

// Who pays and when. COD collects the goods amount from the receiver; To Pay collects the delivery charges.
export const PAYMENT_TYPES = [
  { value: 'prepaid', label: 'Prepaid', hint: 'Sender pays the delivery charges now. Nothing is collected at the door.' },
  { value: 'cod', label: 'Cash on Delivery', hint: 'Rider collects the goods amount from the receiver and it is remitted to the sender.' },
  { value: 'topay', label: 'To Pay', hint: 'Receiver pays the delivery charges to the rider at the door.' },
];
export const paymentTypeLabel = (v) => PAYMENT_TYPES.find((p) => p.value === v)?.label || 'Prepaid';

export const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash', hint: 'Paid at the counter' },
  { value: 'online', label: 'Online', hint: 'JazzCash, Easypaisa, bank or card' },
  { value: 'credit', label: 'Credit (Account)', hint: 'Added to the merchant monthly invoice' },
  { value: 'cod-deduct', label: 'Deduct from COD', hint: 'Charges are taken out of the COD remittance' },
  { value: 'foc', label: 'FOC (Free of Cost)', hint: 'Nobody pays: every charge is waived' },
];
/** A Free of Cost booking: every charge is zero, and `waived` keeps what it would have been. */
export const freeOfCost = (q) => ({ ...q, base: 0, weight: 0, fuel: 0, remote: 0, codFee: 0, insurance: 0, packaging: 0, extra: 0, extraLines: [], tax: 0, taxLines: [], total: 0, waived: q.total, pieceRates: q.pieceRates?.map((p) => ({ ...p, freight: 0 })) });
export const paymentMethodLabel = (v) => PAYMENT_METHODS.find((p) => p.value === v)?.label || v;
// Payment types allowed on a customer account. Create Shipment offers only these and fills in
// the parcel's payment type and how the charges are paid.
export const PAYMENT_TERMS = [
  { value: 'cod', label: 'COD', hint: 'Rider collects the goods amount from the receiver. Delivery charges are deducted from the COD.', paymentType: 'cod', method: 'cod-deduct' },
  // Shown as Cash; saved as 'debit' because existing customer accounts and bookings use that value.
  { value: 'debit', label: 'Cash', hint: 'Sender pays the delivery charges at booking.', paymentType: 'prepaid', methods: ['cash', 'online'] },
  { value: 'topay', label: 'To-Pay', hint: 'Receiver pays the delivery charges to the rider at the door.', paymentType: 'topay' },
  { value: 'credit', label: 'Credit', hint: 'Charges are billed to the account on the monthly invoice (uses the credit limit).', paymentType: 'prepaid', method: 'credit' },
];
export const paymentTerm = (v) => PAYMENT_TERMS.find((t) => t.value === v);
export const paymentTermLabel = (v) => paymentTerm(v)?.label || v;
/** Customers saved before payment types existed: take them from the old plan rules. */
export const paymentTermsFor = (c) => {
  if (c?.payment_types?.length) return c.payment_types;
  const plans = (c?.shipping_plans || []).map((x) => (x === 'shipment' ? 'ftl' : x));
  const out = [];
  if (plans.includes('cod')) out.push('cod');
  if (plans.includes('corporate')) out.push('credit');
  if (plans.some((x) => ['ftl', 'cargo'].includes(x)) || !out.length) out.push('debit');
  return out;
};

// Shipping plans are set on the customer account. They decide the service (Full Truck Load and
// Cargo go by road, Standard) and the weight limits; payment comes from the payment types above.
export const SHIPPING_PLANS = [
  { value: 'cod', label: 'COD', hint: 'Cash-on-delivery parcels for online sellers.' },
  { value: 'ftl', label: 'Full Truck Load', hint: 'A whole truck booked for one load, sent by road (Standard).', service: 'economy', heavy: true, flatRate: true },
  { value: 'cargo', label: 'Cargo', hint: 'Heavy or bulk goods sent Standard (ground).', service: 'economy', heavy: true },
];
// Customers saved before the rename carry 'shipment'; it now means Full Truck Load.
// The Corporate plan was removed; older accounts that had it simply drop it.
export const normalizePlan = (v) => (v === 'shipment' ? 'ftl' : v);
export const normalizePlans = (list) => [...new Set((list || []).map(normalizePlan))].filter((v) => v !== 'corporate');
export const shippingPlan = (v) => SHIPPING_PLANS.find((p) => p.value === normalizePlan(v));
export const shippingPlanLabel = (v) => shippingPlan(v)?.label || v;

export const ONLINE_CHANNELS = ['JazzCash', 'Easypaisa', 'Bank Transfer', 'Card / POS'];

export const DEFAULT_RATE_CARD = {
  // first 0.5 kg per zone, per service
  zones: [
    { id: 'A', name: 'Zone A - Same city', sameDay: 250, nextDay: 180, economy: 140, international: 0 },
    { id: 'B', name: 'Zone B - Same region', sameDay: 420, nextDay: 260, economy: 200, international: 0 },
    { id: 'C', name: 'Zone C - Nationwide', sameDay: 650, nextDay: 340, economy: 260, international: 0 },
    { id: 'X', name: 'Zone X - Cross-border', sameDay: 0, nextDay: 0, economy: 0, international: 3200 },
  ],
  slabs: [
    { id: 'S1', upTo: 1, perKg: 110 },
    { id: 'S2', upTo: 5, perKg: 90 },
    { id: 'S3', upTo: 20, perKg: 70 },
    { id: 'S4', upTo: 9999, perKg: 55 },
  ],
  codFeeType: 'percent', // percent | flat
  codFeeValue: 1.5,
  codFeeMin: 30,
  fuelPct: 8,
  remoteCharge: 150,
  insurancePct: 1,
  taxPct: 16,
  // Retail COD: starting values for the two COD taxes on a booking.
  codSalesPct: 2,
  codWhtPct: 2,
  markupPct: 0,
  costPct: 68, // internal cost as a share of freight, used for profit reporting
  // Overrides for a destination city or province / state. Blank fields fall back to the card.
  // { id, scope: 'city' | 'region', value, sameDay, nextDay, economy, international, fuelPct, taxPct, remoteCharge, active }
  areaRates: [],
};

const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

/** Active rules for the destination: its city rule and its province / state rule (either may be null). */
export function areaRulesFor(card, destCity) {
  const rules = (card?.areaRates || []).filter((r) => r.active !== false);
  const city = CITY_MAP[destCity];
  return {
    city: rules.find((r) => r.scope === 'city' && r.value === destCity) || null,
    region: (city && rules.find((r) => r.scope === 'region' && r.value === city.region)) || null,
  };
}

const ZONE_KEY = { 'same-day': 'sameDay', 'next-day': 'nextDay', economy: 'economy', international: 'international' };

export function resolveZone(originCity, destCity) {
  const a = CITY_MAP[originCity];
  const b = CITY_MAP[destCity];
  if (!a || !b) return 'C';
  if (a.country !== b.country) return 'X';
  if (a.name === b.name) return 'A';
  return a.region === b.region ? 'B' : 'C';
}

export const volumetricWeight = (l, w, h) => ((Number(l) || 0) * (Number(w) || 0) * (Number(h) || 0)) / 5000;

export const chargeableWeight = ({ weight, length, width, height }) =>
  Math.max(Number(weight) || 0, volumetricWeight(length, width, height), 0.5);

/** Cost of weight above the first 0.5 kg, walked slab by slab. */
function slabCharge(weight, slabs) {
  let remaining = weight - 0.5;
  let from = 0.5;
  let total = 0;
  for (const slab of [...slabs].sort((a, b) => a.upTo - b.upTo)) {
    if (remaining <= 0) break;
    const span = Math.min(remaining, slab.upTo - from);
    if (span > 0) {
      total += span * slab.perKg;
      remaining -= span;
      from = slab.upTo;
    }
  }
  return total;
}

/**
 * Live quote. `input` amounts for cod/declaredValue are in `currency`.
 * Returns the breakdown in `currency`, rounded to 2 dp (whole rupees for PKR).
 */
/**
 * A custom plan's prices for one shipping plan: { region: { sameDay, nextDay, economy, international } }.
 * Prices are kept per plan ({ cod: {...}, ftl: {...} }). A plan without prices has none: it never borrows another
 * plan's. Only a booking with no plan at all uses the first one.
 * An older flat { region: {...} } map applies to every plan.
 */
export function customRatesFor(rates, plan) {
  if (!rates || typeof rates !== 'object') return null;
  const plans = SHIPPING_PLANS.map((p) => p.value);
  const keys = Object.keys(rates);
  if (!keys.some((k) => plans.includes(k))) return rates;
  return (plan ? rates[plan] : rates[keys.find((k) => plans.includes(k))]) || null;
}

// Custom weight-slab card (the paper rate card): price by weight for each delivery zone.
//   { slabs: [{ upTo: 0.5, city: 100, province: 150, other: 200 }, ...], extra: { step: 0.5, city: 50, province: 70, other: 90 } }
// city = within the same city (zone A), province = same province (B), other = another province (C).
export const SLAB_ZONES = [
  ['city', 'A', 'Within city'],
  ['province', 'B', 'Same province'],
  ['other', 'C', 'Other province'],
];
export const DEFAULT_SLAB_WEIGHTS = [0.5, 1, 1.5, 2];
/** The company's standard weight-slab card (PKR). A new custom card starts with these prices. */
export const DEFAULT_SLAB_CARD = {
  slabs: [
    { upTo: 0.5, city: 100, province: 150, other: 200 },
    { upTo: 1, city: 150, province: 200, other: 250 },
    { upTo: 1.5, city: 250, province: 300, other: 350 },
    { upTo: 2, city: 350, province: 400, other: 450 },
  ],
  extra: { step: 0.5, city: 50, province: 70, other: 90 },
};
export const isSlabCard = (r) => Boolean(r && typeof r === 'object' && Array.isArray(r.slabs));
// A flat card (Full Truck Load) has one price per lane whatever the weight: a single row up to this weight.
export const FLAT_UP_TO = 100000;
export const isFlatPlan = (plan) => Boolean(SHIPPING_PLANS.find((p) => p.value === plan)?.flatRate);

/**
 * Freight from a slab card for one lane and weight, or null when the card has no price for it.
 * A card may also have destination columns ({ scope: 'region' | 'city', value }) whose prices sit in each
 * row's `cols` (same order). The destination city's column wins, then its province's column, then the zone
 * column (within city / same province / other province), box by box: an empty box uses the next one in that order.
 * Returns { base, extra, upTo, column }: base = the slab price, extra = weight above the heaviest slab.
 */
export function slabPrice(rates, zoneId, weight, destCity) {
  if (!isSlabCard(rates)) return null;
  const zoneKey = SLAB_ZONES.find(([, z]) => z === zoneId)?.[0];
  if (!zoneKey) return null;
  const dest = CITY_MAP[destCity];
  const columns = Array.isArray(rates.columns) ? rates.columns : [];
  const cityAt = dest ? columns.findIndex((c) => c?.scope === 'city' && c.value === dest.name) : -1;
  const regionAt = dest ? columns.findIndex((c) => c?.scope === 'region' && c.value === dest.region) : -1;
  // Each box: its city column, else its province column, else the zone column (an empty box falls through).
  const pick = (r) => {
    const c = cityAt >= 0 ? num(r?.cols?.[cityAt]) : null;
    if (c != null) return [c, columns[cityAt].value];
    const g = regionAt >= 0 ? num(r?.cols?.[regionAt]) : null;
    if (g != null) return [g, columns[regionAt].value];
    const z = num(r?.[zoneKey]);
    return z != null ? [z, null] : null;
  };
  const slabs = rates.slabs.filter((s) => pick(s) && Number(s.upTo) > 0).sort((x, y) => x.upTo - y.upTo);
  if (!slabs.length) return null;
  const fit = slabs.find((s) => weight <= Number(s.upTo) + 1e-9);
  if (fit) { const [base, column] = pick(fit); return { base, extra: 0, upTo: Number(fit.upTo), column }; }
  const last = slabs[slabs.length - 1];
  const per = pick(rates.extra);
  if (!per) return null;
  const step = Number(rates.extra?.step) > 0 ? Number(rates.extra.step) : 0.5;
  const steps = Math.ceil((weight - Number(last.upTo)) / step - 1e-9);
  const [base, column] = pick(last);
  return { base, extra: steps * per[0], upTo: Number(last.upTo), column };
}

/** A COD service: COD is collected on a normal parcel. Full Truck Load and Cargo are not COD services. */
export const isCodService = (plan, cod) => Number(cod) > 0 && !shippingPlan(plan)?.heavy;

/**
 * Sales tax and withholding tax: a % of the COD collected, taken at payout. Never on the delivery charges.
 * Corporate: the % on the customer account. Retail: the % entered on the booking (the rate card fills them in).
 */
export const codTaxes = (plan, cod, salesPct, whtPct) => {
  const base = isCodService(plan, cod) ? Number(cod) : 0;
  const of = (pct) => Math.round((base * (Number(pct) || 0)) / 100);
  return { sales: of(salesPct), wht: of(whtPct) };
};

/** A customer's own taxes, saved as JSON text: [{ name, pct }]. */
export const customTaxesOf = (json) => {
  try { const list = Array.isArray(json) ? json : JSON.parse(json || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
};
/**
 * Taxes a customer account pays on delivery. Empty or 0 is left out.
 * The taxes the staff named come first (a % of the freight); GST is last, a % of everything above it.
 */
export const extraTaxes = (gstPct, customTaxes) => [
  ...customTaxesOf(customTaxes).map((t) => ({ name: String(t?.name || '').trim() || 'Custom tax', pct: Number(t?.pct) || 0 })),
  { name: 'GST', pct: Number(gstPct) || 0, onTotal: true },
].filter((t) => t.pct > 0);

/** The tax lines to show, with the total they are taken on just above a tax on the total (GST): [{ label, amount, total? }]. */
export const taxLinesShown = (q) => q.taxLines.flatMap((t) => [
  ...(t.onTotal && t.amount ? [{ label: `Total before ${t.name === 'Tax' ? 'tax' : t.name}`, amount: Math.round((q.total - t.amount) * 100) / 100, total: true }] : []),
  { label: `${t.name} (${t.pct}%)`, amount: t.amount },
]);

/**
 * Retail custom plan: the manager's own prices and taxes for one booking, as quote() options.
 * plan: { freight, fuelPct, remote, codFee, taxPct, taxes: [{ name, pct }], amounts: [{ name, amount }] }; a missing value keeps the rate card's.
 */
export const planOverride = (plan) => (plan ? {
  manual: true, freight: plan.freight, fuelPct: plan.fuelPct, remote: plan.remote, codFee: plan.codFee, taxPct: plan.taxPct,
  extraTaxes: plan.taxes || [], extraAmounts: plan.amounts || [],
} : null);

export function quote(input, card = DEFAULT_RATE_CARD, override = null) {
  const {
    originCity, destCity, service = 'next-day', weight = 0.5, length, width, height,
    cod = 0, declaredValue = 0, insurance = false, packaging = 'none', currency = 'PKR', parts = null,
  } = input;
  const fx = FX[currency] || 1;
  const zoneId = resolveZone(originCity, destCity);
  const zone = card.zones.find((z) => z.id === zoneId) || card.zones[2];
  // A cross-border lane always prices at the international rate, whatever service was picked.
  const effectiveService = zoneId === 'X' ? 'international' : service === 'international' ? 'economy' : service;
  // Several pieces: each one is priced on its own weight and size, and the freight is their sum.
  // Remote, packaging, COD fee and insurance are charged once per booking.
  const pieces = (parts?.length > 1 ? parts : [{ weight, length, width, height }]).map(chargeableWeight);
  const chargeable = pieces.reduce((a, b) => a + b, 0);

  const discount = 1 - (Number(override?.discountPct) || 0) / 100;
  const markup = 1 + (Number(card.markupPct) || 0) / 100;
  // A city / province rule replaces any value it sets; blank values keep the card's.
  // Each value: city rule, else province / state rule, else the card. Cross-border ignores area rules.
  const area = zoneId === 'X' ? { city: null, region: null } : areaRulesFor(card, destCity);
  const pick = (key) => num(area.city?.[key]) ?? num(area.region?.[key]);
  const rule = area.city || area.region;
  const baseRate = pick(ZONE_KEY[effectiveService]) ?? (Number(zone[ZONE_KEY[effectiveService]]) || 0);
  // The customer's own fuel surcharge (account terms) comes first, then area rules, then the card.
  const cardFuelPct = pick('fuelPct') ?? (Number(card.fuelPct) || 0);
  // `account`: booked on a customer account. Those pay only what is set on the account: their own prices, fuel surcharge
  // and taxes (GST, custom). Never the Retail rate card's freight, fuel, remote area or COD fee.
  const account = Boolean(override?.account);
  const fuelPct = num(override?.fuelPct) ?? (account ? 0 : cardFuelPct);
  const taxPct = account ? 0 : num(override?.taxPct) ?? pick('taxPct') ?? (Number(card.taxPct) || 0);
  // A customer on a custom plan has their own first-0.5 kg price per destination region and service.
  // It is the agreed price, so the discount and markup do not apply to it.
  const planRates = customRatesFor(override?.customRates, input.plan);
  // Weight-slab card: one price per weight and zone (any domestic service). Cross-border uses the card.
  const slabs = pieces.map((kg) => (zoneId === 'X' ? null : slabPrice(planRates, zoneId, kg, destCity)));
  const slab = slabs[0];
  const customRate = slab ? null : num(isSlabCard(planRates) ? null : planRates?.[CITY_MAP[destCity]?.region]?.[ZONE_KEY[effectiveService]]);
  // No price of their own for this plan, route or weight: no price at all (noRate), and the booking is refused.
  const noRate = account && zoneId !== 'X' && customRate == null && slabs.some((x) => !x);
  const freight = pieces.map((kg, i) => (noRate ? { base: 0, extra: 0 } : {
    base: slabs[i] ? slabs[i].base : customRate ?? baseRate * discount * markup,
    extra: slabs[i] ? slabs[i].extra : slabCharge(kg, card.slabs) * discount * markup,
  }));
  const cardBase = freight.reduce((a, f) => a + f.base, 0);
  const cardExtra = freight.reduce((a, f) => a + f.extra, 0);
  // Retail custom rate: the freight the staff typed (in the booking's currency) replaces the card's freight for the
  // whole booking. Fuel and tax follow it; several pieces share it in proportion to their card price.
  const typed = num(override?.freight);
  const manual = typed > 0 ? typed * fx : null;
  const share = manual == null ? 1 : manual / (cardBase + cardExtra || 1);
  const base = manual ?? cardBase;
  const weightCharge = manual == null ? cardExtra : 0;
  const fuel = ((base + weightCharge) * fuelPct) / 100;
  const cardRemote = pick('remoteCharge') ?? (CITY_MAP[destCity]?.remote ? Number(card.remoteCharge) || 0 : 0);

  const ownRemote = num(override?.remote);
  const remote = account ? 0 : ownRemote == null ? cardRemote : ownRemote * fx;

  const codPKR = (Number(cod) || 0) * fx;
  const codFeeValue = override?.codFeePct != null && override?.codFeePct !== '' ? Number(override.codFeePct) : Number(card.codFeeValue);
  let codFee = 0;
  if (codPKR > 0 && !account) {
    codFee = card.codFeeType === 'flat' ? codFeeValue : Math.max((codPKR * codFeeValue) / 100, Number(card.codFeeMin) || 0);
    const ownFee = num(override?.codFee);
    if (ownFee != null) codFee = ownFee * fx;
  }

  const insuranceFee = insurance ? ((Number(declaredValue) || 0) * fx * (Number(card.insurancePct) || 0)) / 100 : 0;
  const packagingFee = PACKAGING.find((p) => p.value === packaging)?.fee || 0;
  // Retail: amounts the staff added to this booking, e.g. { name: 'Loading', amount: 50 }, in the booking's currency.
  const extraLines = account ? [] : (override?.extraAmounts || []).filter((x) => Number(x?.amount) > 0)
    .map((x) => ({ name: String(x.name || '').trim() || 'Extra amount', amount: Math.round(Number(x.amount) * (currency === 'PKR' ? 1 : 100)) / (currency === 'PKR' ? 1 : 100) }));
  const extra = extraLines.reduce((a, x) => a + x.amount, 0);
  const subtotal = base + weightCharge + fuel + remote + codFee + insuranceFee + packagingFee + extra * fx;
  // What the parcel costs us does not change with a custom plan.
  const costFuelPct = override?.manual || (account && num(override.fuelPct) == null) ? cardFuelPct : fuelPct;
  const cost = (((cardBase + cardExtra) * (1 + costFuelPct / 100) + cardRemote) * (Number(card.costPct) || 68)) / 100;

  const out = (n) => (currency === 'PKR' ? Math.round(n) : Math.round((n / fx) * 100) / 100);
  // Customer accounts: named taxes are a % of the freight (like fuel), then GST is a % of the total so far, as shown line by line.
  // Retail: taxes added on the booking are a % of the freight too; the rate card tax comes last, a % of everything above it. `tax` is the sum of every tax.
  const shown = [base, weightCharge, fuel, remote, codFee, insuranceFee, packagingFee].reduce((a, n) => a + out(n), 0);
  const taxLines = [];
  let added = 0; // Retail: the extra taxes, in PKR
  if (account) {
    for (const { name, pct, onTotal } of override.extraTaxes || []) {
      const on = onTotal ? shown + taxLines.reduce((a, t) => a + t.amount, 0) : out(base + weightCharge);
      const amount = (on * pct) / 100;
      taxLines.push({ name, pct, ...(onTotal ? { onTotal } : {}), amount: currency === 'PKR' ? Math.round(amount) : Math.round(amount * 100) / 100 });
    }
  } else {
    for (const t of override?.extraTaxes || []) {
      const pct = Number(t?.pct) || 0;
      if (pct > 0) taxLines.push({ name: String(t.name || '').trim() || 'Extra tax', pct, amount: out(((base + weightCharge) * pct) / 100) });
    }
    added = taxLines.reduce((a, t) => a + t.amount, 0) * fx;
    taxLines.push({ name: 'Tax', pct: taxPct, onTotal: true, amount: out(((subtotal + added) * taxPct) / 100) });
  }
  const tax = taxLines.reduce((a, t) => a + t.amount, 0);
  const total = account ? subtotal + tax * fx : (subtotal + added) + ((subtotal + added) * taxPct) / 100;
  const lines = {
    base: out(base), weight: out(weightCharge), fuel: out(fuel), remote: out(remote),
    codFee: out(codFee), insurance: out(insuranceFee), packaging: out(packagingFee), extra, tax: currency === 'PKR' ? tax : Math.round(tax * 100) / 100,
  };
  // Total is the sum of the rounded parts so the breakdown always adds up on screen.
  const totalRounded = Object.values(lines).reduce((a, b) => a + b, 0);
  return {
    ...lines,
    total: currency === 'PKR' ? totalRounded : Math.round(totalRounded * 100) / 100,
    cost: out(cost),
    zone: zoneId,
    fuelPct,
    taxPct,
    taxLines,
    extraLines,
    noRate,
    areaRule: rule ? { scope: rule.scope, value: rule.value } : null,
    customRate: customRate != null || Boolean(slab) || manual != null,
    cardFreight: manual == null ? null : out(cardBase + cardExtra), // custom rate only: what the rate card would charge
    slabUpTo: slab ? slab.upTo : null,
    slabColumn: slab ? slab.column : null,
    flatRate: Boolean(slab && slab.upTo >= FLAT_UP_TO),
    chargeableWeight: Math.round(chargeable * 100) / 100,
    pieceRates: freight.map((f, i) => ({ chargeableWeight: Math.round(pieces[i] * 100) / 100, freight: out((f.base + f.extra) * share) })),
    effectiveService,
    rawTotal: total,
  };
}
