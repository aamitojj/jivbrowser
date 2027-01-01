'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { clean,suggestions,createJobApply } = require('../../src/main/jobApply');
test('only exact empty safe text fields are offered',()=>{
  const profile={givenName:'Example',email:'example@example.invalid',country:'Exampleland'};
  const f=(fid,label,extra={})=>({fid,label,kind:'text',value:'',...extra});
  const fields=[f('a','First name *'),f('b','Email',{kind:'email'}),f('c','Country of citizenship'),f('d','Email',{name:'otp'}),f('e','First name',{value:'Already entered'}),f('f','Email',{kind:'password'}),f('g','Country of residence',{kind:'select'}),f('h','Require sponsorship?'),f('i','Full name',{readOnly:true})];
  assert.deepEqual(suggestions(fields,profile).map(x=>x.fid),['a','b']);
});
test('tracker rejects invalid URLs and defaults claims to unknown',()=>{
 const v=clean({profile:{givenName:'Example',password:'secret'},jobs:[{role:'Care assistant',url:'javascript:alert(1)',status:'Fake',sponsorship:'Yes'},{role:'RN',url:'https://example.invalid/jobs'},{role:'Other',url:'https://user:pw@example.invalid/jobs'}]});
 assert.equal(v.profile.password,undefined);assert.equal(v.jobs[0].url,'');assert.equal(v.jobs[0].status,'Saved');assert.equal(v.jobs[0].sponsorship,'Unknown');assert.equal(v.jobs[1].url,'https://example.invalid/jobs');assert.equal(v.jobs[2].url,'');
});
test('vault refuses private, locked and insecure sessions',()=>{
 let written;const store={locked:false,encryptionMode:'os',readSecretJson:()=>written,writeSecretJson:(_,v)=>written=v};
 const svc=createJobApply({store});svc.save({profile:{givenName:'Example'}});assert.equal(svc.get().profile.givenName,'Example');
 assert.throws(()=>createJobApply({store,incognito:true}).get(),/private/);
 store.locked=true;assert.throws(()=>svc.save({}),/Unlock/);store.locked=false;store.encryptionMode='fallback';assert.throws(()=>svc.get(),/encryption/);
 store.encryptionMode='os';store.safe={getSelectedStorageBackend:()=> 'basic_text'};assert.throws(()=>svc.get(),/encryption/);
});
