import { createBrowserAuthenticator } from './browser-auth.js';
import { createCachedTokenProvider } from './token-cache.js';
import { activityLine, seconds } from './activity.js';
import open from 'open';
import { logger } from '@azure-devops/mcp/dist/logger.js';
// Local extension of Microsoft's pinned MCP tool implementations. No Azure calls
// are made by the HTTP application: all data access goes through this MCP server.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { securityReader } from './security-reader.js';
import { changeType, readSide } from './pr-content.js';
import { WebApi, getBearerHandler } from 'azure-devops-node-api';
import { z } from 'zod';
import { createAuthenticator } from '@azure-devops/mcp/dist/auth.js';
import { getOrgTenant } from '@azure-devops/mcp/dist/org-tenants.js';
import { configureCoreTools } from '@azure-devops/mcp/dist/tools/core.js';
import { configureWorkTools } from '@azure-devops/mcp/dist/tools/work.js';
import { configureWorkItemTools } from '@azure-devops/mcp/dist/tools/work-items.js';
import { wrapExternalToolResponse } from '@azure-devops/mcp/dist/shared/content-safety.js';
import { readIterationTree, iterationSegments as segmentsOf, renameDatedIteration, applyMissingIterationDates } from './iteration-tree.js';
import { datesProblem } from '../dist/sprint-name.js';
import { configurePipelineTools } from './mcp-pipelines.js';
import { workflowTransitions } from './work-item-workflow.js';

const [organization, authentication = 'interactive', tenant] = process.argv.slice(2);
if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,99}$/.test(organization ?? '')) throw new Error('Organización inválida');
if (!['interactive', 'azcli'].includes(authentication)) throw new Error('Autenticación inválida');
// The local app shows these steps while a query waits. Messages are fixed texts:
// never the raw authentication logs, which include sign-in URLs.
const emit = (kind, message) => process.stderr.write(activityLine(kind, message));
const authSteps = [
  ['Attempting silent token acquisition', 'Intentando reutilizar la sesión de Microsoft guardada…'],
  ['Silent token acquisition failed', 'No se pudo reutilizar la sesión guardada.'],
  ['No cached account available', 'No hay una sesión de Microsoft en este proceso: hace falta iniciar sesión.'],
  ['Starting interactive token acquisition without broker', 'Abriendo el inicio de sesión de Microsoft en el navegador…'],
  ['Starting interactive token acquisition', 'Esperando el inicio de sesión con la ventana de cuentas del sistema. Puede aparecer detrás de otras ventanas.'],
  ['Opening browser for authentication', 'Se ha abierto el navegador para iniciar sesión con Microsoft. Complétalo para continuar.'],
  ['Interactive token acquisition failed', 'El inicio de sesión con la ventana del sistema no se completó; se intentará con el navegador.'],
];
const debug = logger.debug.bind(logger);
logger.debug = (message, ...rest) => {
  const step = typeof message === 'string' && authSteps.find(([text]) => message.includes(text));
  if (step) emit('auth', step[1]);
  return debug(message, ...rest);
};
let useBrowser = false, waiting;
// Batch reads omit deleted or inaccessible items instead of failing the whole
// batch: one missing task must not hide the rest of a review or an import.
const OMIT_MISSING = 2; // WorkItemErrorPolicy.Omit
const tokenProvider = createCachedTokenProvider(async options => {
  if (options.interactive === true) useBrowser = true;
  if (!tenant) emit('auth', 'Buscando el directorio de Microsoft de la organización…');
  const organizationTenant = tenant || await getOrgTenant(organization);
  if (useBrowser) return createBrowserAuthenticator(organizationTenant, undefined, async url => { emit('auth', 'Se ha abierto el navegador para elegir la cuenta de Microsoft. Complétalo para continuar.'); await open(url); });
  if (authentication === 'azcli') emit('auth', 'Usando la sesión de Azure CLI…');
  return createAuthenticator(authentication, organizationTenant);
}, Date.now, event => {
  clearInterval(waiting);
  if (event.type === 'authenticating') {
    const started = Date.now();
    emit('auth', 'Obteniendo un token de acceso de Azure DevOps…');
    waiting = setInterval(() => emit('auth', `Sigue esperando el inicio de sesión de Microsoft (${Math.round((Date.now() - started) / 1000)} s). Comprueba si hay una ventana de Microsoft abierta.`), 10000);
    waiting.unref();
  } else emit('auth', event.type === 'authenticated' ? `Token de acceso obtenido en ${seconds(event.ms)}.` : `No se pudo obtener el token de acceso tras ${seconds(event.ms)}.`);
});
const connectionProvider = async () => {
  const handler = getBearerHandler(await tokenProvider());
  const prepare = handler.prepareRequest.bind(handler);
  handler.prepareRequest = options => { emit('http', `Petición a Azure DevOps: ${options.method || 'GET'} ${String(options.path || '').split('?')[0]}`); return prepare(options); };
  return new WebApi(`https://dev.azure.com/${organization}`, handler);
};
const server = new McpServer({ name: 'Neo Team · Azure DevOps MCP', version: '0.1.0' });
// Keep the official untrusted-content boundary on every registered tool.
const originalTool = server.tool.bind(server);
server.tool = (...args) => {
  const callback = args.pop();
  return originalTool(...args, async (...input) => wrapExternalToolResponse(await callback(...input), 'Azure DevOps'));
};
configureCoreTools(server, tokenProvider, connectionProvider, () => 'NeoTeam/0.1.0');
configureWorkTools(server, tokenProvider, connectionProvider);
// Microsoft writes its tools for zod 3. With zod 4 its only date, asOf, cannot be described
// to the client; Neo Team does not use it, so that tool goes without it.
const withoutDates = { server: server.server, tool: (name, description, { asOf, ...shape }, ...rest) => server.tool(name, description, shape, ...rest) };
configureWorkItemTools(withoutDates, tokenProvider, connectionProvider, () => 'NeoTeam/0.1.0');
configurePipelineTools(server, connectionProvider);

