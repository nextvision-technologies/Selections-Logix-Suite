// Single Appwrite client for the app. The project id is safe in the browser: every write goes
// through the `api` function (functions/api), which checks the caller's role, and reads only
// return rows whose permissions include the signed-in user.
import { Account, Client, ExecutionMethod, Functions, ID, Query, Storage, TablesDB } from 'appwrite';
import { trackBusy } from '../store/uiStore.js';

export { ID, Query };

const endpoint = import.meta.env.VITE_APPWRITE_ENDPOINT;
const projectId = import.meta.env.VITE_APPWRITE_PROJECT_ID;
export const appwriteConfigured = Boolean(endpoint && projectId);

export const DB = 'logix';
export const BUCKET = 'customer-docs';
export const API_FUNCTION = import.meta.env.VITE_APPWRITE_API_FUNCTION || 'api';
export const T = {
  branches: 'branches',
  banks: 'banks',
  profiles: 'profiles',
  staff: 'staff_details',
  employees: 'employees',
  riders: 'riders',
  customers: 'customers',
  pickups: 'customer_pickup_addresses',
  contacts: 'customer_contacts',
  bankAccounts: 'customer_bank_accounts',
  documents: 'customer_documents',
  receivers: 'receivers',
  pricing: 'pricing',
  cities: 'cities',
  shipments: 'shipments',
  codTxns: 'cod_transactions',
  deposits: 'rider_deposits',
  payouts: 'payouts',
};

export const client = appwriteConfigured ? new Client().setEndpoint(endpoint).setProject(projectId) : null;
export const account = client && new Account(client);
export const tablesDB = client && new TablesDB(client);
export const storage = client && new Storage(client);
export const functions = client && new Functions(client);

// ---------------------------------------------------------------- "Remember me"
// The SDK keeps the session in localStorage (key cookieFallback), so it would survive closing the
// browser. With "Remember me" off, a marker in sessionStorage says this browser session signed
// in; a fresh browser session without the marker drops the stored session instead of using it.
const REMEMBER_KEY = 'slx-remember';
const SESSION_MARK = 'slx-session';
const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
export const getRemember = () => safe(() => localStorage.getItem(REMEMBER_KEY) !== '0', true);
export const setRemember = (on) => safe(() => localStorage.setItem(REMEMBER_KEY, on ? '1' : '0'));
export const markSession = () => safe(() => sessionStorage.setItem(SESSION_MARK, '1'));
export const clearStoredSession = () => safe(() => { localStorage.removeItem('cookieFallback'); sessionStorage.removeItem(SESSION_MARK); });
/** False when a session from a previous browser session must not be reused. */
export const storedSessionAllowed = () => getRemember() || safe(() => sessionStorage.getItem(SESSION_MARK) === '1', false);

// ---------------------------------------------------------------- errors
// Rule names from the api function -> what to tell the user (most messages already read well).
/** The browser got no answer at all (connection dropped), as opposed to the server refusing. */
const isNetworkError = (message = '') => /Failed to fetch|NetworkError|Network request failed|Load failed/i.test(message);

export function friendlyError(message = '') {
  if (/user_blocked|blocked/i.test(message)) return 'Your account is inactive. Contact the Super Admin.';
  if (/Invalid credentials/i.test(message)) return 'Email or password is incorrect.';
  if (/Rate limit/i.test(message)) return 'Too many attempts. Wait a minute and try again.';
  if (/missing scope|not authorized|unauthorized/i.test(message)) return 'You do not have permission to make this change.';
  if (isNetworkError(message)) return 'Could not reach the server. Check your internet connection and try again.';
  return message || 'Request failed';
}

// ---------------------------------------------------------------- rows
/** Appwrite row -> the shape the screens use (id, created_at, updated_at). */
export const norm = (row) => (row ? { ...row, id: row.$id, created_at: row.$createdAt, updated_at: row.$updatedAt } : row);

/** Every row the user may read that matches, 100 at a time. */
export async function listAll(tableId, queries = []) {
  const out = [];
  let cursor = null;
  for (;;) {
    const q = [...queries, Query.limit(100), ...(cursor ? [Query.cursorAfter(cursor)] : [])];
    const { rows } = await tablesDB.listRows({ databaseId: DB, tableId, queries: q });
    out.push(...rows.map(norm));
    if (rows.length < 100) return out;
    cursor = rows[rows.length - 1].$id;
  }
}

