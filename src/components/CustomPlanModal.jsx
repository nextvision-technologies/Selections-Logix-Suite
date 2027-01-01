// Retail: the manager's own prices and taxes for one booking, in one popup with the price worked out live.
// Every field starts on the rate card's value. Only what is changed is saved on the booking, so the rest
// keeps following the rate card when the weight or the city changes later.
import { useState } from 'react';
import clsx from 'clsx';
import { Plus, Trash2 } from 'lucide-react';
import PriceBreakdown from './PriceBreakdown.jsx';
import { Modal } from './ui/index.jsx';
import { FieldError } from './forms/EntityForm.jsx';
import { codTaxes } from '../utils/pricing.js';

const MAX_ROWS = 10;
const MAX_AMOUNT = 1000000;
const filled = (x) => x !== '' && x != null;

function Field({ id, label, value, onChange, error }) {
  return (
    <div>
      <label htmlFor={id} className="label whitespace-nowrap">{label}</label>
      <input id={id} type="number" min={0} step="any" inputMode="decimal" aria-invalid={!!error} className={clsx('input tabular', error && 'input-error')} value={value} onChange={(e) => onChange(e.target.value)} />
      <FieldError message={error} />
    </div>
  );
}

/**
 * plan: the plan on the booking, or null. card: the quote without a plan. quoteWith(plan): the quote with one.
 * onAdd({ plan, salesPct, whtPct }): plan is null when nothing differs from the rate card.
 */
