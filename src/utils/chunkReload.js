// After a new deploy the old code files (e.g. assets/Users-D9eJAUqw.js) are gone, so a tab that
// was open before the deploy cannot load a screen it has not opened yet. Reloading fetches the new
// version. A short guard stops a reload loop if the file is missing for some other reason.

const KEY = 'slx-chunk-reload-at';

/** True for the errors browsers raise when a lazily loaded code file cannot be fetched. */
export const isChunkError = (error) => /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i
  .test(String(error?.message || error || ''));

/** Reloads the page once; returns false when it already reloaded in the last 15 seconds. */
export function reloadOnce() {
  let last = 0;
  try { last = Number(sessionStorage.getItem(KEY)) || 0; } catch { /* storage blocked */ }
  if (Date.now() - last < 15000) return false;
  try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* storage blocked */ }
  window.location.reload();
  return true;
}
