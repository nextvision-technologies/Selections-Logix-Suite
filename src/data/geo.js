// Cities and branches. The Pakistan cities come from NCL's network list (network.js: 592 cities with
// their code, reporting city, zone, D-Zone and region); the UAE lanes are added here.
// The Super Admin can add cities, edit them or switch them off on the Cities page. Those changes live in
// the "cities" table and are laid over this list with applyCityRows(), in the app and on the server.
import { NCL_SERVICE_CITIES, NETWORK_ROWS } from './network.js';

export { NCL_SERVICE_CITIES };

// Cities that carry a remote-area charge (unchanged from before the network list).
const REMOTE = new Set(['Quetta', 'Peshawar']);

export const PROVINCES = ['Punjab', 'Sindh', 'KPK', 'Balochistan', 'Capital', 'AJK', 'Gilgit-Baltistan', 'UAE'];
export const REPORTING_CITIES = ['Lahore', 'Gujranwala', 'Faisalabad', 'Multan', 'Islamabad', 'Peshawar', 'Karachi', 'Hyderabad', 'Sukkur', 'Quetta', 'Dubai', 'Sharjah'];
export const NETWORK_ZONES = ['Lahore', 'Multan', 'Rawalpindi', 'Karachi', 'Dubai'];
export const D_ZONES = ['Punjab Central', 'Punjab South', 'North', 'KPK', 'South', 'UAE'];
export const AREAS = ['North', 'South', 'UAE'];

const BASE_CITIES = [
  ...NETWORK_ROWS.map(([name, code, reportingCity, hub, dZone, area, region, branchId]) => ({
    name, code, country: 'PK', region, branchId, currency: 'PKR', reportingCity, hub, dZone, area, remote: REMOTE.has(name),
  })),
  { name: 'Dubai', code: 'DXB', country: 'AE', region: 'UAE', branchId: 'DXB', currency: 'AED', reportingCity: 'Dubai', hub: 'Dubai', dZone: 'UAE', area: 'UAE', remote: false },
  { name: 'Sharjah', code: 'SHJ', country: 'AE', region: 'UAE', branchId: 'SHJ', currency: 'AED', reportingCity: 'Sharjah', hub: 'Dubai', dZone: 'UAE', area: 'UAE', remote: false },
].map((c) => ({ ...c, active: true, source: 'list' }));

// Live collections, rebuilt in place by applyCityRows() so every import sees the same lists.
/** Every city, including switched-off ones (Cities page). */
export const ALL_CITIES = [];
/** Cities that can be booked to and from. */
export const CITIES = [];
/** Every city by name (switched-off ones too, so older shipments still resolve). */
export const CITY_MAP = {};
export const CITY_NAMES = [];
/** Provinces / states in a fixed order; a custom customer plan can price each one. */
export const REGIONS = [];
/** City names grouped by province, for <optgroup> lists: [[province, [names...]], ...]. */
export const CITY_GROUPS = [];
// eslint-disable-next-line import/no-mutable-exports
export let PK_CITY_COUNT = 0;

/** A row of the cities table -> a city. */
export const cityFromRow = (r) => {
  const uae = r.province === 'UAE';
  return {
    name: r.name, code: r.code, country: uae ? 'AE' : 'PK', region: r.province, branchId: r.branch_id, currency: uae ? 'AED' : 'PKR',
    reportingCity: r.reporting_city, hub: r.hub, dZone: r.d_zone, area: r.area, remote: !!r.remote, active: r.active !== false,
  };
};

const fill = (arr, items) => { arr.length = 0; arr.push(...items); };

