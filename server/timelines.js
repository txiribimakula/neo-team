// Timelines are local plans: they are saved with the workspace, per mode, and never
// reach Azure DevOps. Only their shape is checked; missing stories are kept.
const MAX_TIMELINES = 50, MAX_IDS = 2000;
const ids = value => [...new Set((Array.isArray(value) ? value : []).filter(Number.isInteger))].slice(0, MAX_IDS);
const entries = (value, keep) => Object.fromEntries(Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {}).filter(keep).slice(0, MAX_IDS));
const isId = key => /^-?\d{1,12}$/.test(key);
const isRef = value => typeof value === 'string' && /^[ts]:-?\d{1,12}$/.test(value);

// The filter of a timeline: its words and a value per field (a list of IDs may be long);
// the fields are read on screen.
function cleanFilter(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const conditions = (Array.isArray(value.conditions) ? value.conditions : []).filter(c => typeof c?.field === 'string' && c.field && c.field.length <= 200 && typeof c.value === 'string').slice(0, 20);
  return { text: String(value.text ?? '').slice(0, 200), conditions: conditions.map(c => ({ field: c.field, value: c.value.slice(0, 20000) })) };
}
export function cleanTimeline(input) {
  const id = input?.id, start = String(input?.start ?? '');
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) throw new Error('Línea temporal no válida.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(Date.parse(`${start}T00:00:00Z`))) throw new Error('Indica una fecha de inicio válida.');
  const filter = cleanFilter(input.filter);
  return {
    id, name: String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Línea temporal', start,
    stories: ids(input.stories), order: ids(input.order),
    owners: entries(input.owners, ([key, value]) => isId(key) && typeof value === 'string' && value.length <= 255),
    after: entries(input.after, ([key, value]) => isId(key) && isRef(value)),
    storyAfter: entries(input.storyAfter, ([key, value]) => isId(key) && isRef(value)),
    rates: entries(input.rates, ([key, value]) => key.length <= 255 && typeof value === 'number' && value > 0 && value <= 24),
    ...(filter ? { filter } : {}),
  };
}
export function saveTimeline(list, input) {
  const timeline = cleanTimeline(input), current = Array.isArray(list) ? list : [];
  if (!current.some(t => t.id === timeline.id) && current.length >= MAX_TIMELINES) throw new Error(`Como mucho ${MAX_TIMELINES} líneas temporales.`);
  return current.some(t => t.id === timeline.id) ? current.map(t => t.id === timeline.id ? timeline : t) : [...current, timeline];
}
export const removeTimeline = (list, id) => (Array.isArray(list) ? list : []).filter(t => t.id !== id);

// Holidays of the team and vacations of each person, by the year each range starts in.
// A year that is not saved uses the invented defaults of the interface.
const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
function cleanYears(value) {
  return Object.fromEntries(Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {}).filter(([year, ranges]) => /^\d{4}$/.test(year) && Array.isArray(ranges)).slice(0, 20).map(([year, ranges]) => [year,
    ranges.filter(r => isDay(r?.start) && isDay(r?.end) && r.start <= r.end).slice(0, 60).map(r => ({ start: r.start, end: r.end, name: String(r.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) }))]));
}
export function cleanVacations(input) {
  const people = input?.people && typeof input.people === 'object' && !Array.isArray(input.people) ? input.people : {};
  return { holidays: cleanYears(input?.holidays), people: Object.fromEntries(Object.entries(people).filter(([key]) => key && key.length <= 255).slice(0, 500).map(([key, years]) => [key, cleanYears(years)])) };
}
