// Public website pages: Home, Our Flow, About and Contact. Content describes what the system
// actually does (services, cities, the parcel journey); contact details come from data/company.js.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import {
  ArrowRight, Banknote, Building2, CheckCircle2, ClipboardList, Clock, Globe2, HandCoins, HeartHandshake, Mail, MapPin, MessageCircle,
  PackageCheck, PackageSearch, Phone, RotateCcw, ScanLine, Search, Send, ShieldCheck, Truck, Warehouse, Eye,
} from 'lucide-react';
import { CITY_GROUPS, NCL_SERVICE_CITIES, PK_CITY_COUNT } from '../../data/geo.js';
import { COMPANY } from '../../data/company.js';
import { toast } from '../../store/uiStore.js';
import { isPhone } from '../../utils/validation.js';

// ---------------------------------------------------------------- shared pieces
function PageHero({ eyebrow, title, text, children }) {
  return (
    <section className="relative overflow-hidden bg-gradient-to-br from-[#991B1B] via-[#7F1D1D] to-[#450A0A] text-white">
      <div aria-hidden className="absolute inset-0 bg-[radial-gradient(rgba(255,255,255,.08)_1px,transparent_1px)] [background-size:22px_22px]" />
      <div aria-hidden className="absolute -end-24 -top-24 h-80 w-80 rounded-full bg-primary/25 blur-3xl" />
      <div className="relative mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
        {eyebrow && <p className="mb-3 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-primary ring-1 ring-white/20">{eyebrow}</p>}
        <h1 className="max-w-3xl text-3xl leading-tight text-white sm:text-5xl">{title}</h1>
        {text && <p className="mt-4 max-w-2xl text-base text-red-100 sm:text-lg">{text}</p>}
        {children}
      </div>
    </section>
  );
}

function Section({ eyebrow, title, text, children, className }) {
  return (
    <section className={clsx('mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16', className)}>
      {eyebrow && <p className="eyebrow !text-red-700">{eyebrow}</p>}
      {title && <h2 className="mt-2 text-2xl text-ink sm:text-3xl">{title}</h2>}
      {text && <p className="mt-2 max-w-2xl text-ink-muted">{text}</p>}
      <div className={title || text ? 'mt-8' : ''}>{children}</div>
    </section>
  );
}

function TrackBox({ dark }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  return (
    <form
      className={clsx('flex w-full max-w-xl gap-2 rounded-2xl p-2', dark ? 'bg-white shadow-lift' : 'border border-line bg-white shadow-card')}
      onSubmit={(e) => { e.preventDefault(); if (code.trim()) navigate(`/track/${code.trim().toUpperCase()}`); else toast.error('Enter your tracking number'); }}
    >
      <label htmlFor="home-track" className="sr-only">Tracking number</label>
      <div className="relative flex-1">
        <PackageSearch size={18} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
        <input id="home-track" className="input !h-12 !border-transparent !ps-10 font-mono !shadow-none" placeholder="Tracking number, e.g. NCL-LHE-311226-000001" value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <button type="submit" className="btn-primary !h-12 px-5"><Search size={16} aria-hidden /> Track</button>
    </form>
  );
}

const SERVICES = [
  [Truck, 'Courier delivery', 'Same Day, Next Day and Standard delivery between our cities, with a label and tracking number for every parcel.'],
  [Banknote, 'Cash on Delivery', 'We collect the payment from your customer at the door and pay it out to you, with a ledger for every rupee.'],
  [Warehouse, 'Full Truck Load', 'A whole truck booked for one load and sent by road, for large or bulk consignments.'],
  [PackageCheck, 'Cargo', 'Heavy and bulk goods moved by Standard ground service, priced by weight.'],
  [Globe2, 'Pakistan to UAE', 'Cross-border shipments to Dubai and Sharjah, tracked end to end.'],
  [ShieldCheck, 'Business portal', 'Your own login to book, bulk-import, print labels, track parcels and see COD payouts.'],
];

const JOURNEY = [
  [ClipboardList, 'Booked', 'The shipment is booked online or at a branch. A tracking number and label are created straight away.'],
  [Truck, 'Picked up', 'A rider collects the parcel from your pickup address.'],
  [Warehouse, 'At origin hub', 'The parcel is scanned in, checked and sorted for its route.'],
  [ArrowRight, 'In transit', 'It travels to the destination city.'],
  [ScanLine, 'At destination hub', 'It is scanned in at the receiving branch and handed to a delivery rider.'],
  [MapPin, 'Out for delivery', 'The rider calls the receiver and delivers the same day.'],
  [CheckCircle2, 'Delivered', 'Delivery is confirmed with an OTP, a signature or a photo. COD is collected here.'],
  [HandCoins, 'COD paid out', 'Collected cash is deposited, reconciled and paid to the business, after delivery charges and taxes.'],
];

