// Shell for the public website: header with navigation, the page, and a footer.
// Signed-in users see a "Dashboard" button instead of "Sign in".
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { LayoutDashboard, LogIn, Mail, MapPin, Menu, Phone, X } from 'lucide-react';
import { Logo } from '../../components/layout/AppLayout.jsx';
import { useAuth } from '../../store/authStore.js';
import { CITY_NAMES } from '../../data/geo.js';
import { COMPANY } from '../../data/company.js';

export const PUBLIC_LINKS = [
  ['/', 'Home'],
  ['/track', 'Track Parcel'],
  ['/flow', 'Our Flow'],
  ['/about', 'About'],
  ['/contact', 'Contact'],
];

export default function PublicLayout() {
  const user = useAuth((s) => s.user);
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [pathname]);

  // The app is a separate router under /admin, so these are full page links.
  const account = user
    ? <a href="/admin" className="btn-primary"><LayoutDashboard size={16} aria-hidden /> Dashboard</a>
    : <a href="/admin/login" className="btn-primary"><LogIn size={16} aria-hidden /> Sign in</a>;

  return (
    <div className="flex min-h-screen flex-col bg-white">
      <header className="sticky top-0 z-30 border-b border-line/70 bg-white/85 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Link to="/" aria-label={`${COMPANY.name} home`}><Logo /></Link>
          <nav className="ms-auto hidden items-center gap-1 md:flex" aria-label="Main">
            {PUBLIC_LINKS.map(([to, label]) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) => clsx('rounded-full px-3.5 py-2 text-sm font-semibold transition', isActive || (to === '/track' && pathname.startsWith('/track')) ? 'bg-red-50 text-red-700' : 'text-slate-600 hover:bg-slate-100 hover:text-ink')}
              >
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="ms-auto hidden md:ms-2 md:block">{account}</div>
          <button type="button" className="ms-auto flex h-10 w-10 items-center justify-center rounded-full hover:bg-slate-100 md:hidden" onClick={() => setOpen((o) => !o)} aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open}>
            {open ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
        {open && (
          <nav className="animate-fade-in border-t border-line bg-white px-4 pb-4 pt-2 md:hidden" aria-label="Main">
            {PUBLIC_LINKS.map(([to, label]) => (
              <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => clsx('block rounded-xl px-3 py-2.5 text-sm font-semibold', isActive ? 'bg-red-50 text-red-700' : 'text-slate-700')}>{label}</NavLink>
            ))}
            <div className="mt-2 [&>a]:w-full">{account}</div>
          </nav>
        )}
      </header>

      <main className="flex-1"><Outlet /></main>

      <footer className="bg-gradient-to-br from-[#7F1D1D] to-[#450A0A] text-red-50">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <Logo dark />
            <p className="mt-4 max-w-sm text-sm text-red-100">{COMPANY.intro}</p>
          </div>
          <div>
            <p className="eyebrow !text-primary">Explore</p>
            <ul className="mt-3 space-y-2 text-sm">
              {PUBLIC_LINKS.map(([to, label]) => <li key={to}><Link to={to} className="text-red-100 hover:text-white">{label}</Link></li>)}
            </ul>
          </div>
          <div>
            <p className="eyebrow !text-primary">Contact</p>
            <ul className="mt-3 space-y-2 text-sm text-red-100">
              {COMPANY.phone && <li className="flex items-center gap-2"><Phone size={15} aria-hidden /> <a href={`tel:${COMPANY.phone.replace(/\s/g, '')}`} className="hover:text-white">{COMPANY.phone}</a></li>}
              {COMPANY.email && <li className="flex items-center gap-2"><Mail size={15} aria-hidden /> <a href={`mailto:${COMPANY.email}`} className="hover:text-white">{COMPANY.email}</a></li>}
              {COMPANY.address && <li className="flex items-start gap-2"><MapPin size={15} className="mt-0.5 shrink-0" aria-hidden /> {COMPANY.address}</li>}
              <li className="pt-1 text-xs text-red-200">Serving {CITY_NAMES.join(', ')}.</li>
            </ul>
          </div>
        </div>
        <div className="border-t border-white/10">
          <p className="mx-auto max-w-6xl px-4 py-4 text-xs text-red-200 sm:px-6">© {new Date().getFullYear()} {COMPANY.name} ({COMPANY.short}). {COMPANY.tagline}</p>
        </div>
      </footer>
    </div>
  );
}
