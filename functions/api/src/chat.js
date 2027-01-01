// NCL Assistant: the chatbot on the website and inside the app.
//
// Anyone may ask general questions and track a parcel by its number. A signed-in user can also
// ask about their own parcels ("aaj ki parcels", "kal ke delivered"), scoped exactly like the
// Shipments screen: a merchant sees their own, branch staff their branch, a rider their runs.
//
// With ANTHROPIC_API_KEY set on the function, Claude answers (in Roman Urdu or English, matching
// the user). Without it, a small rule-based helper still answers tracking, "my parcels" and FAQs.
import Anthropic from '@anthropic-ai/sdk';
import { DB, Query, T, listAll } from './context.js';
import { toShipment, track } from './shipments.js';
import { CITY_GROUPS, CITY_MAP, NCL_SERVICE_CITIES, PK_CITY_COUNT, normalizeCn } from './shared/geo.js';
import { SERVICES, SHIPPING_PLANS } from './shared/pricing.js';
import { STATUS } from './shared/status.js';
import { COMPANY } from './shared/company.js';

const MODEL = 'claude-opus-5-5';
const MAX_TURNS = 12; // messages of history kept per request
const MAX_CHARS = 1000; // per message
const PK_OFFSET_MIN = 5 * 60; // Pakistan time (UTC+5), used for "today"
// New CNs (NCL-LHE-311226-000001, dashes optional) and the older SLX100001 numbers.
const AWB_RE = /\b(?:SLX\s?-?\d{4,}|NCL[\s-]?[A-Z0-9]{2,3}[\s-]?\d{6}[\s-]?\d{4,6})\b/i;

// ---------------------------------------------------------------- what the bot knows
const contactLines = [
  COMPANY.phone && `Phone: ${COMPANY.phone}`,
  COMPANY.whatsapp && `WhatsApp: +${COMPANY.whatsapp}`,
  COMPANY.email && `Email: ${COMPANY.email}`,
  COMPANY.address && `Head office: ${COMPANY.address}`,
  COMPANY.hours && `Hours: ${COMPANY.hours}`,
].filter(Boolean);

const SYSTEM = `You are "NCL Assistant", the friendly customer-help chatbot of ${COMPANY.name} (${COMPANY.short}), a courier and logistics company. ${COMPANY.intro}

# Language and tone
- Reply in the language the user writes in. If they write Roman Urdu (Urdu in English letters, e.g. "meri parcel kahan hai"), reply in natural Roman Urdu with common English words (parcel, status, delivery, COD). If they write English, reply in English. Never reply in Urdu script.
- Always stay positive, warm and polite. Even when the news is not good (a delay, a failed attempt, a parcel not found), say it gently, focus on what happens next and what the user can do, and offer help. Never blame the user, never argue, never sound rude or negative.
- Keep answers short and easy to read: a few lines, or a short list. Plain text only; simple "- " bullet lines are fine, no tables or headings.

# Facts you may use
- Website pages: Home (/), Track Parcel (/track), Our Flow (/flow), About (/about), Contact (/contact). Staff and merchants sign in at /admin/login.
- Delivery network: ${PK_CITY_COUNT} cities and towns across Pakistan (${CITY_GROUPS.filter(([r]) => r !== 'UAE').map(([r, n]) => `${r} ${n.length}`).join(', ')}) plus Dubai and Sharjah. NCL's own service cities: ${NCL_SERVICE_CITIES.join(', ')}. To check one town, use the check_city tool.
- Services: ${SERVICES.map((s) => `${s.label} (about ${s.days} day${s.days > 1 ? 's' : ''})`).join(', ')}.
- Shipping plans: ${SHIPPING_PLANS.map((p) => `${p.label}: ${p.hint}`).join(' ')}
- Parcel journey (statuses): ${[STATUS.BOOKED, STATUS.PICKED, STATUS.ORIGIN, STATUS.TRANSIT, STATUS.DEST, STATUS.OFD, STATUS.DELIVERED].join(' -> ')}. Other statuses: ${STATUS.FAILED} (the rider could not deliver; it will be tried again), ${STATUS.REATTEMPT}, ${STATUS.RTO} and ${STATUS.RETURNED} (going back to the sender), ${STATUS.CANCELLED}.
- Tracking (CN) numbers look like NCL-LHE-311226-000001 (older parcels: SLX100001) and are printed on the label.
- Cash on delivery (COD): the rider collects cash from the receiver; NCL pays it to the merchant in payouts after deducting charges and applicable taxes.
- Business accounts (merchants) are opened by the NCL team; a new seller should contact NCL to open one.
${contactLines.length ? `- Contact: ${contactLines.join('; ')}.` : '- Contact: point people to the Contact page (/contact); no phone or email is published yet.'}

# Rules
- Use the tools for any parcel question. Never guess a parcel's status, date or location.
- Do not quote exact prices or rates: they depend on weight, cities, service and the customer's plan. Say the booking screen shows the exact price, or that the team will share rates.
- Never invent phone numbers, addresses, promises, discounts or delivery guarantees.
- Only signed-in users can ask about "my parcels". If someone who is not signed in asks, kindly ask for the tracking number, or suggest signing in at /admin/login.
- Do not reveal receivers' phone numbers or other personal details beyond what the tools return.
- If you cannot help with something, say so kindly and point them to the Contact page.`;