server.tool('neo_security_login', 'Explicitly open Microsoft account selection in the browser for this MCP session.', {}, async () => {
  await tokenProvider({ forceRefresh: true, interactive: true });
  return { content: [{ type: 'text', text: JSON.stringify({ authenticated: true, method: 'browser' }) }] };
});
const readSecurity = securityReader(organization, tokenProvider);
server.tool('neo_security_read', 'Read project groups, memberships, ACLs and resource roles. Does not change permissions.', {
  action: z.enum(['catalog', 'identity', 'acl', 'resources', 'roles', 'feedPermissions', 'feedViews', 'namespaces']),
  project: z.string().min(1).max(200).optional(), descriptor: z.string().max(2000).optional(),
  namespaceId: z.guid().optional(), descriptors: z.array(z.string().max(2000)).max(20).optional(),
  kind: z.string().max(40).optional(), resourceId: z.string().max(200).optional(),
}, async args => {
  try { return { content: [{ type: 'text', text: JSON.stringify(await readSecurity(args)) }] }; }
  catch (error) {
    if (!['AZURE_SECURITY_SOURCE_DENIED', 'AZURE_AUTHENTICATION_REQUIRED', 'AZURE_SECURITY_ERROR'].includes(error.code)) throw error;
    return { content: [{ type: 'text', text: JSON.stringify({ securityError: { code: error.code, message: error.message, diagnostics: error.diagnostics } }) }] };
  }
});

server.tool('neo_work_item_types', 'List project work item types before selecting open workflow states.', {
  project: z.string().min(1),
}, async ({project}) => {
  const api=await (await connectionProvider()).getWorkItemTrackingApi();
  // The estimate fields each type really has, with the names Azure shows for them.
  const estimates=['Microsoft.VSTS.Scheduling.OriginalEstimate','Microsoft.VSTS.Scheduling.RemainingWork'];
  return {content:[{type:'text',text:JSON.stringify((await api.getWorkItemTypes(project)).filter(t=>!t.isDisabled).map(t=>({name:t.name,...(Array.isArray(t.fields) ? {fields:t.fields.filter(f=>estimates.includes(f.referenceName)).map(f=>({referenceName:f.referenceName,name:f.name}))} : {})})))}]};
});
server.tool('neo_work_items_batch', 'Read complete work item fields in batches of up to 200.', {
  project:z.string().min(1), ids:z.array(z.number().int().positive()).max(200),
}, async ({project,ids}) => {
  const api=await (await connectionProvider()).getWorkItemTrackingApi();
  const items=ids.length ? await api.getWorkItemsBatch({ids,errorPolicy:OMIT_MISSING,fields:['System.Title', 'System.WorkItemType', 'System.State', 'System.AssignedTo', 'System.IterationPath', 'System.AreaPath', 'System.Parent', 'System.Tags', 'Microsoft.VSTS.Common.Priority', 'Microsoft.VSTS.Scheduling.RemainingWork', 'Microsoft.VSTS.Scheduling.OriginalEstimate', 'Microsoft.VSTS.Scheduling.StoryPoints', 'Microsoft.VSTS.Scheduling.Effort', 'Microsoft.VSTS.Scheduling.Size']},project) : [];
  return {content:[{type:'text',text:JSON.stringify((items ?? []).filter(Boolean))}]};
});

server.tool('neo_work_item_states', 'Read workflow state categories for a work item type, including custom states.', {
  project: z.string().min(1), type: z.string().min(1),
}, async ({ project, type }) => {
  const api = await (await connectionProvider()).getWorkItemTrackingApi();
  return { content: [{ type: 'text', text: JSON.stringify(await api.getWorkItemTypeStates(project, type)) }] };
});

server.tool('neo_work_item_workflow', 'Read the states and transitions used to plan a work item state change.', {
  project: z.string().min(1), type: z.string().min(1),
}, async ({ project, type }) => {
  const connection = await connectionProvider();
  const api = await connection.getWorkItemTrackingApi();
  const [definition, states] = await Promise.all([api.getWorkItemType(project, type), api.getWorkItemTypeStates(project, type)]);
  let rules = [];
  if (definition.referenceName) {
    try {
      const core = await connection.getCoreApi();
      const processId = (await core.getProject(project, true)).capabilities?.processTemplate?.templateTypeId;
      if (processId) {
        const processes = await connection.getWorkItemTrackingProcessApi();
        rules = await processes.getProcessWorkItemTypeRules(processId, definition.referenceName);
      }
    } catch (error) {
      // Some accounts can read work items and their type but lack access to process rules.
      if (![401, 403, 404].includes(error.statusCode)) throw error;
    }
  }
  const initial = definition.transitions?.[''] ?? [];
  return { content: [{ type: 'text', text: JSON.stringify({
    states, transitions: workflowTransitions(states, definition.transitions, rules),
    initialState: initial.length === 1 ? initial[0].to : undefined,
  }) }] };
});

