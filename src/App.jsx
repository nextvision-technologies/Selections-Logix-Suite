import { Suspense } from 'react';
import ChatBot from './components/ChatBot.jsx';
import { useAuth } from './store/authStore.js';
import { Route, Routes } from 'react-router-dom';
import AppLayout from './components/layout/AppLayout.jsx';
import { BusyBar, ConfirmHost, PageSkeleton, ToastHost } from './components/ui/index.jsx';
import { ErrorBoundary, Forbidden, NotFound } from './components/layout/Fallbacks.jsx';
import { Guard, RequireAuth, routeTable, LoginPage } from './routes/index.jsx';

export default function App() {
  const signedIn = useAuth((s) => Boolean(s.user));
  return (
    <ErrorBoundary>
      <Suspense fallback={<div className="p-6"><PageSkeleton /></div>}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
            {routeTable.map(({ path, element: Page, module, roles }) => (
              <Route key={path} path={path} element={<Guard module={module} roles={roles}><Page /></Guard>} />
            ))}
            <Route path="/403" element={<Forbidden />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
      <BusyBar />
      <ToastHost />
      <ConfirmHost />
      {signedIn && <ChatBot app />}
    </ErrorBoundary>
  );
}
