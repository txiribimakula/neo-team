import test from 'node:test';
import assert from 'node:assert/strict';
import { sprintName, guessTemplate, nextDates, nameProblem, isoWeek, latestIteration, sequence, renamePlan } from '../dist/sprint-name.js';
import { iterationPlan, createIteration, addDemoIteration, iterationRenames, planIterationRenames, renameIterations, renameLocally, iterationDateRecoveryPlan, restoreIterationDates } from '../server/iterations.js';
import { mergeProjects } from '../server/multi-project.js';
import { createDemo } from '../server/demo.js';

const iteration = (id, name, startDate, finishDate, path = `Project\\Release\\${name}`) => ({ id, name, path, attributes: { startDate: `${startDate}T00:00:00Z`, finishDate: `${finishDate}T00:00:00Z` } });

test('the name template combines the number, the week, the month, the year and the day with offsets', () => {
  assert.equal(sprintName('Sprint {n}', { startDate: '2026-10-26', previousName: 'Sprint 24' }), 'Sprint 25');
  assert.equal(sprintName('Semana {semana}-{semana+1} {año}', { startDate: '2026-10-26' }), 'Semana 44-45 2026');
  assert.equal(sprintName('S{semana} {SEMANA + 1}', { startDate: '2026-12-28' }), 'S53 01', 'the week after the last one of the year is the first');
  assert.equal(sprintName('{día}-{mes} → {mes+3} {anio-1} {n-1}', { startDate: '2026-10-31', previousName: 'R2 Sprint 7' }), '31-10 → 01 2025 7');
  assert.equal(sprintName('Sprint {n}', { startDate: '2026-10-26' }), 'Sprint 1', 'without a previous number the count starts at one');
  assert.equal(isoWeek('2027-01-04'), 1);
  assert.equal(guessTemplate('Iteración 24'), 'Iteración {n}');
  assert.equal(guessTemplate('Release 2 - Sprint 14'), 'Release 2 - Sprint {n}');
  assert.equal(guessTemplate(''), 'Sprint {n}');
  assert.match(nameProblem('Sprint 1/2'), /no puede contener/);
  assert.equal(sprintName(' {año} \\\\ Sprint  {n} ', { startDate: '2026-10-26', number: 7 }), '2026\\Sprint 7', 'a backslash separates folders and empty ones are dropped');
  assert.equal(nameProblem('2026\\Sprint 1'), '');
  assert.equal(guessTemplate('Sprint 14 · S46', 1), 'Sprint {n} · S46');
  assert.equal(nameProblem('Semana 44-45'), '');
});

test('the next dates keep the length of the last iteration and the cadence of the last two', () => {
  assert.deepEqual(nextDates([iteration('a', 'S1', '2026-10-12', '2026-10-23'), iteration('b', 'S2', '2026-10-26', '2026-11-06')]), { startDate: '2026-11-09', finishDate: '2026-11-20' });
  assert.deepEqual(nextDates([iteration('b', 'S2', '2026-10-26', '2026-11-08')]), { startDate: '2026-11-09', finishDate: '2026-11-22' });
  assert.deepEqual(nextDates([], '2026-10-23'), { startDate: '2026-10-26', finishDate: '2026-11-06' }, 'two weeks from next Monday');
});

