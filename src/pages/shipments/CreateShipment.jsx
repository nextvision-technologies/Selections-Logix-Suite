// Multi-step booking: one react-hook-form instance. zod checks each field's shape when moving
// forward; rules that depend on other steps (ID format by country, product restrictions, payment
// amounts) live in crossRules. The summary panel recalculates on every change and an unfinished
// booking is kept as a draft in localStorage.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { RETAIL_BOOK, apiNextCn, findReceiver, findReceiverByCnic, listBanks, listReceivers, senderBook } from '../../lib/api.js';
import CitySelect from '../../components/CitySelect.jsx';
import CustomPlanModal from '../../components/CustomPlanModal.jsx';
import PriceBreakdown from '../../components/PriceBreakdown.jsx';
import ServerErrorBox from '../../components/ServerErrorBox.jsx';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, Banknote, Building2, CheckCircle2, ChevronLeft, ChevronRight, Copy, CreditCard, Gift, HandCoins, Info, Loader2, Pencil, Plus, Printer, Store, Trash2, UserCheck, UserPlus, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { Card, PageHeader, Stepper } from '../../components/ui/index.jsx';
import { FieldError } from '../../components/forms/EntityForm.jsx';
import { useAuth } from '../../store/authStore.js';
import { useData } from '../../store/dataStore.js';
import { useActiveBranch } from '../../hooks/useApp.js';
import { toast } from '../../store/uiStore.js';
import { CITY_MAP, ZONES, cnOf, cnPrefix } from '../../data/geo.js';
import {
  ONLINE_CHANNELS, PACKAGING, PAYMENT_METHODS, PRODUCT_TYPES, SERVICES, freeOfCost,
  SHIPPING_PLANS, codTaxes, planOverride, taxLinesShown, paymentMethodLabel, paymentTerm, paymentTermLabel, shippingPlan, paymentTypeLabel, productTypeLabel, quote, serviceLabel, volumetricWeight,
} from '../../utils/pricing.js';
import { ACCOUNT_MESSAGE, cleanPhoneInput, isAccount, isBusinessName, isPhone, normalizeAccount, phoneInputProps, zCnicOptional, zPhone, zPhoneOptional } from '../../utils/validation.js';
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
    altPhone: zPhoneOptional(),
    cnic: zCnicOptional(), // required for Retail (see crossRules)
    // Retail COD only: the account the COD amount is sent to (required there, see crossRules).
    bankName: z.string().trim().max(80, 'Too long'),
    bankOther: z.any(), // "Other bank" chosen: bankName is typed
    accountTitle: z.string().trim().refine((x) => !x || isBusinessName(x), 'Use letters and numbers only (2-100 characters)'),
    iban: z.string().trim().refine((x) => !x || isAccount(x), ACCOUNT_MESSAGE),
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
    value: num().min(0, 'Cannot be negative'),
    hsCode: z.string().trim(),
  })).min(1, 'Add at least one product'),
  pieces: num().int('Whole number').min(1, 'At least 1').max(5000, 'At most 5000 pieces'),
  weight: num('Weight is required').positive('Weight must be above 0').max(40000, 'At most 40,000 kg per booking'),
  length: z.coerce.number().min(0, 'Cannot be negative').optional(),
  width: z.coerce.number().min(0, 'Cannot be negative').optional(),
  height: z.coerce.number().min(0, 'Cannot be negative').optional(),
  parts: z.array(z.object({ weight: z.any(), length: z.any(), width: z.any(), height: z.any() })), // checked in crossRules
  sameParts: z.boolean(),
  declaredValue: z.coerce.number().min(0),
  packaging: z.string(),
  service: z.string().min(1, 'Choose a service'),
  paymentType: z.enum(['prepaid', 'cod', 'topay']),
  cod: num('Enter an amount').min(0, 'Cannot be negative'),
  insurance: z.boolean(),
  notes: z.string().max(300, 'Keep instructions under 300 characters'),
  codSalesPct: z.any(), codWhtPct: z.any(), // Retail COD, checked in crossRules
  customPlan: z.any(), // Retail, managers only: their own prices and taxes (checked in the popup and on the server)
  payment: z.object({ method: z.string(), channel: z.string(), reference: z.string().trim(), received: z.string() }),
});

const STEPS = [
  { title: 'Sender', desc: 'Who sends it.', fields: ['bookingType', 'merchantId', 'plan', 'payTerm', 'payment.method', 'sender.phone', 'sender.altPhone', 'sender.name', 'sender.cnic', 'sender.city', 'sender.address', 'sender.bankName', 'sender.accountTitle', 'sender.iban'] },
  { title: 'Receiver', desc: 'Phone first: saved receivers fill in.', fields: ['receiver.phone', 'receiver.altPhone', 'receiver.name', 'receiver.cnic', 'receiver.address', 'receiver.landmark', 'receiver.city', 'receiver.zone'] },
  { title: 'Products', desc: 'What is inside and its value.', fields: ['productType', 'items'] },
  { title: 'Package', desc: 'Pieces, weight and size.', fields: ['pieces', 'parts', 'weight', 'length', 'width', 'height', 'packaging'] },
  { title: 'Service', desc: 'Speed and who pays.', fields: ['service', 'paymentType', 'cod', 'codSalesPct', 'codWhtPct', 'insurance', 'notes'] },
  { title: 'Payment', desc: 'How the charges are paid.', fields: ['payment.channel', 'payment.reference', 'payment.received'] },
  { title: 'Review', desc: 'Check, then confirm.', fields: [] },
];
const LAST = STEPS.length - 1;
const DUPLICATE_WINDOW = 30 * 60000;
const DIMS_FROM_KG = 1; // parcels of this weight or more need length, width and height

// Standard, the default, is shown first.
const BOOKING_SERVICES = [...SERVICES].sort((a, b) => Number(b.value === 'economy') - Number(a.value === 'economy'));
const MAX_PIECES = 50; // more needs the Full Truck Load or Cargo plan
const SIZES = [['length', 'Length'], ['width', 'Width'], ['height', 'Height']];
const blankPart = () => ({ weight: '', length: '', width: '', height: '' });
/** The pieces priced one by one, or null for a single piece or a truck / cargo load.
 *  With "same details" ticked, every piece is a copy of the first. */
