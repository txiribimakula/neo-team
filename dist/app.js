import { mentionMarkup, commentEditor, commentText, commentSelection, replaceCommentRange, installMentionEditors } from './mention-editor.js';
import { projectDateProposals } from './iteration-dates.js';
import { configurationView } from './settings.js';
import { permissionsView, filterPermissions, filterGroups, resetPermissionFilters } from './permissions.js';
import { maintenanceView, maintenanceHead, maintenanceScope, boardKeys, refreshTargets, filterMaintenance, resetMaintenanceFilters, maintenanceIncludeClosed, setMaintenanceIncludeClosed, maintenanceViewName, setMaintenanceView, setMaintenanceOrigin, addMaintenanceCondition, removeMaintenanceCondition, toggleMaintenanceState, maintenanceSelection, isMaintenanceSelected, selectMaintenance, clearMaintenanceSelection } from './maintenance.js';
import { myIterationView, taskboardUrl } from './my-iteration.js';
import { testPlansView, filterTestPlans, toggleTestPlanOutcome, setTestPlansView, resetTestPlanFilters, rememberedTestPlan, chooseTestPlan, focusTestPlans, useTestPlansScope, testPlansScopeOf } from './test-plans.js';
import { reviewsView, publishConfirmation, localFolder, loginSteps } from './reviews.js';
import { aiChoice } from './ai-choice.js';
import { pipelinesView, filterPipelines, analysesOf } from './pipelines.js';
import { jiraView, ticketDetail, ticketHead, settingsFrom as jiraSettingsFrom, settingsView as jiraSettingsView, SETTINGS_SUBMIT as JIRA_SETTINGS_SUBMIT, learningsForm, pendingComments, commentPrompt, COLUMNS as JIRA_COLUMNS } from './jira.js';
import { matchesQuery, compileQuery } from './search.js';
import { planningJiraView, parentOptions, PLANNING_JIRA_TABS } from './planning-jira.js';
import { timelineView, timelineGroups, timelineStories, withFilter, newTimeline, editableRanges, storeRanges, resetRanges, addDay, zoomStep, DAY_WIDTH } from './timeline.js';
import { SPRINT_TOKENS, sprintName, guessTemplate, nextDates, latestIteration, addDays, sequence, renamePlan, renameBlockReasons, relativePath, globalNumbers, iterationRange, calendarTemplate, datesProblem, isoWeek, isoWeekYear, hasWeekTokens, iterationWeeks, diffIterationName } from './sprint-name.js';
import { hierarchy, ancestors, filterHierarchy, isExecutable, typeRank, hasPlanningCapacity, estimateFields, previousIteration, currentIteration, hasEnded, completedState, isCompleted, markSnapshot, localDay, backlogDestination, isBacklogPath } from './hierarchy.js';
const localFolderOf = el => localFolder(state, el.dataset.project, el.dataset.repository);
const $ = (selector, parent = document) => parent.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const key = member => (member.uniqueName || member.id || member.displayName || '').toLowerCase();
const number = value => new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(value);
const initials = name => name.trim().split(/\s+/).slice(0,2).map(s => s[0]).join('').toUpperCase();
const date = value => value ? new Date(value).toLocaleDateString('es', { day:'numeric', month:'short', timeZone:'UTC' }) : 'Sin fecha';
let securitySnapshot = null, maintenanceSnapshot = null, maintenanceSetup = null, myIterationSnapshot = null, testPlansSnapshot = null;
// Pull request review: what the person is choosing; the reviews themselves come from the server.
let prUi = { repositories: null, repository: '', pullRequests: null, reviewId: null, copilot: null, includeSummary: true };
// Pipelines: the list read from Azure DevOps, the one open and the review shown.
let pipelineUi = { snapshot: null, pipelineId: null, analysisId: null, filter: '' };
// Jira: the board comes from the server and is polled while the section is open.
const jiraAsked = new Set();
let jiraUi = { view: 'board', board: null, detail: null, answers: {}, tells: {} };
// Planificación · Estimación and Desarrollo: the tickets read from Jira (scope: the mode and
// filter they belong to), the ticket whose creation row is open and the parents last chosen.
let pjUi;
const pjSections = new Map();
const planningFilter = section => state.planningJiraFilters?.[section] ?? state.planningJiraFilter ?? '';
function planningJiraUi(section = tab) {
  const key = JSON.stringify([state.mode, section]), scope = JSON.stringify([planningFilter(section),state.jira?.url,state.jira?.account]);
  let ui = pjSections.get(key);
  if (!ui || ui.scope !== scope) { ui = {data:null,scope,loading:false,error:'',open:null,draft:null,parents:{}}; pjSections.set(key,ui); }
  return ui;
}
let state, selectedIteration = '', tab = 'home', query = '', pending = false, review, toastTimer;
let lastPlanningTab = 'configuration', renderedTab;
// Global synchronization drawer: review, progress and results from every project.
let changesUi = { loading: false, syncing: false, error: '', notice: '', confirmAll: false };
let backlogQuery='';
// Quick backlog filters: open tasks left in finished iterations, or items that can
// have children (epics, features, stories) and have none.
let backlogFilter='';
const collapsed = new Set();
// The current plan shows one person’s tasks below the team cards.
let activePlanningMember=null, planningMemberScope=null;
// The task of the previous iteration on screen ('done' once nothing is left), and
// the side the next one slides in from.
let previousShown = null, previousSlide = null;
// Tareas works on the previous iteration (decide what is left) or the one being planned.
let planningPeriod = null;
const modal = $('#modal');
const syncPanel = $('#sync-panel');
let shownPending = 0;
// Measure real row heights so wrapped parent titles never overlap.
// Sticky rows stop below the scroll container's padding; they are lifted by it
// so nothing scrolling behind shows through above the first row.
const scrollPadding = element => {
  for (let el=element.parentElement; el && el!==document.body; el=el.parentElement) {
    const style=getComputedStyle(el);
    if (/auto|scroll/.test(style.overflowY)) return parseFloat(style.paddingTop) || 0;
  }
  return 0;
};
let stickyFrame;
function layoutStickyHierarchy() {
  cancelAnimationFrame(stickyFrame);
  stickyFrame=requestAnimationFrame(()=>{
    const offsets=new Map(), paddings=new Map();
    document.querySelectorAll('.hierarchy-branch').forEach(branch=>{
      const summary=branch.querySelector(':scope > summary');
      const parent=branch.parentElement.closest('.hierarchy-branch');
      const previous=offsets.get(parent);
      const top=previous?.bottom ?? 0;
      const depth=previous ? previous.depth+1 : 0;
      const bottom=top+summary.getBoundingClientRect().height;
      const root=previous ? previous.root : branch;
      if (!paddings.has(root)) paddings.set(root,scrollPadding(branch));
      summary.style.top=`${top-paddings.get(root)}px`;
      summary.style.zIndex=String(Math.max(3,30-depth));
      branch.style.setProperty('--sticky-path-height',`${bottom+10}px`);
      offsets.set(branch,{bottom,depth,root});
    });
  });
}
const stickySizes=new ResizeObserver(layoutStickyHierarchy);
new MutationObserver(()=>{
  stickySizes.disconnect();
  document.querySelectorAll('.hierarchy-branch > summary').forEach(el=>stickySizes.observe(el));
  layoutStickyHierarchy();
}).observe($('#app'),{childList:true,subtree:true});
document.addEventListener('toggle',layoutStickyHierarchy,true);
window.addEventListener('resize',layoutStickyHierarchy);
function pendingLabel(item) {return item.localOnly ? 'Nuevo · pendiente de sincronizar' : 'Pendiente de sincronizar';}
// Pending changes are counted by the server, with the same rules as the review.
const pendingCount = (ws = state?.workspace) => ws?.pendingChanges ?? 0;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const isPlanningTab = () => !['home', 'timelines', 'permissions', 'maintenance', 'my-iteration', 'test-plans', 'reviews', 'pipelines', 'jira'].includes(tab);
function savedStatus() {
  const count=pendingCount();
  return count ? `${plural(count,'pendiente')} de sincronizar` : 'Sin cambios pendientes';
}
// Every snapshot received from the server is read-only in the interface.
function setState(next) {
  const scope = value => JSON.stringify([value?.mode, value?.config?.organization, value?.config?.project]);
  if (state && scope(state) !== scope(next)) {
    prUi = { repositories:null, repository:'', pullRequests:null, reviewId:null, copilot:null, includeSummary:true };
    maintenanceSnapshot = null; maintenanceSetup = null; testPlansSnapshot = null;
    pipelineUi = { snapshot: null, pipelineId: null, analysisId: null, filter: '' };
  }
  if (state && state.mode !== next.mode) jiraUi = { view: 'board', board: null, detail: null, answers: {}, tells: {} };
  if (scope(state) !== scope(next) || state?.config?.team !== next?.config?.team) myIterationSnapshot = null;
  state = next; markSnapshot(state?.workspace);
}
function createItem(parentId) {
  const ws=state.workspace,parent=ws.effectiveItems.find(i=>i.id===parentId);
  const type=parent ? ({Epic:'Feature',Feature:'User Story','User Story':'Task','Product Backlog Item':'Task',Requirement:'Task'})[parent.type] || 'Task' : 'Epic';
  showModal('Crear elemento','Se guardará en local hasta revisar y sincronizar.',`<form id="create-form">${ws.sources && !parent ? `<label class="form-field">Proyecto<select name="sourceId" required>${ws.sources.map(s=>`<option value="${escape(s.id)}">${escape(s.config.project)}</option>`).join('')}</select></label>` : ''}<label class="form-field">Tipo<select name="type" id="create-type">${['Epic','Feature','User Story','Task','Bug'].map(t=>`<option ${t===type ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label class="form-field">Título<input name="title" required maxlength="255" autofocus></label><label class="form-field">Padre<select name="parent" id="create-parent"></select></label><label class="form-field">Responsable<select name="assignedTo"><option value="">Sin asignar</option>${ws.members.map(m=>`<option value="${escape(key(m))}" >${escape(m.displayName)}</option>`).join('')}</select></label><label class="form-field">Iteración<select name="iterationPath">${[{path:'',name:'Backlog de la rama'},...planningIterations()].map(i=>`<option value="${escape(i.path)}" ${tab==='planning' && i.id===selectedIteration && !(parent && isBacklogPath(ws,parent)) ? 'selected' : ''}>${escape(i.name)}</option>`).join('')}</select></label><label class="form-field" id="create-hours">Horas pendientes<input name="remainingWork" type="number" min="0" max="100000" step="0.25" placeholder="Sin estimar"></label></form>`,'<button class="button" data-action="close">Cancelar</button><button class="button primary" form="create-form" type="submit">Crear en local</button>');
  restrictAssignees($('#create-form [name="assignedTo"]'));
  updateCreationParents(parentId);
}
function updateCreationParents(parentId) {
  const type=$('#create-type').value,allowed={Epic:[],Feature:['Epic'],'User Story':['Feature'],Task:['User Story','Product Backlog Item','Requirement'],Bug:['User Story','Product Backlog Item','Requirement']}[type];
  $('#create-parent').innerHTML='<option value="">'+(type==='Epic' ? 'Sin padre' : 'Selecciona el padre')+'</option>'+state.workspace.effectiveItems.filter(i=>allowed.includes(i.type)).map(i=>`<option value="${i.id}" ${i.id===parentId ? 'selected' : ''}>${i.project ? escape(i.project)+' · ' : ''}${escape(i.title)} · ${i.localOnly ? 'nuevo' : '#'+i.id}</option>`).join('');
  $('#create-parent').required=type!=='Epic';$('#create-parent').disabled=type==='Epic';
  $('#create-hours').hidden=!['Task','Bug'].includes(type);
  $('#create-hours input').disabled=$('#create-hours').hidden;
}
// Errors stay longer on screen and can be dismissed by clicking them.
function toast(text, kind = 'info') {
  const element = $('#toast');
  clearTimeout(toastTimer);
  element.textContent = text;
  element.classList.toggle('error', kind === 'error');
  element.classList.toggle('warning', kind === 'warning');
  element.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  element.hidden = false;
  toastTimer = setTimeout(() => { element.hidden = true; }, kind === 'error' ? 10000 : 5000);
}
function errorInModal(error) {
  if (error.stateReview) { showStateReview(error.stateReview); return; }
  const target = $('#modal-error');
  if (modal.open && target) { target.textContent = error.message; target.hidden = false; }
  else toast(error.message, 'error');
}
async function send(path, input) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type':'application/json', 'X-Neo-CSRF': state.csrf }, body: JSON.stringify({ ...input, version: state.version }) })
    .catch(() => { throw new Error('Se perdió la conexión con el servidor local de Neo Team antes de recibir la respuesta. Si se ha detenido, revisa la terminal donde se ejecuta y el archivo .neo-team/last-error.json.'); });
  const data = await response.json().catch(() => { throw new Error(`El servidor local respondió sin datos válidos (HTTP ${response.status}).`); });
  return { response, data };
}
async function request(path, input = {}) {
  if (pending) throw new Error('Espera a que termine la operación en curso.');
  pending = true;
  let recover = false;
  const enabled = [...document.querySelectorAll('button:not(:disabled):not([data-cancel-operation]):not([data-action="close-sync"]):not([data-while-busy]), input:not(:disabled), select:not(:disabled)')];
  // Local saves answer in a few milliseconds: controls are only disabled when a
  // request takes longer, so quick edits never make the screen flash.
  const busy = setTimeout(() => { enabled.forEach(el => el.disabled = true); $('#save-status').textContent = 'Procesando…'; }, 250);
  try {
    const version = state.version;
    let { response, data } = await send(path, input);
    if (response.status === 403 && data.reason === 'session') {
      // The server restarted and rejected the request without applying it. Renew
      // the session and repeat it only if nobody changed the plan in the meantime.
      await loadState(false);
      if (state.version !== version) throw new Error('El servidor local se ha reiniciado y la planificación ha cambiado. Revisa los datos y repite la acción.');
      ({ response, data } = await send(path, input));
    }
    if (!response.ok) {
      throw Object.assign(new Error(data.error || 'No se pudo completar la operación.'), { reason: data.reason, field: data.field, stateReview: data.stateReview, diagnostics: data.diagnostics });
    }
    if (data.state) setState(data.state);
    else if (data.csrf) setState(data);
    return data;
  } catch (error) {
    // Recover a server operation after a reload, another tab, or a lost response.
    await loadState(false).catch(() => {});
    recover = !!(state?.busy && state?.operation);
    if (state) render();
    throw error;
  } finally {
    clearTimeout(busy); pending = false; enabled.forEach(el => el.disabled = false);
    $('#save-status').textContent = isPlanningTab() ? savedStatus() : '';
    if (recover) setTimeout(() => resumeOperation(), 0);
  }
}
async function loadState(renderNow = true) {
  const response = await fetch('/api/state');
  if (!response.ok) throw new Error('No se pudo abrir el espacio local.');
  setState(await response.json());
  if (renderNow) render();
}
function showModal(title, subtitle, body, actions = '') {
  modal.classList.remove('wide-modal', 'connection-modal');
  $('#modal-content').innerHTML = `<div class="modal-head"><div><h2 id="modal-title">${escape(title)}</h2>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div><button class="close" data-action="close" aria-label="Cerrar">×</button></div><div class="modal-body"><div class="inline-error" id="modal-error" role="alert" hidden></div>${body}</div><div class="modal-footer">${actions || '<button class="button" data-action="close">Cerrar</button>'}</div>`;
  if (!modal.open) modal.showModal();
  const focus = $('#modal-content [autofocus]') || $('#modal-content input:not(:disabled), #modal-content select:not(:disabled), #modal-content textarea:not(:disabled)');
  focus?.focus();
}
let connectionPickerEvents = new AbortController();
// Azure requires a successfully imported team; saved settings alone do not unlock the app.
const needsConnection = () => state.mode === 'azure' && (!state.config || !state.workspace);
async function connection() {
  if (state.mode === 'demo') await switchMode('azure');
  if (needsConnection()) { render(); return; }
  const adding = state.mode === 'azure' && !!state.workspace;
  showModal(adding ? 'Añadir proyecto' : 'Configuración de Azure DevOps', adding ? 'Los proyectos ya importados se conservan.' : '', connectionForm(state.config), `<button class="button" data-action="save-config">Guardar sin importar</button><button class="button primary" type="submit" form="connection-form">${adding ? 'Añadir e importar' : 'Conectar e importar'} ↙</button>`);
  modal.classList.add('connection-modal');
  setupConnectionPickers();
}
function connectionForm(c = {}, footer = '') {
  return `<form id="connection-form">
      <label class="form-field">Organización<input name="organization" required maxlength="150" placeholder="mi-organizacion o https://dev.azure.com/mi-organizacion" value="${escape(c.organization)}" autocomplete="off"></label>
      <label class="form-field">Acceso<select name="authentication"><option value="interactive">Iniciar sesión con Microsoft</option><option value="azcli" ${c.authentication === 'azcli' ? 'selected' : ''}>Usar mi sesión de Azure CLI</option></select></label>
      ${connectionField('project', 'Proyecto', c.project)}
      ${connectionField('team', 'Equipo', c.team)}
      <details><summary class="text-muted" style="font-size:14px;cursor:pointer;margin-bottom:14px">Opciones avanzadas</summary><label class="form-field">Tenant de Microsoft Entra (opcional)<input name="tenant" placeholder="Identificador del directorio" value="${escape(c.tenant)}"></label></details>
      <div id="connection-progress" hidden></div>${footer}
    </form>`;
}
function connectionPage() {
  return `<section class="connection-page"><h1>Conectar Azure DevOps</h1>${connectionForm(state.config ?? {}, '<div class="actions"><button class="button primary" type="submit">Conectar e importar ↙</button></div>')}</section>`;
}
function connectionField(name, label, value) {
  return `<div class="form-field connection-field" data-picker="${name}">
    <label for="${name}">${label}</label>
    <div class="connection-picker">
      <div class="connection-control">
        <input id="${name}" name="${name}" required maxlength="200" placeholder="Buscar o escribir ${label.toLowerCase()}…" value="${escape(value)}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${name}-options" aria-describedby="${name}-status">
        <span class="spinner" aria-hidden="true" hidden></span>
        <button class="connection-toggle" type="button" aria-label="Mostrar ${name === 'project' ? 'proyectos' : 'equipos'}" aria-controls="${name}-options" tabindex="-1">⌄</button>
      </div>
      <div class="connection-dropdown" hidden>
        <div id="${name}-options" class="connection-options" role="listbox" aria-label="${label}"></div>
        <p class="connection-empty" hidden></p>
        <button type="button" class="connection-refresh">Actualizar lista</button>
      </div>
    </div>
    <small id="${name}-status" class="connection-status" role="status" aria-live="polite"></small>
  </div>`;
}
const getConfig = () => Object.fromEntries(new FormData($('#connection-form')));
function setupConnectionPickers() {
  connectionPickerEvents.abort();
  connectionPickerEvents = new AbortController();
  const form = $('#connection-form');
  const pickers = {};
  const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');
  for (const name of ['project', 'team']) {
    const field = $(`[data-picker="${name}"]`, form), input = $('input', field);
    const dropdown = $('.connection-dropdown', field), list = $('[role="listbox"]', field);
    const note = $('.connection-status', field), toggle = $('.connection-toggle', field);
    const empty = $('.connection-empty', field), spinner = $('.spinner', field);
    const kind = name === 'project' ? 'projects' : 'teams';
    const plural = name === 'project' ? 'proyectos' : 'equipos';
    let items = null, visible = [], active = -1, loading = false;
    const message = (text, error = false) => {
      note.textContent = text;
      note.classList.toggle('error', error);
    };
    const close = () => {
      dropdown.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      active = -1;
    };
    const highlight = index => {
      active = index;
      [...list.children].forEach((option, i) => option.classList.toggle('active', i === active));
      if (active < 0) input.removeAttribute('aria-activedescendant');
      else {
        input.setAttribute('aria-activedescendant', list.children[active].id);
        list.children[active].scrollIntoView({ block: 'nearest' });
      }
    };
    const open = (filter = '') => {
      Object.values(pickers).forEach(picker => picker.close());
      visible = (items || []).filter(item => normalize(item).includes(normalize(filter.trim())));
      list.innerHTML = visible.map((item, i) => `<div id="${name}-option-${i}" class="connection-option" role="option" aria-selected="${item === input.value}" data-index="${i}"><span>${escape(item)}</span>${item === input.value ? '<span aria-hidden="true">✓</span>' : ''}</div>`).join('');
      empty.hidden = visible.length > 0;
      empty.textContent = items?.length ? 'Sin coincidencias.' : `No se encontraron ${plural}.`;
      dropdown.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };
    const lookup = async () => {
      if (pending || loading) return;
      const organization = form.elements.organization;
      if (!organization.reportValidity()) return;
      if (name === 'team' && !pickers.project.input.reportValidity()) return;
      const config = getConfig();
      Object.values(pickers).forEach(picker => picker.close());
      loading = true;
      field.setAttribute('aria-busy', 'true');
      spinner.hidden = false;
      toggle.hidden = true;
      message(`Cargando ${plural}…`);
      const operationId = crypto.randomUUID();
      const stopFollowing = followOperation(operationId, progress => { if (loading) message(`Cargando ${plural}… ${activitySummary(progress)}`); });
      try {
        const data = await request(`/api/${kind}`, { config, operationId });
        items = [...new Set(data[kind].map(item => item.name))].sort((a, b) => a.localeCompare(b, 'es'));
        message(items.length ? '' : `No hay ${plural} disponibles. Comprueba el acceso o escribe el nombre.`);
        input.focus();
        open();
      } catch (error) {
        items = null;
        message(`No se pudieron cargar los ${plural}: ${error.message} Abre el desplegable para reintentar.`, true);
        input.focus();
      } finally {
        stopFollowing();
        loading = false;
        field.setAttribute('aria-busy', 'false');
        spinner.hidden = true;
        toggle.hidden = false;
        updateAvailability();
      }
    };
    const show = () => {
      if (pending || input.disabled) return;
      if (items === null) void lookup();
      else open();
    };
    const select = index => {
      if (visible[index] === undefined) return;
      const changed = input.value !== visible[index];
      input.value = visible[index];
      close();
      if (changed && name === 'project') pickers.team.reset();
      updateAvailability();
      input.focus();
    };
    pickers[name] = { input, toggle, close, reset() {
      items = null;
      input.value = '';
      close();
      message('');
    } };
    input.addEventListener('click', show);
    toggle.addEventListener('click', () => {
      if (dropdown.hidden) { input.focus(); show(); }
      else { close(); input.focus(); }
    });
    input.addEventListener('input', () => {
      if (name === 'project') pickers.team.reset();
      updateAvailability();
      if (items !== null) open(input.value);
    });
    input.addEventListener('keydown', event => {
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        if (dropdown.hidden) { show(); return; }
        if (visible.length) highlight(active < 0 ? (event.key === 'ArrowDown' ? 0 : visible.length - 1) : (active + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length);
      } else if (event.key === 'Enter' && !dropdown.hidden) {
        event.preventDefault();
        if (active >= 0) select(active);
        else close();
      } else if (event.key === 'Escape' && !dropdown.hidden) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    });
    list.addEventListener('mousedown', event => event.preventDefault());
    list.addEventListener('click', event => {
      const option = event.target.closest('[data-index]');
      if (option && !pending) select(Number(option.dataset.index));
    });
    $('.connection-refresh', field).addEventListener('click', lookup);
    field.addEventListener('focusout', event => { if (!field.contains(event.relatedTarget)) close(); });
  }
  function updateAvailability() {
    for (const [name, picker] of Object.entries(pickers)) {
      const ready = !!form.elements.organization.value.trim() && (name === 'project' || !!pickers.project.input.value.trim());
      picker.input.disabled = picker.toggle.disabled = pending || !ready;
      if (!ready) {
        picker.close();
        $(`#${name}-status`, form).textContent = '';
      }
    }
  }
  for (const name of ['organization', 'authentication', 'tenant']) {
    form.elements[name].addEventListener(name === 'authentication' ? 'change' : 'input', () => {
      Object.values(pickers).forEach(picker => picker.reset());
      updateAvailability();
    });
  }
  // Close on pointer clicks outside a picker, including non-focusable text.
  document.addEventListener('click', event => {
    Object.entries(pickers).forEach(([name, picker]) => {
      if (!event.target.closest(`[data-picker="${name}"]`)) picker.close();
    });
  }, { signal: connectionPickerEvents.signal });
  updateAvailability();
}
async function importWithProgress(target, existing = null, start = null) {
  const importId = existing?.id || crypto.randomUUID();
  const isImport = start?.path==='/api/import' || !start && (!existing || existing.path === '/api/import');
  let finish, fail;
  const completion = existing ? new Promise((resolve, reject) => { finish = resolve; fail = reject; }) : null;
  const controller = new AbortController();
  let stopped = false, timer;
  if ($('#modal-error')) $('#modal-error').hidden = true;
  target.hidden = false;
  target.className = 'import-progress';
  target.innerHTML = `<div class="import-progress-heading"><span class="spinner" aria-hidden="true"></span><strong>Importando equipo</strong></div><p class="import-progress-phase" role="status" aria-live="polite">Conectando con Azure DevOps. Completa el acceso de Microsoft si se solicita.</p><p class="operation-now"></p><ul class="import-progress-counts" aria-label="Datos obtenidos"></ul><small class="import-progress-note">Los elementos detectados pueden aumentar al encontrar tareas hijas.</small><small class="import-progress-connection" role="status"></small><small class="import-progress-time"></small><details class="operation-activity" hidden><summary>Qué está pasando</summary><ol></ol></details><button type="button" class="button small" data-cancel-operation>Cancelar consulta</button>`;
  target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const cancelButton = $('[data-cancel-operation]', target);
  if (start) $('.import-progress-heading strong', target).textContent = start.title || 'Consultando permisos';
  if (!isImport) $('.import-progress-note', target).textContent = 'La sesión de Azure puede reutilizarse sin pedir autenticación de nuevo.';
  if (state.mode === 'demo' && ['/api/review', '/api/sync', '/api/upload-capacity', '/api/download-capacity', '/api/refresh-section', '/api/maintenance', '/api/my-iteration', '/api/test-plans', '/api/maintenance-states', '/api/work-item-states', '/api/pr-repositories', '/api/pr-list', '/api/pr-review', '/api/pr-publish', '/api/copilot-status', '/api/jira-refresh', '/api/pipelines', '/api/pipeline-review'].includes(start?.path || existing?.path)) {
    $('.import-progress-phase', target).textContent = 'Preparando la simulación con datos de ejemplo…';
    $('.import-progress-note', target).textContent = 'Esta operación no contacta con Azure DevOps ni con GitHub.';
  }
  cancelButton.addEventListener('click', async () => {
    cancelButton.disabled = true;
    try {
      const response = await fetch('/api/cancel-operation', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neo-CSRF': state.csrf }, body: JSON.stringify({ id: importId }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      $('.import-progress-connection', target).textContent = 'Cancelando la consulta…';
    } catch (error) {
      $('.import-progress-connection', target).textContent = error.message;
    }
  });
  const renderProgress = progress => {
    if (progress.title) $('.import-progress-heading strong', target).textContent = progress.title;
    cancelButton.hidden = existing ? !['/api/jira-refresh', '/api/pr-repositories', '/api/pr-list', '/api/pr-mine', '/api/pr-review', '/api/copilot-status', '/api/refresh-section', '/api/import', '/api/projects', '/api/teams', '/api/security-groups', '/api/security-audit', '/api/maintenance', '/api/my-iteration', '/api/test-plans', '/api/maintenance-states', '/api/work-item-states', '/api/pipelines', '/api/pipeline-review'].includes(existing.path) : progress.cancellable === false && !progress.cancelRequested;
    cancelButton.disabled = progress.cancellable === false || !!progress.cancelRequested;
    const elapsed = progress.startedAt ? Math.floor((Date.now() - progress.startedAt) / 1000) : 0;
    const last = Math.max(progress.updatedAt || 0, progress.activityAt || 0), idle = last ? Math.floor((Date.now() - last) / 1000) : 0;
    $('.import-progress-time', target).textContent = progress.startedAt ? `${Math.floor(elapsed / 60)} min ${elapsed % 60} s en curso${idle >= 15 ? ` · ${idle} s sin actividad nueva` : ''}` : '';
    renderActivity(target, progress);
    $('.import-progress-phase', target).textContent = progress.message;
    const c = progress.counts || {};
    const entries = [
      c.namespacesRead !== undefined && `${c.namespacesRead} / ${c.namespaceTotal} ámbitos consultados`,
      c.resources !== undefined && `${c.resources} recursos encontrados`,
      c.grants !== undefined && `${c.grants} entradas de permisos encontradas`,
      c.issuesFound !== undefined && `${c.issuesFound} functional issues encontrados · ${c.issuesRead} leídos`,
      c.settings !== undefined && 'Configuración obtenida',
      c.members !== undefined && `${c.members} integrantes`,
      c.iterations !== undefined && `${c.iterations} iteraciones`,
      c.iterationsExcluded !== undefined && `${c.iterationsExcluded} iteraciones anteriores excluidas`,
      c.backlogs !== undefined && `${c.backlogs} / ${c.backlogTotal} backlogs leídos`,
      c.iterationsRead !== undefined && `${c.iterationsRead} / ${c.iterations} iteraciones consultadas · ${c.capacities} capacidades obtenidas`,
      c.discovered !== undefined && `${c.discovered} elementos detectados`,
      c.read !== undefined && `${c.read} elementos leídos`,
      c.imported !== undefined && `${c.imported} elementos para importar`,
      c.excluded !== undefined && `${c.excluded} completados o retirados excluidos`,
      c.parents !== undefined && `${c.parents} padres de contexto obtenidos`,
      c.warnings > 0 && `${c.warnings} avisos · algunos datos no se pudieron consultar`,
    ].filter(Boolean);
    $('.import-progress-counts', target).innerHTML = entries.map(text => `<li>${escape(text)}</li>`).join('');
  };
  if (existing) renderProgress(existing);
  const poll = async () => {
    try {
      const response = await fetch(`/api/${existing || start ? 'operation' : 'import-progress'}?id=${encodeURIComponent(importId)}`, { headers: { 'X-Neo-CSRF': state.csrf }, signal: controller.signal });
      if (!response.ok) throw new Error('Progress unavailable');
      const data = await response.json();
      if (stopped) return;
      const progress = existing || start ? data.operation : data.progress;
      if (progress) renderProgress(progress);
      if (existing) {
        if (!progress) fail(new Error('La operación ya no está disponible. Actualiza los datos para comprobar el resultado.'));
        else if (progress.status === 'complete') finish();
        else if (['failed', 'cancelled'].includes(progress.status)) fail(Object.assign(new Error(progress.error || progress.message), { stateReview: progress.stateReview, diagnostics: progress.diagnostics }));
      }
      $('.import-progress-connection', target).textContent = '';
    } catch {
      if (!stopped) $('.import-progress-connection', target).textContent = 'No se pudo actualizar el progreso. Reintentando…';
    } finally {
      if (!stopped) timer = setTimeout(poll, 700);
    }
  };
  const operation = completion || (start ? request(start.path, { ...start.input, operationId: importId }) : request('/api/import', { importId }));
  void poll();
  try {
    const data = await operation;
    $('.import-progress-phase', target).textContent = isImport ? 'Importación completada. Copia local guardada.' : 'Consulta completada.';
    return data;
  } catch (error) {
    target.classList.add('failed');
    $('.import-progress-heading strong', target).textContent = isImport ? 'Importación detenida' : 'Operación detenida';
    $('.import-progress-phase', target).textContent = error.message;
    $('.import-progress-note', target).textContent = `La operación no se ha completado. Puedes volver a intentarlo.${error.diagnostics ? ` Detalle técnico guardado en ${error.diagnostics}.` : ''}`;
    throw error;
  } finally {
    stopped = true;
    clearTimeout(timer);
    controller.abort();
    $('.spinner', target).hidden = true;
    cancelButton.hidden = true;
    $('.import-progress-time', target).textContent = $('.import-progress-time', target).textContent.replace('en curso', 'transcurridos');
    $('.import-progress-connection', target).textContent = '';
  }
}
// What an operation is doing right now: the call it waits for, sign-in steps and
// the requests sent, so a slow query can be told apart from a stuck one.
const clock = at => new Date(at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function activitySummary(progress) {
  const pending = progress?.pendingCall, entries = progress?.activity ?? [], last = entries.at(-1);
  if (pending) {
    const auth = [...entries].reverse().find(entry => entry.at >= pending.startedAt && entry.kind === 'auth');
    return `${auth ? auth.message : `Esperando respuesta de Azure DevOps: ${pending.label}`} · ${Math.floor((Date.now() - pending.startedAt) / 1000)} s`;
  }
  return last ? `${last.message} · hace ${Math.floor((Date.now() - last.at) / 1000)} s` : '';
}
function renderActivity(target, progress) {
  const summary = activitySummary(progress), list = $('.operation-activity ol', target), entries = progress.activity ?? [];
  $('.operation-now', target).textContent = summary ? `Ahora: ${summary}` : '';
  $('.operation-activity', target).hidden = !entries.length;
  $('.operation-activity summary', target).textContent = `Qué está pasando · ${entries.length} paso${entries.length === 1 ? '' : 's'}`;
  const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
  list.innerHTML = entries.map(entry => `<li class="activity-${escape(entry.kind)}"><time>${clock(entry.at)}</time><span>${escape(entry.message)}</span></li>`).join('');
  if (atEnd) list.scrollTop = list.scrollHeight;
}
// Lightweight progress for requests without a progress panel.
function followOperation(id, onProgress) {
  let stopped = false, timer;
  const poll = async () => {
    try {
      const response = await fetch(`/api/operation?id=${encodeURIComponent(id)}`, { headers: { 'X-Neo-CSRF': state.csrf } });
      const data = response.ok ? await response.json() : null;
      if (!stopped && data?.operation) onProgress(data.operation);
    } catch { /* The request itself reports failures. */ }
    if (!stopped) timer = setTimeout(poll, 800);
  };
  timer = setTimeout(poll, 400);
  return () => { stopped = true; clearTimeout(timer); };
}
let recoveringOperation = false;
function showStateReview(review) {
  const normalize = value => value.trim().toLowerCase();
  const states = new Map(review.states.map(item => [normalize(item.name), item]));
  if (!states.has(normalize(review.state))) states.set(normalize(review.state), { name: review.state, category: '' });
  showModal('Revisar estados de importación', `Proyecto ${review.project} · ${review.type}. Indica qué estados deben entrar en la planificación.`, `
    <p>No se ha podido clasificar <strong>${escape(review.state)}</strong>. Tus decisiones se guardarán para este proyecto y tipo de elemento.</p>
    <form id="state-rules-form" data-refresh-all="${review.refreshAll===true}" data-section="${escape(review.section || '')}">${[...states.values()].map((item, index) => {
      const required = normalize(item.name) === normalize(review.state);
      return `<label class="form-field">${escape(item.name)}${required ? ' · pendiente de decidir' : ''}<select name="rule-${index}" data-state="${escape(item.name)}" ${required ? 'required' : ''}><option value="">${required ? 'Elige cómo tratar este estado' : item.category ? `Según Azure (${escape(item.category)})` : normalize(item.name) === 'discarded' ? 'Excluir descartados' : 'Sin decisión guardada'}</option><option value="exclude">Excluir: cerrado o descartado</option><option value="include">Importar: sigue abierto</option></select></label>`;
    }).join('')}</form>
    <details class="state-review-fields" open><summary>Campos del elemento ${taskId(review.item,review)}</summary><div class="table-wrap"><table><thead><tr><th>Campo</th><th>Valor</th></tr></thead><tbody>${Object.entries(review.item.fields).map(([name, value]) => `<tr><td>${escape(name)}</td><td><pre>${escape(typeof value === 'object' ? JSON.stringify(value, null, 2) : value)}</pre></td></tr>`).join('')}</tbody></table></div></details>`,
    '<button class="button" data-action="close">Decidir más tarde</button><button class="button primary" type="submit" form="state-rules-form">Guardar y reintentar importación</button>');
  modal.classList.add('connection-modal');
}
async function resumeOperation() {
  if (recoveringOperation || pending || !state?.operation || !state.busy) return;
  recoveringOperation = true;
  const current = state.operation;
  showModal(current.title || 'Operación en curso', 'Recuperando el estado de la operación que sigue ejecutándose en el servidor.', '<div id="connection-progress"></div>');
  pending = true;
  const enabled = [...document.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
  enabled.forEach(el => el.disabled = true);
  $('#save-status').textContent = current.title || 'Operación en curso';
  try {
    await importWithProgress($('#connection-progress'), current);
    await loadState();
    if (current.path.startsWith('/api/security-')) { await loadSecurity(); tab = 'permissions'; render(); }
    if (current.path === '/api/maintenance') { await loadMaintenance(); if (tab !== 'maintenance') setMaintenanceView('list'); tab = 'maintenance'; render(); }
    if (current.path === '/api/my-iteration') { await loadMyIteration(); tab = 'my-iteration'; render(); }
    if (current.path === '/api/test-plans') { await loadTestPlans(); tab = 'test-plans'; render(); }
    if (current.path === '/api/jira-refresh') { tab = 'jira'; render(); startJiraPolling(); }
    if (current.path.startsWith('/api/pipeline')) { await loadPipelines(); if (current.path === '/api/pipeline-review') { const latest = state.pipelineAnalyses?.[0]; pipelineUi.pipelineId = latest?.pipeline.id ?? null; pipelineUi.analysisId = latest?.id ?? null; } tab = 'pipelines'; render(); }
    if (current.path.startsWith('/api/pr-')) { if (current.path === '/api/pr-review') prUi.reviewId = state.prReviews?.[0]?.id ?? null; tab = 'reviews'; render(); }
    modal.close();
    if (current.path === '/api/import' && state.workspace?.refreshWarnings?.length) showRefreshWarnings();
    else toast('Operación completada. Datos actualizados.');
  } catch (error) {
    await loadState().catch(() => {});
    errorInModal(error);
  } finally {
    pending = false;
    recoveringOperation = false;
    enabled.forEach(el => el.disabled = false);
    $('#save-status').textContent = isPlanningTab() ? savedStatus() : '';
  }
}
async function saveConfig(importNow) {
  const form = $('#connection-form'); if (!form.reportValidity()) return;
  const config = getConfig();
  const inline = !modal.open;
  await request('/api/config', { config }); render();
  if (!importNow) { modal.close(); toast('Configuración guardada. Puedes importar los datos cuando quieras.'); return; }
  // Guardada la conexión, la página deja de ser el formulario: el progreso sigue en un diálogo.
  if (inline) showModal('Importando equipo', `${config.project} / ${config.team}`, '<div id="connection-progress"></div>');
  await importWithProgress($('#connection-progress'));
  modal.close(); selectedIteration = ''; tab = 'configuration'; render(); toast('Equipo importado. Ya puedes preparar la iteración.');
}
// The iteration being planned is remembered per mode and team, whichever it is.
const planningKey = () => `neo-team:planning-iteration:${JSON.stringify([state?.mode ?? '', state?.workspace?.config?.organization ?? '', state?.workspace?.config?.project ?? '', state?.workspace?.config?.team ?? ''])}`;
function chooseIteration(id) {
  selectedIteration = id;
  try { localStorage.setItem(planningKey(), id); } catch { /* Kept for this visit only. */ }
}
function selected() {
  const ws = state.workspace;
  if (!ws) return null;
  const options = planningIterations();
  if (!options.some(i => i.id === selectedIteration)) {
    let remembered = '';
    try { remembered = localStorage.getItem(planningKey()) ?? ''; } catch { /* Without storage the default applies. */ }
    // By default the next iteration is planned: the current one is already under way.
    const kinds=iterationKinds(options), pick=kind=>options.find(i=>kinds.get(i.id)===kind);
    selectedIteration=(options.find(i => i.id === remembered) || pick('next') || pick('future') || pick('current') || options[0])?.id || '';
  }
  return options.find(i => i.id === selectedIteration);
}
// The previous iteration is imported only to be reviewed, never planned.
function planningIterations() { return state.workspace?.iterations.filter(i => !i.past) ?? []; }
// The plan of the iteration follows the same filter as the backlog.
function filtered(items) {
  return items.filter(i => matchesTask(i,backlogQuery)).sort((a,b) => (a.priority ?? 5) - (b.priority ?? 5) || a.id - b.id);
}
const memberName = value => state.workspace?.members.find(m => key(m) === value)?.displayName || (value || 'Sin asignar');
const iterationName = value => state.workspace?.iterations.find(i => i.path === value)?.name || (value === state.workspace?.settings.backlogIteration.path ? 'Backlog' : value);
const pretty = (field,value) => field === 'assignedTo' ? memberName(value) : field === 'iterationPath' ? iterationName(value) : value === null || value === undefined ? 'Sin definir' : ['remainingWork','originalEstimate'].includes(field) ? `${number(value)} h` : String(value);
function planningTree() { return hierarchy(state.workspace.effectiveItems); }
function planningMembers(iterationId=selectedIteration) {
  const ws=state.workspace;
  return ws?.members.filter(member=>hasPlanningCapacity(ws,key(member),iterationId)) ?? [];
}
// Everyone can be chosen; people without capacity in the iteration are marked.
function restrictAssignees(select) {
  const allowed=new Set(planningMembers().map(key));
  for(const option of [...select.options]) if(option.value && !allowed.has(option.value) && state.workspace.members.some(m=>key(m)===option.value)) option.textContent+=' · sin capacidad';
}
// Assigning to someone without capacity is allowed; it is only flagged.
function capacityWarning(owner, iteration=selected()) {
  const member=owner && iteration && state.workspace.members.find(m=>key(m)===owner);
  if (!member) return '';
  const capacity=state.workspace.capacityHours?.[iteration.id]?.[member.id];
  return capacity===0 ? `${member.displayName} no tiene capacidad en ${iteration.name}.` : capacity==null ? `${member.displayName} no tiene capacidad definida en ${iteration.name}.` : '';
}
const plain = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
// Both searches take AND, OR, parentheses, "phrases" and -words (search.js).
function matchesTask(item, text) {
  const title=plain(item.title);
  return matchesQuery(text,term=>{const wanted=term.replace(/^#/,'');return title.includes(wanted) || /^\d+$/.test(wanted) && String(item.id).includes(wanted);});
}
function matchesText(item, text) {
  return matchesQuery(text,plain(`${item.id} #${item.id} ${item.title} ${(item.tags || []).join(' ')} ${item.type}`));
}
// Opens the real work item in Azure DevOps, in the project it belongs to.
function azureLink(item, label='↗', config=null, className='azure-link') {
  const ws=state.workspace;
  if (!(item?.id>0) || !config && ws?.mode!=='azure') return '';
  config ??= ws.sources?.find(s=>s.id===item.sourceId)?.config ?? ws.config;
  if (!config?.organization || !config.project) return '';
  const url=`https://dev.azure.com/${encodeURIComponent(config.organization)}/${encodeURIComponent(config.project)}/_workitems/edit/${item.id}`;
  return `<a class="${className}" href="${escape(url)}" target="_blank" rel="noopener noreferrer" title="Abrir #${item.id} en Azure DevOps" aria-label="Abrir #${item.id} en Azure DevOps">${escape(label)}</a>`;
}
// The task id itself links to the real work item when it exists in Azure DevOps.
function taskId(item, config=null) {
  return azureLink(item, `#${item?.id}`, config, 'task-id-link') || `#${escape(String(item?.id ?? ''))}`;
}
// The available backlog: tasks outside the planned iteration, plus those planned
// from it locally, which stay listed and marked until they are synchronized.
function inAvailableBacklog(item, iteration=selected()) {
  if (!isExecutable(item)) return false;
  if (!iteration || item.iterationPath!==iteration.path) return true;
  const base=state.workspace.items.find(i=>i.id===item.id);
  return !!state.workspace.drafts?.[item.id] && !!base && base.iterationPath!==iteration.path;
}
// Open tasks still in an iteration that has already finished.
function overdueTest(ws=state.workspace) {
  const past=new Set(ws.iterations.filter(i=>i.past || hasEnded(i)).map(i=>i.path));
  return item=>isExecutable(item) && past.has(item.iterationPath) && !isCompleted(item,ws);
}
const childlessTest=tree=>item=>!isExecutable(item) && !item.contextOnly && typeRank(item)<=2 && !tree.nodes.get(item.id)?.children.length;
function backlogFilterTest(filter, iteration=selected()) {
  if (filter==='overdue') { const overdue=overdueTest(); return item=>inAvailableBacklog(item,iteration) && overdue(item); }
  if (filter==='childless') return childlessTest(planningTree());
  return null;
}
function treeView({ availableOnly = false, search = query, filter = '' } = {}) {
  const ws=state.workspace, tree=planningTree(), iteration=selected(), quick=availableOnly && backlogFilterTest(filter,iteration);
  const matches=new Set();
  // The available backlog filters tasks by their own name (or #id); their parents
  // are still shown for context. Elsewhere, a matching branch shows its descendants.
  for (const item of ws.effectiveItems) {
    if (availableOnly ? matchesTask(item,search) : matchesText(item,search) || ancestors(item.id,tree).some(parent=>matchesText(parent,search))) matches.add(item.id);
  }
  const include=item=>{
    if (!matches.has(item.id)) return false;
    // Open branches are shown even without available tasks (a new story, say), so
    // the whole hierarchy is visible; while filtering, only branches with matches.
    if (quick) return quick(item);
    if (availableOnly) return isExecutable(item) ? inAvailableBacklog(item,iteration) : !search.trim() && !item.contextOnly;
    return true;
  };
  const roots=filterHierarchy(tree.roots,include);
  function nodeHtml(node,depth) {
    const type=`<span class="node-type kind-${typeRank(node)}">${escape(node.type)}</span>`;
    if (!isExecutable(node)) {
      return `<details class="hierarchy-branch" data-node="${node.id}" ${search || quick || !collapsed.has(node.id) ? 'open' : ''}><summary><span class="branch-chevron">›</span>${type}<span class="branch-title">${node.project ? `<small class="pill">${escape(node.project)}</small> ` : ''}${escape(node.title)} <small>${taskId(node)}${node.contextOnly ? ' · contexto' : ''}</small>${node.modified ? `<span class="pill changed">${pendingLabel(node)}</span>` : ''}</span><button class="button small" data-action="create" data-parent="${node.id}" aria-label="Crear hijo de ${escape(node.title)}">+</button><button class="button small" data-action="edit" data-task="${node.id}">Editar</button></summary><div class="hierarchy-children">${node.children.map(child=>nodeHtml(child,depth+1)).join('') || '<p class="branch-empty">Sin tareas o bugs disponibles en esta rama.</p>'}</div></details>`;
    }
    const effort=node.remainingWork != null ? `${number(node.remainingWork)} h` : node.points != null ? `${number(node.points)} pts` : availableOnly ? '' : 'Sin estimar';
    const estimate=availableOnly ? estimateIndicator(missingEstimateLabel(node,estimateFields(ws,node))) : '';
    const planned=availableOnly && iteration && node.iterationPath===iteration.path;
    const status=planned ? (node.assignedTo ? `Asignada a ${memberName(node.assignedTo)}` : `En ${iteration.name}, sin responsable`) : iterationName(node.iterationPath);
    const contents=`<div class="leaf-copy"><div class="leaf-meta">${type}<span>${taskId(node)}</span>${estimate}${node.project ? `<span class="pill">${escape(node.project)}</span>` : ''}${node.modified ? `<span class="pill changed">${pendingLabel(node)}</span>` : ''}</div><button class="leaf-title" data-action="edit" data-task="${node.id}">${escape(node.title)}</button><span class="leaf-status">${escape(status)}${!planned && node.assignedTo ? ` · ${escape(memberName(node.assignedTo))}` : ''}</span></div>${effort ? `<span class="effort">${effort}</span>` : ''}${duplicateButton(node)}${availableOnly ? assignActiveButton(node) : ''}`;
    const leaf=`<div class="hierarchy-leaf ${planned ? 'planned-local' : ''}" draggable="true" data-drag-task="${node.id}">${contents}</div>`;
    return leaf + (node.children.length ? `<div class="hierarchy-children">${node.children.map(child=>nodeHtml(child,depth+1)).join('')}</div>` : '');
  }
  const empty=quick && !search.trim() ? `<div class="empty-result" role="status"><p>${filter==='overdue' ? 'No hay tareas abiertas en iteraciones pasadas.' : 'No hay elementos sin hijos.'}</p><button class="button small" data-action="backlog-filter" data-filter="${filter}">Quitar filtro</button></div>` : search.trim() ? `<div class="empty-result" role="status"><p>No hay tareas que coincidan con «${escape(search)}».</p><button class="button small" data-action="clear-task-search" data-search="${availableOnly ? 'backlog' : 'hierarchy'}">Limpiar búsqueda</button></div>` : '<div class="empty-result">No hay tareas para esta selección.</div>';
  if (!ws.sources) return roots.map(node=>nodeHtml(node,0)).join('') || empty;
  // With several projects, each project is the top parent of its own backlog.
  const projects=ws.sources.map(source=>{
    const own=roots.filter(node=>node.sourceId===source.id);
    if (!own.length) return '';
    return `<details class="hierarchy-branch project-branch" data-project="${escape(source.id)}" ${search || quick || !collapsed.has(`project:${source.id}`) ? 'open' : ''}><summary><span class="branch-chevron">›</span><span class="node-type kind-project">Proyecto</span><span class="branch-title">${escape(source.config.project)} <small>${escape(source.config.team)}</small></span></summary><div class="hierarchy-children">${own.map(node=>nodeHtml(node,1)).join('')}</div></details>`;
  }).join('');
  const unknown=roots.filter(node=>!ws.sources.some(source=>source.id===node.sourceId)).map(node=>nodeHtml(node,0)).join('');
  return projects+unknown || empty;
}
function hierarchyView() {
  return `<section class="hierarchy-surface"><div class="hierarchy-toolbar"><input class="search" id="search" aria-label="Buscar en el backlog" placeholder="Buscar rama o tarea" value="${escape(query)}"><button class="button small" data-action="expand-tree">Expandir</button><button class="button small" data-action="collapse-tree">Plegar</button></div><div id="hierarchy-content">${treeView()}</div></section>`;
}
function sectionRefreshButton() {
  const section=({iteration:'iterations',capacity:'capacity',hierarchy:'tasks'})[tab];
  if(section==='capacity') return capacityControls();
  if(!section || state.workspace?.mode!=='azure') return '';
  const label=({iterations:'iteraciones',capacity:'capacidad',tasks:'tareas y jerarquía'})[section];
  const at=state.workspace.refreshedAt?.[section];
  return `<div class="workspace-controls"><button class="button small" data-action="refresh-section" data-section="${section}">Actualizar ${label}</button><small class="text-muted">Solo ${label}${at ? ' · '+new Date(at).toLocaleTimeString('es') : ''}</small></div>`;
}
function stepView() {
  return `${sectionRefreshButton()}${assistantView()}${stepContent()}`;
}
// Each planning tab has its own AI prompt. Copilot only gets the tools of that tab,
// which search and change the local copy; its changes stay pending like any other.
// The tabs with their own AI; the prompt is left open to whatever the person asks.
const ASSISTANT_HINTS={configuration:'Pide a la IA…',iteration:'Pide a la IA…',capacity:'Pide a la IA…',planning:'Pide a la IA…'};
const assistantUi={};
const assistantOf=which=>assistantUi[`${state.mode}|${which}`] ??= {draft:'',history:[],running:false};
function assistantOutput(ui) {
  if (ui.running) return `<div class="assistant-status" role="status"><span class="spinner" aria-hidden="true"></span><span>${escape(ui.status || 'Preguntando a GitHub Copilot…')}</span><button type="button" class="button small subtle" data-assistant-cancel data-cancel-operation>Cancelar</button></div>`;
  if (!ui.asked) return '';
  const changes=ui.changes?.length ? `<ul class="assistant-changes" aria-label="Cambios guardados en local">${ui.changes.map(line=>`<li>${escape(line)}</li>`).join('')}</ul>` : '';
  return `<div class="assistant-answer ${ui.error ? 'failed' : ''}"><div class="assistant-answer-head"><span class="assistant-asked">${escape(ui.asked)}</span><button type="button" class="close" data-action="assistant-clear" aria-label="Cerrar la respuesta">×</button></div>${ui.error ? `<p class="inline-error">${escape(ui.error)}</p>` : `<p class="assistant-reply">${escape(ui.reply)}</p>`}${changes}</div>`;
}
// The model and the effort that answer the tabs' prompts; the account's models are checked once, in the background.
let assistantModels=null;
function assistantChoice() {
  // Only the selectors are redrawn, so whoever is typing the prompt keeps writing.
  if (state.mode!=='demo' && !prUi.copilot && !assistantModels && !state.busy) {
    assistantModels=send('/api/copilot-status',{}).then(({response,data})=>{
      if (!response?.ok || !data.copilot || prUi.copilot) return;
      prUi.copilot=data.copilot;
      const box=$('[data-ai-choice="assistant"]');
      if (!box) return;
      box.outerHTML=assistantChoice();
      fitCapacityGrid();
    }).catch(()=>{});
  }
  return aiChoice({ attrs:'data-ai-choice="assistant"', models:prUi.copilot?.models ?? [], model:state.assistantModel ?? '', effort:state.assistantEffort ?? '', automatic:prUi.copilot?.defaultModel ?? null, name:'de la IA de esta pestaña', disabled:state.mode==='demo' });
}
function assistantView() {
  if (!ASSISTANT_HINTS[tab]) return '';
  const ui=assistantOf(tab);
  return `<section class="assistant" aria-label="IA de esta pestaña"><form id="assistant-form" class="assistant-form" data-tab="${tab}"><span class="assistant-mark" aria-hidden="true">✦</span><input id="assistant-prompt" name="prompt" maxlength="2000" autocomplete="off" placeholder="${escape(ASSISTANT_HINTS[tab])}" aria-label="Petición a la IA, solo sobre esta pestaña" value="${escape(ui.draft)}" ${ui.running ? 'disabled' : ''}>${assistantChoice()}<button type="submit" class="button small primary" ${ui.running ? 'disabled' : ''} title="Solo cambia esta pestaña y en local: los cambios quedan pendientes de sincronizar">Pedir</button></form><div id="assistant-output">${assistantOutput(ui)}</div></section>`;
}
function updateAssistant(which) {
  if (tab===which && $('#assistant-output')) {
    $('#assistant-output').innerHTML=assistantOutput(assistantOf(which));
    fitCapacityGrid();
  }
}
async function askAssistant(form) {
  const which=form.dataset.tab, ui=assistantOf(which), prompt=ui.draft.trim();
  if (!prompt || ui.running) return;
  const operationId=crypto.randomUUID();
  Object.assign(ui,{running:true,operationId,status:'',asked:prompt,reply:'',changes:[],error:''});
  updateAssistant(which);
  const stop=followOperation(operationId,progress=>{ui.status=progress.message;updateAssistant(which);});
  try {
    const {assistant}=await request('/api/assistant',{tab:which,prompt,history:ui.history,iterationId:selectedIteration,operationId});
    Object.assign(ui,{draft:'',reply:assistant.reply,changes:assistant.changes,history:[...ui.history,{prompt,reply:assistant.reply}].slice(-4)});
    if (assistant.select) { chooseIteration(assistant.select); planningPeriod=null; activePlanningMember=null; previousShown=null; }
    if (assistant.changes.length) review=null;
  } catch (error) { ui.error=error.message; }
  finally { stop(); ui.running=false; render(); }
  if (tab===which) $('#assistant-prompt')?.focus({preventScroll:true});
}
async function cancelAssistant() {
  const ui=assistantOf(tab);
  if (!ui.running) return;
  ui.status='Cancelando…'; updateAssistant(tab);
  await fetch('/api/cancel-operation',{method:'POST',headers:{'Content-Type':'application/json','X-Neo-CSRF':state.csrf},body:JSON.stringify({id:ui.operationId})}).catch(()=>{});
}
function stepContent() {
  const iteration=selected();
  if (tab==='configuration') return configurationView(state);
  if (tab==='iteration') return iterationView();
  if (tab==='capacity') return capacityView();
  if (tab==='planning') return plannerView();
  if (PLANNING_JIRA_TABS[tab]) { pjUi=planningJiraUi(); return planningJiraView(tab,state,pjUi); }
  if (!iteration) return hierarchyView();
  return board(iteration,state.workspace.effectiveItems.filter(i=>isExecutable(i) && i.iterationPath===iteration.path));
}
function stepTabs() {
  const open=previousTasks().tasks.filter(t=>t.status==='open').length;
  const steps=[['configuration','Configuración'],['iteration','Iteración'],['capacity','Capacidad'],['planning','Tareas',open],['estimates','Estimación'],['development','Desarrollo']];
  return `<nav class="step-tabs" aria-label="Planificación">${steps.map(([id,label,count])=>`<button class="step-tab ${tab===id ? 'active' : ''}" data-action="tab" data-tab="${id}" ${tab===id ? 'aria-current="page"' : ''}>${label}${count ? `<small aria-label="${count} sin decidir">${count}</small>` : ''}</button>`).join('')}</nav>`;
}
// Step 1: the iteration being planned. Every later step works on it.
// Finished, current, the one right after it, and later ones, each with its own colour.
function iterationKinds(iterations) {
  const day=value=>String(value ?? '').slice(0,10), current=currentIteration(state.workspace?.iterations ?? iterations), start=day(current?.attributes?.startDate);
  const after=start ? [...iterations].filter(i=>day(i.attributes?.startDate)>start).sort((a,b)=>day(a.attributes.startDate).localeCompare(day(b.attributes.startDate))) : [];
  return new Map(iterations.map(i=>[i.id,i.id===current?.id ? 'current' : i===after[0] ? 'next' : after.includes(i) ? 'future' : hasEnded(i) ? 'past' : 'other']));
}
const iterationKindLabel={past:'Anterior',current:'En curso',next:'Siguiente',future:'Futura',other:'Iteración'};
function iterationView() {
  const ws=state.workspace, selectedOne=selected();
  if (!ws) return '<div class="empty-result">Importa un equipo con iteraciones para empezar a planificar.</div>';
  const iterations=[...new Map(planningIterations().map(i=>[iterationRange(i),i])).values()], kinds=iterationKinds(iterations);
  return `<section class="iteration-step"><div class="iteration-options">${finishedIterations()}${iterations.map(i=>{
    const planned=ws.effectiveItems.filter(item=>isExecutable(item) && item.iterationPath===i.path).length, kind=kinds.get(i.id), active=i.id===selectedOne?.id;
    const [startDate,finishDate]=iterationRange(i).split('/');
    const missing=ws.sources && !datesProblem(startDate,finishDate) ? missingIterationProjects(startDate,finishDate).length : 0;
    const card=`<button type="button" class="iteration-option kind-${kind} ${active ? 'active' : ''}" data-action="choose-iteration" data-iteration="${escape(i.id)}" aria-pressed="${active}"><span class="iteration-tags"><span class="iteration-when">${iterationKindLabel[kind]}</span></span><strong>${escape(proposedName(i))}</strong><span>${date(i.attributes?.startDate)} — ${date(i.attributes?.finishDate)}</span><small>${planned} tarea${planned===1 ? '' : 's'} planificada${planned===1 ? '' : 's'}</small></button>`;
    return missing ? `<div class="iteration-project-option">${card}<button type="button" class="button small" data-action="new-iteration" data-start-date="${startDate}" data-finish-date="${finishDate}">Crear en ${plural(missing,'proyecto pendiente','proyectos pendientes')}</button></div>` : card;
  }).join('')}${newIterationCard()}</div>${namingSection()}</section>`;
}
// One global criterion, with a complete expandable history for each project.
const namingSources=()=>state.workspace.sources ?? [{id:null,config:state.workspace.config,iterations:state.workspace.iterations,projectIterations:state.workspace.projectIterations,settings:state.workspace.settings}];
const namingId=source=>source.id ?? 'single';
let namingDrafts={}, namingFocus=null;
const namingExpanded=new Set();
document.addEventListener('toggle',event=>{const id=event.target.dataset?.namingProject;if(id) event.target.open ? namingExpanded.add(id) : namingExpanded.delete(id);},true);
// With one project the server knows its key; with several, each goes by its own.
const savedTemplate=()=>state.iterationTemplate ?? Object.values(state.iterationTemplates ?? {})[0] ?? null;
const namingTemplate=()=>{
  const saved=namingDrafts.global ?? savedTemplate();
  if (saved!==null) return calendarTemplate(saved);
  const [source]=namingSources(), iterations=source.projectIterations ?? source.iterations, last=latestIteration(iterations);
  return calendarTemplate(guessTemplate(last?.name,sequence(iterations).position,last?.attributes?.startDate));
};
const namingTemplates=()=>({template:namingTemplate()});
const namingNumbering=()=>globalNumbers(namingSources());
const namingPlans=()=>{const numbering=namingNumbering();return namingSources().map(source=>{
  const iterations=source.projectIterations ?? source.iterations;
  const template=namingTemplate(), proposals=projectDateProposals(source,namingSources(),template);
  const plan=renamePlan(iterations,template,localDay(),numbering.forIterations(iterations));
  plan.rows=plan.rows.map(row=>({...row,dateProposal:proposals.get(row.id)})).sort((a,b)=>{
    const first=a.startDate || a.dateProposal?.startDate || '',second=b.startDate || b.dateProposal?.startDate || '';
    return second.localeCompare(first) || a.from.localeCompare(b.from,'es',{numeric:true});
  });
  return {source,plan};
});};
const proposedName=i=>!i.attributes?.startDate ? i.name : sprintName(namingTemplate(),{startDate:String(i.attributes?.startDate ?? '').slice(0,10),finishDate:String(i.attributes?.finishDate ?? '').slice(0,10),number:namingNumbering().numbers.get(iterationRange(i))});
const namingKind={past:'Anterior',current:'En curso',next:'Siguiente',other:'Sin fechas'};
// One line per iteration: its name now and after, and its dates. Proposed dates for
// undated ones are dashed; the reasoning behind each row is on hover.
function namingRows(plan, source) {
  const { config }=source;
  const showCountedWeeks=hasWeekTokens(namingTemplate());
  const canRename=canRenameSource(source);
  const tree=source.projectIterations ?? [];
  const protectedPaths=[source.settings?.backlogIteration?.path,source.settings?.defaultIteration?.path].filter(Boolean).map(path=>path.toLowerCase());
  const parentPaths=new Set(tree.map(i=>i.path.slice(0,i.path.lastIndexOf('\\')).toLowerCase()));
  const deletable=new Set(tree.filter(i=>relativePath(i.path) && !i.hasChildren && !parentPaths.has(i.path.toLowerCase()) && !protectedPaths.includes(i.path.toLowerCase())).map(i=>i.id));
  const calendar=new Intl.DateTimeFormat('es',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const endpoint=value=>{
    if (datesProblem(value,value)) return '<span class="date-missing">Sin fecha válida</span>';
    const week=String(isoWeek(value)).padStart(2,'0');
    return `<time datetime="${value}">${calendar.format(new Date(value))}</time> <span class="naming-week">(semana ISO ${week} de ${isoWeekYear(value)})</span>`;
  };
  const range=(start,finish)=>`${endpoint(start)} — ${endpoint(finish)}`;
  const weekLabel=value=>`${String(isoWeek(value)).padStart(2,'0')} de ${isoWeekYear(value)}`;
  return plan.rows.map(row=>{
    let names=`<strong>${escape(row.from)}</strong>`;
    if (row.changed) {
      const diff=diffIterationName(row.from,row.to);
      const before=diff.filter(part=>part.kind!=='added').map(({kind,text})=>kind==='removed' ? `<del>${escape(text)}</del>` : escape(text)).join('');
      const after=diff.filter(part=>part.kind!=='removed').map(({kind,text})=>kind==='added' ? `<ins>${escape(text)}</ins>` : escape(text)).join('');
      const link=state.mode==='azure' && config.organization && config.team ? taskboardUrl(config,[config.project,row.from].join('\\')) : '';
      const currentName=link ? `<a class="naming-link naming-diff" href="${escape(link)}" target="_blank" rel="noopener noreferrer" title="Abrir el sprint en Azure DevOps">${before}</a>` : `<span class="naming-diff">${before}</span>`;
      names=`${currentName}<span aria-hidden="true">→</span><strong class="naming-diff">${after || '—'}</strong>`;
    }
    const originalDates=row.startDate || row.finishDate ? `<span>${range(row.startDate,row.finishDate)}</span>` : '';
    const proposedDates=row.dateProposal?.startDate ? `<span class="date-proposal">Fechas propuestas · ${range(row.dateProposal.startDate,row.dateProposal.finishDate)}</span>` : '';
    const weeks=showCountedWeeks ? iterationWeeks(row.startDate,row.finishDate) : [];
    const first=weeks[0], last=weeks.at(-1);
    const counted=first && (weekLabel(first)!==weekLabel(row.startDate) || weekLabel(last)!==weekLabel(row.finishDate))
      ? `<span>Semanas para el nombre · ${weekLabel(first)}${first===last ? '' : ` — ${weekLabel(last)}`}</span>` : '';
    const dates=originalDates+counted+proposedDates || '<span class="date-missing">Sin fechas</span>';
    const remove=state.mode==='azure' && deletable.has(row.id) ? `<button type="button" class="button small danger" data-action="iteration-delete-open" data-project="${escape(config.project)}" data-iteration="${escape(row.id)}" aria-label="Borrar ${escape(row.from)}">Borrar</button>` : '';
    const rename=row.changed && canRename ? `<button type="button" class="button small" data-action="naming-apply" data-scope="iteration" data-project="${escape(config.project)}" data-iteration="${escape(row.id)}" aria-label="Renombrar ${escape(row.from)}">Renombrar</button>` : '';
    const applyDates=state.mode==='azure' && canRename && row.dateProposal?.status==='proposed'
      ? `<button type="button" class="button small" data-action="iteration-dates-review" data-project="${escape(config.project)}" data-iteration="${escape(row.id)}" aria-label="Aplicar fechas a ${escape(row.from)}">Aplicar fechas</button>` : '';
    const dateProblem=row.dateProposal && row.dateProposal.status!=='proposed' && (row.dateProposal.status==='conflict' || !source.projectIterations?.find(i=>i.id===row.id)?.hasChildren)
      ? `<small>${escape(row.dateProposal.explanation)}</small>` : '';
    return `<li class="naming-row kind-${row.kind==='next' ? 'future' : row.kind} ${row.changed ? 'changed' : ''} ${row.problem ? 'invalid' : ''}" title="${escape(row.dateProposal?.explanation ?? row.explanation ?? '')}"><span class="iteration-when">${namingKind[row.kind]}</span><span class="naming-names">${names}${rename}${applyDates}${remove}</span><span class="naming-dates">${dates}</span>${row.problem ? `<small role="alert">${escape(row.problem)}</small>` : dateProblem}</li>`;
  }).join('');
}
// What the pattern gives the next iteration, so the input shows its effect as it is typed.
function namingExample() {
  const iterations=state.workspace.iterations ?? namingSources()[0].iterations, numbers=namingNumbering().numbers, next=nextDates(iterations);
  return next?.startDate ? sprintName(namingTemplate(),{startDate:next.startDate,finishDate:next.finishDate,number:numbers.get(`${next.startDate}/${next.finishDate}`) ?? Math.max(0,...numbers.values())+1}) : '';
}
function canRenameSource(source) {
  const workspace=state.workspace;
  return (state.mode==='demo' || !!source.projectIterations) &&
    !Object.keys(workspace.drafts ?? {}).length && !Object.keys(workspace.capacityDrafts ?? {}).length && !workspace.pendingComments?.length;
}
function namingProjectActions(source, plan) {
  if (!canRenameSource(source)) return '';
  const project=escape(source.config.project);
  const rename=plan.rows.some(row=>row.changed) ? `<button type="button" class="button small" data-action="naming-apply" data-scope="team" data-project="${project}">Renombrar equipo · ${escape(source.config.team)}</button><button type="button" class="button small" data-action="naming-apply" data-scope="project" data-project="${project}">Renombrar proyecto</button>` : '';
  const count=state.mode==='azure' ? plan.rows.filter(row=>row.dateProposal?.status==='proposed').length : 0;
  const dates=count ? `<button type="button" class="button small" data-action="iteration-dates-review" data-scope="project" data-project="${project}">Aplicar fechas al proyecto (${count})</button>` : '';
  return rename || dates ? `<div class="actions naming-project-actions">${rename}${dates}</div>` : '';
}
function namingSection() {
  const plans=namingPlans(), changes=plans.reduce((sum,{plan})=>sum+plan.renames.length,0), problem=plans.find(({plan})=>plan.problem);
  const unsaved=namingTemplate()!==savedTemplate() && (namingDrafts.global!==undefined || savedTemplate()!==null);
  const reasons=renameBlockReasons(plans,{...state.workspace,mode:state.mode});
  const projects=plans.map(({source,plan})=>`<details class="naming-project" data-naming-project="${escape(namingId(source))}" ${namingExpanded.has(namingId(source)) ? 'open' : ''}><summary><span>${escape(source.config.project)}</span><span class="naming-status ${plan.renames.length ? 'pending' : 'ok'}">${plan.renames.length ? `${plan.renames.length} por renombrar` : '<span aria-label="Al día">✓</span>'}</span></summary>${!source.projectIterations && state.mode!=='demo' ? '<p role="status">Histórico pendiente de descargar. Actualiza las iteraciones para leer el árbol completo del proyecto.</p>' : ''}${namingProjectActions(source,plan)}<ol class="naming-rows">${namingRows(plan,source)}</ol></details>`).join('');
  const actions=`${unsaved ? `<button type="button" class="button small" data-action="naming-save" ${problem ? 'disabled' : ''}>Guardar</button>` : ''}${changes || problem ? `<button type="button" class="button small primary" data-action="naming-apply" data-scope="global" ${reasons.length ? 'disabled aria-describedby="naming-disabled-reason"' : ''}>Renombrar en todos los proyectos${changes ? ` (${changes})` : ''}</button>${reasons.length ? `<small id="naming-disabled-reason" role="status">${reasons.map(escape).join('<br>')}</small>` : ''}` : ''}`;
  return `<section class="iteration-naming" aria-label="Nombre de las iteraciones"><div class="naming-head"><h3>Nombre de las iteraciones</h3><button type="button" class="icon-button" data-action="refresh-section" data-section="iterations" title="Actualizar histórico completo" aria-label="Actualizar histórico completo">↻</button></div><div class="naming-editor"><input data-naming="global" value="${escape(namingDrafts.global ?? namingTemplate())}" maxlength="255" aria-label="Patrón de nombres para todos los proyectos"><span class="naming-example" aria-live="polite" title="Siguiente iteración"><span aria-hidden="true">→</span><strong>${escape(namingExample()) || '—'}</strong></span></div><span class="iteration-tokens">${SPRINT_TOKENS.map(token=>`<button type="button" data-action="iteration-token" data-token="${token}" title="Añadir ${token}">${token}</button>`).join('')}</span>${projects}<div class="naming-actions" id="naming-actions">${actions}</div></section>`;
}
function namingInput(el) {
  namingDrafts[el.dataset.naming]=el.value;namingFocus=el.dataset.naming;
  const position=el.selectionStart;
  render();
  const input=$(`[data-naming="${CSS.escape(namingFocus)}"]`);
  input?.focus();input?.setSelectionRange(position,position);
}
async function saveNaming() {
  await request('/api/iteration-templates',namingTemplates());
  namingDrafts={};render();toast('Criterio fijado para las nuevas iteraciones.');
}
async function checkNaming(el) {
  const {scope:kind,project,iteration:iterationId}=el.dataset;
  const {result}=await runOperation('/api/iteration-rename-check', {...namingTemplates(),scope:{kind,project,iterationId}}, 'Revisar nombres', 'Comprobando nombres y equipos afectados.');
  const body=result.projects.map(({project,changes})=>`<section class="review-item"><h3>${escape(project)}</h3><ul>${changes.map(({from,to,teams})=>`<li>${escape(from)} → <strong>${escape(to)}</strong>${teams.length ? `<br><small>También la usan ${escape(teams.join(', '))}</small>` : ''}</li>`).join('')}</ul></section>`).join('');
  const titles={global:'Todos los proyectos',project:'Proyecto completo',team:`Equipo · ${result.projects[0]?.team ?? ''}`,iteration:'Una iteración'};
  showModal('Confirmar renombrado',titles[kind],body,
    `<button type="button" class="button" data-action="close">Cancelar</button><button type="button" class="button primary" data-action="naming-confirm" data-review="${escape(result.reviewId)}">${state.mode==='demo' ? 'Renombrar en el ejemplo' : 'Renombrar en Azure DevOps'}</button>`);
}
async function confirmNaming(el) {
  const {result}=await runOperation('/api/iteration-rename',{reviewId:el.dataset.review},'Renombrar iteraciones','Aplicando los nombres revisados.');
  const count=result.count;
  const renamed=count===1 ? '1 iteración renombrada' : `${count} iteraciones renombradas`;
  namingDrafts={};render();toast(`${renamed} ${state.mode==='demo' ? 'en el ejemplo' : 'en Azure DevOps'}.`);
}
async function reviewIterationDates(el) {
  const {project,iteration:iterationId,scope}=el.dataset;
  const {result}=await request('/api/iteration-dates-check',{...namingTemplates(),project,iterationId,scope});
  const body=result.changes.map(change=>`<section class="review-item"><h3>${escape(change.path)}</h3><p><strong>${escape(change.startDate)} — ${escape(change.finishDate)}</strong></p><p>${escape(change.explanation)}</p></section>`).join('');
  const subtitle=scope==='project' ? `${result.project} · ${result.changes.length} por actualizar` : result.changes[0].path;
  showModal('Aplicar fechas propuestas',subtitle,body,
    `<button class="button" data-action="close">Cancelar</button><button class="button primary" data-action="iteration-dates-confirm" data-review="${escape(result.reviewId)}">Guardar fechas en Azure DevOps</button>`);
}
async function confirmIterationDates(el) {
  const {result}=await runOperation('/api/iteration-dates',{reviewId:el.dataset.review},'Aplicar fechas','Guardando las propuestas en Azure DevOps.');
  render();
  if (result.failures.length) {
    const failures=result.failures.map(({path,message})=>`<li><strong>${escape(path)}</strong><br>${escape(message)}</li>`).join('');
    showModal('Resultado de la actualización',`${result.count} de ${result.count+result.failures.length} con fechas confirmadas`,
      `<ul>${failures}</ul>${result.warning ? `<p class="notice warning">${escape(result.warning)}</p>` : ''}`);
    return;
  }
  toast(result.warning ?? (result.count===1 ? 'Fechas guardadas en Azure DevOps.' : `Fechas guardadas en ${result.count} iteraciones.`),result.warning ? 'warning' : 'success');
}
function openIterationDeletion(el) {
  const { project, iteration }=el.dataset, source=namingSources().find(s=>s.config.project===project);
  const tree=source?.projectIterations ?? [], selected=tree.find(i=>i.id===iteration);
  if (!selected) throw new Error('Actualiza el histórico de iteraciones del proyecto.');
  const options=tree.filter(i=>i.id!==iteration).sort((a,b)=>a.path.localeCompare(b.path,'es',{numeric:true}))
    .map(i=>`<option value="${escape(i.id)}">${escape(i.path)}</option>`).join('');
  showModal('Borrar iteración', selected.path,
    `<form id="iteration-delete-form" data-project="${escape(project)}" data-iteration="${escape(iteration)}"><label class="form-field">Destino de los ítems<select name="destination" required><option value="" selected disabled>Elige una ruta de destino</option><option value="root">${escape(project)} (raíz del proyecto)</option>${options}</select><small>Azure DevOps moverá a esta ruta los ítems que sigan asignados a la iteración.</small></label></form>`,
    '<button type="button" class="button" data-action="close">Cancelar</button><button type="submit" class="button primary" form="iteration-delete-form">Revisar impacto</button>');
}
async function reviewIterationDeletion(form) {
  const destination=form.elements.destination.value;
  const { result }=await runOperation('/api/iteration-delete-check', {
    project:form.dataset.project, iterationId:form.dataset.iteration, destinationId:destination==='root' ? '' : destination,
  }, 'Revisar borrado', 'Buscando ítems y equipos en Azure DevOps.');
  const { ids, limited }=result.items;
  const items=ids.length ? `${limited ? 'Más de ' : ''}${ids.length} ítems encontrados` : 'Sin ítems encontrados';
  const teams=result.teams.length ? escape(result.teams.join(', ')) : 'Sin equipos encontrados';
  showModal('Confirmar borrado', result.path,
    `<p><strong>Destino de los ítems</strong><br>${escape(result.destination)}</p><p><strong>${items}</strong>${ids.length ? `<br>${ids.map(id=>`#${escape(id)}`).join(', ')}` : ''}</p><p><strong>Equipos que usan la iteración</strong><br>${teams}</p>${result.unreadable ? `<p class="notice warning">No se pudo comprobar el uso en ${escape(result.unreadable)} equipos.</p>` : ''}<p class="notice warning">El borrado es definitivo y puede afectar a los informes históricos de Azure DevOps.</p>`,
    `<button type="button" class="button" data-action="close">Cancelar</button><button type="button" class="button primary danger" data-action="iteration-delete-confirm" data-review="${escape(result.reviewId)}">Borrar en Azure DevOps</button>`);
}
async function confirmIterationDeletion(el) {
  const { result }=await runOperation('/api/iteration-delete', {reviewId:el.dataset.review}, 'Borrar iteración', 'Azure DevOps está aplicando el borrado y la reasignación.');
  render();
  toast(result.warning ?? 'Iteración borrada en Azure DevOps.', result.warning ? 'warning' : 'success');
}
// A new iteration is written in its own card: the name each project's criterion
// gives it, and its dates.
let newIteration=null;
function missingIterationProjects(startDate,finishDate) {
  const range=`${startDate}/${finishDate}`;
  return namingSources().filter(source=>!source.iterations.some(i=>iterationRange(i)===range));
}
function newIterationPreview() {
  const {startDate,finishDate}=newIteration;
  const numbers=namingNumbering().numbers;
  return escape(sprintName(namingTemplate(),{startDate,finishDate,number:numbers.get(`${startDate}/${finishDate}`) ?? Math.max(0,...numbers.values())+1})) || '—';
}
function newIterationScope() {
  const {startDate,finishDate}=newIteration;
  const problem=datesProblem(startDate,finishDate);
  if (problem) return {label:'Crear',message:problem,disabled:true};
  const pendingProjects=missingIterationProjects(startDate,finishDate);
  if (!pendingProjects.length) return {label:'Crear',message:state.workspace.sources ? 'Ya existe en todos los proyectos.' : 'La iteración ya existe.',disabled:true};
  if (!state.workspace.sources) return {label:'Crear',message:'',disabled:false};
  const all=pendingProjects.length===state.workspace.sources.length;
  return {label:all ? 'Crear en todos los proyectos' : 'Crear donde falta',message:pendingProjects.map(source=>source.config.project).join(', '),disabled:false};
}
function openNewIteration({startDate,finishDate}) {
  const dates=startDate && finishDate ? {startDate,finishDate} : nextDates(state.workspace.iterations);
  newIteration={...dates,error:''};
}
function newIterationCard() {
  if (!newIteration) return '<button type="button" class="iteration-option iteration-new" data-action="new-iteration" title="Nueva iteración" aria-label="Nueva iteración">+</button>';
  const {startDate,finishDate,error}=newIteration;
  const {label,message,disabled}=newIterationScope();
  return `<form class="iteration-option iteration-new open" id="new-iteration-form"><span class="iteration-tags"><span class="iteration-when">Crear iteración</span></span><strong class="iteration-preview" aria-live="polite">${newIterationPreview()}</strong><span class="iteration-dates"><input type="date" name="startDate" data-new-iteration value="${startDate}" required aria-label="Inicio"><span aria-hidden="true">—</span><input type="date" name="finishDate" data-new-iteration value="${finishDate}" required aria-label="Fin"></span><small class="iteration-scope" role="status">${escape(message)}</small><small class="iteration-error" role="alert" ${error ? '' : 'hidden'}>${escape(error)}</small><span class="iteration-new-actions"><button type="submit" class="button small primary" ${disabled ? 'disabled' : ''}>${label}</button><button type="button" class="button small" data-action="cancel-new-iteration">Cancelar</button></span></form>`;
}
function newIterationInput(el) {
  // Moving the start keeps the length of the iteration.
  if (el.name==='startDate' && el.value && newIteration.startDate && newIteration.finishDate) {
    const length=Math.round((Date.parse(newIteration.finishDate)-Date.parse(newIteration.startDate))/86400000);
    newIteration.finishDate=addDays(el.value,length);$('#new-iteration-form [name="finishDate"]').value=newIteration.finishDate;
  }
  newIteration[el.name]=el.value;newIteration.error='';
  $('#new-iteration-form .iteration-error').hidden=true;
  const form=$('#new-iteration-form'), button=$('[type="submit"]',form), {label,message,disabled}=newIterationScope();
  $('.iteration-preview',form).innerHTML=newIterationPreview();
  $('.iteration-scope',form).textContent=message;
  button.textContent=label;
  button.disabled=disabled;
}
async function submitNewIteration(form) {
  const button=$('[type="submit"]',form), {startDate,finishDate}=newIteration;
  if (button.disabled || pending) return;
  button.textContent='Creando…';
  let result;
  try { ({result}=await request('/api/create-iteration',{...namingTemplates(),startDate,finishDate})); }
  catch (error) { newIteration.error=error.message;render();$('#new-iteration-form [name="startDate"]')?.focus();return; }
  const created=planningIterations().find(i=>iterationRange(i)===`${startDate}/${finishDate}`);
  if (created) chooseIteration(created.id);
  if (result.projects.length) namingDrafts={};
  newIteration=null;render();
  toast(!result.projects.length ? 'La iteración ya estaba disponible.' : state.mode==='demo' ? 'Iteración creada en los datos de prueba.' : `Iteración disponible en ${result.projects.join(', ')}.`);
}
// The finished iteration whose open tasks are decided in Tareas comes first. It
// is not planned; without it, its tasks can be downloaded from here.
function finishedIterations() {
  const ws=state.workspace, past=ws.iterations.filter(i=>i.past).sort((a,b)=>String(a.attributes?.startDate ?? '').localeCompare(String(b.attributes?.startDate ?? '')));
  if (!past.length) return ws.mode==='azure' && !ws.iterations.some(i=>hasEnded(i)) ? `<div class="iteration-option kind-past"><span class="iteration-tags"><span class="iteration-when">Anterior</span></span><button class="button small" data-action="refresh-section" data-section="tasks">Descargar</button></div>` : '';
  return [...new Map(past.map(i=>[iterationRange(i),i])).values()].map(i=>{
    const open=ws.effectiveItems.filter(item=>isExecutable(item) && item.iterationPath===i.path && !isCompleted(item,ws)).length;
    return `<div class="iteration-option kind-past"><span class="iteration-tags"><span class="iteration-when">Anterior</span></span><strong>${escape(proposedName(i))}</strong><span>${date(i.attributes?.startDate)} — ${date(i.attributes?.finishDate)}</span><small>${open} tarea${open===1 ? '' : 's'} abierta${open===1 ? '' : 's'}</small></div>`;
  }).join('');
}
// Step 2: each open task of the previous iteration moves to the one being
// planned or is closed. Both decisions are local drafts until the review.
const previousOrder={open:0,moved:1,backlog:2,elsewhere:3,completed:4};
function previousTasks(iteration=selected()) {
  const ws=state.workspace, previous=iteration ? previousIteration(ws.iterations,iteration.id) : null;
  if (!previous) return {previous,tasks:[]};
  const base=new Map(ws.items.map(i=>[i.id,i]));
  const tasks=ws.effectiveItems.filter(i=>isExecutable(i) && (i.iterationPath===previous.path || base.get(i.id)?.iterationPath===previous.path)).map(item=>{
    // With several projects, each one closes a type with its own state.
    const status=isCompleted(item,ws) ? 'completed' : item.iterationPath===iteration.path ? 'moved' : isBacklogPath(ws,item) ? 'backlog' : item.iterationPath!==previous.path ? 'elsewhere' : 'open';
    return {item,base:base.get(item.id),status};
  });
  return {previous,tasks:tasks.sort((a,b)=>previousOrder[a.status]-previousOrder[b.status] || (a.item.priority ?? 5)-(b.item.priority ?? 5) || a.item.id-b.item.id)};
}
// Iterations after the one being planned, to send a task further ahead.
function laterIterationSelect(item, iteration) {
  const start=i=>String(i.attributes?.startDate ?? '');
  const later=planningIterations().filter(i=>i.id!==iteration.id && (!start(iteration) || start(i)>start(iteration))).sort((a,b)=>start(a).localeCompare(start(b)));
  if (!later.length) return '';
  return `<select class="later-iteration" data-previous-move data-task="${item.id}" aria-label="Mandar #${item.id} a una iteración posterior"><option value="">Más adelante…</option>${later.map(i=>`<option value="${escape(i.path)}">${escape(i.name)}</option>`).join('')}</select>`;
}
// One task at a time fills the screen, in the order of the team: each person's
// tasks by priority, then those without owner and those outside the team.
function previousOwner(item) {
  const members=state.workspace.members, index=members.findIndex(m=>key(m)===item.assignedTo);
  if (!item.assignedTo) return {id:'unassigned',rank:members.length,name:'Sin asignar'};
  if (index<0) return {id:'outside',rank:members.length+1,name:memberName(item.assignedTo),note:'Fuera del equipo'};
  return {id:item.assignedTo,rank:index,name:members[index].displayName,avatar:`c${index%4}`};
}
function previousSequence(iteration) {
  const {previous,tasks}=previousTasks(iteration);
  const owned=tasks.map(task=>({...task,owner:previousOwner(task.item)}));
  return {previous,tasks:owned.sort((a,b)=>a.owner.rank-b.owner.rank || (a.item.priority ?? 5)-(b.item.priority ?? 5) || a.item.id-b.item.id)};
}
const nextUndecided=(tasks,id)=>{
  const from=tasks.findIndex(t=>t.item.id===id);
  return [...tasks.slice(from+1),...tasks.slice(0,from+1)].find(t=>t.status==='open')?.item.id ?? 'done';
};
function showPrevious(id, slide=null) {
  if (id===previousShown) return;
  const {tasks}=previousSequence(selected()), at=tasks.findIndex(t=>t.item.id===previousShown), to=tasks.findIndex(t=>t.item.id===id);
  previousShown=id; previousSlide=slide ?? (to<at && to>=0 ? 'back' : 'next');
  updatePlanningView();
  $('.focus-card .focus-actions button')?.focus({preventScroll:true});
}
// The arrows go through every task; with everything decided, the summary closes the round.
function stepPrevious(direction) {
  const {tasks}=previousSequence(selected());
  if (!tasks.length) return;
  const stops=[...tasks.map(t=>t.item.id),...(tasks.some(t=>t.status==='open') ? [] : ['done'])];
  const at=stops.indexOf(previousShown), index=at<0 ? (direction>0 ? 0 : stops.length-1) : (at+direction+stops.length)%stops.length;
  showPrevious(stops[index],direction>0 ? 'next' : 'back');
}
const ownerAvatar=owner=>`<span class="avatar ${owner.avatar ?? 'c-none'}">${escape(initials(owner.name))}</span>`;
// Where each task is: one mark per task, grouped by person, coloured once decided.
function previousStrip(tasks, shown) {
  const groups=[];
  for (const task of tasks) (groups.at(-1)?.owner.id===task.owner.id ? groups.at(-1).tasks : (groups.push({owner:task.owner,tasks:[]}),groups.at(-1).tasks)).push(task);
  return `<ol class="focus-strip" aria-label="Tareas de la iteración anterior">${groups.map(group=>`<li class="focus-strip-person ${group.tasks.some(t=>t===shown) ? 'current' : ''}" title="${escape(group.owner.name)}">${ownerAvatar(group.owner)}<span class="focus-marks">${group.tasks.map(t=>`<button type="button" class="focus-mark status-${t.status} ${t===shown ? 'current' : ''}" data-action="previous-go" data-task="${t.item.id}" aria-label="#${t.item.id} ${escape(t.item.title)}" ${t===shown ? 'aria-current="true"' : ''}></button>`).join('')}</span></li>`).join('')}</ol>`;
}
function previousCard(task, tasks, iteration) {
  const {item,base,status,owner}=task, mine=tasks.filter(t=>t.owner.id===owner.id);
  const path=ancestors(item.id,planningTree()).filter(Boolean);
  const decided=item.iterationPath!==base.iterationPath || item.state!==base.state;
  const outcome={completed:'✓ Completada',backlog:'↩ En el backlog, sin iteración',moved:`→ Pasa a ${escape(iteration.name)}`,elsewhere:`Movida a ${escape(iterationName(item.iterationPath))}`}[status];
  const actions=status==='open'
    ? `<button class="button primary" data-action="carry-over" data-task="${item.id}">Pasar a ${escape(iteration.name)} → <kbd>1</kbd></button><button class="button" data-action="complete-task" data-task="${item.id}">✓ Completada <kbd>2</kbd></button><button class="button" data-action="to-backlog" data-task="${item.id}" title="Quita la iteración y conserva el responsable">↩ Backlog <kbd>3</kbd></button>${laterIterationSelect(item,iteration)}`
    : `<span class="previous-outcome outcome-${status}">${outcome}</span>${decided ? `<button class="button subtle" data-action="undo-previous" data-task="${item.id}">Deshacer</button>` : ''}`;
  return `<article class="focus-card status-${status}" data-previous-task="${item.id}">
    <header class="focus-head"><span class="person">${ownerAvatar(owner)}<span class="person-detail"><strong>${escape(owner.name)}</strong><small>${owner.note ? `${owner.note} · ` : ''}${mine.indexOf(task)+1} de ${mine.length}</small></span></span><span class="focus-side"><span class="focus-effort">${item.remainingWork!==null ? `${number(item.remainingWork)} h` : 'Sin estimar'}</span><span class="card-actions">${commentButton(item)}<button type="button" class="icon-button" data-action="edit" data-task="${item.id}" title="Editar" aria-label="Editar #${item.id}">✎</button></span></span></header>
    <div class="focus-body">
      ${path.length ? `<p class="focus-path">${path.map(parent=>`<span>${escape(parent.title)}</span>`).join('<span aria-hidden="true">›</span>')}</p>` : ''}
      <h2 class="focus-title"><textarea class="leaf-title" rows="2" maxlength="255" data-title-task="${item.id}" data-focus="title:${item.id}" aria-label="Título de #${item.id}" spellcheck="true">${escape(item.title)}</textarea></h2>
      <div class="leaf-meta"><span class="node-type kind-${typeRank(item)}">${escape(item.type)}</span><span>${taskId(item)}</span><span class="pill">${escape(item.state || 'Sin estado')}</span>${item.tags.map(tag=>`<span class="tag">${escape(tag)}</span>`).join('')}${item.modified ? `<span class="pill changed">${pendingLabel(item)}</span>` : ''}</div>
      ${taskComments(item)}
    </div>
    <div class="focus-actions">${actions}</div>
  </article>`;
}
function previousDone(tasks, previous, iteration) {
  const count=status=>tasks.filter(t=>t.status===status).length;
  const tally=[['moved',`Pasan a ${iteration.name}`],['completed','Completadas'],['backlog','Al backlog'],['elsewhere','Otras iteraciones']].filter(([status])=>count(status));
  return `<article class="focus-card focus-done"><span class="focus-done-mark" aria-hidden="true">✓</span><h2>${escape(previous.name)}</h2><ul class="focus-tally">${tally.map(([status,label])=>`<li class="outcome-${status}"><strong>${count(status)}</strong><span>${escape(label)}</span></li>`).join('')}</ul><button class="button primary" data-action="planning-period" data-period="current">Planificar ${escape(iteration.name)} →</button></article>`;
}
function previousView() {
  const ws=state.workspace, iteration=selected();
  if (!iteration) return '<div class="empty-result">Elige primero la iteración que vas a planificar.</div>';
  const {previous,tasks}=previousSequence(iteration);
  if (!previous) return `<div class="empty-panel"><h2>No hay iteración anterior</h2><p>${escape(iteration.name)} es la primera iteración importada.${ws.mode==='azure' ? ' Actualiza las tareas para traer la última iteración terminada.' : ''}</p></div>`;
  if (!tasks.length) return `<div class="empty-result">No quedan tareas ni bugs abiertos en ${escape(previous.name)}.</div>`;
  if (previousShown!=='done' && !tasks.some(t=>t.item.id===previousShown)) previousShown=tasks.find(t=>t.status==='open')?.item.id ?? 'done';
  const shown=tasks.find(t=>t.item.id===previousShown), slide=previousSlide; previousSlide=null;
  return `<section class="previous-focus ${slide ? `slide-${slide}` : ''}">${previousStrip(tasks,shown)}
    <div class="focus-stage"><button type="button" class="focus-nav" data-action="previous-step" data-direction="-1" aria-label="Tarea anterior">‹</button>${shown ? previousCard(shown,tasks,iteration) : previousDone(tasks,previous,iteration)}<button type="button" class="focus-nav" data-action="previous-step" data-direction="1" aria-label="Tarea siguiente">›</button></div></section>`;
}
async function decidePrevious(id, decision, path) {
  const ws=state.workspace, item=ws.effectiveItems.find(i=>i.id===id), base=ws.items.find(i=>i.id===id), iteration=selected();
  if (!item || !base || !iteration) throw new Error('La tarea ya no está disponible.');
  if (decision==='complete') {
    await request('/api/complete-task',{id});
  }
  else await request('/api/stage',{edits:[{id,...(decision==='undo' ? {discardStates:true} : {}),changes:decision==='carry' ? {iterationPath:iteration.path} : decision==='move' ? {iterationPath:path} : decision==='backlog' ? {iterationPath:backlogDestination(ws,item)} : {iterationPath:base.iterationPath}}]});
  // Deciding brings the next task left to decide; undoing keeps the same one.
  if (decision!=='undo' && previousShown===id) { previousShown=nextUndecided(previousSequence(iteration).tasks,id); previousSlide='next'; }
  review=null;render();
  $('.focus-card .focus-actions button')?.focus({preventScroll:true});
  // Allowed, but flagged: the owner has no capacity in the destination or is not in the team.
  const target=decision==='carry' ? iteration : decision==='move' ? ws.iterations.find(i=>i.path===path) : null, owner=item.assignedTo;
  if (target && owner) {
    const member=state.workspace.members.find(m=>key(m)===owner);
    if (!member || state.workspace.capacityHours?.[target.id]?.[member.id]===0) { toast(`#${id} pasa a ${target.name}, pero ${member ? `${member.displayName} tiene 0 h de capacidad` : `${memberName(owner)} no está en el equipo`} en esa iteración.`,'warning'); return; }
  }
}
// Step 1: the capacity and days off that the rest of the planning is measured
// against. Every edit is a local draft until the review writes it to Azure.
const dayValue = value => String(value ?? '').slice(0,10);
const nextDay = value => new Date(+new Date(`${value}T00:00:00Z`) + 86400000).toISOString().slice(0,10);
function capacityOf(iterationId, owner) {
  const capacity=state.workspace.effectiveCapacities?.[iterationId] ?? {};
  const record=owner==='team' ? { daysOff:capacity.daysOff } : (capacity.teamMembers ?? []).find(m=>m.teamMember?.id===owner);
  return { activities:(record?.activities ?? []).map(a=>({name:a.name ?? '',capacityPerDay:Number(a.capacityPerDay ?? 0)})),
    daysOff:(record?.daysOff ?? []).map(r=>({start:dayValue(r.start),end:dayValue(r.end)})).sort((a,b)=>a.start.localeCompare(b.start)) };
}
function freeDay(ranges, iteration) {
  const first=dayValue(iteration.attributes?.startDate) || new Date().toISOString().slice(0,10), last=dayValue(iteration.attributes?.finishDate);
  let candidate=first;
  for (const range of [...ranges].sort((a,b)=>a.start.localeCompare(b.start))) if (candidate>=range.start && candidate<=range.end) candidate=nextDay(range.end);
  if (last && candidate>last) throw new Error('No quedan días libres disponibles dentro de la iteración.');
  return candidate;
}
// After a download, what the person had locally sits beside Azure's value until they choose.
function capacityDownloadLine(owner) {
  const mine=state.workspace.capacityDownloads?.[selectedIteration]?.local?.[owner];
  if (!mine) return '';
  const azure=capacityOf(selectedIteration,owner);
  const text=entry=>`${owner==='team' ? '' : `${number(capacityBreakdown(owner,entry).total)} h · `}${capacityText(entry,owner)}`;
  return `<div class="capacity-download-diff" role="group" aria-label="Diferencia con tu copia local"><p class="capacity-download-title">Cambia al descargar de Azure</p><p class="download-row"><span>Tenías</span><s>${escape(text(mine))}</s></p><p class="download-row"><span>Azure</span><strong>${escape(text(azure))}</strong></p><div class="conflict-actions"><button class="button small primary" data-action="download-choice" data-choice="azure" data-owner="${escape(owner)}">Validar Azure</button><button class="button small" data-action="download-choice" data-choice="local" data-owner="${escape(owner)}">Quedarme con lo mío</button><button class="button small" data-action="focus-capacity" data-owner="${escape(owner)}">Otro valor</button></div></div>`;
}
function capacityDates(iteration) {
  const start=dayValue(iteration.attributes?.startDate), end=dayValue(iteration.attributes?.finishDate), days=[];
  if (!start || !end || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) return days;
  for(let day=start;day<=end && days.length<367;day=nextDay(day)) days.push(day);
  return days;
}
const containsDay = (ranges, day) => ranges.some(r=>day>=r.start && day<=r.end);
function isWorkingDay(day) {
  const names=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const weekday=new Date(day+'T00:00:00Z').getUTCDay();
  return (state.workspace.settings.workingDays ?? [1,2,3,4,5]).some(d=>d===weekday || String(d).toLowerCase()===names[weekday]);
}
function capacityBreakdown(owner, entry) {
  const days=capacityDates(selected()), team=capacityOf(selectedIteration,'team').daysOff;
  const working=days.filter(isWorkingDay);
  const available=working.filter(day=>!containsDay(entry.daysOff,day) && (owner==='team' || !containsDay(team,day)));
  const daily=entry.activities.reduce((sum,a)=>sum+Number(a.capacityPerDay || 0),0);
  return { days, working:working.length, available:available.length, off:working.length-available.length, daily, total:Math.round(available.length*daily*100)/100 };
}
// One row per person and one column per working day, aligned for the whole team.
// The first row holds the days off shared by everyone.
const weekdayLetter = day => ['D','L','M','X','J','V','S'][new Date(day+'T00:00:00Z').getUTCDay()];
const weekStart = (day, index, days) => index>0 && new Date(day+'T00:00:00Z').getUTCDay() < new Date(days[index-1]+'T00:00:00Z').getUTCDay();
function capacityHoursField(member,entry) {
  const activities=entry.activities.length ? entry.activities : [{name:'',capacityPerDay:null}];
  return activities.map((a,i)=>`<label class="capacity-inline-hours">${activities.length>1 ? `<span>${escape(a.name || 'Actividad')}</span>` : ''}<input type="number" min="0" max="24" step="0.25" inputmode="decimal" value="${a.capacityPerDay ?? ''}" placeholder="—" data-capacity-hours data-member="${escape(member.id)}" data-activity="${i}" data-focus="hours:${escape(member.id)}:${i}" aria-label="Horas al día de ${escape(member.displayName)}${a.name ? ` en ${escape(a.name)}` : ''}"></label>`).join('');
}
function capacityDayCells(owner, name, days, daysOff, teamOff) {
  return days.map((day,index)=>{
    const shared=owner!=='team' && containsDay(teamOff,day), off=shared || containsDay(daysOff,day);
    const label=`${name} · ${date(day)}: ${shared ? 'descanso del equipo' : off ? 'libre' : 'disponible'}`;
    return `<td class="cg-day ${weekStart(day,index,days) ? 'week-start' : ''}"><button type="button" class="cg-toggle ${off ? 'off' : ''} ${shared ? 'shared' : ''}" data-action="card-day" data-owner="${escape(owner)}" data-day="${day}" data-focus="day:${escape(owner)}:${day}" aria-pressed="${off}" aria-label="${escape(label)}" title="${escape(label)}" ${shared ? 'disabled' : ''}></button></td>`;
  }).join('');
}
// Conflicts and downloaded differences get their own row; a plain pending change
// is a short line under the name.
// The undo button always keeps its place, so marking a change never moves the row.
const icon = paths => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const undoIcon = icon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>');
const redoIcon = icon('<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>');
function capacityUndo(owner, drafts) {
  const pending=!!drafts[owner];
  return `<button type="button" class="cg-undo" data-action="discard-capacity-entry" data-owner="${escape(owner)}" title="Deshacer el ajuste sin subir" aria-label="Deshacer el ajuste sin subir" ${pending ? '' : 'hidden'}>${undoIcon}</button>`;
}
function capacityNoteRow(owner, drafts, conflicts, columns) {
  const note=conflicts[owner] ? '<p class="inline-error">Ha cambiado en Azure DevOps desde la importación. Descarga la capacidad o revísala en Cambios pendientes para elegir qué versión conservar.</p>' : capacityDownloadLine(owner);
  return note ? `<tr class="cg-note"><td colspan="${columns}">${note}</td></tr>` : '';
}
// Marking a day splits or merges the ranges that Azure stores.
function toggleDay(ranges, day) {
  if(containsDay(ranges,day)) return ranges.flatMap(r=>day<r.start || day>r.end ? [r] : [...(r.start<day ? [{start:r.start,end:new Date(Date.parse(day)-86400000).toISOString().slice(0,10)}] : []),...(day<r.end ? [{start:nextDay(day),end:r.end}] : [])]);
  const sorted=[...ranges,{start:day,end:day}].sort((a,b)=>a.start.localeCompare(b.start)), merged=[];
  for(const r of sorted){const last=merged.at(-1);if(last && r.start<=nextDay(last.end))last.end=last.end>r.end ? last.end : r.end;else merged.push({...r});}
  return merged;
}
function capacityGrid(ws,iteration,drafts,conflicts,hours) {
  const projects=ws.sources ?? (ws.config?.project ? [{id:'',config:ws.config}] : []);
  const dailyNumber=new Intl.NumberFormat('es',{maximumFractionDigits:2});
  const dailyHours=entry=>entry.activities.reduce((sum,activity)=>sum+activity.capacityPerDay,0);
  const allocations=new Map(projects.map(source=>[source.id,new Map()]));
  for (const plan of ws.projectAllocations ?? []) if (plan.iterationId===iteration.id) allocations.get(plan.sourceId)?.set(plan.key,plan);
  const projectCapacity=(source,member)=>{
    if (hours[member.id]==null) return null;
    if (!ws.sources) return {daily:dailyHours(capacityOf(iteration.id,member.id)),ratio:hours[member.id]>0 ? 1 : 0};
    if (!iteration.sourceIterations?.[source.id] || !source.members.some(m=>m.id===member.id)) return null;
    const plan=allocations.get(source.id).get(member.id);
    return plan ? {daily:dailyHours(plan.entry),ratio:plan.ratio} : {daily:0,ratio:0};
  };
  const projectCells=member=>projects.map(source=>{
    const plan=projectCapacity(source,member);
    const title=plan ? `${source.config.project}: ${dailyNumber.format(plan.daily)} h/día de capacidad${ws.sources ? ` · ${number(plan.ratio*100)} % de las horas de tareas asignadas` : ''}` : `${source.config.project}: no disponible para esta persona en esta iteración`;
    return `<td class="cg-project" title="${escape(title)}">${plan ? `<strong>${dailyNumber.format(plan.daily)}</strong><small>${number(plan.ratio*100)} %</small>` : '—'}</td>`;
  }).join('');
  const projectTotals=projects.map(source=>`<td class="cg-project"><strong>${dailyNumber.format(ws.members.reduce((sum,member)=>sum+(projectCapacity(source,member)?.daily ?? 0),0))}</strong></td>`).join('');
  const days=capacityDates(iteration).filter(isWorkingDay), columns=days.length+2+projects.length, teamOff=capacityOf(iteration.id,'team').daysOff;
  if (!days.length) return '<p class="notice warning">La iteración no tiene fechas definidas. Añade fechas en Azure DevOps para gestionar los días libres.</p>';
  const head=`<tr><th class="cg-person" scope="col">${capacityHistoryButtons(iteration.id)}</th><th class="cg-hours" scope="col">h / día</th>${projects.map(source=>`<th class="cg-project" scope="col">${escape(source.config.project)}<small>h / día</small></th>`).join('')}${days.map((day,index)=>`<th class="cg-day ${weekStart(day,index,days) ? 'week-start' : ''}" scope="col"><span>${weekdayLetter(day)}</span>${Number(day.slice(8))}</th>`).join('')}</tr>`;
  const teamRow=`<tr class="cg-team ${drafts.team ? 'changed' : ''}"><th class="cg-person" scope="row"><span class="cg-name"><span class="cg-team-icon" aria-hidden="true">☀</span><span><strong>Todos</strong></span>${capacityUndo('team',drafts)}</span></th><td class="cg-hours"></td>${projectTotals}${capacityDayCells('team','Todos',days,teamOff,teamOff)}</tr>${capacityNoteRow('team',drafts,conflicts,columns)}`;
  const members=ws.members.map((member,index)=>{
    const entry=capacityOf(iteration.id,member.id);
    const total=hours[member.id];
    const hasCapacity=total>0 && entry.activities.length>0;
    const group=hasCapacity ? 0 : total!=null && entry.activities.length>0 ? 1 : 2;
    return {member,index,entry,hasCapacity,group};
  }).sort((a,b)=>a.group-b.group || a.member.displayName.localeCompare(b.member.displayName,'es'));
  const rows=members.map(({member,index,entry,hasCapacity})=>{
    return `<tr class="${hasCapacity ? '' : 'zero-capacity'} ${drafts[member.id] ? 'changed' : ''}"><th class="cg-person" scope="row"><span class="cg-name"><span class="avatar c${index%4}">${escape(initials(member.displayName))}</span><span><strong>${escape(member.displayName)}</strong></span>${capacityUndo(member.id,drafts)}</span></th><td class="cg-hours">${capacityHoursField(member,entry)}</td>${projectCells(member)}${capacityDayCells(member.id,member.displayName,days,entry.daysOff,teamOff)}</tr>${capacityNoteRow(member.id,drafts,conflicts,columns)}`;
  }).join('');
  const cols=`<colgroup><col class="cg-col-person"><col class="cg-col-hours">${projects.map(()=>'<col class="cg-col-project">').join('')}${days.map(()=>'<col class="cg-col-day">').join('')}</colgroup>`;
  return `<div class="capacity-grid-wrap" data-keep-scroll="capacity" tabindex="0" role="region" aria-label="Calendario de capacidad"><table class="capacity-grid" style="--days:${days.length};--projects:${projects.length}">${cols}<thead>${head}</thead><tbody>${teamRow}${rows}</tbody></table></div>`;
}
// Like coordinates, the person and the day of the cell under the pointer (or,
// without it, the focused one) are marked in the headers.
let crossCell=null;
function markCapacityCross() {
  document.querySelectorAll('.capacity-grid .cg-cross').forEach(el=>el.classList.remove('cg-cross'));
  const cell=(crossCell?.isConnected ? crossCell : null) ?? document.activeElement?.closest?.('.capacity-grid td');
  if (!cell) return;
  cell.closest('tr').querySelector('.cg-person')?.classList.add('cg-cross');
  if (cell.classList.contains('cg-day')) cell.closest('table').tHead.rows[0].cells[cell.cellIndex]?.classList.add('cg-cross');
}
document.addEventListener('mouseover',event=>{
  const cell=event.target.closest?.('.capacity-grid td') ?? null;
  if (cell!==crossCell) { crossCell=cell; markCapacityCross(); }
});
document.addEventListener('focusin',markCapacityCross);
document.addEventListener('focusout',()=>setTimeout(markCapacityCross,0));
function capacityView() {
  const ws=state.workspace, iteration=selected();
  if (!iteration || !ws.members.length) return '<div class="empty-result">Importa un equipo con integrantes e iteraciones para revisar la capacidad.</div>';
  const drafts=ws.capacityDrafts?.[iteration.id] ?? {}, conflicts=ws.capacityConflicts?.[iteration.id] ?? {}, hours=ws.capacityHours?.[iteration.id] ?? {};
  return `<section class="capacity-step">
    ${capacityGrid(ws,iteration,drafts,conflicts,hours)}
    ${ws.sources ? '<p class="local-note">Las horas diarias por proyecto se calculan automáticamente según el porcentaje de horas pendientes de las tareas asignadas a cada persona en esta iteración. Sin horas estimadas, la capacidad queda sin repartir.</p>' : ''}
  </section>`;
}
function fitCapacityGrid() {
  const grid=$('.capacity-grid-wrap');
  if (!grid) return;
  const app=$('#app'), bounds=grid.getBoundingClientRect();
  const top=bounds.top+window.scrollY;
  const belowGrid=app.lastElementChild.getBoundingClientRect().bottom-bounds.bottom+parseFloat(getComputedStyle(app).paddingBottom);
  const height=Math.floor(document.documentElement.clientHeight-top-belowGrid);
  // Wrapped controls and long notices can leave too little room for a usable grid.
  grid.style.maxHeight=`${Math.max(120,height)}px`;
}
window.addEventListener('resize',fitCapacityGrid);
document.fonts?.ready.then(fitCapacityGrid);
document.addEventListener('toggle',event=>{
  if (event.target.matches?.('#app > .import-notices')) fitCapacityGrid();
},true);
// 'change' fires before focus moves on: wait for it to land on the next control.
const settledFocus = () => new Promise(resolve => setTimeout(resolve, 0));
// A field reached again after a redraw is selected, as when tabbing into it, so
// typing replaces its value.
function restoreFocus(selector) {
  const element=selector ? $(selector) : null;
  element?.focus({preventScroll:true});
  if (element?.matches?.('input')) element.select();
}
async function saveCapacity(owner, change, focus) {
  // Saving redraws the step, so the control the person moved to is read first.
  if (!focus) await settledFocus();
  const active=focus || capacityFocus(document.activeElement);
  await trackCapacity(owner,()=>request('/api/capacity',{ iterationId:selectedIteration, key:owner, ...change }));
  restoreFocus(active);
}
// Undo and redo walk this session's capacity edits, per iteration. Each step
// stages the person's previous or next values, so it is one more local edit.
const capacityHistory={};
const historyOf=iterationId=>capacityHistory[`${state.mode}|${iterationId}`] ??= {undo:[],redo:[]};
// A step may cover several people, as when copying the previous iteration.
async function trackCapacity(owners, action) {
  const iterationId=selectedIteration, keys=[owners].flat(), before=keys.map(owner=>capacityOf(iterationId,owner));
  await action();
  const history=historyOf(iterationId), step=keys.map((owner,i)=>({owner,before:before[i],after:capacityOf(iterationId,owner)})).filter(c=>JSON.stringify(c.before)!==JSON.stringify(c.after));
  if (step.length) { history.undo.push(step); history.redo=[]; }
  review=null; render();
}
async function stepCapacityHistory(from, to) {
  const history=historyOf(selectedIteration), step=history[from].pop();
  if (!step) return;
  try {
    for (const change of step) {
      const entry=from==='undo' ? change.before : change.after;
      await request('/api/capacity',{ iterationId:selectedIteration, key:change.owner, daysOff:entry.daysOff, ...(change.owner==='team' ? {} : {activities:entry.activities}) });
    }
  }
  catch (error) { history[from].push(step); review=null; render(); throw error; }
  history[to].push(step);
  review=null; render();
  const button=$(`[data-action="capacity-${from}"]`);
  (button?.disabled ? $(`[data-action="capacity-${to}"]`) : button)?.focus({preventScroll:true});
}
function capacityHistoryButtons(iterationId) {
  const {undo,redo}=historyOf(iterationId);
  return `<span class="cg-history"><button type="button" class="cg-undo" data-action="capacity-undo" title="Deshacer" aria-label="Deshacer el último ajuste de capacidad" ${undo.length ? '' : 'disabled'}>${undoIcon}</button><button type="button" class="cg-undo" data-action="capacity-redo" title="Rehacer" aria-label="Rehacer el ajuste de capacidad" ${redo.length ? '' : 'disabled'}>${redoIcon}</button></span>`;
}
// Saving re-renders the step, so the control the person moved to is restored.
function capacityFocus(element) { return element?.dataset?.focus ? `[data-focus="${element.dataset.focus}"]` : ''; }
async function saveCapacityHours(el) {
  const entry=capacityOf(selectedIteration,el.dataset.member), position=Number(el.dataset.activity);
  const value=el.value==='' ? null : Number(el.value);
  if (value!==null && !Number.isFinite(value)) throw new Error('Indica un número de horas válido.');
  const activities=entry.activities.length ? entry.activities.map((activity,index)=>index===position ? {...activity,capacityPerDay:value ?? 0} : activity)
    : value===null ? [] : [{name:'',capacityPerDay:value}];
  await saveCapacity(el.dataset.member,{ activities });
}
function plannerView() {
  const iteration=selected();
  if (!iteration) return '<div class="empty-result">Selecciona una iteración para elegir tareas.</div>';
  const {previous,tasks}=previousTasks(iteration), open=tasks.filter(t=>t.status==='open').length;
  // The previous iteration comes first while something there is still undecided.
  if (!previous) planningPeriod='current';
  else planningPeriod ??= open ? 'previous' : 'current';
  const missing=!previous && state.workspace.mode==='azure' ? `<div class="planning-periods" role="group" aria-label="Iteración con la que trabajas"><button type="button" data-action="refresh-section" data-section="tasks"><small>Iteración anterior</small><span>Descargar</span></button><button type="button" aria-pressed="true"><small>${iterationKinds([iteration]).get(iteration.id)==='current' ? 'Iteración actual' : 'Planificando'}</small><span>${escape(iteration.name)}</span></button></div>` : '';
  const periods=previous ? `<div class="planning-periods" role="group" aria-label="Iteración con la que trabajas"><button type="button" data-action="planning-period" data-period="previous" aria-pressed="${planningPeriod==='previous'}"><small>${hasEnded(previous) ? 'Iteración anterior' : 'En curso'}</small><span>${escape(previous.name)}${open ? ` <em>${open} sin decidir</em>` : ' ✓'}</span></button><button type="button" data-action="planning-period" data-period="current" aria-pressed="${planningPeriod==='current'}"><small>${iterationKinds([iteration]).get(iteration.id)==='current' ? 'Iteración actual' : 'Planificando'}</small><span>${escape(iteration.name)}</span></button></div>` : missing;
  if (planningPeriod==='previous') return periods+previousView();
  return periods+board(iteration,plannedItems(iteration));
}
// The filter applies as the person types, redrawing the backlog, team cards and tasks so
// the search box and any draft keep their place.
function refreshBacklog() {
  const tree=$('#backlog-tree');if(!tree)return;
  tree.innerHTML=leftPanelContent();
  $('#backlog-count').textContent=leftPanelCount();
  const lanes=$('#plan-lanes'), iteration=selected();
  if (!lanes || !iteration) return;
  const planned=plannedItems(iteration);
  $('#plan-people').innerHTML=planPeople(iteration,planned);
  lanes.innerHTML=planLanes(iteration,planned);
  $('#plan-count').textContent=planCount(planned);
}
// Each scrolling column fits the part of the window it can use, from wherever the
// board starts, so its end and its scrollbar are always visible.
let fitFrame;
function fitBoardColumns() {
  cancelAnimationFrame(fitFrame);
  fitFrame=requestAnimationFrame(()=>{
    // The task of the previous iteration takes the rest of the window, without scrolling the page.
    const focus=$('.previous-focus');
    if(focus) focus.style.height=`${Math.max(360,window.innerHeight-focus.getBoundingClientRect().top-window.scrollY-20)}px`;
    const board=$('.board');
    if(!board) return;
    const top=Math.max(12,board.getBoundingClientRect().top);
    const height=Math.max(240,window.innerHeight-top-12);
    board.style.setProperty('--column-height',`${height}px`);
    board.classList.toggle('short-columns',height<440);
  });
}
window.addEventListener('scroll',fitBoardColumns,{passive:true});
window.addEventListener('resize',fitBoardColumns);
// The web fonts change the height of what is above once they arrive.
document.fonts?.ready.then(fitBoardColumns);
const keptScrolls = () => Object.fromEntries([...document.querySelectorAll('[data-keep-scroll]')].map(el=>[el.dataset.keepScroll,el.scrollTop]));
function restoreScrolls(scrolls) { for (const el of document.querySelectorAll('[data-keep-scroll]')) if (scrolls[el.dataset.keepScroll]) el.scrollTop=scrolls[el.dataset.keepScroll]; }
function updatePlanningView() {
  const scrolls=keptScrolls();
  $('#planning-view').innerHTML=stepView();
  restoreScrolls(scrolls);
  fitBoardColumns();
  if((backlogQuery.trim() || backlogFilter) && $('#backlog-count')) $('#backlog-count').textContent=leftPanelCount();
}

// Comments are written on the card; @ offers the people of the sprint and «Asignado»,
// whoever has each task. Mentions are sent as @<email>, which Azure DevOps turns into a
// real mention; @<asignado> is resolved for each task when it is saved.
const commentsOpen = new Set(), commentDrafts = {};
let mentionUi = null;
const ASSIGNEE = { displayName: 'Asignado', assignee: true };
installMentionEditors(document,identity=>identity==='asignado' ? 'Asignado' : state?.workspace?.members.find(m=>(m.uniqueName || m.id)?.toLowerCase()===identity.toLowerCase())?.displayName ?? identity);
// Tasks of the plan chosen with their box, to comment on all of them at once.
const selectedTasks = new Set();
function bulkBar() {
  const count=selectedTasks.size;
  return `<div id="bulk-bar" class="bulk-bar" ${count ? '' : 'hidden'}><span class="bulk-count">${plural(count,'tarea')}</span><div class="comment-box">${commentEditor('bulk',commentDrafts.bulk ?? '', 'Comentario para las tareas seleccionadas',true)}<div class="mention-list" role="listbox" aria-label="Personas del sprint" hidden></div></div><button type="button" class="button small primary" data-action="add-comment" data-task="bulk">Comentar</button><button type="button" class="close" data-action="clear-selection" title="Quitar la selección" aria-label="Quitar la selección">×</button></div>`;
}
// Choosing a box only touches its card and the bar, so the draft and the focus stay.
function selectTask(id, on) {
  if (on) selectedTasks.add(id); else selectedTasks.delete(id);
  document.querySelectorAll(`.task-card[data-task="${id}"]`).forEach(card=>{card.classList.toggle('selected',on);const box=card.querySelector('[data-select-task]');if(box)box.checked=on;});
  const bar=$('#bulk-bar');
  if (bar) { bar.hidden=!selectedTasks.size; $('.bulk-count',bar).textContent=plural(selectedTasks.size,'tarea'); }
}
const pendingCommentsOf = id => (state.workspace.pendingComments ?? []).filter(c => c.id === id);
function renderMentions(text) {
  return mentionMarkup(text);
}
function commentButton(item) {
  const count=pendingCommentsOf(item.id).length;
  return `<button type="button" class="icon-button" data-action="toggle-comments" data-task="${item.id}" aria-expanded="${commentsOpen.has(item.id)}" title="Comentar" aria-label="Comentar #${item.id}">💬${count ? `<small>${count}</small>` : ''}</button>`;
}
function taskComments(item) {
  if (!commentsOpen.has(item.id)) return '';
  const pendingList=pendingCommentsOf(item.id).map(c=>`<div class="pending-comment"><p>${renderMentions(c.text)}</p><button type="button" class="link-button" data-action="discard-comment" data-key="${escape(c.key)}">Quitar</button></div>`).join('');
  return `<div class="task-comments">${pendingList}<div class="comment-box">${commentEditor(item.id,commentDrafts[item.id] ?? '',`Comentario para #${item.id}`)}<div class="mention-list" role="listbox" aria-label="Personas del sprint" hidden></div></div><div class="comment-actions"><button type="button" class="button small primary" data-action="add-comment" data-task="${item.id}">Comentar</button></div></div>`;
}
const duplicateButton = item => `<button type="button" class="icon-button" data-action="duplicate" data-task="${item.id}" title="Duplicar con su mismo padre" aria-label="Duplicar #${item.id}">⧉</button>`;
// Hour fields are edited on the card itself, with the names they have in Azure DevOps.
function taskEstimates(item,fields) {
  const input=(field,label)=>label ? `<label class="task-field"><span title="${escape(label)} en Azure DevOps">${escape(label)}</span><input type="number" min="0" max="100000" step="0.25" inputmode="decimal" value="${item[field] ?? ''}" placeholder="—" data-task-field="${field}" data-task="${item.id}" data-focus="estimate:${item.id}:${field}" aria-label="${escape(label)} de #${item.id}"><small>h</small></label>` : '';
  const html=input('originalEstimate',fields.originalEstimate)+input('remainingWork',fields.remainingWork);
  return html ? `<div class="task-estimates">${html}</div>` : '';
}
// The plannable iteration that starts right after the given one.
function nextIteration(iteration=selected()) {
  const start=dayValue(iteration?.attributes?.startDate);
  return start ? planningIterations().filter(i=>dayValue(i.attributes?.startDate)>start).sort((a,b)=>dayValue(a.attributes.startDate).localeCompare(dayValue(b.attributes.startDate)))[0] ?? null : null;
}
// The assignee can be changed on the card itself, as an alternative to dragging it.
function assigneeSelect(item) {
  const ws=state.workspace, outside=item.assignedTo && !ws.members.some(m=>key(m)===item.assignedTo);
  return `<select class="card-assignee" data-assign-task="${item.id}" aria-label="Responsable de #${item.id}"><option value="">Sin asignar</option>${ws.members.map(m=>`<option value="${escape(key(m))}" ${key(m)===item.assignedTo ? 'selected' : ''}>${escape(m.displayName)}</option>`).join('')}${outside ? `<option value="${escape(item.assignedTo)}" selected>${escape(item.assigneeName || item.assignedTo)}</option>` : ''}</select>`;
}
function missingEstimateLabel(item,{remainingWork}) {
  if (item.remainingWork!=null || (!remainingWork && (item.originalEstimate!=null || item.points!=null))) return '';
  return remainingWork ? 'Horas pendientes sin estimar' : 'Sin estimar';
}
const estimateIndicator=label=>label ? `<span class="estimate-missing" role="img" aria-label="${label}" title="${label}">!</span>` : '';
function taskCard(item, inBacklog = false, next = null, assign = false) {
  const fields=estimateFields(state.workspace,item), missing=missingEstimateLabel(item,fields);
  const estimates = taskEstimates(item,fields);
  const effort = !estimates && item.points!=null ? `${number(item.points)} pts` : '';
  const tags=item.tags.slice(0,2).map(t=>`<span class="tag">${escape(t)}</span>`).join('')+(item.priority===1 ? '<span class="tag" style="background:#fceee3;color:#a6743e">P1</span>' : '');
  return `<article class="task-card ${item.modified ? 'modified' : ''} ${selectedTasks.has(item.id) ? 'selected' : ''}" draggable="${commentsOpen.has(item.id) ? 'false' : 'true'}" data-task="${item.id}" data-action="edit" data-focus="card:${item.id}" tabindex="0" role="button" aria-label="Editar #${item.id}: ${escape(item.title)}" ${missing ? `aria-description="${missing}"` : ''}>
    <div class="task-meta"><input type="checkbox" class="task-select" data-select-task="${item.id}" ${selectedTasks.has(item.id) ? 'checked' : ''} title="Seleccionar para comentar en varias a la vez" aria-label="Seleccionar #${item.id}"><span class="type-icon ${item.type === 'Bug' ? 'bug' : ''}">${item.type === 'Bug' ? '◆' : '▣'}</span><span>${taskId(item)}</span><span>· ${escape(item.type)}</span>${estimateIndicator(missing)}${item.modified ? `<span class="pill changed">${pendingLabel(item)}</span>` : ''}<span class="card-actions">${commentButton(item)}${duplicateButton(item)}</span></div>
    <p class="task-title">${item.project ? `<small class="pill">${escape(item.project)}</small> ` : ''}${escape(item.title)}</p>
    ${tags || effort ? `<div class="task-footer"><div class="task-tags">${tags}</div>${effort ? `<span class="effort">${effort}</span>` : ''}</div>` : ''}
    ${estimates}
    ${taskComments(item)}
    ${inBacklog && item.iterationPath !== state.workspace.settings.backlogIteration.path ? `<div class="local-note">${escape(iterationName(item.iterationPath))}</div>` : ''}
    ${next || assign ? `<div class="card-move">${assign ? assigneeSelect(item)+assignActiveButton(item) : ''}${next ? `<button type="button" class="button small" data-action="to-next-iteration" data-task="${item.id}">Pasar a ${escape(next.name)} →</button>` : ''}</div>` : ''}
  </article>`;
}
function planningPersonCard(member, allItems, iteration) {
  const owned=allItems.filter(item=>item.assignedTo===key(member)), shown=filtered(owned);
  const hours=owned.reduce((sum,item)=>sum+(item.remainingWork ?? 0),0);
  const capacity=state.workspace.capacityHours[iteration.id][member.id];
  const percent=Math.min(100,Math.round(hours/capacity*100));
  const load=`${number(hours)} h asignadas de ${number(capacity)} h disponibles${hours>capacity ? ' · Capacidad superada' : ''}`;
  const active=activePlanningMember===key(member);
  return `<button type="button" class="planning-person ${active ? 'active' : ''}" data-action="select-planning-person" data-member="${escape(key(member))}" data-drop="${escape(key(member))}" aria-pressed="${active}" aria-controls="plan-lanes" aria-description="${load}" title="${load}"><strong>${escape(member.displayName)}</strong><small>${backlogQuery.trim() ? `${shown.length} de ` : ''}${plural(owned.length,'tarea')}</small><span class="capacity-track ${hours>capacity ? 'over' : ''}" aria-hidden="true"><span class="capacity-fill" style="--load:${percent}%"></span></span></button>`;
}
function planningPeople(iteration=selected()) {
  const ws=state.workspace;
  return ws?.members.filter(member=>(ws.capacityHours?.[iteration?.id]?.[member.id] ?? 0)>0) ?? [];
}
function activePlanningPerson() {
  return planningPeople().find(member=>key(member)===activePlanningMember) ?? null;
}
function assignActiveButton(item) {
  const member=activePlanningPerson(), iteration=selected();
  if (!member || !iteration || item.assignedTo===key(member) && item.iterationPath===iteration.path) return '';
  return `<button type="button" class="button small assign-active" data-action="assign-active" data-task="${item.id}" aria-label="Asignar #${item.id} a ${escape(member.displayName)}">Asignar a ${escape(member.displayName)}</button>`;
}
async function assignToPlanningPerson(id, owner) {
  const iteration=selected();
  if (!iteration) return;
  await stage(id,{assignedTo:owner,iterationPath:iteration.path});
  const warning=capacityWarning(owner,iteration);
  if (warning) toast(warning,'warning');
}
// What is typed in a note survives a redraw (such as opening the lane) until it is saved.
const noteDrafts={};
// The left panel alternates between the backlog and the unassigned sprint tasks.
let leftPanel='backlog';
// The backlog can take most of the width to read it better; the choice is remembered.
let backlogWide=false;
try { backlogWide=localStorage.getItem('neo-team:backlog-wide')==='1'; } catch { /* Without storage it starts narrow. */ }
let jiraAssistantClosed = false;
try { jiraAssistantClosed = localStorage.getItem('neo-team:jira-assistant-closed') === '1'; } catch { /* Without storage it starts open. */ }
// The last line of the activity seen with the assistant open, per mode: folded, its icon
// counts what came after (what you did yourself and each tool of the AI aside).
const jiraSeenKey = () => `neo-team:jira-feed-seen:${state?.mode ?? ''}`;
function jiraUnread() {
  const feed = jiraUi.board?.pipeline?.feed ?? [], latest = Number(feed.at(-1)?.id ?? 0);
  let seen = 0;
  try { seen = Number(localStorage.getItem(jiraSeenKey()) ?? 0) || 0; } catch { /* Counted for this visit only. */ }
  if (!jiraAssistantClosed || seen > latest) {
    if (seen !== latest) try { localStorage.setItem(jiraSeenKey(), String(latest)); } catch { /* idem */ }
    return 0;
  }
  return feed.filter(item => Number(item.id) > seen && !['person', 'tool'].includes(item.family)).length;
}
const expandAllIcon=icon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 12h8"/><path d="M12 8v8"/>'), collapseAllIcon=icon('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 12h8"/>');
const expandIcon=icon('<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>'), shrinkIcon=icon('<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/>');
function unassignedTasks(iteration=selected()) {
  return state.workspace.effectiveItems.filter(i=>isExecutable(i) && iteration && i.iterationPath===iteration.path && !i.assignedTo);
}
function leftPanelContent() {
  if (leftPanel==='unassigned') {
    const tasks=unassignedTasks().filter(i=>matchesTask(i,backlogQuery)).sort((a,b)=>(a.priority ?? 5)-(b.priority ?? 5) || a.id-b.id);
    const next=nextIteration();
    return tasks.map(i=>taskCard(i,false,next,true)).join('') || (backlogQuery.trim() ? '<div class="empty-result" role="status"><p>No hay tareas que coincidan con la búsqueda.</p><button class="button small" data-action="clear-task-search" data-search="backlog">Limpiar búsqueda</button></div>' : '<div class="drop-hint">Arrastra aquí una tarea para dejarla en la iteración sin responsable.</div>');
  }
  return treeView({availableOnly:true,search:backlogQuery,filter:backlogFilter});
}
function leftPanelCount() {
  const iteration=selected(), total=leftPanel==='unassigned' ? unassignedTasks(iteration).length : state.workspace.effectiveItems.filter(i=>inAvailableBacklog(i,iteration)).length;
  const quick=leftPanel==='backlog' && backlogFilterTest(backlogFilter,iteration);
  if (!backlogQuery.trim() && !quick) return String(total);
  const shown=leftPanel==='unassigned' ? unassignedTasks(iteration).filter(i=>matchesTask(i,backlogQuery)).length : quick ? state.workspace.effectiveItems.filter(i=>quick(i) && matchesTask(i,backlogQuery)).length : $('#backlog-tree')?.querySelectorAll('.hierarchy-leaf').length ?? 0;
  return `${shown} de ${total}`;
}
// Only people with available capacity get a card; their tasks open below it.
const outsidePlanningMember='__outside__';
const outsidePlanningTasks=planned=>{
  const available=new Set(planningPeople().map(key));
  return planned.filter(item=>item.assignedTo && !available.has(item.assignedTo));
};
function planPeople(iteration, planned) {
  const outside=outsidePlanningTasks(planned);
  return planningPeople(iteration).map(member=>planningPersonCard(member,planned,iteration)).join('')+(outside.length ? `<button type="button" class="planning-person ${activePlanningMember===outsidePlanningMember ? 'active' : ''}" data-action="select-planning-person" data-member="${outsidePlanningMember}" aria-pressed="${activePlanningMember===outsidePlanningMember}" aria-controls="plan-lanes"><strong>Fuera del reparto</strong><small>${plural(outside.length,'tarea')}</small></button>` : '');
}
function planLanes(iteration, planned) {
  const member=activePlanningPerson(), outside=activePlanningMember===outsidePlanningMember;
  if (!member && !outside) return '<div class="empty-panel planning-person-empty"><h2>Selecciona una persona</h2><p>Verás sus tareas aquí. Para asignar trabajo, usa su botón en el backlog o arrastra una tarea a la tarjeta de la persona.</p></div>';
  const owned=outside ? outsidePlanningTasks(planned) : planned.filter(item=>item.assignedTo===key(member)), shown=filtered(owned);
  const title=outside ? 'Fuera del reparto' : member.displayName;
  const note=member?.id ? `<textarea class="person-note" rows="1" maxlength="4000" data-person-note="${escape(member.id)}" placeholder="Nota…" aria-label="Nota para ti sobre ${escape(member.displayName)}">${escape(noteDrafts[member.id] ?? state.workspace.personNotes?.[member.id] ?? '')}</textarea>` : '';
  return `<section class="member planning-person-tasks" ${member ? `data-drop="${escape(key(member))}"` : ''}><div class="member-header"><div class="section-heading"><h2>${escape(title)}</h2><span class="count">${backlogQuery.trim() ? `${shown.length} de ` : ''}${plural(owned.length,'tarea')}</span></div></div>${note}<div class="member-items planning-task-grid">${shown.map(item=>taskCard(item,false,nextIteration(iteration),true)).join('') || `<div class="drop-hint">${owned.length ? 'Ninguna tarea coincide con el filtro' : 'Sin tareas en esta iteración. Asigna desde el backlog o arrastra una tarea a su tarjeta.'}</div>`}</div></section>`;
}
const planCount = planned => compileQuery(backlogQuery) ? `${planned.filter(i=>matchesTask(i,backlogQuery)).length} de ${plural(planned.length,'tarea')}` : plural(planned.length,'tarea');
const plannedItems = iteration => state.workspace.effectiveItems.filter(i=>isExecutable(i) && i.iterationPath===iteration.path);
function board(iteration, planned) {
  const scope=JSON.stringify([state.mode,state.workspace.config?.organization,state.workspace.config?.project,iteration.id]);
  if (planningMemberScope!==scope) { activePlanningMember=null;planningMemberScope=scope; }
  if (activePlanningMember===outsidePlanningMember ? !outsidePlanningTasks(planned).length : !activePlanningPerson()) activePlanningMember=null;
  const ws = state.workspace, backlog = ws.effectiveItems.filter(i=>inAvailableBacklog(i,iteration)), unassigned=unassignedTasks(iteration);
  const panelButton=(panel,label,count)=>`<button type="button" data-action="left-panel" data-panel="${panel}" aria-pressed="${leftPanel===panel}"><span>${label}</span><span class="count" ${leftPanel===panel ? 'id="backlog-count"' : ''}>${count}</span></button>`;
  const download=leftPanel==='backlog' && ws.mode==='azure' ? `<button class="button small backlog-download" data-action="download-hierarchy" title="Trae de Azure DevOps las tareas y la jerarquía. Tus cambios locales se conservan y siguen pendientes de sincronizar.">Descargar jerarquía</button><div id="backlog-progress" hidden></div>` : '';
  const widen=`<button type="button" class="icon-button backlog-width" data-action="toggle-backlog-width" aria-pressed="${backlogWide}" title="${backlogWide ? 'Reducir el backlog' : 'Ampliar el backlog'}" aria-label="${backlogWide ? 'Reducir el backlog' : 'Ampliar el backlog'}">${backlogWide ? shrinkIcon : expandIcon}</button>`;
  const fold=leftPanel==='backlog' ? `<button type="button" class="icon-button backlog-fold" data-action="expand-tree" title="Expandir todo" aria-label="Expandir todas las ramas del backlog">${expandAllIcon}</button><button type="button" class="icon-button backlog-fold" data-action="collapse-tree" title="Plegar todo" aria-label="Plegar todas las ramas del backlog">${collapseAllIcon}</button>` : '';
  const overdue=overdueTest(ws), childless=childlessTest(planningTree());
  const quickButton=(filter,label,title,count)=>`<button type="button" data-action="backlog-filter" data-filter="${filter}" aria-pressed="${backlogFilter===filter}" title="${title}">${label}<span class="count">${count}</span></button>`;
  const quick=leftPanel==='backlog' ? `<div class="backlog-quick" role="group" aria-label="Filtros del backlog">${quickButton('overdue','Iteraciones pasadas','Tareas sin cerrar en iteraciones ya terminadas',backlog.filter(overdue).length)}${quickButton('childless','Sin hijos','Épicas, features e historias sin hijos',ws.effectiveItems.filter(childless).length)}</div>` : '';
  const left=`<section class="backlog board-column" data-keep-scroll="tasks" data-drop="${leftPanel==='backlog' ? 'backlog' : ''}"><div class="backlog-head"><div class="panel-switch" role="group" aria-label="Tareas por repartir">${panelButton('backlog','Backlog',backlog.length)}${panelButton('unassigned','Sin asignar',unassigned.length)}</div>${widen}</div>${download}<div class="backlog-filter"><input class="search backlog-search" id="backlog-search" type="search" placeholder="Filtrar tareas" aria-label="Filtrar las tareas del backlog y del plan: espacios o AND, OR, paréntesis, &quot;frase&quot; y -excluir" title="Espacio o AND: todas · OR o |: alguna · ( ) agrupa · &quot;frase&quot; · -palabra excluye" aria-controls="backlog-tree plan-lanes" value="${escape(backlogQuery)}" autocomplete="off">${fold}</div>${quick}<div id="backlog-tree" class="${leftPanel==='unassigned' ? 'unassigned-list' : ''}">${leftPanelContent()}</div></section>`;
  // Only tasks still in the plan stay chosen (another iteration, a task moved away…).
  for (const id of selectedTasks) if (!planned.some(i=>i.id===id)) selectedTasks.delete(id);
  return `<section class="current-plan"><div class="board ${backlogWide ? 'backlog-wide' : ''}">${left}<section class="board-column planning-team-column" data-keep-scroll="people"><div class="section-heading"><h2>Plan de la iteración</h2><span class="count" id="plan-count">${planCount(planned)}</span></div><div class="planning-people" id="plan-people" role="group" aria-label="Personas de la iteración">${planPeople(iteration,planned)}</div><div id="plan-lanes" aria-label="Tareas de la persona seleccionada">${planLanes(iteration,planned)}</div></section>${bulkBar()}</div></section>`;
}

function render() {
  syncUrl();
  const ws=state.workspace;
  // Pending changes only come from Planificación: its button and status are only there,
  // so they are not mistaken for updating other sections (Jira has its own ⟳).
  const planning=isPlanningTab();
  $('#save-status').textContent=ws && planning ? savedStatus() : '';
  $('#server-outdated').hidden=!state.outdated;
  const syncButton=$('#sync-button'), changes=pendingCount();
  syncButton.hidden=!planning;
  // Each new pending change restarts the spin straight away.
  if (changes>shownPending) { syncButton.classList.remove('has-pending'); void syncButton.offsetWidth; }
  shownPending=changes;
  syncButton.classList.toggle('has-pending',changes>0);
  const syncCount=$('#sync-count');
  syncCount.textContent=String(changes);
  syncCount.hidden=changes===0;
  syncButton.setAttribute('aria-label',`Sincronización: ${savedStatus()}`);
  syncButton.title=`Sincronización: ${savedStatus()}`;
  renderSyncPanel();
  const section = ({ home: 'Inicio', timelines: 'Líneas temporales', permissions: 'Permisos', maintenance: 'Mantenimiento', 'my-iteration': 'Mi iteración', 'test-plans': 'Planes de prueba', reviews: 'Revisión de PRs', pipelines: 'Pipelines', jira: 'Mantenimiento' })[tab] || 'Planificación';
  $('.workspace-label').textContent = section;
  document.title = `${section} · Neo Team`;
  syncJiraDesktop();
  const demo = state.mode === 'demo';
  document.querySelectorAll('.mode-toggle button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
    button.disabled = !!state.busy;
  });
  // Inicio and Mantenimiento do not depend on Azure DevOps: only its sections ask to connect it.
  const connecting = needsConnection() && !['home', 'jira', 'maintenance'].includes(tab);
  const planningActions=$('#planning-actions'), showPlanningActions=planning && ws?.mode==='azure' && !connecting;
  planningActions.hidden=!showPlanningActions;
  planningActions.innerHTML=showPlanningActions ? `<button class="button small" data-action="connect">+ Añadir proyecto</button><button class="button small" data-action="import" title="Vuelve a leer todos los proyectos y conserva los cambios pendientes">Actualizar toda la planificación</button>` : '';
  // Only the test mode is announced: the real one needs no notice.
  $('#mode-banner').hidden = connecting || !demo;
  if (connecting) {
    $('.workspace-label').textContent = 'Conexión';
    document.title = 'Conexión · Neo Team';
    // Redibujar no debe borrar lo que se está escribiendo ni el progreso de una consulta.
    if (!$('#app #connection-form')) { $('#app').innerHTML = connectionPage(); setupConnectionPickers(); }
    return;
  }
  if (demo) $('#mode-banner span').innerHTML = `<strong>Modo de prueba</strong> · ${tab === 'jira' ? 'Tickets y agentes simulados: nada se pide a Jira ni a Copilot.' : 'Datos de ejemplo; los cambios y las publicaciones se simulan.'}`;
  if (section === 'Planificación') lastPlanningTab = tab;
  if (renderedTab !== tab) {
    const firstRender = renderedTab === undefined;
    renderedTab = tab;
    if (!firstRender) requestAnimationFrame(() => { if (!modal.open) $('#app').focus({preventScroll:true}); window.scrollTo({top:0}); });
  }
  $('#app').setAttribute('aria-label', section);
  if (securitySnapshot?.scope !== JSON.stringify([state.config?.organization, state.config?.project])) securitySnapshot = null;
  if (maintenanceSnapshot?.scope !== JSON.stringify([state.mode, state.config?.organization, state.config?.project])) maintenanceSnapshot = null;
  if (testPlansSnapshot?.scope !== JSON.stringify([state.mode, state.config?.organization, state.config?.project])) testPlansSnapshot = null;
  syncMaintenanceBar();
  if (tab === 'home') { $('#app').innerHTML = homeView(); return; }
  if (tab === 'timelines') { renderTimelines(); return; }
  if (tab === 'maintenance') { $('#app').innerHTML = maintenanceView(maintenanceSources(), state, { setup: maintenanceSetup, tools: jiraGear() }); syncJiraScope(); syncMaintenanceBar(); return; }
  if (tab === 'my-iteration') { $('#app').innerHTML = myIterationView(myIterationSnapshot, state); return; }
  if (tab === 'test-plans') { $('#app').innerHTML = testPlansView(testPlansSnapshot, state); return; }
  if (tab === 'reviews') { $('#app').innerHTML = reviewsView(state, prUi); return; }
  if (tab === 'pipelines') { $('#app').innerHTML = pipelinesView(state, { ...pipelineUi, copilot: prUi.copilot }); return; }
  if (tab === 'jira') { renderJira(); return; }
  if (tab === 'permissions') { $('#app').innerHTML = permissionsView(securitySnapshot, state.config); return; }
  if(!ws){
    $('#app').innerHTML=`<div class="empty-panel"><h1>Planifica tu iteración</h1><p>${state.config ? `Importa ${escape(state.config.project)} / ${escape(state.config.team)} para traer sus iteraciones, capacidad y tareas abiertas. Solo se lee Azure DevOps: nada se modifica hasta que revises y sincronices.` : 'Conecta tu organización de Azure DevOps para traer iteraciones, capacidad y tareas, o prueba antes con un ejemplo que nunca contacta con Azure.'}</p><div class="actions"><button class="button primary" data-action="${state.config ? 'import' : 'connect'}">${state.config ? 'Importar equipo' : 'Conectar Azure DevOps'}</button><button class="button" data-action="demo">Probar con un ejemplo</button></div></div>`;return;
  }
  // Redrawing keeps the horizontal position of the capacity grid and the scroll of
  // each column that scrolls on its own.
  const gridScroll=$('.capacity-grid-wrap')?.scrollLeft ?? 0, scrolls=keptScrolls();
  $('#app').innerHTML=`${stepTabs()}
  <div id="planning-view">${stepView()}</div>
  ${ws.warnings.length ? `<details class="import-notices"><summary>${ws.warnings.length} avisos de importación</summary>${ws.warnings.map(w=>`<p>${escape(w)}</p>`).join('')}</details>` : ''}
  ${ws.refreshWarnings?.length ? `<details class="import-notices"><summary>${plural(ws.refreshWarnings.length,'aviso')} de la última actualización</summary>${ws.refreshWarnings.map(w=>`<p>${escape(w)}</p>`).join('')}</details>` : ''}`;
  fitCapacityGrid();
  if(gridScroll && $('.capacity-grid-wrap')) $('.capacity-grid-wrap').scrollLeft=gridScroll;
  restoreScrolls(scrolls);
  fitBoardColumns();
  if (PLANNING_JIRA_TABS[tab]) ensurePlanningJira();
  if((backlogQuery.trim() || backlogFilter) && $('#backlog-count')) $('#backlog-count').textContent=leftPanelCount();
}
async function editTask(id, refreshStates = false) {
  const ws = state.workspace, item = ws.effectiveItems.find(i=>i.id === id);
  if (!item) throw new Error('La tarea ya no está disponible.');
  if (item.contextOnly) {toast('Este elemento es solo contexto de otro equipo.');return;}
  const scope=ws.sources ? ws.sources.find(source=>source.id===item.sourceId) : ws;
  let states=scope.workItemStates?.[item.type];
  if (isExecutable(item) && (!states?.length || refreshStates)) {
    showModal(`Estados de ${item.type}`, 'Cargando los estados disponibles de la tarea.', '<div id="connection-progress"></div>');
    states=(await importWithProgress($('#connection-progress'),null,{path:'/api/work-item-states',input:{type:item.type,sourceId:item.sourceId},title:'Consultando estados'})).states;
  }
  const history=ws.stateChanges?.[id] ?? (ws.drafts[id]?.state ? [ws.drafts[id].state] : []);
  const stateField=isExecutable(item) ? `<label class="form-field">Estado<select name="state">${[...new Set([item.state,...(states ?? []).map(s=>s.name)])].map(name=>`<option value="${escape(name)}" ${name===item.state ? 'selected' : ''}>${escape(name)}</option>`).join('')}</select><small>Cada estado que guardes se enviará en orden al sincronizar.</small></label><button type="button" class="link-button" data-action="refresh-task-states" data-task="${id}">Actualizar estados</button>${history.length ? `<p class="notice"><strong>Estados pendientes:</strong> ${[ws.items.find(i=>i.id===id).state,...history].map(escape).join(' → ')}</p>` : ''}` : '';
  const paths = [{ path:ws.settings.backlogIteration.path, name:'Backlog' },...planningIterations()];
  for (const path of [backlogDestination(ws,item), item.iterationPath]) {
    if (!paths.some(i=>i.path === path)) paths.push({ path, name:iterationName(path) });
  }
  showModal(`#${id} · ${item.type}`, item.title, `${azureLink(item) ? `<p class="azure-open">${azureLink(item,'Abrir en Azure DevOps ↗')}</p>` : ''}<form id="task-form" data-task="${id}">${stateField}<label class="form-field">Título<input name="title" required maxlength="255" value="${escape(item.title)}"></label><label class="form-field">Responsable<select name="assignedTo"><option value="">Sin asignar</option>${ws.members.map(m=>`<option value="${escape(key(m))}" ${key(m) === item.assignedTo ? 'selected' : ''}>${escape(m.displayName)}</option>`).join('')}${item.assignedTo && !ws.members.some(m=>key(m) === item.assignedTo) ? `<option value="${escape(item.assignedTo)}" selected>${escape(item.assigneeName || item.assignedTo)} (fuera del equipo)</option>` : ''}</select></label><label class="form-field">Iteración<select name="iterationPath">${paths.map(i=>`<option value="${escape(i.path)}" ${item.iterationPath === i.path ? 'selected' : ''}>${escape(i.name)}</option>`).join('')}</select></label><div class="grid2">${item.canPrioritize ? `<label class="form-field">Prioridad<select name="priority">${[1,2,3,4].map(p=>`<option value="${p}" ${item.priority === p ? 'selected' : ''}>P${p} · ${['Crítica','Alta','Media','Baja'][p-1]}</option>`).join('')}</select></label>` : ''}${item.canEstimateHours ? `<label class="form-field">Horas pendientes<input name="remainingWork" type="number" min="0" max="100000" step="0.25" value="${item.remainingWork ?? ''}" placeholder="Sin estimar"><small>Se guardan como trabajo restante.</small></label>` : `<div class="form-field">Estimación<span class="text-muted">${item.points !== null ? `${number(item.points)} puntos` : 'Sin estimar'} · consulta</span></div>`}</div><div class="notice">${ws.mode === 'demo' ? 'Datos de ejemplo. Puedes probar los cambios sin afectar a Azure DevOps.' : 'Este cambio se guarda en local. Se enviará cuando revises y confirmes la sincronización.'}</div></form>`, `${item.modified ? `<button class="button danger" data-action="discard-one" data-task="${id}">Deshacer cambios</button>` : '<button class="button" data-action="close">Cancelar</button>'}<button class="button primary" type="submit" form="task-form">Guardar en local</button>`);
  restrictAssignees($('#task-form [name="assignedTo"]'),item.assignedTo);
}
async function stage(id, changes) {
  await request('/api/stage', { edits:[{ id, changes }] }); review = null; render();
}
function renderSyncPanel() {
  if (!syncPanel.open) return;
  // Keep the progress target mounted while its operation updates it.
  if ((changesUi.loading || changesUi.syncing) && $('#changes-progress')) { const head=$('#changes-head'); if (head) head.outerHTML=changesHead(); return; }
  const content=$('#sync-content'), scroll=content.scrollTop;
  content.innerHTML=changesView();
  content.scrollTop=scroll;
}
function reviewChanges() {
  clearTimeout(syncCloseTimer);
  syncPanel.classList.remove('is-closing');
  if (!syncPanel.open) syncPanel.showModal();
  document.body.classList.add('sync-open');
  if (!changesUi.loading && !changesUi.syncing) {
    review=null;
    changesUi={...changesUi,error:'',confirmAll:false};
  }
  renderSyncPanel();
}
let syncCloseTimer;
function closeSyncPanel() {
  if (!syncPanel.open || syncPanel.classList.contains('is-closing')) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    syncPanel.close();
    return;
  }
  syncPanel.classList.add('is-closing');
  // Fallback in case the browser interrupts the CSS animation.
  syncCloseTimer=setTimeout(()=>syncPanel.close(),300);
}
syncPanel.addEventListener('animationend',event=>{
  if (event.target===syncPanel && event.animationName==='sync-panel-out' && syncPanel.classList.contains('is-closing')) syncPanel.close();
});
syncPanel.addEventListener('cancel',event=>{
  event.preventDefault();
  closeSyncPanel();
});
syncPanel.addEventListener('close',()=>{
  clearTimeout(syncCloseTimer);
  syncPanel.classList.remove('is-closing');
  document.body.classList.remove('sync-open');
  $('#sync-button').focus({preventScroll:true});
});
syncPanel.addEventListener('click',event=>{
  if (event.target!==syncPanel) return;
  const rect=syncPanel.getBoundingClientRect();
  if (event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) closeSyncPanel();
});
const reviewFresh = () => review && review.version===state.version && review.mode===state.mode;
// Opening the drawer compares the local changes with Azure DevOps once; any later
// local change invalidates the comparison and it is read again.
async function loadReview() {
  if (!syncPanel.open || changesUi.loading || changesUi.syncing || changesUi.error || reviewFresh() || !pendingCount()) return;
  if (pending) { setTimeout(loadReview,200); return; }
  changesUi.loading=true; render();
  try {
    review=(await importWithProgress($('#changes-progress'), null, { path: '/api/review', input: {}, title: state.mode==='demo' ? 'Revisando los cambios del ejemplo' : 'Comparando con Azure DevOps' })).review;
  } catch (error) {
    if (!changesUi.discarding) changesUi.error=error.message;
  } finally {
    changesUi.loading=false;
    if (changesUi.discarding) await discardAllChanges().catch(errorInModal); else render();
  }
}
// Descartar todo only changes the local copy, so it does not wait for the comparison
// with Azure: a running one is cancelled and everything is discarded when it stops.
async function discardAllChanges() {
  changesUi={...changesUi,confirmAll:false,notice:''};
  if (changesUi.loading) { changesUi.discarding=true; renderSyncPanel(); $('#changes-progress [data-cancel-operation]')?.click(); return; }
  changesUi={...changesUi,discarding:false,error:''};
  try { await request('/api/discard'); } finally { review=null; render(); }
  toast('Cambios locales descartados.');
}
function changesHead(summary='', sync='') {
  const discard=changesUi.discarding ? '<button class="button danger" disabled>Descartando…</button>'
    : changesUi.confirmAll ? `<span class="changes-confirm">¿Descartar ${plural(pendingCount(),'cambio')}? Se recuperan los valores importados.</span><button class="button" data-action="cancel-discard-all" data-while-busy>Cancelar</button><button class="button danger" data-action="confirm-discard" data-while-busy>Sí, descartar todo</button>`
    : '<button class="button danger" data-action="discard-all" data-while-busy>Descartar todo</button>';
  return `<header class="changes-heading" id="changes-head"><div><h2>${state.mode==='demo' ? 'Cambios del ejemplo' : 'Cambios pendientes'}</h2><p>${escape(summary || plural(pendingCount(),'cambio'))}</p></div><div class="changes-actions">${discard}${changesUi.confirmAll || changesUi.discarding ? '' : sync}</div></header>`;
}
function capacityText(entry, owner) {
  const hours=owner==='team' ? '' : entry.activities?.length ? entry.activities.map(a=>`${number(a.capacityPerDay)} h/día${a.name ? ` · ${a.name}` : ''}`).join(' + ') : '0 h/día';
  const off=entry.daysOff?.length ? entry.daysOff.map(r=>r.start===r.end ? date(r.start) : `${date(r.start)} – ${date(r.end)}`).join(', ') : 'sin días libres';
  return [hours,off].filter(Boolean).join(' · ');
}
// Incomplete splits are synced as they are and corrected in a later sync.
function incompleteAllocationsNotice() {
  const incomplete=review.incompleteAllocations ?? [];
  if (!incomplete.length) return '';
  return `<div class="notice warning">El reparto de capacidad se sincroniza con los datos actuales y se ajustará cuando lo completes: ${incomplete.map(p=>`${escape(p.label)} en ${escape(p.iteration)} (${p.missingEstimate ? 'tareas sin estimar, cuentan como 0 h' : 'sin días disponibles'})`).join('; ')}.</div>`;
}
function commentsReview() {
  const comments=review.comments ?? [];
  if (!comments.length) return '';
  return `<h3 class="review-section">Comentarios</h3>${comments.map(c=>`<section class="review-item"><div class="review-item-head"><h3>${taskId(state.workspace.items.find(i=>i.id===c.id) ?? c)} · ${escape(c.title)}</h3><button class="button small danger" data-action="discard-comment" data-key="${escape(c.key)}">Descartar</button></div><p class="comment-text">${renderMentions(c.text)}</p></section>`).join('')}`;
}
function capacityReview() {
  const plans=review.capacityPlans ?? [];
  if (!plans.length) return '';
  return `<h3 class="review-section">Capacidad y días libres</h3>${plans.map(plan=>`<section class="review-item"><div class="review-item-head"><h3>${escape(plan.iteration)} · ${escape(plan.label)}</h3><button class="button small danger" data-action="discard-capacity-change" data-source="${escape(plan.sourceId || '')}" data-iteration="${escape(plan.iterationId)}" data-owner="${escape(plan.key)}">${plan.sourceId ? 'Mantener la de Azure' : 'Descartar'}</button></div>${plan.sourceId ? `<p class="local-note">${number(plan.hours)} h de tareas · ${number(plan.ratio*100)} % de la capacidad · ${number(plan.allocated)} h disponibles en este proyecto</p>` : ''}<div class="change-row"><span class="change-label">${plan.key==='team' ? 'Días libres' : 'Capacidad'}</span><span class="change-old">${escape(capacityText(plan.remote,plan.key))}${plan.conflict ? `<small>Al importar: ${escape(capacityText(plan.original,plan.key))}</small>` : ''}</span><span>→</span><span class="change-new">${escape(capacityText(plan.after,plan.key))}${plan.conflict ? ' ⚠' : ''}</span></div>${plan.conflict ? `<p class="local-note">La capacidad ha cambiado en Azure DevOps desde tu importación. Si sincronizas sin elegir, se sobrescribe con tu valor local.</p><div class="conflict-actions">${plan.sourceId ? '' : `<button class="button small" data-action="resolve-capacity-remote" data-iteration="${escape(plan.iterationId)}" data-owner="${escape(plan.key)}">Conservar la de Azure</button>`}<button class="button small" data-source="${escape(plan.sourceId || '')}" data-action="resolve-capacity-local" data-iteration="${escape(plan.iterationId)}" data-owner="${escape(plan.key)}">Mantener mis cambios</button></div>` : ''}${plan.missing ? '<p class="local-note warning-text">La iteración o la persona ya no está disponible. Este cambio sigue pendiente.</p>' : ''}${plan.unverified ? '<p class="local-note">No se pudo leer en Azure DevOps. Se volverá a leer justo antes de enviarla: si alguien la ha cambiado, no se sobrescribirá. Si Azure sigue sin responder, se enviará tu valor.</p>' : ''}${plan.applied && !plan.conflict ? '<p class="local-note">Estos valores ya están aplicados. Se actualizará la copia local.</p>' : ''}</section>`).join('')}`;
}
// The review says exactly what will be written. Conflicts do not block, so the
// button states when synchronizing will overwrite values changed in Azure DevOps.
function reviewPlan(p) {
  const heading=`${p.creation ? 'Nuevo · Crear' : taskId(state.workspace.items.find(i=>i.id===p.id) ?? p)+' · Modificar'} · ${escape(p.title)}`;
  const route=p.stateSteps?.length ? `<p class="state-review"><strong>Cambios de estado:</strong> ${[p.remote?.state,...p.stateSteps].filter(Boolean).map(escape).join(' → ')}. Se aplican en orden; si falla un paso, los pasos restantes quedan pendientes.</p>` : '';
  const rows=p.changes.map(c=>`<div class="change-row"><span class="change-label">${escape(c.label)}</span><span class="change-old">${escape(pretty(c.field,c.before))}${c.conflict ? `<small>Al importar: ${escape(pretty(c.field,c.original))}</small>` : ''}</span><span>→</span><span class="change-new">${escape(pretty(c.field,c.after))}${c.conflict ? ' ⚠' : ''}</span></div>`).join('');
  const notes=[
    state.workspace.invalidRefreshTargets?.[p.id] && '<p class="local-note warning-text">Elige otra iteración antes de sincronizar este cambio.</p>',
    p.missing && '<p class="local-note">No se pudo leer esta tarea en Azure DevOps (puede haberse eliminado o no tienes acceso). No se enviará; el resto de cambios sí.</p>',
    p.unverified && '<p class="local-note">No se pudo leer en Azure DevOps. Solo se enviará si la tarea no ha cambiado desde la importación; si cambió, quedará pendiente para revisarla.</p>',
    p.conflicts.length && `<p class="local-note warning-text">${p.stateSequenceConflict ? 'Hubo una respuesta perdida y Azure ha cambiado después. Elige qué versión conservar para continuar la secuencia.' : `Alguien la ha cambiado en Azure DevOps desde tu importación. Si sincronizas sin elegir, tu versión local sobrescribirá ${p.conflicts.length===1 ? 'ese campo' : 'esos campos'}.`}</p><div class="conflict-actions"><button class="button small" data-action="resolve-remote" data-task="${p.id}">Conservar versión de Azure</button><button class="button small" data-action="resolve-local" data-task="${p.id}">Mantener mis cambios</button></div>`,
    !p.missing && !p.unverified && !p.stateSteps?.length && !Object.keys(p.updates).length && '<p class="local-note">Estos valores ya están aplicados en Azure DevOps. Solo se actualizará la copia local.</p>',
    p.validationError && `<p class="local-note warning-text">Azure DevOps no acepta esta creación: ${escape(p.validationError)}</p>`,
  ].filter(Boolean).join('');
  // Azure requires a description to create it: it is written here and sent with the creation.
  const description=p.needsDescription ? `<div class="notice warning">${p.item.description ? `«${escape(p.needsDescription.label)}» se enviará con la creación.` : `Azure DevOps exige «${escape(p.needsDescription.label)}» para crear este elemento. Sin ella no se creará.`}</div><textarea class="review-description" data-description="${p.id}" data-field="${escape(p.needsDescription.field)}" data-focus="description:${p.id}" rows="4" maxlength="20000" aria-label="${escape(p.needsDescription.label)}" placeholder="${escape(p.needsDescription.label)}">${escape(p.item.description ?? '')}</textarea>` : '';
  const discard=`<button class="button small danger" data-action="discard-change" data-task="${p.id}">${p.creation ? 'Descartar creación' : 'Descartar'}</button>`;
  return `<section class="review-item"><div class="review-item-head"><h3>${heading}</h3>${discard}</div>${route}${rows}${notes}${description}</section>`;
}
function changesView() {
  const notice=changesUi.notice;
  if (changesUi.syncing) return `${notice}<div id="changes-progress"></div>`;
  if (changesUi.loading) return `${notice}${changesHead()}<div id="changes-progress"></div>`;
  if (!pendingCount()) return `${notice}<div class="empty-panel"><h2>Sin cambios pendientes</h2><p>La copia local coincide con lo último importado o sincronizado.</p><div class="actions"><button class="button" data-action="close-sync">Cerrar</button></div></div>`;
  if (changesUi.error) return `${notice}${changesHead()}<div class="notice error">No se pudieron comparar los cambios con Azure DevOps: ${escape(changesUi.error)}</div><div class="actions changes-retry"><button class="button" data-action="retry-review">Reintentar</button></div>`;
  if (!reviewFresh()) { setTimeout(loadReview,0); return `${notice}${changesHead()}<div id="changes-progress"></div>`; }
  const demo=state.mode==='demo', plans=review.plans, capacity=review.capacityPlans ?? [];
  const conflicts=plans.reduce((sum,p)=>sum+p.conflicts.length,0)+capacity.filter(p=>p.conflict).length;
  const summary=[plural(plans.length,'tarea'),...(capacity.length ? [plural(capacity.length,'ajuste de capacidad','ajustes de capacidad')] : []),...(review.comments?.length ? [plural(review.comments.length,'comentario')] : []),demo ? 'datos de ejemplo' : 'comparados con la versión actual de Azure DevOps'].join(' · ');
  const unreadable=review.unreadable?.length ? `<div class="notice warning">No se pudo leer parte de Azure DevOps para compararla: ${review.unreadable.map(escape).join('; ')}. Antes de escribirlo se vuelve a comprobar, para no sobrescribir lo que otra persona haya cambiado desde la importación.</div>` : '';
  const conflictNotice=conflicts ? `<div class="notice warning"><strong>${plural(conflicts,'conflicto')}.</strong> Algo ha cambiado en Azure DevOps desde tu importación. Elige qué versión conservar en cada caso; si sincronizas sin elegir, se enviará tu versión local.</div>` : '';
  const syncLabel=demo ? 'Confirmar simulación' : conflicts ? `Sincronizar y sobrescribir ${plural(conflicts,'conflicto')}` : 'Sincronizar con Azure DevOps';
  const sync=review.token ? `<button class="button primary ${conflicts && !demo ? 'danger' : ''}" data-action="sync">${escape(syncLabel)} ↗</button>` : '';
  return `${notice}<section class="changes-page">${changesHead(summary,sync)}<p class="local-note">Se envían las asignaciones, iteraciones, prioridades, horas y estados que has cambiado. Los comentarios se publican en cada tarea. Descartar un cambio lo deshace solo en local.</p>${unreadable}${conflictNotice}<div class="changes-list">${plans.map(reviewPlan).join('')}${incompleteAllocationsNotice()}${capacityReview()}${commentsReview()}</div></section>`;
}
async function synchronize() {
  const token=review.token, title=state.mode==='demo' ? 'Simulando sincronización' : 'Sincronizando cambios';
  changesUi={...changesUi,syncing:true,notice:'',confirmAll:false}; render();
  let data;
  try { data=await importWithProgress($('#changes-progress'), null, { path: '/api/sync', input: { token }, title }); }
  catch (error) { changesUi.notice=`<div class="notice error">${escape(error.message)}</div>`; }
  finally { changesUi.syncing=false; review=null; }
  if (data) {
    const result=data.result, capacity=result.capacity ?? { successes:[], failures:[] }, comments=result.comments ?? { successes:[], failures:[] };
    const failed=result.failures.length+capacity.failures.length+comments.failures.length, succeeded=result.successes.length+capacity.successes.length+comments.successes.length;
    const confirmed=[plural(result.successes.length,'tarea'), ...(capacity.successes.length ? [plural(capacity.successes.length,'ajuste de capacidad','ajustes de capacidad')] : []), ...(comments.successes.length ? [plural(comments.successes.length,'comentario')] : [])];
    const done=succeeded ? `Se han confirmado ${confirmed.length>1 ? `${confirmed.slice(0,-1).join(', ')} y ${confirmed.at(-1)}` : confirmed[0]}${result.demo ? ' en el ejemplo local' : ' en Azure DevOps'}.` : 'No se ha confirmado ningún cambio.';
    changesUi.notice=failed
      ? `<div class="notice warning changes-result"><strong>${succeeded ? 'Sincronización parcial.' : 'No se pudo sincronizar.'}</strong> ${escape(done)} Lo que falló sigue abajo como pendiente.${result.failures.map(f=>`<p class="inline-error">${taskId(state.workspace?.items.find(i=>i.id===f.id) ?? f)}: ${escape(f.error)}</p>`).join('')}${capacity.failures.map(f=>`<p class="inline-error">${escape(f.label)}: ${escape(f.error)}</p>`).join('')}${comments.failures.map(f=>`<p class="inline-error">Comentario en #${escape(String(f.id))}: ${escape(f.error)}. Si llegó a publicarse, descártalo antes de volver a sincronizar.</p>`).join('')}</div>`
      : `<div class="notice changes-result"><strong>${result.demo ? 'Simulación completada.' : 'Cambios sincronizados.'}</strong> ${escape(done)}</div>`;
  }
  render();
}
// Download replaces the local copy of the iteration's capacity with Azure; the
// changes go up with the rest in Cambios pendientes.
function capacityControls() {
  const ws=state.workspace, iteration=selected(), previous=iteration && previousIteration(ws.iterations,iteration.id);
  if(!iteration || (ws?.mode!=='azure' && !previous)) return '';
  const copy=previous ? `<button class="button small" data-action="copy-capacity" title="Copia las horas al día de cada persona en ${escape(previous.name)}; los días libres no cambian">Copiar de ${escape(previous.name)}</button>` : '';
  const download=ws.mode==='azure' ? `<button class="button small" data-action="download-capacity" title="Sobrescribe la capacidad local de ${escape(iteration.name)} con la de Azure DevOps">Descargar capacidad</button>` : '';
  const pending=Object.keys(ws.capacityDownloads?.[iteration.id]?.local ?? {}).length;
  const choices=pending ? `<button class="button small primary" data-action="download-choice-all" data-choice="azure">Validar todo Azure (${pending})</button><button class="button small" data-action="download-choice-all" data-choice="local">Quedarme con todo lo mío</button>` : '';
  return `<div class="workspace-controls">${choices}${copy}${download}</div>${download ? '<div id="capacity-download-progress" hidden></div>' : ''}`;
}
async function copyCapacity() {
  const ws=state.workspace;
  await trackCapacity(ws.members.map(m=>m.id),()=>request('/api/copy-capacity',{ iterationId:selectedIteration }));
  $('[data-action="copy-capacity"]')?.focus({preventScroll:true});
}
async function downloadCapacity() {
  const iteration=selected();
  await importWithProgress($('#capacity-download-progress'),null,{path:'/api/download-capacity',input:{iterationId:iteration.id},title:`Descargando la capacidad de ${iteration.name}`});
  review=null;render();
  const differences=Object.keys(state.workspace.capacityDownloads?.[iteration.id]?.local ?? {}).length;
  toast(differences ? `Capacidad descargada. ${plural(differences,'diferencia','diferencias')} con tu copia local por validar.` : 'Capacidad descargada. Coincide con tu copia local.');
}
// Only the selected mention chips carry @<identity>; ordinary names stay text.
// `id`: a task, or «bulk» for the tasks chosen with their box.
async function submitComment(id) {
  if (id==='bulk') return submitBulkComment();
  id=Number(id);
  const text=(commentDrafts[id] ?? '').trim();
  if (!text) { $(`[data-comment-for="${id}"]`)?.focus(); return; }
  await request('/api/comment',{id,text});
  delete commentDrafts[id];mentionUi=null;review=null;render();
  $(`[data-comment-for="${id}"]`)?.focus({preventScroll:true});
  toast('Comentario guardado. Se publicará al sincronizar.');
}
async function submitBulkComment() {
  const text=(commentDrafts.bulk ?? '').trim(), ids=[...selectedTasks];
  if (!text || !ids.length) { $('[data-comment-for="bulk"]')?.focus(); return; }
  await request('/api/comments',{ids,text});
  delete commentDrafts.bulk;mentionUi=null;selectedTasks.clear();review=null;render();
  toast(`Comentario guardado en ${plural(ids.length,'tarea')}. Se publicará al sincronizar.`);
}
// @ offers «Asignado» and the people in the sprint, filtered as the name is typed.
function updateMentions(textarea) {
  const id=textarea.dataset.commentFor, caret=commentSelection(textarea).start, before=commentText(textarea).slice(0,caret), match=before.match(/(?:^|\s)@([^@<>\r\n]*)$/);
  const list=textarea.parentElement.querySelector('.mention-list');
  if (!match) { mentionUi=null; list.hidden=true; return; }
  const wanted=plain(match[1]), people=[...(plain(ASSIGNEE.displayName).startsWith(wanted) ? [ASSIGNEE] : []),...planningMembers().filter(m=>plain(`${m.displayName} ${m.uniqueName ?? ''}`).includes(wanted))].slice(0,8);
  if (!people.length) { mentionUi=null; list.hidden=true; return; }
  const index=mentionUi?.id===id ? Math.min(mentionUi.index,people.length-1) : 0;
  mentionUi={id,start:before.length-match[1].length-1,end:caret,people,index};
  list.innerHTML=people.map((m,i)=>`<button type="button" role="option" class="mention-option" data-action="pick-mention" data-index="${i}" aria-selected="${i===index}" ${m.assignee ? 'title="Quien tenga asignada cada tarea"' : ''}>${m.assignee ? '<span class="avatar assignee" aria-hidden="true">@</span>' : `<span class="avatar c${state.workspace.members.indexOf(m)%4}">${escape(initials(m.displayName))}</span>`}${escape(m.displayName)}</button>`).join('');
  list.hidden=false;
}
function pickMention(index) {
  const ui=mentionUi, textarea=ui && $(`[data-comment-for="${ui.id}"]`), person=ui?.people[index];
  if (!textarea || !person) return;
  const identity=person.assignee ? 'asignado' : person.uniqueName || person.id;
  const inserted=`@<${identity}> `;
  if (!replaceCommentRange(textarea,ui.start,ui.end,inserted)) { toast('El comentario admite hasta 4000 caracteres.','warning');return; }
  mentionUi=null;textarea.parentElement.querySelector('.mention-list').hidden=true;

}
// Tasks and hierarchy come from Azure while local changes stay on top of them.
async function downloadHierarchy() {
  await importWithProgress($('#backlog-progress'),null,{path:'/api/refresh-section',input:{section:'tasks'},title:'Descargando la jerarquía'});
  review=null;render();
  const pending=Object.keys(state.workspace.drafts ?? {}).length;
  toast(pending ? `Jerarquía descargada. Tus ${plural(pending,'cambio')} local${pending===1 ? '' : 'es'} siguen pendientes de sincronizar.` : 'Jerarquía descargada desde Azure DevOps.');
}
async function refreshPlanningSection(section) {
  const title=({iterations:'Actualizar iteraciones',capacity:'Actualizar capacidad',tasks:'Actualizar tareas y jerarquía'})[section];
  showModal(title,'Se conservan los datos y cambios locales de las demás secciones.','<div id="connection-progress"></div>');
  await importWithProgress($('#connection-progress'),null,{path:'/api/refresh-section',input:{section},title});
  modal.close();render();toast(state.mode==='demo' ? 'Datos de prueba actualizados.' : 'Sección actualizada desde Azure DevOps.');
}
async function importData(refreshAll = true) {
  showModal('Actualizar todos los proyectos', 'Leyendo los proyectos importados y comprobando los cambios pendientes.', '<div id="connection-progress"></div>');
  await importWithProgress($('#connection-progress'),null,{path:'/api/import',input:{refreshAll:refreshAll!==false},title:refreshAll===false ? 'Importando proyecto' : 'Actualizando todos los proyectos'});
  review = null;
  modal.close(); render();
  if (refreshAll && state.workspace.refreshWarnings?.length) showRefreshWarnings();
  else toast('Datos actualizados desde Azure DevOps.');
}
function showRefreshWarnings() {
  const warnings = state.workspace.refreshWarnings;
  showModal('Planificación actualizada', `Se conservan los cambios pendientes. Revisa ${plural(warnings.length,'aviso')} de Azure DevOps.`,
    `<ul>${warnings.map(warning=>`<li>${escape(warning)}</li>`).join('')}</ul>`,
    '<button class="button" data-action="close">Cerrar</button>' +
    (pendingCount() ? '<button class="button primary" data-action="review-refresh">Revisar cambios</button>' : ''));
}
async function loadSecurity() {
  const response = await fetch('/api/security', { headers: { 'X-Neo-CSRF': state.csrf } });
  if (!response.ok) throw new Error('No se pudo recuperar el informe de permisos.');
  securitySnapshot = (await response.json()).security;
}
async function securityQuery(descriptor, reauthenticate = false) {
  showModal(descriptor ? 'Analizar permisos' : 'Cargar grupos de permisos', 'Consulta real de Azure DevOps, solo de lectura.', '<div id="connection-progress"></div>');
  try {
    const result = await importWithProgress($('#connection-progress'), null, { path: descriptor ? '/api/security-audit' : '/api/security-groups', input: { descriptor, reauthenticate } });
    securitySnapshot = result.security;
    resetPermissionFilters(); tab = 'permissions'; modal.close(); render();
  } catch (error) {
    if (/\bAzure HTTP 401\b/.test(error.message)) {
      $('.modal-footer').innerHTML = `<button class="button" data-action="connect">Revisar conexión</button><button class="button primary" data-action="security-reconnect" data-descriptor="${escape(descriptor || '')}">Elegir cuenta en el navegador y reintentar</button>`;
    }
    throw error;
  }
}
// Home: the entry point to every area of the team management.
function homeView() {
  return `<section class="home"><div class="home-sections">
    <button class="home-card" data-action="open-planning"><span class="home-icon" aria-hidden="true">◷</span><strong>Planificación</strong>${pendingCount() ? `<small class="home-pending" title="Cambios guardados en local que aún no se han subido a Azure DevOps">${plural(pendingCount(),'pendiente')} de sincronizar</small>` : ''}</button>
    <button class="home-card timelines" data-action="open-timelines"><span class="home-icon" aria-hidden="true">☰</span><strong>Líneas temporales</strong></button>
    <button class="home-card my-iteration" data-action="open-my-iteration"><span class="home-icon" aria-hidden="true">▦</span><strong>Mi iteración</strong></button>
    <button class="home-card test-plans" data-action="open-test-plans"><span class="home-icon" aria-hidden="true">✓</span><strong>Planes de prueba</strong></button>
    <button class="home-card maintenance" data-action="open-maintenance"><span class="home-icon" aria-hidden="true">⚙</span><strong>Mantenimiento</strong></button>
    <button class="home-card reviews" data-action="open-reviews"><span class="home-icon" aria-hidden="true">⌥</span><strong>Revisión de PRs</strong></button>
    <button class="home-card pipelines" data-action="open-pipelines"><span class="home-icon" aria-hidden="true">▷</span><strong>Pipelines</strong></button>
    <button class="home-card permissions" data-action="permissions" ${state.mode === 'demo' ? 'disabled title="Disponible en el modo Azure DevOps"' : ''}><span class="home-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z"/><path d="m8 12 3 3 5-6"/></svg></span><strong>Permisos</strong></button>
  </div></section>`;
}
async function loadMaintenance() {
  const response = await fetch('/api/maintenance', { headers: { 'X-Neo-CSRF': state.csrf } });
  if (!response.ok) throw new Error('No se pudo recuperar la consulta de mantenimiento.');
  maintenanceSnapshot = (await response.json()).maintenance;
}
async function loadMyIteration() {
  const response = await fetch('/api/my-iteration', { headers: { 'X-Neo-CSRF': state.csrf } });
  if (!response.ok) throw new Error('No se pudo recuperar la consulta de tu iteración.');
  myIterationSnapshot = (await response.json()).myIteration;
}
async function loadPipelines() {
  const response = await fetch('/api/pipelines', { headers: { 'X-Neo-CSRF': state.csrf } });
  if (!response.ok) throw new Error('No se pudo recuperar la consulta de pipelines.');
  pipelineUi.snapshot = (await response.json()).pipelines;
}
async function pipelinesQuery() {
  const result = await runOperation('/api/pipelines', {}, 'Pipelines', state.mode === 'demo' ? 'Datos de ejemplo' : state.config.project);
  pipelineUi.snapshot = result.pipelines; tab = 'pipelines'; render();
}
// The review of the last completed run: why it failed, or how to improve the pipeline.
async function startPipelineReview(pipelineId) {
  const pipeline = pipelineUi.snapshot?.pipelines.find(p => p.id === pipelineId), run = pipeline?.lastCompleted;
  let data;
  try { data = await runOperation('/api/pipeline-review', { pipelineId }, `Revisar ${pipeline?.name ?? 'el pipeline'}`, run ? `Ejecución #${run.number} · ${run.result === 'succeeded' ? 'cómo mejorarlo' : 'por qué falló'}` : ''); }
  catch (error) {
    if (error.reason !== 'copilot-auth') throw error;
    modal.close(); prUi.copilot = { isAuthenticated: false }; render(); window.scrollTo({ top: 0 });
    toast('GitHub Copilot no tiene sesión en este equipo.', 'error');
    return;
  }
  pipelineUi.pipelineId = pipelineId; pipelineUi.analysisId = data.analysisId; tab = 'pipelines'; render(); window.scrollTo({ top: 0 });
}
async function loadTestPlans() {
  const response = await fetch('/api/test-plans', { headers: { 'X-Neo-CSRF': state.csrf } });
  if (!response.ok) throw new Error('No se pudo recuperar la consulta de planes de prueba.');
  testPlansSnapshot = (await response.json()).testPlans;
}
// The plan chosen last in this browser is asked for again; without one, the
// server picks the current plan.
async function testPlansQuery(planId) {
  useTestPlansScope(testPlansScopeOf(state));
  showModal('Planes de prueba', state.mode === 'demo' ? 'Datos de ejemplo' : state.config.project, '<div id="connection-progress"></div>');
  const result = await importWithProgress($('#connection-progress'), null, { path: '/api/test-plans', input: { planId: planId ?? rememberedTestPlan() }, title: 'Consultando planes de prueba' });
  testPlansSnapshot = result.testPlans;
  if (testPlansSnapshot?.plan) chooseTestPlan(testPlansSnapshot.plan.id);
  tab = 'test-plans'; modal.close(); render();
}
async function myIterationQuery() {
  showModal('Mi iteración', state.mode === 'demo' ? 'Datos de ejemplo' : 'Elementos asignados a tu cuenta en la iteración actual.', '<div id="connection-progress"></div>');
  const result = await importWithProgress($('#connection-progress'), null, { path: '/api/my-iteration', input: {}, title: 'Consultando mi iteración' });
  myIterationSnapshot = result.myIteration; tab = 'my-iteration'; modal.close(); render();
}
// The closed items are only read when the person asks for them; the choice is
// remembered once the query with or without them succeeds.
async function maintenanceQuery(includeClosed = maintenanceIncludeClosed()) {
  const settings = state.maintenanceSettings;
  showModal(`Consultar ${settings.type}`, `${state.mode === 'demo' ? 'Datos de ejemplo' : state.config.project}${includeClosed ? '' : ` · estados distintos de ${settings.closedStates.join(', ') || 'ninguno'}`}.`, '<div id="connection-progress"></div>');
  const result = await importWithProgress($('#connection-progress'), null, { path: '/api/maintenance', input: { includeClosed }, title: `Consultando ${settings.type}${includeClosed ? '' : ' no cerrados'}` });
  maintenanceSnapshot = result.maintenance; setMaintenanceIncludeClosed(!!maintenanceSnapshot?.includeClosed); modal.close(); render();
}
function exportSecurity() {
  const blob = new Blob([JSON.stringify(securitySnapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = 'neo-team-permisos.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// An operation shown in its own dialog with progress; the dialog closes when it ends.
async function runOperation(path, input, title, subtitle) {
  showModal(title, subtitle, '<div id="connection-progress"></div>');
  const data = await importWithProgress($('#connection-progress'), null, { path, input, title });
  modal.close();
  return data;
}
async function startReview(input) {
  const demo = state.mode === 'demo';
  let data;
  try { data = await runOperation('/api/pr-review', input, 'Revisar con GitHub Copilot', demo ? 'Ejemplo: la revisión se simula y nada sale de este equipo.' : 'Se lee el pull request en Azure DevOps y GitHub Copilot revisa su diff. Todavía no se publica nada.'); }
  catch (error) {
    // Without a GitHub session nothing was read: show how to sign in instead of the error.
    if (error.reason !== 'copilot-auth') throw error;
    modal.close(); prUi.copilot = { isAuthenticated: false }; prUi.reviewId = null; tab = 'reviews'; render(); window.scrollTo({ top: 0 });
    toast('GitHub Copilot no tiene sesión en este equipo.', 'error');
    return;
  }
  prUi.reviewId = data.reviewId; tab = 'reviews'; render(); window.scrollTo({ top: 0 });
  toast('Revisión lista. Ajusta los comentarios y publica los que quieras.');
}
// The person's own pull requests, read in the background when entering the section,
// once per workspace and project (or again on demand).
async function loadMyPullRequests(force = false) {
  const scope = `${state.mode}|${state.config?.project ?? ''}`;
  if ((state.mode !== 'demo' && !state.config?.project) || state.busy || prUi.mine === 'loading' || (!force && prUi.mine && prUi.mineScope === scope)) return;
  prUi.mine = 'loading'; prUi.mineScope = scope; if (tab === 'reviews') render();
  const { response, data } = await send('/api/pr-mine', {}).catch(error => ({ data: { error: error.message } }));
  prUi.mine = response?.ok && data.mine ? data.mine : { error: data?.error || 'No se pudieron consultar tus pull requests.' };
  if (tab === 'reviews') render();
}
async function loadPullRequests(repository) {
  prUi.repository = repository; prUi.pullRequests = null;
  if (repository) prUi.pullRequests = (await runOperation('/api/pr-list', { repository }, 'Buscar pull requests', `Pull requests activos de «${repository}».`)).pullRequests;
  render();
}
const currentReview = () => state.prReviews?.find(r => r.id === prUi.reviewId);
async function saveFinding(el, change) {
  const focus = capacityFocus(document.activeElement);
  await request('/api/pr-finding', { id: prUi.reviewId, findingId: el.dataset.prSelect || el.dataset.prBody || el.dataset.prSuggestion, ...change });
  render();
  if (focus) $(focus)?.focus();
}
// Jira board: read from the server, redrawn only when it changes and never while a
// field of the section has the focus, so nothing jumps under the cursor.
function syncJiraDesktop() {
  const run = tab === 'jira' && ['reproduce', 'verify'].includes(jiraUi.board?.pipeline?.running?.stage) ? jiraUi.board.pipeline.running : null;
  // The board fits the window: each column, the assistant and the live log scroll on their own.
  document.body.classList.toggle('jira-fit', tab === 'jira' && !!state?.jira);
  // The title lets Neo Team find this browser window to keep it on the web monitor.
  if (run?.desktopTitle) document.title = run.desktopTitle;
  else if (tab === 'jira') document.title = 'Mantenimiento · Neo Team';
}
function renderJira() {
  syncJiraDesktop();
  const log = $('#app .jira-activity ol'), logScroll = log?.scrollTop ?? 0, logHeight = log?.scrollHeight ?? 0;
  const focus = document.activeElement?.dataset?.focus;
  // Who the prompt speaks to: chosen for the step at work; a new step starts with its agent.
  const to = jiraUi.to?.run === String(jiraUi.board?.pipeline?.running?.startedAt) ? jiraUi.to.value : null;
  // The head of Mantenimiento and its filters: the board shows, and Empezar takes, the tickets they leave.
  const sources = maintenanceSources(), scope = jiraUi.board?.tickets ? maintenanceScope(sources, state) : null;
  const head = tools => maintenanceHead(sources, state, { board: true, tools });
  $('#app').innerHTML = jiraView(state, { ...jiraUi, assistantClosed: jiraAssistantClosed, to, unread: jiraUnread(), head, shown: scope?.keys ? boardKeys(sources, state) : null, filtered: scope?.keys?.length ?? null, selected: new Set(maintenanceSelection()) }, prUi.copilot);
  syncMaintenanceBar();
  const nextLog = $('#app .jira-activity ol');
  if (nextLog && logScroll > 0) nextLog.scrollTop = logScroll + nextLog.scrollHeight - logHeight;
  restoreJiraForm();
  if (focus) $(`[data-focus="${CSS.escape(focus)}"]`)?.focus();
  askJiraComment();
  syncJiraScope();
}
// The bar that comments on every item chosen in Mantenimiento lives outside the page,
// so the board redrawing while the agents work never touches what is being written.
// The comment is published at once in Jira or Azure DevOps: Mantenimiento has no sync.
function syncMaintenanceBar() {
  const chosen = ['maintenance', 'jira'].includes(tab) ? maintenanceSelection() : [], count = chosen.length;
  let bar = $('#maintenance-bulk');
  if (!bar && !count) return;
  if (!bar) {
    document.body.insertAdjacentHTML('beforeend', `<div id="maintenance-bulk" class="bulk-bar" hidden><span class="bulk-count"></span><div class="comment-box"><textarea rows="2" maxlength="4000" data-maintenance-comment placeholder="Comentario…" aria-label="Comentario para los elementos seleccionados"></textarea></div><button type="button" class="button small primary" data-action="maintenance-comment" title="Publicar en cada uno (Ctrl+Enter)">Comentar</button><button type="button" class="close" data-action="maintenance-clear-selection" title="Quitar la selección" aria-label="Quitar la selección">×</button></div>`);
    bar = $('#maintenance-bulk');
  }
  bar.hidden = !count;
  const all = $('#app [data-maintenance-select-all][data-partial]');
  if (all) all.indeterminate = true;
  $('.bulk-count', bar).textContent = plural(count, chosen.every(id => id.startsWith('jira:')) ? 'ticket' : 'elemento');
}
// Choosing a box only touches the boxes, their rows and the bar.
function applyMaintenanceSelection() {
  const boxes = [...document.querySelectorAll('#app [data-maintenance-select]')];
  for (const box of boxes) { const on = isMaintenanceSelected(box.dataset.maintenanceSelect); box.checked = on; box.closest('.jira-card, tr, li')?.classList.toggle('selected', on); }
  const all = $('#app [data-maintenance-select-all]');
  if (all) { const on = boxes.filter(box => box.checked).length; all.checked = !!boxes.length && on === boxes.length; all.indeterminate = on > 0 && on < boxes.length; }
  syncMaintenanceBar();
}
async function submitMaintenanceComment() {
  const box = $('#maintenance-bulk textarea'), text = box.value.trim(), ids = maintenanceSelection();
  if (!text || !ids.length) { box.focus(); return; }
  const targets = ids.map(id => { const at = id.indexOf(':'), origin = id.slice(0, at), key = id.slice(at + 1); return { origin, key: origin === 'azure' ? Number(key) : key }; });
  const data = await request('/api/maintenance-comment', { targets, text });
  if (data.jira) jiraUi.board = data.jira;
  for (const id of data.posted) selectMaintenance(id, false);
  if (!data.failed.length) box.value = '';
  render();
  const simulated = state.mode === 'demo' ? ' (simulado)' : '';
  if (data.failed.length) toast(`Publicado en ${data.posted.length} de ${ids.length}${simulated}. Sin publicar: ${data.failed.map(f => `${f.name}: ${f.error}`).join(' · ')}`, 'error');
  else toast(`Comentario publicado en ${plural(data.posted.length, ids.every(id => id.startsWith('jira:')) ? 'ticket' : 'elemento')}${simulated}.`);
}
// What Mantenimiento shows: the Jira board and the Azure DevOps query, as far as each is there.
const maintenanceSources = () => ({ azure: maintenanceSnapshot, jira: jiraUi.board?.tickets ? jiraUi.board : null });
const jiraGear = () => state.jira && state.mode !== 'demo' ? '<button class="icon-button jira-gear" data-action="jira-settings" title="Configuración de Jira" aria-label="Configuración de Jira"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg></button>' : '';
// While Empezar works, it follows the filters: a change of what is seen changes what it takes next.
let jiraScopeSent = null;
function syncJiraScope() {
  const pipeline = jiraUi.board?.pipeline;
  if (!pipeline?.auto || !jiraUi.board?.tickets) { jiraScopeSent = null; return; }
  const keys = maintenanceScope(maintenanceSources(), state).keys, wanted = JSON.stringify(keys ? [...keys].sort() : null);
  if (wanted === JSON.stringify(pipeline.scope ? [...pipeline.scope].sort() : null) || wanted === jiraScopeSent) return;
  jiraScopeSent = wanted;
  send('/api/jira-scope', { keys }).then(({ response, data }) => { if (response?.ok && data.jira) jiraUi.board = data.jira; }).catch(() => {});
}
// A filter changed: the view is drawn again, keeping the field being written and its cursor.
function maintenanceFiltered(el) {
  const focus = el?.dataset?.focus, start = el?.selectionStart, end = el?.selectionEnd;
  if (tab === 'jira') renderJira(); else render();
  const next = focus && $(`[data-focus="${CSS.escape(focus)}"]`);
  if (!next) return;
  next.focus();
  try { if (start != null) next.setSelectionRange(start, end); } catch {}
}
// Updating acts on what is seen: on the board, the tickets of Jira the filters leave;
// in the list and the people view, also the items of Azure DevOps, unless only Jira is shown.
async function maintenanceRefresh() {
  const targets = refreshTargets(state, tab === 'jira');
  if (targets.jira) await jiraRefresh();
  if (targets.azure) await maintenanceQuery(maintenanceIncludeClosed());
}
async function jiraRefresh() {
  const { filters, keys } = maintenanceScope(maintenanceSources(), state);
  let data;
  try { data = await runOperation('/api/jira-refresh', { filters }, 'Actualizar desde Jira', state.jira.demo ? 'Ejemplo: nada se pide a Jira.' : keys ? 'Los tickets filtrados del tablero y del filtro.' : 'Los tickets del tablero y los nuevos del filtro.'); }
  catch (error) {
    // A rejected token is fixed right there: the update goes on once a new one connects.
    if (error.reason !== 'jira-token' || state.jira.tokenFromEnv) throw error;
    modal.close(); actions['jira-settings']();
    jiraUi.settingsError = 'token'; jiraUi.settingsDraft = {}; jiraUi.refreshAfterToken = true; restoreJiraForm();
    toast('Jira ha rechazado el token: crea otro y pégalo aquí.', 'error');
    return;
  }
  jiraUi.board = data.jira; jiraSeen = ''; render();
  if (data.result.blind) return toast(data.result.blind, 'warning');
  const { sync, collect } = data.result, news = sync.updated.filter(u => u.comments || u.attachments), failed = [...sync.failed, ...collect.failed];
  const parts = [
    collect.downloaded && `${collect.downloaded} descargado${collect.downloaded === 1 ? '' : 's'}${collect.filtered ? '' : ' del filtro'}${collect.limited ? ' (solo los primeros 200)' : ''}`,
    sync.closed.length && `${sync.closed.length} terminado${sync.closed.length === 1 ? '' : 's'} en Jira borrado${sync.closed.length === 1 ? '' : 's'} (${sync.closed.join(', ')})`,
    sync.gone.length && `${sync.gone.length} que ya no existe${sync.gone.length === 1 ? '' : 'n'} en Jira borrado${sync.gone.length === 1 ? '' : 's'} (${sync.gone.join(', ')})`,
    sync.placed.length && `${sync.placed.length} movido${sync.placed.length === 1 ? '' : 's'} según su estado en Jira (${sync.placed.join(', ')})`,
    news.length && `novedades en ${news.map(u => u.key).join(', ')}`,
    collect.left.length && `${collect.left.length} fuera del filtro borrado${collect.left.length === 1 ? '' : 's'} (${collect.left.join(', ')})`,
    sync.missing.length && `${sync.missing.length} sin comprobar en Jira (${sync.missing.join(', ')})`,
    failed.length && `${failed.length} con errores (${failed.map(f => f.key).join(', ')})`,
  ].filter(Boolean);
  toast(parts.length ? `${parts.join(' · ')}.` : `Todo al día: ${collect.filtered ? `${collect.found} filtrados de ${collect.total} en el filtro` : `${collect.total} tickets en el filtro`}.`, sync.missing.length || failed.length ? 'warning' : 'info');
}
// Mantenimiento opens on the board; the list and the people view read Azure DevOps
// the first time they open.
async function openMaintenance(next = 'board') {
  setMaintenanceView(next); maintenanceSetup = null;
  tab = next === 'board' ? 'jira' : 'maintenance'; jiraUi.view = 'board';
  await loadMaintenance().catch(() => {});
  render(); window.scrollTo({ top: 0 });
  if (state.jira && (!jiraUi.board || tab === 'jira')) { await loadJira().catch(() => {}); render(); }
  if (tab === 'jira' && state.jira) startJiraPolling();
  if (tab === 'maintenance' && !maintenanceSnapshot && refreshTargets(state, false).azure) await maintenanceQuery();
  if (state.jira && state.mode !== 'demo' && !prUi.copilot && !state.busy) {
    const { response, data } = await send('/api/copilot-status', {}).catch(() => ({}));
    if (response?.ok && data.copilot) { prUi.copilot = data.copilot; await loadJira().catch(() => {}); if (tab === 'jira') render(); }
  }
}
// Each comment a step leaves ready is asked once, also after reloading: closed without
// deciding, it waits in the tab of its step.
function askJiraComment() {
  if (modal.open || jiraUi.view !== 'board') return;
  const item = pendingComments(jiraUi.board).find(c => !jiraAsked.has(`${c.key}#${c.index}`));
  if (!item) return;
  jiraAsked.add(`${item.key}#${item.index}`);
  send('/api/jira-comment', { key: item.key, index: item.index, asked: true }).catch(() => {});
  const prompt = commentPrompt(item);
  showModal(prompt.title, '', prompt.body, prompt.actions);
}
// What was typed in the Jira form survives a failed save or a redraw; the token is
// only put back as the field's value, never in the HTML.
function restoreJiraForm() {
  const form = $('#jira-settings-form'), draft = jiraUi.settingsDraft;
  if (!form || !draft) return;
  for (const [name, value] of Object.entries(draft)) {
    const field = form.elements[name];
    if (!field) continue;
    if (field.type === 'checkbox') field.checked = !!value; else field.value = value ?? '';
  }
  form.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
  const wrong = jiraUi.settingsError && form.elements[jiraUi.settingsError];
  if (wrong) { wrong.setAttribute('aria-invalid', 'true'); wrong.focus(); wrong.select?.(); }
}
let jiraPolling = false, jiraSeen = '', pointerDown = false;
// The ticket popup: redrawn in place, keeping the open sections and its scroll.
const ticketOpen = () => modal.open && !!jiraUi.detail && !!$('#jira-ticket');
const jiraFileUrl = path => `/api/jira-file?key=${encodeURIComponent(jiraUi.detail?.key ?? '')}&path=${encodeURIComponent(path)}&s=${encodeURIComponent(state.csrf)}`;
// Writing to the agent does not freeze its live log: the log is redrawn around the
// prompt, which keeps the focus and the cursor where they were.
// Who a chat box or button talks to: the agent at work (no target), the agent of a
// step that ended ({ key, index }) or the general assistant ({ general: true }).
function jiraChatTarget(el) {
  if (el?.dataset?.general === 'true') return { general: true };
  return el?.dataset?.index !== undefined ? { key: el.dataset.key, index: Number(el.dataset.index) } : {};
}
const jiraChatId = target => target.general ? 'general' : target.index !== undefined ? `${target.key}#${target.index}` : null;
function keepingTell(redraw) {
  const box = document.activeElement?.dataset?.jiraTell !== undefined ? document.activeElement : null;
  const inModal = !!box && modal.contains(box), start = box?.selectionStart, end = box?.selectionEnd;
  redraw();
  const focus = box && `[data-focus="${CSS.escape(box.dataset.focus)}"]`;
  const next = box && (inModal ? $(`#jira-ticket ${focus}`) : $(`#app ${focus}`));
  if (next && !next.disabled) { next.focus({ preventScroll: true }); next.setSelectionRange(start, end); }
}
function refreshTicket() {
  const current = $('#jira-ticket');
  if (!current || !modal.open) return;
  const open = new Set([...current.querySelectorAll('details[data-part]')].map(d => [d.dataset.part, d.open]).filter(([, isOpen]) => isOpen).map(([part]) => part));
  const closed = new Set([...current.querySelectorAll('details[data-part]')].filter(d => !d.open).map(d => d.dataset.part));
  const body = $('.modal-body', modal), scroll = body?.scrollTop ?? 0;
  const log = current.querySelector('.jira-activity ol'), logScroll = log?.scrollTop ?? 0, logHeight = log?.scrollHeight ?? 0;
  current.outerHTML = ticketDetail(jiraUi.board, jiraUi.detail, state.jira?.demo, jiraUi.answers, jiraUi.ticketTab, jiraFileUrl, jiraUi.tell, jiraUi.tells);
  $('.modal-head > div', modal).innerHTML = ticketHead(jiraUi.board, jiraUi.detail.key, state.jira?.demo);
  $('#jira-ticket').querySelectorAll('details[data-part]').forEach(d => { if (open.has(d.dataset.part)) d.open = true; if (closed.has(d.dataset.part)) d.open = false; });
  if (body) body.scrollTop = scroll;
  const nextLog = $('#jira-ticket .jira-activity ol');
  if (nextLog && logScroll > 0) nextLog.scrollTop = logScroll + nextLog.scrollHeight - logHeight;
}
// The close event arrives a moment later: if the popup was opened again meanwhile, it stays.
modal.addEventListener('close', () => { if (jiraUi.detail && !modal.open) { jiraUi.detail = null; syncUrl(); } });
// A redraw between pressing and releasing would lose the click.
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
document.addEventListener('pointerup', () => { setTimeout(() => { pointerDown = false; }, 0); }, true);
document.addEventListener('pointercancel', () => { pointerDown = false; }, true);
// The tickets of Planificación are read from Jira on entering Estimación or Desarrollo
// for the first time with this filter, and again with ⟳ (or Intro in the filter).
async function submitPlanningJiraComment(form) {
  const section=tab, ui=planningJiraUi(section), key=form.dataset.key;
  ui.comments ??= {}; const draft=ui.comments[key] ??= {text:form.elements.text.value};
  if(draft.posting)return;
  const text=form.elements.text.value.trim();draft.text=form.elements.text.value;
  if(!text || text.length>4000){draft.error='Escribe el comentario (hasta 4000 caracteres).';render();return;}
  draft.posting=true;draft.error='';draft.notice='';render();
  try {
    const {posted}=await request('/api/planning-jira-comment',{section,key,text});
    draft.text='';draft.notice=`Comentario publicado en ${posted.key}${posted.simulated ? ' (simulado)' : ''}.`;
  } catch(error) {draft.error=error.message;}
  finally {draft.posting=false;if(tab===section && planningJiraUi(section)===ui)render();}
}
function ensurePlanningJira() {
  pjUi = planningJiraUi();
  if (!pjUi.data && !pjUi.loading && !pjUi.error && state.jira && planningFilter(tab)) loadPlanningJira(tab);
}
async function loadPlanningJira(section = tab) {
  const ui = planningJiraUi(section), mode = state.mode;
  ui.loading = true; ui.error = ''; render();
  const url = `/api/planning-jira?section=${encodeURIComponent(section)}`;
  try {
    let response = await fetch(url, { headers: { 'X-Neo-CSRF': state.csrf } });
    let data = await response.json().catch(() => ({}));
    if (response.status === 403 && data.reason === 'session') {
      await loadState(false);
      if (mode !== state.mode || planningJiraUi(section) !== ui) return;
      response = await fetch(url, { headers: { 'X-Neo-CSRF': state.csrf } });
      data = await response.json().catch(() => ({}));
    }
    if (!response.ok) throw new Error(data.error || 'No se pudo consultar Jira.');
    ui.data = data.planningJira;
  } catch (error) { ui.error = error.message; ui.data = null; }
  finally { ui.loading = false; if (tab === section && mode === state.mode) render(); }
}
async function loadJira() {
  let response = await fetch('/api/jira', { headers: { 'X-Neo-CSRF': state.csrf } });
  let data = await response.json().catch(() => ({}));
  // The server restarted: renew the local session and read again.
  if (response.status === 403 && data.reason === 'session') {
    await loadState(false);
    response = await fetch('/api/jira', { headers: { 'X-Neo-CSRF': state.csrf } });
    data = await response.json().catch(() => ({}));
  }
  jiraUi.board = response.ok ? data.jira : { error: data.error || 'No se pudo leer el tablero de Jira.' };
  syncJiraDesktop();
  const run = jiraUi.board.pipeline?.running;
  if (ticketOpen() && ['reproduce', 'verify'].includes(run?.stage) && jiraUi.detail.key !== run.key) {
    await loadJiraTicket(run.key);
    jiraUi.ticketTab = null;
    $('#modal-title').textContent = `${run.key} · ${jiraUi.detail.summary ?? ''}`;
    syncUrl();
  }
  const ticket = ticketOpen() && jiraUi.board.tickets?.find(t => t.key === jiraUi.detail?.key);
  if (ticket && ticket.changedAt !== jiraUi.detail.changedAt) await loadJiraTicket(ticket.key);
}
async function loadJiraTicket(key) {
  const response = await fetch(`/api/jira-ticket?key=${encodeURIComponent(key)}`, { headers: { 'X-Neo-CSRF': state.csrf } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  jiraUi.detail = data.ticket;
}
// Sharing the state of a ticket. When both computers worked on it, nothing is replaced:
// the card shows the choice instead of an error.
async function jiraSharing(path, input, title, subtitle) {
  try { return await runOperation(path, input, title, subtitle); }
  catch (error) {
    await loadJira().catch(() => {}); jiraSeen = '';
    if (error.reason === 'diverged') { modal.close(); render(); toast(error.message, 'warning'); return null; }
    render(); throw error;
  }
}
async function startJiraPolling() {
  if (jiraPolling) return;
  jiraPolling = true;
  try {
    while (tab === 'jira' && state.jira) {
      await loadJira().catch(() => {});
      const seen = JSON.stringify([jiraUi.board, jiraUi.detail?.changedAt]);
      const telling = document.activeElement?.dataset?.jiraTell !== undefined;
      const editing = !telling && $('#app').contains(document.activeElement) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);
      const typing = !telling && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
      if (seen !== jiraSeen && !pointerDown && !pending && tab === 'jira') {
        if (ticketOpen() && !typing) { jiraSeen = seen; keepingTell(refreshTicket); }
        else if (jiraUi.view === 'board' && !editing && !modal.open) { jiraSeen = seen; keepingTell(renderJira); }
      }
      const busy = jiraUi.board?.pipeline?.running || jiraUi.board?.pipeline?.general?.conversation || Object.keys(jiraUi.board?.pipeline?.chats ?? {}).length;
      await new Promise(done => setTimeout(done, busy ? 1000 : 4000));
    }
  } finally { jiraPolling = false; }
}
async function jiraAction(path, input) {
  const data = await request(path, input);
  if (data.jira) jiraUi.board = data.jira;
  if (ticketOpen()) { await loadJiraTicket(jiraUi.detail.key).catch(() => {}); refreshTicket(); }
  render();
  return data;
}
async function switchMode(mode) {
  if (mode === state.mode) return;
  if (pending || state.busy) return;
  await request('/api/mode', { mode });
  selectedIteration = ''; review = null;
  changesUi = { loading:false, syncing:false, error:'', notice:'', confirmAll:false };
  planningPeriod = null; previousShown = null;
  lastPlanningTab = 'configuration'; tab = 'home';
  render();
  toast(mode === 'demo' ? 'Modo de prueba activado. Tus datos reales se conservan.' : 'Modo real activado. Tus pruebas se conservan por separado.');
}
// Líneas temporales: the list is edited here at once and saved in the background, so
// reordering and trying owners never waits for the server.
let timelineUi = { list: null, scope: null, id: null, pickerOpen: undefined, confirmDelete: false, vacations: {}, vacationsFor: null, years: [], zoom: DAY_WIDTH, dayWidth: DAY_WIDTH, fitWidth: 0 };
// The zoom is a preference of this browser: pixels per day, or "fit" to see it all.
try { const saved = localStorage.getItem('neo-team:timeline-zoom'); if (saved === 'fit' || Number(saved) > 0) timelineUi.zoom = saved === 'fit' ? 'fit' : Number(saved); } catch { /* The default zoom applies. */ }
const timelineDirty = new Set();
let timelineSaveTimer, timelineDragging = null;
function timelineList() {
  if (timelineUi.scope !== state.mode || !timelineUi.list) Object.assign(timelineUi, { list: structuredClone(state.timelines ?? []).map(withFilter), vacations: structuredClone(state.vacations ?? {}), vacationsFor: null, scope: state.mode, confirmDelete: false });
  return timelineUi.list;
}
const currentTimeline = () => { const list = timelineList(); return list.find(t => t.id === timelineUi.id) ?? list[0] ?? null; };
// The calendar's label column, as wide as the stylesheet makes it.
const timelineLabelWidth = () => innerWidth <= 900 ? 270 : 580;
function renderTimelines(focus = '') {
  const scroll = $('[data-tl-scroll]'), left = scroll?.scrollLeft ?? 0, top = scroll?.scrollTop ?? 0;
  const app = $('#app'), padding = getComputedStyle(app);
  timelineUi.fitWidth = app.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight) - timelineLabelWidth() - 4;
  timelineList();
  timelineUi.id = currentTimeline()?.id ?? null;
  $('#app').innerHTML = timelineView(state.workspace, timelineUi, { memberName, taskLink: item => taskId(item) });
  const next = $('[data-tl-scroll]');
  if (next) { next.scrollLeft = left; next.scrollTop = top; }
  if (focus) $(focus)?.focus({ preventScroll: true });
}
function queueTimelineSave(id) {
  timelineDirty.add(id); clearTimeout(timelineSaveTimer);
  timelineSaveTimer = setTimeout(saveTimelines, 250);
}
async function saveTimelines() {
  if (pending) { timelineSaveTimer = setTimeout(saveTimelines, 200); return; }
  for (const id of [...timelineDirty]) {
    timelineDirty.delete(id);
    const timeline = timelineUi.list?.find(t => t.id === id);
    if (timeline) await request('/api/timeline', { timeline }).catch(error => toast(error.message, 'error'));
  }
}
// Holidays and vacations are shared by every timeline; each year is saved as it was left.
let vacationsSaveTimer;
function changeVacations(mutate, focus = '') {
  const who = timelineUi.vacationsFor, index = Math.max(0, (state.workspace?.members ?? []).findIndex(m => key(m) === who));
  const list = editableRanges(timelineUi.vacations, who, index, timelineUi.years);
  mutate(list);
  const years = [...new Set([...timelineUi.years, ...list.map(r => Number(r.start.slice(0, 4)))])];
  timelineUi.vacations = storeRanges(timelineUi.vacations, who, years, list);
  renderTimelines(focus);
  clearTimeout(vacationsSaveTimer); vacationsSaveTimer = setTimeout(saveVacations, 250);
}
async function saveVacations() {
  if (pending) { vacationsSaveTimer = setTimeout(saveVacations, 200); return; }
  await request('/api/vacations', { vacations: timelineUi.vacations }).catch(error => toast(error.message, 'error'));
}
// Zooming keeps in place the day under the pointer, or the one in the middle.
function setTimelineZoom(zoom, focus = '', pointerX = null) {
  const scroll = $('[data-tl-scroll]'), before = timelineUi.dayWidth, label = timelineLabelWidth();
  const box = scroll?.getBoundingClientRect(), anchor = scroll ? (pointerX === null ? (scroll.clientWidth - label) / 2 : Math.max(0, pointerX - box.left - label)) : 0;
  const day = scroll ? (scroll.scrollLeft + anchor) / before : 0;
  timelineUi.zoom = zoom;
  try { localStorage.setItem('neo-team:timeline-zoom', String(zoom)); } catch { /* Kept for this visit only. */ }
  renderTimelines(focus);
  const next = $('[data-tl-scroll]');
  if (next && zoom !== 'fit') next.scrollLeft = Math.max(0, day * timelineUi.dayWidth - anchor);
  else if (next) next.scrollLeft = 0;
}
let timelineWheel = 0, timelineResize;
document.addEventListener('wheel', event => {
  if (!event.ctrlKey || tab !== 'timelines' || !event.target.closest?.('[data-tl-scroll]')) return;
  event.preventDefault();
  timelineWheel += event.deltaY;
  if (Math.abs(timelineWheel) < 30) return;
  const zoom = zoomStep(timelineUi.dayWidth, timelineWheel > 0 ? -1 : 1);
  timelineWheel = 0;
  if (zoom !== timelineUi.dayWidth) setTimelineZoom(zoom, '', event.clientX);
}, { passive: false });
window.addEventListener('resize', () => { if (tab === 'timelines' && timelineUi.zoom === 'fit') { clearTimeout(timelineResize); timelineResize = setTimeout(() => renderTimelines(), 150); } });
function changeTimeline(mutate, focus = '') {
  const timeline = currentTimeline();
  if (!timeline) return;
  mutate(timeline); timelineUi.confirmDelete = false;
  renderTimelines(focus); queueTimelineSave(timeline.id);
}
// A story goes before or after another; a task before or after one of its own story.
function moveTimelineStory(timeline, id, target, after) {
  const stories = timelineStories(state.workspace, timeline).filter(s => s !== id), index = stories.indexOf(target);
  stories.splice(index < 0 ? stories.length : index + (after ? 1 : 0), 0, id);
  timeline.stories = stories;
}
function moveTimelineTask(timeline, id, story, target, after) {
  const group = timelineGroups(state.workspace, timeline).find(g => g.story.id === story);
  if (!group) return;
  const own = group.tasks.map(t => t.id), ids = own.filter(t => t !== id), index = target === null ? 0 : ids.indexOf(target) + (after ? 1 : 0);
  ids.splice(Math.max(0, index), 0, id);
  timeline.order = [...timeline.order.filter(t => !own.includes(t)), ...ids];
}
const timelineRef = value => { const [kind, id, story] = String(value ?? '').split(':'); return { kind, id: Number(id), story: Number(story ?? id) }; };
// Dropped on a row: the same story reorders; another story's task or story makes it wait for that.
function timelineDrop(row, event) {
  if (!timelineDragging || !row) return null;
  const from = timelineRef(timelineDragging), to = timelineRef(row.dataset.tlRow), box = row.getBoundingClientRect(), after = event.clientY > box.top + box.height / 2;
  if (from.kind === 'story') return to.kind !== 'story' || to.id === from.id ? null : { mode: after ? 'after' : 'before', apply: t => moveTimelineStory(t, from.id, to.id, after) };
  if (to.story === from.story) {
    if (to.kind === 'story') return { mode: 'after', apply: t => moveTimelineTask(t, from.id, from.story, null, false) };
    return to.id === from.id ? null : { mode: after ? 'after' : 'before', apply: t => moveTimelineTask(t, from.id, from.story, to.id, after) };
  }
  return { mode: 'link', target: to.id, apply: t => { t.after = { ...t.after, [from.id]: to.kind === 'story' ? `s:${to.id}` : `t:${to.id}` }; } };
}
function timelineDragStart(event) {
  const handle = event.target.closest('[data-tl-drag]');
  timelineDragging = handle.dataset.tlDrag;
  event.dataTransfer.setData('application/x-neo-timeline', timelineDragging); event.dataTransfer.effectAllowed = 'move';
  const row = handle.closest('.tl-row');
  if (row) event.dataTransfer.setDragImage(row, 12, row.offsetHeight / 2);
}
const clearTimelineDrop = () => document.querySelectorAll('.tl-drop-before, .tl-drop-after, .tl-drop-link').forEach(el => el.classList.remove('tl-drop-before', 'tl-drop-after', 'tl-drop-link'));
function moveTimelineByKey(handle, step) {
  const ref = timelineRef(handle.dataset.tlDrag), selector = `[data-tl-drag="${handle.dataset.tlDrag}"]`;
  changeTimeline(t => {
    if (ref.kind === 'story') { const stories = timelineStories(state.workspace, t), index = stories.indexOf(ref.id), target = stories[index + step]; if (target !== undefined) moveTimelineStory(t, ref.id, target, step > 0); return; }
    const ids = timelineGroups(state.workspace, t).find(g => g.story.id === ref.story)?.tasks.map(x => x.id) ?? [], target = ids[ids.indexOf(ref.id) + step];
    if (target !== undefined) moveTimelineTask(t, ref.id, ref.story, target, step > 0);
  }, selector);
}
function timelineDragOver(event) {
  if (!timelineDragging) return;
  const row = event.target.closest('[data-tl-row]'), drop = timelineDrop(row, event);
  clearTimelineDrop();
  if (!drop) return;
  event.preventDefault(); event.dataTransfer.dropEffect = 'move'; row.classList.add(`tl-drop-${drop.mode}`);
}
function timelineDropped(event) {
  if (!timelineDragging) return;
  const drop = timelineDrop(event.target.closest('[data-tl-row]'), event), dragged = timelineDragging;
  clearTimelineDrop(); timelineDragging = null;
  if (!drop) return;
  event.preventDefault(); changeTimeline(drop.apply, `[data-tl-drag="${dragged}"]`);
  if (drop.mode === 'link') toast(`#${timelineRef(dragged).id} va después de #${drop.target}.`);
}
const timelineListeners = { dragenter: timelineDragOver, dragover: timelineDragOver, drop: timelineDropped, dragend: () => { clearTimelineDrop(); timelineDragging = null; } };
for (const [type, listener] of Object.entries(timelineListeners)) document.addEventListener(type, listener);
// Owners tried in the timeline become local changes, pending synchronization like any other.
async function applyTimelineOwners() {
  const timeline = currentTimeline(), changed = timelineGroups(state.workspace, timeline).flatMap(g => g.tasks).filter(t => t.changed);
  for (let i = 0; i < changed.length; i += 200) await request('/api/stage', { edits: changed.slice(i, i + 200).map(t => ({ id: t.id, changes: { assignedTo: t.owner } })) });
  review = null;
  changeTimeline(t => { for (const task of changed) delete t.owners[task.id]; });
  toast(`${plural(changed.length, 'responsable')} guardado${changed.length === 1 ? '' : 's'} en local. Pendiente de sincronizar en Planificación.`);
}
// The filter of a timeline: what is typed applies after a pause, keeping the caret.
let timelineFilterTimer;
function setTimelineFilter(el) {
  const timeline = currentTimeline();
  if (!timeline?.filter) return;
  const kind = el.dataset.tlFilter, index = Number(el.dataset.index), value = el.value.slice(0, kind === 'text' ? 200 : 20000);
  const current = kind === 'text' ? timeline.filter.text : timeline.filter.conditions[index]?.value;
  if (current === undefined || current === value) return;
  const selector = kind === 'text' ? '[data-tl-filter="text"]' : `[data-tl-filter="condition"][data-index="${index}"]`, typing = document.activeElement === el;
  const caret = typing && el.tagName === 'INPUT' ? el.selectionStart : null;
  timelineUi.pickerOpen = true;
  changeTimeline(t => { t.filter = kind === 'text' ? { ...t.filter, text: value } : { ...t.filter, conditions: t.filter.conditions.map((c, i) => i === index ? { ...c, value } : c) }; }, typing ? selector : '');
  if (caret !== null) $(selector)?.setSelectionRange?.(caret, caret);
}
// Fields of the timeline, saved as they change.
function timelineChange(el) {
  if ('tlFilterAdd' in el.dataset) {
    const field = el.value, index = currentTimeline()?.filter?.conditions.length ?? 0;
    if (!field) return true;
    timelineUi.pickerOpen = true;
    changeTimeline(t => { t.filter = { ...t.filter, conditions: [...t.filter.conditions, { field, value: '' }] }; }, `[data-tl-filter="condition"][data-index="${index}"]`); return true;
  }
  if ('tlFilter' in el.dataset) { clearTimeout(timelineFilterTimer); setTimelineFilter(el); return true; }
  if (el.dataset.tlVac) {
    const index = Number(el.dataset.index), field = el.dataset.tlVac, value = field === 'name' ? el.value.replace(/\s+/g, ' ').trim().slice(0, 60) : el.value;
    if (field !== 'name' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) { renderTimelines(); return true; }
    changeVacations(list => {
      const range = list[index];
      if (!range) return;
      range[field] = value;
      if (range.end < range.start) { if (field === 'start') range.end = range.start; else range.start = range.end; }
    }, `[data-tl-vac="${field}"][data-index="${index}"]`); return true;
  }
  if ('tlOwner' in el.dataset) {
    const id = Number(el.dataset.tlOwner), item = state.workspace.effectiveItems.find(i => i.id === id);
    changeTimeline(t => { const owners = { ...t.owners }; if (el.value === (item?.assignedTo || '')) delete owners[id]; else owners[id] = el.value; t.owners = owners; }, `[data-tl-owner="${id}"]`); return true;
  }
  if ('tlAfter' in el.dataset) { const id = el.dataset.tlAfter; changeTimeline(t => { const after = { ...t.after }; if (el.value) after[id] = el.value; else delete after[id]; t.after = after; }, `[data-tl-after="${id}"]`); return true; }
  if ('tlStoryAfter' in el.dataset) { const id = el.dataset.tlStoryAfter; changeTimeline(t => { const after = { ...t.storyAfter }; if (el.value) after[id] = el.value; else delete after[id]; t.storyAfter = after; }, `[data-tl-story-after="${id}"]`); return true; }
  if ('tlRate' in el.dataset) {
    const owner = el.dataset.tlRate, value = Number(el.value);
    changeTimeline(t => { const rates = { ...t.rates }; if (el.value !== '' && value > 0 && value <= 24) rates[owner] = value; else delete rates[owner]; t.rates = rates; }, `[data-tl-rate="${CSS.escape(owner)}"]`); return true;
  }
  if (el.dataset.tlField === 'name') { const name = el.value.replace(/\s+/g, ' ').trim(); if (name) changeTimeline(t => { t.name = name.slice(0, 120); }); else renderTimelines(); return true; }
  if (el.dataset.tlField === 'start') { if (/^\d{4}-\d{2}-\d{2}$/.test(el.value)) changeTimeline(t => { t.start = el.value; }, '[data-tl-field="start"]'); else renderTimelines(); return true; }
  return false;
}
const actions = {
  permissions: async () => { if (state.mode === 'demo') { toast('Cambia al modo Azure DevOps para consultar permisos.'); return; } await loadSecurity(); resetPermissionFilters(); tab = 'permissions'; render(); if (!securitySnapshot && state.config?.project) await securityQuery(); },
  'security-back': () => { tab = lastPlanningTab; render(); },
  'security-reconnect': el => securityQuery(el.dataset.descriptor || undefined, true),
  'security-refresh': () => securityQuery(),
  'security-group': el => securityQuery(el.dataset.descriptor),
  'security-export': exportSecurity,
  'security-copy-source': async el => { await navigator.clipboard.writeText(JSON.stringify(securitySnapshot.report.coverage[Number(el.dataset.index)].diagnostics, null, 2)); toast('Diagnóstico de la petición copiado.'); },
  'security-diagnostics': async () => { await navigator.clipboard.writeText(JSON.stringify(securitySnapshot.catalog.diagnostics, null, 2)); toast('Diagnóstico copiado. No contiene credenciales ni nombres de usuarios.'); },
  'security-page': el => filterPermissions(securitySnapshot.report, 'page', el.dataset.direction),
  home: () => { tab = 'home'; render(); window.scrollTo({ top: 0 }); },
  'open-planning': () => { tab = lastPlanningTab; render(); },
  'open-timelines': () => { tab = 'timelines'; render(); },
  'tl-open': el => { timelineUi.id = el.dataset.timeline; timelineUi.confirmDelete = false; timelineUi.pickerOpen = undefined; render(); },
  'tl-new': () => {
    const list = timelineList(), id = crypto.randomUUID();
    list.push(newTimeline(id, `Línea temporal ${list.length + 1}`, localDay()));
    Object.assign(timelineUi, { id, confirmDelete: false, pickerOpen: true });
    render(); queueTimelineSave(id); $('[data-tl-filter="text"]')?.focus();
  },
  'tl-delete': async () => {
    const timeline = currentTimeline();
    if (!timeline) return;
    if (!timelineUi.confirmDelete) { timelineUi.confirmDelete = true; render(); $('[data-action="tl-delete"]')?.focus(); return; }
    timelineUi.list = timelineList().filter(t => t !== timeline); timelineDirty.delete(timeline.id);
    Object.assign(timelineUi, { id: timelineUi.list[0]?.id ?? null, confirmDelete: false, pickerOpen: undefined });
    render(); await request('/api/timeline', { remove: timeline.id });
  },
  'tl-vacations': el => { timelineUi.vacationsFor = timelineUi.vacationsFor === el.dataset.who ? null : el.dataset.who; renderTimelines(`[data-action="tl-vacations"][data-who="${CSS.escape(el.dataset.who)}"]`); },
  'tl-vac-close': () => { const who = timelineUi.vacationsFor; timelineUi.vacationsFor = null; renderTimelines(`[data-action="tl-vacations"][data-who="${CSS.escape(who ?? '')}"]`); },
  'tl-vac-add': () => {
    const start = currentTimeline()?.start ?? localDay();
    changeVacations(list => { list.push({ start, end: addDay(start, 4), name: '' }); });
    // The new range goes to its place by date: its unnamed row is the one to fill in.
    [...document.querySelectorAll('[data-tl-vac="name"]')].find(input => !input.value && input.parentElement.querySelector('[data-tl-vac="start"]').value === start)?.focus();
  },
  'tl-vac-remove': el => changeVacations(list => { list.splice(Number(el.dataset.index), 1); }, '[data-action="tl-vac-add"]'),
  'tl-vac-reset': () => {
    timelineUi.vacations = resetRanges(timelineUi.vacations, timelineUi.vacationsFor, timelineUi.years);
    renderTimelines('[data-action="tl-vac-add"]'); clearTimeout(vacationsSaveTimer); vacationsSaveTimer = setTimeout(saveVacations, 250);
  },
  'tl-zoom': el => {
    const zoom = 'fit' in el.dataset ? (timelineUi.zoom === 'fit' ? DAY_WIDTH : 'fit') : 'reset' in el.dataset ? DAY_WIDTH : zoomStep(timelineUi.dayWidth, Number(el.dataset.step));
    const focus = 'fit' in el.dataset ? '[data-action="tl-zoom"][data-fit]' : 'reset' in el.dataset ? '[data-action="tl-zoom"][data-fit]' : `[data-action="tl-zoom"][data-step="${el.dataset.step}"]`;
    setTimelineZoom(zoom, focus);
  },
  'tl-filter-remove': el => { const index = Number(el.dataset.index); timelineUi.pickerOpen = true; changeTimeline(t => { t.filter = { ...t.filter, conditions: t.filter.conditions.filter((_, i) => i !== index) }; }, '[data-tl-filter="text"]'); },
  'tl-apply-owners': applyTimelineOwners,
  'open-maintenance': () => openMaintenance(),
  'pj-connect': () => openMaintenance(),
  'pj-comment-open': el => {
    if (!pjUi.data?.entries.some(e=>e.key===el.dataset.key)) return;
    pjUi.commentOpen=el.dataset.key;pjUi.comments ??= {};
    pjUi.comments[el.dataset.key] ??= {text:''};render();$('#pj-comment-text')?.focus();
  },
  'pj-comment-close': () => {pjUi.commentOpen=null;render();},
  'pj-open': el => {
    const entry = pjUi.data?.entries.find(e => e.key === el.dataset.key);
    if (!entry) return;
    pjUi.open = entry.key; pjUi.draft = { title: entry.summary, story: false, parent: pjUi.parents.task ?? '' }; render();
    $('#pj-create-form [name="title"]')?.focus();
  },
  'pj-close': () => { const key = pjUi.open; pjUi.open = null; pjUi.draft = null; render(); $(`[data-action="pj-open"][data-key="${CSS.escape(key ?? '')}"]`)?.focus(); },
  'maintenance-refresh': () => maintenanceRefresh(),
  'open-my-iteration': async () => {
    await loadMyIteration(); tab = 'my-iteration'; render();
    if (!myIterationSnapshot && (state.config?.team || state.mode === 'demo')) await myIterationQuery();
  },
  'my-iteration-refresh': () => myIterationQuery(),
  'open-test-plans': async () => {
    await loadTestPlans(); tab = 'test-plans'; render();
    if (!testPlansSnapshot && (state.config?.project || state.mode === 'demo')) await testPlansQuery();
  },
  'test-plans-refresh': () => testPlansQuery(testPlansSnapshot?.plan?.id),
  'test-plans-clear-filters': () => { resetTestPlanFilters(); render(); $('[data-test-plans-filter="text"]')?.focus(); },
  'test-plans-outcome': el => toggleTestPlanOutcome(testPlansSnapshot, el.dataset.outcome),
  'test-plans-view': el => { setTestPlansView(el.dataset.view); render(); $(`[data-action="test-plans-view"][data-view="${el.dataset.view}"]`)?.focus(); },
  // A person, a suite or a cell of the matrix: pressing the active one again clears it.
  'test-plans-focus': el => {
    const { tester, suite, view } = el.dataset, again = el.getAttribute('aria-pressed') === 'true';
    focusTestPlans({ tester: tester === undefined ? undefined : again ? '' : tester, suite, view }); render(); window.scrollTo({ top: 0 });
  },
  'maintenance-clear-filters': () => { resetMaintenanceFilters(); maintenanceFiltered(); $('[data-maintenance-filter="text"]')?.focus(); },
  'maintenance-state': el => { toggleMaintenanceState(el.dataset.state); maintenanceFiltered(); $(`[data-action="maintenance-state"][data-state="${CSS.escape(el.dataset.state)}"]`)?.focus(); },
  'maintenance-view': async el => { if (el.dataset.view !== maintenanceViewName() || (el.dataset.view === 'board') !== (tab === 'jira')) await openMaintenance(el.dataset.view); syncUrl(); $(`[data-action="maintenance-view"][data-view="${el.dataset.view}"]`)?.focus(); },
  'maintenance-origin': el => { setMaintenanceOrigin(el.dataset.origin); maintenanceFiltered(); $(`[data-action="maintenance-origin"][data-origin="${el.dataset.origin}"]`)?.focus(); },
  'maintenance-remove-condition': el => { removeMaintenanceCondition(Number(el.dataset.index)); maintenanceFiltered(); $('[data-maintenance-add]')?.focus(); },
  'security-clear-filters': () => { resetPermissionFilters(); render(); $('[data-security-filter="text"]')?.focus(); },
  'open-reviews': async () => {
    prUi.reviewId = null; tab = 'reviews'; render(); window.scrollTo({ top: 0 });
    // The sign-in state is checked once, in the background, so the section shows it at once.
    if (state.mode !== 'demo' && !prUi.copilot && !state.busy) {
      const { response, data } = await send('/api/copilot-status', {}).catch(() => ({}));
      if (response?.ok && data.copilot) { prUi.copilot = data.copilot; if (tab === 'reviews') render(); }
    }
    await loadMyPullRequests();
  },
  'pr-mine-refresh': () => loadMyPullRequests(true),
  'open-pipelines': async () => {
    pipelineUi.pipelineId = null; pipelineUi.analysisId = null; tab = 'pipelines'; render(); window.scrollTo({ top: 0 });
    if (state.mode !== 'demo' && !state.config?.project) return;
    if (state.mode !== 'demo' && !prUi.copilot && !state.busy) send('/api/copilot-status', {}).then(({ response, data }) => { if (response?.ok && data.copilot) { prUi.copilot = data.copilot; if (tab === 'pipelines') render(); } }).catch(() => {});
    if (!pipelineUi.snapshot) await loadPipelines();
    if (!pipelineUi.snapshot) await pipelinesQuery(); else render();
  },
  'pipelines-refresh': () => pipelinesQuery(),
  'pipeline-open': el => { pipelineUi.pipelineId = Number(el.dataset.pipeline); pipelineUi.analysisId = null; render(); window.scrollTo({ top: 0 }); },
  'pipeline-back': () => { pipelineUi.pipelineId = null; pipelineUi.analysisId = null; render(); },
  'pipeline-review': el => startPipelineReview(Number(el.dataset.pipeline)),
  'pipeline-copy': async el => {
    const analyses = analysesOf(state, pipelineUi.pipelineId), analysis = analyses.find(a => a.id === pipelineUi.analysisId) ?? analyses[0];
    await navigator.clipboard.writeText(analysis?.findings.find(f => f.id === el.dataset.finding)?.fix ?? ''); toast('Cambio copiado.');
  },
  'pipeline-analysis-delete': async el => { await request('/api/pipeline-analysis-delete', { id: el.dataset.analysis }); pipelineUi.analysisId = null; render(); toast('Revisión descartada.'); },
  'open-jira': () => openMaintenance(),
  'jira-run': el => jiraAction('/api/jira-run', { key: el.dataset.key }),
  'jira-mode': el => jiraAction('/api/jira-mode', { stage: el.dataset.stage, mode: el.dataset.mode }),
  'jira-screens': async () => {
    if (jiraUi.screens) { jiraUi.screens = null; render(); return; }
    jiraUi.screens = {};
    render();
    const response = await fetch('/api/jira-screens', { headers: { 'X-Neo-CSRF': state.csrf } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { jiraUi.screens = null; render(); throw new Error(data.error || 'No se pudieron leer los monitores.'); }
    if (jiraUi.screens) { jiraUi.screens = { list: data.screens ?? [] }; render(); }
  },
  'jira-answer': async el => {
    const key = el.dataset.key, answer = (jiraUi.answers[key] ?? '').trim();
    if (!answer) { $(`[data-jira-answer="${CSS.escape(key)}"]`)?.focus(); throw new Error('Escribe la respuesta para el agente.'); }
    await jiraAction('/api/jira-answer', { key, answer });
    delete jiraUi.answers[key]; jiraSeen = ''; render();
    toast(`Respuesta guardada. ${key} se retoma.`);
  },
  // To the agent at work, to the agent of a step that ended or to the general assistant.
  'jira-tell': async el => {
    const target = jiraChatTarget(el), id = jiraChatId(target), message = ((id ? jiraUi.tells[id] : jiraUi.tell) ?? '').trim();
    const focus = `[data-focus="${CSS.escape(`jira-tell${id ? `:${id}` : ''}`)}"]`;
    if (!message) { $(focus)?.focus(); throw new Error('Escribe el mensaje.'); }
    await jiraAction('/api/jira-tell', { message, ...target });
    if (id) delete jiraUi.tells[id]; else jiraUi.tell = '';
    jiraSeen = ''; render();
    if (ticketOpen()) { await loadJiraTicket(jiraUi.detail.key).catch(() => {}); refreshTicket(); }
    ($(`#jira-ticket ${focus}`) ?? $(focus))?.focus();
  },
  'jira-general-reset': () => jiraAction('/api/jira-general-reset', {}),
  'jira-pause': el => jiraAction('/api/jira-pause', { on: el.dataset.on === 'true' }),
  'jira-done': async el => {
    const key = el.dataset.key;
    await jiraAction('/api/jira-done', { key, note: (jiraUi.answers[key] ?? '').trim() });
    delete jiraUi.answers[key]; jiraSeen = ''; render();
  },
  'jira-comment': async el => {
    const publish = el.dataset.publish === 'true';
    if (!ticketOpen()) modal.close();
    await jiraAction('/api/jira-comment', { key: el.dataset.key, index: Number(el.dataset.index), publish });
    if (publish) toast('Publicado en Jira.');
  },
  'jira-autolock': el => jiraAction('/api/jira-autolock', { key: el.dataset.key, locked: el.dataset.locked === 'true' }),
  // Empezar takes the tickets the filters leave, or all of them when nothing is filtered.
  'jira-auto': el => { const on = el.dataset.on === 'true', keys = on ? maintenanceScope(maintenanceSources(), state).keys : null; jiraScopeSent = null; return jiraAction('/api/jira-auto', { on, ...(keys ? { keys } : {}) }); },
  'jira-stop': el => jiraAction('/api/jira-stop', jiraChatTarget(el)),
  'jira-share': async el => {
    const key = el.dataset.key, force = el.dataset.force === 'true';
    // A newer state from someone else stops the upload: the board then offers to bring
    // it or, when this computer also worked on it, to choose which one goes on.
    const data = await jiraSharing('/api/jira-share', { key, force }, `Subir el estado de ${key}`, state.jira.demo ? 'Ejemplo: se guarda en memoria, nada llega a Jira.' : 'Sus informes, registros, evidencias y cambios del código, como adjunto del ticket en Jira.');
    if (!data) return;
    jiraUi.board = data.jira; jiraSeen = ''; render();
    const { files, patch, size, replaced } = data.result;
    toast(`Estado de ${key} subido a Jira${replaced ? ', en lugar del anterior' : ''}: ${files} archivo${files === 1 ? '' : 's'}${patch ? ' y los cambios del código' : ''} · ${size < 1e6 ? `${Math.max(1, Math.round(size / 1e3))} KB` : `${(size / 1e6).toFixed(1)} MB`}.`);
  },
  'jira-resume': async el => {
    const key = el.dataset.key, data = await jiraSharing('/api/jira-resume', { key, force: el.dataset.force === 'true' }, `Traer el estado de ${key}`, 'El estado subido a Jira sustituye al de este equipo, que se guarda antes en copias.');
    if (!data) return;
    jiraUi.board = data.jira; jiraSeen = ''; render();
    const { warnings, by } = data.result;
    toast(`${key} sigue donde lo dejó ${by || 'el otro equipo'}.${warnings.length ? ` ${warnings.join(' ')}` : ''}`, warnings.length ? 'warning' : 'info');
  },
  'jira-delete': el => jiraAction('/api/jira-delete', { key: el.dataset.key }),
  'jira-open-folder': el => jiraAction('/api/jira-open', el.dataset.key ? { key: el.dataset.key } : {}),
  'jira-learnings': async el => {
    const response = await fetch('/api/jira-learnings', { headers: { 'X-Neo-CSRF': state.csrf } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    const name = JIRA_COLUMNS.find(c => c.id === el.dataset.stage)?.name ?? '';
    showModal(`Aprendizajes · ${name}`, '', learningsForm(el.dataset.stage, data.learnings), `${state.jira?.demo ? '' : '<button class="button" data-action="jira-open-folder">Abrir carpeta</button>'}<button class="button" data-action="close">Cancelar</button><button class="button primary" type="submit" form="jira-learnings-form">Guardar</button>`);
    modal.classList.add('wide-modal');
    $('#jira-learnings-form').dataset.saved = JSON.stringify(data.learnings);
  },
  'jira-warn': el => { jiraUi.warn = jiraUi.warn === el.dataset.stage ? null : el.dataset.stage; render(); },
  'jira-info': el => { jiraUi.info = jiraUi.info === el.dataset.stage ? null : el.dataset.stage; render(); },
  // Signing in to Copilot, from the warning of an agent that needs it.
  'jira-copilot-login': () => { jiraUi.warn = null; render(); showModal('Iniciar sesión en GitHub Copilot', '', `<div id="copilot-login">${loginSteps()}</div>`, '<button class="button" data-action="close">Cerrar</button><button class="button primary" data-action="pr-copilot-status">Comprobar</button>'); },
  'jira-assistant': () => {
    jiraAssistantClosed = !jiraAssistantClosed;
    try { localStorage.setItem('neo-team:jira-assistant-closed', jiraAssistantClosed ? '1' : '0'); } catch { /* Kept for this visit only. */ }
    render();
  },
  'jira-open-ticket': async el => {
    const ticket = jiraUi.board?.tickets?.find(t => t.key === el.dataset.key);
    jiraUi.detail = { key: el.dataset.key }; jiraUi.ticketTab = null;
    if (ticket?.news) request('/api/jira-seen', { key: ticket.key }).then(data => { jiraUi.board = data.jira; }).catch(() => {});
    showModal(`${el.dataset.key}${ticket ? ` · ${ticket.summary}` : ''}`, '', ticketDetail(jiraUi.board, jiraUi.detail, state.jira?.demo, jiraUi.answers, null, jiraFileUrl, jiraUi.tell, jiraUi.tells));
    modal.classList.add('wide-modal');
    $('.modal-head > div', modal).innerHTML = ticketHead(jiraUi.board, el.dataset.key, state.jira?.demo);
    syncUrl();
    await loadJiraTicket(el.dataset.key); refreshTicket();
  },
  'jira-tab': el => { jiraUi.ticketTab = el.dataset.tab; refreshTicket(); },
  'jira-settings': () => {
    jiraUi.settingsDraft = null; jiraUi.settingsError = null; jiraUi.refreshAfterToken = false;
    showModal('Configuración', '', jiraSettingsView(state.jira, true), `<button class="button" data-action="close">Cancelar</button>${JIRA_SETTINGS_SUBMIT}`);
    modal.classList.add('wide-modal');
  },
  'pr-edit-suggestion': el => { prUi.editSuggestion = prUi.editSuggestion === el.dataset.finding ? null : el.dataset.finding; render(); if (prUi.editSuggestion) $(`[data-pr-suggestion="${CSS.escape(el.dataset.finding)}"]`)?.focus(); },
  'pr-copy': async el => { await navigator.clipboard.writeText(el.dataset.copy); toast(`Copiado: ${el.dataset.copy}`); },
  'pr-copilot-status': async () => {
    prUi.copilot = (await request('/api/copilot-status', {})).copilot;
    if (prUi.copilot.isAuthenticated && $('#copilot-login')) modal.close();
    if (tab === 'jira') await loadJira().catch(() => {});
    render(); toast(prUi.copilot.isAuthenticated ? `GitHub Copilot está listo con la cuenta ${prUi.copilot.login || 'de GitHub'}.` : 'No hay una sesión de GitHub con Copilot. Revisa las indicaciones.', prUi.copilot.isAuthenticated ? 'info' : 'error');
  },
  'pr-load-repositories': async () => {
    prUi.repositories = (await runOperation('/api/pr-repositories', {}, 'Buscar repositorios', 'Repositorios de Git del proyecto.')).repositories;
    if (prUi.repositories.length === 1) await loadPullRequests(prUi.repositories[0].name); else render();
  },
  'pr-refresh-list': () => loadPullRequests(prUi.repository),
  'pr-review': el => startReview(el.dataset.url ? { url: el.dataset.url } : { repository: el.dataset.repository, pullRequestId: Number(el.dataset.pullRequest) }),
  'pr-open': el => { prUi.reviewId = el.dataset.review; render(); window.scrollTo({ top: 0 }); },
  'pr-back': () => { prUi.reviewId = null; render(); },
  'pr-delete': el => showModal('Descartar revisión', 'Se borra solo de Neo Team.', '<p>La revisión y sus comentarios sin publicar se eliminan de este equipo. Los comentarios ya publicados en Azure DevOps no se tocan.</p>', `<button class="button" data-action="close">Cancelar</button><button class="button danger" data-action="pr-delete-confirm" data-review="${escape(el.dataset.review)}">Descartar revisión</button>`),
  'pr-delete-confirm': async el => { await request('/api/pr-review-delete', { id: el.dataset.review }); prUi.reviewId = null; modal.close(); render(); toast('Revisión descartada.'); },
  'pr-publish': el => {
    const review = currentReview(), includeSummary = !!$('#pr-include-summary')?.checked && !review?.summaryPublished;
    if (!review) throw new Error('La revisión ya no está disponible.');
    const confirmation = publishConfirmation(review, includeSummary);
    if (!confirmation.count) throw new Error('Marca al menos un comentario o el resumen para publicar.');
    const demo = review.mode === 'demo';
    showModal(demo ? 'Simular publicación' : 'Publicar en Azure DevOps', `${plural(confirmation.count, 'comentario')} · pull request !${review.pullRequest.id}`, confirmation.html, `<button class="button" data-action="close">Cancelar</button><button class="button primary" data-action="pr-publish-confirm" data-review="${escape(review.id)}" data-summary="${includeSummary}">${demo ? 'Simular publicación' : `Publicar ${plural(confirmation.count, 'comentario')}`}</button>`);
  },
  'pr-publish-confirm': async el => {
    const demo = state.mode === 'demo';
    const data = await runOperation('/api/pr-publish', { id: el.dataset.review, includeSummary: el.dataset.summary === 'true' }, demo ? 'Simulando la publicación' : 'Publicando en Azure DevOps', 'Se comprueba el pull request y se añaden los comentarios confirmados.');
    render();
    const { published, failures } = data.result;
    showModal(failures.length ? (published.length ? 'Publicación parcial' : 'No se pudo publicar') : demo ? 'Publicación simulada' : 'Comentarios publicados', published.length ? `${plural(published.length, 'comentario publicado', 'comentarios publicados')}${demo ? ' en el ejemplo' : ' en Azure DevOps'}.` : 'No se ha publicado ningún comentario.',
      failures.length ? `<div class="notice warning">Los que fallaron siguen pendientes. Al volver a publicar se comprueba primero si llegaron a Azure, para no duplicarlos.</div>${failures.map(f => `<p class="inline-error" style="margin-top:15px">${escape(f.id === 'summary' ? 'Resumen' : currentReview()?.findings.find(x => x.id === f.id)?.title ?? f.id)}: ${escape(f.error)}</p>`).join('')}` : `<div class="notice">${demo ? 'En el ejemplo no se contacta con Azure DevOps.' : 'Los comentarios ya están en el pull request.'}</div>`);
  },
  // Without settings yet, the setup starts from the default type, with its states to load.
  'maintenance-edit-settings': () => { maintenanceSetup = { type: state.maintenanceSettings?.type, states: state.maintenanceSettings?.states }; render(); },
  'maintenance-cancel-settings': () => { maintenanceSetup = null; render(); },
  'maintenance-load-states': async () => {
    const type = $('#maintenance-type').value.trim();
    if (!type) throw new Error('Indica el tipo de elemento.');
    showModal('Cargar estados', `Estados posibles de «${type}» en el proyecto.`, '<div id="connection-progress"></div>');
    const result = await importWithProgress($('#connection-progress'), null, { path: '/api/maintenance-states', input: { type }, title: `Consultando los estados de «${type}»` });
    maintenanceSetup = { type: result.type, states: result.states }; modal.close(); render();
  },
  'toggle-import-state':async el=>{
    const index=el.dataset.importRule,rule=state.importRules[Number(index)];
    await request('/api/import-rule',{...rule,action:rule.action==='include' ? 'exclude' : 'include'});
    render();$(`[data-import-rule="${index}"]`)?.focus({preventScroll:true});
  },
  'refresh-section':el=>refreshPlanningSection(el.dataset.section),
  'new-iteration':el=>{openNewIteration(el.dataset);render();$('#new-iteration-form [name="startDate"]')?.focus();},
  'cancel-new-iteration':()=>{newIteration=null;render();$('.iteration-new[data-action="new-iteration"]')?.focus();},
  'iteration-token':el=>{
    const input=(namingFocus && $(`[data-naming="${CSS.escape(namingFocus)}"]`)) || $('[data-naming]'), start=input.selectionStart ?? input.value.length, end=input.selectionEnd ?? start;
    input.setRangeText(el.dataset.token,start,end,'end');namingInput(input);
  },
  'naming-save':saveNaming,
  'iteration-delete-open':openIterationDeletion,
  'iteration-delete-confirm':confirmIterationDeletion,
  'naming-apply':checkNaming,
  'naming-confirm':confirmNaming,
  'iteration-dates-review':reviewIterationDates,
  'iteration-dates-confirm':confirmIterationDates,
  'download-capacity':downloadCapacity,
  'copy-capacity':copyCapacity,
  'download-hierarchy':downloadHierarchy,
  'toggle-comments':el=>{const id=Number(el.dataset.task);if(commentsOpen.has(id))commentsOpen.delete(id);else commentsOpen.add(id);updatePlanningView();if(commentsOpen.has(id))$(`[data-comment-for="${id}"]`)?.focus({preventScroll:true});},
  'add-comment':el=>submitComment(el.dataset.task),
  'clear-selection':()=>{for(const id of [...selectedTasks])selectTask(id,false);},
  'maintenance-comment':()=>submitMaintenanceComment(),
  'maintenance-clear-selection':()=>{clearMaintenanceSelection();applyMaintenanceSelection();},
  'discard-comment':async el=>{await request('/api/comment-discard',{key:el.dataset.key});review=null;render();toast('Comentario quitado.');},
  'pick-mention':el=>pickMention(Number(el.dataset.index)),
  duplicate:async el=>{await request('/api/duplicate',{id:Number(el.dataset.task)});review=null;render();toast(`#${el.dataset.task} duplicada en local. Pendiente de sincronizar.`);},
  'clear-task-search':el=>{if(el.dataset.search==='backlog'){backlogQuery='';$('#backlog-search').value='';refreshBacklog();$('#backlog-search').focus();}else{query='';updatePlanningView();$('#search')?.focus();}},
  'backlog-filter':el=>{backlogFilter=backlogFilter===el.dataset.filter ? '' : el.dataset.filter;updatePlanningView();$(`.backlog-quick [data-filter="${el.dataset.filter}"]`)?.focus({preventScroll:true});},
  'toggle-backlog-width':()=>{backlogWide=!backlogWide;try{localStorage.setItem('neo-team:backlog-wide',backlogWide ? '1' : '0');}catch{/* Kept for this visit only. */}updatePlanningView();$('[data-action="toggle-backlog-width"]')?.focus({preventScroll:true});},
  'assistant-clear':()=>{const ui=assistantOf(tab);Object.assign(ui,{asked:'',reply:'',changes:[],error:''});updateAssistant(tab);$('#assistant-prompt')?.focus({preventScroll:true});},
  'left-panel':el=>{leftPanel=el.dataset.panel;updatePlanningView();$(`[data-action="left-panel"][data-panel="${leftPanel}"]`)?.focus({preventScroll:true});},
  'download-choice-all':async el=>{
    const choice=el.dataset.choice, owners=Object.keys(state.workspace.capacityDownloads?.[selectedIteration]?.local ?? {});
    await trackCapacity(owners,()=>request('/api/capacity-download-choice',{iterationId:selectedIteration,key:'*',choice}));
    toast(choice==='azure' ? `Validada la capacidad de Azure DevOps de ${plural(owners.length,'diferencia','diferencias')}.` : 'Recuperada toda tu capacidad local. Pendiente de sincronizar.');
  },
  'download-choice':async el=>{
    const choice=el.dataset.choice;
    await trackCapacity(el.dataset.owner,()=>request('/api/capacity-download-choice',{iterationId:selectedIteration,key:el.dataset.owner,choice}));
    toast(choice==='azure' ? 'Validada la capacidad de Azure DevOps.' : 'Recuperada tu capacidad local. Pendiente de sincronizar.');
  },
  connect: connection, close: () => modal.close(), 'save-config':()=>saveConfig(false),
  'set-mode': el => switchMode(el.dataset.mode),
  demo: () => switchMode('demo'),
  azure: () => switchMode('azure'),
  import: importData,
  create: el=>createItem(Number(el.dataset.parent)),
  edit: el=>editTask(Number(el.dataset.task)),
  'choose-iteration': el=>{chooseIteration(el.dataset.iteration);planningPeriod=null;render();$(`[data-action="choose-iteration"][data-iteration="${CSS.escape(selectedIteration)}"]`)?.focus({preventScroll:true});},
  'planning-period': el=>{planningPeriod=el.dataset.period;previousShown=null;activePlanningMember=null;render();$(`[data-action="planning-period"][data-period="${planningPeriod}"]`)?.focus({preventScroll:true});},
  'previous-go': el=>showPrevious(Number(el.dataset.task)),
  'previous-step': el=>stepPrevious(Number(el.dataset.direction)),
  'carry-over': el=>decidePrevious(Number(el.dataset.task),'carry'),
  'complete-task': el=>decidePrevious(Number(el.dataset.task),'complete'),
  'to-backlog': el=>decidePrevious(Number(el.dataset.task),'backlog'),
  'to-next-iteration': async el=>{
    const id=Number(el.dataset.task), next=nextIteration(), inPlan=!!el.closest('#plan-lanes');
    if (!next) return;
    await request('/api/stage',{edits:[{id,changes:{iterationPath:next.path}}]});review=null;render();
    const list=inPlan ? '#plan-lanes' : '.unassigned-list';
    ($(`${list} [data-action="to-next-iteration"]`) ?? $('[data-action="select-planning-person"][aria-pressed="true"]') ?? $('[data-action="left-panel"][data-panel="unassigned"]'))?.focus({preventScroll:true});
    toast(`#${id} pasa a ${next.name}. Pendiente de sincronizar.`);
  },
  'refresh-task-states': el => editTask(Number(el.dataset.task), true),
  'undo-previous': el=>decidePrevious(Number(el.dataset.task),'undo'),
  'select-planning-person':el=>{const member=el.dataset.member;activePlanningMember=activePlanningMember===member ? null : member;updatePlanningView();$(`[data-action="select-planning-person"][data-member="${CSS.escape(member)}"]`)?.focus({preventScroll:true});},
  'assign-active':async el=>{const member=activePlanningPerson();if(member)await assignToPlanningPerson(Number(el.dataset.task),key(member));},
  'expand-tree': el=>{collapsed.clear();updatePlanningView();if(el.classList.contains('backlog-fold'))$('.backlog-fold[data-action="expand-tree"]')?.focus({preventScroll:true});},
  'collapse-tree': el=>{state.workspace.effectiveItems.filter(i=>!isExecutable(i)).forEach(i=>collapsed.add(i.id));updatePlanningView();if(el.classList.contains('backlog-fold'))$('.backlog-fold[data-action="collapse-tree"]')?.focus({preventScroll:true});},
  tab: el=>{if(el.dataset.tab==='changes'){reviewChanges();return;}tab=el.dataset.tab;if(tab==='planning'){previousShown=null;activePlanningMember=null;}changesUi={...changesUi,notice:'',error:'',confirmAll:false};render();},
  review: reviewChanges, 'review-refresh':()=>{modal.close();reviewChanges();}, sync:synchronize, 'close-sync':closeSyncPanel,
  'retry-review':()=>{changesUi.error='';render();},
  'discard-all':()=>{changesUi.confirmAll=true;render();},
  'cancel-discard-all':()=>{changesUi.confirmAll=false;render();},
  'confirm-discard':discardAllChanges,
  'discard-change':async el=>{changesUi.notice='';await request('/api/discard',{id:Number(el.dataset.task)});review=null;render();toast('Cambio descartado en local.');},
  'discard-capacity-change':async el=>{
    changesUi.notice='';
    const {source,iteration,owner}=el.dataset;
    if(source) await request('/api/discard-allocation',{sourceId:source,iterationId:iteration,key:owner});
    else await request('/api/discard-capacity',{iterationId:iteration,key:owner});
    review=null;render();toast(source ? 'Se mantiene la capacidad de Azure DevOps en ese proyecto.' : 'Cambio de capacidad descartado en local.');
  },
  'discard-one':async el=>{await request('/api/discard',{id:Number(el.dataset.task)});modal.close();render();toast('Cambios de la tarea deshechos.');},
  'focus-capacity':el=>{const owner=el.dataset.owner, input=$(owner==='team' ? '[data-owner="team"][data-action="card-day"]' : `[data-focus="hours:${CSS.escape(owner)}:0"]`);input?.focus();input?.select?.();},
  'card-day':async el=>{const owner=el.dataset.owner;await saveCapacity(owner,{daysOff:toggleDay(capacityOf(selectedIteration,owner).daysOff,el.dataset.day)},`[data-focus="${CSS.escape(el.dataset.focus)}"]`);},
  'discard-capacity-entry':el=>trackCapacity(el.dataset.owner,()=>request('/api/discard-capacity',{iterationId:selectedIteration,key:el.dataset.owner})),
  'capacity-undo':()=>stepCapacityHistory('undo','redo'),
  'capacity-redo':()=>stepCapacityHistory('redo','undo'),
  'resolve-capacity-local':el=>resolveCapacity(el.dataset.iteration,el.dataset.owner,'local',el.dataset.source),
  'resolve-capacity-remote':el=>resolveCapacity(el.dataset.iteration,el.dataset.owner,'remote'),
  'resolve-local':el=>resolveTask(Number(el.dataset.task),'local'),
  'resolve-remote':el=>resolveTask(Number(el.dataset.task),'remote'),
};
async function resolveCapacity(iterationId,owner,choice,sourceId) {
  review=(await request('/api/resolve-capacity',{iterationId,key:owner,choice,sourceId})).review; render();
  toast(choice==='remote' ? 'Se ha conservado la capacidad de Azure DevOps.' : 'Se mantienen tus cambios.');
}
async function resolveTask(id,choice) {
  review=(await request('/api/resolve',{id,choice})).review; render();
  toast(choice==='remote' ? 'Se ha conservado la versión de Azure DevOps.' : 'Se mantienen tus cambios.');
}
modal.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
document.addEventListener('click', async event => {
  // A link to Azure DevOps opens there without triggering the card or branch action.
  if (event.target.closest('a[href]')) return;
  const target = event.target.closest('[data-action]');
  // Fields and comments inside a card are edited in place; they do not open it.
  if (target?.classList.contains('task-card') && event.target.closest('.task-estimates, .task-comments, .card-assignee, .task-select')) return;
  if (target?.dataset.action==='close-sync') { closeSyncPanel(); return; }
  if (target && 'whileBusy' in target.dataset && !target.disabled) { actions[target.dataset.action](target)?.catch?.(errorInModal); return; }
  if (event.target.closest('[data-assistant-cancel]')) { cancelAssistant(); return; }
  // Choosing a ticket with its box does not open it.
  if (event.target.closest('[data-maintenance-select]')) return;
  // The answer field of a stuck ticket is written in place, without opening it.
  if (event.target.closest('.jira-answer') && !event.target.closest('button')) return;
  // The list of what an agent lacks closes when clicking anywhere else.
  if (jiraUi.warn && !event.target.closest('.jira-warn')) { jiraUi.warn = null; render(); }
  // And so does what a column does.
  if (jiraUi.info && !event.target.closest('.jira-info-icon, .jira-info-text')) { jiraUi.info = null; render(); }
  if (!target || pending || target.disabled) return;
  if (target.closest('summary')) event.preventDefault();
  const action = actions[target.dataset.action];
  if (!action) return;
  try { await action(target); } catch (error) { errorInModal(error); }
});
document.addEventListener('keydown', event => {
  if (event.target.dataset?.tlDrag && ['ArrowUp','ArrowDown'].includes(event.key) && !pending) { event.preventDefault(); moveTimelineByKey(event.target, event.key==='ArrowUp' ? -1 : 1); return; }
  if (event.target.dataset?.tlField==='name' && event.key==='Enter') { event.preventDefault(); event.target.blur(); return; }
  if (event.key==='Escape' && event.target.closest?.('#pj-create-form') && !pending) { event.preventDefault(); actions['pj-close'](); return; }
  const commentBox=event.target.dataset?.commentFor ? event.target : null;
  if (commentBox && mentionUi && ['ArrowDown','ArrowUp','Enter','Tab','Escape'].includes(event.key)) {
    event.preventDefault();
    if (event.key==='Escape') { mentionUi=null; commentBox.parentElement.querySelector('.mention-list').hidden=true; return; }
    if (event.key==='Enter' || event.key==='Tab') { pickMention(mentionUi.index); return; }
    mentionUi.index=(mentionUi.index+(event.key==='ArrowDown' ? 1 : mentionUi.people.length-1))%mentionUi.people.length;
    commentBox.parentElement.querySelectorAll('.mention-option').forEach((option,i)=>option.setAttribute('aria-selected',String(i===mentionUi.index)));
    return;
  }
  if (commentBox && event.key==='Enter' && (event.metaKey || event.ctrlKey) && !pending) { event.preventDefault(); submitComment(commentBox.dataset.commentFor).catch(errorInModal); return; }
  if ('maintenanceComment' in (event.target.dataset ?? {}) && event.key==='Enter' && (event.metaKey || event.ctrlKey) && !pending) { event.preventDefault(); submitMaintenanceComment().catch(errorInModal); return; }
  if (event.target.dataset?.jiraTell !== undefined && event.key === 'Enter' && !event.shiftKey && !event.isComposing && !pending) { event.preventDefault(); actions['jira-tell'](event.target).catch(errorInModal); return; }
  // Intro in the search updates what it leaves: a ticket's key brings that ticket.
  if (event.target.dataset?.maintenanceFilter === 'text' && event.key === 'Enter' && !event.isComposing && !pending && refreshTargets(state, tab === 'jira').jira) { event.preventDefault(); maintenanceRefresh().catch(errorInModal); return; }
  if (event.target.dataset?.jiraAnswer && event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !pending) { event.preventDefault(); actions['jira-answer'](event.target.nextElementSibling).catch(errorInModal); return; }
  const jiraCard = event.target.classList?.contains('jira-card') ? event.target : null;
  if (jiraCard && (event.key === 'Enter' || event.key === ' ') && !pending) { event.preventDefault(); actions['jira-open-ticket'](jiraCard).catch(errorInModal); return; }
  const card = event.target.closest('.task-card');
  if (card && event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); if (!pending) editTask(Number(card.dataset.task)).catch(errorInModal); }
  if (event.target.dataset?.titleTask!==undefined && !event.isComposing) {
    if (event.key==='Enter') { event.preventDefault(); event.target.blur(); return; }
    if (event.key==='Escape') { event.target.value=state.workspace.effectiveItems.find(i=>i.id===Number(event.target.dataset.titleTask))?.title ?? event.target.value; event.target.blur(); return; }
  }
  // Reviewing the previous iteration: the arrows go through its tasks and 1, 2 and 3 decide the one on screen.
  const typing = event.target.closest?.('input, textarea, select, [contenteditable="true"]');
  if ($('.previous-focus') && !typing && !modal.open && !event.metaKey && !event.ctrlKey && !event.altKey && !pending) {
    if (['ArrowLeft','ArrowRight'].includes(event.key) && !event.target.closest('.step-tab')) { event.preventDefault(); stepPrevious(event.key==='ArrowRight' ? 1 : -1); return; }
    const decide = { 1: 'carry-over', 2: 'complete-task', 3: 'to-backlog' }[event.key], button = decide && $(`.focus-card [data-action="${decide}"]`);
    if (button) { event.preventDefault(); button.click(); return; }
  }
  // Arrow keys move between the planning steps; Enter or Space opens one.
  const step = event.target.closest('.step-tab');
  if (step && ['ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault();
    const steps = [...document.querySelectorAll('.step-tab:not(:disabled)')], index = steps.indexOf(step);
    steps[(index + (event.key === 'ArrowRight' ? 1 : steps.length - 1)) % steps.length]?.focus();
  }
});
document.addEventListener('submit', async event => {
  event.preventDefault(); if (pending) return;
  try {
    if (event.target.id === 'iteration-delete-form') { await reviewIterationDeletion(event.target); return; }
    if (event.target.id === 'new-iteration-form') { await submitNewIteration(event.target); return; }
    if (event.target.id === 'pj-comment-form') {await submitPlanningJiraComment(event.target);return;}
    if (event.target.id === 'pj-filter-form') {
      const filter = event.target.filter.value.trim(), section = tab;
      if (filter !== planningFilter(section)) await request('/api/planning-jira-filter', { section, filter });
      await loadPlanningJira(section); return;
    }
    if (event.target.id === 'pj-create-form') {
      const form = event.target, story = form.story.checked, parent = Number(form.parent.value);
      await request('/api/create-from-jira', { title: form.title.value, parent, story });
      pjUi.parents[story ? 'story' : 'task'] = parent; pjUi.open = null; pjUi.draft = null; render();
      toast(story ? 'User story y tarea creadas en local. Pendientes de sincronizar.' : 'Tarea creada en local. Pendiente de sincronizar.'); return;
    }
    if (event.target.id === 'maintenance-settings-form') {
      if ($('#maintenance-type').value.trim() !== event.target.dataset.type) throw new Error('Vuelve a cargar los estados del tipo de elemento antes de guardar.');
      const roles = [...event.target.querySelectorAll('input[type="radio"]:checked')], states = role => roles.filter(el => el.value === role).map(el => el.dataset.state);
      await request('/api/maintenance-settings', { type: event.target.dataset.type, states: maintenanceSetup?.states ?? [], closedStates: states('closed'), verifyStates: states('verify') });
      maintenanceSetup = null; maintenanceSnapshot = null; render();
      await maintenanceQuery();
      return;
    }
    if (event.target.id === 'jira-learnings-form') {
      const saved = JSON.parse(event.target.dataset.saved);
      for (const area of event.target.querySelectorAll('textarea')) if (area.value !== (saved[area.name] ?? '')) await request('/api/jira-learnings', { scope: area.name, text: area.value });
      modal.close(); await loadJira().catch(() => {}); jiraSeen = ''; render(); toast('Aprendizajes guardados.');
      return;
    }
    if (event.target.id === 'jira-settings-form') {
      // On an error the form keeps everything written, token included, and points to the field.
      const popup = modal.open && modal.contains(event.target);
      const input = jiraSettingsFrom(event.target);
      jiraUi.settingsDraft = { ...input.settings, token: input.token, clearToken: input.clearToken };
      let data;
      try { data = await request('/api/jira-settings', input); }
      catch (error) { jiraUi.settingsError = error.field ?? null; restoreJiraForm(); throw error; }
      jiraUi.settingsDraft = null; jiraUi.settingsError = null;
      if (popup) modal.close();
      jiraUi.view = 'board'; await loadJira().catch(() => {}); render(); startJiraPolling();
      toast(`Conectado a Jira como ${data.jiraAccount ?? 'tu cuenta'}.`);
      if (jiraUi.refreshAfterToken) { jiraUi.refreshAfterToken = false; await jiraRefresh(); }
      return;
    }
    if (event.target.id === 'assistant-form') { await askAssistant(event.target); return; }
    if (event.target.id === 'pr-url-form') { await startReview({ url: new FormData(event.target).get('url') }); return; }
    if (event.target.id === 'state-rules-form') {
      const choices = [...event.target.querySelectorAll('select[data-state]')].filter(el => el.value).map(el => ({ state: el.dataset.state, action: el.value }));
      const refreshAll=event.target.dataset.refreshAll==='true',section=event.target.dataset.section;
      await request('/api/state-rules', { choices });
      if(section) await refreshPlanningSection(section);else await importData(refreshAll);
      return;
    }
    if(event.target.id==='create-form'){const input=Object.fromEntries(new FormData(event.target));input.parent=Number(input.parent)||null;if(input.remainingWork)input.remainingWork=Number(input.remainingWork);else delete input.remainingWork;await request('/api/create',input);modal.close();render();toast('Elemento creado en local. Pendiente de sincronizar.');return;}
    if (event.target.id === 'connection-form') await saveConfig(true);
    if (event.target.id === 'task-form') {
      const values = Object.fromEntries(new FormData(event.target));
      if ('priority' in values) values.priority = Number(values.priority);
      if ('remainingWork' in values) { if (values.remainingWork === '') delete values.remainingWork; else values.remainingWork = Number(values.remainingWork); }
      await stage(Number(event.target.dataset.task),values); modal.close();
      const iteration=state.workspace.iterations.find(i=>i.path===values.iterationPath), warning=values.assignedTo && iteration && capacityWarning(values.assignedTo,iteration);
      toast(warning ? `Tarea guardada en local. ${warning}` : 'Tarea guardada en local.', warning ? 'warning' : 'info');
    }
  } catch (error) { errorInModal(error); }
});
document.addEventListener('change',async event=>{
  const el=event.target;
  if (tab==='timelines' && timelineChange(el)) return;
  if ('pjStory' in el.dataset && pjUi.draft) { pjUi.draft.story = el.checked; pjUi.draft.parent = pjUi.parents[el.checked ? 'story' : 'task'] ?? ''; $('#pj-create-form [name="parent"]').innerHTML = parentOptions(state.workspace, el.checked, pjUi.draft.parent); return; }
  if (el.dataset.pjDraft && pjUi.draft) { pjUi.draft[el.dataset.pjDraft] = el.value; return; }
  if (el.dataset.securityFilter) { filterPermissions(securitySnapshot.report, el.dataset.securityFilter, el.value); return; }
  if ('selectTask' in el.dataset) { selectTask(Number(el.dataset.selectTask), el.checked); return; }
  if ('maintenanceSelect' in el.dataset) { selectMaintenance(el.dataset.maintenanceSelect, el.checked); applyMaintenanceSelection(); return; }
  if ('maintenanceSelectAll' in el.dataset) { for (const box of document.querySelectorAll('#app [data-maintenance-select]')) selectMaintenance(box.dataset.maintenanceSelect, el.checked); applyMaintenanceSelection(); return; }
  if (el.dataset.maintenanceFilter) { if (el.tagName === 'SELECT') { filterMaintenance(el.dataset.maintenanceFilter, el.value, Number(el.dataset.index)); maintenanceFiltered(el); } return; }
  if ('maintenanceAdd' in el.dataset) { if (el.value) { const index = addMaintenanceCondition(el.value); maintenanceFiltered(); $(`[data-maintenance-filter="condition"][data-index="${index}"]`)?.focus(); } return; }
  if (el.dataset.testPlansFilter) { filterTestPlans(testPlansSnapshot, el.dataset.testPlansFilter, el.value); if (el.tagName === 'SELECT') el.classList.toggle('active', !!el.value); return; }
  if ('testPlan' in el.dataset) { try { await testPlansQuery(Number(el.value)); } catch (error) { render(); errorInModal(error); } return; }
  // The closed items of Azure DevOps are read only when asked for.
  if ('maintenanceIncludeClosed' in el.dataset) { setMaintenanceIncludeClosed(el.checked); maintenanceFiltered(el); if (el.checked && tab === 'maintenance' && refreshTargets(state, false).azure && !maintenanceSnapshot?.includeClosed) { try { await maintenanceQuery(true); } catch (error) { render(); errorInModal(error); } } return; }
  try {
    if(el.id==='create-type'){updateCreationParents();return;}
    if(el.id==='pr-repository'){await loadPullRequests(el.value);return;}
    // Where the review of a pipeline reads the code: the repository, or the folder of its clone.
    if('pipelineRepository' in el.dataset){await request('/api/pipeline-source',{pipelineId:Number(el.dataset.pipelineRepository),repository:el.value});render();return;}
    if('pipelineLocal' in el.dataset){const id=Number(el.dataset.pipelineLocal);await request('/api/pipeline-source',{pipelineId:id,repository:$(`[data-pipeline-repository="${id}"]`)?.value ?? '',path:el.value});render();toast(el.value.trim() ? 'El código se leerá del repositorio local.' : 'El código se leerá de Azure DevOps.');return;}
    if('pipelineAnalysis' in el.dataset){pipelineUi.analysisId=el.value;render();$('[data-pipeline-analysis]')?.focus();return;}
    // The key is saved when updating (button or Enter), so leaving the field for the button does not race it.
    if('jiraTo' in el.dataset){jiraUi.to={value:el.value,run:String(jiraUi.board?.pipeline?.running?.startedAt)};render();$(`#app [data-focus="${el.value==='general'?'jira-tell:general':'jira-tell'}"]`)?.focus();return;}
    if(el.dataset.jiraScreen){await jiraAction('/api/jira-screens',{web:$('[data-jira-screen="web"]')?.value||null,app:$('[data-jira-screen="app"]')?.value||null});return;}
    // The model or the effort of a place that asks Copilot: both are saved together.
    if(el.dataset.ai){const box=el.closest('[data-ai-choice]'),choice={model:box.querySelector('[data-ai="model"]').value,effort:box.querySelector('[data-ai="effort"]').value};
      if(box.dataset.aiChoice==='jira'){await request('/api/jira-model',{stage:box.dataset.stage,...choice});await loadJira().catch(()=>{});}
      else await request('/api/copilot-model',{use:box.dataset.aiChoice,...choice});
      render();return;}
    if('prLocal' in el.dataset){await request('/api/pr-local-repo',{project:el.dataset.project,repository:el.dataset.repository,path:el.value});render();toast(el.value.trim() ? `Los pull requests de «${el.dataset.repository}» se compararán en ${localFolderOf(el)}.` : `Los pull requests de «${el.dataset.repository}» se leerán de Azure DevOps.`);return;}
    if(el.dataset.description){const data=await request('/api/description',{id:Number(el.dataset.description),field:el.dataset.field,description:el.value});review=data.review;render();return;}
    if(el.id==='pr-include-summary'){prUi.includeSummary=el.checked;render();$('#pr-include-summary')?.focus();return;}
    if(el.dataset.prSelect){await saveFinding(el,{selected:el.checked});return;}
    if(el.dataset.prBody){await saveFinding(el,{body:el.value});return;}
    if(el.dataset.prSuggestion){await saveFinding(el,{suggestion:el.value});return;}
    if(el.dataset.capacityHours!==undefined){await saveCapacityHours(el);return;}
    if(el.dataset.assignTask!==undefined){
      const id=Number(el.dataset.assignTask), iteration=selected();
      await stage(id,{assignedTo:el.value});
      $(`[data-assign-task="${id}"]`)?.focus({preventScroll:true});
      const warning=el.value && capacityWarning(el.value,iteration);
      toast(warning ? `Asignada en local. ${warning}` : 'Planificación guardada en local.', warning ? 'warning' : 'info');
      return;
    }
    // The note is already on screen: it is saved without redrawing, so focus stays.
    if(el.dataset.personNote!==undefined){const id=el.dataset.personNote,text=el.value;await request('/api/person-note',{memberId:id,text});if(noteDrafts[id]===text)delete noteDrafts[id];return;}
    if(el.dataset.taskField){
      // The control the person moved to (Tab, click) is read once focus has
      // settled, before saving redraws the plan.
      await settledFocus();
      const next=capacityFocus(document.activeElement), value=el.value==='' ? null : Number(el.value);
      if(value===null || !Number.isFinite(value) || value<0){render();throw new Error('Indica un número de horas válido.');}
      await request('/api/stage',{edits:[{id:Number(el.dataset.task),changes:{[el.dataset.taskField]:value}}]});review=null;render();
      restoreFocus(next);return;
    }
    // The title of a task under review is edited in place and saved as a local change.
    if(el.dataset.titleTask!==undefined){
      const id=Number(el.dataset.titleTask), title=el.value.replace(/\s+/g,' ').trim(), item=state.workspace.effectiveItems.find(i=>i.id===id);
      if(!title){render();throw new Error('Indica un título válido.');}
      if(item && title!==item.title){await stage(id,{title});toast('Título guardado en local. Se publicará al sincronizar.');}
      return;
    }
    if(el.dataset.previousMove!==undefined){if(el.value)await decidePrevious(Number(el.dataset.task),'move',el.value);return;}
  }catch(error){render();errorInModal(error);}
});
document.addEventListener('input',event=>{
  if ('pipelineFilter' in (event.target.dataset ?? {})) { filterPipelines(pipelineUi, event.target.value); return; }
  if (event.target.dataset?.pjDraft && pjUi.draft) { pjUi.draft[event.target.dataset.pjDraft] = event.target.value; return; }
  if (event.target.dataset?.tlFilter && event.target.tagName === 'INPUT') { const el = event.target; clearTimeout(timelineFilterTimer); timelineFilterTimer = setTimeout(() => setTimelineFilter(el), 300); return; }
  if (event.target.dataset?.personNote!==undefined) noteDrafts[event.target.dataset.personNote]=event.target.value;
  if (event.target.id === 'maintenance-type') {
    const form = $('#maintenance-settings-form');
    if (form) {
      const changed = event.target.value.trim() !== form.dataset.type;
      $('button[type="submit"]', form).disabled = changed;
      $('#maintenance-type-hint').hidden = !changed;
    }
  }
  if (event.target.id === 'security-group-search') filterGroups();
  if (event.target.dataset.securityFilter === 'text') filterPermissions(securitySnapshot.report, 'text', event.target.value);
  if (event.target.dataset.testPlansFilter && event.target.tagName === 'INPUT') filterTestPlans(testPlansSnapshot, event.target.dataset.testPlansFilter, event.target.value);
  if (event.target.dataset.maintenanceFilter && event.target.tagName === 'INPUT') { filterMaintenance(event.target.dataset.maintenanceFilter, event.target.value, Number(event.target.dataset.index)); maintenanceFiltered(event.target); }
  if(event.target.form?.id==='jira-settings-form'){const {token,clearToken,...settings}=Object.fromEntries(new FormData(event.target.form));jiraUi.settingsDraft={...settings,token,clearToken:clearToken==='on'};if(event.target.name===jiraUi.settingsError){event.target.removeAttribute('aria-invalid');jiraUi.settingsError=null;}}
  if(event.target.dataset.jiraTell!==undefined){const id=jiraChatId(jiraChatTarget(event.target));if(id)jiraUi.tells[id]=event.target.value;else jiraUi.tell=event.target.value;document.querySelectorAll(`[data-focus="${CSS.escape(event.target.dataset.focus)}"]`).forEach(other=>{if(other!==event.target)other.value=event.target.value;});}
  if(event.target.dataset.jiraAnswer){jiraUi.answers[event.target.dataset.jiraAnswer]=event.target.value;}
  if('newIteration' in (event.target.dataset ?? {})) newIterationInput(event.target);
  if(event.target.dataset?.naming) namingInput(event.target);
  if(event.target.id==='search'){query=event.target.value;updatePlanningView();}
  if(event.target.id==='backlog-search'){backlogQuery=event.target.value;refreshBacklog();}
  if(event.target.id==='assistant-prompt'){assistantOf(tab).draft=event.target.value;}
  if(event.target.dataset.pjComment && pjUi){const draft=(pjUi.comments ??= {})[event.target.dataset.pjComment] ??= {};draft.text=event.target.value;draft.notice='';}
  if(event.target.dataset.commentFor){commentDrafts[event.target.dataset.commentFor]=commentText(event.target);updateMentions(event.target);}
});
document.addEventListener('toggle',event=>{
  const element=event.target;
  // The lines of the activity stay open or folded across redraws.
  if (element.matches?.('details[data-tl-picker]')) { timelineUi.pickerOpen = element.open; return; }
  if (element.matches?.('details[data-feed]')) { jiraUi.feedOpen ??= new Set(); if (element.open) jiraUi.feedOpen.add(element.dataset.feed); else jiraUi.feedOpen.delete(element.dataset.feed); return; }
  if (!element.matches?.('details[data-node], details[data-project]')) return;
  const id=element.dataset.project ? `project:${element.dataset.project}` : Number(element.dataset.node);
  if(element.open)collapsed.delete(id);else collapsed.add(id);
},true);
document.addEventListener('mousedown', event => { if (event.target.closest('.mention-option')) event.preventDefault(); });
document.addEventListener('dragstart', event => {
  if (event.target.closest?.('[data-tl-drag]')) { timelineDragStart(event); return; }
  const card=event.target.closest('.task-card, [data-drag-task]'); if (!card || pending) return event.preventDefault();
  event.dataTransfer.setData('application/x-neo-task',card.dataset.task || card.dataset.dragTask); event.dataTransfer.effectAllowed='move';
});
for (const type of ['dragenter','dragover']) document.addEventListener(type, event => {
  const zone=event.target.closest('[data-drop]'); if (!zone || pending || !event.dataTransfer.types.includes('application/x-neo-task')) return;
  event.preventDefault(); event.dataTransfer.dropEffect='move'; zone.classList.add('drop-active');
});
document.addEventListener('dragleave', event => { const zone=event.target.closest('[data-drop]'); if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('drop-active'); });
document.addEventListener('dragend',()=>document.querySelectorAll('.drop-active').forEach(el=>el.classList.remove('drop-active')));
document.addEventListener('drop',async event => {
  const zone=event.target.closest('[data-drop]'); if (!zone || pending) return;
  event.preventDefault();zone.classList.remove('drop-active');
  const id=Number(event.dataTransfer.getData('application/x-neo-task')); if (!id) return;
  const target=zone.dataset.drop, iteration=selected();
  if (!iteration) return;
  try {
    // A task that was not in the iteration goes back exactly as it was imported,
    // so dragging it out and back leaves nothing pending.
    const base=state.workspace.items.find(i=>i.id===id);
    if (!base) return;
    const restore=base.iterationPath!==iteration.path;
    await stage(id,target !== 'backlog' ? {assignedTo:target,iterationPath:iteration.path} : restore ? {iterationPath:base.iterationPath,assignedTo:base.assignedTo || ''} : {iterationPath:backlogDestination(state.workspace,base)});
    const warning=target!=='backlog' && capacityWarning(target,iteration);
    toast(warning ? `Asignada en local. ${warning}` : restore && !state.workspace.drafts[id] ? 'Devuelta al backlog sin cambios.' : 'Planificación guardada en local.', warning ? 'warning' : 'info');
  } catch(error){toast(error.message,'error');}
});

// Optional WebMCP access shares the same local staging path as the UI.
const lifecycle=new AbortController();
async function registerTools() {
  if (!document.modelContext?.registerTool) return;
  const tools=[{
    name:'neo_read_plan',title:'Leer planificación local',description:'Read imported work items, team members, iterations and local drafts. Does not contact Azure DevOps.',
    inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,untrustedContentHint:true},
    execute:async input=>{if (input && Object.keys(input).length) throw new Error('No se aceptan parámetros.');await loadState();return {mode:state.mode,workspace:state.workspace};},
  },{
    name:'neo_stage_tasks',title:'Preparar cambios locales',description:'Stage assignments, iteration paths, priorities or remaining hours in the local draft. Does not synchronize with Azure DevOps; use the visible review to confirm synchronization.',
    inputSchema:{type:'object',properties:{edits:{type:'array',minItems:1,maxItems:200,items:{type:'object',properties:{id:{type:'integer',minimum:1},changes:{type:'object',minProperties:1,properties:{assignedTo:{type:'string'},iterationPath:{type:'string'},priority:{type:'integer',minimum:1,maximum:4},remainingWork:{type:'number',minimum:0}},additionalProperties:false}},required:['id','changes'],additionalProperties:false}}},required:['edits'],additionalProperties:false},annotations:{readOnlyHint:false,untrustedContentHint:true},
    execute:async input=>{if (!input || Object.keys(input).some(k=>k!=='edits')) throw new Error('Formato no válido.');await request('/api/stage',{edits:input.edits});render();return {pendingTasks:Object.keys(state.workspace.drafts).length};},
  }];
  for (const tool of tools) { try { await document.modelContext.registerTool(tool,{signal:lifecycle.signal}); } catch { /* Browsers without stable WebMCP still use the complete UI. */ } }
}
window.addEventListener('pagehide',()=>lifecycle.abort(),{once:true});
// An unexpected failure in the interface is shown instead of silently stopping an action.
window.addEventListener('unhandledrejection',event=>toast(event.reason?.message || 'Se produjo un error inesperado. Recarga la página si algo no responde.','error'));
window.addEventListener('error',event=>{ if (event.message) toast(`Error inesperado en la interfaz: ${event.message}. Recarga la página si algo no responde.`,'error'); });
$('#toast').addEventListener('click',()=>{ $('#toast').hidden=true; });
// Each section has its own address, so reloading or going back returns to it.
const PLANNING_ROUTES = { configuration: 'configuracion', iteration: 'iteracion', capacity: 'capacidad', planning: 'tareas', estimates: 'estimacion', development: 'desarrollo' };
function currentPath() {
  if (tab === 'home') return '/';
  if (PLANNING_ROUTES[tab]) return `/planificacion/${PLANNING_ROUTES[tab]}`;
  if (tab === 'jira' || tab === 'maintenance') {
    if (jiraUi.detail?.key && modal.open) return `/mantenimiento/${encodeURIComponent(jiraUi.detail.key)}`;
    if ($('#jira-settings-form') && modal.open) return '/mantenimiento/configuracion';
    return tab === 'maintenance' ? `/mantenimiento/${maintenanceViewName() === 'people' ? 'personas' : 'lista'}` : '/mantenimiento';
  }
  if (tab === 'pipelines') return pipelineUi.pipelineId ? `/pipelines/${pipelineUi.pipelineId}` : '/pipelines';
  if (tab === 'reviews') return prUi.reviewId ? `/revision-prs/${encodeURIComponent(prUi.reviewId)}` : '/revision-prs';
  return { timelines: '/lineas-temporales', 'my-iteration': '/mi-iteracion', 'test-plans': '/planes-prueba', permissions: '/permisos' }[tab] ?? '/';
}
// Until the address of the page is opened, redraws do not change it.
let routing = true;
function syncUrl() {
  if (routing || !state) return;
  const path = currentPath();
  if (location.pathname !== path) history.pushState(null, '', path);
}
async function openRoute(path) {
  routing = true;
  try {
    const [section, sub] = path.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
    if (modal.open && !pending) modal.close();
    if (section === 'planificacion') { tab = Object.entries(PLANNING_ROUTES).find(([, name]) => name === sub)?.[0] ?? lastPlanningTab; render(); }
    else if (section === 'lineas-temporales') actions['open-timelines']();
    else if (section === 'mi-iteracion') await actions['open-my-iteration']();
    else if (section === 'planes-prueba') await actions['open-test-plans']();
    else if (section === 'permisos') await actions.permissions();
    else if (section === 'pipelines') { await actions['open-pipelines'](); if (sub && pipelineUi.snapshot?.pipelines.some(p => String(p.id) === sub)) { pipelineUi.pipelineId = Number(sub); render(); } }
    else if (section === 'revision-prs') { await actions['open-reviews'](); if (sub && state.prReviews?.some(r => r.id === sub)) { prUi.reviewId = sub; render(); } }
    // Tickets de Jira became part of Mantenimiento: its old addresses still open it.
    else if (section === 'mantenimiento' || section === 'jira') {
      await openMaintenance({ lista: 'list', personas: 'people' }[sub] ?? 'board');
      if (sub === 'configuracion' && state.jira) actions['jira-settings']();
      else if (sub && jiraUi.board?.tickets?.some(t => t.key === sub)) await actions['jira-open-ticket']({ dataset: { key: sub } });
    } else { tab = 'home'; render(); }
  } catch (error) { errorInModal(error); }
  finally { routing = false; if (state) history.replaceState(null, '', currentPath()); }
}
window.addEventListener('popstate', () => { if (!pending) openRoute(location.pathname); });
loadState().then(async () => { registerTools(); await openRoute(location.pathname); if (!state.busy && state.stateReview) showStateReview(state.stateReview); else return resumeOperation(); }).catch(error=>{
  $('#app').innerHTML=`<div class="notice error">${escape(error.message)} Recarga esta página cuando el servidor local esté disponible.</div>`;
});