test('a new iteration is created next to the last one of each project and the calendar is read again', async () => {
  const workspace = { mode: 'azure', config: { organization: 'org', project: 'Project', team: 'Team' }, settings: { backlogIteration: { path: 'Project' } }, iterations: [iteration('a', 'Sprint 24', '2026-10-12', '2026-10-23'), iteration('b', 'Sprint 25', '2026-10-26', '2026-11-06')], members: [], items: [], drafts: {}, capacities: {} };
  const plan = iterationPlan(workspace, { template: 'Sprint {n} · S{semana}', startDate: '2026-11-09', finishDate: '2026-11-20' });
  assert.deepEqual(plan.sources.map(({ name, parentPath }) => ({ name, parentPath })), [{ name: 'Sprint 26 · S46', parentPath: 'Release' }]);
  assert.throws(() => iterationPlan(workspace, { template: 'Sprint {n}', startDate: '2026-11-02', finishDate: '2026-11-13' }), /se solapan con «Sprint 25»/);
  assert.throws(() => iterationPlan(workspace, { template: 'Sprint 25', startDate: '2026-11-09', finishDate: '2026-11-20' }), /ya existe/);
  assert.throws(() => iterationPlan(workspace, { template: 'Sprint {n}', startDate: '2026-11-20', finishDate: '2026-11-09' }), /anterior a la de inicio/);
  const calls = [], created = iteration('c', 'Sprint 26 · S46', '2026-11-09', '2026-11-20');
  const azure = {
    open: async () => {},
    createIteration: async (config, args) => { calls.push(args); return { id: 'c' }; },
    import: async (config, report, rules, { snapshot }) => ({ ...snapshot, iterations: [...snapshot.iterations, created] }),
  };
  const next = await createIteration(workspace, plan, azure, []);
  assert.deepEqual(calls, [{ parentPath: 'Release', name: 'Sprint 26 · S46', startDate: '2026-11-09', finishDate: '2026-11-20' }]);
  assert.ok(next.iterations.some(i => i.id === 'c'));
  // Repeating it once Azure has it, with the same dates, does not create it again.
  const again = iterationPlan(next, { template: 'Sprint 26 · S46', startDate: '2026-11-09', finishDate: '2026-11-20' });
  assert.equal(again.sources[0].exists, true);
});

test('a team without iterations creates the first one under its backlog iteration', () => {
  const workspace = { mode: 'azure', config: { organization: 'org', project: 'Project', team: 'Team' }, settings: { backlogIteration: { path: 'Project\\Team' } }, iterations: [], members: [], items: [] };
  assert.deepEqual(iterationPlan(workspace, { template: 'Sprint {n}', startDate: '2026-11-09', finishDate: '2026-11-20' }).sources.map(({ name, parentPath }) => ({ name, parentPath })), [{ name: 'Sprint 1', parentPath: 'Team' }]);
});

test('the example data adds the iteration to the local copy', () => {
  const demo = createDemo(), last = latestIteration(demo.iterations), start = new Date(Date.parse(last.attributes.finishDate) + 3 * 86400000).toISOString().slice(0, 10);
  const plan = iterationPlan(demo, { template: 'Iteración {n}', startDate: start, finishDate: start });
  const added = addDemoIteration(demo, plan);
  assert.equal(added.name, 'Iteración 26');
  assert.equal(added.path, 'Neo Platform\\Iteración 26');
  assert.equal(latestIteration(demo.iterations).id, added.id);
});

const project = (id, iterations, items = []) => ({ mode: 'azure', config: { organization: 'org', project: id, team: 'Team' }, settings: { backlogIteration: { path: id } }, iterations, projectIterations: structuredClone(iterations), members: [], items, drafts: {}, capacities: {} });

test('completing a shared iteration keeps matching dates under other names and retries only missing projects', async () => {
  const startDate = '2026-11-09', finishDate = '2026-11-20';
  const a = project('A', [iteration('a', 'Nombre del equipo A', startDate, finishDate, 'A\\Nombre del equipo A')]);
  // A naming collision in an already covered project does not affect the missing ones.
  a.projectIterations.push(iteration('a-old', 'Común', '2026-10-26', '2026-11-06', 'A\\Común'));
  const b = project('B', []), c = project('C', []);
  const bIteration = iteration('b', 'Común', startDate, finishDate, 'B\\Común');
  b.projectIterations.push(bIteration); // The node exists, but it still needs to be added to the team.
  const workspace = mergeProjects(mergeProjects(a, b), c);
  const input = { template: 'Común', startDate, finishDate };
  const plan = iterationPlan(workspace, input);
  assert.deepEqual(plan.sources.map(({ name, exists }) => [name, exists]), [['Nombre del equipo A', true], ['Común', false], ['Común', false]]);

  const calls = [], remote = new Map([['A', a.iterations], ['B', []], ['C', []]]);
  let blocked = true;
  const azure = {
    open: async () => {},
    createIteration: async ({ project }, { name }) => {
      calls.push(project);
      if (project==='C' && blocked) throw new Error('Sin permiso');
      remote.set(project, [project==='B' ? bIteration : iteration('c', name, startDate, finishDate, `C\\${name}`)]);
    },
    import: async ({ project }, report, rules, { snapshot }) => ({ ...snapshot, iterations: remote.get(project) }),
  };
  let partial;
  await assert.rejects(createIteration(workspace, plan, azure, []), error => {
    partial = error.workspace;
    return /C: Sin permiso/.test(error.message);
  });
  assert.deepEqual(partial.sources.map(source => source.iterations.length), [1, 1, 0]);

  blocked = false;
  const next = await createIteration(partial, iterationPlan(partial, input), azure, []);
  assert.deepEqual(calls, ['B', 'C', 'C']);
  assert.deepEqual(Object.values(next.iterations[0].sourceIterations), ['a', 'b', 'c']);
  assert.ok(iterationPlan(next, input).sources.every(({ exists }) => exists));
});

