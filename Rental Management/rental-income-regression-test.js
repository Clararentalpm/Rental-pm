#!/usr/bin/env node
'use strict';
// Offline fixtures. Exercise the same helpers that render the Rental PM dashboard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const cut = script.indexOf("$('#nav').onclick");
assert(cut > 0);
const app = vm.createContext({
  window: {}, setTimeout() {}, clearTimeout() {},
  fetch() { throw Error('Network disabled'); }
});
vm.runInContext(script.slice(0, cut).replace(/\bconst today=/, 'var today='), app);
app.today = () => '2025-01-02';
const state = vm.runInContext('state', app);
Object.assign(state, {
  propertyId: 1, properties: [{id: 1}, {id: 2}],
  rooms: [{id: 11, property_id: 1}, {id: 21, property_id: 2}],
  tenancies: [
    {id: 101, room_id: 11, tenant_id: 301, status: 'ended', check_out: '2024-12-30'},
    {id: 102, room_id: 11, tenant_id: 302, status: 'active', check_in: '2024-12-30'},
    {id: 201, room_id: 21, tenant_id: 301, status: 'active'},
    {id: 202, room_id: null, tenant_id: 302}
  ],
  bonds: [{id: 1, tenancy_id: 102, received: true, amount: 450}],
  paymentActions: [{id: 2, tenancy_id: 102, status: 'open', amount: 350}]
});
let id = 0, checks = 0;
const paid = (received_date, amount, extra = {}) =>
  ({id: ++id, tenancy_id: 102, status: 'paid', received_date, amount, ...extra});
function check(label, actual, expected) {
  assert.deepEqual(actual, expected, label);
  console.log('PASS', label);
  checks++;
}
const amounts = v => [v.AUD, v.CNY];
const summary = (asOf, propertyId) => app.rentalIncomeSummary(propertyId, asOf);

let s = summary();
check('no rent received', amounts(s.allTime), [0, 0]);
check('no estimate or date range without receipts', [s.firstDate, s.windowStart, s.days, s.annual], [null, null, 0, null]);
state.payments = [
  paid(null, 12.75), paid('2025-01-03', 400),
  paid('2024-01-01', 600, {notes: 'PAYMENT_TYPE:deposit\nPAYMENT_CURRENCY:CNY'}),
  paid('2024-01-02', 200, {notes: 'IDEMPOTENCY_KEY:viewing-deposit-999'}),
  ...['open', 'unpaid', 'void', 'cancelled', 'canceled', 'refunded'].map(status => paid('2025-01-01', 300, {status}))
];
s = summary();
check('only undated paid rent belongs in lifetime', amounts(s.allTime), [12.75, 0]);
check('undated payments are reported separately', amounts(s.undated), [12.75, 0]);
check('no date inference from excluded rows', [s.firstDate, s.days, s.annual, s.receipts.length], [null, 0, null, 0]);
state.payments.push(
  paid('2025-01-02', '10.10', {payment_method: 'WeChat', notes: 'PAYMENT_CURRENCY:AUD'}),
  paid('2025-01-01', '0.20'), paid('2024-12-30', 7),
  paid('2024-12-29', 50, {tenancy_id: 101, status: 'PAID'}),
  paid('2025-01-02', 25, {payment_method: 'WeChat'}),
  paid('2025-01-02', 15, {payment_method: 'EFT', notes: 'memo\nPAYMENT_CURRENCY:CNY'}),
  paid('2024-11-01', 110, {tenancy_id: 201}),
  paid('2025-01-01', 120, {tenancy_id: 202}),
  paid('2025-01-01', 130, {tenancy_id: 999})
);
const before = JSON.stringify(state.payments);
s = summary();
check('past and current stays count once, currencies and cents preserved', amounts(s.allTime), [80.05, 40]);
check('history contains only dated receipts on this property', s.receipts.length, 6);
check('YTD excludes earlier years and undated rent', amounts(s.year), [10.3, 40]);
check('month ends at today', amounts(s.month), [10.3, 40]);
check('Monday week spans New Year and excludes future receipts', amounts(s.week), [17.3, 40]);
check('no estimate from five days', [s.firstDate, s.days, s.annual], ['2024-12-29', 5, null]);
check('same tenant on another property remains separate', amounts(summary(undefined, 2).allTime), [110, 0]);
check('no mutation of source records or selected property', [JSON.stringify(state.payments), state.propertyId], [before, 1]);

state.payments = [paid('2024-02-03', 280), paid(null, 42), paid('2024-02-29', 56, {payment_method: 'WeChat'})];
check('27 days does not qualify', summary('2024-02-29').annual, null);
s = summary('2024-03-01');
check('28-day window includes leap day and days with no receipts', [s.windowStart, s.days], ['2024-02-03', 28]);
check('annualise dated rent only over the same period in both currencies', amounts(s.annual), [3650, 730]);
check('previous month excluded from MTD', amounts(s.month), [0, 0]);

state.payments = [paid('2024-01-01', 100), paid('2024-01-02', 20), paid('2024-12-31', 31.25)];
s = summary('2024-12-31');
check('rolling 365 days in a leap year', [s.firstDate, s.windowStart, s.days], ['2024-01-01', '2024-01-02', 365]);
check('YTD still includes Jan 1', amounts(s.year), [151.25, 0]);
check('365-day window keeps both endpoints', amounts(s.annual), [51.25, 0]);
state.payments[1].amount = 19;
state.payments.pop();
s = summary('2024-12-31');
check('edits and deletes recalculate lifetime and estimate', [s.allTime.AUD, s.annual.AUD], [119, 19]);

