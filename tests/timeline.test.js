import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineGroups, timelineStories, storyFilter, emptyFilter, filterOf, withFilter, capacityModel, scheduleTimeline, newTimeline, dayAt, dayFrom, timelineView, easter, defaultHolidays, defaultVacations, editableRanges, storeRanges, resetRanges, isDefault, zoomStep } from '../dist/timeline.js';
import { cleanTimeline, saveTimeline, removeTimeline, cleanVacations } from '../server/timelines.js';

// Monday 2 November 2026: two weeks of one iteration, Ana 6 h/day and Luis 4 h/day.
const workspace = () => ({
  settings: { workingDays: [1, 2, 3, 4, 5] },
  members: [{ id: 'a', displayName: 'Ana Pérez', uniqueName: 'ana@x' }, { id: 'l', displayName: 'Luis Gil', uniqueName: 'luis@x' }],
  iterations: [{ id: 'it1', attributes: { startDate: '2026-11-02T00:00:00Z', finishDate: '2026-11-13T00:00:00Z' } }],
  effectiveCapacities: { it1: { daysOff: [], teamMembers: [
    { teamMember: { id: 'a' }, activities: [{ capacityPerDay: 6 }], daysOff: [] },
    { teamMember: { id: 'l' }, activities: [{ capacityPerDay: 4 }], daysOff: [{ start: '2026-11-03', end: '2026-11-03' }] },
  ] } },
  effectiveItems: [
    { id: 1, type: 'User Story', title: 'Alta', state: 'Active', priority: 1 },
    { id: 11, type: 'Task', title: 'API', parent: 1, state: 'New', remainingWork: 6, assignedTo: 'ana@x' },
    { id: 12, type: 'Task', title: 'UI', parent: 1, state: 'New', remainingWork: 12, assignedTo: 'ana@x' },
    { id: 13, type: 'Task', title: 'Hecha', parent: 1, state: 'Closed', remainingWork: 3, assignedTo: 'ana@x' },
    { id: 2, type: 'User Story', title: 'Baja', state: 'New', priority: 2 },
    { id: 21, type: 'Task', title: 'Script', parent: 2, state: 'New', remainingWork: 4, assignedTo: 'luis@x' },
    { id: 22, type: 'Bug', title: 'Sin horas', parent: 2, state: 'New', remainingWork: null, assignedTo: '' },
    { id: 3, type: 'User Story', title: 'Cerrada', state: 'Closed' },
  ],
});
const plan = (ws, timeline) => scheduleTimeline(timelineGroups(ws, timeline), capacityModel(ws, timeline));
// A filter by ID keeps exactly some stories.
const only = (...ids) => ({ text: '', conditions: [{ field: 'System.Id', value: ids.map(id => `#${id}`).join(' | ') }] });
const base = () => ({ ...newTimeline('t1', 'Q4', '2026-11-02'), stories: [1, 2], filter: only(1, 2) });

test('one person works through their tasks in order; others run in parallel', () => {
  const ws = workspace(), result = plan(ws, base());
  assert.deepEqual([...result.tasks.keys()].sort(), [11, 12, 21, 22]);
  assert.deepEqual(result.tasks.get(11), { start: 0, end: 1, loop: false, waits: false });
  assert.equal(result.tasks.get(12).start, 1);
  assert.equal(result.tasks.get(12).end, 3);
  assert.equal(result.tasks.get(21).start, 0);
  assert.equal(result.tasks.get(21).end, 1);
  assert.equal(result.end, 3);
  assert.equal(dayAt('2026-11-02', result.end), '2026-11-04');
  assert.equal(result.unestimated, 1);
  assert.equal(result.hours, 22);
});

test('reordering and a second person shorten the timeline', () => {
  const ws = workspace(), timeline = { ...base(), order: [12, 11] };
  let result = plan(ws, timeline);
  assert.equal(result.tasks.get(12).start, 0);
  assert.equal(result.tasks.get(11).start, 2);
  timeline.owners = { 11: 'luis@x' };
  result = plan(ws, timeline);
  // Ana only has the UI left; Luis does the API before his script (its story comes
  // first), finishing on Wednesday because Tuesday is his day off.
  assert.equal(result.tasks.get(12).end, 2);
  assert.equal(result.tasks.get(11).end, 2.5);
  assert.equal(result.tasks.get(21).start, 2.5);
  assert.equal(timelineGroups(ws, timeline)[0].tasks.find(t => t.id === 11).changed, true);
});

