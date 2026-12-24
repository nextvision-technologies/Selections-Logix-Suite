import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import PublicSite from './PublicSite.jsx';
import { useAuth } from './store/authStore.js';
import './index.css';
import { reloadOnce } from './utils/chunkReload.js';

useAuth.getState().init();

const IS_ADMIN = /^\/admin(\/|$)/.test(window.location.pathname);

// A screen's code file from an older deploy failed to load: reload once to get the new version.
window.addEventListener('vite:preloadError', (event) => { if (reloadOnce()) event.preventDefault(); });

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {/* /admin/... is the staff and merchant app; every other address is the public website. */}
    <BrowserRouter basename={IS_ADMIN ? '/admin' : undefined}>
      {IS_ADMIN ? <App /> : <PublicSite />}
    </BrowserRouter>
  </React.StrictMode>,
);
