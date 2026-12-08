import test from 'node:test';
import assert from 'node:assert/strict';
import { readIterationTree, renameDatedIteration, applyMissingIterationDates } from '../server/iteration-tree.js';
import { globalTemplate, saveGlobalTemplate } from '../server/iteration-settings.js';
import { renamePlan, renameBlockReasons, globalNumbers, sprintName, datesProblem } from '../dist/sprint-name.js';
import { iterationRenames, renameLocally, sharedIterations } from '../server/iterations.js';
import { sourcesOf } from '../server/multi-project.js';
import { refreshSection } from '../server/refresh.js';
const iteration=(id,name,start='2026-10-26',end='2026-11-06')=>({id,name,path:`Project\\${name}`,attributes:{startDate:`${start}T00:00:00Z`,finishDate:`${end}T00:00:00Z`}});

test('rename availability explains every blocker and agrees with server validation',()=>{
  const dated=iteration('one','Wrong');
  const base={mode:'azure',config:{project:'Project'},iterations:[dated],projectIterations:[dated]};
  const cases=[
    [base,'S{semana}',null],
    [{...base,projectIterations:undefined},'S{semana}',/histórico completo/],
    [{...base,drafts:{1:{title:'Pending'}}},'S{semana}',/Sincroniza o descarta/],
    [{...base,capacityDrafts:{one:{member:{}}},pendingChanges:0},'S{semana}',/Sincroniza o descarta/],
    [{...base,pendingComments:[{text:'Pending'}]},'S{semana}',/Sincroniza o descarta/],
    [base,'Invalid? {n}',/Project: El nombre no puede contener/],
    [base,'Wrong',/ya siguen el patrón/],
    [{...base,iterations:[],projectIterations:[]},'S{semana}',/No hay iteraciones con fechas válidas/],
    [{...base,mode:'demo',projectIterations:undefined},'S{semana}',null],
  ];
  for(const [workspace,template,expected] of cases){
    const source=sourcesOf(workspace)[0],plan=renamePlan(source.projectIterations ?? source.iterations,template);
    const reasons=renameBlockReasons([{source,plan}],workspace);
    if(expected){assert.match(reasons.join(' '),expected);assert.throws(()=>iterationRenames(workspace,{template}));}
    else {assert.deepEqual(reasons,[]);assert.doesNotThrow(()=>iterationRenames(workspace,{template}));}
  }
  const sources=[{config:{project:'Missing'}},{config:{project:'Conflict'},projectIterations:[]}];
  const reasons=renameBlockReasons(sources.map(source=>({source,plan:{rows:[],renames:[],problem:source===sources[1] ? 'Dos iteraciones tendrían el mismo nombre.' : ''}})),{mode:'azure',drafts:{1:{}}});
  assert.equal(reasons.length,3);
  assert.match(reasons[1],/Missing/);assert.match(reasons[2],/Conflict: Dos iteraciones/);
  const undated={id:'folder',name:'Folder',path:'Project\\Folder'};
  assert.match(renameBlockReasons([{source:base,plan:renamePlan([undated],'S{semana}')}],base)[0],/No hay iteraciones con fechas válidas/);
});

test('global settings preserve the explicit criterion, migrate legacy settings deterministically and isolate demo',()=>{
  const sources=[{id:'a'},{id:'b'}],data={mode:'azure',iterationTemplates:{a:'Semana {semana}',b:'Sprint {n}',demo:'Ejemplo {n}'}};
  assert.equal(globalTemplate(data,sources),'Semana {semana}');
  saveGlobalTemplate(data,{a:'S{semana}-{semana+1}',b:'S{semana}-{semana+1}'});
  assert.equal(globalTemplate(data,[...sources].reverse()),'S{semana}-{semana+1}');
  assert.equal(data.iterationTemplates.b,'Sprint {n}','legacy values retained as migration backup');
  data.mode='demo';assert.equal(globalTemplate(data,sources),'Ejemplo {n}');
});

