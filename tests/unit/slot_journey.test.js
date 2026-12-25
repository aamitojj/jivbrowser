'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const slots = require('../../src/shared/slots');
const c = slots.sanitize({ posts: ['NEW DELHI'], from: '2027-01-01', to: '2027-12-31', wantOfc: true, wantInterview: true });
const calendar = (location, kind, date) => ({ location, kind, dates: [{ date, ref: 'a' }] });
test('valid calendar dates, city and type required; duplicates removed', () => {
  const candidates = [calendar('Delhi', 'interview', '2027-02-29'), calendar('Delhi', 'interview', '2027-02-28'), calendar('New Delhi', 'interview', '2027-02-28'), calendar('', 'interview', '2027-03-01'), calendar('Delhi', 'unknown', '2027-03-02'), calendar('Mumbai', 'ofc', '2027-03-03')];
  assert.deepEqual(slots.findMatches(candidates, c).map((x) => [x.date, x.post]), [['2027-02-28', 'NEW DELHI']]);
  assert.equal(slots.inRange('2028-02-29'), true);
  assert.equal(slots.inRange('2027-13-01'), false);
});
test('calendar status never equates unreadable or uncertain dates with no appointments', () => {
  assert.equal(slots.calendarState({ readable: false, calendars: [], noSlots: true }, []), 'unreadable');
  assert.equal(slots.calendarState({ readable: true, calendars: [], noSlots: false }, []), 'no_calendar');
  assert.equal(slots.calendarState({ readable: true, calendars: [], noSlots: true }, []), 'no_slots');
  assert.equal(slots.calendarState({ calendars: [calendar('', 'ofc', '2027-03-01')] }, []), 'unverified');
  assert.equal(slots.calendarState({ calendars: [calendar('Mumbai', 'ofc', '2027-03-01')] }, []), 'no_match');
  assert.equal(slots.calendarState({ calendars: [] }, [{}]), 'found');
});
function fakeMonitor(bridge, fetchFn=fetch) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/main/slotMonitor.js'), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(source, { module: mod, require: (p) => p === 'electron' ? { Notification: { isSupported: () => false } } : p === '../shared/slots' ? slots : bridge, setTimeout, clearTimeout, URL, Date, AbortSignal, fetch:fetchFn });
  const wc = new EventEmitter();
  let url = 'https://www.usvisascheduling.com/calendar';
  let reloads = 0; let paused=false; let destroyed=false; let responseStatus=0;
  Object.assign(wc, { getURL: () => url, isDestroyed: () => destroyed, isLoading: () => false, reload: () => reloads++ });
  const settings = { slots: c };
  const events = [];
  const mon = mod.exports.createSlotMonitor({ store: { getSettings: () => settings, saveSettings: () => {} }, getTab: (id) => id === 1 ? ({id:1,view:{webContents:wc}}) : null, isPaused:()=>paused, responseStatus:()=>responseStatus, activeTab: () => ({ id: 1, view: { webContents: wc } }), win: () => null, send: (ch, data) => events.push({ ch, data }), activateTab: () => {} });
  return { mon, wc, setURL: (u) => { url = u; }, reloads: () => reloads, pause:()=>{paused=true;}, setStatus:(status)=>{responseStatus=status;}, destroy:()=>{destroyed=true;wc.emit('destroyed');}, events };
}
const flush = () => new Promise((r) => setImmediate(r));
test('production rejects auto reload; passive mode detects without reloading', async () => {
  const x = fakeMonitor({ probe: async () => ({}), slotScan: async () => ({ calendars: [calendar('Delhi', 'interview', '2027-02-28')], readable: true }) });
  assert.equal(x.mon.start({ mode: 'auto' }).ok, false);
  assert.equal(x.mon.start({ mode: 'passive' }).ok, true);
  await flush();
  assert.equal(x.mon.status().stopKind, 'found');
  assert.equal(x.reloads(), 0);
  assert.equal(x.events.filter((e) => e.ch === 'slots:found').length, 1);
});
test('watcher stops on a verification challenge before scanning', async () => {
  let scans = 0;
  const x = fakeMonitor({ probe: async () => ({ hasCaptcha: true }), slotScan: async () => { scans++; } });
  x.mon.start();
  await flush();
  assert.equal(x.mon.status().stopKind, 'challenge');
  assert.equal(scans, 0);
});
test('watcher stops when tab leaves official domain', async () => {
  const x = fakeMonitor({ probe: async () => ({}), slotScan: async () => ({ calendars: [], readable: true }) });
  x.mon.start(); await flush();
  x.setURL('https://example.com/calendar');
  await x.mon.check('manual');
  assert.equal(x.mon.status().stopKind, 'left_site');
});
test('stale result from stopped run cannot trigger a notification after restart', async () => {
  let resolveOld; let calls = 0;
  const x = fakeMonitor({ probe: async () => ({}), slotScan: () => ++calls === 1 ? new Promise((r) => { resolveOld = r; }) : Promise.resolve({ calendars: [], readable: true }) });
  x.mon.start(); await flush(); x.mon.stop(); x.mon.start(); await flush();
  resolveOld({ calendars: [calendar('Delhi', 'interview', '2027-02-28')], readable: true });
  await flush();
  assert.equal(x.mon.status().running, true);
  assert.equal(x.events.filter((e) => e.ch === 'slots:found').length, 0);
  x.mon.stop();
});
test('both source and bundled calendar implement the visibility and fresh-scan guard', () => {
  for (const file of ['page-preload.js', 'page-preload.bundle.js']) {
    const s = fs.readFileSync(path.join(__dirname, '../../src/preload', file), 'utf8');
    assert.match(s, /function slotCandidate\(cell\)/);
    assert.match(s, /!slotCandidate\(cell\)/);
    assert.match(s, /slotScan\(\)\.calendars\.flatMap/);
  }
});