test('a task can wait for a task or a whole story of another one', () => {
  const ws = workspace(), timeline = { ...base(), after: { 21: 't:12' } };
  let result = plan(ws, timeline);
  assert.equal(result.tasks.get(21).start, 3);
  assert.equal(result.tasks.get(21).waits, true);
  timeline.after = {}; timeline.storyAfter = { 2: 's:1' };
  result = plan(ws, timeline);
  assert.equal(result.tasks.get(21).start, 3);
  assert.equal(result.tasks.get(22).start, 3);
});

test('days off, weekends and rates move the work', () => {
  const ws = workspace(), timeline = { ...base(), stories: [2], filter: only(2), owners: { 21: 'luis@x' } };
  ws.effectiveItems.find(i => i.id === 21).remainingWork = 8;
  // Monday 4 h, Tuesday off, Wednesday 4 h.
  assert.equal(plan(ws, timeline).tasks.get(21).end, 3);
  timeline.rates = { 'luis@x': 8 };
  assert.equal(plan(ws, timeline).tasks.get(21).end, 1);
  // Friday start: the rest goes on Monday.
  timeline.start = '2026-11-06'; timeline.rates = {};
  const result = plan(ws, timeline);
  assert.equal(dayFrom(timeline.start, result.tasks.get(21).start), '2026-11-06');
  assert.equal(dayAt(timeline.start, result.tasks.get(21).end), '2026-11-09');
});

test('a loop of predecessors is broken instead of hanging', () => {
  const ws = workspace(), timeline = { ...base(), after: { 11: 't:21', 21: 't:11' } };
  const result = plan(ws, timeline);
  assert.equal(result.tasks.size, 4);
  assert.equal(result.loops, 1);
});

test('the filter finds every kind of story, by ID too, and timelines chosen by hand keep their stories', () => {
  const ws = workspace();
  ws.effectiveItems.push(
    { id: 5, type: 'Feature', title: 'Pagos', state: 'Active' },
    { id: 6, type: 'Historia de usuario', title: 'Cobro con tarjeta', parent: 5, state: 'Nuevo', contextOnly: true },
    { id: 61, type: 'Task', title: 'Pasarela', parent: 6, state: 'New', remainingWork: 5, assignedTo: 'ana@x' },
    { id: 7, type: 'Requisito', title: 'Sin tareas', parent: 5, state: 'New' },
    { id: 16, type: 'User Story', title: 'Otra', state: 'New', priority: 3 },
  );
  ws.effectiveItems.find(i => i.id === 1).parent = 5;
  const timeline = newTimeline('t1', 'Q4', '2026-11-02');
  // A new timeline takes every open story, in the order of the backlog; neither closed ones nor tasks.
  assert.deepEqual(timeline.filter, emptyFilter());
  assert.deepEqual(timelineStories(ws, timeline), [1, 6, 7, 2, 16]);
  // An ID is the whole number: 6 is not part of 16 nor 61.
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: only(6, 7) }), [6, 7]);
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'System.Id', value: '6' }] } }), [6]);
  assert.equal(storyFilter(ws, timeline).controls.get('System.Id').kind, 'text');
  // A timeline saved with stories chosen by hand keeps them, in its order.
  const old = { ...timeline, stories: [7, 6] };
  delete old.filter;
  assert.deepEqual(filterOf(old), only(7, 6));
  assert.deepEqual(timelineStories(ws, old), [7, 6]);
  assert.deepEqual(withFilter(old).filter, only(7, 6));
  const none = { ...timeline, stories: [] };
  delete none.filter;
  assert.deepEqual(withFilter(none).filter, emptyFilter());
  assert.equal(plan(ws, { ...timeline, filter: only(6) }).tasks.get(61).end, 1 - 1 / 6);
});

test('the view lays out stories, tasks and people', () => {
  const ws = workspace(), html = timelineView(ws, { list: [base()], id: 't1' }, { memberName: v => ws.members.find(m => m.uniqueName === v)?.displayName ?? v, taskLink: item => `#${item.id}` });
  assert.match(html, /data-tl-row="story:1"/);
  assert.match(html, /data-tl-row="task:12:1"/);
  assert.match(html, /Ana Pérez/);
  assert.match(html, /Sin asignar/);
  assert.doesNotMatch(html, /Hecha/);
  assert.doesNotMatch(html, /download-hierarchy/);
  ws.mode = 'azure';
  const azure = timelineView(ws, { list: [base()], id: 't1' }, { memberName: v => v, taskLink: item => `#${item.id}` });
  assert.match(azure, /data-action="download-hierarchy"/);
  assert.match(azure, /id="backlog-progress"/);
});

