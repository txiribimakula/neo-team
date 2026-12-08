import { relativePath } from '../dist/sprint-name.js';
import { sourcesOf } from './multi-project.js';
import { refreshSection } from './refresh.js';

export async function reviewIterationDeletion(workspace, input, azure, report = () => {}) {
  if (workspace?.mode !== 'azure') throw new Error('Importa un equipo de Azure DevOps primero.');
  if (Object.keys(workspace.drafts ?? {}).length || Object.keys(workspace.capacityDrafts ?? {}).length || workspace.pendingComments?.length) {
    throw new Error('Sincroniza o descarta los cambios pendientes antes de borrar iteraciones.');
  }
  const source = sourcesOf(workspace).find(s => s.config.project === input.project);
  if (!source?.projectIterations) throw new Error('Actualiza el histórico de iteraciones del proyecto.');
  const tree = source.projectIterations, byId = new Map(tree.map(i => [i.id, i]));
  const iteration = byId.get(input.iterationId);
  if (!iteration || !relativePath(iteration.path) || iteration.hasChildren || tree.some(i => i.path.toLowerCase().startsWith(`${iteration.path.toLowerCase()}\\`))) {
    throw new Error('Solo se pueden borrar iteraciones existentes sin subiteraciones.');
  }
  const teamPaths = [source.settings?.backlogIteration?.path, source.settings?.defaultIteration?.path].filter(Boolean).map(path => path.toLowerCase());
  if (teamPaths.includes(iteration.path.toLowerCase())) throw new Error('Cambia primero la iteración predeterminada o del backlog del equipo en Azure DevOps.');
  const destination = input.destinationId === '' ? { id: null, path: source.config.project } : byId.get(input.destinationId);
  if (!destination || destination.id === iteration.id) throw new Error('Elige como destino una ruta distinta de la que vas a borrar.');

  report({ phase: 'iterations', message: `Comprobando equipos e ítems de «${iteration.path}»…` });
  await azure.open(source.config);
  const { shared, unreadable = 0 } = await azure.iterationTeams(source.config, [iteration.id], { includeCurrent: true });
  const items = await azure.iterationWorkItems(source.config, iteration.path);
  return { source, destination, iteration, teams: shared[iteration.id] ?? [], items, unreadable };
}

function applyDeletedIteration(workspace, source, destination, iteration) {
  const next = structuredClone(workspace);
  const target = next.sources?.find(s => s.id === source.id) ?? next;
  const joint = id => next.sources && next.iterations.find(i => i.sourceIterations?.[source.id] === id);
  const before = new Set([iteration.path, joint(iteration.id)?.path].filter(Boolean).map(path => path.toLowerCase()));
  const after = next.sources && destination.path === source.settings?.backlogIteration?.path
    ? next.settings.backlogIteration.path : joint(destination.id)?.path ?? destination.path;
  next.items = (next.items ?? []).map(item => {
    if (next.sources && item.sourceId !== source.id) return item;
    return before.has(item.iterationPath?.toLowerCase()) ? { ...item, iterationPath: after } : item;
  });
  target.projectIterations = target.projectIterations.filter(i => i.id !== iteration.id);
  target.iterations = target.iterations.filter(i => i.id !== iteration.id);
  delete target.capacities?.[iteration.id];
  if (next.sources) {
    next.iterations = next.iterations.filter(joint => {
      if (joint.sourceIterations?.[source.id] !== iteration.id) return true;
      delete joint.sourceIterations[source.id];
      if (Object.keys(joint.sourceIterations).length) return true;
      delete next.capacities?.[joint.id];
      return false;
    });
  }
  return next;
}

export async function deleteIteration(workspace, plan, azure, rules, report = () => {}) {
  const { source, destination, iteration } = plan;
  await azure.open(source.config);
  report({ phase: 'iterations', message: `Borrando «${iteration.path}»…` });
  await azure.deleteIteration(source.config, { id: iteration.id, path: relativePath(iteration.path), destinationId: destination.id, destinationPath: relativePath(destination.path) });
  const next = applyDeletedIteration(workspace, source, destination, iteration);
  try { return { workspace: await refreshSection(next, 'iterations', azure, rules, report) }; }
  catch (error) { return { workspace: next, warning: `Se borró la iteración, pero no se pudo actualizar el histórico. ${error.message}` }; }
}
