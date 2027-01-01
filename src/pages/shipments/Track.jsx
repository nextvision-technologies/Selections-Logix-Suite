// Public tracking page: no login. Deliberately hides merchant, money and full phone details.
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { PackageSearch, Search } from 'lucide-react';
import { EmptyState, StatusBadge, Stepper, Timeline } from '../../components/ui/index.jsx';
import { useData } from '../../store/dataStore.js';
import { trackShipment } from '../../lib/api.js';
import { HAPPY_PATH } from '../../utils/status.js';
import { serviceLabel } from '../../utils/pricing.js';
import { fmtDate } from '../../utils/format.js';

export default function Track() {
  const { awb } = useParams();
  const navigate = useNavigate();
  const shipments = useData((s) => s.shipments);
  const [code, setCode] = useState(awb || '');
  useEffect(() => { setCode(awb || ''); }, [awb]);
  // Signed-in staff already have the parcel loaded; anyone else asks the server (public, no login).
  const local = awb ? shipments.find((x) => x.awb === awb.trim().toUpperCase()) : null;
  const [remote, setRemote] = useState({ awb: null, shipment: null, loading: false });
  useEffect(() => {
    if (!awb || local) return undefined;
    let live = true;
    setRemote({ awb, shipment: null, loading: true });
    trackShipment(awb).then((sh) => { if (live) setRemote({ awb, shipment: sh, loading: false }); })
      .catch(() => { if (live) setRemote({ awb, shipment: null, loading: false }); });
    return () => { live = false; };
  }, [awb, local]);
  const s = local || (remote.awb === awb ? remote.shipment : null);
  // Until the answer for this number arrives it is still loading, so "not found" never flashes first.
  const loading = Boolean(awb) && !local && (remote.loading || remote.awb !== awb);

  const stepIdx = s ? HAPPY_PATH.indexOf(s.status) : -1;
  const lastHappy = s ? (stepIdx >= 0 ? stepIdx : [...s.events].reverse().map((e) => HAPPY_PATH.indexOf(e.status)).find((i) => i >= 0) ?? 0) : 0;

  return (
    <div className="bg-surface">
      <section className="relative overflow-hidden bg-gradient-to-br from-[#991B1B] via-[#7F1D1D] to-[#450A0A] text-white">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(rgba(255,255,255,.08)_1px,transparent_1px)] [background-size:22px_22px]" />
        <div className="relative mx-auto max-w-2xl px-4 pb-16 pt-12 text-center sm:pt-16">
          <h1 className="text-3xl text-white sm:text-4xl">Track your shipment</h1>
          <p className="mt-2 text-red-100">Enter the tracking number printed on your label.</p>
          <form className="mx-auto mt-6 flex max-w-xl gap-2 rounded-2xl bg-white p-2 shadow-lift" onSubmit={(e) => { e.preventDefault(); if (code.trim()) navigate(`/track/${code.trim().toUpperCase()}`); }}>
            <input aria-label="Enter tracking number" className="input !h-12 !border-transparent font-mono !shadow-none" placeholder="e.g. NCL-LHE-311226-000001" value={code} onChange={(e) => setCode(e.target.value)} />
            <button type="submit" className="btn-primary !h-12 px-5"><Search size={16} aria-hidden /> Track</button>
          </form>
        </div>
      </section>
      <div className="relative mx-auto -mt-8 max-w-2xl px-4 pb-12">

        {awb && loading && <div className="card p-8 text-center text-sm text-ink-muted" role="status">Looking up {awb.toUpperCase()}...</div>}
        {awb && !s && !loading && <div className="card"><EmptyState icon={PackageSearch} title="Tracking number not found" message={`${awb.toUpperCase()}: please check the number and try again.`} /></div>}
        {!awb && <div className="card"><EmptyState icon={PackageSearch} title="Enter tracking number" message="Your tracking number starts with NCL and is printed on the label." /></div>}

        {s && (
          <div className="space-y-4">
            <section className="card p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-lg font-bold">{s.awb}</p>
                <StatusBadge status={s.status} />
              </div>
              <Stepper steps={HAPPY_PATH} current={s.status === 'Delivered' ? HAPPY_PATH.length : stepIdx < 0 ? lastHappy + 1 : lastHappy} failed={stepIdx < 0} />
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <div><dt className="text-xs text-ink-muted">From</dt><dd className="font-medium">{s.originCity}</dd></div>
                <div><dt className="text-xs text-ink-muted">To</dt><dd className="font-medium">{s.destCity}</dd></div>
                <div><dt className="text-xs text-ink-muted">Service</dt><dd className="font-medium">{serviceLabel(s.service)}</dd></div>
                <div><dt className="text-xs text-ink-muted">Estimated delivery</dt><dd className="font-medium">{fmtDate(s.eta)}</dd></div>
              </dl>
            </section>
            <section className="card p-4">
              <h2 className="mb-3 text-sm font-semibold">Tracking history</h2>
              <Timeline events={s.events.map((e) => ({ status: e.status, at: e.at, location: e.location }))} />
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
