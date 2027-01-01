// Schema-driven form on react-hook-form + zod. Most add/edit dialogs in the app are this
// component plus a list of field definitions, so validation behaves the same everywhere.
import { forwardRef, useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import clsx from 'clsx';
import { Eye, EyeOff } from 'lucide-react';
import { Modal, Drawer } from '../ui/index.jsx';
import { SearchSelect } from '../CitySelect.jsx';
import {
  CNIC_MESSAGE, CNIC_RE, EMAIL_MESSAGE, PASSWORD_MESSAGE, PHONE_MESSAGE, cleanPhoneInput, isEmail, isPhone, isStrongPassword, phoneInputProps,
} from '../../utils/validation.js';
import { formatCnic } from '../../utils/format.js';

/** field: { name, label, type?, options?, required?, min?, max?, placeholder?, full?, help?, email?, phone?, cnic?, password?, maxLength? } */
export function buildSchema(fields) {
  const shape = {};
  fields.forEach((f) => {
    if (f.type === 'checkbox') {
      shape[f.name] = z.boolean().optional();
    } else if (f.type === 'number') {
      let n = z.coerce.number({ invalid_type_error: `${f.label} must be a number` });
      if (f.min !== undefined) n = n.min(f.min, `${f.label} must be at least ${f.min}`);
      if (f.max !== undefined) n = n.max(f.max, `${f.label} must be at most ${f.max}`);
      // An untouched optional number arrives as '' and should stay empty, not become 0.
      shape[f.name] = f.required
        ? z.preprocess((v) => (v === '' || v === null || v === undefined ? NaN : v), z.coerce.number({ invalid_type_error: `${f.label} is required` }).pipe(n))
        : z.preprocess((v) => (v === '' || v === null || v === undefined ? undefined : v), n.optional());
    } else {
      let s = z.string({ required_error: `${f.label} is required` }).trim();
      if (f.required) s = s.min(1, `${f.label} is required`);
      // Format checks skip blank values: emptiness is the "required" rule's job.
      if (f.maxLength) s = s.max(f.maxLength, `${f.label} must be at most ${f.maxLength} characters`);
      if (f.email) s = s.refine((v) => !v || isEmail(v), EMAIL_MESSAGE);
      if (f.phone) s = s.refine((v) => !v || isPhone(v), PHONE_MESSAGE);
      if (f.cnic) s = s.refine((v) => !v || CNIC_RE.test(v), CNIC_MESSAGE);
      if (f.password) s = z.string({ required_error: `${f.label} is required` }).refine((v) => (!f.required && !v) || isStrongPassword(v), PASSWORD_MESSAGE);
      if (f.pattern) s = s.refine((v) => !v || f.pattern.test(v), f.patternMessage || `${f.label} is not valid`);
      shape[f.name] = s;
    }
  });
  return z.object(shape);
}

export const opt = (o) => (typeof o === 'string' ? { value: o, label: o } : o);

export function FieldError({ message }) {
  if (!message) return null;
  return <p role="alert" className="mt-1.5 text-xs font-medium text-danger">{message}</p>;
}

/** A password box with an eye button that shows or hides what is typed. Takes the same props as <input>. */
export const PasswordInput = forwardRef(function PasswordInput({ className, ...props }, ref) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input ref={ref} {...props} type={shown ? 'text' : 'password'} className={clsx(className, '!pe-10')} />
      <button type="button" onClick={() => setShown((x) => !x)} aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} className="absolute inset-y-0 end-0 flex w-10 items-center justify-center text-ink-muted hover:text-ink">
        {shown ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
      </button>
    </div>
  );
});

const SEARCH_FROM = 15; // longer lists (cities, customers) get a search box

/** A select with many options, as a dropdown with a search box. */
function LongSelect({ field, control, id }) {
  const options = useMemo(() => [...(field.required ? [] : [{ value: '', label: '-' }]), ...field.options.map(opt)], [field.options, field.required]);
  return <SearchSelect id={id} name={field.name} control={control} options={options} disabled={field.disabled} />;
}

