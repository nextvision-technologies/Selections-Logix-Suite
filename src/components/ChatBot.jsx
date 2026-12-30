// NCL Assistant: a floating chat button on the website and in the app.
// Answers in Roman Urdu or English (whichever the user writes), always politely. Signed-in users
// can also ask about their own parcels, e.g. "mujhe aaj ki parcels ki detail chahiye".
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Bot, MessageCircle, RotateCcw, Send, X } from 'lucide-react';
import { callApiQuiet } from '../lib/appwrite.js';
import { useAuth } from '../store/authStore.js';
import { StatusBadge } from './ui/index.jsx';

const PUBLIC_PROMPTS = [
  'Meri parcel track karni hai',
  'Aap kin cities mein deliver karte hain?',
  'COD kaise kaam karta hai?',
  'What services do you offer?',
  'How can I open a business account?',
];
const APP_PROMPTS = [
  'Mujhe aaj ki parcels ki detail chahiye',
  'Kal ki parcels ka status batao',
  'Is hafte kitni parcels deliver hui?',
  'Show my parcels out for delivery today',
  'COD payout kaise milta hai?',
];

const STORE_KEY = 'ncl-chat';
const loadHistory = () => { try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]'); } catch { return []; } };
const saveHistory = (list) => { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-30))); } catch { /* private mode */ } };

const greeting = (name) => ({
  role: 'assistant',
  text: `Assalam o Alaikum${name ? ` ${name.split(' ')[0]}` : ''}! 👋 Main NCL Assistant hoon. Parcel track karni ho, apni parcels ka status dekhna ho, ya services ke baare mein kuch bhi poochna ho, Roman Urdu ya English mein likhein.`,
});

