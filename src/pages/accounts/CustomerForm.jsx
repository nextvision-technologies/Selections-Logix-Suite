// Customer account onboarding form (create and edit). Sections follow the paper form:
// account and owner details, multiple pickup addresses each with its return address,
// points of contact, bank accounts (bank, title, IBAN; several allowed), KYC documents and cheque (10 MB each),
// commercial terms, and an optional portal login for the merchant.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import clsx from 'clsx';
import { AlertTriangle, ArrowRight, Calculator, ChevronLeft, ChevronRight, Copy, Download, Eye, EyeOff, FileText, History, KeyRound, Loader2, Plus, Save, Sparkles, Trash2, X } from 'lucide-react';
import { Card, FileDropzone, PageHeader, PageSkeleton, Stepper } from '../../components/ui/index.jsx';
import { FieldError } from '../../components/forms/EntityForm.jsx';
import { RecordNotFound } from '../../components/layout/Fallbacks.jsx';
import { useAuth } from '../../store/authStore.js';
import { confirm, toast } from '../../store/uiStore.js';
import { CITY_MAP } from '../../data/geo.js';
import CityOptions from '../../components/CityOptions.jsx';
import ServerErrorBox from '../../components/ServerErrorBox.jsx';
import { useData } from '../../store/dataStore.js';
import { formatCnic, fmtCurrency, fmtDate } from '../../utils/format.js';
import { syncFromDb } from '../../hooks/useDbSync.js';
import { prepareDocuments } from '../../utils/pdfCompress.js';
import { useFormDraft } from '../../hooks/useFormDraft.js';
import {
  DEFAULT_SLAB_CARD, FLAT_UP_TO, PAYMENT_TERMS, isFlatPlan, SERVICES, SLAB_ZONES, isSlabCard, normalizePlans, paymentTermsFor, quote, SHIPPING_PLANS,
} from '../../utils/pricing.js';
import {
  BUSINESS_NAME_MESSAGE, IBAN_MESSAGE, NTN_MESSAGE, PASSWORD_MESSAGE, cleanNtnInput, cleanPhoneInput, isBusinessName, isEmail, isIban, isNtn,
  isStrongPassword, normalizeIban, phoneInputProps, zCnicOptional, zEmailOptional, zPersonName, zPersonNameOptional, zPhone, zPhoneOptional,
} from '../../utils/validation.js';
import {
  DOC_TYPES, RATE_CARDS, createUser, deleteCustomerDoc, docDownloadUrl, findProfileByEmail, getCustomer, listBanks, listBranches,
  saveCustomer, uploadCustomerDoc, validateDoc,
} from '../../lib/api.js';

const req = (label, max = 200) => z.string().trim().min(1, `${label} is required`).max(max, `${label} must be at most ${max} characters`);
const opt = (label, max = 200) => z.string().trim().max(max, `${label} must be at most ${max} characters`);
const address = (label) => req(label, 250).refine((v) => v.length >= 5, `${label} is too short`);
const priceStr = z.string().trim().refine((v) => v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0), 'Enter a price of 0 or more, or leave it empty');
const MAX_SLABS = 12;
const MAX_DEST_COLUMNS = 16;
/** A new weight-slab card, filled with the company's standard slab prices (edit them per customer). */
const blankSlabCard = (plan) => {
  // Full Truck Load is priced per truck: one empty price row for any weight.
  if (isFlatPlan(plan)) return { flat: true, columns: [], slabs: [{ upTo: String(FLAT_UP_TO), city: '', province: '', other: '', cols: [] }], extra: { step: '0.5', city: '', province: '', other: '', cols: [] } };
  const str = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)]));
  return { slabs: DEFAULT_SLAB_CARD.slabs.map(str), extra: str(DEFAULT_SLAB_CARD.extra) };
};

const pickupSchema = z.object({
  id: z.string().optional(),
  label: opt('Label', 40),
  address: address('Pickup address'),
  city: req('City'),
  contact_name: zPersonNameOptional(),
  phone: zPhoneOptional(),
  return_same_as_pickup: z.boolean(),
  return_address: opt('Return address', 250),
  return_city: z.string().trim(),
  return_phone: zPhoneOptional(),
}).superRefine((p, ctx) => {
  if (p.return_same_as_pickup) return;
  if (p.return_address.length < 5) ctx.addIssue({ code: 'custom', path: ['return_address'], message: 'Return address is required' });
  if (!p.return_city) ctx.addIssue({ code: 'custom', path: ['return_city'], message: 'Return city is required' });
});

// A POC row left completely empty is ignored rather than reported as missing.
const blankRow = (c) => !c || ['name', 'designation', 'phone', 'email'].every((k) => !String(c[k] ?? '').trim());
const filledContact = z.object({
  name: zPersonName('POC name'),
  designation: opt('Designation', 60),
  phone: zPhone('POC phone'),
  email: zEmailOptional(),
});
const contactSchema = z.object({ name: z.string(), designation: z.string(), phone: z.string(), email: z.string() }).superRefine((c, ctx) => {
  if (blankRow(c)) return;
  const res = filledContact.safeParse(c);
  if (!res.success) res.error.issues.forEach((i) => ctx.addIssue(i));
});

const MAX_BANKS = 5;
const blankBank = (b) => !b || ['bank_name', 'account_title', 'iban'].every((k) => !String(b[k] ?? '').trim());
const bankSchema = z.object({ bank_name: z.string(), account_title: z.string(), iban: z.string() }).superRefine((b, ctx) => {
  if (blankBank(b)) return;
  const iban = normalizeIban(b.iban);
  if (!b.bank_name) ctx.addIssue({ code: 'custom', path: ['bank_name'], message: 'Choose the bank' });
  if (!b.account_title.trim()) ctx.addIssue({ code: 'custom', path: ['account_title'], message: 'Account title is required' });
  else if (!isBusinessName(b.account_title)) ctx.addIssue({ code: 'custom', path: ['account_title'], message: 'Use letters and numbers only (2-100 characters)' });
  if (!iban) ctx.addIssue({ code: 'custom', path: ['iban'], message: 'IBAN is required' });
  else if (!isIban(iban)) ctx.addIssue({ code: 'custom', path: ['iban'], message: IBAN_MESSAGE });
});

const pctField = (label) => z.string().trim().refine((v) => v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100), `${label} must be a number from 0 to 100, or empty`);

const schema = z.object({
  business_name: req('Business name', 120).refine(isBusinessName, BUSINESS_NAME_MESSAGE),
  shipping_plans: z.array(z.string()).min(1, 'Choose at least one shipping plan'),
  payment_types: z.array(z.string()).min(1, 'Choose at least one payment type'),
  owner_name: zPersonName('Owner name'),
  cnic: zCnicOptional(),
  // Says what was typed and what is needed, not only that it is wrong.
  ntn: z.string().trim().superRefine((v, ctx) => {
    if (!v || isNtn(v)) return;
    const d = v.replace(/\D/g, '').length;
    ctx.addIssue({ code: 'custom', message: `You typed ${d} digit${d === 1 ? '' : 's'}. NTN needs 8 digits (e.g. 1234567-8) or a 13-digit CNIC. Leave it empty if the customer has no NTN.` });
  }),
  phone: zPhone('Phone'),
  email: zEmailOptional(),
  office_address: opt('Office address', 250),
  city: z.string().trim(),
  branch_id: req('Branch'),
  banks: z.array(bankSchema).max(MAX_BANKS, `At most ${MAX_BANKS} bank accounts`),
  rate_card: z.string().min(1, 'Choose how this customer is priced: pick a rate card below'),
  // Custom plan: per shipping plan, a weight-slab card (strings, so an empty box stays empty):
  // { slabs: [{ upTo, city, province, other, cols }], extra: { step, city, province, other, cols }, columns: [{ scope, value }] }.
  // `columns` are extra destinations (a province or a city) with their own prices, kept in each row's `cols`.
  custom_rates: z.preprocess(
    (v) => Object.fromEntries(Object.entries(v || {}).filter(([, card]) => isSlabCard(card))),
    z.record(z.object({
      slabs: z.array(z.object({
        upTo: z.string().trim().refine((v) => Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= FLAT_UP_TO, 'Enter the weight in kg (more than 0)'),
        city: priceStr, province: priceStr, other: priceStr, cols: z.array(priceStr).optional(),
      })).max(MAX_SLABS, `At most ${MAX_SLABS} weight slabs`),
      extra: z.object({
        step: z.string().trim().refine((v) => v === '' || (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 100), 'Enter the extra weight step in kg, e.g. 0.5'),
        city: priceStr, province: priceStr, other: priceStr, cols: z.array(priceStr).optional(),
      }),
      columns: z.array(z.object({ scope: z.enum(['region', 'city']), value: z.string() })).max(MAX_DEST_COLUMNS).optional(),
      flat: z.boolean().optional(),
    }).superRefine((card, ctx) => {
      const seen = {};
      card.slabs.forEach((s, i) => {
        const w = Number(s.upTo);
        if (seen[w] !== undefined) ctx.addIssue({ code: 'custom', path: ['slabs', i, 'upTo'], message: `${w} kg is already slab ${seen[w] + 1}` });
        else seen[w] = i;
      });
    })),
  ),
  legacy_rates: z.string().optional(),
  // Account terms. Blank fuel keeps the rate card's value.
  fuel_pct: pctField('Fuel surcharge'),
  sales_tax_pct: pctField('Sales tax'),
  wht_pct: pctField('Withholding tax'),
  discount_pct: z.coerce.number({ invalid_type_error: 'Enter a number' }).min(0, 'Min 0').max(100, 'Max 100'),
  credit_limit: z.coerce.number({ invalid_type_error: 'Enter a number' }).min(0, 'Cannot be negative').max(100000000, 'Too large'),
  status: z.string(),
  kyc_status: z.string(),
  notes: opt('Notes', 1000),
  pickups: z.array(pickupSchema).min(1, 'Add at least one pickup address'),
  contacts: z.array(contactSchema),
  create_login: z.boolean(),
  login_password: z.string(),
}).superRefine((v, ctx) => {
  // The same IBAN cannot be added twice.
  const seen = {};
  v.banks.forEach((b, i) => {
    const iban = normalizeIban(b.iban);
    if (!iban || blankBank(b)) return;
    if (seen[iban] !== undefined) ctx.addIssue({ code: 'custom', path: ['banks', i, 'iban'], message: `Same IBAN as bank account ${seen[iban] + 1}` });
    else seen[iban] = i;
  });
  if (v.create_login) {
    // The customer's email is the login email, so a login needs one.
    if (!isEmail(v.email)) ctx.addIssue({ code: 'custom', path: ['email'], message: 'Email is required to create a portal login' });
    if (!isStrongPassword(v.login_password)) ctx.addIssue({ code: 'custom', path: ['login_password'], message: PASSWORD_MESSAGE });
  }
});

