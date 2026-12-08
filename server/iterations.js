// New iterations of the team. Each project uses the shared global template and is
// created next to its last iteration (or in the template's folders); the calendar
// is then read again from Azure.
import { sprintName, nameProblem, datesProblem, overlapping, latestIteration, renamePlan, relativePath, folderOf, leafOf, placeName, globalNumbers, calendarTemplate } from '../dist/sprint-name.js';
import { sourcesOf } from './multi-project.js';
import { refreshSection } from './refresh.js';
import { projectDateProposals } from '../dist/iteration-dates.js';

const day = value => String(value ?? '').slice(0, 10);
const sameDates = (iteration, startDate, finishDate) => day(iteration.attributes?.startDate) === startDate && day(iteration.attributes?.finishDate) === finishDate;
const cleanTemplate = value => {
  const template = typeof value === 'string' ? calendarTemplate(value.trim()) : '';
  return template.length <= 255 ? template : '';
};

// Legacy clients may send a map, but conflicting project criteria are rejected.
export function templatesFor(workspace, input) {
  const values = [...new Set(Object.values(input?.templates ?? {}).map(cleanTemplate).filter(Boolean))];
  if (values.length > 1) throw new Error('Usa un único patrón global para todos los proyectos.');
  const template = cleanTemplate(input?.template) || values[0];
  return template ? Object.fromEntries(sourcesOf(workspace).map(source => [source.id, template])) : {};
}

export function iterationPlan(workspace, input) {
  if (!workspace) throw new Error('Importa un equipo primero.');
  const projectSources = sourcesOf(workspace);
  const templates = templatesFor(workspace, input), { startDate, finishDate } = input ?? {};
  if (projectSources.some(source => !templates[source.id])) throw new Error('Escribe el nombre de la iteración.');
  const problem = datesProblem(startDate, finishDate);
  if (problem) throw new Error(problem);
  // A shared iteration with the same dates is joined, as when another project already has it.
  const taken = overlapping(workspace.iterations.filter(i => !sameDates(i, startDate, finishDate)), startDate, finishDate);
  if (taken) throw new Error(`Las fechas se solapan con «${taken.name}».`);
  const { numbers } = globalNumbers(projectSources);
  const number = numbers.get(`${startDate}/${finishDate}`) ?? Math.max(0, ...numbers.values()) + 1;
  const sources = projectSources.map(source => {
    // The shared calendar matches by dates, even when teams use different names.
    const existing = source.iterations.find(i => sameDates(i, startDate, finishDate));
    if (existing) return { source, name: existing.name, exists: true, parentPath: folderOf(relativePath(existing.path)) };
    const template = templates[source.id], last = latestIteration(source.iterations);
    const name = sprintName(template, { startDate, finishDate, number });
    const invalid = nameProblem(name);
    if (invalid) throw new Error(invalid);
    // "" is the root of the project; without iterations, the team's backlog iteration.
    const path = placeName(template, name, last ? folderOf(relativePath(last.path)) : relativePath(source.settings?.backlogIteration?.path));
    const samePath = i => relativePath(i.path).toLowerCase() === path.toLowerCase();
    const node = source.iterations.find(samePath) ?? source.projectIterations?.find(samePath);
    if (node && !sameDates(node, startDate, finishDate)) throw new Error(`«${path}» ya existe en ${source.config.project} con otras fechas.`);
    const clash = overlapping(source.iterations, startDate, finishDate);
    if (clash) throw new Error(`Las fechas se solapan con «${clash.name}» de ${source.config.project}.`);
    return { source, name: leafOf(path), exists: false, parentPath: folderOf(path) };
  });
  return { templates, startDate, finishDate, sources };
}

export async function createIteration(workspace, plan, azure, rules, report = () => {}) {
  const { startDate, finishDate } = plan, missing = plan.sources.filter(entry => !entry.exists);
  if (!missing.length) return workspace;
  let failure;
  for (const [index, { source, name, parentPath }] of missing.entries()) {
    report({ phase: 'iterations', message: `${source.config.project} (${index + 1}/${missing.length}) · Creando «${name}»…` });
    try {
      await azure.open(source.config);
      await azure.createIteration(source.config, { parentPath, name, startDate, finishDate });
    } catch (error) {
      failure = new Error(`${source.config.project}: ${error.message}`, { cause: error });
      break;
    }
  }
  let next;
  try { next = await refreshSection(workspace, 'iterations', azure, rules, report); }
  catch (error) {
    if (failure) failure.message += ` Tampoco se pudo actualizar el calendario: ${error.message}`;
    throw failure ?? error;
  }
  const unconfirmed = sourcesOf(next).filter(source => !source.iterations.some(i => sameDates(i, startDate, finishDate)));
  if (unconfirmed.length) {
    const error = failure ?? new Error(`Azure DevOps todavía no lista la iteración en ${unconfirmed.map(s => s.config.project).join(', ')}. Actualiza las iteraciones en unos segundos.`);
    error.workspace = next;
    throw error;
  }
  return next;
}

