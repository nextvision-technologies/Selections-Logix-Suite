// The real reason a save failed: the server's own message, the action, HTTP status, time and the
// Appwrite execution id, plus the cause and the fix when it is a known problem. Stays until closed.
import { AlertTriangle, Copy, Lightbulb, X } from 'lucide-react';
import { toast } from '../store/uiStore.js';

export default function ServerErrorBox({ error, title = 'The server did not save this', onClose }) {
  if (!error) return null;
  const rows = [
    ['Server said', error.serverMessage || error.message],
    ['Action', error.action],
    ['HTTP status', error.status],
    ['Execution ID', error.executionId],
    ['Time', error.at ? new Date(error.at).toLocaleString() : null],
  ].filter(([, v]) => v !== undefined && v !== null && v !== '');
  const copy = () => {
    const text = [title, error.message, ...rows.map(([k, v]) => `${k}: ${v}`), error.hint ? `Cause / fix: ${error.hint}` : ''].filter(Boolean).join('\n');
    navigator.clipboard?.writeText(text).then(() => toast.success('Error details copied')).catch(() => {});
  };
  return (
    <div role="alert" className="animate-fade-up overflow-hidden rounded-2xl border border-danger/40 bg-danger-light/60 text-sm">
      <div className="flex items-start gap-2 border-b border-danger/20 px-4 py-2.5">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-danger-dark">{title}</p>
          <p className="text-danger-dark">{error.message}</p>
        </div>
        <button type="button" className="rounded p-1 text-ink-muted hover:bg-white/60" onClick={copy} title="Copy the details" aria-label="Copy the error details"><Copy size={15} /></button>
        {onClose && <button type="button" className="rounded p-1 text-ink-muted hover:bg-white/60" onClick={onClose} aria-label="Close"><X size={15} /></button>}
      </div>
      {error.hint && (
        <p className="flex items-start gap-2 border-b border-danger/20 bg-amber-50 px-4 py-2 text-amber-900">
          <Lightbulb size={16} className="mt-0.5 shrink-0" aria-hidden /> <span><b>Cause and fix:</b> {error.hint}</span>
        </p>
      )}
      {rows.length > 0 && (
        <dl className="grid gap-x-4 gap-y-1 px-4 py-2.5 text-xs sm:grid-cols-[auto_1fr]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-semibold text-ink-muted">{k}</dt>
              <dd className="break-all font-mono text-ink">{String(v)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