const blankPickup = (city = '') => ({ label: '', address: '', city, contact_name: '', phone: '', return_same_as_pickup: true, return_address: '', return_city: '', return_phone: '' });
const blankContact = () => ({ name: '', designation: '', phone: '', email: '' });

const EMPTY = {
  business_name: '', shipping_plans: [], payment_types: [], owner_name: '', cnic: '', ntn: '', phone: '', email: '', office_address: '', city: '', branch_id: '',
  banks: [{ bank_name: '', account_title: '', iban: '' }], rate_card: '', custom_rates: {}, legacy_rates: '', fuel_pct: '', sales_tax_pct: '2', wht_pct: '', discount_pct: 0, credit_limit: 0, status: 'Active', kyc_status: 'Pending', notes: '',
  pickups: [blankPickup()], contacts: [blankContact()], create_login: false, login_password: '',
};

const s = (v) => v ?? '';
const PLAN_KEYS = SHIPPING_PLANS.map((p) => p.value);
/**
 * Saved custom prices -> form values (strings). Weight-slab cards are edited here; older region-wise
 * prices are kept as they are (legacy) and keep working until a slab card is saved for the customer.
 */
const ratesFromDb = (json) => {
  let v = {};
  try { v = typeof json === 'string' ? JSON.parse(json || '{}') : json || {}; } catch { v = {}; }
  if (Object.keys(v).length && !Object.keys(v).some((k) => PLAN_KEYS.includes(k))) v = { cod: v };
  const str = (n) => (n === undefined || n === null ? '' : String(n));
  const rates = {};
  const legacy = {};
  for (const [plan, card] of Object.entries(v)) {
    if (isSlabCard(card)) {
      const columns = (card.columns || []).map((c) => ({ scope: c.scope, value: c.value }));
      const cols = (r) => columns.map((_, i) => str(r?.cols?.[i]));
      rates[plan] = {
        ...(card.flat ? { flat: true } : {}),
        columns,
        slabs: card.slabs.map((s) => ({ upTo: str(s.upTo), city: str(s.city), province: str(s.province), other: str(s.other), cols: cols(s) })),
        extra: { step: str(card.extra?.step ?? 0.5), city: str(card.extra?.city), province: str(card.extra?.province), other: str(card.extra?.other), cols: cols(card.extra) },
      };
    } else if (card && typeof card === 'object' && Object.keys(card).length) legacy[plan] = card;
  }
  return { rates, legacy: Object.keys(legacy).length ? JSON.stringify(legacy) : '' };
};
/** How many price boxes of a slab card are filled. */
const slabFilled = (card) => [...(card?.slabs || []), card?.extra || {}]
  .reduce((n, r) => n + SLAB_ZONES.filter(([k]) => hasValue(r?.[k])).length + (r?.cols || []).filter(hasValue).length, 0);
const pctFromDb = (n) => (n === null || n === undefined ? '' : String(n));

const fromDb = (c) => ({
  ...EMPTY,
  business_name: c.business_name, shipping_plans: normalizePlans(c.shipping_plans), payment_types: paymentTermsFor(c), owner_name: c.owner_name, cnic: s(c.cnic), ntn: s(c.ntn), phone: c.phone,
  email: s(c.email), office_address: s(c.office_address), city: s(c.city), branch_id: s(c.branch_id),
  // Saved accounts; older customers only have the single bank detail on the customer row.
  banks: c.bank_accounts?.length
    ? c.bank_accounts.map((b) => ({ bank_name: s(b.bank_name), account_title: s(b.account_title), iban: s(b.iban) }))
    : [{ bank_name: s(c.bank_name), account_title: s(c.account_title), iban: s(c.iban) }],
  rate_card: c.rate_card || 'Standard', custom_rates: ratesFromDb(c.custom_rates).rates, legacy_rates: ratesFromDb(c.custom_rates).legacy,
  fuel_pct: pctFromDb(c.fuel_pct), sales_tax_pct: pctFromDb(c.sales_tax_pct), wht_pct: pctFromDb(c.wht_pct), discount_pct: Number(c.discount_pct), credit_limit: Number(c.credit_limit),
  status: c.status, kyc_status: c.kyc_status, notes: s(c.notes),
  pickups: c.pickups?.length ? c.pickups.map((p) => ({
    id: p.id, label: s(p.label), address: p.address, city: p.city, contact_name: s(p.contact_name), phone: s(p.phone),
    return_same_as_pickup: p.return_same_as_pickup, return_address: s(p.return_address), return_city: s(p.return_city), return_phone: s(p.return_phone),
  })) : [blankPickup()],
  contacts: (c.contacts || []).map((p) => ({ name: p.name, designation: s(p.designation), phone: p.phone, email: s(p.email) })),
});

const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Labelled input bound to react-hook-form. */
function Field({ label, name, register, error, required, className, type = 'text', format, children, ...rest }) {
  const id = `cf-${name.replace(/\./g, '-')}`;
  const reg = register(name);
  // `format` rewrites the typed value (e.g. CNIC dashes) before the form sees it.
  const onChange = format ? (e) => { e.target.value = format(e.target.value); return reg.onChange(e); } : reg.onChange;
  return (
    <div className={className}>
      <label htmlFor={id} className="label">{label}{required && <span className="text-danger"> *</span>}</label>
      {children ? children({ id, className: clsx('input', error && 'input-error'), ...reg }) : (
        <input id={id} type={type} className={clsx('input', error && 'input-error')} aria-invalid={!!error} {...rest} {...reg} onChange={onChange} />
      )}
      <FieldError message={error?.message} />
    </div>
  );
}

/** 12-character password with upper, lower and digits; look-alike characters (0/O, 1/l/I) are left out. */
function generatePassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789'];
  const all = sets.join('');
  const pick = (chars) => chars[crypto.getRandomValues(new Uint32Array(1))[0] % chars.length];
  const out = [...sets.map(pick), ...Array.from({ length: 9 }, () => pick(all))];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}

const STEPS = [
  {
    title: 'Business & login',
    desc: 'Who the customer is, the branch that serves them and the login they use to book parcels.',
    fields: ['business_name', 'owner_name', 'cnic', 'ntn', 'phone', 'email', 'city', 'office_address', 'branch_id', 'login_password'],
  },
  {
    title: 'Plans & addresses',
    desc: 'What they ship, how they pay, where riders collect parcels and how they are priced.',
    fields: ['shipping_plans', 'payment_types', 'pickups', 'rate_card', 'custom_rates', 'fuel_pct', 'sales_tax_pct', 'wht_pct', 'discount_pct', 'credit_limit', 'status', 'kyc_status', 'notes'],
  },
  {
    title: 'Contacts, bank & documents',
    desc: 'Optional: people to call, the bank account for COD payouts and KYC documents.',
    fields: ['contacts', 'banks'],
  },
];
const LAST = STEPS.length - 1;

const RATE_CARD_INFO = {
  Standard: 'The system rate card prices.',
  'Merchant Plus': 'System rate card prices, with this customer\'s discount.',
  'Corporate Contract': 'System rate card prices, with the contract discount.',
  Custom: 'Your own weight-slab prices: within city, same province and other provinces.'
};
const RATE_CARD_ORDER = ['Custom', 'Standard', 'Merchant Plus', 'Corporate Contract'];
// A price box counts only when something is typed in it (untouched boxes are undefined).
const hasValue = (x) => x !== undefined && x !== null && String(x).trim() !== '';
const SERVICE_COLS = [['sameDay', 'Same day'], ['nextDay', 'Next day'], ['economy', 'Standard'], ['international', 'International']];
const ZONE_ROWS = [['A', 'Same city'], ['B', 'Same province'], ['C', 'Other provinces'], ['X', 'Cross-border']];

