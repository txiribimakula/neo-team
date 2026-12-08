import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewIterationDeletion, deleteIteration } from '../server/iteration-deletion.js';

const old = { id: 'old', name: 'Sprint incorrecto', path: 'Proyecto\\2026\\Sprint incorrecto' };
const destination = { id: 'target', name: 'Sprint correcto', path: 'Proyecto\\2026\\Sprint correcto' };
const parent = { id: 'folder', name: '2026', path: 'Proyecto\\2026' };
const workspace = () => ({
  mode: 'azure', config: { organization: 'org', project: 'Proyecto', team: 'Equipo' },
  settings: { backlogIteration: { path: 'Proyecto' }, defaultIteration: { path: destination.path } },
  iterations: [old, destination], projectIterations: [parent, old, destination],
  capacities: { old: {}, target: {} }, items: [{ id: 8, iterationPath: old.path }, { id: 9, iterationPath: destination.path }],
});
const input = { project: 'Proyecto', iterationId: 'old', destinationId: 'target' };

test('one iteration is reviewed without changes, then deleted with the chosen Azure destination', async () => {
  const current = workspace(), writes = [];
  const azure = {
    open: async () => {},
    iterationTeams: async (config, ids, options) => {
      assert.deepEqual(ids, ['old']);
      assert.equal(options.includeCurrent, true);
      return { shared: { old: ['Equipo', 'Otro'] } };
    },
    iterationWorkItems: async (config, path) => {
      assert.equal(path, old.path);
      return { ids: [8, 77], limited: false };
    },
    deleteIteration: async (config, args) => { writes.push(args); },
    import: async () => { throw new Error('Temporalmente sin acceso.'); },
  };
  const plan = await reviewIterationDeletion(current, input, azure);
  assert.deepEqual(plan.teams, ['Equipo', 'Otro']);
  assert.deepEqual(plan.items.ids, [8, 77]);
  assert.equal(writes.length, 0);
  const result = await deleteIteration(current, plan, azure, []);
  assert.deepEqual(writes, [{ id: 'old', path: '2026\\Sprint incorrecto', destinationId: 'target', destinationPath: '2026\\Sprint correcto' }]);
  assert.deepEqual(result.workspace.projectIterations.map(i => i.id), ['folder', 'target']);
  assert.deepEqual(result.workspace.items.map(i => i.iterationPath), [destination.path, destination.path]);
  assert.deepEqual(Object.keys(result.workspace.capacities), ['target']);
  assert.match(result.warning, /borró la iteración/);
  assert.equal(current.items[0].iterationPath, old.path);
});

test('review rejects a parent, the current default, pending drafts and reassigning to the same path', async () => {
  await assert.rejects(reviewIterationDeletion(workspace(), { ...input, iterationId: 'folder' }, {}), /subiteraciones/);
  await assert.rejects(reviewIterationDeletion(workspace(), { ...input, iterationId: 'target' }, {}), /predeterminada/);
  await assert.rejects(reviewIterationDeletion({ ...workspace(), drafts: { 8: {} } }, input, {}), /pendientes/);
  await assert.rejects(reviewIterationDeletion(workspace(), { ...input, destinationId: 'old' }, {}), /distinta/);
});