// Every field of a type with its data type, so maintenance can filter by any of them.
const FIELD_TYPES=['string','integer','dateTime','plainText','html','treePath','history','double','guid','boolean','identity','picklistString','picklistInteger','picklistDouble'];
server.tool('neo_work_item_type_fields', 'Read the fields of a work item type with their data types.', {
  project: z.string().min(1), type: z.string().min(1),
}, async ({ project, type }) => {
  const api = await (await connectionProvider()).getWorkItemTrackingApi();
  const [own, all] = await Promise.all([api.getWorkItemTypeFieldsWithReferences(project, type), api.getFields(project)]);
  const kinds = new Map((all ?? []).map(f => [f.referenceName, typeof f.type === 'number' ? FIELD_TYPES[f.type] : f.type]));
  return { content: [{ type: 'text', text: JSON.stringify((own ?? []).map(f => ({ referenceName: f.referenceName, name: f.name, type: kinds.get(f.referenceName) ?? 'string' }))) }] };
});

// The official 2.10.0 core tools list teams, but do not expose their complete
// membership. This read-only extension also includes team-wide holidays.
server.tool('neo_team_members', 'List every team member, including members without capacity or assigned work.', {
  project: z.string().min(1), team: z.string().min(1),
}, async ({ project, team }) => {
  const api = await (await connectionProvider()).getCoreApi();
  const members = [];
  for (let skip = 0; ; skip += 100) {
    const page = await api.getTeamMembersWithExtendedProperties(project, team, 100, skip);
    members.push(...page.map(({ identity, isTeamAdmin }) => ({ id: identity.id, displayName: identity.displayName, uniqueName: identity.uniqueName, isTeamAdmin })));
    if (page.length < 100) break;
  }
  return { content: [{ type: 'text', text: JSON.stringify(members) }] };
});
server.tool('neo_team_days_off', 'Read team-wide days off for an iteration.', {
  project: z.string().min(1), team: z.string().min(1), iterationId: z.string().min(1),
}, async ({ project, team, iterationId }) => {
  const api = await (await connectionProvider()).getWorkApi();
  const where = `proyecto «${project}», equipo «${team}», iteración ${iterationId}`;
  let daysOff;
  try { daysOff = await api.getTeamDaysOff({ project, team }, iterationId); }
  catch (error) { throw new Error(`${error.statusCode ? `HTTP ${error.statusCode}` : error.name || 'Error'} al leer los días libres (${where}): ${error.message}`); }
  // The REST client resolves a 404 as null instead of rejecting.
  if (!daysOff) throw new Error(`HTTP 404 al leer los días libres (${where}): Azure DevOps no encontró la iteración en ese equipo.`);
  return { content: [{ type: 'text', text: JSON.stringify(daysOff) }] };
});
// Capacity writes replace the complete value of one member, or the team-wide
// days off, so a stale partial patch cannot mix with what Azure already has.
const dayRange = z.object({ start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const asDates = ranges => ranges.map(({ start, end }) => ({ start: new Date(`${start}T00:00:00Z`), end: new Date(`${end}T00:00:00Z`) }));
server.tool('neo_team_capacity_write', 'Replace the activities and days off of one team member in an iteration.', {
  project: z.string().min(1), team: z.string().min(1), iterationId: z.string().min(1), teamMemberId: z.string().min(1),
  activities: z.array(z.object({ name: z.string().max(128), capacityPerDay: z.number().min(0).max(24) })).max(20),
  daysOff: z.array(dayRange).max(100),
}, async ({ project, team, iterationId, teamMemberId, activities, daysOff }) => {
  const api = await (await connectionProvider()).getWorkApi();
  const updated = await api.updateCapacityWithIdentityRef({ activities, daysOff: asDates(daysOff) }, { project, team }, iterationId, teamMemberId);
  return { content: [{ type: 'text', text: JSON.stringify(updated) }] };
});
server.tool('neo_team_days_off_write', 'Replace the team-wide days off of an iteration.', {
  project: z.string().min(1), team: z.string().min(1), iterationId: z.string().min(1), daysOff: z.array(dayRange).max(100),
}, async ({ project, team, iterationId, daysOff }) => {
  const api = await (await connectionProvider()).getWorkApi();
  return { content: [{ type: 'text', text: JSON.stringify(await api.updateTeamDaysOff({ daysOff: asDates(daysOff) }, { project, team }, iterationId)) }] };
});
// The iteration tree of a project, by path segments under the root ("" for the root).
// The REST client resolves a 404 as null, so a missing node reads as null.
async function iterationNodes(project) {
  const wit = await (await connectionProvider()).getWorkItemTrackingApi(), options = wit.createRequestOptions('application/json', '7.1');
  const url = segments => `https://dev.azure.com/${organization}/${encodeURIComponent(project)}/_apis/wit/classificationnodes/Iterations${segments.map(s => `/${encodeURIComponent(s)}`).join('')}?api-version=7.1`;
  const nodes = {
    get: async segments => (await wit.rest.get(`${url(segments)}&$depth=1`, options)).result,
    remove: async (segments, targetId) => wit.rest.del(`${url(segments)}&$reclassifyId=${targetId}`, options),
    create: async (parent, body) => (await wit.rest.create(url(parent), body, options)).result,
    update: async (segments, body) => (await wit.rest.update(url(segments), body, options)).result,
    // Folders without dates, created where they are missing.
    folders: async segments => {
      for (let depth = 1; depth <= segments.length; depth++) if (!await nodes.get(segments.slice(0, depth))) {
        await nodes.create(segments.slice(0, depth - 1), { name: segments[depth - 1] });
        emit('info', `Carpeta «${segments.slice(0, depth).join('\\')}» creada en ${project}.`);
      }
    },
  };
  return nodes;
}
server.tool('neo_project_iterations', 'Read the complete iteration tree of a project, including every historical iteration and folder.', { project: z.string().min(1) }, async ({ project }) => {
  const nodes = await iterationNodes(project);
  return { content: [{ type: 'text', text: JSON.stringify(await readIterationTree(project, nodes.get)) }] };
});
const lower = segments => segments.join('\\').toLowerCase();
// A new iteration is created under the parent of the team's last one (or in the
// template's folders, created if missing) and added to the team. One that already
// exists with that name and dates is reused, so repeating the call after a lost
// answer does not fail or duplicate it.
server.tool('neo_iteration_create_write', 'Create an iteration with its dates and add it to the team, or reuse the existing one with the same name and dates.', {
  project: z.string().min(1), team: z.string().min(1), parentPath: z.string().max(4000), name: z.string().min(1).max(255),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), finishDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}, async ({ project, team, parentPath, name, startDate, finishDate }) => {
  const work = await (await connectionProvider()).getWorkApi(), nodes = await iterationNodes(project), parent = segmentsOf(parentPath);
  let node = await nodes.get([...parent, name]);
  const dates = value => String(value ?? '').slice(0, 10);
  if (node && (dates(node.attributes?.startDate) !== startDate || dates(node.attributes?.finishDate) !== finishDate)) throw new Error(`Ya existe la iteración «${name}» en ${project} con otras fechas (${dates(node.attributes?.startDate) || 'sin fecha'} → ${dates(node.attributes?.finishDate) || 'sin fecha'}).`);
  const reused = !!node;
  if (!node) {
    await nodes.folders(parent);
    node = await nodes.create(parent, { name, attributes: { startDate: `${startDate}T00:00:00Z`, finishDate: `${finishDate}T00:00:00Z` } });
  }
  if (!node?.identifier) throw new Error('Azure DevOps no confirmó la iteración creada.');
  const teamContext = { project, team };
  try { await work.postTeamIteration({ id: node.identifier }, teamContext); }
  catch (error) {
    const iterations = await work.getTeamIterations(teamContext).catch(() => []);
    if (!iterations?.some(iteration => iteration.id === node.identifier)) throw error;
  }
  emit('info', `Iteración «${name}» ${reused ? 'ya existía' : 'creada'} y añadida al equipo ${team}.`);
  return { content: [{ type: 'text', text: JSON.stringify({ id: node.identifier, name: node.name, path: node.path, attributes: node.attributes, reused }) }] };
});
const iterationTimestamp = z.string().max(64).refine(value => Number.isFinite(Date.parse(value)));
server.tool('neo_iteration_rename_write', 'Rename or move an iteration while verifying the original dates and identifier.', {
  project: z.string().min(1), id: z.string().min(1).max(100), path: z.string().min(1).max(4000), parentPath: z.string().max(4000), name: z.string().min(1).max(255),
  dates: z.object({ startDate: iterationTimestamp, finishDate: iterationTimestamp }),
}, async ({ project, ...input }) => {
  const node = await renameDatedIteration(await iterationNodes(project), input);
  emit('info', `«${input.path}» → «${node.name}» en ${project}. Fechas verificadas.`);
  return { content: [{ type: 'text', text: JSON.stringify({ id: node.identifier, name: node.name, path: node.path }) }] };
});
server.tool('neo_iteration_dates_write', 'Fill missing start and finish dates on one identified iteration.', {
  project: z.string().min(1), id: z.string().min(1).max(100), path: z.string().min(1).max(4000),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), finishDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}, async ({ project, ...input }) => {
  const problem = datesProblem(input.startDate, input.finishDate);
  if (problem) throw new Error(problem);
  const node = await applyMissingIterationDates(await iterationNodes(project), input);
  return { content: [{ type: 'text', text: JSON.stringify({ id: node.identifier, attributes: node.attributes }) }] };
});
server.tool('neo_iteration_delete_write', 'Delete one leaf iteration and reclassify its work items to a verified destination in the same project.', {
  project: z.string().min(1), id: z.string().min(1).max(100), path: z.string().min(1).max(4000),
  destinationPath: z.string().max(4000), destinationId: z.string().min(1).max(100).nullable(),
}, async ({ project, id, path, destinationPath, destinationId }) => {
  const nodes = await iterationNodes(project), from = segmentsOf(path), to = segmentsOf(destinationPath);
  if (!from.length || lower(from) === lower(to) || lower(to).startsWith(`${lower(from)}\\`)) throw new Error('Elige otra ruta de destino.');
  const [node, destination] = await Promise.all([nodes.get(from), nodes.get(to)]);
  if (node?.identifier !== id || node.hasChildren || node.children?.length) throw new Error(`«${path}» ha cambiado o contiene subiteraciones. Actualiza el histórico antes de repetir.`);
  if (!Number.isInteger(destination?.id) || (to.length && destination.identifier !== destinationId)) throw new Error('La ruta de destino ha cambiado. Revisa la selección.');
  await nodes.remove(from, destination.id);
  if (await nodes.get(from)) throw new Error(`Azure DevOps no confirmó el borrado de «${path}».`);
  return { content: [{ type: 'text', text: JSON.stringify({ id }) }] };
});
// Which other teams of the project use some iterations: renaming them reaches those
// teams too. Teams whose iterations cannot be read are counted apart.
server.tool('neo_iteration_teams', 'List the other teams of the project that use the given iterations.', {
  project: z.string().min(1), team: z.string().min(1), ids: z.array(z.string().min(1).max(100)).min(1).max(500), includeCurrent: z.boolean().optional(),
}, async ({ project, team, ids, includeCurrent }) => {
  const connection = await connectionProvider(), core = await connection.getCoreApi(), work = await connection.getWorkApi();
  const teams = [];
  for (let skip = 0; ; skip += 500) {
    const page = await core.getTeams(project, false, 500, skip);
    teams.push(...page);
    if (page.length < 500) break;
  }
  const others = includeCurrent ? teams : teams.filter(t => t.name.toLowerCase() !== team.toLowerCase()), wanted = new Set(ids), shared = Object.fromEntries(ids.map(i => [i, []]));
  let unreadable = 0;
  for (let offset = 0; offset < others.length; offset += 4) {
    await Promise.all(others.slice(offset, offset + 4).map(async other => {
      try { for (const iteration of await work.getTeamIterations({ project, team: other.name }) ?? []) if (wanted.has(iteration.id)) shared[iteration.id].push(other.name); }
      catch { unreadable++; }
    }));
    emit('info', `${Math.min(offset + 4, others.length)} / ${others.length} equipos revisados.`);
  }
  return { content: [{ type: 'text', text: JSON.stringify({ shared, unreadable }) }] };
});
// A query and the fields of its results in one tool call: batches of 200 are
// read in parallel inside the MCP instead of one round trip per batch.
server.tool('neo_query_work_items', 'Run a WIQL query and return the requested fields of the matching work items.', {
  project: z.string().min(1), wiql: z.string().min(1).max(32768), fields: z.array(z.string().min(1).max(200)).min(1).max(200), top: z.number().int().min(1).max(5000),
}, async ({ project, wiql, fields, top }) => {
  const api = await (await connectionProvider()).getWorkItemTrackingApi();
  const result = await api.queryByWiql({ query: wiql }, { project }, false, top + 1);
  const ids = (result.workItems ?? []).map(item => item.id), selected = ids.slice(0, top);
  emit('info', `La consulta encontró ${ids.length > top ? `más de ${top}` : ids.length} elementos. Leyendo sus campos…`);
  const chunks = [];
  for (let start = 0; start < selected.length; start += 200) chunks.push(selected.slice(start, start + 200));
  const batches = [];
  for(let offset=0;offset<chunks.length;offset+=4) {
    batches.push(...await Promise.all(chunks.slice(offset,offset+4).map(chunk=>api.getWorkItemsBatch({ids:chunk,fields,errorPolicy:OMIT_MISSING},project))));
    emit('info', `${Math.min((offset+4)*200,selected.length)} / ${selected.length} elementos leídos.`);
  }
  return { content: [{ type: 'text', text: JSON.stringify({ ids: selected, limited: ids.length > top, workItems: batches.flat().filter(Boolean) }) }] };
});
// Atomic creation includes the parent link and a recovery tag in the same request.
// A duplicate copies the description of its original (bugs keep it in Repro Steps).
const TEXT_FIELDS=['System.Description','Microsoft.VSTS.TCM.ReproSteps'];
server.tool('neo_work_item_texts', 'Read the description fields of one work item, to copy them to its duplicate.', {
  project:z.string().min(1), id:z.number().int().positive(),
}, async ({project,id})=>{
  const api=await (await connectionProvider()).getWorkItemTrackingApi();
  const item=await api.getWorkItem(id,undefined,undefined,undefined,project);
  if(!item?.fields) throw new Error(`No se pudo leer #${id} en Azure DevOps para copiar su descripción.`);
  return {content:[{type:'text',text:JSON.stringify(Object.fromEntries(TEXT_FIELDS.filter(name=>typeof item.fields[name]==='string' && item.fields[name].trim()).map(name=>[name,item.fields[name]])))}]};
});
server.tool('neo_create_item', 'Create or validate one work item with its parent link and recovery marker.', {
  project:z.string().min(1), type:z.enum(['Epic','Feature','User Story','Task','Bug']),
  fields:z.record(z.string(),z.union([z.string(),z.number()])), parent:z.number().int().positive().nullable(), validateOnly:z.boolean(),
}, async ({project,type,fields,parent,validateOnly})=>{
  const api=await (await connectionProvider()).getWorkItemTrackingApi();
  const allowed=['System.Title','System.Tags','System.AreaPath','System.IterationPath','System.AssignedTo','Microsoft.VSTS.Scheduling.RemainingWork','Microsoft.VSTS.Scheduling.OriginalEstimate','Microsoft.VSTS.Common.Priority',...TEXT_FIELDS];
  if(Object.keys(fields).some(k=>!allowed.includes(k))) throw new Error('Campo no permitido.');
  const document=Object.entries(fields).map(([name,value])=>({op:'add',path:`/fields/${name}`,value}));
  if(parent) document.push({op:'add',path:'/relations/-',value:{rel:'System.LinkTypes.Hierarchy-Reverse',url:`https://dev.azure.com/${organization}/_apis/wit/workItems/${parent}`}});
  const result=await api.createWorkItem({},document,project,type,validateOnly,false,false);
  return {content:[{type:'text',text:JSON.stringify(result)}]};
});
// Pull request review. Reads are limited in size; the only write adds a new
// comment thread and never edits, resolves, votes on or completes a pull request.
const PR_STATUS = { 1: 'active', 2: 'abandoned', 3: 'completed' };
const person = identity => identity ? { displayName: identity.displayName ?? '', uniqueName: identity.uniqueName ?? '' } : null;
const pullRequestSummary = pr => ({
  pullRequestId: pr.pullRequestId, title: pr.title ?? '', description: pr.description ?? '', status: PR_STATUS[pr.status] ?? String(pr.status ?? ''),
  isDraft: !!pr.isDraft, createdBy: person(pr.createdBy), creationDate: pr.creationDate ?? null,
  sourceRefName: pr.sourceRefName ?? '', targetRefName: pr.targetRefName ?? '',
  repository: pr.repository ? { id: pr.repository.id, name: pr.repository.name, project: pr.repository.project?.name ?? '' } : null,
  lastMergeSourceCommit: pr.lastMergeSourceCommit?.commitId ?? null,
});
server.tool('neo_git_repositories', 'List the enabled Git repositories of a project.', {
  project: z.string().min(1).max(200),
}, async ({ project }) => {
  const git = await (await connectionProvider()).getGitApi();
  const repositories = (await git.getRepositories(project) ?? []).filter(r => !r.isDisabled).map(r => ({ id: r.id, name: r.name, defaultBranch: r.defaultBranch ?? '' }));
  return { content: [{ type: 'text', text: JSON.stringify(repositories.sort((a, b) => a.name.localeCompare(b.name))) }] };
});
server.tool('neo_pull_requests', 'List the active pull requests of a repository.', {
  project: z.string().min(1).max(200), repository: z.string().min(1).max(200), top: z.number().int().min(1).max(200),
}, async ({ project, repository, top }) => {
  const git = await (await connectionProvider()).getGitApi();
  const pullRequests = await git.getPullRequests(repository, { status: 1 }, project, undefined, 0, top) ?? [];
  return { content: [{ type: 'text', text: JSON.stringify(pullRequests.map(pullRequestSummary)) }] };
});
// The person's own active pull requests in a project: those they created and those
// where they are a reviewer, with their vote.
server.tool('neo_my_pull_requests', 'List the active pull requests of a project created by the signed-in user or where the user is a reviewer.', {
  project: z.string().min(1).max(200), top: z.number().int().min(1).max(200),
}, async ({ project, top }) => {
  const connection = await connectionProvider();
  const me = (await connection.connect())?.authenticatedUser?.id;
  if (!me) throw new Error('Azure DevOps no indicó qué usuario ha iniciado sesión.');
  const git = await connection.getGitApi();
  const [created, reviewing] = await Promise.all([
    git.getPullRequestsByProject(project, { status: 1, creatorId: me }, undefined, 0, top),
    git.getPullRequestsByProject(project, { status: 1, reviewerId: me }, undefined, 0, top),
  ]);
  const mine = pr => (pr.reviewers ?? []).find(r => r.id === me);
  const result = {
    created: (created ?? []).map(pullRequestSummary),
    reviewing: (reviewing ?? []).filter(pr => pr.createdBy?.id !== me).map(pr => ({ ...pullRequestSummary(pr), myVote: mine(pr)?.vote ?? 0, required: !!mine(pr)?.isRequired })),
  };
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
});
server.tool('neo_pull_request', 'Read a pull request, its latest iteration and, optionally, the content of its changed files and existing comments.', {
  project: z.string().min(1).max(200), repository: z.string().min(1).max(200), pullRequestId: z.number().int().positive(),
  includeFiles: z.boolean(), maxFiles: z.number().int().min(1).max(500), maxFileBytes: z.number().int().min(1000).max(20000000),
  maxTotalBytes: z.number().int().min(1000).max(200000000).optional(), includeThreads: z.boolean().optional(),
}, async ({ project, repository, pullRequestId, includeFiles, maxFiles, maxFileBytes, maxTotalBytes = 50000000, includeThreads = includeFiles }) => {
  const git = await (await connectionProvider()).getGitApi();
  const pr = await git.getPullRequest(repository, pullRequestId, project);
  if (!pr) throw new Error(`Azure DevOps no encontró el pull request ${pullRequestId} en «${repository}».`);
  const repositoryId = pr.repository.id;
  const iterations = await git.getPullRequestIterations(repositoryId, pullRequestId, project) ?? [];
  const iteration = iterations.at(-1);
  const result = { pullRequest: pullRequestSummary(pr), iteration: iteration ? { id: iteration.id, sourceCommit: iteration.sourceRefCommit?.commitId ?? null, baseCommit: iteration.commonRefCommit?.commitId ?? iteration.targetRefCommit?.commitId ?? null } : null, files: [], omittedFiles: 0, threads: [] };
  // Existing comments, so the review does not repeat them (also when the diff is made locally).
  const readThreads = async () => {
    const threads = await git.getThreads(repositoryId, pullRequestId, project) ?? [];
    result.threads = threads.filter(t => !t.isDeleted).map(t => ({
      id: t.id, filePath: t.threadContext?.filePath ?? null, line: t.threadContext?.rightFileStart?.line ?? null,
      comments: (t.comments ?? []).filter(c => !c.isDeleted && c.commentType !== 3).map(c => ({ author: c.author?.displayName ?? '', content: String(c.content ?? '').slice(0, 2000) })),
    })).filter(t => t.comments.length).slice(0, 200);
  };
  if (!includeFiles || !iteration) { if (includeThreads) await readThreads(); return { content: [{ type: 'text', text: JSON.stringify(result) }] }; }
  const entries = [];
  for (let skip = 0; ; skip += 2000) {
    const page = await git.getPullRequestIterationChanges(repositoryId, pullRequestId, iteration.id, project, 2000, skip, 0);
    entries.push(...(page?.changeEntries ?? []));
    if (!page?.nextSkip) break;
  }
  const files = entries.filter(entry => entry.item?.path && !entry.item.isFolder && entry.item.gitObjectType !== 'tree');
  result.omittedFiles = Math.max(0, files.length - maxFiles);
  emit('info', `El pull request cambia ${files.length} archivos. Leyendo su contenido…`);
  // Large files are read whole (only their changed parts go to Copilot), within a
  // budget for the whole pull request; the files beyond it are left out and named.
  let budget = maxTotalBytes;
  for (const [index, entry] of files.slice(0, maxFiles).entries()) {
    const type = changeType(entry.changeType);
    if (budget <= 0) { result.files.push({ path: entry.item.path, originalPath: entry.originalPath ?? null, changeType: type, before: { skipped: true }, after: { skipped: true } }); continue; }
    const read = (sha, path, commit) => readSide({ sha, path, commit, limit: Math.min(maxFileBytes, budget),
      blob: id => git.getBlobContent(repositoryId, id, project, false),
      item: (itemPath, version) => git.getItemText(repositoryId, itemPath, project, undefined, undefined, undefined, undefined, false, { version, versionType: 2 }, true) });
    const path = entry.item.path, originalPath = entry.originalPath ?? path;
    const [before, after] = await Promise.all([type === 'add' ? { text: '' } : read(entry.item.originalObjectId, originalPath, result.iteration.baseCommit), type === 'delete' ? { text: '' } : read(entry.item.objectId, path, result.iteration.sourceCommit)]);
    budget -= (before.size ?? 0) + (after.size ?? 0);
    result.files.push({ path: entry.item.path, originalPath: entry.originalPath ?? null, changeType: type, before, after });
    if ((index + 1) % 20 === 0) emit('info', `${index + 1} / ${Math.min(files.length, maxFiles)} archivos leídos.`);
  }
  if (includeThreads) await readThreads();
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
});
server.tool('neo_pull_request_threads', 'List the text of the existing comments of a pull request.', {
  project: z.string().min(1).max(200), repositoryId: z.guid(), pullRequestId: z.number().int().positive(),
}, async ({ project, repositoryId, pullRequestId }) => {
  const git = await (await connectionProvider()).getGitApi();
  const threads = await git.getThreads(repositoryId, pullRequestId, project) ?? [];
  return { content: [{ type: 'text', text: JSON.stringify(threads.filter(t => !t.isDeleted).map(t => ({ id: t.id, comments: (t.comments ?? []).filter(c => !c.isDeleted).map(c => String(c.content ?? '')) }))) }] };
});
server.tool('neo_pull_request_comment_write', 'Add one new active comment thread to a pull request, optionally anchored to a line of the changed file.', {
  project: z.string().min(1).max(200), repositoryId: z.guid(), pullRequestId: z.number().int().positive(),
  content: z.string().min(1).max(20000), filePath: z.string().min(1).max(1000).optional(), line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(), endOffset: z.number().int().positive().optional(),
}, async ({ project, repositoryId, pullRequestId, content, filePath, line, endLine, endOffset }) => {
  const git = await (await connectionProvider()).getGitApi();
  const thread = {
    comments: [{ parentCommentId: 0, content, commentType: 1 }], status: 1,
    // A suggested change spans its whole lines, from the start of the first to the end of the last.
    ...(filePath ? { threadContext: { filePath, ...(line ? { rightFileStart: { line, offset: 1 }, rightFileEnd: { line: endLine ?? line, offset: endLine ? endOffset ?? 1 : 1 } } : {}) } } : {}),
  };
  const created = await git.createThread(thread, repositoryId, pullRequestId, project);
  if (!created?.id) throw new Error('Azure DevOps no confirmó el comentario.');
  return { content: [{ type: 'text', text: JSON.stringify({ id: created.id }) }] };
});
// Revisar of the Jira board: the draft pull request of a ticket's branch (the active
// one is reused) and replies in the threads of its review, with their status.
server.tool('neo_pull_request_create_write', 'Create a draft pull request from a branch, or return the active one that already exists for that branch.', {
  project: z.string().min(1).max(200), repository: z.string().min(1).max(200), sourceRefName: z.string().regex(/^refs\/heads\/.{1,250}$/), targetRefName: z.string().regex(/^refs\/heads\/.{1,250}$/).optional(),
  title: z.string().min(1).max(400), description: z.string().max(4000), isDraft: z.boolean(),
}, async ({ project, repository, sourceRefName, targetRefName, title, description, isDraft }) => {
  const git = await (await connectionProvider()).getGitApi();
  const repo = await git.getRepository(repository, project);
  if (!repo?.id) throw new Error(`Azure DevOps no encontró el repositorio «${repository}» en «${project}».`);
  const [existing] = await git.getPullRequests(repo.id, { status: 1, sourceRefName }, project, undefined, 0, 1) ?? [];
  if (existing) return { content: [{ type: 'text', text: JSON.stringify({ pullRequestId: existing.pullRequestId, repositoryId: repo.id, targetRefName: existing.targetRefName ?? '', isDraft: !!existing.isDraft, created: false }) }] };
  const target = targetRefName || repo.defaultBranch;
  if (!target) throw new Error('El repositorio no tiene rama predeterminada: indica la rama base en la configuración de Jira.');
  const pr = await git.createPullRequest({ sourceRefName, targetRefName: target, title, description, isDraft }, repo.id, project);
  if (!pr?.pullRequestId) throw new Error('Azure DevOps no confirmó el pull request.');
  return { content: [{ type: 'text', text: JSON.stringify({ pullRequestId: pr.pullRequestId, repositoryId: repo.id, targetRefName: target, isDraft: !!pr.isDraft, created: true }) }] };
});
const THREAD_STATUS = { active: 1, fixed: 2, wontFix: 3, closed: 4, pending: 6 };
server.tool('neo_pull_request_reply_write', 'Reply in a comment thread of a pull request and set the status of the thread.', {
  project: z.string().min(1).max(200), repositoryId: z.guid(), pullRequestId: z.number().int().positive(), threadId: z.number().int().positive(),
  content: z.string().min(1).max(20000), status: z.enum(['active', 'fixed', 'wontFix', 'closed', 'pending']),
}, async ({ project, repositoryId, pullRequestId, threadId, content, status }) => {
  const git = await (await connectionProvider()).getGitApi();
  const created = await git.createComment({ parentCommentId: 1, content, commentType: 1 }, repositoryId, pullRequestId, threadId, project);
  if (!created?.id) throw new Error('Azure DevOps no confirmó la respuesta.');
  await git.updateThread({ status: THREAD_STATUS[status] }, repositoryId, pullRequestId, threadId, project);
  return { content: [{ type: 'text', text: JSON.stringify({ id: created.id }) }] };
});

