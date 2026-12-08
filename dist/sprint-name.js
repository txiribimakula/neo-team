// New iterations: their name comes from a template and their dates follow the
// cadence of the last ones. {n} continues the number of the previous iteration;
// Week tokens use the weeks with a majority of weekdays in the iteration.
// In week-based names, {año} is the ISO year of the first counted week. Each token takes an
// offset, such as {semana+1} (the week after the start) or {n-1}. A "\" separates
// folders: with one, the path starts at the project ("{año}\Sprint {n}"); without
// any, the iteration stays in the folder of the last one.
export const SPRINT_TOKENS = ['{n}', '{semana}', '{semanaFin}', '{semana+1}', '[[S{semana}|-]]', '{año}', '{mes}', '{día}', '\\'];
const WEEK_REPEAT = /\[\[([^{}\[\]\\|]*)\{\s*semana\s*\}([^{}\[\]\\|]*)\|([^{}\[\]\\|]+)\]\]/i;
const SINGLE_TOKEN = /\{\s*(n|semana(?:fin)?|a[ñn]i?o|mes|d[ií]a)\s*(?:([+-])\s*(\d{1,3}))?\s*\}/i;
export const NAME_TOKEN = new RegExp(`${WEEK_REPEAT.source}|${SINGLE_TOKEN.source}`, 'gi');
export const hasWeekTokens = template => /\{\s*semana(?:fin)?\s*(?:[+-]\s*\d{1,3})?\s*\}/i.test(template);
export const usesWeekYear = template => hasWeekTokens(template) &&
  !/\{\s*(?:mes|d[ií]a)\s*(?:[+-]\s*\d{1,3})?\s*\}/i.test(template);
// Older patterns can contain a literal year or use a counter as a calendar week.
export function calendarTemplate(template) {
  const parts = [];
  let end = 0;
  for (const block of template.matchAll(new RegExp(WEEK_REPEAT, 'gi'))) {
    parts.push(normalizeCalendarTokens(template.slice(end, block.index)), block[0]);
    end = block.index + block[0].length;
  }
  parts.push(normalizeCalendarTokens(template.slice(end)));
  return parts.join('');
}

function normalizeCalendarTokens(template) {
  return template
    .replace(/(\bsem(?:ana)?s?\.?\s+)(?:\d{1,3}\b|\{\s*n\s*\}|\{\s*semana\s*\})(\s*[-–]\s*)(?:\d{1,3}\b|\{\s*n\s*\})/gi,
      '$1{semana}$2{semanaFin}')
    .replace(/(\bsem(?:ana)?s?\.?\s+)(?:\{\s*n\s*(?:([+-])\s*(\d{1,3}))?\s*\}|\d{1,3}\b)/gi,
      (_, label, sign, offset) => `${label}{semana${sign ? sign + offset : ''}}`)
    .replace(/(\{\s*semana\s*(?:[+-]\s*\d{1,3})?\s*\}\s*[-–]\s*)\{\s*n\s*(?:([+-])\s*(\d{1,3}))?\s*\}/gi,
      (_, range, sign, offset) => `${range}${sign ? `{semana${sign}${offset}}` : '{semanaFin}'}`)
    .replace(/\{[^{}]*\}|\b(?:19|20)\d{2}\b/g, part => part.startsWith('{') ? part : '{año}');
}
// Characters Azure DevOps does not accept in an iteration name ("\" separates folders).
const INVALID = /[/$?*:"&<>#%|+\u0000-\u001f]/;
const DAY = 86400000;
const day = value => String(value ?? '').slice(0, 10);
const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const at = value => new Date(`${value}T00:00:00Z`);
export const addDays = (value, days) => new Date(+at(value) + days * DAY).toISOString().slice(0, 10);
const pad = value => String(value).padStart(2, '0');

function isoThursday(value) {
  const date = at(value);
  return new Date(+date + (3 - (date.getUTCDay() + 6) % 7) * DAY);
}

export const isoWeekYear = value => isoThursday(value).getUTCFullYear();

export function isoWeek(value) {
  const thursday = isoThursday(value), first = new Date(thursday);
  first.setUTCMonth(0, 1);
  return Math.floor((thursday - first) / (7 * DAY)) + 1;
}

const lastNumber = name => Number(String(name ?? '').match(/(\d+)(?!.*\d)/)?.[1] ?? 0);

export function iterationWeeks(startDate, finishDate) {
  if (datesProblem(startDate, finishDate)) return [];
  const start = at(startDate), finish = +at(finishDate), weeks = [];
  const monday = +start - ((start.getUTCDay() + 6) % 7) * DAY;
  let bestWeek, mostWeekdays = -1;
  for (let week = monday; week <= finish; week += 7 * DAY) {
    const first = Math.max(week, +start), friday = week + 4 * DAY;
    const weekdays = Math.max(0, (Math.min(friday, finish) - first) / DAY + 1);
    const date = new Date(first).toISOString().slice(0, 10);
    if (weekdays >= 3) weeks.push(date);
    if (weekdays > mostWeekdays) { bestWeek = date; mostWeekdays = weekdays; }
  }
  return weeks.length ? weeks : [bestWeek];
}

// {n} is the given number, or the one after the last number of the previous name.
export function sprintName(template, { startDate, finishDate, previousName = '', number }) {
  const pattern = String(template ?? ''), weekYear = usesWeekYear(pattern);
  const weeks = hasWeekTokens(pattern) ? iterationWeeks(startDate, finishDate) : [];
  const firstWeek = weeks[0] ?? startDate, lastWeek = weeks.at(-1) ?? finishDate;
  return pattern.replace(NAME_TOKEN, (_, prefix, suffix, separator, token, sign, amount) => {
    if (separator !== undefined) return weeks.map(date => `${prefix}${pad(isoWeek(date))}${suffix}`).join(separator);
    const offset = (sign === '-' ? -1 : 1) * Number(amount ?? 0), kind = token.toLowerCase();
    if (kind === 'n') return String((number ?? lastNumber(previousName) + 1) + offset);
    if (!valid(startDate)) return '';
    if (kind === 'semana') return pad(isoWeek(addDays(firstWeek, offset * 7)));
    if (kind === 'semanafin') return valid(lastWeek) ? pad(isoWeek(addDays(lastWeek, offset * 7))) : '';
    if (kind === 'mes') { const date = at(startDate); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + offset); return pad(date.getUTCMonth() + 1); }
    if (kind.startsWith('d')) return pad(at(addDays(startDate, offset)).getUTCDate());
    return String((weekYear ? isoWeekYear(firstWeek) : at(startDate).getUTCFullYear()) + offset);
  }).split('\\').map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\\');
}

