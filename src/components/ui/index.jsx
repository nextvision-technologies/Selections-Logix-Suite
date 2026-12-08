// Reusable primitives: StatCard, StatusBadge, Modal, Drawer, Stepper, Timeline, Tabs,
// EmptyState, ConfirmHost, ToastHost, FileDropzone, DateRangePicker, skeletons, page header.
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { AlertTriangle, Check, CheckCircle2, Info, Inbox, RefreshCw, UploadCloud, X, XCircle } from 'lucide-react';
import { subDays } from 'date-fns';
import { useBusy, useConfirmStore, useToasts, toast } from '../../store/uiStore.js';
import { statusTone } from '../../utils/status.js';
import { fmtDateTime, isoDay } from '../../utils/format.js';

export function StatusBadge({ status, className }) {
  return (
    <span className={clsx('inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium', statusTone(status), className)}>
      {status}
    </span>
  );
}

// Icon tile and corner glow per tone. Danger is kept for figures that need attention.
const TONES = {
  default: ['bg-primary-light text-primary-dark', 'bg-primary'],
  blue: ['bg-blue-100 text-blue-800', 'bg-blue-600'],
  green: ['bg-emerald-100 text-emerald-800', 'bg-emerald-600'],
  violet: ['bg-violet-100 text-violet-700', 'bg-violet-500'],
  danger: ['bg-danger-light text-danger', 'bg-danger'],
};