// ---------------------------------------------------------------- Home
export function PublicHome() {
  return (
    <>
      <PageHero
        eyebrow={`${COMPANY.short} · ${COMPANY.tagline}`}
        title={<>{COMPANY.name}: <span className="bg-gradient-to-r from-primary to-amber-200 bg-clip-text text-transparent">delivered with care.</span></>}
        text={COMPANY.intro}
      >
        <div className="mt-8"><TrackBox dark /></div>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link to="/contact" className="btn border border-white/25 bg-white/10 text-white backdrop-blur hover:bg-white/20">Open a business account <ArrowRight size={16} aria-hidden /></Link>
          <Link to="/flow" className="btn text-red-50 hover:bg-white/10">See how it works</Link>
        </div>
      </PageHero>

      <Section eyebrow="What we do" title="One partner for every kind of shipment" text="From a single envelope to a full truck, booked and tracked in one system.">
        <div className="stagger grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SERVICES.map(([Icon, title, text]) => (
            <div key={title} className="card card-hover p-6">
              <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-red-700"><Icon size={22} aria-hidden /></span>
              <h3 className="text-lg text-ink">{title}</h3>
              <p className="mt-1.5 text-sm text-ink-muted">{text}</p>
            </div>
          ))}
        </div>
      </Section>

      <section className="bg-surface">
        <Section eyebrow="How it works" title="From booking to your doorstep" text="Every step is scanned, so you and your customer always know where the parcel is.">
          <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 3, 6].map((n) => JOURNEY[n]).map(([Icon, title, text], i) => (
              <li key={title} className="card p-5">
                <span className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary font-brand text-sm font-bold text-ink">{i + 1}</span>
                  <Icon size={18} className="text-red-700" aria-hidden />
                </span>
                <h3 className="mt-3 text-base text-ink">{title}</h3>
                <p className="mt-1 text-sm text-ink-muted">{text}</p>
              </li>
            ))}
          </ol>
          <Link to="/flow" className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-red-700 hover:underline">See the full journey <ArrowRight size={15} aria-hidden /></Link>
        </Section>
      </section>

      <Section eyebrow="Coverage" title="Where we deliver">
        <p className="mb-4 max-w-2xl text-ink-muted">
          {PK_CITY_COUNT} cities and towns across Pakistan, plus Dubai and Sharjah. NCL&apos;s own service cities:
        </p>
        <div className="flex flex-wrap gap-2">
          {NCL_SERVICE_CITIES.map((c) => <span key={c} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold text-ink shadow-sm"><MapPin size={14} className="text-red-600" aria-hidden /> {c}</span>)}
        </div>
        <p className="mt-4 text-sm text-ink-muted">
          {CITY_GROUPS.filter(([r]) => r !== 'UAE').map(([r, names]) => `${r} ${names.length}`).join(' · ')}
        </p>
      </Section>

      <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-primary to-amber-300 p-8 sm:p-12">
          <div aria-hidden className="absolute -end-10 -top-10 h-48 w-48 rounded-full bg-red-600/20 blur-2xl" />
          <h2 className="relative max-w-2xl text-2xl text-ink sm:text-3xl">Selling online or shipping in bulk?</h2>
          <p className="relative mt-2 max-w-xl text-ink/80">Get a business account with your own rates, cash on delivery and a portal to manage every parcel.</p>
          <Link to="/contact" className="btn relative mt-6 bg-[#7F1D1D] text-white hover:bg-[#450A0A]">Talk to us <ArrowRight size={16} aria-hidden /></Link>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- Our flow
export function PublicFlow() {
  return (
    <>
      <PageHero eyebrow="Our flow" title="How your parcel travels" text="The same steps your tracking page shows, from the moment you book to the moment the cash reaches you." />
      <Section>
        <ol className="relative mx-auto max-w-3xl">
          {JOURNEY.map(([Icon, title, text], i) => (
            <li key={title} className="relative flex gap-4 pb-8 last:pb-0">
              {i < JOURNEY.length - 1 && <span aria-hidden className="absolute start-[23px] top-12 h-[calc(100%-3rem)] w-0.5 bg-gradient-to-b from-red-300 to-red-100" />}
              <span className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-red-600 to-red-800 text-white shadow-lift"><Icon size={20} aria-hidden /></span>
              <div className="card flex-1 p-5">
                <p className="eyebrow !text-red-700">Step {i + 1}</p>
                <h2 className="mt-1 text-lg text-ink">{title}</h2>
                <p className="mt-1 text-sm text-ink-muted">{text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="mx-auto mt-10 grid max-w-3xl gap-4 sm:grid-cols-2">
          <div className="card p-5">
            <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 text-amber-800"><RotateCcw size={18} aria-hidden /></span>
            <h3 className="text-base text-ink">If delivery does not go through</h3>
            <p className="mt-1 text-sm text-ink-muted">The receiver is contacted and the parcel is re-attempted. If it still cannot be delivered, it is returned to the sender (RTO).</p>
          </div>
          <div className="card p-5">
            <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-700"><Eye size={18} aria-hidden /></span>
            <h3 className="text-base text-ink">Always visible</h3>
            <p className="mt-1 text-sm text-ink-muted">Each scan updates the tracking page, so the sender and the receiver see the same status.</p>
          </div>
        </div>
        <div className="mt-10 flex justify-center"><TrackBox /></div>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- About
export function PublicAbout() {
  const values = [
    [Clock, 'Reliable', 'Clear delivery times for each service, and every parcel scanned at each step.'],
    [Eye, 'Transparent', 'Live tracking for receivers, and a COD ledger and payout statements for businesses.'],
    [HeartHandshake, 'Careful', 'Proper packaging options, insurance for valuable goods and proof of delivery.'],
  ];
  return (
    <>
      <PageHero eyebrow={`About ${COMPANY.short}`} title={`About ${COMPANY.name}`} text={COMPANY.intro} />
      <Section eyebrow="Who we are" title="Logistics, end to end">
        <div className="grid gap-8 lg:grid-cols-2">
          <div className="space-y-4 text-ink-muted">
            <p>{COMPANY.name} ({COMPANY.short}) moves parcels and cargo for online sellers, businesses and individuals. We pick up from your door, move goods through our branch network and deliver to your customer, collecting cash on delivery when you need it.</p>
            <p>Behind every shipment is one system: booking, labels, rider dispatch, hub scanning, cash collection and payouts, all connected, so nothing gets lost between steps.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {SERVICES.slice(0, 4).map(([Icon, title]) => (
              <div key={title} className="flex items-center gap-3 rounded-2xl border border-line bg-white p-4 shadow-sm">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-700"><Icon size={18} aria-hidden /></span>
                <span className="font-semibold text-ink">{title}</span>
              </div>
            ))}
          </div>
        </div>
      </Section>
      <section className="bg-surface">
        <Section eyebrow="What we stand for" title="How we work">
          <div className="grid gap-4 sm:grid-cols-3">
            {values.map(([Icon, title, text]) => (
              <div key={title} className="card p-6">
                <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-ink"><Icon size={22} aria-hidden /></span>
                <h3 className="text-lg text-ink">{title}</h3>
                <p className="mt-1.5 text-sm text-ink-muted">{text}</p>
              </div>
            ))}
          </div>
        </Section>
      </section>
      <Section eyebrow="Our network" title="Cities we serve">
        <div className="flex flex-wrap gap-2">
          {NCL_SERVICE_CITIES.map((c) => <span key={c} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold text-ink shadow-sm"><Building2 size={14} className="text-red-600" aria-hidden /> {c}</span>)}
        </div>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- Contact
const TOPICS = ['Business account', 'Book a pickup', 'Parcel enquiry', 'Rates', 'Other'];

export function PublicContact() {
  const [form, setForm] = useState({ name: '', phone: '', email: '', topic: TOPICS[0], awb: '', message: '' });
  const [errors, setErrors] = useState({});
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const canSend = Boolean(COMPANY.whatsapp || COMPANY.email);

  const submit = (e) => {
    e.preventDefault();
    const errs = {};
    if (form.name.trim().length < 2) errs.name = 'Enter your name';
    if (!isPhone(form.phone)) errs.phone = 'Enter a valid phone number, e.g. 0300 1234567';
    if (form.message.trim().length < 5) errs.message = 'Tell us a little about what you need';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const text = [
      `${form.topic}`,
      `Name: ${form.name.trim()}`,
      `Phone: ${form.phone.trim()}`,
      form.email.trim() && `Email: ${form.email.trim()}`,
      form.awb.trim() && `Tracking number: ${form.awb.trim().toUpperCase()}`,
      '',
      form.message.trim(),
    ].filter((x) => x !== false && x !== '').join('\n');
    // The message opens in WhatsApp or the email app, so it reaches the team without a server inbox.
    if (COMPANY.whatsapp) window.open(`https://wa.me/${COMPANY.whatsapp}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    else if (COMPANY.email) window.location.href = `mailto:${COMPANY.email}?subject=${encodeURIComponent(`${form.topic} - ${form.name.trim()}`)}&body=${encodeURIComponent(text)}`;
  };

  const field = (k, label, props = {}) => (
    <div className={props.full ? 'sm:col-span-2' : ''}>
      <label htmlFor={`c-${k}`} className="label">{label}{props.required && <span className="text-danger"> *</span>}</label>
      {props.textarea
        ? <textarea id={`c-${k}`} rows={5} className={clsx('input', errors[k] && 'input-error')} value={form[k]} onChange={set(k)} placeholder={props.placeholder} />
        : <input id={`c-${k}`} type={props.type || 'text'} className={clsx('input', errors[k] && 'input-error')} value={form[k]} onChange={set(k)} placeholder={props.placeholder} />}
      {errors[k] && <p role="alert" className="mt-1.5 text-xs font-medium text-danger">{errors[k]}</p>}
    </div>
  );

  const info = [
    COMPANY.phone && [Phone, 'Call us', COMPANY.phone, `tel:${COMPANY.phone.replace(/\s/g, '')}`],
    COMPANY.whatsapp && [MessageCircle, 'WhatsApp', `+${COMPANY.whatsapp}`, `https://wa.me/${COMPANY.whatsapp}`],
    COMPANY.email && [Mail, 'Email', COMPANY.email, `mailto:${COMPANY.email}`],
    COMPANY.address && [MapPin, 'Head office', COMPANY.address, null],
    COMPANY.hours && [Clock, 'Hours', COMPANY.hours, null],
  ].filter(Boolean);

  return (
    <>
      <PageHero eyebrow="Contact" title="Let's move your business forward" text="Ask about a business account, rates or a parcel. Our team will get back to you." />
      <Section>
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <form className="card p-6 sm:p-8" onSubmit={submit} noValidate>
            <h2 className="text-xl text-ink">Send us a message</h2>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {field('name', 'Your name', { required: true, placeholder: 'e.g. Ali Raza' })}
              {field('phone', 'Phone', { required: true, type: 'tel', placeholder: '0300 1234567' })}
              {field('email', 'Email', { type: 'email', placeholder: 'Optional' })}
              <div>
                <label htmlFor="c-topic" className="label">Topic</label>
                <select id="c-topic" className="input" value={form.topic} onChange={set('topic')}>{TOPICS.map((t) => <option key={t}>{t}</option>)}</select>
              </div>
              {form.topic === 'Parcel enquiry' && field('awb', 'Tracking number', { placeholder: 'e.g. NCL-LHE-311226-000001', full: true })}
              {field('message', 'Message', { required: true, textarea: true, full: true, placeholder: 'How can we help?' })}
            </div>
            <button type="submit" className="btn-primary mt-6 w-full sm:w-auto" disabled={!canSend}><Send size={16} aria-hidden /> {COMPANY.whatsapp ? 'Send on WhatsApp' : 'Send email'}</button>
            {!canSend && <p className="mt-3 text-sm text-ink-muted">Messages can be sent here once our contact details are published.</p>}
          </form>
          <div className="space-y-3">
            {info.map(([Icon, label, value, href]) => (
              <div key={label} className="card flex items-start gap-4 p-5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-700"><Icon size={20} aria-hidden /></span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-ink-muted">{label}</span>
                  {href ? <a href={href} target={href.startsWith('http') ? '_blank' : undefined} rel="noreferrer" className="block break-words font-semibold text-ink hover:text-red-700">{value}</a> : <span className="block font-semibold text-ink">{value}</span>}
                </span>
              </div>
            ))}
            <div className="card bg-gradient-to-br from-primary-light to-amber-50 p-5">
              <h3 className="text-base text-ink">Track a parcel instead?</h3>
              <p className="mt-1 text-sm text-ink-muted">Enter your tracking number to see where it is right now.</p>
              <Link to="/track" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-red-700 hover:underline">Go to tracking <ArrowRight size={15} aria-hidden /></Link>
            </div>
          </div>
        </div>
      </Section>
    </>
  );
}