const activeParts = (v) => {
  const n = Number(v.pieces);
  if (!(n > 1 && n <= MAX_PIECES) || !Number.isInteger(n) || shippingPlan(v.plan)?.heavy) return null;
  return Array.from({ length: n }, (_, i) => v.parts?.[v.sameParts ? 0 : i] || blankPart());
};
const BANK_KEYS = ['bankName', 'bankOther', 'accountTitle', 'iban'];
const OTHER_BANK = '__other__';
const hasPct = (x) => x !== '' && x != null;
const blankItem = () => ({ name: '', value: 0, hsCode: '' });
const blank = (merchantId = '', bookingType = 'retail') => ({
  bookingType,
  merchantId,
  plan: '',
  payTerm: '',
  sender: { name: '', phone: '', altPhone: '', cnic: '', address: '', city: '', bankName: '', bankOther: '', accountTitle: '', iban: '' },
  receiver: { phone: '', altPhone: '', name: '', cnic: '', address: '', landmark: '', city: '', zone: '' },
  productType: 'parcel',
  items: [blankItem()],
  pieces: 1, weight: 0.5, length: '', width: '', height: '', parts: [], sameParts: false, declaredValue: 0, packaging: 'none',
  service: 'economy', paymentType: 'prepaid', cod: 0, insurance: false, notes: '',
  codSalesPct: '', codWhtPct: '', customPlan: null,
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
function crossRules(v, { crossBorder, due, duePKR, credit, currency, saved, renameOk, noRateText, retailCodTax }) {
  const out = [];
  const add = (step, path, message) => out.push({ step, path, message });
  if (v.bookingType !== 'retail' && !v.merchantId) add(0, 'merchantId', 'Choose the corporate customer account');
  if (noRateText) add(0, 'plan', noRateText);
  if (v.bookingType === 'retail' && !v.sender.cnic) add(0, 'sender.cnic', 'CNIC is required');
  if (v.bookingType === 'retail' && v.paymentType === 'cod') {
    if (!v.sender.bankName) add(0, 'sender.bankName', v.sender.bankOther ? 'Enter the bank name' : 'Choose the bank');
    if (!v.sender.accountTitle.trim()) add(0, 'sender.accountTitle', 'Account title is required');
    if (!v.sender.iban) add(0, 'sender.iban', 'IBAN or account number is required');
  }
  if (v.receiver.cnic && !CNIC_PATTERN.test(v.receiver.cnic)) add(1, 'receiver.cnic', 'Enter a Pakistani CNIC as 35202-1234567-1 (13 digits)');
  if (v.receiver.zone && !(ZONES[v.receiver.city] || []).some((z) => z.value === v.receiver.zone)) add(1, 'receiver.zone', 'Choose a zone in this city');
  if (!v.receiver.zone && (ZONES[v.receiver.city] || []).length) add(1, 'receiver.zone', 'Zone is required');
  if (v.receiver.altPhone && phoneKey(v.receiver.altPhone) === phoneKey(v.receiver.phone)) add(1, 'receiver.altPhone', 'Second number must be different from the first');
  // Sender and receiver are different people, so they can never share a number.
  if (v.sender.altPhone && phoneKey(v.sender.altPhone) === phoneKey(v.sender.phone)) add(0, 'sender.altPhone', 'Second number must be different from the first');
  const senderKeys = [v.sender.phone, v.sender.altPhone].filter(Boolean).map((p) => phoneKey(p));
  if (senderKeys.includes(phoneKey(v.receiver.phone))) add(1, 'receiver.phone', 'Receiver phone cannot be the same as the sender phone');
  if (v.receiver.altPhone && senderKeys.includes(phoneKey(v.receiver.altPhone))) add(1, 'receiver.altPhone', 'Second number cannot be the same as the sender phone');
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
  if (v.bookingType === 'retail' && v.paymentType === 'cod') {
    [['codSalesPct', 'sales tax'], ['codWhtPct', 'withholding tax']].forEach(([k, name]) => {
      if (v[k] === '' || v[k] == null || !(Number(v[k]) >= 0 && Number(v[k]) <= 100)) add(4, k, `Enter ${name} %, or 0`);
    });
  }
  // Parcels stay within courier limits; heavier loads need the Full Truck Load or Cargo plan.
  const parts = activeParts(v);
  (v.sameParts ? parts?.slice(0, 1) : parts)?.forEach((p, i) => {
    if (!(Number(p.weight) > 0)) add(3, `parts.${i}.weight`, 'Weight is required');
    SIZES.forEach(([k, label]) => { if (!(Number(p[k]) > 0)) add(3, `parts.${i}.${k}`, `${label} is required`); });
  });
  if (!parts && Number(v.weight) >= DIMS_FROM_KG) {
    SIZES.forEach(([k, label]) => {
      if (!(Number(v[k]) > 0)) add(3, k, `${label} is required for parcels of ${DIMS_FROM_KG} kg or more`);
    });
  }
  if (!shippingPlan(v.plan)?.heavy) {
    if (Number(v.weight) > 1000) add(3, 'weight', 'Over 1000 kg needs the Full Truck Load or Cargo plan');
    if (Number(v.pieces) > MAX_PIECES) add(3, 'pieces', `More than ${MAX_PIECES} pieces needs the Full Truck Load or Cargo plan`);
  }

  if (v.paymentType !== 'topay') {
    const { method, channel, reference, received } = v.payment;
    if (!method) add(0, 'payment.method', 'Choose the payment type');
    if (method === 'cash' && !(Number(received) >= due)) add(5, 'payment.received', `Received amount must be at least ${fmtCurrency(due, currency)}`);
    if (method === 'online' && !channel) add(5, 'payment.channel', 'Choose the payment channel');
    if (method === 'online' && reference.length < 4) add(5, 'payment.reference', 'Enter the transaction ID');
    if (method === 'credit' && credit.available < duePKR) add(0, 'payment.method', 'Not enough credit available on this account');
    if (method === 'cod-deduct' && Number(v.cod) > 0 && Number(v.cod) < due + retailCodTax) add(4, 'cod', 'COD amount is less than the charges, so they cannot be deducted');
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
function SenderForm({ register, control, errors, phoneHint, suggestions, digits, typed, onPick, branchCity, showAlt, onToggleAlt, cnicRequired }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <Field label="Phone" name="sender.phone" register={register} errors={errors} required {...phoneInputProps} autoComplete="off" format={cleanPhoneInput} hint={phoneHint} />
        <Field label="Name" name="sender.name" register={register} errors={errors} required placeholder="Sender or business name, e.g. Zaryab Fashion" maxLength={80} />
      </div>
      <ContactSuggestions rows={suggestions} digits={digits} typed={typed} label="sender" onPick={onPick} />
      <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
        <Field
          label="CNIC"
          name="sender.cnic"
          register={register}
          format={formatCnic}
          errors={errors}
          required={cnicRequired}
          inputMode="numeric"
          placeholder="35202-1234567-1"
          hint="Pakistani CNIC, 13 digits. Dashes are added as you type"
        />
        <Field label="City" name="sender.city" register={register} errors={errors} required>
          <CitySelect name="sender.city" control={control} nearCity={branchCity} />
        </Field>
        <Field label="Address" name="sender.address" register={register} errors={errors} required placeholder="Pickup address: shop / warehouse, street, area" maxLength={250} className="sm:col-span-2" />
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary-hover" checked={showAlt} onChange={(e) => onToggleAlt(e.target.checked)} />
          Sender has a second phone number
        </label>
        {showAlt && <Field label="Second phone" name="sender.altPhone" register={register} errors={errors} {...phoneInputProps} autoComplete="off" placeholder="Sender's other number, e.g. 0321 7654321" format={cleanPhoneInput} className="sm:col-span-2" />}
      </div>
    </div>
  );
}

/** Retail COD: the walk-in sender's account the COD amount is sent to. */
function SenderBankForm({ register, errors, banks, bankName, other, iban, onBank }) {
  const err = errors.sender?.bankName;
  // Not an error: an account number may also start with PK. It helps to catch a missed digit.
  const shortIban = /^PK\d\d[A-Z]/.test(iban) && iban.length !== 24;
  return (
    <fieldset>
      <legend className="label">Bank details for the COD amount</legend>
      <div className="grid gap-x-4 gap-y-3 rounded-lg bg-surface p-2 sm:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor="bankPick" className="label">Bank name<span className="text-danger"> *</span></label>
          {/* Controlled so a filled-in bank still shows once the list has loaded. */}
          <select id="bankPick" className={clsx('input', err && !other && 'input-error')} value={other ? OTHER_BANK : bankName} onChange={(e) => onBank(e.target.value)}>
            <option value="">Select bank...</option>
            {[...new Set([...(bankName && !other ? [bankName] : []), ...banks])].map((b) => <option key={b} value={b}>{b}</option>)}
            <option value={OTHER_BANK}>Other bank</option>
          </select>
          {!other && <FieldError message={err?.message} />}
        </div>
        <Field label="Account title" name="sender.accountTitle" register={register} errors={errors} required placeholder="Name on the bank account" maxLength={100} autoComplete="off" />
        {other && <Field label="Other bank name" name="sender.bankName" register={register} errors={errors} required placeholder="Type the bank name" maxLength={80} autoComplete="off" className="sm:col-span-2" />}
        <div className="min-w-0 sm:col-span-2">
          <Field label="IBAN / Account number" name="sender.iban" register={register} errors={errors} required placeholder="PK36SCBL0000001123456702" maxLength={42} autoComplete="off" format={normalizeAccount} />
          {shortIban && !errors.sender?.iban && <p className="mt-1 text-xs text-danger">A Pakistani IBAN has 24 characters, this one has {iban.length}. Check it again.</p>}
        </div>
      </div>
    </fieldset>
  );
}

/** A radio button drawn as a selectable card. */
function ChoiceCard({ name, value, register, checked, disabled, title, hint, extra, icon: Icon }) {
  return (
    <label className={clsx(
      'choice-card flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink',
      checked ? 'border-primary-hover bg-primary-light' : 'border-line hover:border-gray-400',
      disabled && 'cursor-not-allowed opacity-50 blur-[1px] hover:border-line',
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

/** The same price card as the customer form. */
const PriceCard = ({ q, ...rest }) => (q
  ? <PriceBreakdown q={q} compact {...rest} />
  : <p className="rounded-lg bg-surface p-3 text-sm text-ink-muted">Choose both cities to see the price.</p>);

/** One column of the one-page layout (its cards are stacked). Step by step: just the content. */
const Column = ({ onePage, children }) => (onePage ? <div className="booking-col">{children}</div> : children);

/** One-page booking: each step becomes a titled card. Step by step: just the step's content. */
function Section({ n, onePage, action, children }) {
  if (!onePage) return children;
  return (
    <section id={`booking-sec-${n}`} className="min-w-0 scroll-mt-20 rounded-xl border border-line bg-white p-3 md:p-2.5" title={STEPS[n].desc}>
      <header className="mb-1.5 flex items-center gap-1.5">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-ink">{n + 1}</span>
        <span className="text-[13px] font-semibold text-ink">{STEPS[n].title}</span>
        {action}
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
      <legend className="label">{legend}</legend>
      <div className="flex gap-2">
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
                'flex-auto whitespace-nowrap rounded-lg border px-2 py-2 text-center text-sm font-semibold',
                on && 'border-primary-hover bg-primary-light',
                enabled && !on && 'border-line hover:bg-surface',
                !enabled && 'cursor-not-allowed border-dashed border-line bg-surface opacity-60',
              )}
            >
              {o.label}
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

// What staff pick at booking. `term` is the matching payment type on a customer account. Cash pays the
// charges now (Cash), as hand cash or as an online transfer (payment method "online" with its channel).
const PAY_CHOICES = [
  { value: 'cash', label: 'Cash', term: 'debit', icon: Banknote },
  { value: 'cod', label: 'COD', term: 'cod', icon: Wallet },
  { value: 'topay', label: 'To Pay', term: 'topay', icon: HandCoins },
  { value: 'credit', label: 'Credit', term: 'credit', icon: CreditCard, corporateOnly: true },
  { value: 'foc', label: 'FOC', icon: Gift, retailOnly: true }, // free of cost: every charge is waived
];
const payChoiceOf = ({ paymentType, payment }) => {
  if (paymentType !== 'prepaid') return paymentType;
  return payment.method === 'online' ? 'cash' : payment.method; // 'cash', 'credit', 'foc' or '' when nothing is chosen yet
};

/** Cash (hand cash / online transfer), COD, To Pay, Credit. `disabled` maps a choice to the reason it is off. */
function PaymentTypePicker({ choices, value, transfer, disabled, handCash, onPick, error }) {
  const cls = (on, off) => clsx('flex items-center justify-center gap-1.5 rounded-lg border px-1.5 py-2 text-sm font-semibold', on ? 'border-primary-hover bg-primary-light' : 'border-line', off ? 'cursor-not-allowed border-dashed bg-surface opacity-50' : !on && 'hover:bg-surface');
  return (
    <fieldset>
      <legend className="label">Payment type<span className="text-danger"> *</span></legend>
      <div className={clsx('grid gap-2', choices.length > 3 ? 'grid-cols-2 gap-1.5 sm:grid-cols-4' : 'grid-cols-3')}>
        {choices.map(({ value: c, label, icon: Icon }) => (
          <button key={c} type="button" data-pay={c} aria-pressed={value === c} disabled={!!disabled[c]} title={disabled[c] || undefined} className={cls(value === c, disabled[c])} onClick={() => onPick(c === 'cash' && !handCash ? 'transfer' : c)}>
            <Icon size={15} className="shrink-0 xl:hidden 2xl:block" aria-hidden /> <span className="whitespace-nowrap">{label}</span>
          </button>
        ))}
      </div>
      {value === 'cash' && (
        <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-surface p-2" role="group" aria-label="Cash paid by">
          {handCash && <button type="button" data-pay="hand" aria-pressed={!transfer} className={clsx(cls(!transfer), transfer && 'bg-white')} onClick={() => onPick('cash')}>Hand cash</button>}
          <button type="button" data-pay="transfer" aria-pressed={transfer} className={clsx(cls(transfer), !transfer && 'bg-white')} onClick={() => onPick('transfer')}>Online transfer</button>
        </div>
      )}
      <FieldError message={error} />
    </fieldset>
  );
}

export function CreateShipment() {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const { merchants, branches, shipments, rateCard, merchantOverrides, createShipment } = useData();
  const isMerchant = user.role === 'merchant';
  // City of the branch being worked in; none for a merchant or when "All branches" is selected.
  const activeBranch = useActiveBranch();
  const branchCity = (!isMerchant && branches.find((b) => b.id === activeBranch)?.city) || '';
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
  const [senderHasAlt, setSenderHasAlt] = useState(false);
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
    defaultValues: { ...blank('', isMerchant ? 'corporate' : 'retail'), ...(draft?.values || {}), sender: { ...blank().sender, ...draft?.values?.sender }, ...(isMerchant ? { bookingType: 'corporate' } : {}) },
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
  const terms = (merchant?.paymentTypes || []).map(paymentTerm).filter(Boolean);
  const activeTerm = terms.length ? paymentTerm(v.payTerm) : null;

  // The payment type comes from the payment types allowed on the account.
  const applyPlan = (value) => {
    setValue('plan', value || '');
  };
  const applyTerm = (value) => {
    setValue('payTerm', value || '');
    const t = paymentTerm(value);
    if (!t) return;
    setValue('paymentType', t.paymentType, { shouldValidate: true });
    setValue('payment.method', t.method || '');
  };
  // One pick sets the payment type, the account's payment type and how the charges are paid.
  const pickPayment = (choice) => {
    const c = PAY_CHOICES.find((x) => x.value === (choice === 'transfer' ? 'cash' : choice));
    const t = c.value === 'foc' ? { paymentType: 'prepaid', method: 'foc' } : paymentTerm(c.term);
    const method = t.method || { cash: 'cash', transfer: 'online' }[choice] || '';
    if (!retail) setValue('payTerm', c.term, { shouldDirty: true });
    setValue('paymentType', t.paymentType, { shouldDirty: true, shouldValidate: true });
    setValue('payment.channel', '');
    setValue('payment.reference', '');
    setValue('payment.received', '');
    if (choice !== 'cod') BANK_KEYS.forEach((k) => setValue(`sender.${k}`, '', { shouldValidate: true })); // only asked for COD
    setValue('payment.method', method, { shouldDirty: true, shouldValidate: true });
  };

  // Picking a merchant fills the sender from their default pickup location and applies their plan.
  const applyMerchant = (id) => {
    setValue('merchantId', id, { shouldValidate: true });
    const m = merchants.find((x) => x.id === id);
    if (!m) return;
    setValue('sender.name', m.name, { shouldValidate: true });
    setValue('sender.phone', m.phone, { shouldValidate: true });
    // These belong to the previous sender, not to this account.
    setValue('sender.altPhone', '');
    setValue('sender.cnic', '');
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
    setValue('customPlan', null);
    ['name', 'phone', 'altPhone', 'cnic', 'address', 'city', ...BANK_KEYS].forEach((k) => setValue(`sender.${k}`, ''));
    setSenderHasAlt(false);
    setValue('paymentType', 'prepaid');
    setValue('payment.method', '');
    setValue('payment.channel', '');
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

  // Two or more pieces: each has its own weight and size, and the total weight is their sum.
  const parts = activeParts(v);
  const partsKey = JSON.stringify(parts);
  const wasMulti = useRef(!!parts);
  useEffect(() => {
    if (parts) {
      const rows = [...(getValues('parts') || [])];
      // The first piece starts from what was typed for the single piece.
      if (!wasMulti.current) rows[0] = Object.fromEntries(['weight', 'length', 'width', 'height'].map((k) => [k, String(getValues(k) ?? '')]));
      if (!wasMulti.current || rows.length < parts.length) {
        while (rows.length < parts.length) rows.push(blankPart());
        setValue('parts', rows);
      }
      SIZES.forEach(([k]) => { if (getValues(k)) setValue(k, ''); });
      const total = Math.round(sum(activeParts({ ...getValues(), parts: rows }), (p) => Number(p.weight) || 0) * 1000) / 1000;
      if (Number(getValues('weight')) !== total) setValue('weight', total, { shouldValidate: true });
    } else if (wasMulti.current && getValues('parts.0')) {
      ['weight', 'length', 'width', 'height'].forEach((k) => setValue(k, k === 'weight' || Number(getValues('parts.0.weight')) >= DIMS_FROM_KG ? getValues(`parts.0.${k}`) : '', { shouldValidate: k === 'weight' }));
    }
    wasMulti.current = !!parts;
    // eslint-disable-next-line
  }, [partsKey]);

  // Size is only asked from 1 kg; clear hidden values so they cannot change the price.
  const lightParcel = !(Number(v.weight) >= DIMS_FROM_KG);
  useEffect(() => {
    if (!lightParcel) return;
    ['length', 'width', 'height'].forEach((k) => { if (getValues(k) !== '' && getValues(k) != null) setValue(k, ''); });
    // eslint-disable-next-line
  }, [lightParcel]);

  // Declared value always equals the product lines, so it cannot drift from what was entered.
  const itemsKey = JSON.stringify((v.items || []).map((i) => i.value));
  useEffect(() => {
    setValue('declaredValue', sum(v.items || [], (i) => Number(i.value) || 0));
    // eslint-disable-next-line
  }, [itemsKey]);

  const originCity = v.sender?.city;
  const destCity = v.receiver?.city;
  const destInfo = CITY_MAP[destCity];
  const crossBorder = originCity && destCity && CITY_MAP[originCity]?.country !== destInfo?.country;
  const currency = destInfo?.currency || 'PKR';
  const zones = ZONES[destCity] || [];

  // The service is not chosen by hand: Standard, except cross-border (International) and food, which
  // may only go Same Day or Next Day. The other buttons are locked.
  const autoService = crossBorder ? 'international' : type.perishable ? 'next-day' : 'economy';
  useEffect(() => {
    if (v.service !== autoService) setValue('service', autoService, { shouldValidate: true });
    // eslint-disable-next-line
  }, [autoService, v.service]);

  // The sender starts in the branch's own city, and follows the branch until another city is chosen.
  const autoCity = useRef('');
  useEffect(() => {
    if (!branchCity || (originCity && originCity !== autoCity.current)) return;
    autoCity.current = branchCity;
    if (originCity !== branchCity) setValue('sender.city', branchCity, { shouldValidate: true });
    // eslint-disable-next-line
  }, [branchCity, originCity]);

  // A zone belongs to a city: choosing the city fills it with the zone whose area is named in the
  // address, else the city's first zone (Central). It can be changed by hand.
  useEffect(() => {
    if (zones.some((z) => z.value === v.receiver.zone)) return;
    const address = (v.receiver.address || '').toLowerCase();
    const zone = zones.find((z) => z.areas.split(', ').some((a) => address.includes(a.toLowerCase()))) || zones[0];
    if (zone || v.receiver.zone) setValue('receiver.zone', zone?.value || '', { shouldValidate: true });
    // eslint-disable-next-line
  }, [destCity, v.receiver.zone]);

  // COD amount only exists for COD bookings; it starts at the goods value.
  useEffect(() => {
    if (v.paymentType !== 'cod' && Number(v.cod) !== 0) setValue('cod', 0);
    if (v.paymentType === 'cod' && !(Number(v.cod) > 0) && v.declaredValue > 0) setValue('cod', v.declaredValue, { shouldValidate: true });
    // eslint-disable-next-line
  }, [v.paymentType]);

  const override = {
    ...(merchantOverrides.find((o) => o.merchantId === merchantId) || { discountPct: merchant?.discountPct }),
    account: !retail, customRates: merchant?.customRates || null, fuelPct: merchant?.fuelPct ?? null, extraTaxes: merchant?.extraTaxes || [],
  };
  const foc = retail && v.paymentType === 'prepaid' && v.payment.method === 'foc';
  // A custom plan is a manager's decision for one walk-in booking; free of cost has nothing to charge.
  const canCustomPlan = retail && !foc && ['super_admin', 'branch_manager'].includes(user.role);
  const customPlan = canCustomPlan ? v.customPlan : null;
  const charged = (price) => (foc && price ? freeOfCost(price) : price);
  const quoteFor = (service, options = retail ? planOverride(customPlan) : override) => charged(quote({
    originCity, destCity, service, weight: v.weight, length: v.length, width: v.width, height: v.height, plan: v.plan, parts,
    cod: v.cod, declaredValue: v.declaredValue, insurance: v.insurance, packaging: v.packaging, currency,
  }, rateCard, options));
  const quoteKey = JSON.stringify([originCity, destCity, v.service, v.weight, v.length, v.width, v.height, v.cod, v.declaredValue, v.insurance, v.packaging, currency, override?.discountPct, override.customRates, override.fuelPct, override.extraTaxes, override.account, customPlan, v.plan, foc, parts]);
  // eslint-disable-next-line
  const quoted = useMemo(() => (originCity && destCity && (retail || merchant) ? quoteFor(v.service) : null), [quoteKey, rateCard, retail, !merchant]);
  const noRateText = quoted?.noRate ? `No ${shippingPlan(v.plan)?.label || 'delivery'} rate is set ${isMerchant ? 'on your account' : 'for this customer'} for this route and weight. ${isMerchant ? 'Please contact NCL.' : 'Add it on the customer form.'}` : '';
  const q = noRateText ? null : quoted; // no price without the customer's own rate
  // eslint-disable-next-line

  const due = q?.total || 0;
  const duePKR = toPKR(due, currency);
  // Taken from the COD when the sender is paid: the account's % for Corporate, the % on this booking for Retail.
  const retailCod = retail && v.paymentType === 'cod';
  const salesPct = retail ? v.codSalesPct : merchant?.salesTaxPct;
  const whtPct = retail ? v.codWhtPct : merchant?.whtPct;
  const codTax = codTaxes(retail ? '' : v.plan, v.paymentType === 'cod' ? v.cod : 0, salesPct, whtPct);
  // Start from the rate card's %, when the Super Admin has set them there.
  useEffect(() => {
    if (!retailCod) return;
    ['codSalesPct', 'codWhtPct'].forEach((k) => { if (!hasPct(getValues(k)) && hasPct(rateCard[k])) setValue(k, rateCard[k]); });
    // eslint-disable-next-line
  }, [retailCod, rateCard.codSalesPct, rateCard.codWhtPct]);
  // Typed prices belong to one currency, so they go when the receiver's country changes it.
  const rateCurrency = useRef(currency);
  useEffect(() => {
    if (rateCurrency.current === currency) return;
    rateCurrency.current = currency;
    setValue('customPlan', null);
    // eslint-disable-next-line
  }, [currency]);
  const [planOpen, setPlanOpen] = useState(false);
  const planButtons = canCustomPlan && (
    <div className="ml-auto flex gap-1">
      <button type="button" className={clsx('btn-outline btn-sm whitespace-nowrap', onePage && '!py-0')} onClick={() => (q ? setPlanOpen(true) : toast.error('Choose both cities first'))}>
        {customPlan ? <Pencil size={12} aria-hidden /> : <Plus size={13} aria-hidden />} {customPlan ? 'Edit plan' : 'Custom plan'}
      </button>
      {customPlan && <button type="button" className={clsx('btn-ghost btn-sm whitespace-nowrap text-danger', onePage && '!py-0')} onClick={() => setValue('customPlan', null, { shouldDirty: true })}>Remove</button>}
    </div>
  );
  const addPlan = ({ plan, salesPct: sales, whtPct: wht }) => {
    setValue('customPlan', plan, { shouldDirty: true });
    if (retailCod) { setValue('codSalesPct', sales, { shouldDirty: true, shouldValidate: true }); setValue('codWhtPct', wht, { shouldDirty: true, shouldValidate: true }); }
    setPlanOpen(false);
  };
  // Credit in use: charges billed to this account that are not cancelled.
  const outstanding = useMemo(() => sum(shipments.filter((x) => x.merchantId === merchantId && x.payment?.method === 'credit' && x.status !== 'Cancelled'), (x) => toPKR(x.charges.total, x.currency)), [shipments, merchantId]);
  const credit = { limit: merchant?.creditLimit || 0, outstanding, available: Math.max((merchant?.creditLimit || 0) - outstanding, 0) };
  const ctx = { crossBorder, due, duePKR, credit, currency, saved, renameOk, noRateText, retailCodTax: retail ? codTax.sales + codTax.wht : 0 };

  // Cash is only taken at a counter, and COD deduction only exists on COD bookings.
  // The account's payment type narrows the choice: COD deducts, Credit bills the account, Cash pays now.
  const methods = PAYMENT_METHODS.filter((m) => {
    if (retail) return (v.paymentType === 'cod' ? ['cod-deduct'] : ['cash', 'online', 'foc']).includes(m.value);
    if (m.value === 'foc') return false;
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
    setValue('sender.altPhone', rec.alt_phone || '', { shouldValidate: true, shouldDirty: true });
    setValue('sender.cnic', rec.cnic || '', { shouldValidate: true, shouldDirty: true });
    setValue('sender.name', rec.name, { shouldValidate: true, shouldDirty: true });
    setValue('sender.address', rec.address, { shouldValidate: true, shouldDirty: true });
    setValue('sender.city', rec.city, { shouldValidate: true, shouldDirty: true });
    toast.success(`Saved sender ${rec.name} filled in`);
  };
  // Retail COD: the bank list, and a returning sender's account from their last COD parcel.
  const needsBank = retail && v.paymentType === 'cod';
  const [banks, setBanks] = useState([]);
  useEffect(() => {
    if (needsBank && !banks.length) listBanks().then((rows) => setBanks(rows.map((b) => b.name))).catch((e) => toast.error(`Bank list: ${e.message}`));
    // eslint-disable-next-line
  }, [needsBank]);
  const bankFrom = useRef(null); // phone and IBAN the account was filled in from
  const senderPhoneKey = isPhone(senderPhone) ? phoneKey(senderPhone) : '';
  useEffect(() => {
    if (!needsBank) { bankFrom.current = null; return; }
    // Another sender now: never leave the previous person's account behind.
    if (bankFrom.current && bankFrom.current.phone !== senderPhoneKey && getValues('sender.iban') === bankFrom.current.iban) BANK_KEYS.forEach((k) => setValue(`sender.${k}`, ''));
    if (!senderPhoneKey || BANK_KEYS.some((k) => getValues(`sender.${k}`))) return;
    const last = shipments.filter((x) => x.sender?.iban && phoneKey(x.sender.phone) === senderPhoneKey).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if (!last) return;
    BANK_KEYS.forEach((k) => setValue(`sender.${k}`, last.sender[k] || '', { shouldValidate: true, shouldDirty: true }));
    bankFrom.current = { phone: senderPhoneKey, iban: last.sender.iban };
    toast.info('Bank details filled in from the last COD parcel. Confirm them with the sender.');
    // eslint-disable-next-line
  }, [needsBank, senderPhoneKey]);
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
    if (t.document && items.length === 1 && !items[0].name) setValue('items.0', { ...items[0], name: 'Documents' }, { shouldValidate: true });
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
  // The CN this booking will get, shown first. Read again when the city changes or a parcel is booked.
  const [serverCn, setCn] = useState('');
  useEffect(() => {
    setCn('');
    if (!originCity || created) return undefined;
    let live = true;
    const load = () => apiNextCn(originCity).then((x) => { if (live) setCn(x); }).catch(() => { if (live) setCn(''); });
    load();
    window.addEventListener('focus', load); // another counter may have booked meanwhile
    return () => { live = false; window.removeEventListener('focus', load); };
  }, [originCity, created, shipments.length]);
  // Until the server answers (or if it cannot), count on from the parcels already loaded, so the number is always complete.
  const cn = useMemo(() => {
    if (serverCn || !originCity) return serverCn;
    const prefix = cnPrefix(originCity);
    const last = shipments.reduce((n, x) => (x.awb?.startsWith(`${prefix}-`) ? Math.max(n, Number(x.awb.slice(prefix.length + 1)) || 0) : n), 0);
    return cnOf(prefix, last + 1);
  }, [serverCn, originCity, shipments]);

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
      shipment = await createShipment({ ...data, parts: activeParts(data), customPlan, payment });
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
    if (cn && cn !== shipment.awb) toast.info(`The CN number changed: this parcel is ${shipment.awb}, not ${cn}.`);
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
            <p className="mt-1 text-sm text-ink-muted">CN number</p>
            <p className="text-2xl font-black tracking-wide">{created.awb}</p>
            <p className="mt-2 text-sm">Delivery charges: <b>{fmtCurrency(created.charges.total, created.currency)}</b> ({pay?.method === 'foc' ? 'FOC' : created.payTerm ? paymentTermLabel(created.payTerm) : paymentTypeLabel(created.paymentType)})</p>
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

  const vol = sum(parts || [v], (p) => volumetricWeight(p.length, p.width, p.height));
  const method = v.payment.method;
  // A customer account only offers the payment types enabled on it.
  const payDisabled = retail ? {} : Object.fromEntries(PAY_CHOICES.map((c) => [c.value,
    !merchant ? 'Choose the customer first'
      : !terms.some((t) => t.value === c.term) ? 'Not enabled on this customer account'
        : c.value === 'credit' && credit.available < duePKR ? 'Not enough credit available on this account' : '']));
  const change = method === 'cash' && Number(v.payment.received) >= due ? Number(v.payment.received) - due : 0;
  const collectNow = v.paymentType !== 'topay' && ['cash', 'online'].includes(method);

  const cnNumber = (
    <div className="flex items-baseline gap-x-2 whitespace-nowrap" data-cn>
      <span className="text-xs font-semibold text-ink-muted">CN number</span>
      <output className="font-mono text-base font-bold text-ink sm:text-lg">{cn || 'Choose the sender city'}</output>
    </div>
  );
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
        <div className="card mb-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2">
          {cnNumber}
          <h1 className="order-first whitespace-nowrap text-lg leading-tight text-ink">Create Shipment</h1>
          <div className="flex flex-wrap items-center gap-2 sm:ms-auto">{layoutActions}</div>
        </div>
      ) : (
      <PageHeader
        title="Create Shipment"
        actions={layoutActions}
      />
      )}

      {!onePage && <div className="card mb-2 px-4 py-2">{cnNumber}</div>}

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
              ? 'booking-page space-y-2'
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
          <div className={onePage ? 'booking-grid' : 'px-5 py-5 sm:px-6'}>
            <Column onePage={onePage}>
            {show(0) && (<Section n={0} onePage={onePage}>
              <div className="space-y-5">
                {!isMerchant && (
                  <fieldset>
                    <legend className="label">Booking type</legend>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ['retail', 'Retail', Store],
                        ['corporate', 'Corporate', Building2],
                      ].map(([value, title, Icon]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => chooseType(value)}
                          aria-pressed={v.bookingType === value}
                          className={clsx(
                            'flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-start text-sm transition',
                            v.bookingType === value ? 'border-primary-hover bg-primary-light ring-1 ring-primary-hover' : 'border-line hover:bg-surface',
                          )}
                        >
                          <span className={clsx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', v.bookingType === value ? 'bg-primary text-ink' : 'bg-surface text-ink-muted')}><Icon size={18} aria-hidden /></span>
                          <span className="flex items-center gap-2 font-semibold">{title}{value === 'retail' && <span className="hidden rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-ink-muted ring-1 ring-line sm:inline xl:hidden 2xl:inline">Default</span>}</span>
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
                <PaymentTypePicker
                  choices={PAY_CHOICES.filter((c) => !(retail ? c.corporateOnly : c.retailOnly))}
                  value={retail || merchant ? payChoiceOf(v) : ''}
                  transfer={v.payment.method === 'online'}
                  disabled={payDisabled}
                  handCash={!isMerchant}
                  onPick={pickPayment}
                  error={errors.payment?.method?.message}
                />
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
                      {merchant.pickups.map((p) => <option key={p.id} value={p.id}>{p.address}{p.address.toLowerCase().includes((p.city || '').toLowerCase()) ? '' : `, ${p.city}`}</option>)}
                    </select>
                  </div>
                )}
                <SenderForm register={register} control={control} errors={errors} phoneHint={senderHint} suggestions={senderSuggestions} digits={senderNeedle} typed={senderPhone} onPick={pickSender} branchCity={branchCity}
                  cnicRequired={retail} showAlt={senderHasAlt || !!v.sender.altPhone}
                  onToggleAlt={(on) => { setSenderHasAlt(on); if (!on) setValue('sender.altPhone', '', { shouldValidate: true, shouldDirty: true }); }}
                />
                {needsBank && <SenderBankForm register={register} errors={errors} banks={banks} bankName={v.sender.bankName} other={!!v.sender.bankOther} iban={v.sender.iban || ''}
                  onBank={(b) => {
                    setValue('sender.bankOther', b === OTHER_BANK ? 'yes' : '', { shouldDirty: true });
                    setValue('sender.bankName', b === OTHER_BANK ? '' : b, { shouldDirty: true, shouldValidate: true });
                  }}
                />}
              </div>
            </Section>)}

            </Column>
            <Column onePage={onePage}>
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
                  <Field label="Full name" name="receiver.name" register={register} errors={errors} required placeholder="Receiver's full name, e.g. Sara Ahmed" maxLength={80} />
                </div>
                <ContactSuggestions rows={suggestions} digits={needle} typed={receiverPhone} label="receiver" onPick={pickSuggestion} />
                {needle.length >= 3 && !suggestions.length && !saved && !lookingUp && (
                  <p className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2 text-sm">
                    <UserPlus size={16} className="shrink-0" aria-hidden /> <span><b>New receiver.</b> Saved when you book.</span>
                  </p>
                )}
                {nameClash && (
                  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/40 bg-danger-light px-3 py-2 text-sm text-danger-dark">
                    <span className="flex gap-2"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden /><span>This number is already saved for <b>{saved.name}</b>{saved.city ? `, ${saved.city}` : ''}.</span></span>
                    <span className="flex flex-wrap gap-2">
                      <button type="button" className="btn-primary btn-sm" onClick={() => { fillFrom(saved); toast.success('Saved details filled in'); }}>Use saved details</button>
                      <button type="button" className="btn-outline btn-sm" onClick={() => { setRenameOk(true); trigger('receiver.name'); toast.info(`The saved name will change to "${getValues('receiver.name')}" when you book`); }}>Update saved name</button>
                    </span>
                  </div>
                )}
                {saved && !nameClash && filledFrom.current === saved.id && (
                  <div className="flex items-center gap-2 rounded-lg bg-primary-light px-2.5 py-1.5 text-sm">
                    <UserCheck size={16} className="shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1"><b>{saved.name}</b> filled in. Check the address.</span>
                    <button type="button" className="btn-ghost btn-sm shrink-0" onClick={() => { clearFilled(); toast.info('Fields cleared'); }}>Clear</button>
                  </div>
                )}
                {cnicClash && (
                  <Notice tone="warn">CNIC {receiverCnic} is already saved for <b>{cnicClash.name}</b> ({cnicClash.phone}). Make sure this is the same person.</Notice>
                )}
                <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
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
                  <Field label="City" name="receiver.city" register={register} errors={errors} required>
                    <CitySelect name="receiver.city" control={control} />
                  </Field>
                  <Field label="Zone" name="receiver.zone" register={register} errors={errors} required={zones.length > 0}>
                    {/* Cities without delivery zones show their network zone (Cities page), set by the city like the region.
                        The select is controlled so a zone filled together with its city still shows once the options render. */}
                    {zones.length ? (
                      <select id="receiver.zone" className={clsx('input', errors.receiver?.zone && 'input-error')} {...register('receiver.zone')} value={v.receiver.zone}>
                        <option value="">Select...</option>
                        {zones.map((z) => <option key={z.value} value={z.value}>{z.side} - {z.areas}</option>)}
                      </select>
                    ) : <input id="receiver.zone" className="input bg-surface" readOnly tabIndex={-1} value={destInfo?.hub || ''} placeholder="Set from city" />}
                  </Field>
                  <div>
                    <label htmlFor="region" className="label">Region</label>
                    <input id="region" className="input bg-surface" readOnly tabIndex={-1} value={destInfo ? `${destInfo.region}${destInfo.remote ? ' (remote area)' : ''}` : ''} placeholder="Set from city" />
                  </div>
                  <Field label="Complete address" name="receiver.address" register={register} errors={errors} required placeholder="House / flat no., street, block, area, e.g. House 12, Street 4, Block B, Gulberg" maxLength={250} className="sm:col-span-2" />
                  <Field label="Nearest landmark" name="receiver.landmark" register={register} errors={errors} placeholder="Optional, e.g. near Jamia Masjid / opposite Bank Alfalah" maxLength={120} className="sm:col-span-2" />
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-primary-hover"
                      checked={showAlt}
                      onChange={(e) => {
                        setHasAlt(e.target.checked);
                        if (!e.target.checked) setValue('receiver.altPhone', '', { shouldValidate: true, shouldDirty: true });
                      }}
                    />
                    Receiver has a second phone number
                  </label>
                  {showAlt && <Field label="Second phone" name="receiver.altPhone" register={register} errors={errors} {...phoneInputProps} placeholder="Receiver's other number, e.g. 0321 7654321" format={cleanPhoneInput} className="sm:col-span-2" />}
                </div>
                {crossBorder && <Notice>Cross-border lane: this ships as International and charges and COD are in {currency}.</Notice>}
              </div>
            </Section>)}

            </Column>
            <Column onePage={onePage}>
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
                          <div className={clsx('col-span-2', crossBorder ? 'sm:col-span-8' : 'sm:col-span-12')}>
                            <label htmlFor={`items.${i}.name`} className="label">Product name<span className="text-danger"> *</span></label>
                            <input id={`items.${i}.name`} placeholder="e.g. Cotton kurta, size M" className={clsx('input', e.name && 'input-error')} {...register(`items.${i}.name`)} />
                            <FieldError message={e.name?.message} />
                          </div>
                          {crossBorder && (
                            <div className="col-span-2 sm:col-span-4">
                              <label htmlFor={`items.${i}.hsCode`} className="label">HS code<span className="text-danger"> *</span></label>
                              <input id={`items.${i}.hsCode`} placeholder="e.g. 6204.42" className={clsx('input', e.hsCode && 'input-error')} {...register(`items.${i}.hsCode`)} />
                              <FieldError message={e.hsCode?.message} />
                            </div>
                          )}
                          <div className="col-span-2 sm:col-span-12">
                            <label htmlFor={`items.${i}.value`} className="label whitespace-nowrap tracking-tight">Estimated product price ({currency})<span className="text-danger"> *</span></label>
                            <input id={`items.${i}.value`} type="number" min={0} placeholder="Total price of this product" className={clsx('input', e.value && 'input-error')} {...register(`items.${i}.value`)} />
                            <FieldError message={e.value?.message} />
                          </div>
                        </div>
                      </fieldset>
                    );
                  })}
                </div>
                <FieldError message={errors.items?.message || errors.items?.root?.message} />
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2">
                  <button type="button" className="btn-outline btn-sm" onClick={() => append(blankItem())}><Plus size={13} aria-hidden /> Add product</button>
                  <p className="text-sm">{fields.length} product(s). Declared value <b className="tabular-nums">{fmtCurrency(v.declaredValue, currency)}</b></p>
                </div>
              </div>
            </Section>)}

            {show(3) && (<Section n={3} onePage={onePage}>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_3fr_4fr]">
                  <Field label="Pieces" name="pieces" type="number" register={register} errors={errors} required placeholder="e.g. 1" hint="One label per piece" />
                  <Field label="Weight (kg)" name="weight" type="number" step="0.1" register={register} errors={errors} required placeholder="e.g. 0.5" readOnly={!!parts} title={parts ? 'Sum of the pieces below' : undefined} />
                  <Field label="Packaging" name="packaging" register={register} errors={errors} className="col-span-2 sm:col-span-1">
                    <select id="packaging" className="input" {...register('packaging')}>
                      {PACKAGING.map((p) => <option key={p.value} value={p.value}>{p.label}{p.fee ? ` (Rs ${p.fee})` : ''}</option>)}
                    </select>
                  </Field>
                </div>
                {parts ? (
                  <div className="space-y-2" data-parts>
                    <label className="flex items-center gap-2 text-sm">
                      <input id="sameParts" type="checkbox" className="h-4 w-4 accent-primary-hover" {...register('sameParts')} />
                      Same details for all pieces
                    </label>
                    <div className="scroll-thin max-h-80 space-y-2 overflow-y-auto">
                      {parts.map((p, i) => {
                        const e = errors.parts?.[i] || {};
                        const copied = v.sameParts && i > 0; // shows piece 1's values
                        const cell = (k, label, ph) => (
                          <div key={k}>
                            <label htmlFor={`parts.${i}.${k}`} className="label whitespace-nowrap">{label}<span className="text-danger"> *</span></label>
                            {copied ? <input key="copy" id={`parts.${i}.${k}`} className="input bg-surface" value={p[k] ?? ''} readOnly /> : <input key="own" id={`parts.${i}.${k}`} type="number" min={0} step={k === 'weight' ? '0.1' : '1'} placeholder={ph} className={clsx('input', e[k] && 'input-error')} {...register(`parts.${i}.${k}`)} />}
                            <FieldError message={e[k]?.message} />
                          </div>
                        );
                        return (
                          <fieldset key={i} className="rounded-lg border border-line p-2">
                            <div className="mb-1 flex justify-between text-sm font-semibold"><span>Piece {i + 1}</span><span className="tabular-nums">{q && Number(p.weight) > 0 ? fmtCurrency(q.pieceRates[i]?.freight || 0, currency) : '-'}</span></div>
                            <div className="grid grid-cols-4 gap-2">
                              {cell('weight', 'Kg', '0.5')}
                              {cell('length', 'L (cm)', '30')}{cell('width', 'W (cm)', '20')}{cell('height', 'H (cm)', '15')}
                            </div>
                          </fieldset>
                        );
                      })}
                    </div>
                  </div>
                ) : Number(v.weight) >= DIMS_FROM_KG ? (
                  <div className="grid grid-cols-3 gap-2">
                    <Field label="Length (cm)" name="length" type="number" register={register} errors={errors} required placeholder="e.g. 30" min="1" />
                    <Field label="Width (cm)" name="width" type="number" register={register} errors={errors} required placeholder="e.g. 20" min="1" />
                    <Field label="Height (cm)" name="height" type="number" register={register} errors={errors} required placeholder="e.g. 15" min="1" />
                  </div>
                ) : (
                  <p className="field-hint text-xs text-ink-muted">Under {DIMS_FROM_KG} kg the size is not needed. From {DIMS_FROM_KG} kg, length, width and height are required.</p>
                )}
                {onePage ? (
                  <p className="rounded-lg bg-surface px-2.5 py-1.5 text-[11px] tracking-tight text-ink-muted">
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

            </Column>
            <Column onePage={onePage}>
            {show(4) && (<Section n={4} onePage={onePage}>
              <div className="space-y-5">
                <fieldset>
                  <legend className="label">Service type<span className="text-danger"> *</span></legend>
                  <div className={clsx('grid grid-cols-2 gap-1.5', !onePage && 'sm:grid-cols-4')}>
                    {BOOKING_SERVICES.map((s) => (
                        <ChoiceCard
                          key={s.value}
                          name="service"
                          value={s.value}
                          register={register}
                          checked={v.service === s.value}
                          disabled={s.value !== autoService}
                          title={s.label}
                        />
                    ))}
                  </div>
                  <FieldError message={errors.service?.message} />
                </fieldset>

                {/* The payment type is chosen in the Sender section. */}

                {v.paymentType === 'cod' && (
                  <div className={clsx('grid gap-x-4 gap-y-5', retail ? 'cod-row' : 'sm:grid-cols-2')}>
                    <Field
                      label={retail && currency === 'PKR' ? 'COD amount' : `COD amount (${currency})`}
                      name="cod"
                      type="number"
                      register={register}
                      errors={errors}
                      required
                      placeholder="Amount the rider collects, e.g. 3500"
                      hint={v.declaredValue > 0 ? `Goods value is ${fmtCurrency(v.declaredValue, currency)}` : undefined}
                    />
                    {retail && <Field label="Sales tax %" name="codSalesPct" type="number" min={0} max={100} step="any" inputMode="decimal" register={register} errors={errors} required />}
                    {retail && <Field label="Withholding tax %" name="codWhtPct" type="number" min={0} max={100} step="any" inputMode="decimal" register={register} errors={errors} required />}
                  </div>
                )}
                <div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4 accent-primary-hover" disabled={type.mustInsure} {...register('insurance')} />
                    Insure parcel ({rateCard.insurancePct}%{v.declaredValue > 0 ? `, ${fmtCurrency((v.declaredValue * rateCard.insurancePct) / 100, currency)}` : ''})
                  </label>
                  <FieldError message={errors.insurance?.message} />
                </div>
                <Field label="Delivery instructions" name="notes" register={register} errors={errors}>
                  <textarea id="notes" rows={onePage && retailCod ? 1 : 2} className={clsx('input resize-none', errors.notes && 'input-error')} placeholder={onePage && retailCod ? 'Call before delivery...' : 'Call before delivery, office hours only, handle with care...'} {...register('notes')} />
                </Field>
              </div>
            </Section>)}

            {show(5) && (<Section n={5} onePage={onePage} action={planButtons}>{v.paymentType === 'topay' ? (
              <div className="space-y-5">
                <Notice>To Pay booking: nothing is collected now. The rider collects the delivery charges from the receiver at the door.</Notice>
                <PriceCard q={quoted} noRateText={noRateText} currency={currency} totalLabel="Rider collects" />
                {!onePage && planButtons}
              </div>
            ) : (
              <div className="space-y-4">
                <PriceCard q={quoted} noRateText={noRateText} currency={currency} totalLabel="Delivery charges" cod={method === 'cod-deduct' ? Number(v.cod) || 0 : 0} codTax={codTax}
                  salesPct={salesPct} whtPct={whtPct} paidLabel={retail ? 'Paid to sender' : 'Paid to customer'} />
                <p className={clsx('text-sm text-ink-muted', method === 'cod-deduct' && 'hidden')}>
                  {method ? <>Paid by <b className="text-ink">{method === 'cash' ? 'Hand cash' : method === 'online' ? 'Online transfer' : paymentMethodLabel(method)}</b></> : 'Choose the payment type in the Sender section.'}
                </p>
                {!onePage && planButtons}

                {method === 'cash' && (
                  <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                    <div>
                      <label htmlFor="payment.received" className="label">Received ({currency})<span className="text-danger"> *</span></label>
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
                {foc && <Notice>Free of cost: nothing is collected from the sender or the receiver.{q ? ` The normal price is ${fmtCurrency(q.waived, currency)}.` : ''}</Notice>}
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
              </div>
            )}</Section>)}

            </Column>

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
                    <p className="font-medium">{v.sender.name}</p><p>{v.sender.address}, {v.sender.city}</p><p>{v.sender.phone}{v.sender.altPhone ? ` / ${v.sender.altPhone}` : ''}</p>
                    {v.sender.cnic && <p className="text-ink-muted">CNIC: {v.sender.cnic}</p>}
                    {needsBank && <p className="text-ink-muted">COD to: {v.sender.accountTitle}, {v.sender.bankName}, {v.sender.iban}</p>}
                  </ReviewBlock>
                  <ReviewBlock title="Receiver" step={1} onEdit={setStep}>
                    <p className="font-medium">{v.receiver.name}</p>
                    <p>{v.receiver.address}{v.receiver.landmark ? ` (near ${v.receiver.landmark})` : ''}</p>
                    <p>{v.receiver.zone || destInfo?.hub}, {destInfo?.region}</p>
                    <p>{v.receiver.phone}{v.receiver.altPhone ? ` / ${v.receiver.altPhone}` : ''}</p>
                    <p className="text-ink-muted">CNIC: {v.receiver.cnic}</p>
                  </ReviewBlock>
                  <ReviewBlock title={`Products (${productTypeLabel(v.productType)})`} step={2} onEdit={setStep}>
                    <ul>{v.items.map((i, idx) => <li key={idx} className="flex justify-between gap-2"><span className="truncate">{i.name}</span><span className="tabular-nums">{fmtCurrency(i.value, currency)}</span></li>)}</ul>
                    <p className="border-t border-line pt-1 font-medium">Declared {fmtCurrency(v.declaredValue, currency)}</p>
                  </ReviewBlock>
                  <ReviewBlock title="Package" step={3} onEdit={setStep}>
                    <p>{v.pieces} piece(s), {v.weight} kg{q ? ` (chargeable ${q.chargeableWeight} kg)` : ''}</p>
                    {parts?.map((p, i) => <p key={i} className="text-ink-muted">Piece {i + 1}: {p.weight} kg{p.length ? `, ${p.length} x ${p.width} x ${p.height} cm` : ''}</p>)}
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
          {bookError && <ServerErrorBox error={bookError} title={bookError.unsure ? 'The booking is not confirmed' : 'The shipment was not booked'} onClose={() => setBookError(null)} />}
          {onePage && duplicate && (
            <Notice tone="warn">
              <Link className="font-semibold underline" to={`/shipments/${duplicate.id}`}>{duplicate.awb}</Link> was booked for this receiver in the last 30 minutes. Make sure this is not a duplicate.
            </Notice>
          )}
          {onePage ? (
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-white/95 sm:gap-x-4 py-1.5 pe-20 ps-3 shadow-lift backdrop-blur">
              <div className="hidden min-w-0 flex-1 text-xs text-ink-muted sm:block">
                <p className="truncate font-semibold text-ink">
                  {retail ? 'Retail' : merchant ? merchant.name : 'Corporate'}
                  {originCity && destCity ? ` · ${originCity} → ${destCity}` : ''}
                  {q ? ` · Zone ${q.zone} · ${q.chargeableWeight} kg` : ''}
                  {` · ${serviceLabel(v.service)}`}
                  {v.paymentType === 'cod' && Number(v.cod) > 0 ? ` · COD ${fmtCurrency(v.cod, currency)}` : ''}
                </p>
                {q ? (
                  <p className="truncate tabular-nums">
                    {foc ? `Free of cost (normal price ${fmtCurrency(q.waived, currency)})` : [
                      ['Freight', q.base + q.weight], ['Fuel', q.fuel], ['Remote', q.remote], ['COD fee', q.codFee], ['Insurance', q.insurance], ['Packing', q.packaging], ...q.extraLines.map((x) => [x.name, x.amount]), ...q.taxLines.map((t) => [t.name, t.amount]),
                    ].filter(([, n]) => n).map(([l, n]) => `${l} ${fmtCurrency(n, currency)}`).join(' + ')}
                  </p>
                ) : <p className={clsx(noRateText && 'text-danger')}>{noRateText || 'Choose both cities to see the price.'}</p>}
              </div>
              <button type="button" className="text-xs font-medium text-ink-muted hover:text-danger" onClick={() => { writeDraft(draftKey, null); navigate('/shipments'); }}>Discard</button>
              {q && <span className="order-first flex-1 whitespace-nowrap text-sm sm:order-none sm:flex-none"><span className="hidden sm:inline">Total </span><b className="text-lg tabular-nums text-ink">{fmtCurrency(due, currency)}</b></span>}
              <button type="submit" data-book="yes" className="btn-primary !py-1.5" disabled={booking}>{booking ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <CheckCircle2 size={15} aria-hidden />} {booking ? 'Booking...' : <span>Book<span className="hidden sm:inline"> shipment</span></span>}</button>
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
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Products</dt><dd className="text-end">{fields.length}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Package</dt><dd className="text-end">{v.pieces || 0} pc, {v.weight || 0} kg</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-ink-muted">Service</dt><dd className="text-end">{serviceLabel(v.service)}, {activeTerm ? activeTerm.label : paymentTypeLabel(v.paymentType)}</dd></div>
          </dl>
          {!q && <p className="border-t border-line py-6 text-center text-sm text-ink-muted">Choose the sender and receiver cities to see the price.</p>}
          {q && (
            <div className="border-t border-line pt-2">
              <p className="mb-2 text-xs text-ink-muted">{originCity} to {destCity} - Zone {q.zone} - {q.chargeableWeight} kg chargeable{q.areaRule ? ` - ${q.areaRule.value} rate` : ''}</p>
              <PriceLine label={`Base freight (${q.chargeableWeight} kg)`} value={q.base + q.weight} currency={currency} />
              <PriceLine label={`Fuel surcharge (${q.fuelPct}%)`} value={q.fuel} currency={currency} />
              <PriceLine label="Remote area" value={q.remote} currency={currency} />
              <PriceLine label="COD fee" value={q.codFee} currency={currency} />
              <PriceLine label="Insurance" value={q.insurance} currency={currency} />
              <PriceLine label="Packaging" value={q.packaging} currency={currency} />
              {q.extraLines.map((x, i) => <PriceLine key={`x${i}`} label={x.name} value={x.amount} currency={currency} />)}
              {taxLinesShown(q).map((t) => <PriceLine key={t.label} label={t.label} value={t.amount} currency={currency} />)}
              <PriceLine label="Total" value={q.total} currency={currency} bold />
              {q.customRate && q.cardFreight == null && <p className="mt-2 rounded bg-primary-light px-2 py-1 text-xs">Custom plan price for this region used as base freight.</p>}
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
      {planOpen && canCustomPlan && q && (
        <CustomPlanModal
          onClose={() => setPlanOpen(false)}
          plan={customPlan}
          card={quoteFor(v.service, null)}
          quoteWith={(plan) => quoteFor(v.service, planOverride(plan))}
          currency={currency}
          isCod={retailCod}
          cod={v.cod}
          salesPct={v.codSalesPct}
          whtPct={v.codWhtPct}
          onAdd={addPlan}
        />
      )}
    </div>
  );
}