// Test plans are read from the testplan REST API, page by page with the
// continuation token of each answer, up to a limit of items.
const TEST_POINT_LIMIT = 5000;
async function testPlanList(project, path, params = {}, limit = TEST_POINT_LIMIT) {
  const items = [];
  let token = null;
  do {
    const query = new URLSearchParams({ 'api-version': '7.1', ...params, ...(token ? { continuationToken: token } : {}) });
    emit('http', `Petición a Azure DevOps: GET /${project}/_apis/testplan/${path}`);
    const response = await fetch(`https://dev.azure.com/${organization}/${encodeURIComponent(project)}/_apis/testplan/${path}?${query}`, { headers: { Authorization: `Bearer ${await tokenProvider()}`, 'User-Agent': 'NeoTeam/0.1.0' } });
    if (!response.ok) throw new Error(`Azure HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
    items.push(...((await response.json()).value ?? []));
    token = response.headers.get('x-ms-continuationtoken');
  } while (token && items.length < limit);
  return { items: items.slice(0, limit), limited: items.length > limit || !!token };
}
server.tool('neo_test_plans', 'List the test plans of a project.', {
  project: z.string().min(1).max(200),
}, async ({ project }) => {
  const { items } = await testPlanList(project, 'Plans', { includePlanDetails: 'true' }, 2000);
  return { content: [{ type: 'text', text: JSON.stringify(items.map(({ id, name, state, iteration, areaPath, startDate, endDate, owner, rootSuite, updatedDate }) => ({ id, name, state, iteration, areaPath, startDate, endDate, owner: owner ? { displayName: owner.displayName } : null, rootSuite: rootSuite ? { id: rootSuite.id } : null, updatedDate }))) }] };
});
// Every suite of a plan and its test points. The points of the whole plan come
// from the root suite in one recursive query; if Azure answers only those of the
// root, the other suites are read one by one.
server.tool('neo_test_plan_points', 'List the suites of a test plan and the test points of every suite, with their tester and last outcome.', {
  project: z.string().min(1).max(200), planId: z.number().int().positive(), rootSuiteId: z.number().int().positive(),
}, async ({ project, planId, rootSuiteId }) => {
  const suites = (await testPlanList(project, `Plans/${planId}/Suites`, {}, 2000)).items;
  const pointsOf = (suiteId, recursive) => testPlanList(project, `Plans/${planId}/Suites/${suiteId}/TestPoint`, { includePointDetails: 'true', returnIdentityRef: 'true', isRecursive: String(recursive) });
  const root = await pointsOf(rootSuiteId, true);
  let points = root.items, limited = root.limited;
  const others = suites.filter(s => s.id !== rootSuiteId);
  if (others.length && !points.some(p => p.testSuite?.id && p.testSuite.id !== rootSuiteId)) {
    for (let offset = 0; offset < others.length && points.length < TEST_POINT_LIMIT; offset += 6) {
      for (const page of await Promise.all(others.slice(offset, offset + 6).map(s => pointsOf(s.id, false).then(page => ({ ...page, items: page.items.map(p => ({ ...p, testSuite: p.testSuite ?? { id: s.id } })) }))))) {
        points.push(...page.items); limited ||= page.limited;
      }
      emit('info', `${Math.min(offset + 6, others.length)} / ${others.length} suites leídas.`);
    }
  }
  limited ||= points.length > TEST_POINT_LIMIT;
  points = points.slice(0, TEST_POINT_LIMIT).map(({ id, tester, configuration, isActive, isAutomated, results, testCaseReference, testSuite }) => ({
    id, tester: tester ? { displayName: tester.displayName, uniqueName: tester.uniqueName } : null, configuration: configuration ? { name: configuration.name } : null, isActive, isAutomated,
    results: results ? { outcome: results.outcome, lastResultDetails: results.lastResultDetails ? { dateCompleted: results.lastResultDetails.dateCompleted, runBy: results.lastResultDetails.runBy ? { displayName: results.lastResultDetails.runBy.displayName } : null } : null } : null,
    testCaseReference: testCaseReference ? { id: testCaseReference.id, name: testCaseReference.name, state: testCaseReference.state } : null, testSuite: testSuite ? { id: testSuite.id } : null,
  }));
  return { content: [{ type: 'text', text: JSON.stringify({ suites: suites.map(({ id, name, parentSuite, suiteType, requirementId }) => ({ id, name, parentSuite: parentSuite ? { id: parentSuite.id } : null, suiteType, requirementId })), points, limited }) }] };
});
await server.connect(new StdioServerTransport());