test('full tree reads more than 500 historical nodes and descends without a fixed depth',async()=>{
  const children=Array.from({length:620},(_,n)=>({identifier:`old-${n}`,name:`Old ${n}`,attributes:{startDate:'2000-01-01T00:00:00Z',finishDate:'2000-01-02T00:00:00Z'}}));
  children.push({identifier:'folder',name:'Archive',hasChildren:true});
  const calls=[],all=await readIterationTree('Project',async path=>{
    calls.push(path);
    if(!path.length)return {hasChildren:true,children};
    if(path.length<15)return {identifier:path.join('/'),name:path.at(-1),hasChildren:true,children:[{identifier:`level-${path.length}`,name:'Nested',hasChildren:true}]};
    return {identifier:'deepest',name:'Nested',children:[]};
  });
  assert.equal(all.length,635);assert.equal(all.at(-1).id,'deepest');
  assert.equal(calls.at(-1).length,15);
  assert.equal(all[0].path,'Project\\Old 0');
  await assert.rejects(()=>readIterationTree('Project',async()=>({hasChildren:true})),/todas las iteraciones/);
});

test('week mismatch proposes only a name and preserves original dates, including ISO year boundaries',()=>{
  const old=iteration('old','Semana 43-44'),boundary=iteration('new','Wrong','2026-12-28','2027-01-08');
  const before=structuredClone([old,boundary]),plan=renamePlan([old,boundary],'Semana {semana}-{semana+1}','2026-11-08');
  assert.equal(plan.rows[0].to,'Semana 44-45');
  assert.match(plan.rows[0].explanation,/semana ISO 44/);
  assert.equal(plan.rows[1].to,'Semana 53-01');
  assert.deepEqual(plan.rows.map(r=>[r.startDate,r.finishDate]),[['2026-10-26','2026-11-06'],['2026-12-28','2027-01-08']]);
  assert.deepEqual([old,boundary],before);
});

test('undated nodes remain visible without preventing valid renames; impossible dates are flagged',()=>{
  const plan=renamePlan([iteration('dated','Wrong'),{id:'undated',name:'Folder',path:'Project\\Folder'}],'S{semana}');
  assert.equal(plan.rows.length,2);assert.equal(plan.renames.length,1);assert.equal(plan.problem,'');
  assert.match(plan.rows[1].explanation,/Faltan fechas/);
  assert.match(datesProblem('2026-02-30','2026-03-01'),/fecha de inicio/);
  assert.match(renamePlan([iteration('bad','Bad','2026-11-06','2026-10-26')],'S{semana}').problem,/anterior/);
});

test('all historical iterations are reviewed and local renames preserve exact attributes',async()=>{
  const old=iteration('old','Wrong','2001-01-01','2001-01-12'),current=iteration('current','Wrong now');
  const ws={mode:'azure',config:{organization:'org',project:'Project',team:'Team'},iterations:[current],projectIterations:[old,current],items:[],settings:{}};
  const before=structuredClone(ws),plan=iterationRenames(ws,{template:'S{semana} {año}'});
  assert.equal(plan.sources[0].renames.length,2);
  const local=renameLocally(structuredClone(ws),plan.sources.flatMap(({source,renames})=>renames.map(rename=>({source,rename}))));
  assert.deepEqual(local.projectIterations.map(i=>i.attributes),before.projectIterations.map(i=>i.attributes));
  assert.equal(local.projectIterations[0].name,'S01 2001');
  assert.throws(()=>iterationRenames({...ws,projectIterations:undefined},{template:'S{semana}'}),/histórico completo/);
  const refreshed=await refreshSection(ws,'iterations',{import:async()=>({...ws,projectIterations:[...ws.projectIterations,iteration('extra','Extra','1999-01-01','1999-01-12')]})},[]);
  assert.equal(sourcesOf(refreshed)[0].projectIterations.length,3);
});