/** Lays the cities table (added / edited / switched-off cities) over the network list. */
export function applyCityRows(rows = []) {
  const byName = new Map(BASE_CITIES.map((c) => [c.name.toLowerCase(), c]));
  const all = [...BASE_CITIES];
  for (const r of rows) {
    if (!r?.name) continue;
    const c = cityFromRow(r);
    const base = byName.get(c.name.toLowerCase());
    if (base) all[all.indexOf(base)] = { ...base, ...c, name: base.name, source: 'edited' };
    else all.push({ ...c, source: 'added' });
  }
  all.sort((x, y) => (x.country === y.country ? x.name.localeCompare(y.name) : x.country === 'PK' ? -1 : 1));
  fill(ALL_CITIES, all);
  fill(CITIES, all.filter((c) => c.active));
  Object.keys(CITY_MAP).forEach((k) => delete CITY_MAP[k]);
  all.forEach((c) => { CITY_MAP[c.name] = c; });
  fill(CITY_NAMES, CITIES.map((c) => c.name));
  fill(REGIONS, PROVINCES.filter((p) => CITIES.some((c) => c.region === p)));
  fill(CITY_GROUPS, REGIONS.map((r) => [r, CITIES.filter((c) => c.region === r).map((c) => c.name)]));
  PK_CITY_COUNT = CITIES.filter((c) => c.country === 'PK').length;
}
applyCityRows();

// Delivery zones per city (dummy). Names match rider zones ("Lahore North") so a parcel can be routed to a rider.
const zone = (city, side, areas) => ({ value: `${city} ${side}`, side, areas });
export const ZONES = {
  Lahore: [
    zone('Lahore', 'Central', 'Gulberg, Model Town, Garden Town'),
    zone('Lahore', 'North', 'Shahdara, Walled City, Ravi Road'),
    zone('Lahore', 'South', 'DHA, Bahria Town, Askari'),
    zone('Lahore', 'East', 'Cantt, Harbanspura, Wapda Town'),
    zone('Lahore', 'West', 'Johar Town, Iqbal Town, Thokar'),
  ],
  Faisalabad: [
    zone('Faisalabad', 'Central', 'Clock Tower, D Ground, Peoples Colony'),
    zone('Faisalabad', 'North', 'Madina Town, Samanabad'),
    zone('Faisalabad', 'South', 'Jinnah Colony, Gulistan Colony'),
  ],
  Multan: [
    zone('Multan', 'Central', 'Hussain Agahi, Gulgasht'),
    zone('Multan', 'North', 'Bosan Road, Shah Rukn-e-Alam'),
    zone('Multan', 'South', 'Cantt, Mumtazabad'),
  ],
  Karachi: [
    zone('Karachi', 'Central', 'Saddar, PECHS, Tariq Road'),
    zone('Karachi', 'North', 'North Nazimabad, Gulshan, FB Area'),
    zone('Karachi', 'South', 'Clifton, DHA, Defence View'),
    zone('Karachi', 'East', 'Korangi, Malir, Landhi'),
    zone('Karachi', 'West', 'SITE, Orangi, Baldia'),
  ],
  Quetta: [
    zone('Quetta', 'Central', 'Jinnah Road, Satellite Town'),
    zone('Quetta', 'North', 'Samungli Road, Airport Road'),
  ],
  Islamabad: [
    zone('Islamabad', 'Central', 'Blue Area, F-6, F-7'),
    zone('Islamabad', 'North', 'E-11, F-10, F-11'),
    zone('Islamabad', 'South', 'G-9, G-10, I-8, I-9'),
    zone('Islamabad', 'East', 'Bahria Town, DHA, PWD'),
  ],
  Rawalpindi: [
    zone('Rawalpindi', 'Central', 'Saddar, Raja Bazaar'),
    zone('Rawalpindi', 'North', 'Satellite Town, Commercial Market'),
    zone('Rawalpindi', 'South', 'Chaklala, Westridge'),
  ],
  Peshawar: [
    zone('Peshawar', 'Central', 'Saddar, University Road'),
    zone('Peshawar', 'West', 'Hayatabad, Karkhano'),
    zone('Peshawar', 'North', 'Gulbahar, Warsak Road'),
  ],
  Dubai: [
    zone('Dubai', 'Central', 'Bur Dubai, Karama, Downtown'),
    zone('Dubai', 'North', 'Deira, Al Qusais, Al Nahda'),
    zone('Dubai', 'South', 'Al Barsha, JLT, Marina'),
    zone('Dubai', 'East', 'Al Quoz, Mirdif, Silicon Oasis'),
  ],
  Sharjah: [
    zone('Sharjah', 'Central', 'Al Majaz, Rolla, Al Nahda'),
    zone('Sharjah', 'North', 'Al Khan, Al Taawun'),
    zone('Sharjah', 'East', 'Industrial Area, Muweilah'),
  ],
};

