#!/usr/bin/env node
'use strict';
// Run against the dashboard's own code with a fixed Brisbane date and fictional stays.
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
const friday = '2025-01-03', previous = '2024-12-27', next = '2025-01-10';
app.today = () => friday;
app.localTimeHM = () => '07:00';
const state = vm.runInContext('state', app);
const stay = (id, room_id, rent_amount, extra = {}) => ({
  id, room_id, rent_amount, tenant_id: id, status: 'active', check_in: '2024-12-15',
  rent_period: 'week', ...extra
});
const summary = (day = friday, propertyId = 1) => app.fridayRentSummary(propertyId, day);
let checks = 0;
function check(label, actual, expected) {
  assert.deepEqual(actual, expected, label);
  console.log('PASS', label);
  checks++;
}
const rooms = s => Array.from(s.rooms, r => [r.roomId, r.amount]);
Object.assign(state, {
  propertyId: 1, properties: [{ id: 1, name: 'East' }, { id: 2, name: 'West' }],
  rooms: [4, 2, 1, 3].map(n => ({id: n + 10, room_no: n, property_id: 1}))
    .concat({id: 21, room_no: 1, property_id: 2}),
  tenancies: [
    stay(101, 11, '175.50', {payment_cycle_weeks: 4}),
    stay(102, 12, 245, {payment_cycle_weeks: 2}),
    stay(103, 13, 365, {people_count: 2}),
    stay(104, 14, 190, {status: 'ended', check_out: friday, check_out_time: '12:00'}),
    stay(105, 14, 260, {check_in: friday, check_in_time: '22:30', confirmed_until: next}),
    stay(106, 21, 320, {tenant_id: 101}),
    stay(107, null, 999)
  ],
  payments: [
    {id: 1, tenancy_id: 101, status: 'paid', received_date: previous, amount: 702},
    {id: 2, tenancy_id: 102, status: 'paid', received_date: friday, amount: 490},
    {id: 3, tenancy_id: 103, status: 'paid', received_date: friday, amount: 850, notes: 'PAYMENT_TYPE:deposit'}
  ]
});
const before = JSON.stringify([state.rooms, state.tenancies, state.payments]);
const current = summary();
check('Friday includes the new arrival even before check-in time and excludes the checkout',
  [current.date, current.total], [friday, 1045.50]);
check('room order, cycle independence and one weekly price for two people',
  rooms(current), [[11, 175.50], [12, 245], [13, 365], [14, 260]]);
check('previous Friday across New Year includes the occupant who has since left',
  summary(previous).total, 975.50);
check('confirmed end is exclusive and a vacant room stays visible',
  rooms(summary(next)), [[11, 175.50], [12, 245], [13, 365], [14, 0]]);
check('other property includes only its own room even with the same room number and tenant',
  rooms(summary(friday, 2)), [[21, 320]]);
check('monthly receipts still use cash dates and exclude deposits',
  app.rentalIncomeSummary().month.AUD, 490);
const page = app.incomePage();
check('Income shows Friday rent and removes the cash-based weekly average',
  /Friday/.test(page) && !/Average weekly rent/i.test(page), true);
check('viewing rent leaves all source records and the property selection unchanged',
  [JSON.stringify([state.rooms, state.tenancies, state.payments]), state.propertyId], [before, 1]);
state.payments = [];
check('no payments recorded still shows the same contracted weekly rent', summary().total, current.total);

state.tenancies = [
  stay(111, 11, 600, {status: 'cancelled'}),
  stay(112, 12, 600, {status: 'no_show'}),
  stay(113, 13, 600, {notes: 'ADMIN_VOID:1'}),
  stay(114, 14, 600, {status: 'voided'}),
  stay(115, 14, 330, {status: 'upcoming', check_in: next, check_in_time: '20:00'})
];
check('cancelled, no-show, voided and later bookings add no rent', summary().total, 0);
check('upcoming booking enters its own Friday snapshot', summary(next).total, 330);
state.tenancies = [
  stay(121, 11, 450, {rent_period: 'fortnight'}),
  stay(122, 12, 960, {rent_period: 'four_weeks'}),
  stay(123, 13, 48, {rent_period: 'night'}),
  stay(124, 14, 420, {rent_period: 'total', check_in: '2025-01-01', check_out: '2025-01-11'})
];
check('fortnight, four weeks, nightly and fixed stay prices converted to weekly rent',
  rooms(summary()), [[11, 225], [12, 240], [13, 336], [14, 294]]);
