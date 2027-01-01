'use strict';
const testCase=require('node:test'),assert=require('node:assert/strict');
const path=require('path'),root=path.resolve(__dirname,'../..'),agent=require(path.join(root,'src/shared/agent')),safety=require(path.join(root,'src/shared/safety')),guard=require(path.join(root,'src/shared/guard')),mode=require(path.join(root,'src/shared/aiMode')),widgets=require(path.join(root,'src/shared/widgets')),matcher=require(path.join(root,'src/shared/matcher')),gate=require(path.join(root,'src/main/ipcGate'));
const profile={surname:'EXAMPLE',givenNames:'TEST',passportNumber:'Z1234567',dateOfBirth:'1990-03-14',nationality:'India',fatherSurname:'FATHER',spouseFullName:'SPOUSE EXAMPLE'};
const field=(fid,label,extra={})=>({fid,label,kind:'text',value:'',...extra});const name=field('name','Surname');
const page={url:'https://ceac.state.gov/genniv/',title:'Sample visitor application',headings:''};
const provider={id:'fixture',name:'Fixture provider',type:'openai',baseUrl:'https://fixture.invalid'};
const draft=(fields,reply,opts={})=>agent.planFill({fields,page,profile,provider,shareValues:false,chatImpl:async()=>{if(reply instanceof Error)throw reply;return {text:typeof reply==='string'?reply:JSON.stringify(reply)}},...opts});
function test(label,fn){testCase(label,async()=>assert.ok(await fn()));}
function blocked(f,value='x'){return safety.validatePlan([{fid:f.fid,value}],[f]).ok.length===0;}
test('Normal mode rejects AI autofill',()=>{try{gate.assertChannelAllowed(mode.createAiMode(),'agent:fill',[]);return false}catch(e){return e.code==='AI_MODE_OFF'}});
test('Assisted mode permits explicit autofill',()=>{const m=mode.createAiMode();m.set('assisted',{consent:true});gate.assertChannelAllowed(m,'agent:fill',[]);return true});
test('Basic deterministic surname match',async()=> (await agent.planFill({fields:[name],page,profile})).plan[0].value===profile.surname);
test('Missing applicant detail stays blank',async()=>!(await agent.planFill({fields:[field('p','Passport number')],page,profile:{}})).plan.length);
for(const [label,extra] of [['Password',{kind:'password'}],['OTP',{autocomplete:'one-time-code'}],['Card number',{label:'Payment card number'}],['CAPTCHA',{label:'CAPTCHA'}],['File upload',{kind:'file'}],['Disabled',{disabled:true}],['Read-only',{readOnly:true}]])test(label+' blocked',()=>blocked(field('x',label,extra)));
test('User-only declaration blocked',()=>blocked(field('x','I certify that the information is true and correct',{kind:'checkbox'}),'true'));
test('Unknown field ID rejected',()=>safety.validatePlan([{fid:'missing',value:'test'}],[name]).ok.length===0);
test('Wrong dropdown choice rejected',()=>blocked(field('x','Nationality',{kind:'select',options:[{label:'India',value:'IN'}]}),'ZZ'));
test('Too-long answer rejected before typing',()=>blocked(field('x','Name',{maxLength:4}),'TOOLONG'));
test('Invalid checkbox value rejected',()=>blocked(field('x','Optional newsletter',{kind:'checkbox'}),'maybe'));
test('Disabled option rejected',()=>blocked(field('x','Nationality',{kind:'select',options:[{label:'India',value:'IN',disabled:true}]}),'IN'));
test('Valid date format supported',()=>matcher.valueFor(field('x','Date of birth',{placeholder:'DD/MM/YYYY'}),'dateOfBirth',profile)==='14/03/1990');
test('Invalid date rejected',()=>widgets.parseDate('31/02/2027','DD/MM/YYYY')===null);
test('AI network outage retains deterministic plan',async()=> (await draft([name],new Error('fixture timeout'))).plan.some(x=>x.fid==='name'));
test('Malformed JSON retains deterministic plan',async()=> (await draft([name],'not JSON')).plan.some(x=>x.fid==='name'));
test('Malformed structured reply retains plan',async()=> (await draft([name],{fills:'oops',questions:'bad'})).plan.some(x=>x.fid==='name'));
test('Invalid AI proposal does not erase valid fallback',async()=> (await draft([field('n','Nationality',{kind:'select',options:[{label:'India',value:'IN'}]})],{fills:[{fid:'n',value:'INVALID',confidence:1}]})).plan.some(x=>x.value==='IN'));
test('Missing claimed profile value cannot be invented',async()=> !(await draft([field('p','Passport number')],{fills:[{fid:'p',profileKey:'passportNumber',value:'FAKE999',confidence:1}]},{profile:{}})).plan.length);
test('Password/OTP values never included in AI planning prompt',()=> {const m=agent.buildFillMessages({fields:[field('otp','Verification code',{value:'SYNTHETIC_OTP_SECRET'}),field('pw','Password',{kind:'password',value:'SYNTHETIC_PASS_SECRET'})],page,profile,shareValues:true});return !JSON.stringify(m).includes('SYNTHETIC_')});
test('Sensitive page value hidden in cloud privacy mode',()=>!JSON.stringify(agent.buildFillMessages({fields:[field('p','Passport number',{value:'Z1234567'})],page,profile,shareValues:false})).includes('Z1234567'));
test('Lookalike domain refuses applicant data',()=>guard.check({tool:'fill_fields',args:{items:[{fid:'name',value:profile.surname,profileKey:'surname'}]}},{page:{url:'https://ceac-state-gov.example',fields:[name]},profile,kbData:{},settings:{}}).decision==='block');
test('Unknown site requires consent for applicant data',()=>guard.check({tool:'fill_fields',args:{items:[{fid:'name',value:profile.surname,profileKey:'surname'}]}},{page:{url:'https://unverified.example',fields:[name]},profile,kbData:{},settings:{}}).decision==='approve');
test('Final submit denied',()=>guard.check({tool:'click',args:{bid:'submit'}},{page:{url:page.url,buttons:[{bid:'submit',type:'submit',text:'Sign and Submit'}]},profile,kbData:{},settings:{}}).decision==='block');
test('Continue form submission requires approval',()=>guard.check({tool:'click',args:{bid:'next'}},{page:{url:page.url,buttons:[{bid:'next',type:'submit',text:'Continue'}]},profile,kbData:{},settings:{}}).decision==='approve');
test('Invalid profile date cannot be emitted as text',()=>matcher.valueFor(field('d','Date of birth',{placeholder:'DD/MM/YYYY'}),'dateOfBirth',{dateOfBirth:'2027-02-31'})===null);
test('Disabled matching option is skipped',()=>matcher.matchOption([{label:'India',value:'bad',disabled:true},{label:'India',value:'IN'}],'India').value==='IN');
test('Native date rejects non-ISO data',()=>blocked(field('d','Date',{type:'date'}),'1990/03/14'));
test('Aborted provider request does not resume filling',async()=>{const e=Object.assign(new Error('fixture cancel'),{name:'AbortError'}); await assert.rejects(draft([name],e),{name:'AbortError'});return true;});
const fs=require('node:fs'),vm=require('node:vm');
for (const file of ['page-preload.js','page-preload.bundle.js']) {
  const code=fs.readFileSync(path.join(root,'src/preload',file),'utf8');
  const source=code.slice(code.indexOf('async function fillOne(item)'),code.indexOf('STYLE =',code.indexOf('async function fillOne(item)'))).replace(/(?:const|var)\s*$/,'');
  const batch=code.slice(code.indexOf('async function fill(items)'),code.indexOf('window.addEventListener',code.indexOf('async function fill(items)')));
  function fake(extra={}) {return {isConnected:true,type:'text',tagName:'INPUT',kind:'text',disabled:false,readOnly:false,value:'',matches:()=>false,closest:()=>null,focus(){},scrollIntoView(){},dispatchEvent(){},...extra};}
  function sandbox(elements, fire=()=>{}) {
    const c={idToEl:new Map(elements),kindOf:e=>e.kind,widgetOf:()=>null,isVisible:()=>true,highlight:()=>{},clean:s=>String(s).trim(),nativeSet:(e,v)=>e.value=v,fire,FRAME_TOKEN:'fixture',filling:false,setTimeout:()=>{},sleep:async()=>{},FocusEvent:class{},InputEvent:class{}};
    vm.createContext(c);vm.runInContext(source+'\n'+batch,c);return c;
  }
  test(file+': disabled-after-scan field remains untouched',async()=>{const el=fake({disabled:true});const r=await sandbox([['fixture:f1',el]]).fillOne({fid:'fixture:f1',value:'test'});return !r.ok&&el.value==='';});
  test(file+': rejected dropdown is not reported as filled',async()=>{const el=fake({kind:'select',tagName:'SELECT',options:[{value:'IN',textContent:'India',closest:()=>null}]});const r=await sandbox([['fixture:f1',el]],(e,type)=>{if(type==='change')e.value='';}).fillOne({fid:'fixture:f1',value:'India'});return !r.ok;});
  test(file+': select label is verified against option value',async()=>{const el=fake({kind:'select',tagName:'SELECT',options:[{value:'IN',textContent:'India',closest:()=>null}]});const r=await sandbox([['fixture:f1',el]]).fillOne({fid:'fixture:f1',value:'India'});return r.ok&&el.value==='IN';});
  test(file+': failed field does not abort batch or touch unrelated frames',async()=>{const bad=fake({focus(){throw Error('fixture');}}),good=fake();const r=await sandbox([['fixture:f1',bad],['fixture:f2',good]]).fill([{fid:'fixture:f1',value:'bad'},{fid:'fixture:f2',value:'good'},{fid:'other:f3',value:'other'}]);return r.length===2&&!r[0].ok&&r[1].ok&&good.value==='good';});
}