export const branches = [
  { id: 'LHE', code: 'LHE-01', name: 'Lahore Main Hub', type: 'Hub', city: 'Lahore', address: '42 Ferozepur Road, Gulberg III, Lahore', manager: 'Bilal Ahmed', phone: '+92 42 3577 1100', hours: '08:00 - 22:00', status: 'Active', targetShipments: 90, targetRevenue: 95000, commissionPct: 0, cash: 0 },
  { id: 'KHI', code: 'KHI-01', name: 'Karachi Port Hub', type: 'Hub', city: 'Karachi', address: 'Plot 18, SITE Area, Karachi', manager: 'Hina Siddiqui', phone: '+92 21 3255 8800', hours: '08:00 - 22:00', status: 'Active', targetShipments: 80, targetRevenue: 85000, commissionPct: 0, cash: 0 },
  { id: 'ISB', code: 'ISB-01', name: 'Islamabad Office', type: 'Office', city: 'Islamabad', address: 'Office 7, I-9 Markaz, Islamabad', manager: 'Usman Tariq', phone: '+92 51 444 2200', hours: '09:00 - 20:00', status: 'Active', targetShipments: 50, targetRevenue: 55000, commissionPct: 4, cash: 0 },
  { id: 'PEW', code: 'PEW-01', name: 'Peshawar Franchise', type: 'Franchise', city: 'Peshawar', address: 'Ring Road, Hayatabad Phase 3, Peshawar', manager: 'Zainab Khan', phone: '+92 91 581 3300', hours: '09:00 - 19:00', status: 'Active', targetShipments: 30, targetRevenue: 30000, commissionPct: 12, cash: 0 },
  { id: 'DXB', code: 'DXB-01', name: 'Dubai Warehouse', type: 'Warehouse', city: 'Dubai', address: 'Unit 12, Al Quoz Industrial 3, Dubai', manager: 'Omar Farooq', phone: '+971 4 338 9000', hours: '08:00 - 20:00', status: 'Active', targetShipments: 35, targetRevenue: 90000, commissionPct: 0, cash: 0 },
  { id: 'SHJ', code: 'SHJ-01', name: 'Sharjah Office', type: 'Office', city: 'Sharjah', address: 'Shop 4, Industrial Area 6, Sharjah', manager: 'Sana Mirza', phone: '+971 6 533 1200', hours: '09:00 - 18:00', status: 'Active', targetShipments: 20, targetRevenue: 45000, commissionPct: 6, cash: 0 },
];

export const BRANCH_TYPES = ['Hub', 'Office', 'Warehouse', 'Franchise'];

// ---------------------------------------------------------------- CN numbers
// NCL-LHE-311226-000001: company, sender city, date (Pakistan time, DDMMYY), that city's count for the day.
// The city part is at most 3 characters, so the whole number is at most 21 (the awb columns hold 30).
export const cnPrefix = (cityName, at = Date.now()) => {
  const [y, m, d] = new Date(at + 5 * 3600000).toISOString().slice(0, 10).split('-');
  return `NCL-${String(CITY_MAP[cityName]?.code || 'PAK').slice(0, 3)}-${d}${m}${y.slice(2)}`;
};
/** The full CN: the day's count is always 6 digits (numbers booked before January 2027 may have 4). */
export const cnOf = (prefix, n) => `${prefix}-${String(n).padStart(6, '0')}`;
/** A CN as it is stored, however it was typed: "ncl lhe 311226 000001" and "NCLLHE311226000001" both work. */
export const normalizeCn = (text) => {
  const code = String(text || '').trim().toUpperCase().replace(/[\s-]/g, '');
  const m = code.match(/^NCL([A-Z]{2,3}|[A-Z0-9]{2,3})(\d{6})(\d{4,6})$/);
  return m ? `NCL-${m[1]}-${m[2]}-${m[3]}` : code;
};