const NOW = Date.parse('2026-12-25T08:00:00Z');
test('official comparison uses dated snapshot, category and selected city', () => {
  const cfg = {...c, posts:['NEW DELHI','CHENNAI','MUMBAI'], planning:{visa:'B1/B2'}};
  const out=slots.slotInsights(cfg,[],NOW);
  assert.equal(out.asOf,'2026-12-18');
  assert.deepEqual(out.waits.map(r=>[r.post,r.estimate]),[['CHENNAI',5],['MUMBAI',7.5],['NEW DELHI',11]]);
  assert.equal(out.stale,false);
  assert.equal(slots.slotInsights(cfg,[],Date.parse('2027-02-01')).stale,true);
  const waiver=slots.slotInsights({...cfg,planning:{visa:'Interview waiver'}},[],NOW);
  assert.ok(waiver.waits.every(r=>r.estimate===null));
  assert.equal(slots.slotInsights({...cfg,planning:{visa:'F/M/J'}},[],NOW).waits[0].post,'NEW DELHI');
});
test('reported slots are source-qualified and freshness-labelled, never promoted to calendar matches or pairs', () => {
  const report={post:'NEW DELHI',visa:'B1/B2',kind:'ofc',source:'Community tracker',date:'2027-02-15',at:NOW-60000,passport:'must not be stored'};
  const other={...report,kind:'interview',date:'2027-02-18',at:NOW-2*3600000};
  const plan=slots.cleanPlan({reports:[report,report,other,{...report,visa:'F/M/J'},{...report,at:NOW+2*3600000}]},NOW);
  assert.equal(plan.reports.length,3);
  assert.equal(Object.hasOwn(plan.reports[0],'passport'),false);
  const insights=slots.slotInsights({...c,planning:plan},[],NOW);
  assert.deepEqual(insights.reports.map(r=>r.freshness),['recent','stale']);
  assert.equal(insights.pairs.length,0);
  assert.equal(insights.history.length,0);
});
test('private observations deduplicate, expire, strip personal data, and filter category and dates', () => {
  const m={post:'NEW DELHI',kind:'interview',date:'2027-02-28',ref:'private DOM ref',passport:'X'};
  const old={...m,visa:'B1/B2',at:NOW-31*86400000};
  let h=slots.recordHistory([old],[m,m],'B1/B2',NOW);
  assert.equal(h.length,1);
  assert.deepEqual(Object.keys(h[0]).sort(),['at','date','kind','post','visa']);
  h=slots.recordHistory(h,[m],'B1/B2',NOW+5000);
  assert.equal(h.length,1);
  assert.equal(slots.slotInsights({...c,planning:{visa:'F/M/J'}},h,NOW+5000).history.length,0);
  assert.equal(slots.slotInsights({...c,planning:{visa:'B1/B2'}},h,NOW+5000).history.length,1);
});
test('pair planner requires same city, valid ordering, recent local observations and allowed gap', () => {
  const local=(kind,date,post='NEW DELHI',at=NOW-60000)=>({kind,date,post,at,visa:'B1/B2'});
  const dates=[local('ofc','2027-02-10'),local('ofc','2027-02-14'),local('interview','2027-02-16'),local('ofc','2027-02-17'),local('ofc','2027-02-15','MUMBAI'),local('ofc','2027-02-15','NEW DELHI',NOW-2*3600000),local('interview','2027-03-01')];
  const p={...c,planning:{visa:'B1/B2',maxGap:4,currentInterview:'2027-02-27',earlierOnly:true}};
  const out=slots.slotInsights(p,dates,NOW);
  assert.deepEqual(out.pairs.map(r=>[r.ofc,r.interview,r.gap,r.daysEarlier]),[['2027-02-14','2027-02-16',2,11]]);
});
test('earlier interview filter leaves OFC dates independent and rejects past calendar dates', () => {
  const cfg={...c,from:'',to:'',planning:{currentInterview:'2027-03-01',earlierOnly:true}};
  const matches=slots.findMatches([calendar('Delhi','interview','2027-03-01'),calendar('Delhi','interview','2027-02-28'),calendar('Delhi','interview','2026-12-20'),calendar('Delhi','ofc','2027-03-02')],cfg,{today:'2026-12-25'});
  assert.deepEqual(matches.map(m=>m.date),['2027-02-28','2027-03-02']);
  assert.equal(slots.indiaDate(Date.parse('2026-12-24T20:00:00Z')),'2026-12-25');
});
const tableFixture=(stamp='18-DEC-2026')=>'<p>Last updated: '+stamp+'</p><table><tr><th>City/Post</th><th>B1/B2 Average wait times</th><th>Next available appointment</th><th>F/M/J</th><th>H/L/O/P/Q</th><th>C/D</th></tr>'+[
 ['Chennai (Madras)','4.5 Months','5 Months','2 Months','2 Months','NA'],
 ['Mumbai (Bombay)','7 Months','7.5 Months','3 Months','3 Months','1 Month'],
 ['New Delhi','6.5 Months','11 Months','1 Month','2 Months','2 Months'],
 ['Kolkata','8 Months','8.5 Months','3 Months','1 Month','N/A'],
 ['Hyderabad','5.5 Months','9.5 Months','1.5 Months','7 Months','&lt; 0.5 Month']
].map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</table>';
test('official public HTML parser validates date, exact five rows, schema and bounded values',()=>{
 const p=slots.parseOfficialWaitHtml(tableFixture(),NOW);
 assert.equal(p.asOf,'2026-12-18');
 assert.equal(p.rows.length,5);
 assert.equal(p.rows.find(r=>r.post==='HYDERABAD').next[3],'<0.5');
 assert.equal(p.rows.find(r=>r.post==='CHENNAI').next[3],null);
 assert.throws(()=>slots.parseOfficialWaitHtml(tableFixture().replace('New Delhi','Not a supported post'),NOW),/incomplete/);
 assert.throws(()=>slots.parseOfficialWaitHtml(tableFixture().replace('11 Months','broken cell'),NOW),/unrecognized/);
 assert.throws(()=>slots.parseOfficialWaitHtml(tableFixture('01-DEC-2026'),NOW),/older/);
 assert.throws(()=>slots.parseOfficialWaitHtml(tableFixture('31-FEB-2027'),NOW),/invalid/);
});
test('monthly public refresh only requests official public URL, retains valid snapshot on failure',async()=>{
 let broken=false;
 let requests=0;
 const x=fakeMonitor({},async(url,opts)=>{
   requests++;
   assert.equal(url,slots.WAIT_SOURCE);
   assert.equal(opts.redirect,'error');
   return {ok:!broken,status:503,headers:{get:()=>null},text:async()=>tableFixture()};
 });
 assert.equal(requests,0);
 const result=await x.mon.refreshWaitTimes();
 assert.equal(result.ok,true);
 assert.equal(result.status.insights.cached,true);
 broken=true;
 const failed=await x.mon.refreshWaitTimes();
 assert.equal(failed.ok,false);
 assert.equal(failed.status.insights.cached,true);
 assert.equal(requests,2);
});
test('new public refresh and clear-history IPC handlers are explicitly allowed by UI preload',()=>{
 const base=path.join(__dirname,'../../');
 const main=fs.readFileSync(path.join(base,'src/main/main.js'),'utf8');
 const preload=fs.readFileSync(path.join(base,'src/preload/ui-preload.js'),'utf8');
 for(const route of ['slots:refreshWaitTimes','slots:clearHistory']){
   assert.ok(main.includes("handle('"+route+"'"));
   assert.ok(preload.includes("'"+route+"'"));
 }
});