test('same date ranges share a number across projects and duplicate memberships',()=>{
  const a={iterations:[iteration('a','Sprint 7')]},b={iterations:[iteration('b','Sprint 40'),iteration('c','Sprint 41','2026-11-09','2026-11-20')]};
  const numbering=globalNumbers([a,b,a]);
  assert.equal(numbering.numbers.size,2);
  assert.equal(numbering.forIterations(b.iterations).get('b'),7);
  assert.equal(numbering.forIterations(b.iterations).get('c'),8);
  assert.equal(sprintName('Sprint {n}',{startDate:'2026-10-26',number:numbering.forIterations(a.iterations).get('a')}),'Sprint 7');
});

test('shared-team check batches all historical renames beyond the MCP limit',async()=>{
  const renames=Array.from({length:1203},(_,n)=>({id:String(n)})),calls=[];
  const shared=await sharedIterations({sources:[{source:{id:'s',config:{project:'Project'}},renames}]},{open:async()=>{},iterationTeams:async(config,ids)=>{calls.push(ids.length);return Object.fromEntries(ids.map(id=>[id,['Team B']]));}});
  assert.deepEqual(calls,[500,500,203]);assert.equal(Object.keys(shared.s).length,1203);
});

test('gateway sends the reviewed dates when renaming and uses a separate tool to fill missing dates',async()=>{
  const {AzureGateway}=await import('../server/azure.js'),gateway=new AzureGateway(),calls=[];
  gateway.call=async(...args)=>{calls.push(args);return {id:'id'};};
  const config={project:'Project',team:'Team'};
  await gateway.createIteration(config,{parentPath:'',name:'S44',startDate:'2026-10-26',finishDate:'2026-11-06'});
  const dates={startDate:'2026-10-26T00:00:00Z',finishDate:'2026-11-06T00:00:00Z'};
  await gateway.renameIteration(config,{id:'id',path:'Old',parentPath:'',name:'S44',dates});
  await gateway.applyIterationDates(config,{id:'id',path:'S44',startDate:'2026-10-26',finishDate:'2026-11-06'});
  assert.equal(calls[0][0],'neo_iteration_create_write');
  assert.equal(calls[1][0],'neo_iteration_rename_write');
  assert.equal(calls[0].length,2);
  assert.deepEqual(calls[1][1],{project:'Project',id:'id',path:'Old',parentPath:'',name:'S44',dates});
  assert.equal(calls[2][0],'neo_iteration_dates_write');
});

test('moving an iteration restores dates stripped by Azure before confirming its rename',async()=>{
  const dates={startDate:'2026-10-26T00:00:00Z',finishDate:'2026-11-06T00:00:00Z'};
  const old={id:123,identifier:'sprint',name:'Old',attributes:dates};
  const entries=new Map([['Drafts\\Old',old]]), writes=[];
  const nodes={
    get:async segments=>entries.get(segments.join('\\')),
    folders:async()=>{},
    create:async (parent,body)=>{
      assert.deepEqual(body,{id:123});
      entries.delete('Drafts\\Old');
      entries.set([...parent,'Old'].join('\\'),{...old,attributes:{}});
      throw new Error('Se perdió la respuesta del movimiento.');
    },
    update:async (segments,body)=>{
      const path=segments.join('\\'), node=entries.get(path), name=body.name ?? node.name;
      writes.push(body);
      entries.delete(path);
      entries.set([...segments.slice(0,-1),name].join('\\'),{...node,name,attributes:body.attributes});
    },
  };
  const changed=await renameDatedIteration(nodes,{id:'sprint',path:'Drafts\\Old',parentPath:'2026',name:'S44',dates});
  assert.equal(changed.identifier,'sprint');
  assert.equal(changed.name,'S44');
  assert.deepEqual(changed.attributes,dates);
  assert.deepEqual(writes,[{attributes:dates},{name:'S44',attributes:dates}]);
  await assert.rejects(renameDatedIteration(nodes,{id:'sprint',path:'2026\\S44',parentPath:'2026',name:'S45',dates:{...dates,finishDate:'2026-11-07T00:00:00Z'}}),/ya no coinciden/);
  assert.equal(writes.length,2);
});