// Names used when listing what to fix.
const FIELD_LABELS = {
  business_name: 'Business name', owner_name: 'Owner name', cnic: 'CNIC', ntn: 'NTN', phone: 'Phone #', email: 'Email', city: 'City',
  office_address: 'Office address', branch_id: 'Branch', login_password: 'Login password', shipping_plans: 'Shipping plan',
  payment_types: 'Payment type', rate_card: 'Rate card', custom_rates: 'Custom prices', fuel_pct: 'Fuel surcharge %', sales_tax_pct: 'Sales tax %', wht_pct: 'Withholding tax %', discount_pct: 'Discount %', credit_limit: 'Credit limit',
  status: 'Status', kyc_status: 'KYC', notes: 'Notes', pickups: 'Pickup addresses', contacts: 'Points of contact', banks: 'Bank accounts',
};
const GROUP_LABELS = { pickups: 'Pickup', contacts: 'Contact', banks: 'Bank account' };
const SUB_LABELS = {
  label: 'Label', address: 'Pickup address', city: 'City', contact_name: 'Contact person', phone: 'Phone #', return_address: 'Return address',
  return_city: 'Return city', return_phone: 'Return phone #', name: 'Name', designation: 'Designation', email: 'Email',
  bank_name: 'Bank name', account_title: 'Account title', iban: 'IBAN',
};
const labelFor = (path) => {
  const [top, a, b] = path.split('.');
  if (top === 'custom_rates' && a) {
    const parts = path.split('.');
    const kind = parts[2];
    const field = kind === 'slabs' ? parts[4] : parts[3];
    const plan = SHIPPING_PLANS.find((x) => x.value === a)?.label || a;
    const where = kind === 'slabs' ? ` · weight row ${Number(parts[3]) + 1}` : kind === 'extra' ? ' · additional weight' : '';
    const colAt = kind === 'slabs' ? parts[5] : parts[4];
    const colLabel = field === 'upTo' ? 'weight (kg)' : field === 'step' ? 'step (kg)' : field === 'cols' ? `destination column ${Number(colAt) + 1}`
      : SLAB_ZONES.find(([z]) => z === field)?.[2];
    return `Custom price · ${plan}${where}${colLabel ? ` · ${colLabel}` : ''}`;
  }
  if (GROUP_LABELS[top] && a !== undefined && /^\d+$/.test(a)) return `${GROUP_LABELS[top]} ${Number(a) + 1} · ${SUB_LABELS[b] || b || ''}`.trim();
  return FIELD_LABELS[top] || top;
};
/** Every error in the form as { path, label, message } (react-hook-form keeps them as a nested tree). */
function listErrors(errors, prefix = '') {
  const out = [];
  Object.entries(errors || {}).forEach(([key, node]) => {
    if (!node || key === 'ref') return;
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof node.message === 'string' && node.message) out.push({ path, label: labelFor(path), message: node.message });
    Object.entries(node).forEach(([k, child]) => {
      if (['ref', 'type', 'types', 'message'].includes(k) || !child || typeof child !== 'object') return;
      out.push(...listErrors({ [k]: child }, path));
    });
  });
  return out;
}

const CitySelect = ({ id, className, ...reg }) => (
  <select id={id} className={className} {...reg}>
    <option value="">Select...</option>
    <CityOptions />
  </select>
);

