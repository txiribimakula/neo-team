// Date proposals are read-only. No existing attribute is changed here.
import { addDays, sprintName, relativePath, datesProblem, NAME_TOKEN, usesWeekYear, isoWeek, isoWeekYear } from './sprint-name.js';
const DAY = 86400000;
const day = value => String(value ?? '').slice(0, 10);
const valid = value => !datesProblem(value, value);
const instant = value => Date.parse(`${value}T00:00:00Z`);
const distance = (a, b) => Math.round((instant(b) - instant(a)) / DAY);
const normalize = value => String(value ?? '').split('\\').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\\');
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalizeNumbers = value => value.toLowerCase().replace(/\d+/g, digits => digits.replace(/^0+(?=\d)/, ''));
function nameReader(template) {
  template = normalize(template);
  const tokens = []; let pattern = '', end = 0;
  for (const match of template.matchAll(NAME_TOKEN)) {
    const [, prefix, suffix, separator, token, sign, offset] = match;
    pattern += escapeRegex(template.slice(end, match.index));
    if (separator !== undefined) {
      const before = escapeRegex(prefix).replace(/^ /, ' ?');
      const after = escapeRegex(suffix).replace(/ $/, ' ?');
      const between = escapeRegex(`${suffix}${separator}${prefix}`.replace(/ +/g, ' '));
      pattern += `${before}(\\d{1,2})(?:${between}\\d{1,2})*${after}`;
      tokens.push({ kind: 'semana', offset: 0, repeated: true });
    } else {
      pattern += '(\\d+)';
      tokens.push({ kind: token.toLowerCase(), offset: (sign === '-' ? -1 : 1) * Number(offset ?? 0) });
    }
    end = match.index + match[0].length;
  }
  const regex = new RegExp(`^${pattern + escapeRegex(template.slice(end))}$`, 'i');
  return iteration => {
    const name = normalize(template.includes('\\') ? relativePath(iteration.path) : iteration.name);
    const match = name.match(regex);
    if (!match) return null;
    const values = tokens.map((t, i) => ({ ...t, value: Number(match[i + 1]) }));
    if (values.some(t=>!Number.isSafeInteger(t.value))) return null;
    const counters = values.filter(t => t.kind === 'n').map(t => t.value - t.offset);
    if (new Set(counters).size > 1) return null;
    const comparableName = normalizeNumbers(name);
    return { values, counter: counters[0], matches: (startDate, finishDate) => normalizeNumbers(sprintName(template, { startDate, finishDate, number: counters[0] })) === comparableName };
  };
}
const fullDates = i => valid(day(i.attributes?.startDate)) && valid(day(i.attributes?.finishDate)) && !datesProblem(day(i.attributes.startDate), day(i.attributes.finishDate));
const projectCalendar = source => source.projectIterations ?? source.iterations;

export function projectDateProposals(source, sources, template) {
  const iterations = projectCalendar(source);
  const hasReferences = iterations.some(i => fullDates(i) && !i.hasChildren && !iterations.some(child => child !== i && child.path?.startsWith(`${i.path}\\`)));
  return inferIterationDates(iterations, template, hasReferences ? iterations : sources.flatMap(projectCalendar));
}

function namedWeekRange(parsed, year, existingStart, existingFinish) {
  const starts = parsed.values.filter(token => token.kind === 'semana');
  const ends = parsed.values.filter(token => token.kind === 'semanafin');
  const relativeWeekCount = Math.max(...starts.map(token => token.offset)) + 1;
  const variableLength = ends.length || starts.some(token => token.repeated);
  if (!starts.length || (!variableLength && (starts.length < 2 || relativeWeekCount < 1))) return undefined;
  const firstLength = variableLength ? 1 : relativeWeekCount, lastLength = variableLength ? 53 : relativeWeekCount;
  const january4 = `${String(year).padStart(4, '0')}-01-04`;
  const firstMonday = addDays(january4, -((new Date(instant(january4)).getUTCDay() + 6) % 7));
  const weekMatches = (date, { offset, value }) => isoWeek(addDays(date, offset * 7)) === value;
  for (let monday = firstMonday; isoWeekYear(monday) === year; monday = addDays(monday, 7)) {
    if (!starts.every(token => weekMatches(monday, token))) continue;
    const startDate = existingStart || monday;
    for (let weeks = firstLength; weeks <= lastLength; weeks++) {
      const offset = (weeks - 1) * 7 + 4;
      if (instant(monday) + offset * DAY > instant('9999-12-31')) break;
      const friday = addDays(monday, offset), finishDate = existingFinish || friday;
      if (ends.every(token => weekMatches(friday, token)) && !datesProblem(startDate, finishDate) && parsed.matches(startDate, finishDate)) {
        return { startDate, finishDate, duration:distance(startDate, finishDate) };
      }
    }
  }
  return null;
}

