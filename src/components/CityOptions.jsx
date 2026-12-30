// <option>s for a city <select>, grouped by province so 590+ cities stay easy to scan.
// Typing the first letters of a city jumps to it, as in any select.
import { CITY_GROUPS } from '../data/geo.js';
import { useData } from '../store/dataStore.js';

export default function CityOptions() {
  useData((s) => s.citiesVersion); // re-render when the Cities page changes the list
  return CITY_GROUPS.map(([province, names]) => (
    <optgroup key={province} label={`${province} (${names.length})`}>
      {names.map((c) => <option key={c} value={c}>{c}</option>)}
    </optgroup>
  ));
}