test('the counting number is the one that grows by one and does not repeat a date', () => {
  const list = [iteration('a', 'Sprint 24 · S42', '2026-10-12', '2026-10-23'), iteration('b', 'Sprint 25 · S44', '2026-10-26', '2026-11-06'), iteration('c', 'Hardening', '2026-11-09', '2026-11-20')];
  assert.deepEqual([...sequence(list).numbers], [['a', 24], ['b', 25], ['c', 26]], 'an iteration without it follows the previous one');
  assert.equal(sequence([iteration('x', 'Sprint 5 · S19', '2026-05-04', '2026-05-15')]).numbers.get('x'), 5, 'one iteration: the week is not its number');
});

test('renaming keeps each number, moves into folders and orders swaps', () => {
  const list = [iteration('a', 'Sprint 24', '2026-10-12', '2026-10-23'), iteration('b', 'Sprint 25', '2026-10-26', '2026-11-06'), iteration('c', 'Sprint 26', '2026-11-09', '2026-11-20')];
  const kept = renamePlan(list, 'Iteración {n}', '2026-10-25');
  assert.deepEqual(kept.rows.map(r => [r.kind, r.to]), [['past', 'Release\\Iteración 24'], ['current', 'Release\\Iteración 25'], ['next', 'Release\\Iteración 26']], 'without folders each stays in its own');
  assert.deepEqual(renamePlan(list, '{año}\\Sprint {n}', '2026-10-25').renames.map(r => r.to), ['2026\\Sprint 24', '2026\\Sprint 25', '2026\\Sprint 26'], 'with folders the path starts at the project');
  assert.equal(renamePlan(list, '\\Sprint {n}', '2026-10-25').rows[0].to, 'Sprint 24', 'a leading backslash is the root of the project');
  assert.equal(renamePlan(list, 'Sprint {n}', '2026-10-25').renames.length, 0, 'what already follows the criterion is left as it is');
  assert.match(renamePlan(list, 'Sprint', '2026-10-25').problem, /mismo nombre/);
  // Sprint 25 → Sprint 26 needs Sprint 26 to move first.
  const shifted = renamePlan(list, 'Sprint {n+1}', '2026-10-25');
  assert.deepEqual(shifted.renames.map(r => r.id), ['c', 'b', 'a']);
  assert.match(renamePlan([iteration('a', 'Sprint 1', '2026-10-12', '2026-10-23', 'P\\Sprint 2'), iteration('b', 'Sprint 2', '2026-10-26', '2026-11-06', 'P\\Sprint 1')], 'Sprint {n}', '2026-10-25').problem, /dos pasos/);
});

test('renaming uses each iteration’s start year in both folder and name', () => {
  const workspace = project('Project', [
    iteration('a', 'Sprint 24', '2025-12-29', '2026-01-09'),
    iteration('b', 'Sprint 25', '2026-12-28', '2027-01-08'),
    iteration('c', 'Sprint 26', '2027-01-11', '2027-01-22'),
  ]);
  const { sources } = iterationRenames(workspace, { template: '{año}\\Sprint {n} · {año}' }, '2026-12-07');
  assert.deepEqual(sources[0].renames.map(row => row.to), [
    '2025\\Sprint 24 · 2025', '2026\\Sprint 25 · 2026', '2027\\Sprint 26 · 2027',
  ]);
  const legacy = iterationRenames(workspace, { template: '2026\\Sprint {n} · 2026' }, '2026-12-07');
  assert.deepEqual(legacy.sources[0].renames, sources[0].renames);
});