// Infer the counter and any year that matches the last iteration's start date.
export function guessTemplate(previousName, position = 0, startDate) {
  const name = String(previousName ?? '').trim();
  if (!name) return 'Sprint {n}';
  const numbers = [...name.matchAll(/\d+/g)], counter = numbers[numbers.length - 1 - position] ?? numbers.at(-1);
  if (!counter) return `${name} {n}`;
  const start = day(startDate);
  const year = valid(start) ? start.slice(0, 4) : null;
  const weekYear = year && usesWeekYear(calendarTemplate(name)) ? String(isoWeekYear(start)) : year;
  return name.replace(/\d+/g, (digits, index) => {
    if (digits === year || digits === weekYear) return '{año}';
    return index === counter.index ? '{n}' : digits;
  });
}

// The name of an iteration, or its path from the project with folders.
export function nameProblem(name) {
  if (!name) return 'Escribe el nombre de la iteración.';
  const parts = name.split('\\');
  if (parts.length > 12) return 'No puede haber más de 11 carpetas.';
  if (parts.some(part => part.length > 255)) return 'El nombre no puede tener más de 255 caracteres.';
  if (parts.some(part => !part || INVALID.test(part) || /^\.+$/.test(part))) return 'El nombre no puede contener / $ ? * : " & < > # % | +';
  return '';
}

const dated = iterations => iterations.filter(i => valid(day(i.attributes?.startDate)) && valid(day(i.attributes?.finishDate))).sort((a, b) => day(a.attributes.startDate).localeCompare(day(b.attributes.startDate)));
export const latestIteration = iterations => dated(iterations).at(-1) ?? iterations.at(-1) ?? null;

// The number that counts the iterations of a team. In names with several numbers it
// is the one (counted from the end) that grows by one from each iteration to the
// next and does not repeat the year, week, month or day of its start. An iteration
// without it follows the previous one.
export function sequence(iterations) {
  const list = [...dated(iterations), ...iterations.filter(i => !dated([i]).length)];
  const numbers = list.map(i => [...String(i.name ?? '').matchAll(/\d+/g)].map(m => Number(m[0])).reverse());
  const width = Math.max(0, ...numbers.map(n => n.length));
  let position = 0, best = -Infinity;
  for (let p = 0; p < width; p++) {
    let score = 0;
    numbers.forEach((n, index) => {
      if (n[p] === undefined) return;
      if (index && numbers[index - 1][p] !== undefined && n[p] - numbers[index - 1][p] === 1) score += 4;
      const start = day(list[index].attributes?.startDate);
      if (!valid(start)) return;
      const date = at(start);
      if (n[p] === date.getUTCFullYear() || n[p] === isoWeekYear(start)) score -= 3;
      if (n[p] === isoWeek(start)) score -= 2;
      if (n[p] === date.getUTCMonth() + 1 || n[p] === date.getUTCDate()) score -= 1;
    });
    if (score > best) { best = score; position = p; }
  }
  const byId = new Map();
  let previous = 0;
  list.forEach((i, index) => { previous = numbers[index][position] ?? previous + 1; byId.set(i.id, previous); });
  return { position, numbers: byId };
}

