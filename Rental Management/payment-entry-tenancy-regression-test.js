#!/usr/bin/env node
// Offline fixtures only. Exercise the app's real refresh, dialog, submit and reconciliation code.
const fs=require('fs'), vm=require('vm'), assert=require('assert/strict'), path=require('path');
const script=fs.readFileSync(path.join(__dirname,'index.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const defs=script.slice(0,script.indexOf("$('#nav').onclick")).replace(/\bconst today=/,'var today=');
const submitCode=script.slice(script.indexOf("$('#payment-form').onsubmit="),script.indexOf("$('#bond-form').onsubmit="));
const alerts=[], writes=[];
let opened=0, checks=0;
const el=()=>({value:'',dataset:{},classList:{add(){},remove(){},toggle(){}},innerHTML:'',textContent:'',style:{}});
const fields='id payment_action_id idempotency_key tenancy_id received_date payment_method currency period_start period_end amount notes'.split(' ');
const fieldsByName=Object.fromEntries(fields.map(k=>[k,el()]));
const f={elements:fieldsByName,reset(){for(const e of Object.values(this.elements))e.value=''}};
const sel=f.elements.tenancy_id;
let options='', selected='';
const hasOption=id=>options.includes('value="'+id+'"');
// A native select cannot retain a value if the corresponding option is absent.
Object.defineProperties(sel,{
  innerHTML:{get:()=>options,set(v){options=v;selected=''}},
  value:{get:()=>selected,set(v){selected=hasOption(v)?String(v):''}}
});
const nodes={'#payment-form':f,'#payment-dialog':{showModal(){opened++},close(){}},
  '#payment-action-context':el(),'#payment-stay-notice':el(),'#payment-error':el(),'#payment-dialog-title':el()};
const box={
  console,Intl,Date,URLSearchParams,AbortController,setTimeout(){},clearTimeout(){},window:{},
  document:{querySelector:s=>nodes[s]||el(),querySelectorAll:()=>[]},location:{hash:'',search:'',pathname:'/'},
  localStorage:{getItem:()=>null},alert:s=>alerts.push(s),fetch(){throw Error('Network disabled')},
  FormData:class{constructor(form){this.form=form} get(name){return this.form.elements[name]?.value||''}}
};
vm.createContext(box);
vm.runInContext(defs+'\n'+submitCode,box);
box.today=()=>'2031-05-10';
box.getSession=()=>({user:{id:'test-user'}});
box.renderChrome=box.render=()=>{};
const S=vm.runInContext('state',box);
const base={id:901,tenant_id:701,room_id:11,check_in:'2031-05-02',check_out:'2031-05-09',
  rent_amount:280,rent_period:'week',tenancy_type:'short_term',status:'active'};
const action={id:801,property_id:1,tenancy_id:901,tenant_id:701,
  action_type:'rent_due',amount:280,status:'overdue',due_date:base.check_in};
const db={
  profiles:[{id:'test-user',role:'manager'}],properties:[{id:1,name:'A'},{id:2,name:'B'}],
  rooms:[{id:11,property_id:1,room_no:3},{id:22,property_id:2,room_no:3}],
  tenants:[{id:701,name:'Past guest'},{id:702,name:'New guest'}],
  tenancies:[base,{...base,id:902,tenant_id:702,check_in:'2031-05-11',check_out:'2031-05-18',status:'upcoming'},
    {...base,id:903,room_id:22},{...base,id:904,status:'completed',notes:'ADMIN_VOID:1'},
    {...base,id:905,status:'cancelled'},{...base,id:907,status:'no_show'}],
  rent_payments:[],payment_actions:[action]
};
box.api=async(table,query,opts)=>{
  const rows=db[table]??=[];
  if(opts.method==='GET')return rows.map(row=>({...row}));
  const values=JSON.parse(opts.body);
  writes.push({table,method:opts.method});
  if(opts.method==='POST'){
    const row={id:4000+writes.length,...values};
    rows.push(row);
    return [{...row}];
  }
  assert.equal(opts.method,'PATCH');
  const target=rows.find(r=>r.id===Number(query.split('eq.')[1]));
  return [{...Object.assign(target,values)}];
};
const submit=()=>f.onsubmit({currentTarget:f,preventDefault(){}});
const check=(label,fn)=>{fn();checks++;console.log('PASS',label)};
async function run(){
  await box.loadAll();
  check('Occupancy options omit an ended stay even if it still owes rent',()=>{
    assert.equal(box.tenancyKind(base),'historical');
    assert.equal(box.actionRemainingAmount(action),280);
    assert(!box.tenancyOptions().includes('value="901"'));
  });
  check('General entry offers arrears and upcoming stays on the selected property',()=>{
    box.openPayment();
    assert.equal(selected,'');
    assert(hasOption(901)&&hasOption(902));
    for(const id of [903,904,905,907])assert(!hasOption(id));
    assert(options.includes('Past guest')&&options.includes('past stay'));
  });
  check('Action selects its own past tenancy, amount and dates even with a stale button ID',()=>{
    box.openPayment(902,801);
    assert.equal(selected,'901');
    assert(!hasOption(902)&&!hasOption(''));
    assert.equal(sel.onchange,null);
    assert.equal(Number(f.elements.amount.value),280);
    assert.equal(f.elements.currency.value,'AUD');
    assert.equal(f.elements.payment_action_id.value,'801');
    assert.equal(f.elements.period_start.value,base.check_in);
    assert.equal(f.elements.period_end.value,base.check_out);
  });
  check('Checkout day remains payable even when the occupancy view is historical',()=>{
    const day=box.today;
    box.today=()=>base.check_out;
    assert.equal(box.tenancyKind(base),'historical');
    box.openPayment(901,801);
    assert.equal(selected,'901');
    assert.equal(Number(f.elements.amount.value),280);
    box.today=day;
  });
  check('An explicit currency applies only to that reminder',()=>{
    const saved=S.paymentActions[0];
    saved.notes='PAYMENT_CURRENCY:CNY';
    box.openPayment(901,801);
    assert.equal(f.elements.currency.value,'CNY');
    delete saved.notes;
    box.openPayment();
    assert.equal(f.elements.currency.value,'AUD');
  });
  check('Invalid, closed, deposit, foreign and mismatched actions cannot record rent',()=>{
    for(const a of [null,{...action,status:'resolved'},{...action,action_type:'deposit'},
        {...action,tenant_id:702},{...action,property_id:2}])assert(box.paymentEntryActionError(a,base));
    assert(box.paymentEntryActionError({...action,tenancy_id:904},S.tenancies[3]));
    assert(box.paymentEntryActionError(action,S.tenancies[1]));
  });
  db.tenancies.push({...base,id:906,tenant_id:702,check_in:'2031-05-10',check_out:'2031-05-17'});
  await box.loadAll();
  check('New tenancy appears on first open after the same loadAll used by Stay saves',()=>{
    box.openPayment();
    assert(hasOption(906));
    sel.value='901';sel.onchange();
    assert.equal(Number(f.elements.amount.value),280);
    sel.value='';sel.onchange();
    assert.equal(f.elements.amount.value,'');
  });
  check('Property switch does not leak the earlier stay or linked action',()=>{
    S.propertyId=2;box.openPayment();
    assert(!hasOption(901)&&hasOption(903));
    const before=opened;
    box.openPayment(901,801);
    assert.equal(opened,before);assert(alerts.length);
    S.propertyId=1;
  });
  box.openPayment(901,801);
  sel.innerHTML='<option value="902"></option>';sel.value='902';
  await submit();
  check('Changing the selected tenancy before submit causes no writes',()=>assert.equal(writes.length,0));
  box.openPayment(901,801);
  f.elements.amount.value='75';
  await submit();
  check('Partial payment is posted against the original stay and reopens with its remainder',()=>{
    assert.equal(db.rent_payments.length,1);
    const p=db.rent_payments[0];
    assert.equal(p.tenancy_id,901);assert.equal(p.amount,75);
    assert.equal(box.parseNoteMarker(p.notes,'ACTION_ID'),'801');
    assert.equal(action.status,'partially_paid');
    box.openPayment(901,801);
    assert.equal(Number(f.elements.amount.value),205);
  });
  check('Retry detection respects the stay and the payment currency',()=>{
    const key=box.parseNoteMarker(db.rent_payments[0].notes,'IDEMPOTENCY_KEY');
    assert(box.findPaymentByIdempotencyKey(key,901,'AUD'));
    assert(!box.findPaymentByIdempotencyKey(key,902,'AUD'));
    assert(!box.findPaymentByIdempotencyKey(key,901,'CNY'));
  });
  await submit();
  check('Settled action cannot reopen or suggest another full historical rent charge',()=>{
    assert.equal(action.status,'resolved');
    const before=opened;box.openPayment(901,801);assert.equal(opened,before);
    box.openPayment(901);
    assert.equal(selected,'901');
    for(const key of ['amount','period_start','period_end'])assert.equal(f.elements[key].value,'');
  });
  check('No recurring period is suggested after checkout',()=>{
    S.tenancies.push({...base,id:908,tenancy_type:'long_term',check_in:'2031-04-01',check_out:'2031-04-08'});
    S.payments.push({id:501,tenancy_id:908,amount:280,period_end:'2031-04-07'});
    box.openPayment(908);
    for(const key of ['amount','period_start','period_end'])assert.equal(f.elements[key].value,'');
  });
  check('Deposits and similar action ID prefixes do not settle rent',()=>{
    const rent={...action,id:54,tenancy_id:908,notes:'',related_payment_id:null};
    S.payments.push({id:502,tenancy_id:908,amount:30,notes:'ACTION_ID:541'},
      {id:503,tenancy_id:908,amount:40,notes:'PAYMENT_TYPE:deposit\nACTION_ID:54'},
      {id:504,tenancy_id:903,amount:50,notes:'ACTION_ID:54'});
    assert.equal(box.actionPaidAmount(rent),0);
    S.payments.push({id:505,tenancy_id:908,amount:60,notes:'ACTION_ID:54'});
    assert.equal(box.actionPaidAmount(rent),60);
  });
  check('Same tenant and dates in different rooms stay distinguishable without creating reminders',()=>{
    const notice=nodes['#payment-stay-notice'];
    S.rooms.push({id:12,property_id:1,room_no:4});
    S.tenants.push({id:703,name:'Another guest'});
    const first={...base,id:911,tenant_id:703,check_in:'2031-03-01',check_out:'2031-03-08'};
    const second={...first,id:912,room_id:12,status:'historical'};
    S.tenancies.push(first,second,{...first,id:913,notes:'ADMIN_VOID:1'},
      {...first,id:914,room_id:22},{...first,id:915,tenant_id:702});
    box.openPayment();
    assert.equal(selected,'');
    assert(hasOption(911)&&hasOption(912)&&options.includes('#911')&&options.includes('#912'));
    assert(!hasOption(913)&&!hasOption(914));
    sel.value='911';sel.onchange();
    assert.match(notice.textContent,/Selected #911.*#912/);
    assert.doesNotMatch(notice.textContent,/#91[345]/);
    sel.value='912';sel.onchange();
    assert.match(notice.textContent,/Selected #912.*#911/);
    assert.equal(f.elements.payment_action_id.value,'');
    assert.equal(f.elements.period_start.value,first.check_in);
    assert.equal(Number(f.elements.amount.value),280);
    sel.value='902';sel.onchange();
    assert.equal(notice.textContent,'');
    first.notes=second.notes='BOOKING_GROUP:split-test';
    box.openPayment(911);
    assert.equal(notice.textContent,'');
  });
  const rolling={...base,id:921,tenant_id:703,check_in:'2031-04-13',check_out:null,
    payment_cycle_weeks:2,rent_period:'week',rent_amount:190};
  S.tenancies.push(rolling);
  S.payments.push({id:520,tenancy_id:921,amount:380,status:'paid',period_start:'2031-04-13',period_end:'2031-04-26'},
    {id:521,tenancy_id:921,amount:380,status:'paid',period_start:'2031-04-27',period_end:'2031-05-10'});
  check('An ongoing weekly short stay remains current and pre-fills the next unpaid cycle',()=>{
    assert.equal(box.tenancyKind(rolling),'current');
    assert.equal(box.rentState(rolling),'paid');
    assert.equal(box.nextRentDue(rolling),'2031-05-11');
    assert(!box.scopedPaymentActions().some(a=>a.tenancy_id===921));
    box.openPayment(921);
    assert.equal(Number(f.elements.amount.value),380);
    assert.equal(f.elements.period_start.value,'2031-05-11');
    assert.equal(f.elements.period_end.value,'2031-05-24');
  });
  check('The next cycle creates a virtual reminder only when due and clears on payment',()=>{
    const day=box.today;
    box.today=()=>'2031-05-11';
    const reminder=box.scopedPaymentActions().find(a=>a.tenancy_id===921);
    assert(reminder?.virtual);
    box.openPayment(921,reminder.id);
    assert.equal(selected,'921');
    assert.equal(Number(f.elements.amount.value),380);
    assert.equal(f.elements.period_start.value,'2031-05-11');
    assert.equal(f.elements.period_end.value,'2031-05-24');
    box.today=()=>'2031-05-12';
    assert(box.displayPaymentActions('overdue').some(a=>a.tenancy_id===921));
    S.payments.push({id:522,tenancy_id:921,amount:380,status:'paid',period_start:'2031-05-11',period_end:'2031-05-24'});
    assert.equal(box.nextRentDue(rolling),'2031-05-25');
    assert(!box.scopedPaymentActions().some(a=>a.tenancy_id===921));
    box.today=day;
  });
  check('Fixed, grouped, total, nightly and overridden short stays keep one-off billing',()=>{
    for(const change of [{check_out:'2031-05-10'},{confirmed_until:'2031-05-24'},
      {rent_period:'total'},{rent_period:'night'},{notes:'RENT_OVERRIDE:390'},
      {notes:'BOOKING_GROUP:group-test'},{payment_cycle_weeks:null},{rent_period:null}]){
      assert.equal(box.isOneOffStay({...rolling,...change}),true);
    }
  });
  const before=writes.length;
  const current=S.tenancies.find(t=>t.id===906);
  const virtual=box.virtualPaymentAction(current);
  box.findActionById=id=>String(id)===virtual.id?virtual:null;
  box.openPayment(906,virtual.id);
  assert.equal(selected,'906');
  f.elements.period_end.value='';
  await submit();
  check('An incomplete covered period does not persist even a virtual action',()=>{
    assert.match(nodes['#payment-error'].textContent,/both Covered Period/);
    assert.equal(writes.length,before);
  });
  f.elements.period_end.value=current.check_out;
  box.ensurePersistedAction=async()=>({tenancy_id:906});
  await submit();
  check('Missing saved action ID stops payment submission',()=>{
    assert.match(nodes['#payment-error'].textContent,/verify the saved/);
    assert.equal(writes.length,before);
  });
  console.log(checks+' checks passed');
}
run().catch(e=>{console.error(e);process.exitCode=1});