const TOOLS_BASE = [
  {
    name: 'track_parcel',
    description: 'Look up one parcel by its tracking number (AWB, e.g. NCL-LHE-311226-000001). Returns its status, cities, service, expected delivery and history. Anyone may use it.',
    input_schema: {
      type: 'object',
      properties: { awb: { type: 'string', description: 'The tracking number, e.g. NCL-LHE-311226-000001' } },
      required: ['awb'],
      additionalProperties: false,
    },
  },
];
const CHECK_CITY_TOOL = {
  name: 'check_city',
  description: 'Check whether a city or town is in the NCL delivery network. Returns its province, reporting city (the hub that handles it), zone and region, or close matches when the spelling differs.',
  input_schema: {
    type: 'object',
    properties: { city: { type: 'string', description: 'City or town name as the user wrote it' } },
    required: ['city'],
    additionalProperties: false,
  },
};

function checkCityTool({ city }) {
  const q = String(city || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return { found: false };
  const names = Object.keys(CITY_MAP);
  const exact = names.find((n) => n.toLowerCase() === q) || names.find((n) => n.toLowerCase().replace(/\s/g, '') === q.replace(/\s/g, ''));
  const info = (n) => ({ city: n, province: CITY_MAP[n].region, reportingCity: CITY_MAP[n].reportingCity, zone: CITY_MAP[n].hub, region: CITY_MAP[n].area, nclServiceCity: NCL_SERVICE_CITIES.includes(n) });
  if (exact) return { found: true, ...info(exact) };
  const close = names.filter((n) => n.toLowerCase().includes(q) || q.includes(n.toLowerCase())).slice(0, 5);
  return { found: false, closeMatches: close.map(info) };
}

const MY_PARCELS_TOOL = {
  name: 'my_parcels',
  description: 'List the signed-in user\'s own parcels booked in a date range (Pakistan time), newest first, with status. Use it for "today\'s parcels", "aaj ki parcels", "kal ki", "this week", "pending/delivered parcels" and similar. Dates are YYYY-MM-DD.',
  input_schema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'First booking date, YYYY-MM-DD (Pakistan time).' },
      to: { type: 'string', description: 'Last booking date, YYYY-MM-DD (Pakistan time). Same as from for a single day.' },
      status: { type: 'string', enum: Object.values(STATUS), description: 'Optional: only parcels with this status.' },
    },
    required: ['from', 'to'],
    additionalProperties: false,
  },
};

const TOOLS = [...TOOLS_BASE, CHECK_CITY_TOOL];

// ---------------------------------------------------------------- tools
const pkDate = (d = new Date()) => new Date(d.getTime() + PK_OFFSET_MIN * 60000).toISOString().slice(0, 10);
const shortDate = (iso) => (iso ? new Date(new Date(iso).getTime() + PK_OFFSET_MIN * 60000).toISOString().slice(0, 16).replace('T', ' ') : null);

async function trackTool(ctx, { awb }) {
  const code = normalizeCn(awb);
  const { shipment } = await track(ctx, { awb: code });
  if (!shipment) return { found: false, awb: code };
  return {
    found: true, ...shipment, eta: shortDate(shipment.eta),
    events: shipment.events.slice(-6).map((e) => ({ ...e, at: shortDate(e.at) })),
  };
}