export function inferIterationDates(iterations, template, references = iterations) {
  const read = nameReader(template), weekYear = usesWeekYear(template);
  const anchors = references.filter(fullDates).filter(i=>!i.hasChildren && !references.some(child=>child!==i && child.path?.startsWith(`${i.path}\\`)));
  const durations = [...new Set(anchors.map(i => distance(day(i.attributes.startDate), day(i.attributes.finishDate))))];
  const weekdays = [...new Set(anchors.map(i => new Date(instant(day(i.attributes.startDate))).getUTCDay()))];
  const counterAnchors = anchors.map(i => ({ i, parsed: read(i) })).filter(a => a.parsed?.counter !== undefined && a.parsed.matches(day(a.i.attributes.startDate), day(a.i.attributes.finishDate)));
  const first = counterAnchors[0], cadences = new Set();
  for (const anchor of counterAnchors.slice(1)) {
    const count = anchor.parsed.counter - first.parsed.counter;
    const days = distance(day(first.i.attributes.startDate), day(anchor.i.attributes.startDate));
    if (count) cadences.add(days / count);
    else if (days) cadences.add(NaN);
  }
  const cadence = cadences.size === 1 ? [...cadences][0] : null;
  const result = new Map();
  const project = i => String(i.path ?? '').split('\\')[0].toLowerCase();
  const propose = (iteration, { startDate, finishDate, duration }, basis) => {
    const clash = anchors.find(a => project(a) === project(iteration) && day(a.attributes.startDate) <= finishDate && startDate <= day(a.attributes.finishDate));
    result.set(iteration.id, {
      status:clash ? 'conflict' : 'proposed', startDate, finishDate,
      explanation:`${basis} Duración: ${duration + 1} días naturales. ${clash ? `Se solapa con «${clash.name}»; revisa el conflicto.` : 'Revisa la propuesta antes de asignar fechas.'}`,
    });
  };
  for (const i of iterations.filter(i => !fullDates(i))) {
    const existingStart = day(i.attributes?.startDate), existingFinish = day(i.attributes?.finishDate);
    const fail = reason => result.set(i.id, { status: 'ambiguous', explanation: reason });
    if (i.hasChildren || iterations.some(child => child !== i && child.path?.startsWith(`${i.path}\\`))) { fail('Es una carpeta con subiteraciones; no se le asignan fechas automáticamente.'); continue; }
    if ((existingStart && !valid(existingStart)) || (existingFinish && !valid(existingFinish)) || (existingStart && existingFinish)) { fail('Hay fechas existentes incoherentes. Revísalas por separado; esta propuesta no las sustituye.'); continue; }
    const parsed = read(i);
    if (!parsed || !parsed.values.length) { fail('El nombre no permite deducir fechas con el patrón global. Debe incluir año y semanas, una fecha o un contador con referencias fechadas.'); continue; }
    const years = [...new Set(parsed.values.filter(t => t.kind.startsWith('a')).map(t => t.value - t.offset))];
    if (years.length > 1) { fail('Los años del nombre no son coherentes con el patrón global.'); continue; }
    if (years.length && (years[0] < 1 || years[0] > 9998)) { fail('El año del nombre no es válido.'); continue; }
    const namedRange = weekYear && years.length ? namedWeekRange(parsed, years[0], existingStart, existingFinish) : undefined;
    if (namedRange) {
      propose(i, namedRange, 'Año y semanas ISO del nombre. Para las fechas que faltan se usa el lunes de la primera semana y el viernes de la última.');
      continue;
    }
    if (namedRange === null) {
      fail('El rango de semanas ISO del nombre no permite obtener un tramo compatible con las fechas existentes.');
      continue;
    }
    if (!durations.length) { fail('Faltan iteraciones fechadas de referencia para deducir la duración y los días del tramo.'); continue; }
    let starts = [], basis = '';
    if (parsed.counter !== undefined && Number.isInteger(cadence) && cadence > 0) {
      const offset = (parsed.counter - first.parsed.counter) * cadence;
      const timestamp = instant(day(first.i.attributes.startDate)) + offset * DAY;
      if (!Number.isFinite(timestamp) || timestamp < instant('0001-01-01') || timestamp > instant('9999-12-31')) { fail('El contador produciría fechas fuera del calendario admitido; revisa el nombre.'); continue; }
      starts = [addDays(day(first.i.attributes.startDate), offset)];
      basis = `Contador ${parsed.counter}, cadencia de ${cadence} días y referencia «${first.i.name}» (${day(first.i.attributes.startDate)}).`;
    } else {
      let begin, end;
      if (years.length) {
        begin = `${String(years[0]).padStart(4, '0')}-01-01`; end = `${String(years[0]).padStart(4, '0')}-12-31`;
        if (weekYear && years[0] > 1) begin = addDays(begin, -3);
        if (weekYear) end = addDays(end, 3);
      } else if (anchors.length > 1 && parsed.values.some(t => t.kind.startsWith('semana') || t.kind === 'mes' || t.kind.startsWith('d'))) {
        const dates = anchors.map(a => day(a.attributes.startDate)).sort();
        begin = dates[0]; end = dates.at(-1);
        basis = 'Año deducido entre referencias fechadas; fuera de ese intervalo el nombre sería ambiguo.';
      } else { fail('Falta un año o una cadencia de contador inequívoca. Añade {año} al patrón o aporta referencias fechadas.'); continue; }
      const exactDay = parsed.values.some(t => t.kind.startsWith('d'));
      if (!exactDay && weekdays.length !== 1) { fail('Las referencias empiezan en distintos días de la semana; no hay un inicio único para este nombre.'); continue; }
      for (let date = begin; date <= end; date = addDays(date, 1)) {
        if (exactDay || new Date(instant(date)).getUTCDay() === weekdays[0]) starts.push(date);
        if (date === end) break;
      }
      basis ||= 'Año y calendario del nombre, con el día de inicio y la duración de las referencias fechadas.';
    }
    const candidates = [];
    for (const start of starts) {
      if (existingStart && start !== existingStart) continue;
      for (const duration of durations) {
        if (instant(start) + duration * DAY > instant('9999-12-31')) continue;
        const finish = addDays(start, duration);
        if ((!existingFinish || finish === existingFinish) && parsed.matches(start, finish)) candidates.push({ startDate: start, finishDate: finish, duration });
      }
      if (candidates.length > 1) break;
    }
    if (!candidates.length) { fail('El nombre, las fechas existentes y las referencias no permiten obtener un tramo compatible.'); continue; }
    if (candidates.length > 1) {
      fail(candidates.some(candidate => candidate.duration !== candidates[0].duration)
        ? 'Las duraciones distintas de las referencias permiten varios tramos para este nombre.'
        : 'Hay varios tramos posibles para este nombre. Añade el año o una referencia que permita distinguirlos.');
      continue;
    }
    propose(i, candidates[0], basis);
  }
  for (const i of iterations) {
    const proposed = result.get(i.id);
    if (!proposed?.startDate) continue;
    const duplicate = iterations.find(other => {
      const dates = result.get(other.id);
      return other !== i && dates?.startDate && project(other) === project(i) && dates.startDate <= proposed.finishDate && proposed.startDate <= dates.finishDate;
    });
    if (duplicate) {
      proposed.status = 'conflict';
      proposed.explanation += ` Se solapa también con la propuesta de «${duplicate.name}».`;
    }
  }
  return result;
}