function ParcelList({ parcels, app }) {
  return (
    <ul className="mt-2 space-y-1.5">
      {parcels.map((p) => (
        <li key={p.awb}>
          <a
            href={app ? `/admin/shipments/${p.awb}` : `/track/${p.awb}`}
            className="block rounded-xl border border-line bg-white px-3 py-2 text-xs transition hover:border-red-300 hover:bg-red-50/40"
          >
            <span className="flex items-center justify-between gap-2">
              <span className="font-mono font-semibold text-ink">{p.awb}</span>
              <StatusBadge status={p.status} />
            </span>
            <span className="mt-1 block text-slate-500">
              {p.from} → {p.to}
              {p.receiver ? ` · ${p.receiver}` : ''}
              {p.cod ? ` · COD ${p.cod}` : ''}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export default function ChatBot({ app = false }) {
  const user = useAuth((s) => s.user);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState(() => { const h = loadHistory(); return h.length ? h : [greeting(user?.name)]; });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const prompts = user ? APP_PROMPTS : PUBLIC_PROMPTS;

  useEffect(() => { saveHistory(messages); }, [messages]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }); }, [messages, busy, open]);
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  async function send(raw) {
    const q = String(raw || '').trim();
    if (!q || busy) return;
    const next = [...messages, { role: 'user', text: q }];
    setMessages(next);
    setText('');
    setBusy(true);
    try {
      const res = await callApiQuiet('chat', { messages: next.map(({ role, text: t }) => ({ role, text: t })) });
      setMessages((m) => [...m, { role: 'assistant', text: res?.reply || 'Maazrat, dobara try karein.', parcels: res?.parcels?.length ? res.parcels : undefined }]);
    } catch (e) {
      // Staff see the real reason when the server has not been updated with the chatbot yet.
      const notDeployed = /Unknown action/i.test(e?.message || '');
      const text = notDeployed && app
        ? 'Chatbot abhi server par deploy nahi hua (Appwrite function purana hai). Admin "npm run appwrite:push:function" chala de, phir main jawab de sakunga.'
        : 'Maazrat, abhi connection mein masla aa raha hai. Thori der baad dobara try karein. Shukriya! 😊';
      setMessages((m) => [...m, { role: 'assistant', text }]);
    } finally {
      setBusy(false);
    }
  }

  const reset = () => setMessages([greeting(user?.name)]);
  const fresh = messages.length <= 1;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? 'Close chat' : 'Chat with NCL Assistant'}
        className="fixed bottom-5 end-5 z-50 flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#DC2626] to-[#991B1B] text-white shadow-lg shadow-red-900/30 transition hover:scale-105 focus:outline-none focus-visible:ring-4 focus-visible:ring-yellow-300 print:hidden"
      >
        {open ? <X size={24} /> : <MessageCircle size={26} />}
        {!open && <span className="absolute -top-0.5 end-0 h-3.5 w-3.5 rounded-full border-2 border-white bg-yellow-400" aria-hidden />}
      </button>

      {open && (
        <section
          className="animate-fade-up fixed inset-x-3 bottom-24 z-50 flex max-h-[min(640px,calc(100vh-7.5rem))] flex-col overflow-hidden rounded-3xl border border-line bg-white shadow-2xl sm:inset-x-auto sm:end-5 sm:w-[390px] print:hidden"
          aria-label="NCL Assistant chat"
        >
          <header className="flex items-center gap-3 bg-gradient-to-br from-[#991B1B] to-[#450A0A] px-4 py-3 text-white">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15"><Bot size={22} aria-hidden /></span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold leading-tight">NCL Assistant</p>
              <p className="flex items-center gap-1.5 text-xs text-red-100"><span className="h-2 w-2 rounded-full bg-yellow-300" aria-hidden /> Online · Roman Urdu / English</p>
            </div>
            <button type="button" onClick={reset} className="rounded-full p-2 hover:bg-white/10" aria-label="Start a new chat" title="New chat"><RotateCcw size={17} /></button>
            <button type="button" onClick={() => setOpen(false)} className="rounded-full p-2 hover:bg-white/10" aria-label="Close chat"><X size={18} /></button>
          </header>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto bg-[#FBF8F7] px-3 py-4" aria-live="polite">
            {messages.map((m, i) => (
              <div key={i} className={clsx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
                <div
                  className={clsx(
                    'max-w-[85%] whitespace-pre-line rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed',
                    m.role === 'user' ? 'rounded-br-md bg-[#B91C1C] text-white' : 'rounded-bl-md border border-line bg-white text-ink',
                  )}
                >
                  {m.text}
                  {m.parcels && <ParcelList parcels={m.parcels} app={app} />}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start" aria-label="NCL Assistant is typing">
                <div className="flex gap-1 rounded-2xl rounded-bl-md border border-line bg-white px-4 py-3">
                  {[0, 150, 300].map((d) => <span key={d} className="h-2 w-2 animate-bounce rounded-full bg-red-400" style={{ animationDelay: `${d}ms` }} />)}
                </div>
              </div>
            )}
            {fresh && !busy && (
              <div className="pt-1">
                <p className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Try asking</p>
                <div className="flex flex-wrap gap-2">
                  {prompts.map((p) => (
                    <button key={p} type="button" onClick={() => send(p)} className="rounded-full border border-red-200 bg-white px-3 py-1.5 text-left text-xs font-medium text-red-800 transition hover:border-red-400 hover:bg-red-50">
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {!fresh && (
            <div className="flex gap-2 overflow-x-auto border-t border-line bg-white px-3 pt-2 [scrollbar-width:none]">
              {prompts.slice(0, 3).map((p) => (
                <button key={p} type="button" disabled={busy} onClick={() => send(p)} className="shrink-0 rounded-full bg-red-50 px-3 py-1 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50">{p}</button>
              ))}
            </div>
          )}

          <form className="flex items-center gap-2 bg-white p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <input
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={1000}
              placeholder="Apna sawal likhein… / Type your question…"
              aria-label="Your message"
              className="input !h-11 flex-1 !rounded-full"
            />
            <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#B91C1C] text-white transition hover:bg-[#991B1B] disabled:opacity-40">
              <Send size={18} />
            </button>
          </form>
        </section>
      )}
    </>
  );
}
