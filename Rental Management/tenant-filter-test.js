#!/usr/bin/env node
/** Unit checks for checkout → Past tenant filter + profile stay pick. */
const fs=require('fs');
const path=require('path');
const vm=require('vm');
const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const cut=script.indexOf("$('#nav').onclick");
let defs=(cut>0?script.slice(0,cut):script).replace(/\blet state=/,'var state=').replace(/\blet resendBusy=/,'var resendBusy=');
const store={};
const el=()=>({classList:{add(){},remove(){},toggle(){},contains:()=>true},textContent:'',innerHTML:'',style:{},disabled:false,value:'',reset(){},elements:{},onclick:null,dataset:{}});
const sandbox={
  console,Intl,JSON,Number,String,Date,Math,Promise,Error,Array,Object,Map,Set,RegExp,
  parseInt,parseFloat,isNaN,isFinite,encodeURIComponent,decodeURIComponent,
  setTimeout,clearTimeout,URLSearchParams:require('url').URLSearchParams,
  AbortController:class{constructor(){this.signal={}}abort(){}},
  localStorage:{getItem:k=>store[k]||null,setItem:(k,v)=>{store[k]=String(v)},removeItem:k=>{delete store[k]}},
  document:{querySelector:el,querySelectorAll:()=>[],getElementById:el},
  window:{__bootTimer:null},fetch:async()=>({ok:true,text:async()=>'[]',json:async()=>[]}),
  alert(){},confirm(){return false},history:{replaceState(){}},location:{hash:'',search:'',pathname:'/',reload(){}},
  FormData:class{constructor(){this._={}}get(k){return this._[k]}entries(){return Object.entries(this._)[Symbol.iterator]()}},
};
sandbox.global=sandbox;sandbox.globalThis=sandbox;sandbox.self=sandbox;
vm.createContext(sandbox);vm.runInContext(defs,sandbox,{timeout:5000});

const assert=(c,m)=>{if(!c)throw new Error(m); console.log('OK',m)};
const d=vm.runInContext('today()',sandbox);
assert(sandbox.tenancyKind({check_out:d,status:'active'})==='historical','checkout today => past');
assert(sandbox.tenancyKind({check_out:'2099-01-01',check_in:'2020-01-01',status:'active'})==='current','future checkout => current');
assert(sandbox.tenancyKind({check_in:'2099-06-01',status:'upcoming',check_out:null})==='upcoming','future checkin => upcoming');

Object.assign(sandbox.state,{
  propertyId:1,
  properties:[{id:1,name:'McGregor'},{id:2,name:'Carindale'}],
  rooms:[{id:1,property_id:1,room_no:1},{id:10,property_id:2,room_no:1}],
  tenancies:[
    {id:1,tenant_id:9,room_id:1,check_in:'2025-01-01',check_out:'2025-06-01',status:'ended'},
    {id:2,tenant_id:9,room_id:1,check_in:'2026-01-01',check_out:null,status:'active'}
  ]
});
assert(sandbox.tenantProfileRow({id:9,name:'Test'}).kind==='current','profile prefers current over past');
assert(sandbox.tenantProfileRow({id:9,name:'Test'}).onProperty===true,'on McGregor property');

sandbox.state.tenancies=[{id:3,tenant_id:9,room_id:1,check_in:'2025-01-01',check_out:d,status:'active'}];
assert(sandbox.tenantProfileRow({id:9,name:'Test'}).kind==='historical','checked-out only => past');

// Cross-property: Carindale tenant must not appear under McGregor profile pick
sandbox.state.tenancies=[
  {id:4,tenant_id:20,room_id:10,check_in:'2026-01-01',check_out:null,status:'active'},
  {id:5,tenant_id:21,room_id:1,check_in:'2026-01-01',check_out:null,status:'active'}
];
sandbox.state.propertyId=1;
assert(sandbox.tenantProfileRow({id:20,name:'CarindaleOnly'}).onProperty===false,'Carindale tenant hidden on McGregor tab');
assert(sandbox.tenantProfileRow({id:21,name:'McGregorOnly'}).onProperty===true,'McGregor tenant shown on McGregor tab');
sandbox.state.propertyId=2;
assert(sandbox.tenantProfileRow({id:20,name:'CarindaleOnly'}).onProperty===true,'Carindale tenant shown on Carindale tab');
assert(sandbox.tenantProfileRow({id:21,name:'McGregorOnly'}).onProperty===false,'McGregor tenant hidden on Carindale tab');
// Same person with stays on both properties — each tab shows that property's stay
sandbox.state.tenancies=[
  {id:6,tenant_id:30,room_id:1,check_in:'2026-02-01',check_out:null,status:'active'},
  {id:7,tenant_id:30,room_id:10,check_in:'2025-01-01',check_out:'2025-03-01',status:'ended'}
];
sandbox.state.propertyId=1;
assert(sandbox.tenantProfileRow({id:30,name:'Both'}).stay.id===6,'McGregor tab uses McGregor stay');
sandbox.state.propertyId=2;
assert(sandbox.tenantProfileRow({id:30,name:'Both'}).stay.id===7,'Carindale tab uses Carindale stay');