export default function CustomPlanModal({ onClose, plan, card, quoteWith, currency, isCod, cod, salesPct, whtPct, onAdd }) {
  const unit = currency === 'PKR' ? 'Rs' : currency;
  const fromCard = { freight: card.base + card.weight, fuelPct: card.fuelPct, remote: card.remote, codFee: card.codFee, taxPct: card.taxPct };
  const keys = ['freight', 'fuelPct', ...(card.remote > 0 ? ['remote'] : []), ...(isCod ? ['codFee'] : []), 'taxPct'];
  const [v, setV] = useState(() => ({
    ...Object.fromEntries(Object.keys(fromCard).map((k) => [k, String(filled(plan?.[k]) ? plan[k] : fromCard[k])])),
    salesPct: String(salesPct ?? ''), whtPct: String(whtPct ?? ''),
    taxes: plan?.taxes || [], amounts: plan?.amounts || [],
  }));
  const [errors, setErrors] = useState({});
  const set = (k) => (value) => { setV((x) => ({ ...x, [k]: value })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const setRow = (list, i, k, value) => { set(list)(v[list].map((r, n) => (n === i ? { ...r, [k]: value } : r))); setErrors({}); };

  const built = () => {
    const out = { taxes: v.taxes, amounts: v.amounts };
    keys.forEach((k) => { if (filled(v[k]) && Number(v[k]) !== Number(fromCard[k])) out[k] = v[k]; });
    return out;
  };
  const q = quoteWith(built());
  const codTax = isCod ? codTaxes('', cod, v.salesPct, v.whtPct) : undefined;

  const add = () => {
    const bad = {};
    const range = (k, value, max, min = 0) => { if (!(Number(value) >= min && Number(value) <= max)) bad[k] = `Enter ${min ? 'an amount' : 'a number'} up to ${max.toLocaleString()}`; };
    keys.forEach((k) => { if (!filled(v[k])) bad[k] = 'Enter a value'; else range(k, v[k], k.endsWith('Pct') ? 100 : MAX_AMOUNT, k === 'freight' ? 1 : 0); });
    if (isCod) ['salesPct', 'whtPct'].forEach((k) => { if (!filled(v[k])) bad[k] = 'Enter a %, or 0'; else range(k, v[k], 100); });
    [['taxes', 'pct', 100], ['amounts', 'amount', MAX_AMOUNT]].forEach(([list, k, max]) => v[list].forEach((r, i) => {
      if (r.name.trim().length < 2) bad[`${list}${i}`] = 'Enter a name';
      else if (!(Number(r[k]) > 0 && Number(r[k]) <= max)) bad[`${list}${i}`] = k === 'pct' ? 'Enter a % up to 100' : 'Enter the amount';
    }));
    setErrors(bad);
    if (Object.keys(bad).length) return;
    const p = built();
    p.taxes = p.taxes.map((r) => ({ ...r, name: r.name.trim() }));
    p.amounts = p.amounts.map((r) => ({ ...r, name: r.name.trim() }));
    const changed = keys.some((k) => filled(p[k])) || p.taxes.length + p.amounts.length > 0;
    onAdd({ plan: changed ? p : null, salesPct: v.salesPct, whtPct: v.whtPct });
  };

  const field = (k, label) => <Field id={`plan-${k}`} label={label} value={v[k]} onChange={set(k)} error={errors[k]} />;
  const rows = (list, k, what, sign) => (
    <div className="space-y-2">
      {v[list].map((r, i) => (
        <div key={i}>
          <div className="flex gap-2">
            <input id={`plan-${list}-${i}-name`} aria-label={`${what} ${i + 1} name`} placeholder={`${what} name`} maxLength={30} autoComplete="off" className={clsx('input min-w-0 flex-1', errors[`${list}${i}`] && 'input-error')} value={r.name} onChange={(e) => setRow(list, i, 'name', e.target.value)} />
            <span className="relative w-28 shrink-0">
              <span aria-hidden className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-xs text-ink-muted">{sign}</span>
              <input id={`plan-${list}-${i}-${k}`} aria-label={`${what} ${i + 1} (${sign})`} type="number" min={0} step="any" inputMode="decimal" className={clsx('input tabular', sign.length > 2 ? '!ps-12' : '!ps-9', errors[`${list}${i}`] && 'input-error')} value={r[k]} onChange={(e) => setRow(list, i, k, e.target.value)} />
            </span>
            <button type="button" className="btn-ghost btn-sm shrink-0 !px-2 text-danger" aria-label={`Remove ${what.toLowerCase()} ${i + 1}`} onClick={() => { set(list)(v[list].filter((_, n) => n !== i)); setErrors({}); }}><Trash2 size={16} aria-hidden /></button>
          </div>
          <FieldError message={errors[`${list}${i}`]} />
        </div>
      ))}
      {v[list].length < MAX_ROWS && (
        <button type="button" className="btn-outline btn-sm" onClick={() => set(list)([...v[list], { name: '', [k]: '' }])}><Plus size={13} aria-hidden /> {what}</button>
      )}
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title="Custom plan"
      size="lg"
      footer={(
        <>
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" data-plan-add onClick={add}>Add</button>
        </>
      )}
    >
      {/* Enter adds the plan; it must never submit the booking behind the popup. */}
      <div className="grid items-start gap-5 md:grid-cols-2" onKeyDown={(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); add(); } }}>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {field('freight', `Base freight (${unit})`)}
            {field('fuelPct', 'Fuel surcharge %')}
            {card.remote > 0 && field('remote', `Remote area (${unit})`)}
            {isCod && field('codFee', `COD fee (${unit})`)}
            {field('taxPct', 'Tax %')}
          </div>
          {rows('taxes', 'pct', 'Extra tax', '%')}
          {rows('amounts', 'amount', 'Extra amount', unit)}
          {isCod && (
            <div className="grid grid-cols-2 gap-3 border-t border-line pt-3">
              {field('salesPct', 'Sales tax % (COD)')}
              {field('whtPct', 'Withholding tax % (COD)')}
            </div>
          )}
        </div>
        <div className="md:sticky md:top-0" data-plan-review>
          <PriceBreakdown q={q} currency={currency} totalLabel="Delivery charges" cod={isCod ? Number(cod) || 0 : 0} codTax={codTax} salesPct={v.salesPct} whtPct={v.whtPct} paidLabel="Paid to sender" />
        </div>
      </div>
    </Modal>
  );
}