// Keep the combined report opt-in. Exercise the real buttons and both page renderers.
const nodes=new Map();
const node=k=>{
  if(!nodes.has(k))nodes.set(k,{style:{},dataset:{},classList:{toggle(){},add(){},remove(){}}});
  return nodes.get(k);
};
const all={dataset:{incomeScope:'all'}},tab={dataset:{prop:'2'}};
const controls={'[data-income-scope]':[all],'#property-tabs [data-prop]':[tab]};
app.document={querySelector:node,querySelectorAll:key=>controls[key]||[]};
app.localStorage={getItem:()=>null};
Object.assign(state,{properties:[{id:1,name:'First'},{id:2,name:'Other & Co'}],
  tenants:[],bonds:[],paymentActions:[],rooms:state.rooms.map(r=>({...r,room_no:1})),
  tenancies:state.tenancies.map(t=>({...t,check_in:'2023-01-01',check_out:'2024-12-29',status:'ended'})),
  payments:[paid('2024-12-06',280),paid(null,17.49),paid('2025-01-02',28),
    paid('2024-11-08',560,{tenancy_id:201}),paid('2025-01-02',14,{tenancy_id:201,payment_method:'WeChat'})]});
const selected=summary(),other=summary(undefined,2);
const combined=app.combinedRentalIncome([selected,other],app.today());
check('sum estimates using each property’s own first rent date',amounts(combined.annual),[7665,91.25]);
check('combined receipts retain their currencies',amounts(combined.allTime),[885.49,14]);
check('incomplete portfolio estimate is withheld',app.combinedRentalIncome([selected,{...other,annual:null}],app.today()).annual,null);
const groups=app.incomeGroups(selected.receipts,'yearly');
check('yearly history excludes the undated amount',Array.from(groups,r=>[r.key,r.total.AUD]),[['2025',28],['2024',280]]);
check('week keys use local calendar dates',app.incomeGroups(selected.receipts,'weekly')[0].key,'2024-12-30');
check('Overview shows the same selected-property summary',app.overviewPage().includes(app.incomeHighlights(selected)),true);
app.renderChrome();
app.setPage('income');
const page=()=>node('#content').innerHTML;
check('default scope keeps the other property out',page().includes('A$325.49')&&!page().includes('Other &amp; Co'),true);
check('undated amount disclosed on the card',page().includes('A$17.49 without a receipt date'),true);
all.onclick();
check('combined report shows property comparison',page().includes('A$885.49')&&page().includes('Other &amp; Co')&&page().includes('CNY 14'),true);
check('combined report never changes the working property',state.propertyId,1);
tab.onclick();
check('changing property clears portfolio view',state.incomeCompare==='property'&&page().includes('Other &amp; Co')&&!page().includes('A$885.49'),true);
state.incomeUnavailable=true;
check('failed loads do not masquerade as zero income',app.incomePage().includes('role="alert"')&&!app.incomePage().includes('income-value'),true);

async function checkPagination(){
  const ledger=Array.from({length:1005},(_,i)=>({id:i*2+1}));
  const realApi=app.api;
  const calls=[];
  app.api=async(table,q,opts)=>{
    calls.push([table,opts.method,opts.cache]);
    const params=new URLSearchParams(q);
    const last=Number((params.get('id')||'gt.0').slice(3));
    return ledger.filter(r=>r.id>last).slice(0,Number(params.get('limit')));
  };
  const result=await app.select('rent_payments','',{allById:true});
  check('full receipt history loads despite row limits and deleted IDs',Array.from(result,r=>r.id),ledger.map(r=>r.id));
  check('all history requests are read-only',calls.length>1&&calls.every(([t,method,cache])=>t==='rent_payments'&&method==='GET'&&cache==='no-store'),true);
  app.api=async()=>ledger.slice(0,500);
  await assert.rejects(app.select('tenancies','',{allById:true}),/did not advance/);
  checks++;
  console.log('PASS a repeated page fails instead of double-counting');
  app.api=realApi;
  app.localStorage.getItem=()=>JSON.stringify({access_token:'offline-fixture'});
  app.AbortController=AbortController;
  const short=ledger.slice(0,657);
  app.fetch=async(url,opts)=>{
    const params=new URL(url).searchParams;
    const last=Number((params.get('id')||'gt.0').slice(3));
    const remaining=short.filter(r=>r.id>last);
    const slice=remaining.slice(0,100);
    assert.equal(opts.method,'GET');
    assert(!('onHeaders' in opts));
    const total=opts.headers.Prefer==='count=exact'?remaining.length:'*';
    return {ok:true,text:async()=>JSON.stringify(slice),headers:{get:()=>`0-${slice.length-1}/${total}`}};
  };
  const capped=await app.select('tenancies','',{allById:true});
  check('server cap lower than the page size still returns every row',Array.from(capped,r=>r.id),short.map(r=>r.id));
}
checkPagination().then(()=>console.log(checks+' rental income checks passed')).catch(e=>{console.error(e);process.exitCode=1});