test('saved timelines are validated', () => {
  const clean = cleanTimeline({ id: 'abc', name: '  Q4 ', start: '2026-11-02', stories: [1, 1, 'x', 2], order: [3], owners: { 3: 'ana@x', bad: 1 }, after: { 3: 't:4', 5: 'drop' }, storyAfter: { 2: 's:1' }, rates: { 'ana@x': 5, 'luis@x': 99 } });
  assert.deepEqual(clean, { id: 'abc', name: 'Q4', start: '2026-11-02', stories: [1, 2], order: [3], owners: { 3: 'ana@x' }, after: { 3: 't:4' }, storyAfter: { 2: 's:1' }, rates: { 'ana@x': 5 } });
  assert.throws(() => cleanTimeline({ id: '../x', start: '2026-11-02' }));
  assert.throws(() => cleanTimeline({ id: 'x', start: 'mañana' }));
  let list = saveTimeline([], clean);
  list = saveTimeline(list, { ...clean, name: 'Otro' });
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Otro');
  assert.deepEqual(removeTimeline(list, 'abc'), []);
});

test('a timeline by filter holds every open story the filter leaves, as the plan changes', () => {
  const ws = workspace();
  ws.effectiveItems.push(
    { id: 100, type: 'Epic', title: 'Pagos', state: 'New' },
    { id: 101, type: 'Feature', title: 'Tarjeta', parent: 100, state: 'New' },
    { id: 4, type: 'User Story', title: 'Cobro', parent: 101, state: 'New', tags: ['web', 'q1'], assignedTo: 'luis@x', iterationPath: 'P\\S2' },
    { id: 41, type: 'Task', title: 'Pasarela', parent: 4, state: 'New', remainingWork: 5, assignedTo: 'luis@x' },
  );
  ws.effectiveItems[0].tags = ['web'];
  const timeline = { ...newTimeline('t1', 'Q4', '2026-11-02'), filter: emptyFilter() };
  // Without conditions: every open story in the order of the backlog, closed ones left out.
  assert.deepEqual(timelineStories(ws, timeline), [4, 1, 2]);
  const found = storyFilter(ws, timeline);
  assert.equal(found.total, 3);
  assert.deepEqual(found.controls.get('System.Tags').options, ['q1', 'web']);
  assert.deepEqual(found.controls.get('neo.epic').options, ['#100 Pagos']);
  assert.equal(found.controls.get('System.AssignedTo').options[0], 'Luis Gil');
  assert.equal(found.controls.get('System.Title').kind, 'text');
  assert.equal(found.controls.has('System.AreaPath'), false);
  // A tag, an epic, an empty field, text in a field and words searched.
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'System.Tags', value: 'web' }] } }), [4, 1]);
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'neo.epic', value: '#100 Pagos' }] } }), [4]);
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'neo.epic', value: '__empty__' }] } }), [1, 2]);
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'System.Title', value: 'alta | baja' }] } }), [1, 2]);
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: 'tarjeta', conditions: [] } }), [4]);
  // An unknown field or an empty value narrows nothing.
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'x', value: 'y' }, { field: 'System.Tags', value: '' }] } }), [4, 1, 2]);
  // The order saved first, then what the filter brings anew; stories saved but left out are not shown.
  assert.deepEqual(timelineStories(ws, { ...timeline, stories: [4, 3, 2] }), [4, 2, 1]);
  assert.deepEqual(timelineGroups(ws, { ...timeline, stories: [4] }).map(g => g.story.id), [4, 1, 2]);
  // A new story imported later joins it.
  ws.effectiveItems.push({ id: 5, type: 'User Story', title: 'Nueva', state: 'New', tags: ['web'] });
  assert.deepEqual(timelineStories(ws, { ...timeline, filter: { text: '', conditions: [{ field: 'System.Tags', value: 'web' }] } }), [4, 1, 5]);
  // On screen: the filter instead of the backlog, and no way to drop a story by hand.
  const html = timelineView(ws, { list: [{ ...timeline, filter: { text: '', conditions: [{ field: 'System.Tags', value: 'web' }] } }], id: 't1' }, { memberName: v => v, taskLink: item => `#${item.id}` });
  assert.match(html, /data-tl-filter="condition"/);
  assert.match(html, /data-tl-filter-add/);
  assert.match(html, /3 de 4/);
  assert.doesNotMatch(html, /id="tl-choices"/);
  assert.doesNotMatch(html, /tl-remove-story/);
  assert.doesNotMatch(html, /A mano/);
});

test('a saved filter keeps only its words and conditions', () => {
  const clean = cleanTimeline({ id: 'f', start: '2026-11-02', filter: { text: 7, conditions: [{ field: 'System.Tags', value: 'web' }, { field: '', value: 'x' }, { field: 'a', value: 3 }], extra: 1 } });
  assert.deepEqual(clean.filter, { text: '7', conditions: [{ field: 'System.Tags', value: 'web' }] });
  assert.equal('filter' in cleanTimeline({ id: 'f', start: '2026-11-02', filter: [] }), false);
  const ids = Array.from({ length: 2000 }, (_, i) => `#${1000 + i}`).join(' | ');
  assert.equal(cleanTimeline({ id: 'f', start: '2026-11-02', filter: { conditions: [{ field: 'System.Id', value: ids }] } }).filter.conditions[0].value, ids);
});