// The example data: the iteration is added to the local copy only.
export function addDemoIteration(workspace, plan) {
  const { source, name, parentPath, exists } = plan.sources[0];
  if (exists) return workspace.iterations.find(i => sameDates(i, plan.startDate, plan.finishDate));
  const id = `sprint-${Date.now().toString(36)}`;
  const iteration = { id, name, path: [source.config.project, parentPath, name].filter(Boolean).join('\\'), attributes: { startDate: `${plan.startDate}T00:00:00Z`, finishDate: `${plan.finishDate}T00:00:00Z`, timeFrame: 2 } };
  workspace.iterations = [...workspace.iterations, iteration].sort((a, b) => day(a.attributes?.startDate).localeCompare(day(b.attributes?.startDate)));
  workspace.capacities = { ...workspace.capacities, [id]: { daysOff: [], teamMembers: [] } };
  return iteration;
}

// Every dated project iteration uses the global template and range counter.
// Identifiers, work items and original dates stay attached to the iteration.
function renameSources(workspace, scope) {
  if (!workspace) throw new Error('Importa un equipo primero.');
  if (Object.keys(workspace.drafts ?? {}).length || Object.keys(workspace.capacityDrafts ?? {}).length || workspace.pendingComments?.length) throw new Error('Sincroniza o descarta los cambios pendientes antes de renombrar iteraciones.');
  const sources = sourcesOf(workspace), kind = scope?.kind ?? 'global';
  if (!['global', 'project', 'team', 'iteration'].includes(kind)) throw new Error('Elige un alcance válido.');
  const selected = kind === 'global' ? sources : sources.filter(source => source.config.project === scope.project);
  if (!selected.length) throw new Error('No se encontró el proyecto seleccionado.');
  if (workspace.mode === 'azure' && selected.some(s => !s.projectIterations)) throw new Error('Actualiza las iteraciones para revisar el histórico completo antes de renombrar.');
  return selected;
}

export async function planIterationRenames(workspace, input, azure) {
  const [source] = renameSources(workspace, input.scope);
  let teamIds;
  if (input.scope?.kind === 'team') {
    if (workspace.mode === 'azure') {
      await azure.open(source.config);
      teamIds = await azure.teamIterationIds(source.config);
    } else teamIds = new Set(source.iterations.map(i => i.id));
  }
  return iterationRenames(workspace, input, undefined, teamIds);
}

export function iterationRenames(workspace, input, today, teamIds) {
  const targets = renameSources(workspace, input.scope), scope = input.scope;
  const templates = templatesFor(workspace, input);
  const numbering = globalNumbers(sourcesOf(workspace));
  const sources = targets.filter(source => templates[source.id]).map(source => {
    const iterations = source.projectIterations ?? source.iterations;
    let ids;
    if (scope?.kind === 'iteration') {
      if (!iterations.some(i => i.id === scope.iterationId)) throw new Error('No se encontró la iteración seleccionada.');
      ids = new Set([scope.iterationId]);
    } else if (scope?.kind === 'team') {
      if (!teamIds) throw new Error('Comprueba qué iteraciones usa el equipo antes de renombrar.');
      ids = teamIds;
    }
    const { rows, renames, problem } = renamePlan(iterations, templates[source.id], today, numbering.forIterations(iterations), ids);
    if (problem) throw new Error(`${source.config.project}: ${problem}`);
    if (scope?.kind === 'iteration' && rows[0]?.kind === 'other') throw new Error('La iteración necesita fechas válidas para proponer un nombre.');
    return { source, renames };
  });
  if (!sources.some(s => s.renames.length)) throw new Error('Las iteraciones ya siguen el criterio.');
  return { templates, sources };
}

// Other teams of each project that use the iterations to rename: the change reaches them too.
export async function sharedIterations(plan, azure, report = () => {}) {
  const shared = {};
  for (const { source, renames } of plan.sources) {
    if (!renames.length) continue;
    report({ phase: 'iterations', message: `${source.config.project} · Buscando otros equipos que usan estas iteraciones…` });
    await azure.open(source.config);
    const teams = {};
    for (let offset = 0; offset < renames.length; offset += 500) Object.assign(teams, await azure.iterationTeams(source.config, renames.slice(offset, offset + 500).map(r => r.id)));
    shared[source.id] = Object.fromEntries(Object.entries(teams).filter(([, names]) => names.length));
  }
  return shared;
}

