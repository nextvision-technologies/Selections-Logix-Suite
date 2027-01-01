// City picker with a search box, for react-hook-form (SearchSelect: the same box for any long list). Type part of a name (or the city code) and
// choose with the mouse, or with the arrow keys and Enter.
// With `nearCity` (a branch's city) only the cities of that city's region are listed, i.e. those
// with the same reporting city.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useController } from 'react-hook-form';
import clsx from 'clsx';
import { Check, ChevronDown, Search } from 'lucide-react';
import { CITIES, CITY_GROUPS, CITY_MAP } from '../data/geo.js';
import { useData } from '../store/dataStore.js';

const PANEL_HEIGHT = 340;

/** [[heading, [city names]], ...] for the typed text; names that start with it come first. */
function cityGroups(nearCity, query) {
  const region = CITY_MAP[nearCity]?.reportingCity;
  const groups = region
    ? [[`${region} region`, CITIES.filter((c) => c.reportingCity === region).map((c) => c.name)]]
    : CITY_GROUPS;
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  const rank = (name) => (name.toLowerCase().startsWith(q) ? 0 : CITY_MAP[name].code?.toLowerCase() === q ? 1 : name.toLowerCase().includes(q) ? 2 : 3);
  const found = groups.flatMap(([, names]) => names).filter((n) => rank(n) < 3).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return found.length ? [['Results', found]] : [];
}

/** The same for a list of options: [{ value, label, group? }]. Groups keep their heading while searching. */
function optionGroups(options, query) {
  const q = query.trim().toLowerCase();
  const rank = (o) => (o.label.toLowerCase().startsWith(q) ? 0 : 1);
  const groups = new Map();
  options.filter((o) => o.label.toLowerCase().includes(q)).forEach((o) => {
    const key = o.group || (q ? 'Results' : 'All');
    groups.set(key, [...(groups.get(key) || []), o]);
  });
  return [...groups].map(([heading, list]) => [heading, (q ? list.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label)) : list).map((o) => o.value)]);
}

/** A searchable dropdown for a form field with many options. */
export function SearchSelect({ name, control, id = name, options, disabled }) {
  const { field, fieldState } = useController({ name, control });
  return <CityPicker id={id} value={field.value} onChange={field.onChange} onBlur={field.onBlur} fieldRef={field.ref} error={fieldState.error} options={options} disabled={disabled} />;
}

/** The city box of a form field (react-hook-form). */
export default function CitySelect({ name, control, nearCity, id = name }) {
  const { field, fieldState } = useController({ name, control });
  return <CityPicker id={id} value={field.value} onChange={field.onChange} onBlur={field.onBlur} fieldRef={field.ref} error={fieldState.error} nearCity={nearCity} />;
}

/** The same box for any value, with its own search. */
export function CityPicker({ id, value, onChange, onBlur, fieldRef, error, nearCity, options, disabled }) {
  const citiesVersion = useData((s) => s.citiesVersion); // the Cities page can change the list
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [style, setStyle] = useState(null);
  const button = useRef(null);
  const panel = useRef(null);
  const listId = `${id}-list`;

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => (!open ? [] : options ? optionGroups(options, query) : cityGroups(nearCity, query)), [open, nearCity, query, citiesVersion, options]);
  const labels = useMemo(() => (options ? new Map(options.map((o) => [o.value, o.label])) : null), [options]);
  const labelOf = (v) => (labels ? labels.get(v) ?? v : v);
  const noun = options ? 'Search...' : 'Search city...';
  const flat = useMemo(() => groups.flatMap(([, names]) => names), [groups]);

  const show = () => { setQuery(''); setOpen(true); };
  const close = (refocus) => { setOpen(false); if (refocus) button.current?.focus(); };
  const pick = (city) => { onChange(city); close(true); };

  // Start on the chosen city; while searching, on the best match.
  useEffect(() => { setActive(query ? 0 : Math.max(flat.indexOf(value), 0)); }, [flat]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, flat, listId]);

  // The panel sits on top of the page (not inside the card, which would cut it off) and follows the field.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const r = button.current.getBoundingClientRect();
      const width = Math.min(Math.max(r.width, 280), window.innerWidth - 16);
      const below = window.innerHeight - r.bottom - 12;
      const up = below < PANEL_HEIGHT && r.top > below;
      setStyle({
        width, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), maxHeight: Math.min(PANEL_HEIGHT, up ? r.top - 12 : below),
        ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      });
    };
    const outside = (e) => { if (!panel.current?.contains(e.target) && !button.current?.contains(e.target)) setOpen(false); };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('mousedown', outside);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('mousedown', outside);
    };
  }, [open]);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, flat.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (flat[active]) pick(flat[active]); } // never submits the booking
    else if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'Tab') { e.preventDefault(); close(true); }
  };

  let index = -1;
  return (
    <>
      <button
        id={id}
        ref={(el) => { button.current = el; fieldRef?.(el); }}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={!!error}
        disabled={disabled}
        data-autofocus
        className={clsx('input flex items-center justify-between gap-2 text-start', error && 'input-error')}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); show(); } }}
        onBlur={onBlur}
      >
        <span className={clsx('truncate', !value && 'text-ink-muted')}>{value ? labelOf(value) : 'Select...'}</span>
        <ChevronDown size={16} className="shrink-0 text-ink-muted" aria-hidden />
      </button>
      {open && style && createPortal(
        <div ref={panel} style={style} className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-line bg-white shadow-pop">
          <div className="relative border-b border-line p-2">
            <Search size={16} className="pointer-events-none absolute start-4 top-1/2 -translate-y-1/2 text-ink-muted" aria-hidden />
            <input
              autoFocus
              type="text"
              role="combobox"
              aria-label={options ? 'Search' : 'Search city'}
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={flat.length ? `${listId}-${active}` : undefined}
              autoComplete="off"
              className="input !ps-9"
              placeholder={noun}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
            />
          </div>
          <div id={listId} role="listbox" aria-label={options ? 'Options' : 'Cities'} className="scroll-thin flex-1 overflow-y-auto p-1">
            {groups.map(([heading, names]) => (
              <div key={heading} role="group" aria-label={heading}>
                <p className="px-2 py-1 text-xs font-semibold text-ink-muted">{heading} ({names.length})</p>
                {names.map((city) => {
                  index += 1;
                  const i = index;
                  return (
                    <div
                      key={city}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={city === value}
                      className={clsx('flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-sm', i === active ? 'bg-primary-light' : 'hover:bg-surface', city === value && 'font-semibold')}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(city)}
                    >
                      <span>{labelOf(city)}</span>
                      {city === value ? <Check size={14} aria-hidden /> : query && !options && <span className="text-xs text-ink-muted">{CITY_MAP[city].region}</span>}
                    </div>
                  );
                })}
              </div>
            ))}
            {!flat.length && <p className="px-3 py-4 text-center text-sm text-ink-muted">No {options ? 'option' : 'city'} matches "{query}"{nearCity ? ' in this region' : ''}</p>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