test('invented holidays and vacations follow the usual Spanish calendar', () => {
  assert.equal(easter(2026), '2026-04-05');
  assert.equal(easter(2027), '2027-03-28');
  const holidays = defaultHolidays(2026).map(h => h.start);
  for (const day of ['2026-01-01', '2026-01-06', '2026-04-02', '2026-04-03', '2026-05-01', '2026-08-15', '2026-10-12', '2026-11-01', '2026-12-06', '2026-12-08', '2026-12-25']) assert.ok(holidays.includes(day), day);
  assert.deepEqual(defaultVacations(2026, 0).map(v => [v.start, v.end]), [['2026-03-30', '2026-04-06'], ['2026-08-03', '2026-08-14'], ['2026-12-24', '2027-01-06']]);
  assert.equal(defaultVacations(2026, 1)[1].start, '2026-08-17');
});

test('holidays, vacations and weekends leave no hours; edited years replace the invented ones', () => {
  const ws = workspace(), timeline = { ...base(), start: '2026-12-07' }, capacity = capacityModel(ws, timeline);
  // Monday 7 working, Tuesday 8 a holiday, Saturday 12 a weekend, Thursday 24 Christmas vacations.
  assert.equal(capacity('ana@x', 0), 6);
  assert.equal(capacity('ana@x', 1), 0);
  assert.equal(capacity('', 1), 0);
  assert.equal(capacity('ana@x', 5), 0);
  assert.equal(capacity('ana@x', 17), 0);
  assert.equal(capacity('', 17) > 0, true);
  let saved = storeRanges({}, 'ana@x', [2026], [{ start: '2026-12-09', end: '2026-12-09', name: 'Médico' }]);
  assert.equal(isDefault(saved, 'ana@x', [2026]), false);
  const edited = capacityModel(ws, timeline, saved);
  assert.equal(edited('ana@x', 2), 0);
  assert.equal(edited('ana@x', 17), 6);
  assert.deepEqual(editableRanges(saved, 'ana@x', 0, [2026]).map(r => r.name), ['Médico']);
  saved = resetRanges(saved, 'ana@x', [2026]);
  assert.equal(editableRanges(saved, 'ana@x', 0, [2026]).length, 3);
  assert.deepEqual(cleanVacations({ holidays: { 2026: [{ start: '2026-12-08', end: '2026-12-08', name: 'x' }, { start: 'mal', end: '2026-01-01' }] }, people: { 'ana@x': { 2026: [{ start: '2026-02-02', end: '2026-02-01' }] } } }),
    { holidays: { 2026: [{ start: '2026-12-08', end: '2026-12-08', name: 'x' }] }, people: { 'ana@x': { 2026: [] } } });
});

test('a person with capacity in two projects the same day counts it whole', () => {
  const ws = workspace();
  ws.iterations.push({ id: 'other', attributes: { startDate: '2026-11-02T00:00:00Z', finishDate: '2026-11-13T00:00:00Z' } });
  ws.effectiveCapacities.other = { daysOff: [], teamMembers: [{ teamMember: { id: 'a' }, activities: [{ capacityPerDay: 2 }], daysOff: [] }] };
  const capacity = capacityModel(ws, base());
  assert.equal(capacity('ana@x', 0), 8);
  assert.equal(capacity('luis@x', 1), 0);
  assert.equal(capacity.usual('ana@x'), 8);
});

test('zooming out shows weeks, then months, and "fit" spreads the work over the screen', () => {
  assert.equal(zoomStep(26, -1), 19);
  assert.equal(zoomStep(26, 1), 38);
  assert.equal(zoomStep(5, -1), 4);
  assert.equal(zoomStep(5, 1), 6);
  assert.equal(zoomStep(2, -1), 2);
  const ws = workspace(), view = ui => timelineView(ws, Object.assign(ui, { list: [base()], id: 't1' }), { memberName: v => v, taskLink: item => `#${item.id}` });
  assert.match(view({}), /class="tl-day /);
  const weeks = view({ zoom: 6 });
  assert.doesNotMatch(weeks, /class="tl-day /);
  assert.match(weeks, /class="tl-week"/);
  assert.match(weeks, /tl-narrow tl-compact/);
  const ui = { zoom: 'fit', fitWidth: 400 };
  // The work ends on day 3: a week at least, over 400 px.
  assert.match(view(ui), /--tl-days:7;/);
  assert.equal(ui.dayWidth, 400 / 7);
});