// The new paths in the local copy: the project's iterations and, where they point
// at them, the work items and the team's default iteration.
export function renameLocally(workspace, done) {
  for (const { source, rename } of done) {
    const target = sourcesOf(workspace).find(s => s.id === source.id);
    const copies = [...(target?.iterations ?? []), ...(target?.projectIterations ?? [])].filter(i => i.id === rename.id);
    if (!copies.length) continue;
    const before = copies[0].path, after = [before.split('\\')[0], rename.to].join('\\');
    for (const iteration of copies) Object.assign(iteration, { path: after, name: leafOf(rename.to) });
    for (const item of workspace.items ?? []) if (item.iterationPath === before) item.iterationPath = after;
    for (const settings of [workspace.settings, ...(workspace.sources ?? []).map(s => s.settings)]) if (settings?.defaultIteration?.path === before) settings.defaultIteration = { ...settings.defaultIteration, path: after, name: leafOf(rename.to) };
  }
  return workspace;
}

// One iteration at a time, in the plan's order. If one fails, what was already
// renamed is kept in the local copy and the error says where it stopped: applying
// it again continues with the rest.
export async function renameIterations(workspace, plan, azure, rules, report = () => {}) {
  const done = [], total = plan.sources.reduce((sum, s) => sum + s.renames.length, 0);
  let failure = null, attempted = false;
  try {
    for (const { source, renames } of plan.sources) {
      const byId = new Map((source.projectIterations ?? source.iterations).map(i => [i.id, i]));
      for (const rename of renames) {
        report({ phase: 'iterations', message: `${source.config.project} (${done.length + 1}/${total}) · «${rename.from}» → «${rename.to}»…` });
        const { startDate, finishDate } = byId.get(rename.id).attributes;
        await azure.open(source.config);
        attempted = true;
        await azure.renameIteration(source.config, { id: rename.id, path: rename.from, parentPath: folderOf(rename.to), name: leafOf(rename.to), dates: { startDate, finishDate } });
        done.push({ source, rename });
      }
    }
  } catch (error) { failure = error; }
  let next = renameLocally(structuredClone(workspace), done);
  if (attempted) {
    try { next = await refreshSection(next, 'iterations', azure, rules, report); }
    catch (error) { failure ??= Object.assign(new Error(`Las iteraciones se han renombrado, pero no se pudieron leer de nuevo: ${error.message} Actualiza las iteraciones.`), { status: error.status }); }
  }
  if (failure && done.length < total) failure.message = `Se renombraron ${done.length} de ${total}. ${failure.message} Vuelve a aplicar el criterio para terminar.`;
  return { workspace: next, done: done.length, failure };
}

export function iterationDateRecoveryPlan(workspace, input) {
  if (workspace?.mode !== 'azure') throw new Error('Importa un equipo de Azure DevOps primero.');
  const projectScope = input.scope === 'project';
  const sources = sourcesOf(workspace), source = renameSources(workspace, { kind: 'project', project: input.project })[0];
  const iterations = projectScope ? source.projectIterations : source.projectIterations.filter(i => i.id === input.iterationId);
  if (!iterations.length) throw new Error('No se encontró la iteración en el histórico.');
  const template = templatesFor(workspace, input)[source.id];
  if (!template) throw new Error('Escribe el patrón de nombres.');
  const proposals = projectDateProposals(source, sources, template), changes = [];
  for (const iteration of iterations) {
    const proposal = proposals.get(iteration.id);
    if (proposal?.status === 'proposed') changes.push({ iteration, proposal });
    else if (!projectScope) throw new Error(proposal?.explanation ?? 'La iteración ya tiene fechas válidas.');
  }
  if (!changes.length) throw new Error('No hay propuestas de fechas que se puedan aplicar en este proyecto.');
  return { source, changes };
}

export async function restoreIterationDates(workspace, plan, azure, rules, report = () => {}) {
  const { source, changes } = plan;
  await azure.open(source.config);
  const next = structuredClone(workspace), target = next.sources?.find(item => item.id === source.id) ?? next;
  const copies = [...target.iterations, ...target.projectIterations], failures = [];
  let count = 0;
  for (const [index, { iteration, proposal }] of changes.entries()) {
    report({ phase:'iterations', message:`Guardando fechas de «${iteration.path}» (${index + 1}/${changes.length})…` });
    try {
      const attributes = await azure.applyIterationDates(source.config, {
        id: iteration.id, path: relativePath(iteration.path), startDate: proposal.startDate, finishDate: proposal.finishDate,
      });
      for (const copy of copies) {
        if (copy.id === iteration.id) copy.attributes = { ...copy.attributes, ...attributes };
      }
      count++;
    } catch (error) {
      failures.push({ path:iteration.path, message:error.message });
    }
  }
  try { return { workspace:await refreshSection(next, 'iterations', azure, rules, report), count, failures }; }
  catch (error) { return { workspace:next, count, failures, warning:`No se pudo actualizar el histórico. ${error.message}` }; }
}