test('official tab scope uses HTTPS, exact trusted suffix and no credentials', () => {
  assert.equal(slots.schedulingHost('https://www.usvisascheduling.com/en-US/'), 'www.usvisascheduling.com');
  for (const url of ['http://www.usvisascheduling.com','https://usvisascheduling.com.evil.test','https://evil.test/?usvisascheduling.com','https://x:y@usvisascheduling.com','https://usvisascheduling.com:9000','file:///usvisascheduling.com']) assert.equal(slots.schedulingHost(url),null,url);
  assert.equal(slots.sanitize({preselect:true}).preselect,false);
  assert.equal(slots.sanitize({preselect:true},{testMode:true}).preselect,true);
});
test('local journey stage is indicative, with verification and calendar evidence taking priority', () => {
  assert.equal(slots.journeyStage({text:'Payment options'}),'payment');
  assert.equal(slots.journeyStage({title:'Appointment confirmation'}),'confirmation');
  assert.equal(slots.journeyStage({text:'DS-160 confirmation number'}),'application');
  assert.equal(slots.journeyStage({text:'Schedule OFC'}),'ofc_step');
  assert.equal(slots.journeyStage({text:'Schedule OFC',hasCaptcha:true}),'challenge');
  assert.equal(slots.journeyStage({hasLogin:true}),'logged_out');
  assert.equal(slots.journeyStage({readable:false}),'unreadable');
  assert.equal(slots.journeyStage({text:'Payment options'},{calendars:[calendar('Delhi','interview','2027-02-28')]}),'interview_calendar');
  assert.equal(slots.journeyStage({}, {readable:true,calendars:[],noSlots:true}),'no_slots');
});
test('Normal mode permits dedicated slot IPC without enabling agent or AI requests', () => {
  const mode=require('../../src/shared/aiMode');
  for(const ch of ['slots:start','slots:stop','slots:read','slots:tabs','slots:open','slots:focus','slots:refreshWaitTimes']) assert.equal(mode.requiresAssisted(ch,[]),false,ch);
  for(const ch of ['chat:send','agent:start','agent:scan','agent:fill','capture:analyze']) assert.equal(mode.requiresAssisted(ch,[]),true,ch);
  const main=fs.readFileSync(path.join(__dirname,'../../src/main/main.js'),'utf8');
  const off=main.slice(main.indexOf('function onAiOff()'), main.indexOf('// ---------------- human-verification pause'));
  assert.doesNotMatch(off,/slotMon\.stop/);
  assert.match(main,/busyTab: .*slotMon\?\.watching/);
  const preload=fs.readFileSync(path.join(__dirname,'../../src/preload/ui-preload.js'),'utf8');
  for(const route of ['slots:tabs','slots:open','slots:focus','slots:read']) { assert.ok(preload.includes(route)); assert.ok(main.includes("handle('"+route+"'")); }
});
test('explicit tab choice, manual local read, and invalid selection preserve the existing watcher', async () => {
  const x=fakeMonitor({probe:async()=>({title:'Application details'}),slotScan:async()=>({calendars:[],readable:true})});
  assert.equal(x.mon.start({tabId:1}).ok,true); await flush();
  assert.equal(x.mon.status().stage,'application');
  assert.equal(x.mon.start({tabId:99}).ok,false);
  assert.equal(x.mon.watching(1),true);
  const r=await x.mon.readNow(); assert.equal(r.ok,true); assert.equal(r.status.checks,2); assert.equal(x.reloads(),0);
  x.mon.stop(); assert.equal((await x.mon.readNow()).ok,false);
});
test('same-URL navigation invalidates a pending old calendar response', async () => {
  let release;
  const x=fakeMonitor({probe:async()=>({}),slotScan:()=>new Promise(r=>{release=r;})});
  x.mon.start(); await flush();
  x.wc.emit('did-start-navigation',{url:'https://www.usvisascheduling.com/calendar',isMainFrame:true});
  release({calendars:[calendar('Delhi','interview','2027-02-28')],readable:true});
  await flush();
  assert.equal(x.mon.status().lastResult,'loading');
  assert.equal(x.events.filter(e=>e.ch==='slots:found').length,0);
  x.mon.stop();
});
test('watcher closes immediately on external navigation or browser crash', async () => {
  const make=()=>fakeMonitor({probe:async()=>({}),slotScan:async()=>({calendars:[],readable:true})});
  const a=make(); a.mon.start(); await flush();
  a.wc.emit('did-start-navigation',{url:'https://example.org',isMainFrame:true});
  assert.equal(a.mon.status().stopKind,'left_site'); assert.equal(a.wc.listenerCount('did-start-navigation'),0);
  const b=make(); b.mon.start(); await flush(); b.destroy(); assert.equal(b.mon.status().stopKind,'tab_closed');
  const d=make(); d.mon.start(); await flush(); d.pause(); await d.mon.readNow(); assert.equal(d.mon.status().stopKind,'paused');
});
test('missing top-frame probe is unreadable and does not trigger calendar scan', async () => {
  let scans=0;
  const x=fakeMonitor({probe:async()=>({readable:false}),slotScan:async()=>{scans++; return {calendars:[]};}});
  x.mon.start(); await flush(); assert.equal(x.mon.status().lastResult,'unreadable'); assert.equal(scans,0); x.mon.stop();
});

