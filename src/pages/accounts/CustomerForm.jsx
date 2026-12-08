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
import { ChevronLeft, ChevronRight, Copy, Download, Eye, EyeOff, FileText, History, KeyRound, Loader2, Plus, Save, Sparkles, Trash2, X } from 'lucide-react';
import { Card, FileDropzone, PageHeader, PageSkeleton, Stepper } from '../../components/ui/index.jsx';
import { FieldError } from '../../components/forms/EntityForm.jsx';
import { RecordNotFound } from '../../components/layout/Fallbacks.jsx';
import { useAuth } from '../../store/authStore.js';
import { confirm, toast } from '../../store/uiStore.js';
import { CITY_NAMES, CITY_MAP } from '../../data/geo.js';
import { formatCnic, fmtDate } from '../../utils/format.js';
import { syncFromDb } from '../../hooks/useDbSync.js';
import { prepareDocuments } from '../../utils/pdfCompress.js';
import { useFormDraft } from '../../hooks/useFormDraft.js';
import { PAYMENT_TERMS, normalizePlans, paymentTermsFor, SHIPPING_PLANS } from '../../utils/pricing.js';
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

const schema = z.object({
  business_name: req('Business name', 120).refine(isBusinessName, BUSINESS_NAME_MESSAGE),
  shipping_plans: z.array(z.string()).min(1, 'Choose at least one shipping plan'),
  payment_types: z.array(z.string()).min(1, 'Choose at least one payment type'),
  owner_name: zPersonName('Owner name'),
  cnic: zCnicOptional(),
  ntn: z.string().trim().refine((v) => !v || isNtn(v), NTN_MESSAGE),
  phone: zPhone('Phone'),
  email: zEmailOptional(),
  office_address: opt('Office address', 250),
  city: z.string().trim(),
  branch_id: req('Branch'),
  banks: z.array(bankSchema).max(MAX_BANKS, `At most ${MAX_BANKS} bank accounts`),
  rate_card: z.string(),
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
  banks: [{ bank_name: '', account_title: '', iban: '' }], rate_card: 'Standard', discount_pct: 0, credit_limit: 0, status: 'Active', kyc_status: 'Pending', notes: '',
  pickups: [blankPickup()], contacts: [blankContact()], create_login: false, login_password: '',
};

const s = (v) => v ?? '';
const fromDb = (c) => ({
  ...EMPTY,
  business_name: c.business_name, shipping_plans: normalizePlans(c.shipping_plans), payment_types: paymentTermsFor(c), owner_name: c.owner_name, cnic: s(c.cnic), ntn: s(c.ntn), phone: c.phone,
  email: s(c.email), office_address: s(c.office_address), city: s(c.city), branch_id: s(c.branch_id),
  // Saved accounts; older customers only have the single bank detail on the customer row.
  banks: c.bank_accounts?.length
    ? c.bank_accounts.map((b) => ({ bank_name: s(b.bank_name), account_title: s(b.account_title), iban: s(b.iban) }))
    : [{ bank_name: s(c.bank_name), account_title: s(c.account_title), iban: s(c.iban) }],
  rate_card: c.rate_card, discount_pct: Number(c.discount_pct), credit_limit: Number(c.credit_limit),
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
    desc: 'What they ship, how they pay, their pricing terms and where riders collect parcels.',
    fields: ['shipping_plans', 'payment_types', 'rate_card', 'discount_pct', 'credit_limit', 'status', 'kyc_status', 'notes', 'pickups'],
  },
  {
    title: 'Contacts, bank & documents',
    desc: 'Optional: people to call, the bank account for COD payouts and KYC documents.',
    fields: ['contacts', 'banks'],
  },
];
const LAST = STEPS.length - 1;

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

  const { register, control, handleSubmit, watch, reset, setValue, getValues, setError, trigger, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: { ...EMPTY, create_login: !isEdit && isAdmin }, mode: 'onTouched' });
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
  const goTo = (i) => { setStep(i); window.scrollTo({ top: 0, behavior: 'smooth' }); };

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
    if (ok && loginOk) goTo(Math.min(step + 1, LAST));
    else toast.error('Please fix the highlighted fields');
  };

  // Saving with an error on another step opens that step.
  const onInvalid = (errs) => {
    const at = STEPS.findIndex((st) => st.fields.some((f) => errs[f]));
    if (at >= 0 && at !== step) goTo(at);
    toast.error('Please fix the highlighted fields');
  };

  const onSubmit = async (v) => {
    setSaving(true);
    try {
      const { pickups: pk, contacts: ct, banks: bk, create_login: wantLogin, login_password: loginPassword, ...customer } = v;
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
                <Field label="City" name="city" register={register} error={errors.city}>{Select({ options: CITY_NAMES })}</Field>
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
        <div className="grid animate-fade-up items-start gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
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
                    <p className="mt-1 text-xs text-danger">Credit needs a credit limit above 0 under Account terms, or credit bookings will be refused.</p>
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
                        <Field label="City" name={`pickups.${i}.city`} required register={register} error={err(`pickups.${i}.city`)}>{Select({ options: CITY_NAMES })}</Field>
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
                            <Field label="Return city" name={`pickups.${i}.return_city`} required register={register} error={err(`pickups.${i}.return_city`)}>{Select({ options: CITY_NAMES })}</Field>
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
          </div>
          <div className="space-y-4 lg:sticky lg:top-20">
            <Card title="Account terms">
              <div className="grid gap-3">
                <Field label="Rate card" name="rate_card" register={register} error={errors.rate_card}>{(p) => <select {...p}>{RATE_CARDS.map((r) => <option key={r}>{r}</option>)}</select>}</Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Discount %" name="discount_pct" type="number" step="0.5" register={register} error={errors.discount_pct} />
                  <Field label="Credit limit (PKR)" name="credit_limit" type="number" register={register} error={errors.credit_limit} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Status" name="status" register={register} error={errors.status}>{(p) => <select {...p}>{['Active', 'Inactive', 'Suspended'].map((r) => <option key={r}>{r}</option>)}</select>}</Field>
                  <Field label="KYC" name="kyc_status" register={register} error={errors.kyc_status}>{(p) => <select {...p}>{['Pending', 'Verified', 'Rejected'].map((r) => <option key={r}>{r}</option>)}</select>}</Field>
                </div>
                <Field label="Notes" name="notes" register={register} error={errors.notes}>{(p) => <textarea rows={3} {...p} />}</Field>
              </div>
            </Card>
          </div>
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