const Select = ({ options, placeholder = 'Select...' }) => ({ id, className, ...reg }) => (
  <select id={id} className={className} {...reg}>
    <option value="">{placeholder}</option>
    {options.map((o) => (typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
  </select>
);

export function CustomerForm() {
  const { id } = useParams();
  const [search] = useSearchParams();
  // Set when opened from another screen (e.g. Create Shipment). Only in-app paths are allowed.
  const returnTo = /^\/(?!\/)[\w\-/]*$/.test(search.get('return') || '') ? search.get('return') : null;
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const me = useAuth((st) => st.user);
  const isAdmin = me.role === 'super_admin';
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [record, setRecord] = useState(null);
  const [branches, setBranches] = useState([]);
  const [banks, setBanks] = useState([]);
  const [docType, setDocType] = useState('Company Docs');
  const [pending, setPending] = useState([]); // files chosen but not uploaded yet
  // Unsaved work survives a refresh: values in localStorage, picked files in IndexedDB.
  // The login password is never stored in the browser.
  const draft = useFormDraft(`customer:${id || 'new'}`, { exclude: ['login_password'] });
  const [restoredAt, setRestoredAt] = useState(null);
  const skipCityEffect = useRef(false);
  const [existingDocs, setExistingDocs] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null); // the server's real reason when a save fails

  const { register, control, handleSubmit, watch, reset, setValue, getValues, setError, clearErrors, trigger, setFocus, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: { ...EMPTY, create_login: !isEdit && isAdmin }, mode: 'onTouched' });
  const pickups = useFieldArray({ control, name: 'pickups' });
  const contacts = useFieldArray({ control, name: 'contacts' });
  const bankRows = useFieldArray({ control, name: 'banks' });

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [b, bk, c] = await Promise.all([listBranches(), listBanks(), isEdit ? getCustomer(id) : null]);
        if (!live) return;
        setBranches(b);
        setBanks(bk);
        let base = me.role === 'branch_manager' ? { ...EMPTY, branch_id: me.branchId } : EMPTY;
        if (isEdit) {
          if (!c) { setMissing(true); return; }
          setRecord(c);
          setExistingDocs(c.documents || []);
          base = fromDb(c);
        }
        if (!isEdit && me.role === 'super_admin') base = { ...base, create_login: true };
        draft.setBase(base);
        const saved = draft.load();
        const files = await draft.loadFiles();
        if (!live) return;
        if (saved || files.length) {
          skipCityEffect.current = true; // keep the restored branch, do not re-derive it from the city
          reset({ ...base, ...(saved?.values || {}), login_password: '' });
          setPending(files);
          setRestoredAt(saved?.savedAt || new Date().toISOString());
        } else {
          reset(base);
        }
      } catch (e) {
        toast.error(e.message);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [id, isEdit, reset, me.role, me.branchId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save as the user types (debounced). Waits until the form has loaded so the empty form is not saved.
  useEffect(() => {
    if (loading) return undefined;
    const sub = watch((values) => draft.save(values));
    return () => sub.unsubscribe();
  }, [loading, watch, draft.save]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!loading) draft.saveFiles(pending); }, [pending, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const discardDraft = async () => {
    if (!(await confirm({ title: 'Discard draft?', message: 'The details you entered earlier will be cleared.', confirmLabel: 'Discard' }))) return;
    draft.clear();
    setPending([]);
    setRestoredAt(null);
    reset(isEdit && record ? fromDb(record) : me.role === 'branch_manager' ? { ...EMPTY, branch_id: me.branchId } : { ...EMPTY, create_login: isAdmin });
    toast.info('Draft discarded');
  };

  // Picking the office city suggests its branch and pre-fills the first pickup city.
  const city = watch('city');
  useEffect(() => {
    if (skipCityEffect.current) { skipCityEffect.current = false; return; }
    if (!city || isEdit) return;
    const branch = CITY_MAP[city]?.branchId;
    if (branch && me.role !== 'branch_manager') setValue('branch_id', branch);
    if (!watch('pickups.0.city')) setValue('pickups.0.city', city);
  }, [city]); // eslint-disable-line react-hooks/exhaustive-deps

  const bankOptions = useMemo(() => banks.map((b) => ({ value: b.name, label: b.country === 'AE' ? `${b.name} (UAE)` : b.name })), [banks]);
  const branchOptions = branches.filter((b) => isAdmin || b.id === me.branchId).map((b) => ({ value: b.id, label: `${b.name} (${b.id})` }));
  const createLogin = watch('create_login');
  const [showPassword, setShowPassword] = useState(false);
  const loginEmail = watch('email');
  const fillPassword = () => {
    setValue('login_password', generatePassword(), { shouldValidate: true, shouldDirty: true });
    setShowPassword(true);
  };
  const copyLogin = async () => {
    const pw = getValues('login_password');
    try {
      await navigator.clipboard.writeText(`Email: ${getValues('email')}\nPassword: ${pw}`);
      toast.success('Login details copied');
    } catch {
      toast.error('Could not copy. Select the password and copy it by hand.');
    }
  };

  const [preparing, setPreparing] = useState(''); // progress text while files are compressed
  const addFiles = async (files) => {
    setPreparing('Preparing files...');
    try {
      const ready = await prepareDocuments(files, docType, setPreparing);
      const ok = [];
      ready.forEach(({ file, note }) => {
        const problem = validateDoc(file);
        if (problem) toast.error(`${problem}. Even after compression it is too big; split it into smaller files.`);
        else ok.push({ key: crypto.randomUUID(), docType, file, note });
      });
      setPending((p) => [...p, ...ok]);
      const compressed = ok.filter((x) => x.note);
      if (compressed.length) toast.success(compressed.map((x) => x.note).join('; '));
    } catch (e) {
      toast.error(e.message || 'Could not read the file');
    } finally {
      setPreparing('');
    }
  };

  const download = async (doc) => {
    try { window.open(await docDownloadUrl(doc), '_blank', 'noopener'); } catch (e) { toast.error(e.message); }
  };

  const removeExisting = async (doc) => {
    if (!(await confirm({ title: 'Delete document?', message: `${doc.file_name} will be removed permanently.`, confirmLabel: 'Delete' }))) return;
    try { await deleteCustomerDoc(doc); setExistingDocs((d) => d.filter((x) => x.id !== doc.id)); toast.success('Document deleted'); } catch (e) { toast.error(e.message); }
  };

  const [step, setStep] = useState(0);
  const [checking, setChecking] = useState(false);
  const [tried, setTried] = useState(false); // show the list of problems once the user has tried to move on
  const goTo = (i) => { setStep(i); setTried(false); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const systemCard = useData((st) => st.rateCard);
  const rateCard = watch('rate_card');
  const discountPct = Number(watch('discount_pct')) || 0;
  const chosenPlans = SHIPPING_PLANS.filter((pl) => (watch('shipping_plans') || []).includes(pl.value));
  const [ratePlan, setRatePlan] = useState('');
  const activePlan = chosenPlans.some((pl) => pl.value === ratePlan) ? ratePlan : chosenPlans[0]?.value || 'cod';
  const customRates = watch('custom_rates') || {};
  const whtPct = Number(watch('wht_pct')) || 0;
  const pctOrNullClient = (v) => (String(v ?? '').trim() === '' ? null : Number(v));
  // The weight-slab card being edited; a plan gets an empty card (0.5, 1, 1.5, 2 kg) the first time it is opened.
  const activeCard = isSlabCard(customRates[activePlan]) ? customRates[activePlan] : null;
  const lastSlab = Math.max(0, ...(activeCard?.slabs || []).map((r) => Number(r.upTo) || 0));
  // Also re-checked after a draft or saved record loads, so an empty card (e.g. from an older draft) gets the prices too.
  const flat = isFlatPlan(activePlan);
  const needsDefaults = rateCard === 'Custom' && chosenPlans.length > 0
    && (!activeCard || Boolean(activeCard.flat) !== flat || (!flat && slabFilled(activeCard) === 0));
  useEffect(() => {
    if (needsDefaults) setValue(`custom_rates.${activePlan}`, blankSlabCard(activePlan), { shouldDirty: true });
    // eslint-disable-next-line
  }, [needsDefaults, activePlan]);
  // Standard (system card) next-day price at a weight, for a sample lane in each zone (placeholders).
  const standardSlab = (zoneId, weight) => {
    const from = CITY_MAP[watch('city')] ? watch('city') : 'Lahore';
    const home = CITY_MAP[from];
    const all = Object.values(CITY_MAP).filter((c) => c.country === home.country);
    const to = zoneId === 'A' ? from : zoneId === 'B' ? all.find((c) => c.region === home.region && c.name !== from)?.name : all.find((c) => c.region !== home.region)?.name;
    if (!to) return 0;
    const q = quote({ originCity: from, destCity: to, service: 'next-day', weight }, systemCard, { discountPct });
    return q.base + q.weight;
  };
  // Destination columns: a province or a city that gets its own prices (e.g. Sindh, or just Multan).
  const homeCity = CITY_MAP[watch('city')] || CITY_MAP.Lahore;
  const domestic = Object.values(CITY_MAP).filter((c) => c.country === homeCity.country);
  const destColumns = activeCard?.columns || [];
  const destTaken = (scope, value) => destColumns.some((c) => c.scope === scope && c.value === value);
  /** What an empty box of a destination column uses: for a city, its province's column if filled, else the zone price. */
  const fallbackFor = (c, r) => {
    if (c.scope === 'city') {
      const at = destColumns.findIndex((x) => x.scope === 'region' && x.value === CITY_MAP[c.value]?.region);
      if (at >= 0 && hasValue(r?.cols?.[at])) return r.cols[at];
    }
    return r?.[fallbackKey(c)];
  };
  const fallbackKey = ({ scope, value }) => {
    if (scope === 'city') {
      if (value === homeCity.name) return 'city';
      return CITY_MAP[value]?.region === homeCity.region ? 'province' : 'other';
    }
    return value === homeCity.region ? 'province' : 'other';
  };
  const updateCard = (fn) => {
    const card = getValues(`custom_rates.${activePlan}`);
    const pad = (r) => ({ ...r, cols: (card.columns || []).map((_, i) => r?.cols?.[i] ?? '') });
    setValue(`custom_rates.${activePlan}`, fn({ ...card, slabs: card.slabs.map(pad), extra: pad(card.extra) }), { shouldDirty: true });
  };
  const addDestination = (key) => {
    const [scope, value] = key.split(':');
    if (!value || destTaken(scope, value)) return;
    updateCard((card) => ({
      ...card,
      columns: [...(card.columns || []), { scope, value }],
      slabs: card.slabs.map((r) => ({ ...r, cols: [...r.cols, ''] })),
      extra: { ...card.extra, cols: [...card.extra.cols, ''] },
    }));
  };
  const removeDestination = (at) => updateCard((card) => ({
    ...card,
    columns: card.columns.filter((_, i) => i !== at),
    slabs: card.slabs.map((r) => ({ ...r, cols: r.cols.filter((_, i) => i !== at) })),
    extra: { ...card.extra, cols: card.extra.cols.filter((_, i) => i !== at) },
  }));
  const [calc, setCalc] = useState({ plan: 'cod', from: 'Lahore', to: 'Karachi', service: 'next-day', weight: '0.5', cod: '3000' });
  const live = quote(
    { originCity: calc.from, destCity: calc.to, service: calc.service, weight: Number(calc.weight) || 0.5, cod: Number(calc.cod) || 0, plan: calc.plan },
    systemCard,
    {
      discountPct,
      customRates: rateCard === 'Custom' ? customRates : null,
      fuelPct: pctOrNullClient(watch('fuel_pct')),
      taxPct: pctOrNullClient(watch('sales_tax_pct')),
    },
  );
  const liveWht = Math.round(((Number(calc.cod) || 0) * whtPct) / 100);
  // The "enter at least one price" message goes as soon as a price is typed.
  const customKey = JSON.stringify(watch('custom_rates') || {});
  useEffect(() => {
    if (errors.custom_rates?.message && /\d/.test(customKey)) clearErrors('custom_rates');
    // eslint-disable-next-line
  }, [customKey]);

  // Problems on the current step, with field names, so the user knows exactly what to change.
  const allProblems = listErrors(errors);
  const problems = allProblems.filter((x) => STEPS[step].fields.includes(x.path.split('.')[0]));
  const problemsRef = useRef([]);
  problemsRef.current = allProblems;
  // After a failed check, name the problem in the toast instead of a generic "fix the fields".
  const announce = (stepIndex) => {
    setTried(true);
    setTimeout(() => {
      const list = problemsRef.current.filter((x) => STEPS[stepIndex].fields.includes(x.path.split('.')[0]));
      if (!list.length) { toast.error('Some details need attention'); return; }
      toast.error(list.length === 1
        ? `${list[0].label}: ${list[0].message}`
        : `${list.length} things to fix: ${list.slice(0, 3).map((x) => x.label).join(', ')}${list.length > 3 ? '...' : ''}. See the list at the top.`);
    }, 60);
  };
  const jumpTo = (path) => {
    try { setFocus(path); } catch { /* not focusable */ }
    const el = document.querySelector(`[name="${path}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // Next checks only this step's fields. The login rules run here too: the form-wide rule only
  // runs once every step is valid, which would be too late to tell the user on step 1.
  const next = async () => {
    const ok = await trigger(STEPS[step].fields, { shouldFocus: true });
    let loginOk = true;
    if (step === 0 && !isEdit && getValues('create_login')) {
      const email = getValues('email');
      if (!isEmail(email)) { setError('email', { type: 'login', message: 'Email is required to create a portal login' }); loginOk = false; }
      if (!isStrongPassword(getValues('login_password'))) { setError('login_password', { type: 'login', message: PASSWORD_MESSAGE }); loginOk = false; }
      if (ok && loginOk) {
        setChecking(true);
        try {
          const taken = await findProfileByEmail(email);
          if (taken) {
            setError('email', { type: 'taken', message: `${email} already signs in as ${taken.full_name || 'another user'}. Use a different email, or untick "Create portal login now".` }, { shouldFocus: true });
            loginOk = false;
          }
        } catch { /* the save checks again */ } finally { setChecking(false); }
      }
    }
    let ratesOk = true;
    if (step === 1 && getValues('rate_card') === 'Custom') {
      const plans = getValues('shipping_plans') || [];
      const any = Object.entries(getValues('custom_rates') || {}).some(([pl, card]) => plans.includes(pl) && slabFilled(card) > 0) || Boolean(getValues('legacy_rates'));
      if (!any) { setError('custom_rates', { type: 'custom', message: 'Enter at least one price in the custom plan table, or choose another rate card' }); ratesOk = false; }
    }
    if (ok && loginOk && ratesOk) goTo(Math.min(step + 1, LAST));
    else announce(step);
  };

  // Saving with an error on another step opens that step.
  const onInvalid = (errs) => {
    const at = STEPS.findIndex((st) => st.fields.some((f) => errs[f]));
    const target = at >= 0 ? at : step;
    if (target !== step) goTo(target);
    announce(target);
  };

  const onSubmit = async (v) => {
    setSaving(true);
    setSaveError(null);
    try {
      const { pickups: pk, contacts: ct, banks: bk, create_login: wantLogin, login_password: loginPassword, custom_rates: cr, legacy_rates: legacyRates, ...rest } = v;
      const plans = rest.shipping_plans || [];
      // Slab cards for the plans this customer uses; without any, older region-wise prices stay as they were.
      let rates = Object.fromEntries(Object.entries(cr || {}).filter(([pl, card]) => plans.includes(pl) && slabFilled(card) > 0));
      if (!Object.keys(rates).length && legacyRates) { try { rates = JSON.parse(legacyRates); } catch { rates = {}; } }
      const customer = rest.rate_card === 'Custom' ? { ...rest, custom_rates: rates } : rest;
      // One email signs in one user. Check it before anything is saved, so a taken email
      // never leaves a customer account behind without its login.
      if (wantLogin && !isEdit) {
        const taken = await findProfileByEmail(v.email);
        if (taken) {
          const message = `${v.email} already signs in as ${taken.full_name || 'another user'}. Use a different email, or untick "Create portal login now".`;
          setError('email', { type: 'taken', message }, { shouldFocus: true });
          toast.error(message);
          return;
        }
      }
      const customerId = await saveCustomer({
        id: id || null,
        customer,
        pickups: pk.map((p) => (p.return_same_as_pickup ? { ...p, return_address: '', return_city: '', return_phone: '' } : p)),
        contacts: ct.filter((c) => !blankRow(c)),
        banks: bk.filter((b) => !blankBank(b)).map((b) => ({ ...b, iban: normalizeIban(b.iban) })),
      });

      const failed = [];
      for (const p of pending) {
        try { await uploadCustomerDoc(customerId, p.docType, p.file); } catch (e) { failed.push(`${p.file.name}: ${e.message}`); }
      }
      if (failed.length) toast.error(`Some documents did not upload. ${failed.join('; ')}`);

      if (wantLogin && !isEdit) {
        try {
          await createUser({ role: 'merchant', customer_id: customerId, email: v.email, password: loginPassword, full_name: v.owner_name, phone: v.phone, cnic: v.cnic, address: v.office_address, branch_id: v.branch_id });
          toast.success('Portal login created');
        } catch (e) {
          toast.error(`Customer saved, but the login was not created: ${e.message}`);
        }
      }

      draft.clear(); // saved in the backend: the local copy is no longer needed
      setRestoredAt(null);
      toast.success(isEdit ? 'Customer account updated' : 'Customer account created');
      if (returnTo) {
        // The booking form needs the new customer in its list before it can select it.
        await syncFromDb().catch(() => {});
        navigate(`${returnTo}?customer=${customerId}`);
      } else {
        syncFromDb().catch(() => {});
        navigate(`/accounts/customers/${customerId}`);
      }
    } catch (e) {
      toast.error(e.message);
      setSaveError(e);
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <PageSkeleton />;
  if (missing) return <RecordNotFound what="Customer account" backTo="/accounts/customers" backLabel="Back to customers" />;

  const err = (path) => path.split('.').reduce((o, k) => o?.[k], errors);

  return (
    <form
      noValidate
      onSubmit={(e) => {
        // A new account is only created from the last step; Enter on earlier steps moves on.
        if (!isEdit && step < LAST) { e.preventDefault(); next(); return; }
        handleSubmit(onSubmit, onInvalid)(e);
      }}
      className="mx-auto max-w-6xl"
    >
      <PageHeader
        title={isEdit ? `Edit ${record.business_name}` : 'New Customer Account'}
        subtitle={isEdit ? `Account ${record.account_no}` : returnTo ? 'After saving you go back to your booking with this customer selected.' : 'Three short steps. Only the first two are required.'}
        actions={(
          <>
            <button type="button" className="btn-outline" onClick={() => navigate(-1)}>Cancel</button>
            {isEdit && (
              <button type="submit" className="btn-primary" disabled={saving}>
                {saving ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Save size={16} aria-hidden />} Save changes
              </button>
            )}
          </>
        )}
      />
      {restoredAt && (
        <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary-hover bg-primary-light px-3 py-2 text-sm">
          <span className="flex items-center gap-2"><History size={16} aria-hidden /> Unsaved details from {new Date(restoredAt).toLocaleString()} were restored{pending.length ? ` (with ${pending.length} document${pending.length > 1 ? 's' : ''})` : ''}. {watch('create_login') ? 'Re-enter the login password.' : ''}</span>
          <button type="button" className="btn-outline btn-sm" onClick={discardDraft}>Discard draft</button>
        </div>
      )}

      <div className="card mb-4 px-4 py-3 sm:px-6"><Stepper steps={STEPS.map((st) => st.title)} current={step} onStepClick={goTo} /></div>
      <div className="mb-4 px-1">
        <p className="eyebrow">Step {step + 1} of {STEPS.length}</p>
        <h2 className="mt-1 text-xl text-ink">{STEPS[step].title}</h2>
        <p className="text-sm text-ink-muted">{STEPS[step].desc}</p>
      </div>

      {tried && problems.length > 0 && (
        <div role="alert" className="mb-4 animate-fade-up overflow-hidden rounded-2xl border border-danger/40 bg-white shadow-card">
          <p className="flex items-center gap-2 bg-danger-light px-4 py-2.5 text-sm font-semibold text-danger-dark">
            <AlertTriangle size={16} aria-hidden /> {problems.length === 1 ? '1 thing to fix' : `${problems.length} things to fix`} before you continue
          </p>
          <ul className="divide-y divide-line/70">
            {problems.map((x) => (
              <li key={x.path} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1"><b className="text-ink">{x.label}:</b> <span className="text-slate-700">{x.message}</span></span>
                <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:underline" onClick={() => jumpTo(x.path)}>Go to field <ArrowRight size={12} aria-hidden /></button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {step === 0 && (
        <div className="animate-fade-up space-y-4">
          <Card title="Business details">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Business name" name="business_name" required register={register} error={errors.business_name} placeholder="e.g. Zaryab Fashion House" maxLength={120} />
                <Field label="Owner name" name="owner_name" required register={register} error={errors.owner_name} maxLength={80} placeholder="Owner's full name, e.g. Ehtisham Malik" />
                <Field label="CNIC" name="cnic" register={register} error={errors.cnic} placeholder="35202-1234567-1" inputMode="numeric" maxLength={15} format={formatCnic} />
                <Field label="NTN" name="ntn" register={register} error={errors.ntn} placeholder="1234567-8" inputMode="numeric" maxLength={15} format={cleanNtnInput} />
                <Field label="Phone #" name="phone" required register={register} error={errors.phone} {...phoneInputProps} format={cleanPhoneInput} />
                <Field label={createLogin && !isEdit ? 'Email (used to sign in)' : 'Email'} name="email" required={createLogin && !isEdit} register={register} error={errors.email} type="email" maxLength={254} placeholder="name@company.com" autoComplete="off" />
                {!isEdit && isAdmin && (
                  <div className="rounded-2xl border border-primary/50 bg-primary-light/40 p-4 sm:col-span-2">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold">
                      <input type="checkbox" className="h-4 w-4 accent-primary-hover" {...register('create_login')} />
                      <KeyRound size={16} className="text-primary-dark" aria-hidden />
                      Create portal login now
                    </label>
                    <p className="mt-1 ps-[26px] text-xs text-ink-muted">The customer signs in with the Email above and this password to book and track parcels. No confirmation email is sent.</p>
                    {createLogin && (
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="label">Login email</p>
                          <p className={clsx('input truncate bg-white/70', !loginEmail && 'text-ink-muted')}>{loginEmail || 'Enter the Email above'}</p>
                        </div>
                        <div>
                          <label htmlFor="cf-login_password" className="label">Password<span className="text-danger"> *</span></label>
                          <div className="relative">
                            <input
                              id="cf-login_password"
                              type={showPassword ? 'text' : 'password'}
                              className={clsx('input pe-[104px] font-mono', errors.login_password && 'input-error')}
                              placeholder="8+ characters, a letter and a number"
                              maxLength={72}
                              autoComplete="new-password"
                              aria-invalid={!!errors.login_password}
                              {...register('login_password')}
                            />
                            {/* mousedown keeps focus where it is: otherwise the field being left re-validates, its
                              error line disappears and the button moves away before the click lands. */}
                          <span className="absolute inset-y-0 end-1 flex items-center gap-0.5" onMouseDown={(e) => e.preventDefault()}>
                              <button type="button" className="rounded-lg p-1.5 text-ink-muted hover:bg-slate-100 hover:text-ink" onClick={() => setShowPassword((x) => !x)} aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide' : 'Show'}>
                                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                              </button>
                              <button type="button" className="rounded-lg p-1.5 text-ink-muted hover:bg-slate-100 hover:text-ink" onClick={fillPassword} aria-label="Generate a strong password" title="Generate"><Sparkles size={16} /></button>
                              <button type="button" className="rounded-lg p-1.5 text-ink-muted hover:bg-slate-100 hover:text-ink disabled:opacity-40" onClick={copyLogin} disabled={!watch('login_password')} aria-label="Copy email and password" title="Copy"><Copy size={16} /></button>
                            </span>
                          </div>
                          <FieldError message={errors.login_password?.message} />
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <Field label="City" name="city" register={register} error={errors.city}>{CitySelect}</Field>
                <Field label="Office address" name="office_address" register={register} error={errors.office_address} className="sm:col-span-2" placeholder="Office no., building, street, area, e.g. Office 7, Main Boulevard, Gulberg III" maxLength={250} />
                <Field label="Branch" name="branch_id" required register={register} error={errors.branch_id}>
                  {(p) => (isAdmin
                    ? <select {...p}><option value="">Select...</option>{branchOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                    // Branch managers always add customers to their own branch.
                    : <><input type="hidden" {...p} /><input className="input" readOnly value={branchOptions[0]?.label || me.branchId || ''} aria-label="Branch" /></>)}
                </Field>
            </div>
          </Card>
          {isEdit && record.login && (
            <Card title="Portal login"><p className="text-sm">{record.login.email}</p><p className="text-xs text-ink-muted">{record.login.status}</p></Card>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="animate-fade-up space-y-4">
            <Card title="Shipping plan & payment">
              <div className="grid gap-5">
                <fieldset className="sm:col-span-2">
                  <legend className="label">Shipping plan<span className="text-danger"> *</span> <span className="font-normal text-ink-muted">(choose one or more; bookings use it automatically)</span></legend>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {SHIPPING_PLANS.map((pl) => {
                      const on = (watch('shipping_plans') || []).includes(pl.value);
                      return (
                        <label key={pl.value} className={clsx('flex cursor-pointer gap-2 rounded-lg border p-3 text-sm', on ? 'border-primary-hover bg-primary-light' : 'border-line hover:bg-surface', errors.shipping_plans && !on && 'border-danger')}>
                          <input type="checkbox" value={pl.value} className="mt-0.5 h-4 w-4 shrink-0 accent-primary-hover" {...register('shipping_plans')} />
                          <span><span className="block font-semibold">{pl.label}</span><span className="text-xs text-ink-muted">{pl.hint}</span></span>
                        </label>
                      );
                    })}
                  </div>
                  <FieldError message={errors.shipping_plans?.message} />
                </fieldset>
                <fieldset className="sm:col-span-2">
                  <legend className="label">Payment type<span className="text-danger"> *</span> <span className="font-normal text-ink-muted">(choose one or more; bookings offer only these)</span></legend>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {PAYMENT_TERMS.map((t) => {
                      const on = (watch('payment_types') || []).includes(t.value);
                      return (
                        <label key={t.value} className={clsx('flex cursor-pointer gap-2 rounded-lg border p-3 text-sm', on ? 'border-primary-hover bg-primary-light' : 'border-line hover:bg-surface', errors.payment_types && !on && 'border-danger')}>
                          <input type="checkbox" value={t.value} className="mt-0.5 h-4 w-4 shrink-0 accent-primary-hover" {...register('payment_types')} />
                          <span><span className="block font-semibold">{t.label}</span><span className="text-xs text-ink-muted">{t.hint}</span></span>
                        </label>
                      );
                    })}
                  </div>
                  <FieldError message={errors.payment_types?.message} />
                  {(watch('payment_types') || []).includes('credit') && !(Number(watch('credit_limit')) > 0) && (
                    <p className="mt-1 text-xs text-danger">Credit needs a credit limit above 0 under Rate card & account terms below, or credit bookings will be refused.</p>
                  )}
                </fieldset>
              </div>
            </Card>
            <Card
              title="Pickup & return addresses"
              actions={<button type="button" className="btn-outline btn-sm" onClick={() => pickups.append(blankPickup(watch('city')))}><Plus size={14} aria-hidden /> Add pickup address</button>}
            >
              <FieldError message={errors.pickups?.message || errors.pickups?.root?.message} />
              <div className="space-y-4">
                {pickups.fields.map((f, i) => {
                  const same = watch(`pickups.${i}.return_same_as_pickup`);
                  return (
                    <fieldset key={f.id} className="rounded-xl border border-line p-3">
                      <legend className="flex items-center gap-2 px-1 text-xs font-semibold text-ink-muted">
                        Pickup {i + 1}{i === 0 && <span className="rounded-full bg-primary-light px-2 py-0.5 text-[10px] text-primary-dark">Default</span>}
                      </legend>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Label" name={`pickups.${i}.label`} register={register} error={err(`pickups.${i}.label`)} placeholder="e.g. Main warehouse" />
                        <Field label="City" name={`pickups.${i}.city`} required register={register} error={err(`pickups.${i}.city`)}>{CitySelect}</Field>
                        <Field label="Pickup address" name={`pickups.${i}.address`} required register={register} error={err(`pickups.${i}.address`)} className="sm:col-span-2" placeholder="Where the rider collects parcels: shop / warehouse, street, area" maxLength={250} />
                        <Field label="Contact person" name={`pickups.${i}.contact_name`} register={register} error={err(`pickups.${i}.contact_name`)} placeholder="Who hands over parcels (optional)" maxLength={80} />
                        <Field label="Phone #" name={`pickups.${i}.phone`} {...phoneInputProps} format={cleanPhoneInput} register={register} error={err(`pickups.${i}.phone`)} />
                        <label className="flex items-center gap-2 text-sm sm:col-span-2">
                          <input type="checkbox" className="h-4 w-4 accent-primary-hover" {...register(`pickups.${i}.return_same_as_pickup`)} />
                          Return address is the same as this pickup address
                        </label>
                        {!same && (
                          <>
                            <Field label="Return address" name={`pickups.${i}.return_address`} required register={register} error={err(`pickups.${i}.return_address`)} className="sm:col-span-2" placeholder="Where returned (RTO) parcels go back to" maxLength={250} />
                            <Field label="Return city" name={`pickups.${i}.return_city`} required register={register} error={err(`pickups.${i}.return_city`)}>{CitySelect}</Field>
                            <Field label="Return phone #" name={`pickups.${i}.return_phone`} {...phoneInputProps} format={cleanPhoneInput} register={register} error={err(`pickups.${i}.return_phone`)} />
                          </>
                        )}
                      </div>
                      {pickups.fields.length > 1 && (
                        <button type="button" className="btn-ghost btn-sm mt-2 text-danger" onClick={() => pickups.remove(i)}><Trash2 size={14} aria-hidden /> Remove</button>
                      )}
                    </fieldset>
                  );
                })}
              </div>
            </Card>
            <Card title="Rate card & account terms">
              <fieldset>
                <legend className="label">Rate card<span className="text-danger"> *</span> <span className="font-normal text-ink-muted">(choose one; it decides the delivery price)</span></legend>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {RATE_CARD_ORDER.map((r) => (
                    <label key={r} className={clsx('flex cursor-pointer gap-2 rounded-xl border p-3 text-sm transition', rateCard === r ? 'border-primary-hover bg-primary-light ring-1 ring-primary-hover' : 'border-line hover:bg-surface', errors.rate_card && 'border-danger')}>
                      <input type="radio" value={r} className="mt-0.5 h-4 w-4 shrink-0 accent-primary-hover" {...register('rate_card')} />
                      <span><span className="block font-semibold">{r === 'Custom' ? 'Custom (weight slabs)' : r}</span><span className="text-xs text-ink-muted">{RATE_CARD_INFO[r]}</span></span>
                    </label>
                  ))}
                </div>
                <FieldError message={errors.rate_card?.message} />
              </fieldset>

              {rateCard === 'Custom' && (
                <div className="mt-4 overflow-hidden rounded-xl border border-primary/60">
                  <p className="border-b border-primary/40 bg-primary-light px-4 py-2 text-xs font-semibold text-primary-dark">
                    Custom rate card (PKR): the delivery price by parcel weight, for each shipping plan this customer uses. It starts with the
                    company&apos;s standard slab prices; change any price for this customer. It applies to every domestic service; international
                    parcels use the standard card.
                  </p>
                  {getValues('legacy_rates') && (
                    <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
                      This customer still has older region-wise prices. They keep working until you fill this table and save.
                    </p>
                  )}
                  {!chosenPlans.length ? (
                    <p className="px-4 py-6 text-center text-sm text-ink-muted">Choose the shipping plans above first. Each one gets its own rate card here.</p>
                  ) : (
                    <>
                      <div role="tablist" className="flex flex-wrap gap-1 border-b border-line bg-white px-3 pt-2">
                        {chosenPlans.map((pl) => {
                          const filled = slabFilled(customRates[pl.value]);
                          return (
                            <button key={pl.value} type="button" role="tab" aria-selected={activePlan === pl.value} onClick={() => setRatePlan(pl.value)}
                              className={clsx('-mb-px rounded-t-lg border-b-[3px] px-3 py-2 text-sm font-semibold', activePlan === pl.value ? 'border-primary-hover bg-primary-light/70 text-ink' : 'border-transparent text-slate-500 hover:text-ink')}
                            >
                              {pl.label}{filled > 0 && <span className="ms-1.5 rounded-full bg-emerald-100 px-1.5 text-[11px] text-emerald-800">{filled}</span>}
                            </button>
                          );
                        })}
                      </div>
                      {activeCard && (
                        <div className="scroll-thin overflow-x-auto bg-white">
                          <table className="w-full text-sm" style={{ minWidth: 620 + destColumns.length * 150 }}>
                            <thead className="text-xs text-ink-muted">
                              <tr>
                                <th className="px-4 py-2 text-start font-semibold">{flat ? 'Full Truck Load' : 'Weight up to (kg)'}</th>
                                {SLAB_ZONES.map(([k, , l]) => <th key={k} className="px-3 py-2 text-start font-semibold">{l}</th>)}
                                {destColumns.map((c, ci) => (
                                  <th key={`${c.scope}:${c.value}`} className="bg-amber-50/70 px-3 py-2 text-start font-semibold">
                                    <span className="flex items-center gap-1.5">
                                      <span className="truncate text-ink">{c.value}</span>
                                      <span className="rounded bg-white px-1 text-[10px] font-medium text-ink-muted ring-1 ring-line">{c.scope === 'city' ? 'City' : 'Province'}</span>
                                      <button type="button" className="ms-auto rounded p-0.5 text-danger hover:bg-red-50" aria-label={`Remove ${c.value} prices`} onClick={() => removeDestination(ci)}><X size={13} /></button>
                                    </span>
                                  </th>
                                ))}
                                <th className="w-10" aria-label="Remove" />
                              </tr>
                            </thead>
                            <tbody>
                              {activeCard.slabs.map((row, i) => {
                                const base = `custom_rates.${activePlan}.slabs.${i}`;
                                const e = errors.custom_rates?.[activePlan]?.slabs?.[i] || {};
                                const w = Number(row.upTo) || 0;
                                return (
                                  <tr key={`${activePlan}-${i}`} className="border-t border-line/70">
                                    <td className="px-4 py-1.5">
                                      {flat ? (
                                        <span className="block">
                                          <span className="block text-sm font-semibold text-ink">Price per truck</span>
                                          <span className="block text-xs text-ink-muted">Any weight</span>
                                        </span>
                                      ) : (
                                        <input type="number" min={0.1} step={0.5} inputMode="decimal" aria-label={`Weight row ${i + 1} (kg)`} aria-invalid={!!e.upTo} className={clsx('input !h-9 w-28 tabular font-semibold', e.upTo && 'input-error')} {...register(`${base}.upTo`)} />
                                      )}
                                    </td>
                                    {SLAB_ZONES.map(([k, zoneId]) => {
                                      const std = !flat && w > 0 ? standardSlab(zoneId, w) : 0;
                                      return (
                                        <td key={k} className="px-3 py-1.5">
                                          <input type="number" min={0} inputMode="decimal" placeholder={flat ? 'Truck price' : std ? `Std ${std}` : 'Standard'} aria-label={flat ? `Truck price ${k}` : `${w} kg ${k} price`} aria-invalid={!!e[k]} className={clsx('input !h-9 tabular', e[k] && 'input-error')} {...register(`${base}.${k}`)} />
                                        </td>
                                      );
                                    })}
                                    {destColumns.map((c, ci) => {
                                      const fb = fallbackFor(c, row);
                                      const ce = e.cols?.[ci];
                                      return (
                                        <td key={`${c.scope}:${c.value}`} className="bg-amber-50/40 px-3 py-1.5">
                                          <input type="number" min={0} inputMode="decimal" placeholder={hasValue(fb) ? `= ${fb}` : 'Standard'} aria-label={`${w} kg ${c.value} price`} aria-invalid={!!ce} className={clsx('input !h-9 tabular', ce && 'input-error')} {...register(`${base}.cols.${ci}`)} />
                                        </td>
                                      );
                                    })}
                                    <td className="pe-2 text-center">
                                      {!flat && i === activeCard.slabs.length - 1 && activeCard.slabs.length > 1 && (
                                        <button type="button" className="btn-ghost btn-sm !p-1.5 text-danger" aria-label={`Remove the ${w} kg row`} onClick={() => setValue(`custom_rates.${activePlan}.slabs`, activeCard.slabs.slice(0, -1), { shouldDirty: true })}><X size={15} /></button>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                              {!flat && <tr className="border-t-2 border-primary/40 bg-primary-light/40">
                                <td className="px-4 py-2">
                                  <span className="block text-xs font-semibold text-ink">Additional weight</span>
                                  <span className="mt-1 flex items-center gap-1.5 text-xs text-ink-muted">
                                    each
                                    <input type="number" min={0.1} step={0.5} inputMode="decimal" aria-label="Additional weight step (kg)" aria-invalid={!!errors.custom_rates?.[activePlan]?.extra?.step} className={clsx('input !h-8 w-16 !px-2 tabular', errors.custom_rates?.[activePlan]?.extra?.step && 'input-error')} {...register(`custom_rates.${activePlan}.extra.step`)} />
                                    kg after {lastSlab} kg
                                  </span>
                                </td>
                                {SLAB_ZONES.map(([k]) => {
                                  const e = errors.custom_rates?.[activePlan]?.extra?.[k];
                                  return (
                                    <td key={k} className="px-3 py-1.5">
                                      <input type="number" min={0} inputMode="decimal" placeholder="Standard" aria-label={`Additional weight ${k} price`} aria-invalid={!!e} className={clsx('input !h-9 tabular', e && 'input-error')} {...register(`custom_rates.${activePlan}.extra.${k}`)} />
                                    </td>
                                  );
                                })}
                                {destColumns.map((c, ci) => {
                                  const fb = fallbackFor(c, activeCard.extra);
                                  const ce = errors.custom_rates?.[activePlan]?.extra?.cols?.[ci];
                                  return (
                                    <td key={`${c.scope}:${c.value}`} className="px-3 py-1.5">
                                      <input type="number" min={0} inputMode="decimal" placeholder={hasValue(fb) ? `= ${fb}` : 'Standard'} aria-label={`Additional weight ${c.value} price`} aria-invalid={!!ce} className={clsx('input !h-9 tabular', ce && 'input-error')} {...register(`custom_rates.${activePlan}.extra.cols.${ci}`)} />
                                    </td>
                                  );
                                })}
                                <td />
                              </tr>}
                            </tbody>
                          </table>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
                            {flat ? <span className="text-xs text-ink-muted">One price per truck for each destination; the parcel weight does not change it.</span> : <button
                              type="button"
                              className="btn-outline btn-sm"
                              disabled={activeCard.slabs.length >= MAX_SLABS}
                              onClick={() => updateCard((card) => ({ ...card, slabs: [...card.slabs, { upTo: String(lastSlab + 0.5), city: '', province: '', other: '', cols: (card.columns || []).map(() => '') }] }))}
                            >
                              <Plus size={14} aria-hidden /> Add weight row
                            </button>}
                            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                              <span className="whitespace-nowrap">Different price for</span>
                              <select
                                className="input !h-9 !w-auto !py-1 text-sm"
                                value=""
                                disabled={destColumns.length >= MAX_DEST_COLUMNS}
                                onChange={(ev) => addDestination(ev.target.value)}
                                aria-label="Add a province or city with its own prices"
                              >
                                <option value="">+ Add province / city…</option>
                                <optgroup label="Province">
                                  {[...new Set(domestic.map((c) => c.region))].map((r) => <option key={r} value={`region:${r}`} disabled={destTaken('region', r)}>{r}</option>)}
                                </optgroup>
                                <optgroup label="City">
                                  {domestic.map((c) => <option key={c.name} value={`city:${c.name}`} disabled={destTaken('city', c.name)}>{c.name}</option>)}
                                </optgroup>
                              </select>
                            </label>
                            <p className="w-full text-xs text-ink-muted">
                              A city column wins over its province column, which wins over the three zone columns; an empty box uses the price shown in it.
                              Fuel surcharge, packing charges, COD fee, remote area and sales tax are added on top (see the live price check).
                            </p>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  <FieldError message={errors.custom_rates?.message || errors.custom_rates?.root?.message} />
                </div>
              )}

              {rateCard && rateCard !== 'Custom' && (
                <div className="mt-4 overflow-hidden rounded-xl border border-line">
                  <p className="border-b border-line bg-slate-50 px-4 py-2 text-xs font-semibold text-ink-muted">
                    Price for the first 0.5 kg (PKR){discountPct > 0 ? `, after the ${discountPct}% discount` : ''}. Extra weight follows the weight slabs.
                  </p>
                  <div className="scroll-thin overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-xs text-ink-muted"><tr><th className="px-4 py-2 text-start font-semibold">Delivery to</th>{SERVICE_COLS.map(([, l]) => <th key={l} className="px-4 py-2 text-end font-semibold">{l}</th>)}</tr></thead>
                      <tbody>
                        {ZONE_ROWS.map(([id, label]) => {
                          const z = systemCard.zones.find((x) => x.id === id) || {};
                          return (
                            <tr key={id} className="border-t border-line/70">
                              <td className="px-4 py-2 font-medium">{label} <span className="text-xs text-ink-muted">(Zone {id})</span></td>
                              {SERVICE_COLS.map(([k]) => <td key={k} className="px-4 py-2 text-end tabular">{Number(z[k]) > 0 ? `Rs ${Math.round(Number(z[k]) * (1 - discountPct / 100)).toLocaleString('en-US')}` : <span className="text-slate-300">-</span>}</td>)}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <p className="eyebrow mt-6">Surcharges &amp; taxes</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                <Field label="Fuel surcharge %" name="fuel_pct" type="number" step="0.5" register={register} error={errors.fuel_pct} placeholder={`Rate card: ${systemCard.fuelPct}%`} />
                <Field label="Sales tax % (on delivery charges)" name="sales_tax_pct" type="number" step="0.5" register={register} error={errors.sales_tax_pct} placeholder={`Rate card: ${systemCard.taxPct}%`} />
                <Field label="Withholding income tax % (on COD)" name="wht_pct" type="number" step="0.5" register={register} error={errors.wht_pct} placeholder="0" />
              </div>
              <p className="mt-1 text-xs text-ink-muted">Empty fuel or sales tax uses the rate card. Withholding tax is taken from the COD collected when the customer is paid out.</p>

              {/* Live check: the same pricing the booking form and server use, with this form's values. */}
              <div className="mt-5 overflow-hidden rounded-xl border border-red-200 bg-red-50/40">
                <p className="flex items-center gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-900"><Calculator size={16} aria-hidden /> Live price check</p>
                <div className="grid gap-4 p-4 lg:grid-cols-[1.2fr_1fr]">
                  <div className="grid content-start grid-cols-2 gap-3 sm:grid-cols-3">
                    <label className="text-xs font-semibold text-slate-700">Plan
                      <select className="input mt-1" value={calc.plan} onChange={(e) => setCalc((c) => ({ ...c, plan: e.target.value }))}>
                        {(chosenPlans.length ? chosenPlans : SHIPPING_PLANS).map((pl) => <option key={pl.value} value={pl.value}>{pl.label}</option>)}
                      </select>
                    </label>
                    <label className="text-xs font-semibold text-slate-700">From
                      <select className="input mt-1" value={calc.from} onChange={(e) => setCalc((c) => ({ ...c, from: e.target.value }))}><CityOptions /></select>
                    </label>
                    <label className="text-xs font-semibold text-slate-700">To
                      <select className="input mt-1" value={calc.to} onChange={(e) => setCalc((c) => ({ ...c, to: e.target.value }))}><CityOptions /></select>
                    </label>
                    <label className="text-xs font-semibold text-slate-700">Service
                      <select className="input mt-1" value={calc.service} onChange={(e) => setCalc((c) => ({ ...c, service: e.target.value }))}>{SERVICES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
                    </label>
                    <label className="text-xs font-semibold text-slate-700">Weight (kg)
                      <input type="number" min={0.1} step={0.1} className="input mt-1" value={calc.weight} onChange={(e) => setCalc((c) => ({ ...c, weight: e.target.value }))} />
                    </label>
                    <label className="text-xs font-semibold text-slate-700">COD (PKR)
                      <input type="number" min={0} className="input mt-1" value={calc.cod} onChange={(e) => setCalc((c) => ({ ...c, cod: e.target.value }))} />
                    </label>
                  </div>
                  <div className="rounded-xl bg-white p-4 text-sm shadow-card ring-1 ring-line">
                    {[
                      [live.flatRate ? `Truck price (custom${live.slabColumn ? ` · ${live.slabColumn}` : ''})` : `Base freight${live.slabUpTo ? ` (custom${live.slabColumn ? ` · ${live.slabColumn}` : ''}, up to ${live.slabUpTo} kg)` : live.customRate ? ' (custom price)' : ''}`, live.base],
                      [live.slabUpTo ? 'Additional weight' : 'Extra weight', live.weight],
                      [`Fuel surcharge (${live.fuelPct}%)`, live.fuel],
                      ['Remote area', live.remote],
                      ['COD fee', live.codFee],
                      [`Sales tax (${live.taxPct}%)`, live.tax],
                    ].filter(([, n]) => n).map(([l, n]) => <p key={l} className="flex justify-between py-0.5"><span className="text-ink-muted">{l}</span><span className="tabular">{fmtCurrency(n)}</span></p>)}
                    <p className="mt-1 flex justify-between border-t border-line pt-2 font-bold"><span>Delivery charges</span><span className="tabular">{fmtCurrency(live.total)}</span></p>
                    {Number(calc.cod) > 0 && (
                      <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs">
                        <p className="flex justify-between"><span>COD collected</span><span className="tabular">{fmtCurrency(Number(calc.cod))}</span></p>
                        <p className="flex justify-between"><span>Less delivery charges</span><span className="tabular">-{fmtCurrency(live.total)}</span></p>
                        {whtPct > 0 && <p className="flex justify-between"><span>Less withholding tax ({whtPct}%)</span><span className="tabular">-{fmtCurrency(liveWht)}</span></p>}
                        <p className="mt-1 flex justify-between border-t border-line pt-1 font-bold"><span>Paid to customer</span><span className="tabular">{fmtCurrency(Number(calc.cod) - live.total - liveWht)}</span></p>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <p className="eyebrow mt-6">Account</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Discount %" name="discount_pct" type="number" step="0.5" register={register} error={errors.discount_pct} />
                <Field label="Credit limit (PKR)" name="credit_limit" type="number" register={register} error={errors.credit_limit} />
                <Field label="Status" name="status" register={register} error={errors.status}>{(p) => <select {...p}>{['Active', 'Inactive', 'Suspended'].map((r) => <option key={r}>{r}</option>)}</select>}</Field>
                <Field label="KYC" name="kyc_status" register={register} error={errors.kyc_status}>{(p) => <select {...p}>{['Pending', 'Verified', 'Rejected'].map((r) => <option key={r}>{r}</option>)}</select>}</Field>
                <Field label="Notes" name="notes" register={register} error={errors.notes} className="sm:col-span-2 lg:col-span-4">{(p) => <textarea rows={3} {...p} />}</Field>
              </div>
              {rateCard === 'Custom' && discountPct > 0 && <p className="mt-2 text-xs text-ink-muted">The discount applies where no custom price is set.</p>}
            </Card>
        </div>
      )}

      {step === 2 && (
        <div className="animate-fade-up space-y-4">
          <Card
            title="Points of contact (POC)"
            actions={<button type="button" className="btn-outline btn-sm" onClick={() => contacts.append(blankContact())}><Plus size={14} aria-hidden /> Add POC</button>}
          >
            {!contacts.fields.length && <p className="text-sm text-ink-muted">No contacts added. The owner is contacted by default.</p>}
            <div className="space-y-3">
              {contacts.fields.map((f, i) => (
                <div key={f.id} className="grid items-start gap-3 rounded-xl border border-line p-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
                  <Field label={i === 0 ? 'Name (primary)' : 'Name'} name={`contacts.${i}.name`} required register={register} error={err(`contacts.${i}.name`)} placeholder="e.g. Sara Khan" maxLength={80} />
                  <Field label="Designation" name={`contacts.${i}.designation`} register={register} error={err(`contacts.${i}.designation`)} placeholder="e.g. Manager" />
                  <Field label="Phone #" name={`contacts.${i}.phone`} {...phoneInputProps} format={cleanPhoneInput} required register={register} error={err(`contacts.${i}.phone`)} />
                  <Field label="Email" name={`contacts.${i}.email`} type="email" register={register} error={err(`contacts.${i}.email`)} placeholder="Optional" maxLength={254} />
                  <button type="button" className="btn-ghost btn-sm mt-5 !p-2 text-danger" aria-label={`Remove contact ${i + 1}`} onClick={() => contacts.remove(i)}><X size={16} /></button>
                </div>
              ))}
            </div>
          </Card>
          <Card
            title="Bank accounts"
            actions={bankRows.fields.length < MAX_BANKS && (
              <button type="button" className="btn-outline btn-sm" onClick={() => bankRows.append({ bank_name: '', account_title: '', iban: '' })}><Plus size={14} aria-hidden /> Add bank account</button>
            )}
          >
            {!bankRows.fields.length && <p className="text-sm text-ink-muted">No bank account added. Add one to receive COD payouts.</p>}
            <div className="space-y-3">
              {bankRows.fields.map((f, i) => {
                const iban = normalizeIban(watch(`banks.${i}.iban`) || '');
                const need = { PK: 24, AE: 23 }[iban.slice(0, 2)];
                return (
                  <fieldset key={f.id} className="rounded-xl border border-line p-3">
                    <legend className="flex items-center gap-2 px-1 text-xs font-semibold text-ink-muted">
                      Bank account {i + 1}{i === 0 && <span className="rounded-full bg-primary-light px-2 py-0.5 text-[10px] text-primary-dark">Primary: COD payouts</span>}
                    </legend>
                    <div className="grid items-start gap-3 sm:grid-cols-[1fr_1fr_1.3fr_auto]">
                      <Field label="Bank name" name={`banks.${i}.bank_name`} required register={register} error={err(`banks.${i}.bank_name`)}>{Select({ options: bankOptions, placeholder: 'Select bank...' })}</Field>
                      <Field label="Account title" name={`banks.${i}.account_title`} required register={register} error={err(`banks.${i}.account_title`)} placeholder="Name on the bank account" maxLength={100} />
                      <div>
                        <Field
                          label="IBAN #"
                          name={`banks.${i}.iban`}
                          required
                          register={register}
                          error={err(`banks.${i}.iban`)}
                          placeholder="PK36SCBL0000001123456702"
                          className="[&_input]:font-mono [&_input]:uppercase"
                          maxLength={34}
                          autoCapitalize="characters"
                          spellCheck={false}
                          format={(x) => x.toUpperCase().replace(/[^A-Z0-9]/g, '')}
                        />
                        {iban && !err(`banks.${i}.iban`) && (
                          <p className={clsx('mt-1 text-xs', need && iban.length !== need ? 'text-danger' : 'text-ink-muted')}>
                            {iban.length}{need ? ` / ${need}` : ''} characters{need ? ` (${iban.slice(0, 2)} IBAN)` : ''}
                          </p>
                        )}
                      </div>
                      <button type="button" className="btn-ghost btn-sm mt-5 !p-2 text-danger" aria-label={`Remove bank account ${i + 1}`} onClick={() => bankRows.remove(i)}><X size={16} /></button>
                    </div>
                  </fieldset>
                );
              })}
            </div>
            <FieldError message={errors.banks?.message || errors.banks?.root?.message} />
            <p className="mt-2 text-xs text-ink-muted">Up to {MAX_BANKS} accounts. The first one receives COD payouts; remove it and the next one becomes primary. A blank account is ignored.</p>
          </Card>
          <Card title="Documents (CNIC, cheque, NTN...)">
            <div className="mb-3 grid gap-3 sm:grid-cols-[200px_1fr]">
              <div>
                <label htmlFor="doc-type" className="label">Document type</label>
                <select id="doc-type" className="input" value={docType} onChange={(e) => setDocType(e.target.value)}>{DOC_TYPES.map((d) => <option key={d}>{d}</option>)}</select>
              </div>
              {preparing ? (
                <div role="status" className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-primary-hover bg-primary-light p-4 text-center text-sm">
                  <Loader2 size={20} className="mb-2 animate-spin text-ink-muted" aria-hidden />
                  <p className="font-medium">{preparing}</p>
                  <p className="text-xs text-ink-muted">Large PDFs are compressed automatically. Please wait.</p>
                </div>
              ) : (
                <FileDropzone
                  compact
                  multiple
                  onFiles={addFiles}
                  accept=".pdf,.jpg,.jpeg,.png,.webp"
                  hint={docType === 'Company Docs'
                    ? 'Drop all company documents together (CNIC, NTN, cheque...): they become one PDF'
                    : 'Drop files or click to upload. PDFs over 3 MB are compressed automatically'}
                />
              )}
            </div>
            {(existingDocs.length > 0 || pending.length > 0) && (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {existingDocs.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <FileText size={16} className="shrink-0 text-ink-muted" aria-hidden />
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{d.file_name}</span><span className="text-xs text-ink-muted">{d.doc_type} · {fmtSize(d.size_bytes)} · {fmtDate(d.uploaded_at)}</span></span>
                    <button type="button" className="btn-ghost btn-sm !p-2" aria-label={`Download ${d.file_name}`} onClick={() => download(d)}><Download size={15} /></button>
                    <button type="button" className="btn-ghost btn-sm !p-2 text-danger" aria-label={`Delete ${d.file_name}`} onClick={() => removeExisting(d)}><Trash2 size={15} /></button>
                  </li>
                ))}
                {pending.map((p) => (
                  <li key={p.key} className="flex items-center gap-3 bg-primary-light/40 px-3 py-2 text-sm">
                    <FileText size={16} className="shrink-0 text-ink-muted" aria-hidden />
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.file.name}</span><span className="text-xs text-ink-muted">{p.docType} · {fmtSize(p.file.size)}{p.note ? ` · ${p.note}` : ''} · uploads on save</span></span>
                    <button type="button" className="btn-ghost btn-sm !p-2" aria-label={`Remove ${p.file.name}`} onClick={() => setPending((x) => x.filter((y) => y.key !== p.key))}><X size={15} /></button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      {saveError && (
        <div className="mt-6">
          <ServerErrorBox error={saveError} title={isEdit ? 'The customer account was not updated' : 'The customer account was not created'} onClose={() => setSaveError(null)} />
        </div>
      )}

      {/* One action bar for every step: back, then next or create. */}
      <div className="sticky bottom-0 z-10 mt-6 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-line bg-white/95 px-4 py-3 shadow-lift backdrop-blur sm:px-5">
        <p className="me-auto hidden text-xs text-ink-muted sm:block">Required fields are marked <span className="text-danger">*</span></p>
        {step > 0 && <button type="button" className="btn-outline" onClick={() => goTo(step - 1)}><ChevronLeft size={16} aria-hidden /> Back</button>}
        {step < LAST && (
          <button type={isEdit ? 'button' : 'submit'} className={isEdit ? 'btn-outline' : 'btn-primary'} onClick={isEdit ? next : undefined} disabled={checking}>
            {checking ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Next: {STEPS[step + 1].title} <ChevronRight size={16} aria-hidden />
          </button>
        )}
        {(isEdit || step === LAST) && (
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Save size={16} aria-hidden />} {isEdit ? 'Save changes' : 'Create account'}
          </button>
        )}
      </div>
    </form>
  );
}