state.tenancies = [
  stay(131, 11, 360, {shared_rent_total: 360}),
  stay(132, 11, 360, {shared_rent_total: 360}),
  stay(133, 12, 205, {notes: 'BOOKING_GROUP:fixture\nSEGMENT_INDEX:1'}),
  stay(134, 13, 215, {tenant_id: 133, notes: 'BOOKING_GROUP:fixture\nSEGMENT_INDEX:2'})
];
check('one shared price counted once, two separately priced rooms on a single booking counted each',
  rooms(summary()), [[11, 360], [12, 205], [13, 215], [14, 0]]);
state.tenancies[2].check_out = next;
state.tenancies[3].check_in = next;
check('a transfer on Friday prices only the destination room for that booking',
  rooms(summary(next)), [[11, 360], [12, 0], [13, 215], [14, 0]]);
state.tenancies = [stay(141, 13, 365, {people_count: 2, payment_cycle_weeks: 4,
  notes: 'CO_OCCUPANT:Guest\nRENT_HISTORY:[{"from":"2024-12-15","until":"2025-01-03","weekly":275,"people":1}]'})];
check('rate history ends just before the effective Friday, with no extra charge for the co-occupant',
  [summary(previous).total, summary().total, summary(next).total], [275, 365, 365]);
const currentStay = state.tenancies[0];
const single = {...currentStay, people_count:1, rent_amount:250};
single.notes = app.withOccupancyNotes('original note',currentStay,single,'','2025-01-08');
state.tenancies = [single];
check('saving a new rate keeps both prior prices and the right occupant names',
  [summary(previous).total, summary().total, summary(next).total,
    summary(previous).rooms[2].names.join(), summary().rooms[2].names.join(), summary(next).rooms[2].names.join()],
  [275,365,250,'Tenant','Tenant & Guest','Tenant']);
check('ordinary notes stay clean and no markers copy to a new room',
  app.withOccupancyNotes(app.displayCleanNotes(single.notes),null,single,''),'original note');
check('one shared room billed once every four weeks',app.expectedRentAmount(currentStay),1460);
state.tenancies = [stay(150,11,235),stay(151,11,235,{tenant_id:150}),stay(152,11,160)];
check('duplicate record dropped and independent room shares combined',summary().total,395);
state.tenancies = [stay(153,11,300,{status:'historical'})];
check('unbounded historical stay does not reappear on previous Fridays',summary(previous).total,0);
state.tenancies = [stay(154,11,215,{people_count:2,notes:'CO_OCCUPANT:<Guest>'}),
  stay(155,21,265),stay(156,12,205,{check_in:next,status:'confirmed'})];
state.payments=[{id:5,tenancy_id:154,status:'paid',received_date:friday,amount:410}];
const nodes=new Map();
const node=k=>{
  if(!nodes.has(k))nodes.set(k,{style:{},dataset:{},classList:{toggle(){},add(){},remove(){}}});
  return nodes.get(k);
};
const buttons=[-7,0,7].map(n=>({dataset:{rentFriday:String(n)},focus(){}}));
const all={dataset:{incomeScope:'all'}};
const controls={'[data-rent-friday]':buttons,'[data-income-scope]':[all]};
app.document={querySelector:node,querySelectorAll:k=>controls[k]||[]};
app.localStorage={getItem:()=>null};
state.page='income';
app.today=()=>'2025-01-01';
app.render();
const contents=()=>node('#content').innerHTML;
check('Wednesday opens the same week’s Friday and escapes occupant names',
  contents().includes('03 Jan 2025') && contents().includes('Tenant &amp; &lt;Guest&gt;'),true);
buttons[2].onclick();
check('next Friday includes a future booking and keeps the receipt report anchored to today',
  [state.rentFriday,contents().includes('A$420'),contents().includes('A$410')], [next,true,false]);
app.today=()=>friday;
buttons[1].onclick();
check('this week resets selection and shows current receipts',
  !state.rentFriday && contents().includes('A$215') && contents().includes('A$410'),true);
buttons[0].onclick();
all.onclick();
check('previous Friday portfolio view sums both properties without changing property or receipts',
  [state.rentFriday,state.propertyId,contents().includes('A$480'),contents().includes('A$410')],[previous,1,true,true]);
console.log(checks + ' Friday rent checks passed');
