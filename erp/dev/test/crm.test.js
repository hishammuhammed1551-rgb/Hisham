'use strict';

// Tests for the CRM module: leads, lost reasons, opportunities and the pipeline, quotations with revisions,
// work confirmation (task + proforma), follow-ups, contacts directory, lost business, CRM dashboard and report.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createClient } = require('@supabase/supabase-js');
const { startLocalDb } = require('../local-db');
const { createStandIn } = require('../stand-in');

let db; let server; let base;

async function member(name, email, role) {
  const sb = createClient(base, 'local-dev-anon-key', { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signUp({ email, password: 'long-enough-password', options: { data: { name } } });
  assert.equal(error, null);
  await db.pool.query('update public.profiles set role = $2, active = true, company_id = 1 where id = $1', [data.user.id, role]);
  return { sb, id: data.user.id };
}
async function call(who, fn, args) {
  const { data, error } = await who.sb.rpc(fn, args);
  if (!error) return { data, error: null };
  let fields = {};
  try { fields = JSON.parse(error.details || '{}'); } catch { /* not JSON */ }
  return { data: null, error: { code: error.code, message: error.message, fields } };
}
const ok = async (...a) => {
  const r = await call(...a);
  assert.equal(r.error, null, JSON.stringify(r.error));
  return r.data;
};

let admin; let manager; let sales; let sales2; let emp; let today; let fyStart; let reasons; let clearance;
let leadId; let oppId; let quoteId; let revId;
const plus = n => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const LINES = [{ description: 'Customs clearance, 1 x 40ft', quantity: 1, unit_price: 1500, vat_code: 'standard' },
  { description: 'Duty (paid on your behalf)', quantity: 1, unit_price: 800, vat_code: 'out_of_scope' }];

before(async () => {
  db = await startLocalDb({ port: 54362 });
  server = http.createServer(createStandIn({ pool: db.pool }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await member('Aisha Admin', 'admin@example.com', 'admin');
  manager = await member('Maya Manager', 'maya@example.com', 'manager');
  sales = await member('Sami Sales', 'sami@example.com', 'staff');
  sales2 = await member('Rana Sales', 'rana@example.com', 'staff');
  emp = await member('Ravi Driver', 'ravi@example.com', 'employee');
  today = (await ok(manager, 'get_finance_settings')).today;
  fyStart = `${today.slice(0, 4)}-01-01`;
  await ok(admin, 'save_company_settings', { p_data: { legal_name: 'Lowcaps', trn: '100111222333444', quotation_terms: 'Valid for 30 days. 50% advance.', quotation_valid_days: 15 } });
  reasons = Object.fromEntries((await ok(sales, 'list_lost_reasons')).map(r => [r.name, r.id]));
  clearance = (await ok(sales, 'list_work_types')).find(w => w.name === 'Customs clearance').id;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await db.stop();
});

test('lost reasons: a standard list; managers edit it', async () => {
  assert.ok(reasons['Price too high'] && reasons['Went with a competitor']);
  assert.equal((await call(sales, 'save_lost_reason', { p_id: null, p_name: 'Credit terms' })).error.code, '42501');
  await ok(manager, 'save_lost_reason', { p_id: null, p_name: 'Credit terms' });
  assert.deepEqual((await call(manager, 'save_lost_reason', { p_id: null, p_name: 'credit terms' })).error.fields, { name: 'That reason is already in the list' });
});

test('leads: quick capture with contact, opportunity and first follow-up; HR-only employees have no access', async () => {
  assert.equal((await call(emp, 'create_lead', { p_data: { name: 'X' } })).error.code, '42501');
  assert.deepEqual((await call(sales, 'create_lead', { p_data: { name: 'Al Noor Trading', email: 'nope' } })).error.fields, { email: 'Invalid email address' });
  leadId = await ok(sales, 'create_lead', { p_data: { name: 'Al Noor Trading', contact_name: 'Omar Khalid', job_title: 'Logistics manager',
    email: 'omar@alnoor.ae', phone: '+971 50 123 4567', source: 'Website', services: 'Customs clearance',
    opportunity_title: 'Monthly clearance of 40ft containers', work_type_id: clearance, estimated_value: 18000, follow_up_on: plus(-1) } });
  const leads = await ok(sales, 'list_leads', {});
  const l = leads.rows.find(x => x.id === leadId);
  assert.deepEqual([l.contact_name, l.owner_name, Number(l.open_opportunities), Number(l.pipeline_value), l.next_follow_up], ['Omar Khalid', 'Sami Sales', 1, 18000, plus(-1)]);
  assert.deepEqual(leads.sources, ['Website']);
  assert.equal((await ok(sales, 'list_leads', { p_owner: 'me' })).rows.length, 1);
  assert.equal((await ok(sales2, 'list_leads', { p_owner: 'me' })).rows.length, 0);
  oppId = (await ok(sales, 'customer_sales', { p_customer: leadId })).opportunities[0].id;
});

test('opportunities: stages, lost needs a reason, history logged', async () => {
  const o2 = await ok(sales2, 'save_opportunity', { p_id: null, p_data: { customer_id: leadId, title: 'Air freight from Shanghai', estimated_value: 6000 } });
  await ok(sales2, 'set_opportunity_stage', { p_id: o2, p_stage: 'contacted' });
  assert.deepEqual((await call(sales2, 'set_opportunity_stage', { p_id: o2, p_stage: 'lost' })).error.fields, { reason_id: 'Pick a reason' });
  await ok(sales2, 'set_opportunity_stage', { p_id: o2, p_stage: 'lost', p_reason: reasons['Price too high'], p_note: 'Quoted 20% higher' });
  const g = (await ok(sales, 'get_opportunity', { p_id: o2 })).opportunity;
  assert.deepEqual([g.stage, g.probability, g.lost_reason, g.lost_note], ['lost', 0, 'Price too high', 'Quoted 20% higher']);
  assert.ok(g.activities.some(a => /Contacted → Lost \(Price too high - Quoted 20% higher\)/.test(a.body)));
  assert.deepEqual((await ok(sales, 'list_opportunities', { p_stage: 'open' })).rows.map(r => r.id), [oppId]);
  assert.equal((await call(sales, 'delete_opportunity', { p_id: o2 })).error.code, '42501', 'only managers delete');
});

test('quotations: numbering, default validity and terms, send moves the pipeline, revisions supersede, sent ones are locked', async () => {
  assert.deepEqual((await call(sales, 'save_quotation', { p_id: null, p_data: { customer_id: leadId, issue_date: today, subject: 'X', lines: [] } })).error.fields,
    { lines: 'Add at least one line' });
  quoteId = await ok(sales, 'save_quotation', { p_id: null, p_data: { customer_id: leadId, opportunity_id: oppId, issue_date: today,
    subject: 'Customs clearance of 40ft containers', attention: 'Omar Khalid', lines: LINES } });
  let q = (await ok(sales, 'get_quotation', { p_id: quoteId })).quotation;
  assert.match(q.number, /^QUO-\d{4}-0001$/);
  assert.deepEqual([q.status, q.valid_until, q.terms, Number(q.subtotal), Number(q.vat_total), Number(q.total)],
    ['draft', plus(15), 'Valid for 30 days. 50% advance.', 2300, 75, 2375]);
  await ok(sales, 'mark_quotation_sent', { p_id: quoteId, p_to: 'omar@alnoor.ae' });
  let o = (await ok(sales, 'get_opportunity', { p_id: oppId })).opportunity;
  assert.deepEqual([o.stage, o.probability], ['quotation', 50]);
  assert.match((await call(sales, 'save_quotation', { p_id: quoteId, p_data: { customer_id: leadId, issue_date: today, subject: 'X', lines: LINES } })).error.message, /Make a revision/);

  // Fee negotiation: a revision with a lower fee
  revId = await ok(sales, 'revise_quotation', { p_id: quoteId });
  assert.match((await call(sales, 'revise_quotation', { p_id: quoteId })).error.message, /draft revision already exists/);
  q = (await ok(sales, 'get_quotation', { p_id: revId })).quotation;
  assert.match(q.number, /^QUO-\d{4}-0001-R1$/);
  await ok(sales, 'save_quotation', { p_id: revId, p_data: { customer_id: leadId, opportunity_id: oppId, issue_date: today, valid_until: plus(10),
    subject: q.subject, lines: [{ ...LINES[0], unit_price: 1350 }, LINES[1]] } });
  await ok(sales, 'mark_quotation_sent', { p_id: revId, p_to: 'omar@alnoor.ae' });
  q = (await ok(sales, 'get_quotation', { p_id: revId })).quotation;
  assert.deepEqual(q.revisions.map(r => r.status), ['superseded', 'sent']);
  o = (await ok(sales, 'get_opportunity', { p_id: oppId })).opportunity;
  assert.deepEqual([o.stage, o.probability], ['negotiation', 70]);
  const list = await ok(sales, 'list_quotations', { p_status: 'sent' });
  assert.deepEqual(list.quotations.map(x => x.number), [q.number], 'superseded revisions are left out');
});

test('work confirmation: managers only; creates the task and the proforma, wins the opportunity, the lead becomes a customer', async () => {
  const data = { accepted_on: today, accepted_by: 'Omar Khalid', accept_method: 'lpo', create_task: true, assigned_to: sales.id, due_date: plus(5), create_proforma: true };
  assert.equal((await call(sales, 'confirm_work', { p_id: revId, p_data: data })).error.code, '42501');
  assert.deepEqual((await call(manager, 'confirm_work', { p_id: revId, p_data: data })).error.fields, { accept_reference: 'Enter the LPO number' });
  const r = await ok(manager, 'confirm_work', { p_id: revId, p_data: { ...data, accept_reference: 'LPO-7781' } });
  const task = (await ok(manager, 'get_task', { p_id: r.task_id })).task;
  assert.deepEqual([task.title, task.customer_id, task.work_type_id, task.assigned_to], ['Customs clearance of 40ft containers', leadId, clearance, sales.id]);
  assert.match(task.description, /LPO-7781/);
  const inv = (await ok(manager, 'get_invoice', { p_id: r.proforma_id })).invoice;
  assert.deepEqual([inv.kind, inv.task_id, Number(inv.total), inv.lines.length], ['proforma', r.task_id, 2217.5, 2]);
  const q = (await ok(sales, 'get_quotation', { p_id: revId })).quotation;
  assert.deepEqual([q.status, q.accept_method, q.accept_reference, q.confirmed_by_name, q.proforma_number], ['accepted', 'lpo', 'LPO-7781', 'Maya Manager', inv.number]);
  const o = (await ok(sales, 'get_opportunity', { p_id: oppId })).opportunity;
  assert.deepEqual([o.stage, Number(o.estimated_value), o.task_id], ['won', 2150, r.task_id]);
  const c = (await ok(sales, 'get_customer', { p_id: leadId })).customer;
  assert.equal(c.status, 'active');
  assert.equal((await ok(sales, 'list_leads', {})).rows.length, 0);
  assert.match((await call(manager, 'confirm_work', { p_id: revId, p_data: { ...data, accept_reference: 'x' } })).error.message, /accepted/);
});

test('rejected quotation and lost leads: reasons, reopen, lost business report', async () => {
  const lead2 = await ok(sales2, 'create_lead', { p_data: { name: 'Desert Foods', source: 'Referral', opportunity_title: 'Reefer transport', estimated_value: 4000 } });
  const opp = (await ok(sales2, 'customer_sales', { p_customer: lead2 })).opportunities[0].id;
  const q = await ok(sales2, 'save_quotation', { p_id: null, p_data: { customer_id: lead2, opportunity_id: opp, issue_date: today, subject: 'Reefer trucking',
    lines: [{ description: 'Reefer truck Dubai to Sharjah', quantity: 4, unit_price: 1000, vat_code: 'standard' }] } });
  assert.match((await call(sales2, 'reject_quotation', { p_id: q, p_reason: reasons['Price too high'] })).error.message, /Only a sent quotation/);
  await ok(sales2, 'mark_quotation_sent', { p_id: q, p_to: 'x@desert.ae' });
  await ok(sales2, 'reject_quotation', { p_id: q, p_reason: reasons['Went with a competitor'], p_note: 'Chose ABC Logistics', p_close_opportunity: true });
  assert.equal((await ok(sales2, 'get_opportunity', { p_id: opp })).opportunity.stage, 'lost');

  const lead3 = await ok(sales2, 'create_lead', { p_data: { name: 'Quiet Co', source: 'Website' } });
  assert.match((await call(sales2, 'set_lead_lost', { p_customer: leadId, p_lost: true, p_reason: reasons['Other'] })).error.message, /Only leads/);
  await ok(sales2, 'set_lead_lost', { p_customer: lead3, p_lost: true, p_reason: reasons['No response from customer'], p_note: '3 calls, no answer' });
  assert.ok(!(await ok(sales2, 'list_leads', {})).rows.some(r => r.id === lead3));
  const lost = await ok(sales, 'list_lost', { p_from: fyStart, p_to: today });
  assert.deepEqual(lost.leads.map(l => [l.name, l.reason]), [['Quiet Co', 'No response from customer']]);
  assert.ok(lost.by_reason.some(r => r.reason === 'Went with a competitor' && Number(r.value) === 4000));
  await ok(sales2, 'set_lead_lost', { p_customer: lead3, p_lost: false });
  assert.ok((await ok(sales2, 'list_leads', {})).rows.some(r => r.id === lead3), 'reopened');
});

test('follow-ups: assigned to someone, mine and all, overdue counts; contacts directory', async () => {
  await ok(sales, 'add_activity', { p_customer_id: leadId, p_data: { kind: 'follow_up', body: 'Call Omar about the next shipment', due_at: today, opportunity_id: oppId, assigned_to: sales2.id } });
  const mine2 = await ok(sales2, 'list_follow_ups', { p_when: 'open', p_who: 'mine' });
  assert.deepEqual(mine2.rows.map(r => [r.body, r.assignee_name, r.opportunity_title]), [['Call Omar about the next shipment', 'Rana Sales', 'Monthly clearance of 40ft containers']]);
  const mine = await ok(sales, 'list_follow_ups', { p_when: 'overdue', p_who: 'mine' });
  assert.equal(mine.rows.length, 1, 'the first follow-up from lead capture, due yesterday');
  assert.equal(mine.counts.overdue, 1);
  await ok(sales, 'set_follow_up_done', { p_id: mine.rows[0].id, p_done: true });
  assert.equal((await ok(sales, 'list_follow_ups', { p_when: 'overdue', p_who: 'mine' })).rows.length, 0);
  assert.equal((await ok(sales, 'list_follow_ups', { p_when: 'done', p_who: 'all' })).rows.length, 1);
  assert.equal((await ok(manager, 'list_follow_ups', { p_when: 'today', p_who: 'all' })).rows.length, 1);
  const contacts = await ok(sales, 'list_all_contacts', { p_q: 'logistics' });
  assert.deepEqual(contacts.map(c => [c.name, c.customer_name]), [['Omar Khalid', 'Al Noor Trading']]);
});

test('CRM dashboard and report: pipeline, conversion, salesperson performance, sources, lost reasons', async () => {
  const d = await ok(sales, 'crm_dashboard');
  assert.equal(d.leads_open, 2);
  assert.deepEqual([d.won_year.count, Number(d.won_year.value), d.lost_year], [1, 2150, 2]);
  assert.equal(d.follow_ups.today, 1);
  const r = await ok(sales, 'crm_report', { p_from: fyStart, p_to: today });
  assert.deepEqual([r.funnel.leads, r.funnel.won, r.funnel.lost, r.funnel.quotations, r.funnel.leads_converted], [3, 1, 2, 2, 1]);
  const sami = r.by_person.find(p => p.name === 'Sami Sales');
  assert.deepEqual([sami.leads, sami.won, Number(sami.won_value), sami.quotations], [1, 1, 2150, 1]);
  const rana = r.by_person.find(p => p.name === 'Rana Sales');
  assert.deepEqual([rana.leads, rana.lost], [2, 2]);
  assert.deepEqual(r.by_source.find(s => s.source === 'Website').leads, 2);
  assert.ok(r.lost_reasons.some(x => x.reason === 'Price too high'));
  assert.ok(r.by_service.some(s => s.service === 'Customs clearance' && s.won === 1));
});