assert(html.includes('add-property-tab'),'+ Property tab markup');
assert(html.includes('id="property-dialog"'),'property dialog present');
assert(html.includes('McGregor and Carindale tenants stay on their own property tab')||html.includes('Current = active occupancy today')||html.includes('Historical / Archive is separate for audit')||html.includes('operational tabs are')||html.includes('filter by stay status')||html.includes('Returning tenants with a future stay'),'tenants page scoped copy');
async function checkRenewalRefresh(){
  const S=sandbox.state;
  const original={id:101,tenant_id:30,room_id:10,tenancy_type:'short_term',status:'active',
    check_in:'2020-01-01',check_out:'2020-01-15'};
  const renewal={...original,id:102,check_in:original.check_out,check_out:null,confirmed_until:null};
  const bond={id:901,tenancy_id:101,bond_type:'rental_bond',received:true,amount:80};
  const tables={rooms:S.rooms,tenants:[{id:30,name:'Test Guest'}],tenancies:[original,renewal],bonds:[bond],
    rent_payments:[{id:1,tenancy_id:102,status:'paid'}],payment_actions:[],booking_financial_events:[]};
  Object.assign(S,{propertyId:2,tenantFilter:'current',bondFilter:'current',tenantSearch:'guest',
    tenants:tables.tenants,tenancies:[original],bonds:[],page:'overview'});
  const nodes=new Map();
  sandbox.document.querySelector=k=>{
    if(!nodes.has(k))nodes.set(k,el());
    return nodes.get(k);
  };
  const tenantTab={dataset:{tfilter:'past'}},bondTab={dataset:{bfilter:'past'}},propertyTab={dataset:{prop:'1'}};
  const unrelated={dataset:{tenantSearch:'something else'},style:{}};
  const selectors={'[data-tfilter]':[tenantTab],'[data-bfilter]':[bondTab],
    '#property-tabs [data-prop]':[propertyTab],'#content table tbody tr[data-tenant-search]':[unrelated]};
  sandbox.document.querySelectorAll=k=>selectors[k]||[];
  const content=sandbox.document.querySelector('#content');
  const calls=[];
  let fail=false,pending=null;
  sandbox.api=async(table,q,opts)=>{
    calls.push({table,opts});
    if(table==='tenancies'&&pending)return pending;
    if(table==='bonds'&&fail)throw Error('Offline');
    return tables[table].map(t=>({...t}));
  };
  await sandbox.setPage('tenants');
  assert(content.innerHTML.includes('Test Guest')&&content.innerHTML.includes('Past (0)'),'entering Tenants refreshes a missing renewal');
  assert(content.innerHTML.includes('Bond recorded on stay #101'),'profile shows origin of held bond');
  assert(sandbox.tenancyDeleteBlockers(102).includes('recorded rental payments'),'fresh tenancy includes its payment history');
  assert(unrelated.style.display==='none','refresh reapplies existing tenant search');
  tables.tenancies=[original];
  await tenantTab.onclick();
  assert(content.innerHTML.includes('Past (1)')&&content.innerHTML.includes('Test Guest'),'Past rechecks ended stay');
  tables.tenancies=[original,renewal];
  tenantTab.dataset.tfilter='current';
  await tenantTab.onclick();
  assert(content.innerHTML.includes('Current (1)')&&content.innerHTML.includes('Test Guest'),'Current rechecks external extension');
  let finish;
  pending=new Promise(resolve=>{finish=resolve});
  const late=tenantTab.onclick();
  pending=null;
  await sandbox.setPage('bonds');
  finish([original]);
  await late;
  assert(content.innerHTML.includes('data-bond-kind="current"')&&S.tenancies.length===2,'late Tenants response cannot replace the bond register');
  tables.bonds=[{...bond,refunded:true,refund_amount:80}];
  await bondTab.onclick();
  assert(content.innerHTML.includes('data-bond-kind="past"'),'closed bond returns to original past stay after a refresh');
  tables.tenancies=[original];
  fail=true;
  await sandbox.setPage('tenants');
  assert(content.innerHTML.includes('retry-stays')&&S.tenancies.length===2,'partial read does not replace prior snapshot or render stale profiles');
  fail=false;
  await sandbox.document.querySelector('#retry-stays').onclick();
  assert(content.innerHTML.includes('Past (1)')&&!content.innerHTML.includes('retry-stays'),'retry loads latest stays');
  sandbox.renderChrome();
  tables.tenancies=[{...renewal,room_id:1}];
  await propertyTab.onclick();
  assert(S.propertyId===1&&content.innerHTML.includes('McGregor')&&content.innerHTML.includes('Test Guest')&&!S.tenantSearch,'property switch re-reads occupancy and resets search');
  assert(calls.length>0&&calls.every(({table,opts})=>tables[table]&&opts.method==='GET'&&opts.cache==='no-store'),'view switches use only fresh GETs without payment reconciliation');
}
checkRenewalRefresh().then(()=>console.log('tenant-filter-test passed')).catch(e=>{console.error(e);process.exitCode=1});
