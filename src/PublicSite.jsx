// The public website at the site root (/, /track, /flow, /about, /contact). The staff and
// merchant app lives under /admin as a separate router (see main.jsx), so signing in never
// hides the website in the same browser.
import { Suspense, useEffect, useState } from 'react';
import { applyCityRows } from './data/geo.js';
import { listCities } from './lib/api.js';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { BusyBar, PageSkeleton, ToastHost } from './components/ui/index.jsx';
import { ErrorBoundary } from './components/layout/Fallbacks.jsx';
import ChatBot from './components/ChatBot.jsx';
import { PublicLayout, PublicHome, PublicFlow, PublicAbout, PublicContact, TrackPage } from './routes/index.jsx';

/** Links from before the move (e.g. /shipments/SLX100001, /login) open the same screen under /admin. */
function ToAdmin() {
  const { pathname, search } = useLocation();
  useEffect(() => { window.location.replace(`/admin${pathname}${search}`); }, [pathname, search]);
  return <div className="p-6"><PageSkeleton /></div>;
}

export default function PublicSite() {
  // Cities added or edited on the Cities page also show on the website.
  const [, setCitiesLoaded] = useState(0);
  useEffect(() => { listCities().then((rows) => { applyCityRows(rows); setCitiesLoaded((n) => n + 1); }).catch(() => {}); }, []);
  return (
    <ErrorBoundary>
      <Suspense fallback={<div className="p-6"><PageSkeleton /></div>}>
        <Routes>
          <Route element={<PublicLayout />}>
            <Route path="/" element={<PublicHome />} />
            <Route path="/flow" element={<PublicFlow />} />
            <Route path="/about" element={<PublicAbout />} />
            <Route path="/contact" element={<PublicContact />} />
            <Route path="/track" element={<TrackPage />} />
            <Route path="/track/:awb" element={<TrackPage />} />
          </Route>
          <Route path="/home" element={<Navigate to="/" replace />} />
          <Route path="*" element={<ToAdmin />} />
        </Routes>
      </Suspense>
      <BusyBar />
      <ToastHost />
      <ChatBot />
    </ErrorBoundary>
  );
}