test('a calendar week restarts in January even when the sprint counter keeps growing', () => {
  const workspace = project('Project', [
    iteration('a', 'Sprint 300', '2026-12-28', '2027-01-03'),
    iteration('b', 'Sprint 301', '2027-01-04', '2027-01-10'),
  ]);
  const { sources } = iterationRenames(workspace, { template: 'Sprint {n} · Semana {n} {año}' });
  assert.deepEqual(sources[0].renames.map(row => row.to), [
    'Release\\Sprint 300 · Semana 53 2026', 'Release\\Sprint 301 · Semana 01 2027',
  ]);
  const next = iterationPlan(workspace, { template: 'Semana {n+1}', startDate: '2027-01-11', finishDate: '2027-01-17' });
  assert.equal(next.sources[0].name, 'Semana 03');
  const mixed = iterationRenames(workspace, { template: '{año} Semana {semana}-{n+1}' });
  assert.deepEqual(mixed.sources[0].renames.map(row => row.to), [
    'Release\\2026 Semana 53-01', 'Release\\2027 Semana 01-02',
  ]);
});

test('a saved week range uses the ISO year of its first counted week', () => {
  const workspace = project('Project', [
    iteration('a', 'Sprint 300', '2025-12-29', '2026-01-16'),
    iteration('b', 'Sprint 301', '2027-01-01', '2027-01-08'),
  ]);
  const { sources } = iterationRenames(workspace, { template: 'Semana 44-45 {año}' });
  assert.deepEqual(sources[0].renames.map(row => row.to), [
    'Release\\Semana 01-03 2026', 'Release\\Semana 01-01 2027',
  ]);
  assert.equal(sprintName('{año}-{mes}-{día} · S{semana}', { startDate: '2025-12-29' }), '2025-12-29 · S01');
});

test('a repeating pattern includes weeks with a weekday majority and skips a trailing Monday', () => {
  const workspace = project('Project', [
    iteration('a', 'Short', '2026-03-02', '2026-03-13'),
    iteration('b', 'Long', '2026-03-18', '2026-04-06'),
    iteration('c', 'New year', '2026-12-30', '2027-01-08'),
  ]);
  const { sources } = iterationRenames(workspace, { template: '{año}\\[[S{semana}|-]]' });
  assert.deepEqual(sources[0].renames.map(row => row.to), [
    '2026\\S10-S11', '2026\\S12-S13-S14', '2026\\S53-S01',
  ]);
  const next = iterationPlan(workspace, { template: '[[Semana {semana} ISO| · ]]', startDate: '2027-01-11', finishDate: '2027-01-15' });
  assert.equal(next.sources[0].name, 'Semana 02 ISO');
  assert.equal(sprintName('[[S{semana}|-]]', { startDate: '2026-03-02', finishDate: '2026-03-25' }), 'S10-S11-S12-S13');
  assert.equal(sprintName('[[S{semana}|-]]', { startDate: '2026-03-05', finishDate: '2026-03-09' }), 'S10');
});

