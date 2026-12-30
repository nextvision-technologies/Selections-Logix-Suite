// Multi-step booking: one react-hook-form instance. zod checks each field's shape when moving
// forward; rules that depend on other steps (ID format by country, product restrictions, payment
// amounts) live in crossRules. The summary panel recalculates on every change and an unfinished
// booking is kept as a draft in localStorage.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { RETAIL_BOOK, findReceiver, findReceiverByCnic, listReceivers, senderBook } from '../../lib/api.js';
import CityOptions from '../../components/CityOptions.jsx';
import ServerErrorBox from '../../components/ServerErrorBox.jsx';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, Banknote, Building2, CheckCircle2, ChevronLeft, ChevronRight, Copy, CreditCard, Info, Loader2, Pencil, Plus, Printer, Smartphone, Store, Trash2, UserCheck, UserPlus, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { Card, PageHeader, Stepper } from '../../components/ui/index.jsx';
import { FieldError } from '../../components/forms/EntityForm.jsx';
import { useAuth } from '../../store/authStore.js';
import { useData } from '../../store/dataStore.js';
import { toast } from '../../store/uiStore.js';
import { CITY_MAP, ZONES } from '../../data/geo.js';
import { COURIER_NAMES } from '../../data/config.js';
import {
  ONLINE_CHANNELS, PACKAGING, PAYMENT_METHODS, PRODUCT_TYPES, SERVICES, UNITS,
  PAYMENT_TERMS, SHIPPING_PLANS, paymentMethodLabel, paymentTerm, paymentTermLabel, shippingPlan, paymentTypeLabel, productTypeLabel, quote, serviceLabel, volumetricWeight,
} from '../../utils/pricing.js';
import { cleanPhoneInput, isPhone, phoneInputProps, zPhone, zPhoneOptional } from '../../utils/validation.js';
import { CNIC_PATTERN, fmtCurrency, formatCnic, maskNationalId, phoneKey, sum, toPKR } from '../../utils/format.js';
import { LabelPrintModal } from './ShipmentList.jsx';

const phone = zPhone('Phone');
const num = (msg = 'Required') => z.coerce.number({ invalid_type_error: msg });

const schema = z.object({
  // Retail: a walk-in sender, no account. Corporate: booked for a customer account.
  bookingType: z.enum(['retail', 'corporate']),
  merchantId: z.string(),
  plan: z.string(),
  payTerm: z.string(),
  sender: z.object({
    name: z.string().trim().min(2, 'Name is required'),
    phone,
    address: z.string().trim().min(5, 'Address is required'),
    city: z.string().min(1, 'City is required'),
  }),
  receiver: z.object({
    phone,
    altPhone: zPhoneOptional(),
    name: z.string().trim().min(2, 'Name is required'),
    cnic: z.string().trim().min(1, 'CNIC is required'),
    address: z.string().trim().min(5, 'Complete address is required'),
    landmark: z.string().trim().max(120, 'Keep it under 120 characters'),
    city: z.string().min(1, 'City is required'),
    zone: z.string(), // required only in cities that have delivery zones (see crossRules)
  }),
  productType: z.string().min(1, 'Choose a product type'),
  items: z.array(z.object({
    name: z.string().trim().min(1, 'Product name is required'),
    sku: z.string().trim().max(40, 'Too long'),
    qty: num().int('Whole number').min(1, 'At least 1'),
    unit: z.string().min(1, 'Choose a unit'),
    value: num().min(0, 'Cannot be negative'),
    hsCode: z.string().trim(),
  })).min(1, 'Add at least one product'),
  pieces: num().int('Whole number').min(1, 'At least 1').max(5000, 'At most 5000 pieces'),
  weight: num('Weight is required').positive('Weight must be above 0').max(40000, 'At most 40,000 kg per booking'),
  length: z.coerce.number().min(0, 'Cannot be negative').optional(),
  width: z.coerce.number().min(0, 'Cannot be negative').optional(),
  height: z.coerce.number().min(0, 'Cannot be negative').optional(),
  declaredValue: z.coerce.number().min(0),
  packaging: z.string(),
  service: z.string().min(1, 'Choose a service'),
  courier: z.string(),
  paymentType: z.enum(['prepaid', 'cod', 'topay']),
  cod: num('Enter an amount').min(0, 'Cannot be negative'),
  insurance: z.boolean(),
  notes: z.string().max(300, 'Keep instructions under 300 characters'),
  payment: z.object({ method: z.string(), channel: z.string(), reference: z.string().trim(), received: z.string() }),
});

const STEPS = [
  { title: 'Sender', desc: 'Who sends it.', fields: ['bookingType', 'merchantId', 'plan', 'payTerm', 'sender.phone', 'sender.name', 'sender.city', 'sender.address'] },
  { title: 'Receiver', desc: 'Phone first: saved receivers fill in.', fields: ['receiver.phone', 'receiver.altPhone', 'receiver.name', 'receiver.cnic', 'receiver.address', 'receiver.landmark', 'receiver.city', 'receiver.zone'] },
  { title: 'Products', desc: 'What is inside and its value.', fields: ['productType', 'items'] },
  { title: 'Package', desc: 'Pieces, weight and size.', fields: ['pieces', 'weight', 'length', 'width', 'height', 'packaging'] },
  { title: 'Service', desc: 'Speed and who pays.', fields: ['service', 'paymentType', 'cod', 'insurance', 'courier', 'notes'] },
  { title: 'Payment', desc: 'How the charges are paid.', fields: ['payment.method', 'payment.channel', 'payment.reference', 'payment.received'] },
  { title: 'Review', desc: 'Check, then confirm.', fields: [] },
];
const LAST = STEPS.length - 1;
const DUPLICATE_WINDOW = 30 * 60000;
const DIMS_ABOVE_KG = 1; // parcels heavier than this need length, width and height

const blankItem = () => ({ name: '', sku: '', qty: 1, unit: 'Pcs', value: 0, hsCode: '' });
const blank = (merchantId = '', bookingType = 'retail') => ({
  bookingType,
  merchantId,
  plan: '',
  payTerm: '',
  sender: { name: '', phone: '', address: '', city: '' },
  receiver: { phone: '', altPhone: '', name: '', cnic: '', address: '', landmark: '', city: '', zone: '' },
  productType: 'parcel',
  items: [blankItem()],
  pieces: 1, weight: 0.5, length: '', width: '', height: '', declaredValue: 0, packaging: 'none',
  service: 'next-day', courier: COURIER_NAMES[0], paymentType: 'prepaid', cod: 0, insurance: false, notes: '',
  payment: { method: '', channel: '', reference: '', received: '' },
});

const readDraft = (key) => {
  try {
    const d = JSON.parse(localStorage.getItem(key));
    return d?.values ? d : null;
  } catch { return null; }
};
const writeDraft = (key, value) => {
  try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch { /* storage blocked */ }
};

/** The phone with the typed digits wrapped in <mark>, wherever they fall between spaces and dashes. */
function HighlightPhone({ phone = '', digits }) {
  const pos = [];
  [...phone].forEach((ch, i) => { if (/\d/.test(ch)) pos.push(i); });
  const at = digits ? pos.map((i) => phone[i]).join('').indexOf(digits) : -1;
  if (at < 0) return <>{phone}</>;
  const from = pos[at];
  const to = pos[at + digits.length - 1] + 1;
  return (
    <>
      {phone.slice(0, from)}
      <mark className="rounded bg-primary px-0.5 font-bold text-ink">{phone.slice(from, to)}</mark>
      {phone.slice(to)}
    </>
  );
}

const initials = (name = '') => name.split(' ').filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?';

const sameName = (a = '', b = '') => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/** Rules that span steps. Each issue says which step to send the user back to. */
function crossRules(v, { crossBorder, due, duePKR, credit, currency, saved, renameOk }) {
  const out = [];
  const add = (step, path, message) => out.push({ step, path, message });
  if (v.bookingType !== 'retail' && !v.merchantId) add(0, 'merchantId', 'Choose the corporate customer account');
  if (v.bookingType === 'retail' && v.paymentType !== 'prepaid') add(4, 'paymentType', 'Retail bookings are paid at the counter');
  if (v.receiver.cnic && !CNIC_PATTERN.test(v.receiver.cnic)) add(1, 'receiver.cnic', 'Enter a Pakistani CNIC as 35202-1234567-1 (13 digits)');
  if (v.receiver.zone && !(ZONES[v.receiver.city] || []).some((z) => z.value === v.receiver.zone)) add(1, 'receiver.zone', 'Choose a zone in this city');
  if (!v.receiver.zone && (ZONES[v.receiver.city] || []).length) add(1, 'receiver.zone', 'Zone is required');
  if (v.receiver.altPhone && phoneKey(v.receiver.altPhone) === phoneKey(v.receiver.phone)) add(1, 'receiver.altPhone', 'Second number must be different from the first');
  // Sender and receiver are different people, so they can never share a number.
  const senderKey = phoneKey(v.sender.phone);
  if (senderKey && phoneKey(v.receiver.phone) === senderKey) add(1, 'receiver.phone', 'Receiver phone cannot be the same as the sender phone');
  if (senderKey && v.receiver.altPhone && phoneKey(v.receiver.altPhone) === senderKey) add(1, 'receiver.altPhone', 'Second number cannot be the same as the sender phone');
  if (saved && !renameOk && v.receiver.name && sameName(v.receiver.name, saved.name) === false) {
    add(1, 'receiver.name', `${saved.phone} is already saved for "${saved.name}". Use the saved details, or choose "Update saved name".`);
  }

  const type = PRODUCT_TYPES.find((p) => p.value === v.productType) || {};
  if (type.liquid && crossBorder) add(2, 'productType', 'Liquids cannot be shipped cross-border');
  if (crossBorder) v.items.forEach((it, i) => { if (!it.hsCode?.trim()) add(2, `items.${i}.hsCode`, 'HS code is required for International'); });

  if (type.perishable && !['same-day', 'next-day'].includes(v.service)) add(4, 'service', 'Food and perishables ship Same Day or Next Day only');
  if (type.mustInsure && !v.insurance) add(4, 'insurance', 'Valuables must be insured');
  else if (v.insurance && !(Number(v.declaredValue) > 0)) add(4, 'insurance', 'Insurance needs a declared value. Add product prices first.');
  if (v.paymentType === 'cod' && !(Number(v.cod) > 0)) add(4, 'cod', 'Enter the amount the rider should collect');
  // Parcels stay within courier limits; heavier loads need the Full Truck Load or Cargo plan.
  if (Number(v.weight) > DIMS_ABOVE_KG) {
    [['length', 'Length'], ['width', 'Width'], ['height', 'Height']].forEach(([k, label]) => {
      if (!(Number(v[k]) > 0)) add(3, k, `${label} is required for parcels over ${DIMS_ABOVE_KG} kg`);
    });
  }
  if (!shippingPlan(v.plan)?.heavy) {
    if (Number(v.weight) > 1000) add(3, 'weight', 'Over 1000 kg needs the Full Truck Load or Cargo plan');
    if (Number(v.pieces) > 50) add(3, 'pieces', 'More than 50 pieces needs the Full Truck Load or Cargo plan');
  }

  if (v.paymentType !== 'topay') {
    const { method, channel, reference, received } = v.payment;
    if (!method) add(5, 'payment.method', 'Choose how the charges are paid');
    if (method === 'cash' && !(Number(received) >= due)) add(5, 'payment.received', `Received amount must be at least ${fmtCurrency(due, currency)}`);
    if (method === 'online' && !channel) add(5, 'payment.channel', 'Choose the payment channel');
    if (method === 'online' && reference.length < 4) add(5, 'payment.reference', 'Enter the transaction ID');
    if (method === 'credit' && credit.available < duePKR) add(5, 'payment.method', 'Not enough credit available on this account');
    if (method === 'cod-deduct' && Number(v.cod) < due) add(5, 'payment.method', 'COD amount is less than the charges, so they cannot be deducted');
  }
  return out;
}