// Paths are relative to the project ("Release\Sprint 4" in "Project\Release\Sprint 4").
export const relativePath = path => String(path ?? '').split('\\').filter(Boolean).slice(1).join('\\');
export const folderOf = path => String(path ?? '').split('\\').slice(0, -1).join('\\');
export const leafOf = path => String(path ?? '').split('\\').at(-1);

// Match words and numbers as units so a change of sprint or week reads as one edit.
export function diffIterationName(before, after) {
  const tokenize = value => value.match(/[\p{L}\p{M}]+|\p{N}+|\s+|[^\p{L}\p{M}\p{N}\s]/gu) ?? [];
  const old = tokenize(before), proposed = tokenize(after), width = proposed.length + 1;
  const sizes = width * (old.length + 1);
  if (sizes > 65536) return [{ kind: 'removed', text: before }, { kind: 'added', text: after }];
  const lengths = new Uint16Array(sizes);
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = proposed.length - 1; j >= 0; j--) {
      const cell = i * width + j;
      lengths[cell] = old[i] === proposed[j] ? lengths[cell + width + 1] + 1 : Math.max(lengths[cell + width], lengths[cell + 1]);
    }
  }
  const changes = [];
  const add = (kind, text) => {
    const last = changes.at(-1);
    if (last?.kind === kind) last.text += text;
    else changes.push({ kind, text });
  };
  let i = 0, j = 0;
  while (i < old.length || j < proposed.length) {
    if (i < old.length && old[i] === proposed[j]) { add('equal', old[i++]); j++; }
    else if (j === proposed.length || (i < old.length && lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) add('removed', old[i++]);
    else add('added', proposed[j++]);
  }
  return changes;
}

// A template with folders places the iteration from the project; without them, it
// stays in the given folder.
export const placeName = (template, name, folder) => String(template ?? '').includes('\\') ? name : [folder, name].filter(Boolean).join('\\');

// Keep every blocker visible next to the action, including problems in collapsed projects.
export function renameBlockReasons(plans, workspace) {
  const reasons = [];
  if (Object.keys(workspace.drafts ?? {}).length || Object.keys(workspace.capacityDrafts ?? {}).length || workspace.pendingComments?.length) reasons.push('Sincroniza o descarta los cambios pendientes antes de renombrar iteraciones.');
  const incomplete = workspace.mode === 'azure' ? plans.filter(({ source }) => !source.projectIterations) : [];
  if (incomplete.length) reasons.push(`Actualiza el histórico completo antes de renombrar: ${incomplete.map(({ source }) => source.config.project).join(', ')}.`);
  for (const { source, plan } of plans) if (plan.problem) reasons.push(`${source.config.project}: ${plan.problem}`);
  if (!incomplete.length && !plans.some(({ plan }) => plan.problem || plan.renames.length)) {
    const rows = plans.flatMap(({ plan }) => plan.rows);
    reasons.push(rows.some(row => row.startDate && row.finishDate)
      ? 'Las iteraciones con fechas ya siguen el patrón. Cambia el patrón para proponer otros nombres.'
      : 'No hay iteraciones con fechas válidas para renombrar. Revisa sus fechas para poder proponer nombres.');
  }
  return reasons;
}