test('existing iterations are renamed one by one in Azure and the local copy follows them', async () => {
  const items = [{ id: 1, iterationPath: 'Project\\Release\\Sprint 25' }, { id: 2, iterationPath: 'Project' }];
  const workspace = project('Project', [iteration('a', 'Sprint 24', '2026-10-12', '2026-10-23'), iteration('b', 'Sprint 25', '2026-10-26', '2026-11-06')], items);
  assert.throws(() => iterationRenames({ ...workspace, drafts: { 1: { title: 'x' } } }, { template: 'S{n}' }), /Sincroniza o descarta/);
  assert.throws(() => iterationRenames(workspace, { template: 'Sprint {n}' }), /ya siguen el criterio/);
  const plan = iterationRenames(workspace, { template: '{año}\\Sprint {n}' }, '2026-10-25'), calls = [];
  const azure = {
    open: async () => {},
    renameIteration: async (config, args) => { calls.push(args); if (calls.length === 2) throw new Error('Sin permiso.'); return { id: args.id }; },
    import: async (config, report, rules, { snapshot }) => ({ ...snapshot, iterations: snapshot.iterations }),
  };
  const { workspace: next, done, failure } = await renameIterations(workspace, plan, azure, []);
  assert.deepEqual(calls[0], { id: 'a', path: 'Release\\Sprint 24', parentPath: '2026', name: 'Sprint 24', dates: { startDate: '2026-10-12T00:00:00Z', finishDate: '2026-10-23T00:00:00Z' } });
  assert.equal(done, 1);
  assert.match(failure.message, /Se renombraron 1 de 2\. Sin permiso\. Vuelve a aplicar/);
  assert.equal(next.iterations[0].path, 'Project\\2026\\Sprint 24', 'what was renamed is kept');
  assert.equal(next.iterations[1].path, 'Project\\Release\\Sprint 25');
  const again = iterationRenames(next, { template: '{año}\\Sprint {n}' }, '2026-10-25');
  assert.deepEqual(again.sources[0].renames.map(r => r.id), ['b'], 'applying it again continues with the rest');
  const local = renameLocally(structuredClone(next), again.sources.flatMap(({ source, renames }) => renames.map(rename => ({ source, rename }))));
  assert.equal(local.items[0].iterationPath, 'Project\\2026\\Sprint 25', 'tasks follow their iteration');
  assert.equal(local.items[1].iterationPath, 'Project');
});

test('one global template and counter apply to every project, including legacy requests', () => {
  const a = project('A', [iteration('a1', 'Sprint 7', '2026-10-26', '2026-11-06', 'A\\Sprint 7')]), b = project('B', [iteration('b1', 'Iteración 40', '2026-10-26', '2026-11-06', 'B\\2026\\Iteración 40')]);
  const workspace = mergeProjects(a, b), [ia, ib] = workspace.sources.map(s => s.id);
  assert.throws(()=>iterationPlan(workspace,{templates:{[ia]:'Sprint {n}',[ib]:'Iter {n}'}}),/único patrón global/);
  const plan = iterationPlan(workspace, { template:'Sprint {n}', startDate:'2026-11-09',finishDate:'2026-11-20' });
  assert.deepEqual(plan.sources.map(s=>s.name),['Sprint 8','Sprint 8']);
  const renames=iterationRenames(workspace,{templates:{[ib]:'Iter {n}'}},'2026-10-25');
  assert.equal(renames.sources.length,2);
  assert.deepEqual(renames.sources.map(s=>s.renames[0].to),['Iter 7','2026\\Iter 7']);
  const local=renameLocally(structuredClone(workspace),renames.sources.flatMap(({source,renames})=>renames.map(rename=>({source,rename}))));
  assert.equal(local.sources[1].projectIterations[0].name,'Iter 7');
  assert.deepEqual(local.sources.map(s=>s.projectIterations[0].attributes),workspace.sources.map(s=>s.projectIterations[0].attributes));
});

test('renaming can target one sprint, a team including historical members, or a full project', async () => {
  const a = iteration('a1', 'Sprint 1', '2026-03-02', '2026-03-06', 'A\\Sprint 1');
  const a2 = iteration('a2', 'Sprint 2', '2026-03-09', '2026-03-13', 'A\\Sprint 2');
  const b = iteration('b1', 'Sprint 1', '2026-03-02', '2026-03-06', 'B\\Sprint 1');
  const workspace = mergeProjects(project('A', [a, a2]), project('B', [b]));
  workspace.sources[0].iterations = [a2];
  const ids = plan => plan.sources.flatMap(source => source.renames.map(row => row.id));
  const template = 'Iteration {n}';
  assert.deepEqual(ids(iterationRenames(workspace, { template })), ['a1', 'a2', 'b1']);
  assert.deepEqual(ids(iterationRenames(workspace, { template, scope: { kind: 'iteration', project: 'A', iterationId: 'a2' } })), ['a2']);
  assert.deepEqual(ids(iterationRenames(workspace, { template, scope: { kind: 'project', project: 'A' } })), ['a1', 'a2']);
  const teamPlan = await planIterationRenames(workspace, { template, scope: { kind: 'team', project: 'A' } }, {
    open: async () => {},
    teamIterationIds: async config => { assert.equal(config.project, 'A'); return new Set(['a1']); },
  });
  assert.deepEqual(ids(teamPlan), ['a1']);
  assert.throws(() => iterationRenames(workspace, { template: 'Sprint {n+1}', scope: { kind: 'iteration', project: 'A', iterationId: 'a1' } }), /otra iteración con ese nombre/);
});