test('security/availability classification handles title-only blocks, HTTP status, expiry and outages', () => {
  const cases = [
    [{hasCaptcha:true},'challenge'], [{text:'Access limitation'},'challenge'],
    [{text:'Your account has been blocked'},'challenge'], [{text:'Too many login attempts'},'challenge'],
    [{title:'Access Denied'},'challenge'], [{title:'403 Forbidden'},'challenge'], [{title:'429'},'challenge'],
    [{text:'Your account has been temporarily suspended'},'challenge'], [{title:'Request blocked'},'challenge'],
    [{httpStatus:403},'challenge'], [{httpStatus:429},'challenge'], [{httpStatus:451},'challenge'],
    [{httpStatus:401},'logged_out'], [{text:'Your session has timed out'},'logged_out'],
    [{title:'Sign-in required',text:'Please sign in again'},'logged_out'],
    [{title:'503 Service Unavailable'},'error'], [{title:'504 Gateway Timeout'},'error'], [{httpStatus:500},'error'],
    [{text:'There are no available appointments'},'ok'], [{title:'Interview calendar',httpStatus:200},'ok']
  ];
  for (const [probe,expected] of cases) assert.equal(slots.classify(probe).state,expected,JSON.stringify(probe));
});
test('HTTP denial and expiry stop before any calendar or page probe, even with stale dates', async () => {
  for (const [http, expected] of [[403,'challenge'],[429,'challenge'],[401,'logged_out']]) {
    let calls=0;
    const x=fakeMonitor({probe:async()=>{calls++;return {};},slotScan:async()=>{calls++;return {readable:true,calendars:[calendar('Delhi','interview','2027-02-28')]};}});
    x.setStatus(http);
    x.mon.start(); await flush();
    assert.equal(x.mon.status().stopKind,expected);
    assert.equal(calls,0);
    assert.equal(x.events.filter(e=>e.ch==='slots:found').length,0);
  }
});
test('security title beats stale calendar, while contradictory unreadable payload never alerts or records', async()=>{
  const a=fakeMonitor({probe:async()=>({title:'403 Forbidden',readable:true}),slotScan:async()=>({calendars:[calendar('Delhi','interview','2027-02-28')],readable:true})});
  a.mon.start();await flush();assert.equal(a.mon.status().stopKind,'challenge');
  assert.equal(a.events.filter(e=>e.ch==='slots:found').length,0);
  const b=fakeMonitor({probe:async()=>({readable:true}),slotScan:async()=>({calendars:[calendar('Delhi','interview','2027-02-28')],readable:false})});
  b.mon.start();await flush();assert.equal(b.mon.status().lastResult,'unreadable');
  assert.equal(b.mon.status().insights.history.length,0);
  assert.equal(b.events.filter(e=>e.ch==='slots:found').length,0);b.mon.stop();
});
test('bridge requires a successful top-frame read; same-origin child alone cannot yield availability',async()=>{
  const ipcMain=new EventEmitter(); const mod={exports:{}};
  const source=fs.readFileSync(path.join(__dirname,'../../src/main/bridge.js'),'utf8');
  vm.runInNewContext(source,{module:mod,require:p=>p==='electron'?{ipcMain}:{isChallengeUrl:()=>false},setTimeout,clearTimeout,URL});
  const url='https://www.usvisascheduling.com/calendar';
  const frame=(result)=>({url,isDestroyed:()=>false,send(_ch,m){setImmediate(()=>ipcMain.emit('aib:res',{senderFrame:this},{reqId:m.reqId,result:result(m)}));}});
  const top=frame(()=>null);
  const child=frame(m=>m.cmd==='probe'?{url,isTop:true,text:'Interview calendar'}:{url,calendars:[calendar('Delhi','interview','2027-03-01')]});
  top.framesInSubtree=[top,child];
  const wc={mainFrame:top,getURL:()=>url};
  assert.equal((await mod.exports.probe(wc,{sameOriginOnly:true})).readable,false);
  const scan=await mod.exports.slotScan(wc);
  assert.equal(scan.readable,false);assert.equal(scan.calendars.length,0);
});
test('preload source and bundle limit longer warning checks to slot-only probes and reject hidden ancestors',()=>{
  for(const file of ['page-preload.js','page-preload.bundle.js']){
    const source=fs.readFileSync(path.join(__dirname,'../../src/preload',file),'utf8');
    const probe=source.slice(source.indexOf('function probe('),source.indexOf(file.endsWith('.bundle.js')?'var MONTHS':'const MONTHS',source.indexOf('function probe(')));
    const window={};window.top=window;
    const doc={body:{innerText:'x'.repeat(350)+' Access limitation'},title:'Calendar',querySelector:()=>null,querySelectorAll:()=>[]};
    const p=vm.runInNewContext(probe+'\nprobe;', {document:doc,window,location:{href:'fixture'},clean:s=>s.slice(0,300),APP_ID:/AA00[A-Z0-9]{6}/,isVisible:()=>true});
    assert.equal(p().text.length,300);assert.match(p({slotOnly:true}).text,/Access limitation/);
    const candidate=source.slice(source.indexOf('function slotCandidate('),source.indexOf('/** Read visible selectable calendar dates',source.indexOf('function slotCandidate(')));
    const fn=vm.runInNewContext(candidate+'\nslotCandidate;', {getComputedStyle:n=>({opacity:n.opacity}),isVisible:()=>true});
    const parent={opacity:'0',parentElement:null};
    const cell={opacity:'1',parentElement:parent,closest:()=>null,getAttribute:()=>''};
    assert.equal(fn(cell),false);parent.opacity='1';assert.equal(fn(cell),true);
    assert.match(candidate,/aria-hidden/);
  }
});