export function StatCard({ label, value, hint, icon: Icon, tone = 'default', onClick }) {
  const Comp = onClick ? 'button' : 'div';
  const [tile, glow] = TONES[tone] || TONES.default;
  return (
    <Comp type={onClick ? 'button' : undefined} onClick={onClick} className={clsx('card group relative block h-full w-full overflow-hidden p-4 text-start sm:p-5', onClick && 'card-hover')}>
      <span aria-hidden className={clsx('pointer-events-none absolute -end-8 -top-8 h-24 w-24 rounded-full opacity-[.12] blur-2xl transition-opacity group-hover:opacity-25', glow)} />
      <div className="relative flex items-start justify-between gap-3">
        <p className="text-[13px] font-medium leading-5 text-ink-muted">{label}</p>
        {Icon && (
          <span className={clsx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:scale-110', tile)}>
            <Icon size={19} aria-hidden />
          </span>
        )}
      </div>
      <p className={clsx('relative mt-1 whitespace-nowrap font-brand text-[26px] font-bold leading-tight tracking-tight tabular', tone === 'danger' && 'text-danger')}>{value}</p>
      {hint && <p className="relative mt-1 text-xs text-ink-muted">{hint}</p>}
    </Comp>
  );
}

/** Thin bar at the top of the window while the server is saving or loading something. */
export function BusyBar() {
  const busy = useBusy((s) => s.count > 0);
  useEffect(() => {
    document.documentElement.classList.toggle('cursor-progress', busy);
  }, [busy]);
  return (
    <>
      <div aria-hidden className={clsx('pointer-events-none fixed inset-x-0 top-0 z-[70] h-[3px] overflow-hidden bg-primary/20 transition-opacity duration-300', busy ? 'opacity-100' : 'opacity-0')}>
        <div className="h-full w-1/3 rounded-full bg-gradient-to-r from-primary via-amber-400 to-primary-hover [animation:busy-slide_1.1s_ease-in-out_infinite]" />
      </div>
      <span className="sr-only" role="status" aria-live="polite">{busy ? 'Working...' : ''}</span>
    </>
  );
}

/** Refresh button that spins and is disabled until the reload finishes. */
export function RefreshButton({ onRefresh, label = 'Refresh', className = 'btn-outline' }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await onRefresh(); } finally { setBusy(false); }
  };
  return (
    <button type="button" className={className} onClick={run} disabled={busy}>
      <RefreshCw size={15} className={busy ? 'animate-spin' : ''} aria-hidden /> {busy ? 'Refreshing...' : label}
    </button>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="mb-5 flex animate-fade-up flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl text-ink sm:text-[28px]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-muted"><bdi>{subtitle}</bdi></p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className, bodyClass = 'p-4 sm:p-5' }) {
  return (
    <section className={clsx('card', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line/80 px-4 py-3.5 sm:px-5">
          <h2 className="text-[15px] text-ink">{title}</h2>
          {actions}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function KV({ label, children }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium">{children || '-'}</dd>
    </div>
  );
}

export function Skeleton({ className }) {
  return <div className={clsx('animate-pulse rounded-lg bg-slate-200/80', className)} />;
}

/**
 * Full-area loader used while a screen or its data loads: the logo inside a spinning ring,
 * a clear title, a hint and a moving bar, centred so the page never looks blank.
 */
export function PageSkeleton({ label = 'Loading', hint = 'Fetching the latest data. This only takes a moment.' }) {
  return (
    <div className="flex min-h-[62vh] animate-fade-in items-center justify-center px-4 py-10" role="status" aria-live="polite" aria-label={label}>
      <div className="w-full max-w-md text-center">
        <div className="relative mx-auto mb-7 h-28 w-28">
          {/* Soft glow, a faint track and the spinning arc. */}
          <span aria-hidden className="absolute inset-2 rounded-full bg-primary/25 blur-2xl" />
          <span aria-hidden className="absolute inset-0 rounded-full border-[5px] border-slate-200/80" />
          <span aria-hidden className="absolute inset-0 animate-spin rounded-full border-[5px] border-transparent border-r-amber-300 border-t-primary-hover [animation-duration:900ms]" />
          <span className="absolute inset-[18px] flex items-center justify-center rounded-full bg-white shadow-lift ring-1 ring-line">
            <svg viewBox="0 0 32 32" className="h-11 w-11" aria-hidden>
              <rect width="32" height="32" rx="9" fill="#DC2626" />
              <path d="M8 11l8-4 8 4v10l-8 4-8-4z" fill="#FACC15" />
              <path d="M8 11l8 4 8-4M16 15v10" stroke="#111827" strokeWidth="1.5" fill="none" />
            </svg>
          </span>
        </div>
        <p className="font-brand text-2xl font-bold tracking-tight text-ink sm:text-[28px]">{label.replace(/\.+$/, '')}<span className="inline-block w-6 text-start [animation:busy-dots_1.4s_steps(4)_infinite]" aria-hidden>...</span></p>
        <p className="mx-auto mt-2 max-w-sm text-sm text-ink-muted sm:text-[15px]">{hint}</p>
        <div className="mx-auto mt-7 h-1.5 w-56 overflow-hidden rounded-full bg-slate-200/80">
          <div className="h-full w-1/3 rounded-full bg-gradient-to-r from-primary via-amber-400 to-primary-hover [animation:busy-slide_1.2s_ease-in-out_infinite]" />
        </div>
      </div>
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title = 'Nothing here yet', message, action }) {
  return (
    <div className="flex animate-fade-up flex-col items-center justify-center px-4 py-12 text-center">
      <span className="relative mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-primary-light to-amber-100 text-primary-dark shadow-sm ring-8 ring-primary-light/40">
        <Icon size={26} aria-hidden />
      </span>
      <p className="font-brand text-base font-bold">{title}</p>
      {message && <p className="mt-1 max-w-sm text-sm text-ink-muted">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Keeps Tab inside an open dialog, closes on Escape and restores focus afterwards. */
function useDialog(open, onClose) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const node = ref.current;
    const focusable = () => [...node.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
    (focusable().find((el) => el.dataset.autofocus !== undefined || ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) || node).focus();
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current?.();
      } else if (e.key === 'Tab') {
        const items = focusable();
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    node.addEventListener('keydown', onKey);
    return () => {
      node.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [open]);
  return ref;
}

const SIZES = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' };

export function Modal({ open, onClose, title, children, footer, size = 'md' }) {
  const ref = useDialog(open, onClose);
  const titleId = useId();
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-[#070D1F]/50 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className={clsx('flex max-h-[92vh] w-full animate-scale-in flex-col rounded-t-2xl bg-white shadow-pop outline-none sm:rounded-2xl', SIZES[size])}>
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 id={titleId} className="text-lg">{title}</h2>
          <button type="button" onClick={onClose} className="btn-ghost btn-sm" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="scroll-thin flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 rounded-b-2xl border-t border-line bg-slate-50/70 px-5 py-3.5">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({ open, onClose, title, children, footer, width = 'max-w-md' }) {
  const ref = useDialog(open, onClose);
  const titleId = useId();
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex animate-fade-in justify-end bg-[#070D1F]/50 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className={clsx('flex h-full w-full animate-slide-in flex-col bg-white shadow-pop outline-none', width)}>
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 id={titleId} className="text-lg">{title}</h2>
          <button type="button" onClick={onClose} className="btn-ghost btn-sm" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="scroll-thin flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmHost() {
  const { request, close } = useConfirmStore();
  const finish = (value) => {
    request?.resolve(value);
    close();
  };
  return (
    <Modal
      open={!!request}
      onClose={() => finish(false)}
      title={request?.title || 'Are you sure?'}
      size="sm"
      footer={(
        <>
          <button type="button" className="btn-outline" onClick={() => finish(false)}>Cancel</button>
          <button type="button" data-autofocus className={request?.danger ? 'btn-danger' : 'btn-primary'} onClick={() => finish(true)}>{request?.confirmLabel}</button>
        </>
      )}
    >
      <div className="flex gap-3">
        {request?.danger && <span className="h-fit rounded-full bg-danger-light p-2 text-danger"><AlertTriangle size={18} aria-hidden /></span>}
        <p className="text-sm text-gray-700">{request?.message}</p>
      </div>
    </Modal>
  );
}

const TOAST_STYLE = {
  success: { icon: CheckCircle2, cls: 'border-emerald-600/30 bg-white text-ink [&>svg:first-child]:text-emerald-600' },
  error: { icon: XCircle, cls: 'border-danger/30 bg-white text-danger-dark [&>svg:first-child]:text-danger' },
  info: { icon: Info, cls: 'border-line bg-white text-ink [&>svg:first-child]:text-blue-600' },
};

export function ToastHost() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed bottom-4 end-4 z-[60] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2" role="status" aria-live="polite">
      {toasts.map((t) => {
        const { icon: Icon, cls } = TOAST_STYLE[t.type];
        return (
          <div key={t.id} className={clsx('pointer-events-auto flex animate-scale-in items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm font-medium shadow-pop', cls)}>
            <Icon size={18} className="mt-0.5 shrink-0" aria-hidden />
            <p className="flex-1">{t.message}</p>
            <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss"><X size={14} /></button>
          </div>
        );
      })}
    </div>
  );
}

export function Tabs({ tabs, value, onChange, className }) {
  const onKey = (e, i) => {
    if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    onChange(tabs[next].value);
    e.currentTarget.parentElement.children[next]?.focus();
  };
  return (
    <div role="tablist" className={clsx('scroll-thin mb-4 flex gap-1 overflow-x-auto border-b border-line', className)}>
      {tabs.map((tab, i) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={value === tab.value}
          tabIndex={value === tab.value ? 0 : -1}
          onKeyDown={(e) => onKey(e, i)}
          onClick={() => onChange(tab.value)}
          className={clsx(
            '-mb-px whitespace-nowrap rounded-t-xl border-b-[3px] px-4 py-2.5 text-sm font-semibold transition-colors',
            value === tab.value ? 'border-primary-hover bg-primary-light/70 text-ink' : 'border-transparent text-slate-500 hover:border-slate-300 hover:bg-slate-100/70 hover:text-ink',
          )}
        >
          {tab.label}
          {tab.count !== undefined && <span className={clsx('ms-1.5 rounded-full px-1.5 py-px text-xs', value === tab.value ? 'bg-primary-light text-primary-dark' : 'bg-slate-100')}>{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Stepper({ steps, current, onStepClick, failed }) {
  return (
    <ol className="scroll-thin flex items-center gap-1 overflow-x-auto pb-1">
      {steps.map((step, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={step} className="flex flex-1 items-center gap-1 last:flex-none">
            <button
              type="button"
              disabled={!onStepClick || i > current}
              onClick={() => onStepClick?.(i)}
              aria-current={active ? 'step' : undefined}
              className="flex items-center gap-2 disabled:cursor-default"
            >
              <span className={clsx(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold',
                done && 'border-primary bg-primary text-ink',
                active && !failed && 'border-primary-hover bg-white text-ink',
                active && failed && 'border-danger bg-danger-light text-danger-dark',
                !done && !active && 'border-line bg-white text-ink-muted',
              )}
              >
                {done ? <Check size={14} aria-hidden /> : i + 1}
              </span>
              <span className={clsx('whitespace-nowrap text-xs font-medium', active ? 'text-ink' : 'text-ink-muted')}>{step}</span>
            </button>
            {i < steps.length - 1 && <span className={clsx('mx-1 h-0.5 min-w-4 flex-1', done ? 'bg-primary' : 'bg-line')} />}
          </li>
        );
      })}
    </ol>
  );
}

const BAD_EVENTS = ['Failed Attempt', 'Return to Origin', 'Returned', 'Cancelled'];

export function Timeline({ events }) {
  const ordered = [...events].reverse();
  return (
    <ol className="relative">
      {ordered.map((e, i) => {
        const bad = BAD_EVENTS.includes(e.status);
        return (
          <li key={`${e.status}-${e.at}-${i}`} className="relative flex gap-3 pb-5 last:pb-0">
            {i < ordered.length - 1 && <span className="absolute start-[9px] top-5 h-full w-0.5 bg-line" aria-hidden />}
            <span className={clsx('relative mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full', bad ? 'bg-danger text-white' : i === 0 ? 'bg-primary text-ink' : 'bg-primary-light text-primary-dark')}>
              {bad ? <X size={12} aria-hidden /> : <Check size={12} aria-hidden />}
            </span>
            <div className="min-w-0">
              <p className={clsx('text-sm font-semibold', bad && 'text-danger-dark')}>{e.status}</p>
              {e.note && <p className="text-sm text-gray-700">{e.note}</p>}
              <p className="text-xs text-ink-muted">{fmtDateTime(e.at)}{e.location ? ` - ${e.location}` : ''}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function FileDropzone({ onFiles, accept, multiple = false, hint = 'Drag and drop, or click to browse', compact }) {
  const [drag, setDrag] = useState(false);
  const input = useRef(null);
  const handle = (fileList) => {
    const files = [...fileList];
    if (!files.length) return;
    const allowed = accept?.split(',').map((a) => a.trim().toLowerCase());
    const bad = allowed && files.find((f) => !allowed.some((a) => (a.endsWith('/*') ? f.type.startsWith(a.slice(0, -1)) : f.name.toLowerCase().endsWith(a) || f.type === a)));
    if (bad) {
      toast.error(`${bad.name} is not an accepted file type (${accept})`);
      return;
    }
    onFiles(files);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => input.current?.click()}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.current?.click(); } }}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); handle(e.dataTransfer.files); }}
      className={clsx('flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed text-center transition-colors', compact ? 'p-4' : 'p-8', drag ? 'border-primary-hover bg-primary-light' : 'border-line hover:bg-surface')}
    >
      <UploadCloud size={compact ? 20 : 28} className="mb-2 text-ink-muted" aria-hidden />
      <p className="text-sm font-medium">{hint}</p>
      {accept && <p className="mt-0.5 text-xs text-ink-muted">Accepted: {accept}</p>}
      <input ref={input} type="file" hidden accept={accept} multiple={multiple} onChange={(e) => { handle(e.target.files); e.target.value = ''; }} />
    </div>
  );
}

const PRESETS = [['7D', 7], ['30D', 30], ['90D', 90]];

/** value: { from: 'yyyy-MM-dd' | '', to: 'yyyy-MM-dd' | '' } */
export function DateRangePicker({ value, onChange }) {
  const pick = (days) => onChange({ from: isoDay(subDays(new Date(), days)), to: isoDay(new Date()) });
  const invalid = value.from && value.to && value.from > value.to;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input type="date" aria-label="From date" className={clsx('input !w-auto !py-1.5', invalid && 'input-error')} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
      <span className="text-xs text-ink-muted">to</span>
      <input type="date" aria-label="To date" className={clsx('input !w-auto !py-1.5', invalid && 'input-error')} value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
      {PRESETS.map(([label, days]) => (
        <button key={label} type="button" className="btn-outline btn-sm" onClick={() => pick(days)}>{label}</button>
      ))}
      {(value.from || value.to) && <button type="button" className="btn-ghost btn-sm" onClick={() => onChange({ from: '', to: '' })}>Clear</button>}
    </div>
  );
}

/** True when an ISO date falls in a {from,to} day range (inclusive). */
export const inRange = (iso, { from, to }) => {
  const day = isoDay(iso);
  return (!from || day >= from) && (!to || day <= to);
};

export function Toggle({ checked, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={clsx('relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-primary-hover' : 'bg-gray-300')}>
      <span className={clsx('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all', checked ? 'start-[18px]' : 'start-0.5')} />
    </button>
  );
}