const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);

function Field({ label, name, register, errors, required, children, type = 'text', placeholder, step, className, hint, format, ...rest }) {
  const err = get(errors, name);
  const reg = children ? null : register(name);
  // `format` cleans the typed value (e.g. phone digits) before the form stores it.
  const onChange = reg && format ? (e) => { e.target.value = format(e.target.value); return reg.onChange(e); } : reg?.onChange;
  return (
    <div className={className}>
      <label htmlFor={name} className="label">{label}{required && <span className="text-danger"> *</span>}</label>
      {children || <input id={name} type={type} step={step} placeholder={placeholder} aria-invalid={!!err} className={clsx('input', err && 'input-error')} {...reg} onChange={onChange} {...rest} />}
      {hint && !err && <p className="field-hint mt-1 text-xs text-ink-muted">{hint}</p>}
      <FieldError message={err?.message} />
    </div>
  );
}

/** Saved people that match the typed phone; clicking one fills the form. */
function ContactSuggestions({ rows, digits, typed, label, onPick }) {
  if (!rows.length) return null;
  return (
    <div className="animate-fade-up overflow-hidden rounded-2xl border-2 border-primary/70 bg-white shadow-[0_8px_30px_-12px_rgba(234,179,8,.55)]">
      <p className="flex items-center justify-between gap-2 bg-primary-light px-4 py-2 text-xs font-semibold text-primary-dark">
        <span className="flex items-center gap-1.5"><UserCheck size={14} aria-hidden /> {rows.length} saved {label}{rows.length === 1 ? '' : 's'} match "{typed}"</span>
        <span className="hidden font-medium sm:inline">Click one to fill in all details</span>
      </p>
      <ul className="divide-y divide-line/70">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" className="group flex w-full items-start gap-3 px-4 py-3 text-start transition-colors hover:bg-primary-light/50 focus-visible:bg-primary-light/50" onClick={() => onPick(r)}>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-amber-500 text-sm font-bold text-ink shadow-sm">{initials(r.name)}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  <span className="text-[15px] font-semibold text-ink">{r.name}</span>
                  <span className="font-mono text-sm tabular-nums text-ink"><HighlightPhone phone={r.phone} digits={digits} /></span>
                  {r.alt_phone && <span className="text-xs text-ink-muted">/ <HighlightPhone phone={r.alt_phone} digits={digits} /></span>}
                </span>
                <span className="mt-0.5 block truncate text-xs text-ink-muted">{[r.address, r.landmark && `near ${r.landmark}`].filter(Boolean).join(', ')}</span>
                <span className="mt-1.5 flex flex-wrap gap-1.5">
                  {r.city && <span className="chip">{[r.city, r.zone].filter(Boolean).join(' - ')}</span>}
                  {r.cnic && <span className="chip font-mono">CNIC {maskNationalId(r.cnic)}</span>}
                  {r.shipments_count > 0 && <span className="chip !bg-emerald-100 !text-emerald-800">{r.shipments_count} shipment{r.shipments_count === 1 ? '' : 's'}</span>}
                </span>
              </span>
              <span className="mt-2 hidden shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 sm:block">Use</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Sender details, phone first: typing it shows saved senders to reuse. */
function SenderForm({ register, errors, phoneHint, suggestions, digits, typed, onPick }) {
  const cityErr = errors.sender?.city;
  return (
    <div className="space-y-4">
      <Field label="Phone" name="sender.phone" register={register} errors={errors} required {...phoneInputProps} autoComplete="off" format={cleanPhoneInput} hint={phoneHint} className="sm:max-w-sm" />
      <ContactSuggestions rows={suggestions} digits={digits} typed={typed} label="sender" onPick={onPick} />
      <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
        <Field label="Name" name="sender.name" register={register} errors={errors} required placeholder="Sender or business name, e.g. Zaryab Fashion" maxLength={80} />
        <Field label="City" name="sender.city" register={register} errors={errors} required>
          <select id="sender.city" className={clsx('input', cityErr && 'input-error')} {...register('sender.city')}>
            <option value="">Select...</option>
            <CityOptions />
          </select>
        </Field>
        <Field label="Address" name="sender.address" register={register} errors={errors} required placeholder="Pickup address: shop / warehouse, street, area" maxLength={250} className="sm:col-span-2" />
      </div>
    </div>
  );
}

/** A radio button drawn as a selectable card. */
function ChoiceCard({ name, value, register, checked, disabled, title, hint, extra, icon: Icon }) {
  return (
    <label className={clsx(
      'choice-card flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink',
      checked ? 'border-primary-hover bg-primary-light' : 'border-line hover:border-gray-400',
      disabled && 'cursor-not-allowed opacity-40 hover:border-line',
    )}
    >
      <input type="radio" value={value} disabled={disabled} className="sr-only" {...register(name)} />
      <span className="flex items-center gap-2 font-semibold">
        {Icon && <Icon size={15} aria-hidden />}
        <span className="flex-1">{title}</span>
        {extra && <span className="text-xs font-semibold tabular-nums">{extra}</span>}
      </span>
      {hint && <span className="text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

/** One-page booking: each step becomes a titled card. Step by step: just the step's content. */
function Section({ n, onePage, children }) {
  if (!onePage) return children;
  return (
    <section id={`booking-sec-${n}`} className="min-w-0 scroll-mt-20 rounded-xl border border-line bg-white p-2.5" title={STEPS[n].desc}>
      <header className="mb-1.5 flex items-center gap-1.5">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-ink">{n + 1}</span>
        <span className="text-[13px] font-semibold text-ink">{STEPS[n].title}</span>
      </header>
      {children}
    </section>
  );
}

function ReviewBlock({ title, step, onEdit, children }) {
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{title}</p>
        <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink" onClick={() => onEdit(step)}><Pencil size={12} aria-hidden /> Edit</button>
      </div>
      <div className="space-y-0.5 text-sm">{children}</div>
    </div>
  );
}

/** Shows every option; only those on the customer account can be picked, the rest are greyed out. */
function OptionPicker({ legend, all, allowed, value, onPick }) {
  return (
    <fieldset>
      <legend className="label">{legend} <span className="font-normal text-ink-muted">(set on the customer account)</span></legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {all.map((o) => {
          const enabled = allowed.includes(o.value);
          const on = enabled && value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              disabled={!enabled}
              onClick={() => onPick(o.value)}
              aria-pressed={on}
              title={enabled ? undefined : 'Not enabled on this customer account'}
              className={clsx(
                'rounded-lg border p-3 text-start text-sm',
                on && 'border-primary-hover bg-primary-light',
                enabled && !on && 'border-line hover:bg-surface',
                !enabled && 'cursor-not-allowed border-dashed border-line bg-surface opacity-60',
              )}
            >
              <span className="flex items-center justify-between gap-2 font-semibold">
                {o.label}
                {!enabled && <span className="rounded-full bg-gray-200 px-2 py-0.5 text-[10px] font-medium text-ink-muted">Not on account</span>}
              </span>
              <span className="text-xs text-ink-muted">{o.hint}</span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function Notice({ tone = 'info', children }) {
  const Icon = tone === 'warn' ? AlertTriangle : Info;
  return (
    <p className={clsx('flex gap-2 rounded-lg px-3 py-2 text-sm', tone === 'warn' ? 'bg-danger-light text-danger-dark' : 'bg-primary-light')}>
      <Icon size={16} className="mt-0.5 shrink-0" aria-hidden /><span>{children}</span>
    </p>
  );
}

function PriceLine({ label, value, currency, bold }) {
  if (!bold && !value) return null;
  return (
    <div className={clsx('flex justify-between py-1 text-sm', bold && 'mt-1 border-t border-line pt-2 text-base font-bold')}>
      <span className={bold ? '' : 'text-ink-muted'}>{label}</span>
      <span className="tabular-nums">{fmtCurrency(value, currency)}</span>
    </div>
  );
}

const METHOD_ICONS = { cash: Banknote, online: Smartphone, credit: CreditCard, 'cod-deduct': Wallet };

export function CreateShipment() {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const { merchants, shipments, rateCard, merchantOverrides, createShipment } = useData();
  const isMerchant = user.role === 'merchant';
  const canAddCustomer = ['super_admin', 'branch_manager'].includes(user.role);
  const [params, setParams] = useSearchParams();
  // Opens the customer form; saving it comes back here with the new customer selected.
  // The booking draft is saved as you type, so nothing entered so far is lost.
  const addCustomer = () => navigate('/accounts/customers/new?return=/shipments/new');
  const draftKey = `slx-booking-draft-${user.email || user.role}`;
  const [draft] = useState(() => readDraft(draftKey));
  const [restored, setRestored] = useState(!!draft);
  const [step, setStep] = useState(draft?.step ?? 0);
  const [created, setCreated] = useState(null);
  const [printing, setPrinting] = useState(false);
  const [saved, setSaved] = useState(null); // receiver saved in the database for the typed phone
  const [lookingUp, setLookingUp] = useState(false);
  const [renameOk, setRenameOk] = useState(false); // user chose to rename the saved receiver
  const [cnicClash, setCnicClash] = useState(null); // another saved receiver with this CNIC
  const filledFrom = useRef(null); // id of the saved receiver the fields were filled from
  const [hasAlt, setHasAlt] = useState(false);
  // One page (all sections side by side, landscape) or the step-by-step wizard. Remembered per browser.
  const [onePage, setOnePage] = useState(() => { try { return localStorage.getItem('ncl-booking-layout') !== 'steps'; } catch { return true; } });
  const chooseLayout = (one) => { setOnePage(one); try { localStorage.setItem('ncl-booking-layout', one ? 'page' : 'steps'); } catch { /* private mode */ } };
  const show = (n) => (onePage ? n < LAST : step === n);

  const bookable = useMemo(() => merchants.filter((m) => m.status === 'Active' || m.id === user.merchantId), [merchants, user]);

  const {
    register, handleSubmit, watch, setValue, getValues, trigger, setError, control, reset, formState: { errors, isDirty },
  } = useForm({
    resolver: zodResolver(schema),
    // Staff start on Retail (walk-in); a merchant always books on their own account.
    defaultValues: { ...blank('', isMerchant ? 'corporate' : 'retail'), ...(draft?.values || {}), ...(isMerchant ? { bookingType: 'corporate' } : {}) },
    mode: 'onChange',
  });
  const { fields, append, insert, remove } = useFieldArray({ control, name: 'items' });

  const v = watch();
  // A second number found on a returning receiver also opens the field.
  const showAlt = hasAlt || !!v.receiver?.altPhone;
  const retail = v.bookingType === 'retail';
  const merchantId = retail ? '' : v.merchantId;
  // Address books: the account's own, or the walk-in (Retail) book. Senders have their own book beside it.
  const receiverBookId = retail ? RETAIL_BOOK : merchantId;
  const senderBookId = retail || merchantId ? senderBook(retail ? null : merchantId) : '';
  const merchant = merchants.find((m) => m.id === merchantId);
  const type = PRODUCT_TYPES.find((p) => p.value === v.productType) || {};
  const plans = (merchant?.shippingPlans || []).map(shippingPlan).filter(Boolean);
  const activePlan = plans.length ? shippingPlan(v.plan) : null;
  const terms = (merchant?.paymentTypes || []).map(paymentTerm).filter(Boolean);
  const activeTerm = terms.length ? paymentTerm(v.payTerm) : null;

  // The customer's shipping plan decides the service (Full Truck Load and Cargo go Economy);
  // the payment type comes from the payment types allowed on the account.
  const applyPlan = (value) => {
    setValue('plan', value || '');
    const pl = shippingPlan(value);
    if (pl?.service) setValue('service', pl.service);
  };
  const applyTerm = (value) => {
    setValue('payTerm', value || '');
    const t = paymentTerm(value);
    if (!t) return;
    setValue('paymentType', t.paymentType, { shouldValidate: true });
    setValue('payment.method', t.method || '');
  };

  // Picking a merchant fills the sender from their default pickup location and applies their plan.
  const applyMerchant = (id) => {
    setValue('merchantId', id, { shouldValidate: true });
    const m = merchants.find((x) => x.id === id);
    if (!m) return;
    setValue('sender.name', m.name, { shouldValidate: true });
    setValue('sender.phone', m.phone, { shouldValidate: true });
    setValue('sender.address', m.pickups[0]?.address || m.address, { shouldValidate: true });
    setValue('sender.city', m.city, { shouldValidate: true });
    applyPlan(m.shippingPlans?.[0]);
    applyTerm(m.paymentTypes?.[0]);
  };
  useEffect(() => { if (isMerchant) applyMerchant(user.merchantId); /* eslint-disable-next-line */ }, [isMerchant]);
  // Retail <-> Corporate: start the sender again, since it came from the account (or was typed by hand).
  const chooseType = (type) => {
    if (type === getValues('bookingType')) return;
    setValue('bookingType', type, { shouldDirty: true });
    setValue('merchantId', '');
    setValue('plan', '');
    setValue('payTerm', '');
    ['name', 'phone', 'address', 'city'].forEach((k) => setValue(`sender.${k}`, ''));
    setValue('paymentType', 'prepaid');
    setValue('payment.method', '');
  };
  // Back from "Add new customer": select the customer just created once it has loaded.
  const newCustomerId = params.get('customer');
  useEffect(() => {
    if (!newCustomerId || !merchants.some((m) => m.id === newCustomerId)) return;
    setValue('bookingType', 'corporate');
    applyMerchant(newCustomerId);
    setParams({}, { replace: true });
    toast.success('New customer selected');
    // eslint-disable-next-line
  }, [newCustomerId, merchants]);

  // Customer records load from the database just after sign-in: fill in once the record arrives,
  // and keep the chosen plan valid if the customer's plans change.
  const planKey = `${(merchant?.shippingPlans || []).join()}|${(merchant?.paymentTypes || []).join()}`;
  useEffect(() => {
    if (!merchant) return;
    if (isMerchant && !getValues('sender.name')) applyMerchant(merchant.id);
    else if (merchant.shippingPlans?.length && !merchant.shippingPlans.includes(getValues('plan'))) applyPlan(merchant.shippingPlans[0]);
    else if (!merchant.shippingPlans?.length && getValues('plan')) setValue('plan', '');
    if (!isMerchant || getValues('sender.name')) {
      if (merchant.paymentTypes?.length && !merchant.paymentTypes.includes(getValues('payTerm'))) applyTerm(merchant.paymentTypes[0]);
      else if (!merchant.paymentTypes?.length && getValues('payTerm')) setValue('payTerm', '');
    }
    // eslint-disable-next-line
  }, [merchant?.id, planKey]);

  // Size is only asked above 1 kg; clear hidden values so they cannot change the price.
  const lightParcel = !(Number(v.weight) > DIMS_ABOVE_KG);
  useEffect(() => {
    if (!lightParcel) return;
    ['length', 'width', 'height'].forEach((k) => { if (getValues(k) !== '' && getValues(k) != null) setValue(k, ''); });
    // eslint-disable-next-line
  }, [lightParcel]);

  // Declared value always equals the product lines, so it cannot drift from what was entered.
  const itemsKey = JSON.stringify((v.items || []).map((i) => [i.qty, i.value]));
  useEffect(() => {
    setValue('declaredValue', sum(v.items || [], (i) => (Number(i.qty) || 0) * (Number(i.value) || 0)));
    // eslint-disable-next-line
  }, [itemsKey]);

  const originCity = v.sender?.city;
  const destCity = v.receiver?.city;
  const destInfo = CITY_MAP[destCity];
  const crossBorder = originCity && destCity && CITY_MAP[originCity]?.country !== destInfo?.country;
  const currency = destInfo?.currency || 'PKR';
  const zones = ZONES[destCity] || [];

  // Keep the service valid for the lane: a cross-border lane is always International.
  useEffect(() => {
    if (crossBorder && v.service !== 'international') setValue('service', 'international');
    if (!crossBorder && v.service === 'international') setValue('service', 'next-day');
    // eslint-disable-next-line
  }, [crossBorder]);

  // A zone belongs to a city, so changing the city clears a zone that no longer fits.
  useEffect(() => {
    if (v.receiver.zone && !zones.some((z) => z.value === v.receiver.zone)) setValue('receiver.zone', '');
    // eslint-disable-next-line
  }, [destCity]);

  // COD amount only exists for COD bookings; it starts at the goods value.
  useEffect(() => {
    if (v.paymentType !== 'cod' && Number(v.cod) !== 0) setValue('cod', 0);
    if (v.paymentType === 'cod' && !(Number(v.cod) > 0) && v.declaredValue > 0) setValue('cod', v.declaredValue, { shouldValidate: true });
    // eslint-disable-next-line
  }, [v.paymentType]);

  const override = {
    ...(merchantOverrides.find((o) => o.merchantId === merchantId) || { discountPct: merchant?.discountPct }),
    customRates: merchant?.customRates || null, fuelPct: merchant?.fuelPct ?? null, taxPct: merchant?.salesTaxPct ?? null,
  };
  const quoteFor = (service) => quote({
    originCity, destCity, service, weight: v.weight, length: v.length, width: v.width, height: v.height, plan: v.plan,
    cod: v.cod, declaredValue: v.declaredValue, insurance: v.insurance, packaging: v.packaging, currency,
  }, rateCard, override);
  const quoteKey = JSON.stringify([originCity, destCity, v.service, v.weight, v.length, v.width, v.height, v.cod, v.declaredValue, v.insurance, v.packaging, currency, override?.discountPct, override.customRates, override.fuelPct, override.taxPct, v.plan]);
  // eslint-disable-next-line
  const q = useMemo(() => (originCity && destCity ? quoteFor(v.service) : null), [quoteKey, rateCard]);
  // eslint-disable-next-line
  const servicePrices = useMemo(() => (originCity && destCity ? Object.fromEntries(SERVICES.map((s) => [s.value, quoteFor(s.value).total])) : {}), [quoteKey, rateCard]);

  const due = q?.total || 0;
  const duePKR = toPKR(due, currency);
  // Credit in use: charges billed to this account that are not cancelled.
  const outstanding = useMemo(() => sum(shipments.filter((x) => x.merchantId === merchantId && x.payment?.method === 'credit' && x.status !== 'Cancelled'), (x) => toPKR(x.charges.total, x.currency)), [shipments, merchantId]);
  const credit = { limit: merchant?.creditLimit || 0, outstanding, available: Math.max((merchant?.creditLimit || 0) - outstanding, 0) };
  const ctx = { crossBorder, due, duePKR, credit, currency, saved, renameOk };

  // Cash is only taken at a counter, and COD deduction only exists on COD bookings.
  // The account's payment type narrows the choice: COD deducts, Credit bills the account, Debit pays now.
  const methods = PAYMENT_METHODS.filter((m) => {
    if (retail) return ['cash', 'online'].includes(m.value);
    if (activeTerm?.method) return m.value === activeTerm.method;
    if (activeTerm?.methods && !activeTerm.methods.includes(m.value)) return false;
    return (m.value !== 'cash' || !isMerchant) && (m.value !== 'cod-deduct' || v.paymentType === 'cod');
  });
  useEffect(() => {
    if (v.payment.method && !methods.some((m) => m.value === v.payment.method)) setValue('payment.method', '');
    // eslint-disable-next-line
  }, [v.paymentType, isMerchant, v.payTerm, retail]);

  // Unfinished bookings survive a refresh or an accidental navigation.
  const valuesKey = JSON.stringify(v);
  useEffect(() => {
    if (!created && isDirty) writeDraft(draftKey, { step, values: v });
    // eslint-disable-next-line
  }, [valuesKey, step, isDirty, created]);

  const startFresh = () => {
    writeDraft(draftKey, null);
    reset(blank('', isMerchant ? 'corporate' : 'retail'));
    setHasAlt(false);
    setStep(0);
    setRestored(false);
    setSaved(null);
    setRenameOk(false);
    setCnicClash(null);
    filledFrom.current = null;
    if (isMerchant) applyMerchant(user.merchantId);
  };

  // Returning receiver: look the phone up in this customer's saved receivers as it is typed.
  // A saved number fills in the form; a new number is saved when the shipment is booked.
  const RECEIVER_KEYS = ['name', 'cnic', 'address', 'landmark', 'altPhone', 'city', 'zone'];
  const fillFrom = (rec) => {
    const vals = { name: rec.name, cnic: rec.cnic || '', address: rec.address, landmark: rec.landmark || '', altPhone: rec.alt_phone || '', city: rec.city, zone: rec.zone || '' };
    RECEIVER_KEYS.forEach((k) => setValue(`receiver.${k}`, vals[k], { shouldValidate: true, shouldDirty: true }));
    filledFrom.current = rec.id;
    setRenameOk(false);
  };
  const clearFilled = () => {
    RECEIVER_KEYS.forEach((k) => setValue(`receiver.${k}`, ''));
    filledFrom.current = null;
  };
  const receiverPhone = v.receiver?.phone || '';
  const receiverKey = isPhone(receiverPhone) ? phoneKey(receiverPhone) : '';
  useEffect(() => {
    if (!receiverBookId || !receiverKey) { setSaved(null); return undefined; }
    let live = true;
    setLookingUp(true);
    findReceiver(receiverBookId, receiverPhone)
      .then((rec) => {
        if (!live) return;
        setSaved(rec);
        setRenameOk(false);
        if (rec && (!getValues('receiver.name') || filledFrom.current)) {
          fillFrom(rec);
          toast.info(`Saved receiver found: ${rec.name}`);
        } else if (!rec && filledFrom.current) {
          // The number changed from a saved receiver to a new one: do not carry the old person's details.
          clearFilled();
        }
      })
      .catch(() => { if (live) setSaved(null); })
      .finally(() => { if (live) setLookingUp(false); });
    return () => { live = false; };
    // eslint-disable-next-line
  }, [receiverKey, receiverBookId]);

  // Phone suggestions: this customer's saved receivers, loaded once and matched as the digits are typed.
  const [book, setBook] = useState([]);
  useEffect(() => {
    if (!receiverBookId) { setBook([]); return undefined; }
    let live = true;
    listReceivers(receiverBookId).then((rows) => { if (live) setBook(rows); }).catch(() => { if (live) setBook([]); });
    return () => { live = false; };
  }, [receiverBookId, created]);

  // Saved senders: the same phone-first search on the sender step.
  const [senders, setSenders] = useState([]);
  useEffect(() => {
    if (!senderBookId) { setSenders([]); return undefined; }
    let live = true;
    listReceivers(senderBookId).then((rows) => { if (live) setSenders(rows); }).catch(() => { if (live) setSenders([]); });
    return () => { live = false; };
  }, [senderBookId, created]);
  const senderPhone = v.sender?.phone || '';
  const senderNeedle = senderPhone.replace(/\D/g, '').replace(/^(0092|92|0)/, '');
  const senderMatch = senderNeedle.length === 10 ? senders.find((r) => r.phone_key === senderNeedle) : null;
  const senderFilled = senderMatch && sameName(v.sender?.name || '', senderMatch.name) && (v.sender?.address || '') === senderMatch.address;
  const senderSuggestions = senderNeedle.length >= 3 && !senderFilled
    ? senders
      .filter((r) => (r.phone_key || '').includes(senderNeedle))
      .sort((a, b) => Number(b.phone_key.startsWith(senderNeedle)) - Number(a.phone_key.startsWith(senderNeedle)))
      .slice(0, 6)
    : [];
  const pickSender = (rec) => {
    setValue('sender.phone', rec.phone, { shouldValidate: true, shouldDirty: true });
    setValue('sender.name', rec.name, { shouldValidate: true, shouldDirty: true });
    setValue('sender.address', rec.address, { shouldValidate: true, shouldDirty: true });
    setValue('sender.city', rec.city, { shouldValidate: true, shouldDirty: true });
    toast.success(`Saved sender ${rec.name} filled in`);
  };
  // A full number that is already saved fills an empty sender form by itself.
  useEffect(() => {
    if (senderMatch && !getValues('sender.name')) pickSender(senderMatch);
    // eslint-disable-next-line
  }, [senderMatch?.id]);
  const senderHint = senderFilled ? `Saved sender: ${senderMatch.name} (${senderMatch.shipments_count || 0} earlier shipment${senderMatch.shipments_count === 1 ? '' : 's'})`
    : senderNeedle.length === 10 && !senderMatch ? 'New sender: saved when you book' : 'Type the phone first: saved senders appear as you type';
  // 0300 1234567, +92 300 1234567 and 923001234567 all search as "3001234567".
  const needle = receiverPhone.replace(/\D/g, '').replace(/^(0092|92|0)/, '');
  const suggestions = needle.length >= 3 && !(saved && filledFrom.current === saved.id)
    ? book
      .filter((r) => (r.phone_key || '').includes(needle))
      .sort((a, b) => Number(b.phone_key.startsWith(needle)) - Number(a.phone_key.startsWith(needle)))
      .slice(0, 6)
    : [];
  const pickSuggestion = (rec) => {
    setValue('receiver.phone', rec.phone, { shouldValidate: true, shouldDirty: true });
    fillFrom(rec);
    setSaved(rec);
    toast.success(`Saved receiver ${rec.name} filled in`);
  };

  // Same CNIC already saved under a different number: warn, do not block (one person can have two numbers).
  const receiverCnic = v.receiver?.cnic || '';
  useEffect(() => {
    if (!receiverBookId || !CNIC_PATTERN.test(receiverCnic)) { setCnicClash(null); return undefined; }
    let live = true;
    findReceiverByCnic(receiverBookId, receiverCnic, receiverPhone).then((x) => { if (live) setCnicClash(x); }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line
  }, [receiverCnic, receiverBookId, receiverKey]);

  const nameClash = saved && !renameOk && v.receiver?.name && !sameName(v.receiver.name, saved.name);

  const applyProductType = (value) => {
    setValue('productType', value, { shouldValidate: true, shouldDirty: true });
    const t = PRODUCT_TYPES.find((p) => p.value === value) || {};
    const items = getValues('items');
    if (t.document && items.length === 1 && !items[0].name) setValue('items.0', { ...items[0], name: 'Documents', unit: 'Envelope' }, { shouldValidate: true });
    if (t.document && getValues('packaging') === 'none') setValue('packaging', 'flyer');
    if (t.fragile && getValues('packaging') === 'none') setValue('packaging', 'fragile');
    if (t.insure) setValue('insurance', true);
  };

  const runRules = (forStep) => {
    const issues = crossRules(getValues(), ctx).filter((i) => forStep == null || i.step === forStep);
    issues.forEach((i) => setError(i.path, { type: 'rule', message: i.message }, { shouldFocus: true }));
    return issues;
  };

  // Every step opens at the top of the form, not where the previous one was scrolled to.
  const formTop = useRef(null);
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) { firstStep.current = false; return; }
    if (onePage) { document.getElementById(`booking-sec-${step}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const y = (formTop.current?.getBoundingClientRect().top ?? 0) + window.scrollY - 80;
    window.scrollTo({ top: Math.max(y, 0), behavior: 'smooth' });
  }, [step]);

  const next = async () => {
    const ok = await trigger(STEPS[step].fields, { shouldFocus: true });
    const issues = runRules(step);
    if (ok && !issues.length) setStep((s) => Math.min(s + 1, LAST));
    else toast.error('Please fix the highlighted fields');
  };

  const [booking, setBooking] = useState(false);
  const [bookError, setBookError] = useState(null); // the server's real reason when booking fails
  const onSubmit = async (data) => {
    const issues = runRules();
    if (issues.length) {
      setStep(issues[0].step);
      toast.error(`${STEPS[issues[0].step].title}: ${issues[0].message}`);
      return;
    }
    const { method, channel, reference, received } = data.payment;
    const payment = data.paymentType === 'topay' ? null : {
      method,
      channel: method === 'online' ? channel : '',
      reference: method === 'online' ? reference : '',
      received: method === 'cash' ? Number(received) : 0,
      change: method === 'cash' ? Math.max(Number(received) - due, 0) : 0,
    };
    let shipment;
    setBooking(true);
    try {
      // The server prices the booking and assigns the AWB; the draft stays until it succeeds.
      setBookError(null);
      shipment = await createShipment({ ...data, payment });
    } catch (e) {
      toast.error(e.message);
      setBookError(e);
      return;
    } finally {
      setBooking(false);
    }
    // Keep the receiver for next time. The shipment is already booked, so a failure here only warns.
    // The server saved the sender and the receiver in the address book with the booking.
    writeDraft(draftKey, null);
    setCreated(shipment);
    toast.success(`Shipment ${shipment.awb} booked`);
  };
  const onInvalid = (errs) => {
    const first = STEPS.findIndex((s) => s.fields.some((f) => get(errs, f)));
    if (first >= 0) setStep(first);
    if (onePage && first >= 0) document.getElementById(`booking-sec-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast.error('Some steps have errors. Check the highlighted fields.');
  };
  // Enter moves to the next step; only the Review step books the shipment.
  const onFormSubmit = (e) => {
    if (onePage) {
      if (e.nativeEvent?.submitter?.dataset?.book !== 'yes') { e.preventDefault(); return; }
      handleSubmit(onSubmit, onInvalid)(e);
      return;
    }
    if (step < LAST) { e.preventDefault(); next(); return; }
    handleSubmit(onSubmit, onInvalid)(e);
  };

  const duplicate = useMemo(() => shipments.find((s) => (
    s.merchantId === merchantId && phoneKey(s.receiver.phone) === phoneKey(v.receiver.phone) && s.status !== 'Cancelled'
    && Date.now() - new Date(s.createdAt).getTime() < DUPLICATE_WINDOW
  )), [shipments, merchantId, v.receiver.phone]);

  if (created) {
    const pay = created.payment;
    const labels = Array.from({ length: created.parcel.pieces }, (_, i) => ({ ...created, pieceNo: i + 1 }));
    return (
      <div className="mx-auto max-w-lg">
        <Card>
          <div className="py-6 text-center">
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-primary"><CheckCircle2 size={28} aria-hidden /></span>
            <h1 className="text-lg font-bold">Shipment booked</h1>
            <p className="mt-1 text-sm text-ink-muted">Tracking number</p>
            <p className="text-2xl font-black tracking-wide">{created.awb}</p>
            <p className="mt-2 text-sm">Delivery charges: <b>{fmtCurrency(created.charges.total, created.currency)}</b> ({created.payTerm ? paymentTermLabel(created.payTerm) : paymentTypeLabel(created.paymentType)})</p>
            {pay?.method === 'cash' && <p className="text-sm">Cash received {fmtCurrency(pay.received, created.currency)}, change <b>{fmtCurrency(pay.change, created.currency)}</b></p>}
            {pay && pay.method !== 'cash' && <p className="text-sm">{pay.status}{pay.reference ? ` (${pay.channel} ${pay.reference})` : ''}</p>}
            {created.toPay > 0 && <p className="text-sm font-semibold text-danger">Rider collects {fmtCurrency(created.toPay, created.currency)} from the receiver</p>}
            {created.cod > 0 && <p className="text-sm font-semibold text-danger">COD: {fmtCurrency(created.cod, created.currency)}</p>}
            <p className="mt-2 text-xs text-ink-muted">The receiver gets the tracking link by SMS on {created.receiver.phone}.</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button type="button" className="btn-primary" onClick={() => setPrinting(true)}><Printer size={15} aria-hidden /> Print {labels.length > 1 ? `${labels.length} labels` : 'label'}</button>
              <Link className="btn-outline" to={`/shipments/${created.id}`}>View shipment</Link>
              <a className="btn-outline" href={`/track/${created.awb}`} target="_blank" rel="noreferrer">Public tracking</a>
              <button type="button" className="btn-ghost" onClick={() => { setCreated(null); startFresh(); }}>Book another</button>
            </div>
          </div>
        </Card>
        <LabelPrintModal open={printing} rows={labels} onClose={() => setPrinting(false)} />
      </div>
    );
  }

  const totalQty = sum(v.items, (i) => i.qty);
  const vol = volumetricWeight(v.length, v.width, v.height);
  const method = v.payment.method;
  const change = method === 'cash' && Number(v.payment.received) >= due ? Number(v.payment.received) - due : 0;
  const collectNow = v.paymentType !== 'topay' && ['cash', 'online'].includes(method);

  const layoutActions = (
          <>
          {restored && onePage && (
            <span className="flex items-center gap-2 rounded-xl border border-line bg-white px-3 py-1.5 text-xs">
              Unfinished booking restored
              <button type="button" className="font-semibold text-ink underline-offset-2 hover:underline" onClick={startFresh}>Start fresh</button>
            </span>
          )}
          <div className="inline-flex rounded-xl border border-line bg-white p-0.5 text-xs" role="group" aria-label="Form layout">
            {[[true, 'One page'], [false, 'Step by step']].map(([one, label]) => (
              <button key={label} type="button" aria-pressed={onePage === one} onClick={() => chooseLayout(one)} className={clsx('rounded-lg px-2.5 py-1 font-semibold transition', onePage === one ? 'bg-primary text-ink shadow-sm' : 'text-ink-muted hover:text-ink')}>{label}</button>
            ))}
          </div>
          </>
  );

  return (
    <div>
      {onePage ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg text-ink">Create Shipment</h1>
          <div className="flex flex-wrap items-center gap-2">{layoutActions}</div>
        </div>
      ) : (
      <PageHeader
        title="Create Shipment"
        subtitle="The tracking number is generated when you confirm the booking."
        actions={layoutActions}
      />
      )}

      {restored && !onePage && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-white px-3 py-2 text-sm">
          <span>Your unfinished booking was restored.</span>
          <button type="button" className="btn-outline btn-sm" onClick={startFresh}>Start fresh</button>
        </div>
      )}
      {/* Full width so all seven steps fit on one line on desktop. */}
      <div ref={formTop} className={clsx('card mb-4 px-4 py-3', onePage && 'hidden')}><Stepper steps={STEPS.map((s) => s.title)} current={step} onStepClick={setStep} /></div>
      <div className={clsx('grid items-start gap-4', !onePage && 'lg:grid-cols-3')}>
        <form
          onSubmit={onFormSubmit}
          noValidate
          className={clsx(
            'min-w-0',
            onePage
              ? 'space-y-2 text-[12.5px] [&_.btn-sm]:!py-1 [&_.btn-sm]:!text-xs [&_.choice-card]:!gap-0 [&_.choice-card]:!px-2 [&_.choice-card]:!py-1.5 [&_.choice-card]:!text-xs [&_.field-hint]:hidden [&_.gap-3]:!gap-2 [&_.gap-y-5]:!gap-y-1.5 [&_.input]:!h-8 [&_.input]:!rounded-lg [&_.input]:!px-2.5 [&_.input]:!py-0.5 [&_.input]:!text-[12.5px] [&_.label]:!mb-0.5 [&_.label]:!text-[11px] [&_.space-y-4>*+*]:!mt-1.5 [&_.space-y-5>*+*]:!mt-1.5 [&_.text-sm]:!text-[12.5px] [&_textarea.input]:!h-auto'
              : 'card lg:col-span-2',
          )}
        >
          {!onePage && (
            <div className="border-b border-line px-5 py-4 sm:px-6">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Step {step + 1} of {STEPS.length}</p>
              <h2 className="mt-1 text-lg font-semibold text-ink">{STEPS[step].title}</h2>
              <p className="mt-0.5 text-sm text-ink-muted">{STEPS[step].desc}</p>
            </div>
          )}
          <div className={onePage ? 'gap-2 md:columns-2 xl:columns-3 2xl:columns-4 [&>section]:mb-2 [&>section]:break-inside-avoid' : 'px-5 py-5 sm:px-6'}>
            {show(0) && (<Section n={0} onePage={onePage}>
              <div className="space-y-5">
                {!isMerchant && (
                  <fieldset>
                    <legend className="label">Booking type</legend>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ['retail', 'Retail', 'Walk-in, no account', Store],
                        ['corporate', 'Corporate', 'Customer account', Building2],
                      ].map(([value, title, hint, Icon]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => chooseType(value)}
                          aria-pressed={v.bookingType === value}
                          className={clsx(
                            'flex items-center gap-2.5 rounded-xl border px-3 py-2 text-start text-sm transition',
                            v.bookingType === value ? 'border-primary-hover bg-primary-light ring-1 ring-primary-hover' : 'border-line hover:bg-surface',
                          )}
                        >
                          <span className={clsx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', v.bookingType === value ? 'bg-primary text-ink' : 'bg-surface text-ink-muted')}><Icon size={18} aria-hidden /></span>
                          <span>
                            <span className="flex items-center gap-2 font-semibold">{title}{value === 'retail' && <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-ink-muted ring-1 ring-line">Default</span>}</span>
                            <span className="block text-xs text-ink-muted">{hint}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </fieldset>
                )}
                {!isMerchant && !retail && (
                  <div>
                    <Field label="Merchant / customer" name="merchantId" register={register} errors={errors} required>
                      <select id="merchantId" className={clsx('input', errors.merchantId && 'input-error')} value={merchantId} onChange={(e) => (e.target.value === '__new__' ? addCustomer() : applyMerchant(e.target.value))}>
                        <option value="">{bookable.length ? 'Select...' : 'No customers yet'}</option>
                        {bookable.map((m) => <option key={m.id} value={m.id}>{m.name}{m.accountNo ? ` - ${m.accountNo}` : ''} ({m.city})</option>)}
                        {canAddCustomer && <option value="__new__">+ Add new customer...</option>}
                      </select>
                    </Field>
                    {canAddCustomer && (
                      <button type="button" className="mt-1.5 inline-flex items-center gap-1 text-sm font-medium text-ink hover:underline" onClick={addCustomer}>
                        <Plus size={14} aria-hidden /> Add new customer
                      </button>
                    )}
                  </div>
                )}
                {plans.length > 0 && (
                  <OptionPicker
                    legend="Shipping plan"
                    all={SHIPPING_PLANS}
                    allowed={plans.map((x) => x.value)}
                    value={v.plan}
                    onPick={applyPlan}
                  />
                )}
                {terms.length > 0 && (
                  <OptionPicker
                    legend="Payment type"
                    all={PAYMENT_TERMS}
                    allowed={terms.map((x) => x.value)}
                    value={v.payTerm}
                    onPick={applyTerm}
                  />
                )}
                {merchant?.pickups?.length > 0 && (
                  <div>
                    <label htmlFor="pickup" className="label">Pickup location</label>
                    <select
                      id="pickup"
                      className="input"
                      onChange={(e) => {
                        const p = merchant.pickups.find((x) => x.id === e.target.value);
                        if (p) { setValue('sender.address', p.address, { shouldValidate: true }); setValue('sender.city', p.city, { shouldValidate: true }); }
                      }}
                    >
                      {merchant.pickups.map((p) => <option key={p.id} value={p.id}>{p.label} - {p.address}</option>)}
                    </select>
                  </div>
                )}
                <SenderForm register={register} errors={errors} phoneHint={senderHint} suggestions={senderSuggestions} digits={senderNeedle} typed={senderPhone} onPick={pickSender} />
              </div>
            </Section>)}

            {show(1) && (<Section n={1} onePage={onePage}>
              <div className="space-y-5">
                {merchant?.receivers?.length > 0 && (
                  <div>
                    <label htmlFor="saved" className="label">Saved receiver</label>
                    <select
                      id="saved"
                      className="input"
                      defaultValue=""
                      onChange={(e) => {
                        const r = merchant.receivers.find((x) => x.id === e.target.value);
                        if (r) ['name', 'phone', 'address', 'city', 'cnic', 'zone'].forEach((k) => r[k] && setValue(`receiver.${k}`, r[k], { shouldValidate: true }));
                      }}
                    >
                      <option value="">Choose from address book...</option>
                      {merchant.receivers.map((r) => <option key={r.id} value={r.id}>{r.name} - {r.city}</option>)}
                    </select>
                  </div>
                )}
                <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                  <Field
                    label="Phone"
                    name="receiver.phone"
                    register={register}
                    errors={errors}
                    required
                    {...phoneInputProps}
                    autoComplete="off"
                    format={cleanPhoneInput}
                    hint={lookingUp ? 'Checking saved receivers...' : saved ? `Saved receiver: ${saved.name} (${saved.shipments_count} earlier shipment${saved.shipments_count === 1 ? '' : 's'})` : receiverKey ? 'New receiver: saved when you book' : 'Saved receivers are found by phone'}
                  />
                  {showAlt ? (
                    <Field label="Second phone" name="receiver.altPhone" register={register} errors={errors} {...phoneInputProps} placeholder="Receiver's other number, e.g. 0321 7654321" format={cleanPhoneInput} />
                  ) : <div className="hidden sm:block" />}
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-primary-hover"
                      checked={showAlt}
                      onChange={(e) => {
                        setHasAlt(e.target.checked);
                        if (!e.target.checked) setValue('receiver.altPhone', '', { shouldValidate: true, shouldDirty: true });
                      }}
                    />
                    Receiver has a second phone number
                  </label>
                </div>
                <ContactSuggestions rows={suggestions} digits={needle} typed={receiverPhone} label="receiver" onPick={pickSuggestion} />
                {needle.length >= 3 && !suggestions.length && !saved && !lookingUp && (
                  <p className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2 text-sm">
                    <UserPlus size={16} aria-hidden /> <span><b>New receiver.</b> Saved when you book.</span>
                  </p>
                )}
                {nameClash && (
                  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/40 bg-danger-light px-3 py-2 text-sm text-danger-dark">
                    <span className="flex items-center gap-2"><AlertTriangle size={16} aria-hidden /> This number is already saved for <b>{saved.name}</b>{saved.city ? `, ${saved.city}` : ''}.</span>
                    <span className="flex gap-2">
                      <button type="button" className="btn-primary btn-sm" onClick={() => { fillFrom(saved); toast.success('Saved details filled in'); }}>Use saved details</button>
                      <button type="button" className="btn-outline btn-sm" onClick={() => { setRenameOk(true); trigger('receiver.name'); toast.info(`The saved name will change to "${getValues('receiver.name')}" when you book`); }}>Update saved name</button>
                    </span>
                  </div>
                )}
                {saved && !nameClash && filledFrom.current === saved.id && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-primary-light px-3 py-2 text-sm">
                    <span className="flex items-center gap-2"><UserCheck size={16} aria-hidden /> Saved receiver <b>{saved.name}</b> filled in. Check the address before continuing.</span>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => { clearFilled(); toast.info('Fields cleared'); }}>Clear</button>
                  </div>
                )}
                {cnicClash && (
                  <Notice tone="warn">CNIC {receiverCnic} is already saved for <b>{cnicClash.name}</b> ({cnicClash.phone}). Make sure this is the same person.</Notice>
                )}
                <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                  <Field label="Full name" name="receiver.name" register={register} errors={errors} required placeholder="Receiver's full name, e.g. Sara Ahmed" maxLength={80} />
                  <Field
                    label="CNIC"
                    name="receiver.cnic"
                    register={() => register('receiver.cnic', { onChange: (e) => setValue('receiver.cnic', formatCnic(e.target.value)) })}
                    errors={errors}
                    required
                    inputMode="numeric"
                    placeholder="35202-1234567-1"
                    hint="Pakistani CNIC, 13 digits. Dashes are added as you type"
                  />
                  <Field label="Complete address" name="receiver.address" register={register} errors={errors} required placeholder="House / flat no., street, block, area, e.g. House 12, Street 4, Block B, Gulberg" maxLength={250} className="sm:col-span-2" />
                  <Field label="Nearest landmark" name="receiver.landmark" register={register} errors={errors} placeholder="Optional, e.g. near Jamia Masjid / opposite Bank Alfalah" maxLength={120} className="sm:col-span-2" />
                </div>
                <div className="grid gap-x-4 gap-y-5 sm:grid-cols-3">
                  <Field label="City" name="receiver.city" register={register} errors={errors} required>
                    <select id="receiver.city" className={clsx('input', errors.receiver?.city && 'input-error')} {...register('receiver.city')}>
                      <option value="">Select...</option>
                      <CityOptions />
                    </select>
                  </Field>
                  <Field label="Zone" name="receiver.zone" register={register} errors={errors} required={zones.length > 0}>
                    {/* Controlled so a zone filled together with its city still shows once the options render. */}
                    <select id="receiver.zone" disabled={!destCity || !zones.length} className={clsx('input', errors.receiver?.zone && 'input-error')} {...register('receiver.zone')} value={v.receiver.zone}>
                      <option value="">{!destCity ? 'Choose a city first' : zones.length ? 'Select...' : 'Whole city'}</option>
                      {zones.map((z) => <option key={z.value} value={z.value}>{z.side} - {z.areas}</option>)}
                    </select>
                  </Field>
                  <div>
                    <label htmlFor="region" className="label">Region</label>
                    <input id="region" className="input bg-surface" readOnly tabIndex={-1} value={destInfo ? `${destInfo.region}${destInfo.remote ? ' (remote area)' : ''}` : ''} placeholder="Set from city" />
                  </div>
                </div>
                {crossBorder && <Notice>Cross-border lane: this ships as International and charges and COD are in {currency}.</Notice>}
              </div>
            </Section>)}

            {show(2) && (<Section n={2} onePage={onePage}>
              <div className="space-y-4">
                <Field label="Product type" name="productType" register={register} errors={errors} required hint={type.hint}>
                  <select id="productType" className={clsx('input', errors.productType && 'input-error')} value={v.productType} onChange={(e) => applyProductType(e.target.value)}>
                    {PRODUCT_TYPES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                  </select>
                </Field>
                {type.liquid && <Notice tone="warn">Liquids must be in sealed, leak-proof containers.</Notice>}
                {type.mustInsure && <Notice>Valuables are insured automatically. Enter the real price so the cover is correct.</Notice>}

                <div className="space-y-5">
                  {fields.map((f, i) => {
                    const e = errors.items?.[i] || {};
                    const it = v.items[i] || {};
                    return (
                      <fieldset key={f.id} className={clsx('rounded-lg border border-line', onePage ? 'p-2' : 'p-3')}>
                        <div className={clsx('flex items-center justify-between', onePage ? 'mb-1' : 'mb-2')}>
                          <legend className="text-sm font-semibold">Product {i + 1}</legend>
                          <span className="flex gap-1">
                            <button type="button" className="btn-ghost btn-sm" onClick={() => insert(i + 1, { ...getValues(`items.${i}`) })} title="Add a copy of this product"><Copy size={13} aria-hidden /> Add similar</button>
                            <button type="button" className="btn-ghost btn-sm !px-2" disabled={fields.length === 1} onClick={() => remove(i)} aria-label={`Remove product ${i + 1}`}><Trash2 size={14} /></button>
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-12">
                          <div className="col-span-2 sm:col-span-6">
                            <label htmlFor={`items.${i}.name`} className="label">Product name<span className="text-danger"> *</span></label>
                            <input id={`items.${i}.name`} placeholder="e.g. Cotton kurta, size M" className={clsx('input', e.name && 'input-error')} {...register(`items.${i}.name`)} />
                            <FieldError message={e.name?.message} />
                          </div>
                          <div className={crossBorder ? 'sm:col-span-3' : 'col-span-2 sm:col-span-6'}>
                            <label htmlFor={`items.${i}.sku`} className="label">SKU / order no.</label>
                            <input id={`items.${i}.sku`} placeholder="Optional, e.g. KRT-M-01" className={clsx('input', e.sku && 'input-error')} {...register(`items.${i}.sku`)} />
                            <FieldError message={e.sku?.message} />
                          </div>
                          {crossBorder && (
                            <div className="sm:col-span-3">
                              <label htmlFor={`items.${i}.hsCode`} className="label">HS code<span className="text-danger"> *</span></label>
                              <input id={`items.${i}.hsCode`} placeholder="e.g. 6204.42" className={clsx('input', e.hsCode && 'input-error')} {...register(`items.${i}.hsCode`)} />
                              <FieldError message={e.hsCode?.message} />
                            </div>
                          )}
                          <div className="sm:col-span-2">
                            <label htmlFor={`items.${i}.qty`} className="label">Qty<span className="text-danger"> *</span></label>
                            <input id={`items.${i}.qty`} type="number" min={1} placeholder="1" className={clsx('input', e.qty && 'input-error')} {...register(`items.${i}.qty`)} />
                            <FieldError message={e.qty?.message} />
                          </div>
                          <div className="sm:col-span-3">
                            <label htmlFor={`items.${i}.unit`} className="label">Unit<span className="text-danger"> *</span></label>
                            <select id={`items.${i}.unit`} className={clsx('input', e.unit && 'input-error')} {...register(`items.${i}.unit`)}>
                              {UNITS.map((u) => <option key={u}>{u}</option>)}
                            </select>
                            <FieldError message={e.unit?.message} />
                          </div>
                          <div className="sm:col-span-3">
                            <label htmlFor={`items.${i}.value`} className="label">Unit price ({currency})<span className="text-danger"> *</span></label>
                            <input id={`items.${i}.value`} type="number" min={0} placeholder="Price of one unit" className={clsx('input', e.value && 'input-error')} {...register(`items.${i}.value`)} />
                            <FieldError message={e.value?.message} />
                          </div>
                          <div className="sm:col-span-4">
                            <p className="label">Line total</p>
                            <p className="input bg-surface tabular-nums">{fmtCurrency((Number(it.qty) || 0) * (Number(it.value) || 0), currency)}</p>
                          </div>
                        </div>
                      </fieldset>
                    );
                  })}
                </div>
                <FieldError message={errors.items?.message || errors.items?.root?.message} />
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2">
                  <button type="button" className="btn-outline btn-sm" onClick={() => append(blankItem())}><Plus size={13} aria-hidden /> Add product</button>
                  <p className="text-sm">{fields.length} product(s), {totalQty} unit(s). Declared value <b className="tabular-nums">{fmtCurrency(v.declaredValue, currency)}</b></p>
                </div>
              </div>
            </Section>)}

            {show(3) && (<Section n={3} onePage={onePage}>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="Pieces (boxes)" name="pieces" type="number" register={register} errors={errors} required placeholder="e.g. 1" hint="One label per piece" />
                  <Field label="Total weight (kg)" name="weight" type="number" step="0.1" register={register} errors={errors} required placeholder="e.g. 0.5" />
                  <Field label="Packaging" name="packaging" register={register} errors={errors} className="col-span-2">
                    <select id="packaging" className="input" {...register('packaging')}>
                      {PACKAGING.map((p) => <option key={p.value} value={p.value}>{p.label}{p.fee ? ` (Rs ${p.fee})` : ''}</option>)}
                    </select>
                  </Field>
                </div>
                {Number(v.weight) > DIMS_ABOVE_KG ? (
                  <div className="grid grid-cols-3 gap-3">
                    <Field label="Length (cm)" name="length" type="number" register={register} errors={errors} required placeholder="e.g. 30" min="1" />
                    <Field label="Width (cm)" name="width" type="number" register={register} errors={errors} required placeholder="e.g. 20" min="1" />
                    <Field label="Height (cm)" name="height" type="number" register={register} errors={errors} required placeholder="e.g. 15" min="1" />
                  </div>
                ) : (
                  <p className="field-hint text-xs text-ink-muted">Up to {DIMS_ABOVE_KG} kg the size is not needed. Above {DIMS_ABOVE_KG} kg, length, width and height are required.</p>
                )}
                {onePage ? (
                  <p className="rounded-lg bg-surface px-2.5 py-1.5 text-[11.5px] text-ink-muted">
                    Actual <b className="text-ink">{Number(v.weight) || 0} kg</b> · Volumetric <b className="text-ink">{Math.round(vol * 100) / 100} kg</b> · Chargeable <b className="text-ink">{q ? q.chargeableWeight : '-'} kg</b>
                  </p>
                ) : (
                <div className="grid grid-cols-3 gap-2 rounded-lg bg-surface p-3 text-center text-sm">
                  <div><p className="text-xs text-ink-muted">Actual</p><p className="font-semibold">{Number(v.weight) || 0} kg</p></div>
                  <div><p className="text-xs text-ink-muted">Volumetric (LxWxH / 5000)</p><p className="font-semibold">{Math.round(vol * 100) / 100} kg</p></div>
                  <div><p className="text-xs text-ink-muted">Chargeable</p><p className="font-bold">{q ? q.chargeableWeight : '-'} kg</p></div>
                </div>
                )}
                {type.fragile && v.packaging !== 'fragile' && <Notice tone="warn">Fragile goods without Fragile wrap are not covered for breakage.</Notice>}
              </div>
            </Section>)}

            {show(4) && (<Section n={4} onePage={onePage}>
              <div className="space-y-5">
                <fieldset>
                  <legend className="label">Service type<span className="text-danger"> *</span></legend>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {SERVICES.map((s) => {
                      const planLocked = !crossBorder && activePlan?.service && s.value !== activePlan.service;
                      const disabled = crossBorder ? s.value !== 'international' : s.value === 'international' || planLocked;
                      return (
                        <ChoiceCard
                          key={s.value}
                          name="service"
                          value={s.value}
                          register={register}
                          checked={v.service === s.value}
                          disabled={disabled}
                          title={s.label}
                          hint={`${s.days} day${s.days > 1 ? 's' : ''}${servicePrices[s.value] && !disabled ? ` - ${fmtCurrency(servicePrices[s.value], currency)}` : ''}`}
                        />
                      );
                    })}
                  </div>
                  <FieldError message={errors.service?.message} />
                </fieldset>

                {/* Payment type is not asked here: Retail is prepaid, Corporate uses the account's payment type (Sender section). */}

                <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                  {v.paymentType === 'cod' && (
                    <Field
                      label={`COD amount (${currency})`}
                      name="cod"
                      type="number"
                      register={register}
                      errors={errors}
                      required
                      placeholder="Amount the rider collects, e.g. 3500"
                      hint={v.declaredValue > 0 ? `Goods value is ${fmtCurrency(v.declaredValue, currency)}` : undefined}
                    />
                  )}
                  {!isMerchant && (
                    <Field label="Courier" name="courier" register={register} errors={errors}>
                      <select id="courier" className="input" {...register('courier')}>
                        {COURIER_NAMES.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </Field>
                  )}
                </div>
                <div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4 accent-primary-hover" disabled={type.mustInsure} {...register('insurance')} />
                    Insure parcel ({rateCard.insurancePct}% of declared value{v.declaredValue > 0 ? `, ${fmtCurrency((v.declaredValue * rateCard.insurancePct) / 100, currency)}` : ''})
                  </label>
                  <FieldError message={errors.insurance?.message} />
                </div>
                <Field label="Delivery instructions" name="notes" register={register} errors={errors}>
                  <textarea id="notes" rows={onePage ? 1 : 2} className={clsx('input', errors.notes && 'input-error')} placeholder="Call before delivery, office hours only, handle with care..." {...register('notes')} />
                </Field>
              </div>
            </Section>)}

            {show(5) && (<Section n={5} onePage={onePage}>{v.paymentType === 'topay' ? (
              <div className="space-y-5">
                <Notice>To Pay booking: nothing is collected now. The rider collects the delivery charges from the receiver at the door.</Notice>
                <div className="flex items-baseline justify-between rounded-lg bg-surface p-3">
                  <span className="text-sm">Rider collects at delivery</span>
                  <span className="text-2xl font-black tabular-nums">{fmtCurrency(due, currency)}</span>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-baseline justify-between rounded-lg bg-surface p-3">
                  <span className="text-sm">Delivery charges due</span>
                  <span className="text-2xl font-black tabular-nums">{fmtCurrency(due, currency)}</span>
                </div>
                <fieldset>
                  <legend className="label">Payment method<span className="text-danger"> *</span></legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {methods.map((m) => {
                      const noCredit = m.value === 'credit' && (!merchant || credit.available < duePKR);
                      const hint = m.value === 'credit' && merchant ? `Available ${fmtCurrency(credit.available)} of ${fmtCurrency(credit.limit)}` : m.hint;
                      return <ChoiceCard key={m.value} name="payment.method" value={m.value} register={register} checked={method === m.value} disabled={noCredit} title={m.label} hint={onePage ? undefined : hint} icon={METHOD_ICONS[m.value]} />;
                    })}
                  </div>
                  <FieldError message={errors.payment?.method?.message} />
                </fieldset>

                {method === 'cash' && (
                  <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                    <div>
                      <label htmlFor="payment.received" className="label">Cash received ({currency})<span className="text-danger"> *</span></label>
                      <div className="flex gap-2">
                        <input id="payment.received" type="number" min={0} placeholder="Cash given by the sender" className={clsx('input', errors.payment?.received && 'input-error')} {...register('payment.received')} />
                        <button type="button" className="btn-outline whitespace-nowrap" onClick={() => setValue('payment.received', String(due), { shouldValidate: true })}>Exact</button>
                      </div>
                      <FieldError message={errors.payment?.received?.message} />
                    </div>
                    <div>
                      <p className="label">Change to return</p>
                      <p className="input bg-surface font-bold tabular-nums">{fmtCurrency(change, currency)}</p>
                    </div>
                  </div>
                )}
                {method === 'online' && (
                  <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                    <Field label="Channel" name="payment.channel" register={register} errors={errors} required>
                      <select id="payment.channel" className={clsx('input', errors.payment?.channel && 'input-error')} {...register('payment.channel')}>
                        <option value="">Select...</option>
                        {ONLINE_CHANNELS.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </Field>
                    <Field label="Transaction ID" name="payment.reference" register={register} errors={errors} required placeholder="e.g. TRX88213409" />
                  </div>
                )}
                {method === 'credit' && merchant && (
                  <dl className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3 text-sm sm:grid-cols-4">
                    <div><dt className="text-xs text-ink-muted">Credit limit</dt><dd className="font-semibold">{fmtCurrency(credit.limit)}</dd></div>
                    <div><dt className="text-xs text-ink-muted">Outstanding</dt><dd className="font-semibold">{fmtCurrency(credit.outstanding)}</dd></div>
                    <div><dt className="text-xs text-ink-muted">Available</dt><dd className="font-semibold">{fmtCurrency(credit.available)}</dd></div>
                    <div><dt className="text-xs text-ink-muted">After booking</dt><dd className="font-semibold">{fmtCurrency(credit.available - duePKR)}</dd></div>
                  </dl>
                )}
                {method === 'cod-deduct' && (
                  <Notice>{fmtCurrency(due, currency)} is deducted from the COD of {fmtCurrency(v.cod, currency)}. The sender receives {fmtCurrency(Math.max(Number(v.cod) - due, 0), currency)} at settlement.</Notice>
                )}
              </div>
            )}</Section>)}

            {!onePage && step === 6 && (
              <div className="space-y-5">
                {duplicate && (
                  <Notice tone="warn">
                    <Link className="font-semibold underline" to={`/shipments/${duplicate.id}`}>{duplicate.awb}</Link> was booked for this receiver in the last 30 minutes. Make sure this is not a duplicate.
                  </Notice>
                )}
                <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                  <ReviewBlock title="Sender" step={0} onEdit={setStep}>
                    <p className="text-xs font-semibold uppercase text-ink-muted">{retail ? 'Retail (walk-in)' : `Corporate${merchant ? ` · ${merchant.name}` : ''}`}</p>
                    <p className="font-medium">{v.sender.name}</p><p>{v.sender.address}, {v.sender.city}</p><p>{v.sender.phone}</p>
                  </ReviewBlock>
                  <ReviewBlock title="Receiver" step={1} onEdit={setStep}>
                    <p className="font-medium">{v.receiver.name}</p>
                    <p>{v.receiver.address}{v.receiver.landmark ? ` (near ${v.receiver.landmark})` : ''}</p>
                    <p>{v.receiver.zone}, {destInfo?.region}</p>
                    <p>{v.receiver.phone}{v.receiver.altPhone ? ` / ${v.receiver.altPhone}` : ''}</p>
                    <p className="text-ink-muted">CNIC: {v.receiver.cnic}</p>
                  </ReviewBlock>
                  <ReviewBlock title={`Products (${productTypeLabel(v.productType)})`} step={2} onEdit={setStep}>
                    <ul>{v.items.map((i, idx) => <li key={idx} className="flex justify-between gap-2"><span className="truncate">{i.qty} {i.unit} x {i.name}</span><span className="tabular-nums">{fmtCurrency(i.qty * i.value, currency)}</span></li>)}</ul>
                    <p className="border-t border-line pt-1 font-medium">Declared {fmtCurrency(v.declaredValue, currency)}</p>
                  </ReviewBlock>
                  <ReviewBlock title="Package" step={3} onEdit={setStep}>
                    <p>{v.pieces} piece(s), {v.weight} kg{q ? ` (chargeable ${q.chargeableWeight} kg)` : ''}</p>
                    {(Number(v.length) > 0) && <p>{v.length} x {v.width} x {v.height} cm</p>}
                    <p>{PACKAGING.find((p) => p.value === v.packaging)?.label}</p>
                  </ReviewBlock>
                  <ReviewBlock title="Service" step={4} onEdit={setStep}>
                    <p>{serviceLabel(v.service)}, {activeTerm ? activeTerm.label : paymentTypeLabel(v.paymentType)}</p>
                    {v.paymentType === 'cod' && <p className="font-bold text-danger">COD {fmtCurrency(v.cod, currency)}</p>}
                    {v.insurance && <p>Insured</p>}
                    {v.notes && <p className="text-ink-muted">{v.notes}</p>}
                  </ReviewBlock>
                  <ReviewBlock title="Payment" step={5} onEdit={setStep}>
                    {v.paymentType === 'topay' && <p>Receiver pays {fmtCurrency(due, currency)} at delivery</p>}
                    {v.paymentType !== 'topay' && <p>{paymentMethodLabel(method)}: {fmtCurrency(due, currency)}</p>}
                    {method === 'cash' && v.paymentType !== 'topay' && <p>Received {fmtCurrency(v.payment.received, currency)}, change {fmtCurrency(change, currency)}</p>}
                    {method === 'online' && v.paymentType !== 'topay' && <p>{v.payment.channel} - {v.payment.reference}</p>}
                  </ReviewBlock>
                </div>
              </div>
            )}
          </div>
          {bookError && <ServerErrorBox error={bookError} title="The shipment was not booked" onClose={() => setBookError(null)} />}
          {onePage && duplicate && (
            <Notice tone="warn">
              <Link className="font-semibold underline" to={`/shipments/${duplicate.id}`}>{duplicate.awb}</Link> was booked for this receiver in the last 30 minutes. Make sure this is not a duplicate.
            </Notice>
          )}
          {onePage ? (
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-line bg-white/95 py-1.5 pe-20 ps-3 shadow-lift backdrop-blur">
              <div className="min-w-0 flex-1 text-xs text-ink-muted">
                <p className="truncate font-semibold text-ink">
                  {retail ? 'Retail' : merchant ? merchant.name : 'Corporate'}
                  {originCity && destCity ? ` · ${originCity} → ${destCity}` : ''}
                  {q ? ` · Zone ${q.zone} · ${q.chargeableWeight} kg` : ''}
                  {` · ${serviceLabel(v.service)}`}
                  {v.paymentType === 'cod' && Number(v.cod) > 0 ? ` · COD ${fmtCurrency(v.cod, currency)}` : ''}
                </p>
                {q ? (
                  <p className="truncate tabular-nums">
                    {[
                      ['Freight', q.base + q.weight], ['Fuel', q.fuel], ['Remote', q.remote], ['COD fee', q.codFee], ['Insurance', q.insurance], ['Packing', q.packaging], ['Tax', q.tax],
                    ].filter(([, n]) => n).map(([l, n]) => `${l} ${fmtCurrency(n, currency)}`).join(' + ')}
                  </p>
                ) : <p>Choose both cities to see the price.</p>}
              </div>
              <button type="button" className="text-xs font-medium text-ink-muted hover:text-danger" onClick={() => { writeDraft(draftKey, null); navigate('/shipments'); }}>Discard</button>
              {q && <span className="text-sm">Total <b className="text-lg tabular-nums text-ink">{fmtCurrency(due, currency)}</b></span>}
              <button type="submit" data-book="yes" className="btn-primary !py-1.5" disabled={booking}>{booking ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <CheckCircle2 size={15} aria-hidden />} {booking ? 'Booking...' : 'Book shipment'}</button>
            </div>
          ) : (
          <div className="flex items-center justify-between gap-3 border-t border-line bg-surface px-5 py-4 sm:px-6">
            <button type="button" className="btn-outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}><ChevronLeft size={15} aria-hidden /> Back</button>
            {step < LAST
              ? <button key="next" type="submit" className="btn-primary">Next: {STEPS[step + 1].title} <ChevronRight size={15} aria-hidden /></button>
              : <button key="submit" type="submit" className="btn-primary" disabled={booking}>{booking ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <CheckCircle2 size={15} aria-hidden />} {booking ? 'Booking...' : 'Confirm booking'}</button>}
          </div>
          )}
          <div className={clsx('px-5 pb-4 pt-1 text-end sm:px-6', onePage && 'hidden')}><button type="button" className="text-xs font-medium text-ink-muted underline-offset-2 hover:text-danger hover:underline" onClick={() => { writeDraft(draftKey, null); navigate('/shipments'); }}>Discard and exit</button></div>
        </form>

        <Card title="Booking summary" className={clsx('lg:sticky lg:top-20', onePage && 'hidden')}>
          <dl className="mb-3 space-y-1.5 text-sm">
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Booking</dt><dd className="truncate text-end font-medium">{retail ? 'Retail (walk-in)' : merchant ? `Corporate · ${merchant.name}` : 'Corporate'}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Receiver</dt><dd className="truncate text-end font-medium">{v.receiver.name || '-'}{destCity ? `, ${destCity}` : ''}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Products</dt><dd className="text-end">{fields.length} ({totalQty} units)</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Package</dt><dd className="text-end">{v.pieces || 0} pc, {v.weight || 0} kg</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Service</dt><dd className="text-end">{serviceLabel(v.service)}, {activeTerm ? activeTerm.label : paymentTypeLabel(v.paymentType)}</dd></div>
          </dl>
          {!q && <p className="border-t border-line py-6 text-center text-sm text-ink-muted">Choose the sender and receiver cities to see the price.</p>}
          {q && (
            <div className="border-t border-line pt-2">
              <p className="mb-2 text-xs text-ink-muted">{originCity} to {destCity} - Zone {q.zone} - {q.chargeableWeight} kg chargeable{q.areaRule ? ` - ${q.areaRule.value} rate` : ''}</p>
              <PriceLine label="Base freight" value={q.base} currency={currency} />
              <PriceLine label="Extra weight" value={q.weight} currency={currency} />
              <PriceLine label={`Fuel surcharge (${q.fuelPct}%)`} value={q.fuel} currency={currency} />
              <PriceLine label="Remote area" value={q.remote} currency={currency} />
              <PriceLine label="COD fee" value={q.codFee} currency={currency} />
              <PriceLine label="Insurance" value={q.insurance} currency={currency} />
              <PriceLine label="Packaging" value={q.packaging} currency={currency} />
              <PriceLine label={`Tax (${q.taxPct}%)`} value={q.tax} currency={currency} />
              <PriceLine label="Total" value={q.total} currency={currency} bold />
              {q.customRate && <p className="mt-2 rounded bg-primary-light px-2 py-1 text-xs">Custom plan price for this region used as base freight.</p>}
              {!q.customRate && override?.discountPct > 0 && <p className="mt-2 rounded bg-primary-light px-2 py-1 text-xs">Contract discount of {override.discountPct}% applied to freight.</p>}
              <div className="mt-3 space-y-1 rounded-lg bg-surface p-2 text-xs">
                {collectNow && <p className="flex justify-between"><span>Collect now</span><b>{fmtCurrency(due, currency)}</b></p>}
                {v.paymentType !== 'topay' && method === 'credit' && <p>Billed to the account on the monthly invoice</p>}
                {v.paymentType !== 'topay' && method === 'cod-deduct' && <p>Deducted from the COD remittance</p>}
                {v.paymentType === 'topay' && <p className="flex justify-between"><span>Rider collects (To Pay)</span><b>{fmtCurrency(due, currency)}</b></p>}
                {v.paymentType === 'cod' && <p className="flex justify-between"><span>Rider collects (COD)</span><b>{fmtCurrency(v.cod, currency)}</b></p>}
                {v.paymentType !== 'topay' && !method && <p className="text-ink-muted">Payment method is chosen in the Payment step</p>}
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
