import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeProjects,sourceFor,remoteFields,planningItem} from '../server/multi-project.js';
import {Planner,projectCapacityPlans,stageCapacity,stageChanges,planningWorkspace,createLocalItem,duplicateItem,discardLocal,discardAllocation,allocationPending} from '../server/planner.js';
const member={id:'ana',displayName:'Ana',uniqueName:'ana@example.test'};
function project(name,id,hours=0) {
  return {mode:'azure',config:{organization:'org',project:name,team:name+' team'},settings:{backlogIteration:{path:name},workingDays:[1,2,3,4,5]},members:[member],iterations:[{id:'iteration-'+name,name:'Sprint '+name,path:name+'\\Sprint',attributes:{startDate:'2026-09-14T00:00:00Z',finishDate:'2026-09-18T00:00:00Z'}}],capacities:{['iteration-'+name]:{daysOff:[],teamMembers:[{teamMember:member,activities:[{name:'Development',capacityPerDay:8}],daysOff:[]}]}},items:[{id,rev:1,type:'Task',title:'Task '+name,state:'Active',assignedTo:member.uniqueName,iterationPath:hours ? name+'\\Sprint' : name,remainingWork:hours,canEstimateHours:true,areaPath:name}],drafts:{},conflicts:{},warnings:[],completedStates:{Task:'Closed'},participants:{}};
}
function storeFor(workspace){return {data:{mode:'azure',azure:workspace,version:0},async save(data){this.data={...data,version:this.data.version+1};}};}
test('projects share a calendar and a single member budget, while paths stay routable',()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10));
 assert.equal(ws.sources.length,2);assert.equal(ws.members.length,1);assert.equal(ws.iterations.length,1);
 assert.equal(planningWorkspace(ws).capacityHours[ws.iterations[0].id].ana,40);
 assert.equal(ws.items[0].iterationPath,ws.items[1].iterationPath);
 assert.equal(sourceFor(ws,ws.items[1]).config.project,'B');
 assert.equal(remoteFields(ws,ws.items[1],{iterationPath:ws.iterations[0].path}).iterationPath,'B\\Sprint');
 assert.equal(remoteFields(ws,ws.items[0],{iterationPath:ws.settings.backlogIteration.path}).iterationPath,'A');
 const plans=projectCapacityPlans(ws);
 assert.deepEqual(plans.map(p=>[p.config.project,p.allocated,p.entry.activities[0].capacityPerDay]),[['A',30,6],['B',10,2]]);
 stageCapacity(ws,ws.iterations[0].id,{key:'ana',activities:[{name:'Development',capacityPerDay:6}]});
 assert.deepEqual(projectCapacityPlans(ws).map(p=>p.allocated),[22.5,7.5]);
});
test('refresh retains the global budget and project origins',()=>{
 let ws=mergeProjects(project('A',1,30),project('B',2,10));
 ws.capacities[ws.iterations[0].id].teamMembers[0].activities[0].capacityPerDay=7;
 ws=mergeProjects(ws,project('A',1,20));
 assert.deepEqual(ws.items.map(i=>i.id).sort(),[1,2]);assert.equal(ws.members.length,1);
 assert.equal(planningWorkspace(ws).capacityHours[ws.iterations[0].id].ana,35);
 assert.equal(ws.sources.find(s=>s.config.project==='A').capacities['iteration-A'].teamMembers[0].activities[0].capacityPerDay,8);
});
test('creation and duplication synchronize to the correct secondary backlog and project',async()=>{
 const a=project('A',1), b=project('B',2), path='B\\Product', otherPath='B\\Ideas';
 a.projectIterations=[{path:'A\\Ideas',attributes:{}}];
 b.projectIterations=[{path,attributes:{}},{path:otherPath,attributes:{}}];
 Object.assign(b.items[0],{parent:20,iterationPath:otherPath,tags:[]});
 b.items.push({id:20,type:'User Story',iterationPath:path,areaPath:'B\\Team',contextOnly:true});
 const ws=mergeProjects(a,b), store=storeFor(ws), calls=[];
 const planner=new Planner(store,{
  open:async()=>{},
  getItems:async()=>[],
  itemTexts:async()=>({}),
  create:async(config,item,validate)=>{
   if (!validate) calls.push([config.project,item.iterationPath,item.parent,item.areaPath]);
   return {...item,id:100+calls.length,rev:1,localOnly:false};
  },
 });
 createLocalItem(ws,{type:'Task',title:'Nueva',parent:20});
 duplicateItem(ws,2);
 assert.throws(()=>stageChanges(ws,2,{iterationPath:'A\\Ideas'}),/iteración del equipo/);
 const result=await planner.sync((await planner.prepareReview()).token);
 assert.deepEqual(result.failures,[]);
 assert.deepEqual(calls,[['B',path,20,'B\\Team'],['B',otherPath,20,'B']]);
});
test('prevents ID collisions across organizations, ambiguous team capacity and incompatible calendars',()=>{
 const a=project('A',1), b=project('B',2);
 b.config.organization='other';assert.throws(()=>mergeProjects(a,b),/misma organización/);
 b.config.organization='org';b.iterations[0].attributes.finishDate='2026-09-19T00:00:00Z';assert.throws(()=>mergeProjects(a,b),{message:'Los proyectos tienen iteraciones solapadas con fechas distintas. Alinea sus fechas para compartir una única capacidad: «A» · Sprint A (2026-09-14 → 2026-09-18) se solapa con «B» · Sprint B (2026-09-14 → 2026-09-19).'});
 const twice=project('B',2);twice.iterations.push({...twice.iterations[0],id:'iteration-B2',name:'Sprint B bis',path:'B\\Sprint bis'});assert.throws(()=>mergeProjects(a,twice),{message:'«B» tiene dos iteraciones con las mismas fechas (2026-09-14 → 2026-09-18): «Sprint B» y «Sprint B bis». Corrige el calendario del equipo antes de unirlo.'});
 const other=project('A',2);other.config.team='another';assert.throws(()=>mergeProjects(a,other),/otro equipo/);
});
test('unassigned tasks release their project allocation and unknown estimates are reviewed without blocking',async()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10));
 stageChanges(ws,2,{assignedTo:''});
 assert.deepEqual(projectCapacityPlans(ws).map(p=>p.allocated),[40,0]);
 stageChanges(ws,1,{assignedTo:''});assert.deepEqual(projectCapacityPlans(ws).map(p=>p.allocated),[0,0]);
 ws.items[0].remainingWork=null;stageChanges(ws,1,{assignedTo:member.uniqueName});
 const store=storeFor(ws), planner=new Planner(store,{open:async()=>{},getItems:async(c,ids)=>ids.map(id=>({...ws.items.find(i=>i.id===id),iterationPath:c.project+'\\Sprint'})),capacity:async(c,id)=>structuredClone(project(c.project,1).capacities[id])});
 const review=await planner.prepareReview();
 assert.deepEqual(review.incompleteAllocations.map(p=>[p.iteration,p.missingEstimate]),[['A · Sprint A',true],['B · Sprint B',true]]);
 assert.ok(Array.isArray(review.capacityPlans));
});
test('review and synchronization route tasks and capacities to each project; repeat review has no pending writes',async()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10)), store=storeFor(ws), calls=[];
 const remotes={A:project('A',1,30),B:project('B',2,10)};
 const azure={open:async()=>{},getItems:async(c,ids)=>structuredClone(remotes[c.project].items.filter(i=>ids.includes(i.id))),capacity:async(c,id)=>structuredClone(remotes[c.project].capacities[id]),update:async(c,id,rev,fields)=>{calls.push(['task',c.project,id,fields]);const item=remotes[c.project].items.find(i=>i.id===id);Object.assign(item,fields,{rev:rev+1});return structuredClone(item);},updateMemberCapacity:async(c,id,key,activities,daysOff)=>{calls.push(['capacity',c.project,id,key]);const entry={activities,daysOff};Object.assign(remotes[c.project].capacities[id].teamMembers[0],entry);return entry;}};
 stageChanges(ws,1,{title:'A changed'});stageChanges(ws,2,{title:'B changed'});
 const planner=new Planner(store,azure), review=await planner.prepareReview();
 assert.equal(review.capacityPlans.length,2);assert.ok(review.token);
 const result=await planner.sync(review.token);assert.deepEqual(result.failures,[]);assert.deepEqual(result.capacity.failures,[]);
 assert.deepEqual(calls.map(c=>c.slice(0,2)),[['task','A'],['task','B'],['capacity','A'],['capacity','B']]);
 assert.equal(store.data.azure.items[1].project,'B');assert.equal(store.data.azure.items[1].iterationPath,ws.iterations[0].path);
 assert.deepEqual(projectCapacityPlans(store.data.azure).map(p=>p.original.activities),projectCapacityPlans(store.data.azure).map(p=>p.entry.activities));
 await assert.rejects(()=>planner.prepareReview(),/No hay cambios/);
});
test('a failed task write does not stop publishing the local capacity split',async()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10)),store=storeFor(ws);let capacityWrites=0;
 stageChanges(ws,2,{remainingWork:20});
 const planner=new Planner(store,{open:async()=>{},getItems:async(c,ids)=>ids.map(id=>({...ws.items.find(i=>i.id===id),iterationPath:c.project+'\\Sprint'})),capacity:async(c,id)=>project(c.project,1).capacities[id],update:async()=>{throw new Error('Denied');},updateMemberCapacity:async()=>{capacityWrites++;}});
 const review=await planner.prepareReview(),result=await planner.sync(review.token);
 assert.equal(result.failures.length,1);assert.equal(capacityWrites,2);assert.deepEqual(result.capacity.failures,[]);
});
test('creation requires a project, inherits parent origin and validates membership and calendar',()=>{
 const a=project('A',1), b=project('B',2);b.members=[];const ws=mergeProjects(a,b);
 assert.throws(()=>createLocalItem(ws,{type:'Epic',title:'New'}),/Elige el proyecto/);
 const id=createLocalItem(ws,{type:'Epic',title:'New',sourceId:ws.sources[1].id});
 assert.equal(sourceFor(ws,ws.items.find(i=>i.id===id)).config.project,'B');
 assert.throws(()=>stageChanges(ws,2,{assignedTo:member.uniqueName}),/pertenecer al equipo/);
 const remote=planningItem(ws,{id:99,iterationPath:'B\\NotImported'},ws.sources[1]);assert.equal(remote.iterationPath,'B\\NotImported');
});
test('remote changes to untouched tasks or project holidays do not block the local allocation',async()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10)),store=storeFor(ws),writes=[];
 const azure={open:async()=>{},getItems:async(c,ids)=>ids.map(id=>({...project(c.project,id,10).items[0],rev:2})),capacity:async(c,id)=>({...project(c.project,1).capacities[id],daysOff:[{start:'2026-09-14',end:'2026-09-14'}]}),updateMemberCapacity:async(c,id,key,activities,daysOff)=>{writes.push([c.project,key]);return {activities,daysOff};}};
 const planner=new Planner(store,azure),review=await planner.prepareReview();
 assert.ok(review.token);const result=await planner.sync(review.token);
 assert.deepEqual(result.capacity.failures,[]);assert.deepEqual(writes,[['A','ana'],['B','ana']]);
});
test('personal and global holidays overlap safely and source working days preserve the total budget',()=>{
 const a=project('A',1,30), b=project('B',2,10);b.settings.workingDays=[1,2,3,4];
 const ws=mergeProjects(a,b),iteration=ws.iterations[0];
 stageCapacity(ws,iteration.id,{key:'team',daysOff:[{start:'2026-09-14',end:'2026-09-14'}]});
 stageCapacity(ws,iteration.id,{key:'ana',daysOff:[{start:'2026-09-14',end:'2026-09-14'}]});
 const plans=projectCapacityPlans(ws);
 assert.deepEqual(plans.map(p=>p.entry.daysOff.length),[1,1]);
 assert.ok(Math.abs(plans.reduce((n,p)=>n+p.allocated,0)-32)<0.03);
});
test('completed state names remain scoped to their project',async()=>{
 const {completeTask}=await import('../server/planner.js');
 const a=project('A',1,30),b=project('B',2,10);b.completedStates={Task:'Delivered'};
 const ws=mergeProjects(a,b);
 completeTask(ws,1);completeTask(ws,2);
 assert.equal(ws.drafts[1].state,'Closed');assert.equal(ws.drafts[2].state,'Delivered');
 assert.deepEqual(ws.stateChanges[1],['Closed']);assert.deepEqual(ws.stateChanges[2],['Delivered']);
});
test('zero global capacity clears project allocations and ignores assigned work',()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10)),iteration=ws.iterations[0];
 stageCapacity(ws,iteration.id,{key:'ana',activities:[{name:'Development',capacityPerDay:0}]});
 const plans=projectCapacityPlans(ws);
 assert.deepEqual(plans.map(plan=>[plan.hours,plan.ratio,plan.allocated]),[[0,0,0],[0,0,0]]);
 assert.ok(plans.every(plan=>plan.entry.activities[0].capacityPerDay===0 && !plan.missingEstimate && !plan.unavailable));
});
test('an item moved between projects stays only where Azure has it now, and real duplicates are named',()=>{
 const moved=mergeProjects(project('A',1),project('B',1));
 assert.deepEqual(moved.items.map(i=>[i.id,i.project,i.title]),[[1,'B','Task B']]);
 const twice=project('B',2);twice.items.push({...twice.items[0]});
 assert.throws(()=>mergeProjects(project('A',1),twice),{message:'Hay elementos duplicados entre los proyectos importados: #2 «Task B» (B y B).'});
});
test('capacity or task reads that fail do not stop writing the local changes; unread tasks are guarded by their imported revision',async()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10)),store=storeFor(ws),writes=[];
 stageChanges(ws,1,{remainingWork:25});
 const fail=async()=>{throw new Error('No team capacity assigned to the team');};
 const azure={open:async()=>{},getItems:fail,capacity:fail,
  update:async(c,id,rev,fields)=>{writes.push(['task',c.project,id,rev]);return {...ws.items.find(i=>i.id===id),...fields,iterationPath:c.project+'\\Sprint',rev:2};},
  updateMemberCapacity:async(c,id,key,activities,daysOff)=>{writes.push(['capacity',c.project,key]);return {activities,daysOff};}};
 const planner=new Planner(store,azure),review=await planner.prepareReview();
 assert.ok(review.token);const result=await planner.sync(review.token);
 assert.deepEqual(result.failures,[]);assert.deepEqual(result.capacity.failures,[]);
 assert.deepEqual(writes,[['task','A',1,ws.items.find(i=>i.id===1).rev],['capacity','A','ana'],['capacity','B','ana']]);
 assert.ok(review.unreadable.length,'the review says what could not be read');
});
test('a recalculated project split can be discarded: Azure keeps its value until the split changes again',()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10));
 const iterationId=ws.iterations[0].id;
 stageCapacity(ws,iterationId,{key:'ana',activities:[{name:'Development',capacityPerDay:6}]});
 assert.equal(planningWorkspace(ws).pendingChanges,2);
 discardLocal(ws);
 assert.deepEqual(ws.capacityDrafts,{});
 const pending=planningWorkspace(ws).pendingChanges;
 // Whatever the imported split does not match is kept as Azure has it.
 assert.equal(pending,0,'discarding everything leaves nothing pending');
 stageChanges(ws,2,{assignedTo:''});
 assert.ok(planningWorkspace(ws).pendingChanges>1,'a later change proposes the split again');
 const plan=projectCapacityPlans(ws).find(p=>allocationPending(p));
 discardAllocation(ws,plan.sourceId,plan.iterationId,plan.key);
 assert.ok(!allocationPending(projectCapacityPlans(ws).find(p=>p.sourceId===plan.sourceId)));
 assert.throws(()=>discardAllocation(ws,plan.sourceId,plan.iterationId,plan.key),/No hay cambios/);
});
test('an imported split that differs from the task hours is pending and can be discarded',()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10));
 ws.sources[0].capacities['iteration-A'].teamMembers[0].activities[0].capacityPerDay=1;
 assert.ok(planningWorkspace(ws).pendingChanges>0);
 discardLocal(ws);
 assert.equal(planningWorkspace(ws).pendingChanges,0);
});
test('downloading a joint iteration rebuilds the single budget from every project',async()=>{
 const {downloadCapacity}=await import('../server/refresh.js');
 const ws=mergeProjects(project('A',1,30),project('B',2,10)), iterationId=ws.iterations[0].id;
 stageCapacity(ws,iterationId,{key:'ana',activities:[{name:'Development',capacityPerDay:9}]});
 const remotes={A:project('A',1,30),B:project('B',2,10)}, read=[];
 const next=await downloadCapacity(ws,iterationId,{open:async()=>{},capacity:async(c,id)=>{read.push([c.project,id]);return structuredClone(remotes[c.project].capacities[id]);}});
 assert.deepEqual(read,[['A','iteration-A'],['B','iteration-B']]);
 assert.deepEqual(next.capacityDrafts,{});
 assert.equal(next.capacityDownloads[iterationId].local.ana.activities[0].capacityPerDay,9);
});
test('uploading a joint iteration writes its project split and keeps other iterations pending',async()=>{
 const ws=mergeProjects(project('A',1,30),project('B',2,10)), iterationId=ws.iterations[0].id, store=storeFor(ws), calls=[];
 stageCapacity(ws,iterationId,{key:'ana',activities:[{name:'Development',capacityPerDay:6}]});
 const remotes={A:project('A',1,30),B:project('B',2,10)};
 const planner=new Planner(store,{open:async()=>{},capacity:async(c,id)=>structuredClone(remotes[c.project].capacities[id]),updateMemberCapacity:async(c,id,key,activities)=>{calls.push([c.project,activities[0].capacityPerDay]);}});
 const result=await planner.uploadCapacity(iterationId);
 assert.deepEqual(result.failures,[]);assert.deepEqual(calls.map(c=>c[0]),['A','B']);
 assert.equal(planningWorkspace(store.data.azure).capacityPendingByIteration[iterationId],undefined);
});
test('each project\'s finished iteration joins the calendar to review its tasks, without capacity or allocation',()=>{
 const withFinished=(name,id,finish)=>{const p=project(name,id,5);p.iterations.unshift({id:'done-'+name,name:'Done '+name,path:name+'\\Done',past:true,attributes:{startDate:'2026-08-31T00:00:00Z',finishDate:finish}});p.items.push({...p.items[0],id:id+100,iterationPath:name+'\\Done'});return p;};
 const ws=mergeProjects(withFinished('A',1,'2026-09-11T00:00:00Z'),withFinished('B',2,'2026-09-10T00:00:00Z'));
 const done=ws.iterations.filter(i=>i.past);
 assert.equal(done.length,2,'different dates are kept apart without an overlap error');
 assert.ok(done.every(i=>!ws.capacities[i.id]));
 assert.ok(ws.items.filter(i=>i.id>100).every(i=>done.some(d=>d.path===i.iterationPath)));
 assert.ok(projectCapacityPlans(ws).every(plan=>!done.some(d=>d.id===plan.iterationId)));
});