// The team's iterations with the name a template gives them, each keeping its own
// number. Only dated ones: the date tokens need a start. The renames come in an
// order where no target is still taken by another iteration of the list.
export function renamePlan(iterations, template, today = new Date().toISOString().slice(0, 10), numbers = sequence(iterations).numbers, selectedIds) {
  const calendar = dated(iterations), lower = value => value.toLowerCase();
  const list = selectedIds ? calendar.filter(i => selectedIds.has(i.id)) : calendar;
  const current = calendar.find(i => day(i.attributes.finishDate) >= today);
  const eligible = new Set(list.map(i => i.id));
  const rows = list.map(i => {
    const from = relativePath(i.path), name = sprintName(template, { startDate: day(i.attributes.startDate), finishDate: day(i.attributes.finishDate), number: numbers.get(i.id) });
    const to = placeName(template, name, folderOf(from));
    const dateIssue = datesProblem(day(i.attributes.startDate), day(i.attributes.finishDate));
    const kind = i === current ? 'current' : day(i.attributes.finishDate) < today ? 'past' : 'next';
    return { id: i.id, kind, startDate: day(i.attributes.startDate), finishDate: day(i.attributes.finishDate), from, to, changed: from !== to, problem: dateIssue || nameProblem(name && to) };
  });
  for (const row of rows) {
    row.explanation = row.changed
      ? `El nombre no coincide con el patrón global para el inicio ${row.startDate} (semana ISO ${isoWeek(row.startDate)}) y el fin ${row.finishDate} (semana ISO ${isoWeek(row.finishDate)}). Propuesta: ${row.to}. Se conservan las fechas existentes.`
      : 'El nombre coincide con el patrón global y las fechas existentes.';
  }
  const untouched = iterations.filter(i => !eligible.has(i.id));
  for (const i of untouched.filter(i => !selectedIds || selectedIds.has(i.id))) rows.push({
    id: i.id, kind: 'other', from: relativePath(i.path), to: relativePath(i.path), changed: false,
    startDate: day(i.attributes?.startDate), finishDate: day(i.attributes?.finishDate),
    explanation: 'Faltan fechas válidas: no se puede comprobar el patrón ni proponer un nombre. Revisa las fechas por separado; no se modificarán al renombrar.',
  });
  const others = new Set(untouched.map(i => lower(relativePath(i.path))));
  for (const row of rows) {
    if (row.problem || !eligible.has(row.id)) continue;
    if (selectedIds && row.changed && [...others].some(path => path.startsWith(`${lower(row.from)}\\`))) row.problem = 'Este cambio también movería subiteraciones que no están en el alcance seleccionado.';
    else if (rows.some(other => other !== row && eligible.has(other.id) && lower(other.to) === lower(row.to))) row.problem = 'Dos iteraciones tendrían el mismo nombre.';
    else if (others.has(lower(row.to))) row.problem = 'Ya hay otra iteración con ese nombre.';
  }
  const pending = rows.filter(r => r.changed), renames = [];
  while (pending.length) {
    const index = pending.findIndex(r => !pending.some(o => o !== r && lower(o.from) === lower(r.to)));
    if (index < 0) return { rows, renames: [], problem: 'Los nombres se intercambian entre iteraciones: renómbralas en dos pasos.' };
    renames.push(...pending.splice(index, 1));
  }
  return { rows, renames, problem: rows.find(r => r.problem)?.problem ?? '' };
}

// The next dates keep the length of the last iteration and the distance between
// the last two. Without dated iterations, two weeks from next Monday.
export function nextDates(iterations, today = new Date().toISOString().slice(0, 10)) {
  const list = dated(iterations), last = list.at(-1), previous = list.at(-2);
  if (!last) {
    const start = addDays(today, (8 - at(today).getUTCDay()) % 7 || 7);
    return { startDate: start, finishDate: addDays(start, 11) };
  }
  const start = day(last.attributes.startDate), finish = day(last.attributes.finishDate), length = Math.round((at(finish) - at(start)) / DAY);
  const cadence = previous ? Math.round((at(start) - at(day(previous.attributes.startDate))) / DAY) : 0;
  const startDate = addDays(start, cadence > length ? cadence : length + 1);
  return { startDate, finishDate: addDays(startDate, length) };
}

export function overlapping(iterations, startDate, finishDate) {
  return dated(iterations).find(i => day(i.attributes.startDate) <= finishDate && startDate <= day(i.attributes.finishDate)) ?? null;
}

export function datesProblem(startDate, finishDate) {
  if (!valid(startDate) || !valid(finishDate)) return 'Indica la fecha de inicio y la de fin.';
  if (finishDate < startDate) return 'La fecha de fin es anterior a la de inicio.';
  if ((at(finishDate) - at(startDate)) / DAY > 366) return 'Una iteración no puede durar más de un año.';
  return '';
}

// One counter per date range across projects, independent of team membership.
export const iterationRange = i => `${day(i.attributes?.startDate)}/${day(i.attributes?.finishDate)}`;
export function globalNumbers(sources) {
  const ranges = new Map();
  for (const source of sources) for (const i of source.projectIterations ?? source.iterations) {
    if (dated([i]).length && !ranges.has(iterationRange(i))) ranges.set(iterationRange(i), i);
  }
  const representatives = [...ranges].map(([range, i]) => ({ ...i, id: range }));
  representatives.sort((a,b)=>iterationRange(a).localeCompare(iterationRange(b)));
  const inferred = sequence(representatives).numbers, first = inferred.get(representatives[0]?.id) ?? 1;
  const numbers = new Map(representatives.map((i,index)=>[i.id,first+index]));
  return { numbers, forIterations: iterations => new Map(iterations.map(i => [i.id, numbers.get(iterationRange(i))])) };
}
