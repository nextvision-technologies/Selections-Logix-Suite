// The price worked out line by line, and for COD what the customer is paid.
// Used by the customer form (live price check) and Create Shipment, so both always look and add up the same.
import clsx from 'clsx';
import { fmtCurrency } from '../utils/format.js';
import { taxLinesShown } from '../utils/pricing.js';

const baseLabel = (q) => {
  const column = q.slabColumn ? ` · ${q.slabColumn}` : '';
  if (q.flatRate) return `Truck price (custom${column})`;
  if (q.slabUpTo) return `Base freight (custom${column}, up to ${q.slabUpTo} kg)`;
  return `Base freight (${q.customRate ? 'custom, ' : ''}${q.chargeableWeight} kg)`;
};

/**
 * q: a quote. cod: the COD collected (0 hides the payout part). codTax: { sales, wht } from codTaxes().
 * compact: smaller lines, for the one-page booking screen.
 */
export default function PriceBreakdown({ q, currency = 'PKR', totalLabel = 'Delivery charges', cod = 0, codTax = { sales: 0, wht: 0 }, salesPct, whtPct, paidLabel = 'Paid to customer', compact, noRateText = 'No rate is set for this plan, route and weight.' }) {
  if (q.noRate) return <p data-price role="alert" className="rounded-lg bg-danger-light p-3 text-sm font-medium text-danger-dark">{noRateText}</p>;
  const money = (n) => fmtCurrency(n, currency);
  const charges = [
    // The rate card prices the first 0.5 kg and the rest per kg; shown as one freight for the whole weight.
    // A custom weight table keeps its own line for weight above its last row.
    ...(q.slabUpTo ? [[baseLabel(q), q.base], ['Additional weight', q.weight]] : [[baseLabel(q), q.base + q.weight]]),
    [`Fuel surcharge (${q.fuelPct}%)`, q.fuel],
    ['Remote area', q.remote],
    ['COD fee', q.codFee],
    ['Insurance', q.insurance],
    ['Packaging', q.packaging],
    ...(q.extraLines || []).map((x) => [x.name, x.amount]),
    ...taxLinesShown(q).map((t) => [t.label, t.amount, t.total]),
  ].filter(([, n]) => n);
  const payout = [
    ['COD collected', money(cod)],
    ['Less delivery charges', `-${money(q.total)}`],
    codTax.sales > 0 && [`Less sales tax (${salesPct}%)`, `-${money(codTax.sales)}`],
    codTax.wht > 0 && [`Less withholding tax (${whtPct}%)`, `-${money(codTax.wht)}`],
  ].filter(Boolean);
  const row = 'flex justify-between gap-2';
  return (
    <div data-price className={clsx('rounded-xl bg-white ring-1 ring-line', compact ? 'px-2.5 py-1.5 text-sm md:text-xs md:leading-4' : 'p-4 text-sm shadow-card')}>
      {charges.map(([label, n, sum], i) => (
        <p key={i} className={clsx(row, !compact && 'py-0.5', sum && 'border-t border-dashed border-line font-semibold', sum && !compact && 'mt-1 pt-1')}>
          <span className={clsx('min-w-0', !sum && 'text-ink-muted', compact && 'truncate')}>{label}</span><span className="tabular shrink-0">{money(n)}</span>
        </p>
      ))}
      <p className={clsx(row, 'border-t border-line font-bold', compact ? 'mt-0.5 pt-0.5 md:text-sm md:leading-5' : 'mt-1 pt-2')}><span>{totalLabel}</span><span className="tabular">{money(q.total)}</span></p>
      {cod > 0 && (
        <div className={clsx('rounded-lg bg-slate-50', compact ? 'mt-1 px-2 py-1' : 'mt-3 p-2.5 text-xs')}>
          {payout.map(([label, text]) => <p key={label} className={row}><span>{label}</span><span className="tabular">{text}</span></p>)}
          <p className={clsx(row, 'border-t border-line font-bold', compact ? 'mt-0.5 pt-0.5' : 'mt-1 pt-1')}><span>{paidLabel}</span><span className="tabular">{money(cod - q.total - codTax.sales - codTax.wht)}</span></p>
        </div>
      )}
    </div>
  );
}
