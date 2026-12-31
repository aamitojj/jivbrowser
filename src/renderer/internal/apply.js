'use strict';
(() => {
const api = (ch,args) => window.jivInternal.invoke(ch,args);
const $ = id => document.getElementById(id);
const profileFields = {givenName:'Given name',familyName:'Family name',fullName:'Full name',email:'Email',phone:'Phone',city:'City',region:'State / province',postalCode:'Postal code',country:'Country of residence',linkedIn:'LinkedIn URL'};
const status = ['Saved','Preparing','Applied','Interview','Offer','Rejected','Withdrawn'];
const sponsorship = ['Unknown','Possible','Confirmed by employer','Not offered'];
let data = {profile:{},jobs:[]}, busy = false;
function field(root, label, value, change, options, multiline) {
  const wrap = document.createElement('label'); wrap.className='apply-field'; wrap.append(document.createTextNode(label));
  const input = document.createElement(options?'select':multiline?'textarea':'input');
  if(options) options.forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v;input.append(o);});
  input.value=value || (options?options[0]:''); input.maxLength=multiline?2000:label==='Job URL'?2048:250;
  input.addEventListener('input',()=>change(input.value)); wrap.append(input); root.append(wrap);
}
function render() {
  $('profile').replaceChildren();
  Object.entries(profileFields).forEach(([k,l])=>field($('profile'),l,data.profile[k],v=>data.profile[k]=v));
  $('jobs').replaceChildren();
  data.jobs.forEach((j,i)=>{
    const card=document.createElement('div');card.className='apply-job';const grid=document.createElement('div');grid.className='apply-grid';
    for(const [k,l] of Object.entries({employer:'Employer',role:'Job title',country:'Country',url:'Job URL',status:'Status',sponsorship:'Sponsorship evidence',notes:'Notes'})) field(grid,l,j[k],v=>j[k]=v,k==='status'?status:k==='sponsorship'?sponsorship:null,k==='notes');
    const remove=document.createElement('button');remove.type='button';remove.textContent='Remove job';remove.onclick=()=>{data.jobs.splice(i,1);render();};
    card.append(grid,remove);$('jobs').append(card);
  });
}
async function run(fn) {
  if(busy)return;busy=true;$('save').disabled=$('reload').disabled=$('add').disabled=true;
  try{await fn();}catch(e){$('message').textContent=String(e.message||e);}
  finally{busy=false;$('save').disabled=$('reload').disabled=$('add').disabled=false;}
}
async function load(){data=await api('apply:get');render();$('workspace').hidden=false;$('message').textContent='Private workspace loaded.';}
$('add').onclick=()=>{if(data.jobs.length>=500)return;data.jobs.push({status:'Saved',sponsorship:'Unknown'});render();};
$('save').onclick=()=>run(async()=>{for(const j of data.jobs){if(j.url){let u;try{u=new URL(j.url);}catch{}if(!u||u.protocol!=='https:'||u.username||u.password)throw new Error('Job URLs must be HTTPS without embedded credentials.');}}data=await api('apply:save',data);render();$('message').textContent='Saved on this device.';});
$('reload').onclick=()=>run(load);
run(load);
})();