test('only an unambiguous date proposal can be written back to Azure', async () => {
  const known = iteration('known', 'Semana 44-45 2026', '2026-10-26', '2026-11-06');
  const missing = { id: 'missing', name: 'Semana 46-47 2026', path: 'Project\\Release\\Semana 46-47 2026', attributes: {} };
  const workspace = project('Project', [known, missing]);
  const input = { project: 'Project', iterationId: 'missing', template: 'Semana {semana}-{semanaFin} {año}' };
  const plan = iterationDateRecoveryPlan(workspace, input);
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0].proposal.startDate, '2026-11-09');
  assert.equal(plan.changes[0].proposal.finishDate, '2026-11-20');
  assert.throws(() => iterationDateRecoveryPlan(workspace, { ...input, template: 'Sprint {n}' }), /no permite deducir/);
  const result = await restoreIterationDates(workspace, plan, {
    open: async () => {},
    applyIterationDates: async (config, args) => {
      assert.deepEqual(args, { id: 'missing', path: 'Release\\Semana 46-47 2026', startDate: '2026-11-09', finishDate: '2026-11-20' });
      return { startDate: '2026-11-09T00:00:00Z', finishDate: '2026-11-20T00:00:00Z' };
    },
    import: async (config, report, rules, { snapshot }) => snapshot,
  }, []);
  assert.equal(result.count, 1);
  assert.deepEqual(result.failures, []);
  assert.equal(result.workspace.projectIterations[1].attributes.finishDate, '2026-11-20T00:00:00Z');
  assert.deepEqual(workspace.projectIterations[1].attributes,{});
});

test('project date recovery skips conflicts and keeps successful writes when one sprint fails', async () => {
  const undated = (id, name) => ({ id, name, path: `Project\\Release\\${name}`, attributes: {} });
  const known = iteration('known', 'Semana 44-45 2026', '2026-10-26', '2026-11-06');
  const workspace = project('Project', [
    known, undated('first','Semana 46-47 2026'), undated('second','Semana 48-49 2026'),
    undated('conflict','Semana 44-45 2026'), undated('ambiguous','Otro sprint'),
  ]);
  const plan = iterationDateRecoveryPlan(workspace, { project:'Project', scope:'project', template:'Semana {semana}-{semanaFin} {año}' });
  assert.deepEqual(plan.changes.map(({iteration})=>iteration.id), ['first','second']);
  const writes = [];
  let refreshed = 0;
  const result = await restoreIterationDates(workspace, plan, {
    open: async () => {},
    applyIterationDates: async (config, args) => {
      writes.push(args.id);
      if (args.id === 'first') throw new Error('Las fechas han cambiado.');
      return { startDate:`${args.startDate}T00:00:00Z`, finishDate:`${args.finishDate}T00:00:00Z` };
    },
    import: async (config, report, rules, { snapshot }) => { refreshed++; return snapshot; },
  }, []);
  assert.deepEqual(writes, ['first','second']);
  assert.equal(refreshed, 1);
  assert.equal(result.count, 1);
  assert.deepEqual(result.failures, [{path:'Project\\Release\\Semana 46-47 2026',message:'Las fechas han cambiado.'}]);
  assert.equal(result.workspace.projectIterations.find(i=>i.id==='second').attributes.startDate, '2026-11-23T00:00:00Z');
  assert.deepEqual(result.workspace.projectIterations.find(i=>i.id==='conflict').attributes, {});
});