export function FieldRow({ field, register, control, error }) {
  const id = `f-${field.name}`;
  const cls = clsx('input', error && 'input-error');
  const searchable = field.type === 'select' && control && field.options.length > SEARCH_FROM;
  const a11y = { id, 'aria-invalid': !!error, disabled: field.disabled };
  if (field.type === 'checkbox') {
    return (
      <label htmlFor={id} className="flex items-center gap-2 pt-5 text-sm">
        <input type="checkbox" className="h-4 w-4 accent-primary-hover" {...a11y} {...register(field.name)} />
        {field.label}
      </label>
    );
  }
  return (
    <div>
      <label htmlFor={id} className="label">{field.label}{field.required && <span className="text-danger"> *</span>}</label>
      {searchable && <LongSelect field={field} control={control} id={id} />}
      {field.type === 'select' && !searchable && (
        <select className={cls} {...a11y} {...register(field.name)}>
          {!field.required && <option value="">-</option>}
          {field.required && <option value="">Select...</option>}
          {field.options.map(opt).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
      {field.type === 'textarea' && <textarea rows={field.rows || 3} className={cls} placeholder={field.placeholder} {...a11y} {...register(field.name)} />}
      {!['select', 'textarea'].includes(field.type) && (() => {
        const reg = register(field.name);
        // Phone and CNIC are cleaned while typing so impossible values cannot be entered.
        const clean = field.phone ? cleanPhoneInput : field.cnic ? formatCnic : null;
        const extra = field.phone ? phoneInputProps : field.cnic ? { inputMode: 'numeric', maxLength: 15, placeholder: '35202-1234567-1' } : { maxLength: field.maxLength };
        const Input = field.type === 'password' ? PasswordInput : 'input';
        return (
          <Input
            type={field.type === 'number' ? 'number' : field.type || 'text'}
            step={field.type === 'number' ? field.step || 'any' : undefined}
            className={cls}
            {...extra}
            placeholder={field.placeholder || extra.placeholder}
            autoComplete={field.type === 'password' ? 'new-password' : undefined}
            {...a11y}
            {...reg}
            onChange={clean ? (e) => { e.target.value = clean(e.target.value); return reg.onChange(e); } : reg.onChange}
          />
        );
      })()}
      {field.help && !error && <p className="mt-1 text-xs text-ink-muted">{field.help}</p>}
      <FieldError message={error?.message} />
    </div>
  );
}

const blankFor = (f) => (f.type === 'checkbox' ? false : '');

export function EntityForm({ fields, defaultValues, onSubmit, formId, schema, columns = 2, onBusy }) {
  const resolver = useMemo(() => zodResolver(schema || buildSchema(fields)), [fields, schema]);
  const initial = () => Object.fromEntries(fields.map((f) => [f.name, defaultValues?.[f.name] ?? f.default ?? blankFor(f)]));
  const { register, handleSubmit, reset, control, formState: { errors } } = useForm({ resolver, defaultValues: initial(), mode: 'onTouched' });
  // Re-seed when the dialog opens for a different record.
  const seedKey = JSON.stringify(defaultValues ?? null); // by value: callers pass inline objects
  useEffect(() => { reset(initial()); /* eslint-disable-next-line */ }, [seedKey]);
  return (
    <form
      id={formId}
      onSubmit={handleSubmit(async (values) => {
        onBusy?.(true);
        try { await onSubmit(values); } finally { onBusy?.(false); }
      })}
      noValidate
      className={clsx('grid gap-3', columns === 2 && 'sm:grid-cols-2')}>
      {fields.map((f) => (
        <div key={f.name} className={clsx(f.full && 'sm:col-span-2')}>
          <FieldRow field={f} register={register} control={control} error={errors[f.name]} />
        </div>
      ))}
    </form>
  );
}

/** Modal (or Drawer) wrapping an EntityForm with Save / Cancel. */
export function FormModal({ open, onClose, title, fields, defaultValues, onSubmit, submitLabel = 'Save', size = 'md', drawer, schema, extra }) {
  const formId = useMemo(() => `form-${Math.random().toString(36).slice(2, 8)}`, []);
  const [saving, setSaving] = useState(false);
  const Shell = drawer ? Drawer : Modal;
  return (
    <Shell
      open={open}
      onClose={onClose}
      title={title}
      size={size}
      footer={(
        <>
          <button type="button" className="btn-outline" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form={formId} className="btn-primary" disabled={saving}>
            {saving && <span className="h-4 w-4 animate-spin rounded-full border-2 border-ink/25 border-t-ink" aria-hidden />}
            {saving ? 'Saving...' : submitLabel}
          </button>
        </>
      )}
    >
      {open && <EntityForm formId={formId} fields={fields} defaultValues={defaultValues} onSubmit={onSubmit} schema={schema} onBusy={setSaving} />}
      {extra}
    </Shell>
  );
}