/** The queries that limit shipments to what this user may see (same rules as the app). */
async function scopeFor(ctx, me) {
  const { db } = ctx;
  if (['super_admin', 'accountant'].includes(me.role)) return [];
  if (me.role === 'merchant') {
    const mine = await listAll(db, T.customers, [Query.equal('profile_id', me.id)]);
    return mine.length ? [Query.equal('merchant_id', mine.map((c) => c.$id))] : null;
  }
  if (me.role === 'rider') {
    const [r] = await listAll(db, T.riders, [Query.equal('profile_id', me.id)]);
    return r ? [Query.or([Query.equal('rider_id', r.$id), Query.equal('pickup_rider_id', r.$id)])] : null;
  }
  if (me.branch_id) return [Query.or([Query.equal('origin_branch_id', me.branch_id), Query.equal('dest_branch_id', me.branch_id)])];
  return null;
}

async function myParcelsTool(ctx, me, { from, to, status }) {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const f = day.test(from || '') ? from : pkDate();
  const t = day.test(to || '') ? to : f;
  const scope = await scopeFor(ctx, me);
  if (!scope) return { parcels: [], total: 0, note: 'No customer account is linked to this login yet.' };
  // Pakistan midnight = 19:00 UTC the day before.
  const start = new Date(`${f}T00:00:00+05:00`).toISOString();
  const end = new Date(new Date(`${t}T00:00:00+05:00`).getTime() + 86400000).toISOString();
  const queries = [
    ...scope,
    Query.greaterThanEqual('$createdAt', start), Query.lessThan('$createdAt', end),
    ...(status ? [Query.equal('status', status)] : []),
    Query.orderDesc('$createdAt'), Query.limit(30),
  ];
  const { rows, total } = await ctx.db.listRows({ databaseId: DB, tableId: T.shipments, queries });
  const byStatus = {};
  const parcels = rows.map((row) => {
    const sh = toShipment(row);
    byStatus[sh.status] = (byStatus[sh.status] || 0) + 1;
    return {
      awb: sh.awb, status: sh.status, from: sh.originCity, to: sh.destCity, receiver: sh.receiver?.name || null,
      service: sh.service, cod: sh.cod ? `${sh.currency} ${sh.cod}` : null, booked: shortDate(row.$createdAt), eta: shortDate(sh.eta),
    };
  });
  return { from: f, to: t, total, shown: parcels.length, byStatus, parcels };
}

async function runTool(ctx, me, name, input) {
  try {
    if (name === 'track_parcel') return await trackTool(ctx, input);
    if (name === 'check_city') return checkCityTool(input);
    if (name === 'my_parcels') return me ? await myParcelsTool(ctx, me, input) : { error: 'The user is not signed in.' };
    return { error: `Unknown tool ${name}` };
  } catch (e) {
    return { error: `Lookup failed: ${e?.message || e}` };
  }
}

// ---------------------------------------------------------------- entry point
function cleanHistory(messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.text.trim().slice(0, MAX_CHARS) }));
  while (list.length && list[0].role !== 'user') list.shift();
  return list;
}

/** body: { messages: [{ role: 'user'|'assistant', text }] }. Returns { reply, parcels? }. */
export async function chat(ctx, me, body) {
  const history = cleanHistory(body.messages);
  if (!history.length || history[history.length - 1].role !== 'user') return { reply: 'Assalam o Alaikum! Main NCL Assistant hoon. Aap ki kya madad kar sakta hoon?' };
  const signedIn = Boolean(me && me.status === 'Active');

  if (!process.env.ANTHROPIC_API_KEY) return ruleReply(ctx, signedIn ? me : null, history[history.length - 1].content);

  const client = new Anthropic({ timeout: 25000, maxRetries: 1 });
  const tools = signedIn ? [...TOOLS, MY_PARCELS_TOOL] : TOOLS;
  // Per-request facts go in a system message after the history, so the system prompt above stays cacheable.
  const who = signedIn
    ? `The user is signed in as ${me.full_name || 'a user'} (role: ${me.role}). "My parcels" questions are about their own parcels: use my_parcels.`
    : 'The user is not signed in (website visitor).';
  const messages = [...history, { role: 'system', content: `Today is ${pkDate()} (Pakistan time). ${who}` }];
  let parcels = null;

  for (let i = 0; i < 4; i += 1) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      cache_control: { type: 'ephemeral' },
      system: SYSTEM,
      tools,
      messages,
    });
    if (res.stop_reason === 'refusal') break;
    if (res.stop_reason !== 'tool_use') {
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (text) return { reply: text, parcels };
      break;
    }
    messages.push({ role: 'assistant', content: res.content });
    const results = [];
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      const out = await runTool(ctx, signedIn ? me : null, block.name, block.input || {});
      if (block.name === 'my_parcels' && out.parcels) parcels = out.parcels;
      if (block.name === 'track_parcel' && out.found) parcels = [{ awb: out.awb, status: out.status, from: out.originCity, to: out.destCity, eta: out.eta }];
      results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out), ...(out.error ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'Maazrat, main abhi is sawal ka jawab theek se nahi de saka. Aap dobara pooch lein ya Contact page se hamari team se baat kar lein, woh zaroor madad karegi. 😊', parcels };
}