test('applying proposed dates fills a missing endpoint without replacing an existing date',async()=>{
  let node={identifier:'sprint',attributes:{startDate:'2026-10-26T12:00:00Z'}};
  const nodes={
    get:async()=>node,
    update:async (path,body)=>{node={...node,attributes:body.attributes};},
  };
  const input={id:'sprint',path:'2026\\S44',startDate:'2026-10-26',finishDate:'2026-11-06'};
  const updated=await applyMissingIterationDates(nodes,input);
  assert.deepEqual(updated.attributes,{startDate:'2026-10-26T12:00:00Z',finishDate:'2026-11-06T00:00:00Z'});
  await assert.rejects(applyMissingIterationDates(nodes,{...input,finishDate:'2026-11-13'}),/fechas distintas/);
});

test('review UI has one global input, every project in details, visible original dates and proposed calendar names',async()=>{
  const {readFile}=await import('node:fs/promises'),{runInNewContext}=await import('node:vm');
  const helpers=await import('../dist/sprint-name.js'),app=await readFile(new URL('../dist/app.js',import.meta.url),'utf8');
  const first=iteration('a','Wrong'),second={...iteration('b','Other'),path:'Other\\2025\\Sprint 2'};
  const state={mode:'azure',iterationTemplate:'Semana {n}-{semana+1}',workspace:{sources:[
    {id:'a',config:{organization:'org',project:'Project',team:'Core Team'},iterations:[first],projectIterations:[first]},
    {id:'b',config:{organization:'org',project:'Other',team:'Other Team'},iterations:[],projectIterations:[second]},
  ]}};
  let section=app.slice(app.indexOf('const namingSources='),app.indexOf('function namingInput('));
  section=section.replace(/document.addEventListener\([^\n]+\n/,'');
  const {projectDateProposals}=await import('../dist/iteration-dates.js');
  const {taskboardUrl}=await import('../dist/my-iteration.js');
  const render=()=>runInNewContext(section+'; ({html:namingSection(),name:proposedName(state.workspace.sources[0].iterations[0])})',{
    ...helpers,projectDateProposals,taskboardUrl,state,localDay:()=> '2026-11-08',escape:s=>String(s??''),
  });
  const result=render();
  assert.equal((result.html.match(/data-naming="global"/g)??[]).length,1);
  assert.equal((result.html.match(/<details /g)??[]).length,2);
  assert.match(result.html,/<time datetime="2026-10-26">26 oct 2026<\/time> <span class="naming-week">\(semana ISO 44 de 2026\)<\/span> — <time datetime="2026-11-06">6 nov 2026<\/time> <span class="naming-week">\(semana ISO 45 de 2026\)<\/span>/);
  assert.ok(result.html.includes('href="https://dev.azure.com/org/Project/_sprints/taskboard/Core%20Team/Project/Wrong"'));
  assert.ok(result.html.includes('href="https://dev.azure.com/org/Other/_sprints/taskboard/Other%20Team/Other/2025/Sprint%202"'));
  assert.doesNotMatch(result.html,/\/_apis\//);
  assert.match(result.html,/data-action="iteration-delete-open" data-project="Project" data-iteration="a"/);
  state.mode='demo';
  assert.doesNotMatch(render().html,/class="naming-link"/);
  assert.doesNotMatch(render().html,/data-action="iteration-delete-open"/);
  state.mode='azure';
  assert.match(result.html,/<strong class="naming-diff"><ins>Semana 44-45<\/ins><\/strong>/);
  assert.equal(result.name,'Semana 44-45');
  assert.match(result.html,/data-scope="iteration" data-project="Project" data-iteration="a"/);
  assert.match(result.html,/data-scope="team" data-project="Project"/);
  assert.match(result.html,/data-scope="project" data-project="Project"/);
  const button=html=>html.match(/<button[^>]*data-scope="global"[^>]*>/)[0];
  assert.doesNotMatch(button(result.html),/disabled|aria-describedby/);
  state.workspace.sources[1].projectIterations=undefined;
  const blocked=render().html;
  assert.match(button(blocked),/disabled aria-describedby="naming-disabled-reason"/);
  assert.match(blocked,/<small id="naming-disabled-reason" role="status">Actualiza el histórico completo antes de renombrar: Other\./);
  state.workspace.sources[1].projectIterations=[second];
  state.iterationTemplate='Invalid? {n}';
  assert.match(render().html,/id="naming-disabled-reason"[^>]*>Project: El nombre no puede contener/);

  state.iterationTemplate=null;
  const source=state.workspace.sources[0];
  source.iterations=source.projectIterations=[
    {...first,name:'Sprint 24 · 2026',path:'Project\\Sprint 24 · 2026',attributes:{startDate:'2025-12-29T00:00:00Z',finishDate:'2026-01-09T00:00:00Z'}},
    {...first,id:'latest',name:'Sprint 25 · 2026',path:'Project\\Sprint 25 · 2026'},
    {id:'undated',name:'Sin calendario',path:'Project\\Sin calendario',attributes:{}},
  ];
  const inferred=render();
  assert.match(inferred.html,/value="Sprint \{n\} · \{año\}"/);
  assert.match(inferred.html,/Sprint 24 · <del>2026<\/del><\/a>/);
  assert.match(inferred.html,/<strong class="naming-diff">Sprint 24 · <ins>2025<\/ins><\/strong>/);
  assert.match(inferred.html,/<time datetime="2025-12-29">29 dic 2025<\/time> <span class="naming-week">\(semana ISO 01 de 2026\)<\/span>/);
  assert.match(inferred.html.replace(/<\/?(?:ins|del)>/g,''),/<ol class="naming-rows">.*Sprint 25 · 2026.*Sprint 24 · 2025.*Sin calendario.*<\/ol>/);
  assert.equal(inferred.name,'Sprint 24 · 2025');
  state.iterationTemplate='Sprint {n} · 2026';
  const saved=render();
  assert.match(saved.html,/value="Sprint \{n\} · \{año\}"/);
  assert.equal(saved.name,'Sprint 24 · 2025');
  state.iterationTemplate='[[S{semana}|-]] {año}';
  source.iterations[0].attributes.finishDate='2026-01-12T00:00:00Z';
  const holidayExtension=render();
  assert.equal(holidayExtension.name,'S01-S02 2026');
  assert.match(holidayExtension.html,/Semanas para el nombre · 01 de 2026 — 02 de 2026/);
  assert.match(holidayExtension.html,/<time datetime="2026-01-12">12 ene 2026<\/time>/);
  state.iterationTemplate='Semana {semana}-{semanaFin} {año}';
  source.iterations=source.projectIterations=[
    {...first,name:'Semana 44-45 2026',path:'Project\\Semana 44-45 2026'},
    {id:'missing',name:'Semana 46-47 2026',path:'Project\\Semana 46-47 2026',attributes:{}},
  ];
  const recovery=render().html;
  assert.match(recovery,/data-action="iteration-dates-review" data-project="Project" data-iteration="missing"/);
  assert.match(recovery,/data-action="iteration-dates-review" data-scope="project" data-project="Project">Aplicar fechas al proyecto \(1\)/);
  assert.doesNotMatch(recovery,/data-action="naming-apply"[^>]*data-project="Project"/);
  source.iterations=source.projectIterations=[source.projectIterations[1]];
  state.workspace.sources[1].projectIterations=[];
  assert.match(render().html,/data-action="iteration-dates-review" data-project="Project" data-iteration="missing"/);
});

test('legacy global migration is persisted once and stays stable when projects are reordered',async()=>{
  const {migrateIterationTemplates}=await import('../server/iteration-settings.js');
  const ws={sources:[{id:'a'},{id:'b'}]},data={mode:'azure',azure:ws,iterationTemplates:{a:'Semana {semana}',b:'Sprint {n}'}};
  assert.equal(migrateIterationTemplates(data),true);
  ws.sources.reverse();
  assert.equal(migrateIterationTemplates(data),false);
  assert.equal(globalTemplate(data,ws.sources),'Semana {semana}');
});