export async function getRow(tableId, rowId) {
  if (!rowId) return null;
  try { return norm(await tablesDB.getRow({ databaseId: DB, tableId, rowId })); } catch (e) {
    if (e.code === 404) return null;
    throw new Error(friendlyError(e.message));
  }
}

// ---------------------------------------------------------------- the api function
/** Calls functions/api with { action, ...payload }. Throws with a readable message. */
/** Runs one action on the api function. Tracked, so the app shows it is working. */
export const callApi = (action, payload = {}) => trackBusy(runApi(action, payload));
/** Same call without the top busy bar (e.g. the chatbot, which shows its own typing dots). */
export const callApiQuiet = (action, payload = {}) => runApi(action, payload);

/**
 * An api call that failed, with everything needed to see why: the action, the HTTP status, the
 * server's own words, the Appwrite execution id and (for known problems) the cause and the fix.
 */
export class ApiCallError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'ApiCallError';
    Object.assign(this, details);
  }
}

/** Known server problems -> the real cause and what to do. */
function diagnose(action, raw, payload) {
  const text = String(raw || '');
  if (/Unknown action/i.test(text)) {
    return `The server function on Appwrite is older than this app: it has no "${action}" action. Deploy it: npm run appwrite:push:function`;
  }
  if (action === 'customers.save' && /at least one custom price/i.test(text)) {
    const rates = payload?.customer?.custom_rates || {};
    const sentSlabs = Object.values(rates).some((c) => Array.isArray(c?.slabs));
    if (sentSlabs) return 'This app sent weight-slab prices, but the server function on Appwrite is the old version that only reads region prices, so it sees none. Deploy the new function: npm run appwrite:push:function';
    return 'No price was filled in the custom rate card for the chosen shipping plans. Fill at least one price.';
  }
  if (/Invalid document structure|Invalid row structure|too long|must be no longer than|size/i.test(text) && /custom_rates/i.test(text)) {
    return 'The custom rate card is larger than the "custom_rates" column allows. In Appwrite: Databases > logix > customers > custom_rates, set Size to 16000.';
  }
  if (/could not be found|not found/i.test(text) && /cities/i.test(text)) {
    return 'The "cities" table does not exist yet. Create it in Appwrite (Databases > logix) as described in appwrite.config.json.';
  }
  if (/Unknown attribute|Unknown column|Invalid document structure|Invalid row structure/i.test(text)) {
    const col = text.match(/"([a-z_]+)"/i)?.[1];
    return `The database is missing a column${col ? ` ("${col}")` : ''} that the server writes. Add it in Appwrite (see appwrite.config.json).`;
  }
  return '';
}

async function runApi(action, payload) {
  const at = new Date().toISOString();
  const fail = (message, extra = {}) => new ApiCallError(message, { action, at, hint: diagnose(action, extra.serverMessage || message, payload), ...extra });
  let exec;
  try {
    exec = await functions.createExecution({ functionId: API_FUNCTION, body: JSON.stringify({ action, ...payload }), method: ExecutionMethod.POST });
  } catch (e) {
    if (e.code === 404) throw fail(`The "${API_FUNCTION}" function is not deployed. Run: npx appwrite push functions (README > Backend setup).`, { status: 404, serverMessage: e.message });
    if (e.code === 401) throw fail('Your session has expired. Please sign in again.', { status: 401, serverMessage: e.message });
    throw fail(friendlyError(e.message), { status: e.code || null, serverMessage: e.message, network: !e.code && isNetworkError(e.message) });
  }
  let data = null;
  try { data = exec.responseBody ? JSON.parse(exec.responseBody) : null; } catch { data = null; }
  const base = { status: exec.responseStatusCode || null, executionId: exec.$id || null, executionStatus: exec.status };
  if (exec.status === 'failed' || (exec.status !== 'completed' && !data)) {
    throw fail(`The "${API_FUNCTION}" function failed${exec.errors ? `: ${String(exec.errors).slice(0, 200)}` : ''}. Check its logs in the Appwrite console.`, {
      ...base, serverMessage: String(exec.errors || exec.responseBody || '').slice(0, 2000),
    });
  }
  if (exec.responseStatusCode >= 400 || data?.error) {
    const raw = data?.error || `Request failed (${exec.responseStatusCode})`;
    throw fail(friendlyError(raw), { ...base, serverMessage: raw });
  }
  return data;
}