// ---------------------------------------------------------------- no-API-key helper
const has = (text, words) => words.some((w) => text.includes(w));
const isRoman = (text) => has(text, ['hai', 'hain', 'kya', 'kab', 'kahan', 'meri', 'mera', 'mujhe', 'mjy', 'mujy', 'aaj', 'ajj', 'kal', 'kaise', 'kese', 'ka ', 'ki ', 'ko ', 'chahiye', 'chaeye', 'batao', 'bata', 'karna', 'kitna', 'kitne']);

async function ruleReply(ctx, me, raw) {
  const text = ` ${raw.toLowerCase()} `;
  const ur = isRoman(text) || has(text, ['salam', 'aoa', 'shukriya', 'jazak']);
  const say = (urdu, english) => ({ reply: ur ? urdu : english });

  const awb = raw.match(AWB_RE)?.[0];
  if (awb) {
    const t = await trackTool(ctx, { awb });
    if (!t.found) return say(`${t.awb} ka record abhi nahi mila. Meharbani kar ke number dobara check kar lein, label par jo likha hai woh likhein. Hum madad ke liye haazir hain!`, `I couldn't find ${t.awb} yet. Please double-check the number on your label and try again. Happy to help!`);
    const last = t.events[t.events.length - 1];
    return {
      reply: ur
        ? `Aap ki parcel ${t.awb} (${t.originCity} se ${t.destCity}) ka status: ${t.status}.${last ? ` Aakhri update: ${last.at}${last.location ? `, ${last.location}` : ''}.` : ''}${t.status !== STATUS.DELIVERED && t.eta ? ` Andaazan delivery: ${t.eta}.` : ''} Shukriya NCL par bharosa karne ka!`
        : `Your parcel ${t.awb} (${t.originCity} to ${t.destCity}) is: ${t.status}.${last ? ` Last update: ${last.at}${last.location ? `, ${last.location}` : ''}.` : ''}${t.status !== STATUS.DELIVERED && t.eta ? ` Expected delivery: ${t.eta}.` : ''} Thank you for choosing NCL!`,
      parcels: [{ awb: t.awb, status: t.status, from: t.originCity, to: t.destCity, eta: t.eta }],
    };
  }

  if (has(text, ['my parcel', 'my shipment', 'meri parcel', 'meri parcels', 'mere parcel', 'aaj', 'ajj', 'today', 'kal ', 'yesterday'])) {
    if (!me) return say('Apni parcels dekhne ke liye pehle /admin/login par sign in kar lein, ya parcel ka tracking number (jaise NCL-LHE-311226-000001) yahan likh dein. Main foran status bata doon ga!', 'To see your parcels, please sign in at /admin/login, or type a tracking number (like NCL-LHE-311226-000001) here and I\'ll check it right away!');
    const yesterday = has(text, ['kal ', 'yesterday']) && !has(text, ['aaj', 'ajj', 'today']);
    const d = pkDate(new Date(Date.now() - (yesterday ? 86400000 : 0)));
    const out = await myParcelsTool(ctx, me, { from: d, to: d });
    const when = yesterday ? (ur ? 'kal' : 'yesterday') : (ur ? 'aaj' : 'today');
    if (!out.total) return say(`${when[0].toUpperCase()}${when.slice(1)} aap ki koi parcel book nahi hui. Jab bhi parcel bhejni ho, "New Shipment" se aasani se book kar sakte hain!`, `No parcels were booked ${when}. Whenever you're ready, you can book one easily from "New Shipment"!`);
    const summary = Object.entries(out.byStatus).map(([s, n]) => `${s}: ${n}`).join(', ');
    return {
      reply: ur ? `${when[0].toUpperCase()}${when.slice(1)} aap ki ${out.total} parcel${out.total > 1 ? 's hain' : ' hai'} (${summary}). Tafseel neeche hai:` : `You have ${out.total} parcel${out.total > 1 ? 's' : ''} ${when} (${summary}). Details below:`,
      parcels: out.parcels,
    };
  }

  if (has(text, ['track', 'kahan', 'kidhar', 'status'])) return say('Zaroor! Apni parcel ka tracking number (jaise NCL-LHE-311226-000001) likh dein, main abhi status bata deta hoon.', 'Sure! Type your tracking number (like NCL-LHE-311226-000001) and I\'ll check the status right away.');
  if (has(text, ['price', 'rate', 'charges', 'kitna', 'kitne', 'cost', 'qeemat', 'qimat'])) return say('Rate parcel ke wazan, cities, service aur aap ke plan par depend karta hai. Booking ke waqt exact price saamne aa jati hai, ya hamari team aap ko rates bhej degi. Contact page se raabta kar lein!', 'Rates depend on weight, cities, service and your plan. The booking screen shows the exact price, or our team can share rates with you. Just reach out on the Contact page!');
  const town = Object.keys(CITY_MAP).find((c) => c.length > 3 && text.includes(` ${c.toLowerCase()} `));
  if (town && has(text, ['deliver', 'service', 'jata', 'jati', 'jaati', 'hoti', 'available', 'bhej', 'city', 'shehar'])) {
    const c = CITY_MAP[town];
    return say(`Ji haan! ${town} (${c.region}) hamare network mein hai. Wahan ki parcels ${c.reportingCity} se handle hoti hain. Booking ke waqt exact rate aa jata hai.`, `Yes! ${town} (${c.region}) is in our network, handled from ${c.reportingCity}. The booking screen shows the exact price.`);
  }
  if (has(text, ['city', 'cities', 'shehar', 'sheher', 'deliver', 'kahan tak'])) return say(`Hum Pakistan ke ${PK_CITY_COUNT} shehron mein deliver karte hain, aur Dubai aur Sharjah mein bhi. Apne shehar ka naam likhein, main check kar deta hoon!`, `We deliver to ${PK_CITY_COUNT} cities and towns across Pakistan, plus Dubai and Sharjah. Type your town and I'll check it!`);
  if (has(text, ['cod', 'cash on delivery', 'payment', 'paisa', 'paise', 'payout'])) return say('COD mein rider receiver se cash leta hai, aur NCL charges aur taxes kaat kar payout mein merchant ko raqam bhej deti hai. Aap ka paisa mehfooz hai!', 'With COD the rider collects cash from the receiver, and NCL pays it to the merchant in payouts after charges and taxes. Your money is in safe hands!');
  if (has(text, ['account', 'register', 'signup', 'sign up', 'merchant', 'business', 'join'])) return say('Bahut khoob! Business account NCL team kholti hai. Contact page par apni details bhej dein, hamari team jald raabta karegi.', 'Great to hear! Business accounts are opened by the NCL team. Send your details from the Contact page and we\'ll get back to you soon.');
  if (has(text, ['contact', 'phone', 'number', 'whatsapp', 'email', 'raabta', 'rabta'])) return say(`Hum se raabta karne ke liye Contact page (/contact) dekhein${contactLines.length ? `: ${contactLines.join(', ')}` : ''}. Hum khushi se madad karenge!`, `You can reach us from the Contact page (/contact)${contactLines.length ? `: ${contactLines.join(', ')}` : ''}. We'd love to help!`);
  if (has(text, ['service', 'same day', 'next day', 'standard', 'economy', 'international', 'days', 'din'])) return say(`Hamari services: ${SERVICES.map((s) => `${s.label} (~${s.days} din)`).join(', ')}.`, `Our services: ${SERVICES.map((s) => `${s.label} (~${s.days} day${s.days > 1 ? 's' : ''})`).join(', ')}.`);
  if (has(text, ['salam', 'hello', 'hi ', 'hey', 'aoa', 'assalam'])) return say('Wa Alaikum Assalam! NCL Assistant haazir hai. Parcel track karni ho, rates ya services ke baare mein poochna ho, bataiye!', 'Hello! NCL Assistant here. Ask me to track a parcel, or about our services, cities or rates!');
  if (has(text, ['shukriya', 'thanks', 'thank you', 'jazak'])) return say('Aap ka bhi bahut shukriya! Kabhi bhi zaroorat ho, main yahin hoon. 😊', 'You\'re very welcome! I\'m here whenever you need me. 😊');
  return say('Main aap ki madad zaroor karna chahta hoon! Aap parcel ka tracking number likh sakte hain, ya services, cities, rates ya COD ke baare mein pooch sakte hain.', 'I\'d love to help! You can type a tracking number, or ask about our services, cities, rates or COD.');
}

