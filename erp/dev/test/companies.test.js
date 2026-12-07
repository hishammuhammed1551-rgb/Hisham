'use strict';

// Tests for companies (multi-company ERP): signing up and setting up a company with its starting data, invitations
// and the user limit, companies kept apart (no reading or changing another company's data, own numbering),
// read-only after the trial, suspension, and the platform owner's panel.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createClient } = require('@supabase/supabase-js');
const { startLocalDb } = require('../local-db');
const { createStandIn } = require('../stand-in');

let db; let server; let base;

async function signUp(name, email, mobile) {
  const sb = createClient(base, 'local-dev-anon-key', { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signUp({ email, password: 'long-enough-password', options: { data: { name, mobile } } });
  assert.equal(error, null);
  return { sb, id: data.user.id, email };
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

let lowcaps; let amal; let companyA; let lowcapsCustomer; let year;
const COMPANY = { name: 'Amal Trading', legal_name: 'Amal General Trading LLC', industry: 'Trading', emirate: 'Dubai', city: 'Deira',
  address: 'Office 12, Al Rigga Road', phone: '+971 4 123 4567', email: 'info@amaltrading.ae', max_users: 2 };

before(async () => {
  db = await startLocalDb({ port: 54364 });
  server = http.createServer(createStandIn({ pool: db.pool }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  // Lowcaps (company 1): its administrator is the platform owner.
  lowcaps = await signUp('Hisham M', 'hisham@lowcaps.ae', '+971 50 000 0001');
  await db.pool.query("update public.profiles set role = 'admin', active = true, company_id = 1, platform_admin = true where id = $1", [lowcaps.id]);
  await ok(lowcaps, 'save_company_settings', { p_data: { legal_name: 'Lowcaps Logistics LLC', trn: '100111222333444' } });
  lowcapsCustomer = await ok(lowcaps, 'save_customer', { p_id: null, p_data: { name: 'Lowcaps Secret Client', email: 'secret@client.ae' } });
  const inv = await ok(lowcaps, 'save_invoice', { p_id: null, p_data: { kind: 'tax', customer_id: lowcapsCustomer, issue_date: '2026-11-01',
    lines: [{ description: 'Clearance', quantity: 1, unit_price: 1000, vat_code: 'standard' }] } });
  await ok(lowcaps, 'mark_invoice_sent', { p_id: inv, p_to: 'secret@client.ae' });
  year = (await ok(lowcaps, 'get_finance_settings')).today.slice(0, 4);
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await db.stop();
});

test('sign up with a mobile number, then set up a company: trial, administrator, starting data', async () => {
  amal = await signUp('Amal Hassan', 'amal@amaltrading.ae', '+971 55 123 4567');
  let me = await ok(amal, 'me');
  assert.deepEqual([me.company_id, me.mobile, me.active], [null, '+971 55 123 4567', false]);
  assert.match((await call(amal, 'list_customers', {})).error.message, /Set up your company first/);

  assert.deepEqual(Object.keys((await call(amal, 'create_company', { p_data: {} })).error.fields).sort(), ['industry', 'max_users', 'name', 'phone']);
  assert.deepEqual((await call(amal, 'create_company', { p_data: { ...COMPANY, vat_registered: true } })).error.fields,
    { trn: 'Enter the TRN of a VAT registered company' });
  assert.deepEqual((await call(amal, 'create_company', { p_data: { ...COMPANY, max_users: 0 } })).error.fields, { max_users: 'Between 1 and 100 users' });
  companyA = await ok(amal, 'create_company', { p_data: COMPANY });
  assert.match((await call(amal, 'create_company', { p_data: COMPANY })).error.message, /already belongs/);

  me = await ok(amal, 'me');
  assert.deepEqual([me.company_id, me.role, me.active, me.company.name, me.company.status, me.company.days_left, me.company.read_only, me.platform_admin],
    [companyA, 'admin', true, 'Amal Trading', 'trial', 30, false, false]);
  const settings = await ok(amal, 'get_company_settings');
  assert.deepEqual([settings.legal_name, settings.phone, settings.email], ['Amal General Trading LLC', '+971 4 123 4567', 'info@amaltrading.ae']);
  assert.match(settings.address, /Al Rigga Road\nDeira, Dubai\nUnited Arab Emirates/);

  const accounts = await ok(amal, 'list_accounts', {});
  const lowcapsAccounts = await ok(lowcaps, 'list_accounts', {});
  assert.equal(accounts.length, lowcapsAccounts.length, 'the standard chart of accounts');
  assert.ok(accounts.find(a => a.code === '1690').system_key === 'accum_depreciation');
  const types = await ok(amal, 'list_work_types');
  assert.deepEqual(types.map(t => t.name).sort(), ['Air freight', 'Customs clearance', 'Documentation', 'Land transport', 'Other', 'Sea freight']);
  assert.ok(types.find(t => t.name === 'Sea freight').revenue_account_id === accounts.find(a => a.code === '4100').id);
  assert.equal((await ok(amal, 'list_departments')).length, 5);
  assert.equal((await ok(amal, 'list_renewal_types')).length, 6);
  assert.equal((await ok(amal, 'list_lost_reasons')).length, 7);
});

test('companies never see or change each other\'s data, and number their documents separately', async () => {
  const list = await ok(amal, 'list_customers', {});
  assert.equal(list.total, 0, 'no Lowcaps customers');
  assert.equal((await call(amal, 'get_customer', { p_id: lowcapsCustomer })).error.code, 'P0002');
  assert.equal((await call(amal, 'save_customer', { p_id: lowcapsCustomer, p_data: { name: 'Hijacked' } })).error.code, 'P0002');
  await call(amal, 'delete_customer', { p_id: lowcapsCustomer });
  assert.equal((await ok(lowcaps, 'get_customer', { p_id: lowcapsCustomer })).customer.name, 'Lowcaps Secret Client', 'untouched');
  assert.equal((await ok(amal, 'list_invoices', {})).total, 0);
  assert.equal((await ok(amal, 'trial_balance', { p_from: `${year}-01-01`, p_to: `${year}-12-31` })).rows.length, 0);
  assert.equal((await ok(amal, 'list_all_contacts', {})).length, 0);
  assert.equal((await ok(amal, 'crm_dashboard')).leads_open, 0);
  assert.deepEqual((await ok(amal, 'list_users')).map(u => u.name), ['Amal Hassan'], 'only their own people');
  assert.equal((await ok(amal, 'company_users')).users.length, 1);

  // Can't give work to someone from another company, or use another company's accounts
  const cust = await ok(amal, 'save_customer', { p_id: null, p_data: { name: 'Dubai Foods' } });
  const task = await call(amal, 'save_task', { p_id: null, p_data: { title: 'Job', customer_id: cust, assigned_to: lowcaps.id } });
  assert.notEqual(task.error, null, 'a Lowcaps user is not someone Amal Trading can assign work to');
  const lowcapsBank = (await ok(lowcaps, 'list_accounts', {})).find(a => a.code === '1100').id;
  assert.notEqual((await call(amal, 'bank_transaction', { p_data: { kind: 'in', entry_date: `${year}-11-01`, account_id: lowcapsBank,
    other_account_id: (await ok(amal, 'list_accounts', {})).find(a => a.code === '3100').id, amount: 100, memo: 'x' } })).error, null);

  // Own numbering: Amal Trading's first tax invoice is INV-...-0001 too
  await ok(amal, 'save_company_settings', { p_data: { legal_name: 'Amal General Trading LLC', trn: '100222333444555' } });
  const inv = await ok(amal, 'save_invoice', { p_id: null, p_data: { kind: 'tax', customer_id: cust, issue_date: `${year}-11-02`,
    lines: [{ description: 'Goods delivery', quantity: 1, unit_price: 500, vat_code: 'standard' }] } });
  assert.equal((await ok(amal, 'get_invoice', { p_id: inv })).invoice.number, `INV-${year}-0001`);
  await ok(amal, 'mark_invoice_sent', { p_id: inv, p_to: 'a@b.ae' });
  assert.equal((await ok(amal, 'list_journals', {})).journals[0].number, `JV-${year}-0001`);
  assert.equal((await call(lowcaps, 'get_invoice', { p_id: inv })).error.code, 'P0002', 'and Lowcaps can\'t see theirs');
  const tbL = await ok(lowcaps, 'trial_balance', { p_from: `${year}-01-01`, p_to: `${year}-12-31` });
  assert.equal(tbL.rows.find(r => r.code === '1200').debit, 1050, 'Lowcaps receivables unchanged');

  // Nothing reaches the tables except through the functions
  const raw = await db.pool.query("select rolbypassrls, rolsuper from pg_roles where rolname = 'erp_api'");
  assert.deepEqual(raw.rows[0], { rolbypassrls: false, rolsuper: false });
  const can = await db.pool.query("select has_schema_privilege('erp_api', 'public', 'create') as pub, has_schema_privilege('erp_api', 'private', 'create') as priv");
  assert.deepEqual(can.rows[0], { pub: false, priv: false }, 'the API role cannot create anything');
  const owners = await db.pool.query(`select count(*) filter (where pg_get_userbyid(p.proowner) <> 'erp_api') as other, count(*) as all
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('list_customers', 'save_invoice', 'trial_balance')`);
  assert.equal(Number(owners.rows[0].other), 0, 'API functions run as erp_api');
});

test('invitations: invited people join on sign-up with their role; the user limit; another company\'s email', async () => {
  assert.equal(await ok(amal, 'invite_user', { p_email: 'omar@amaltrading.ae', p_role: 'manager', p_name: 'Omar' }), 'invited');
  assert.match((await call(amal, 'invite_user', { p_email: 'third@amaltrading.ae', p_role: 'staff' })).error.message, /All 2 users of your plan are in use/);
  const cu = await ok(amal, 'company_users');
  assert.deepEqual([cu.used, cu.invitations.map(i => i.email)], [2, ['omar@amaltrading.ae']]);

  const omar = await signUp('Omar Saeed', 'Omar@amaltrading.ae', '+971 50 222 3333');
  const me = await ok(omar, 'me');
  assert.deepEqual([me.company_id, me.role, me.active, me.name], [companyA, 'manager', true, 'Omar Saeed']);
  assert.equal((await ok(amal, 'company_users')).invitations.length, 0);
  assert.equal((await ok(omar, 'list_customers', {})).total, 1, 'sees Amal Trading\'s customers');

  await ok(amal, 'admin_update_user', { p_id: omar.id, p_name: 'Omar Saeed', p_role: 'manager', p_active: false });
  const inv2 = await ok(amal, 'invite_user', { p_email: 'sara@amaltrading.ae', p_role: 'staff' });
  assert.equal(inv2, 'invited');
  assert.match((await call(amal, 'admin_update_user', { p_id: omar.id, p_name: 'Omar Saeed', p_role: 'manager', p_active: true })).error.message, /users of your plan/);
  await ok(amal, 'cancel_invitation', { p_id: (await ok(amal, 'company_users')).invitations[0].id });
  await ok(amal, 'admin_update_user', { p_id: omar.id, p_name: 'Omar Saeed', p_role: 'manager', p_active: true });

  assert.deepEqual((await call(lowcaps, 'invite_user', { p_email: 'amal@amaltrading.ae', p_role: 'staff' })).error.fields,
    { email: 'This email is already used by another company' });
  assert.equal((await call(amal, 'admin_update_user', { p_id: lowcaps.id, p_name: 'X', p_role: 'staff', p_active: false })).error.code, 'P0002',
    'can\'t touch another company\'s user');
});

test('after the trial: read-only; suspended: no access; the platform owner extends or activates', async () => {
  await db.pool.query("update public.companies set trial_ends_at = now() - interval '1 day' where id = $1", [companyA]);
  const me = await ok(amal, 'me');
  assert.equal(me.company.read_only, true);
  assert.equal((await ok(amal, 'list_customers', {})).total, 1, 'can still see their data');
  assert.match((await call(amal, 'save_customer', { p_id: null, p_data: { name: 'New one' } })).error.message, /free trial ended/);
  assert.match((await call(amal, 'add_activity', { p_customer_id: (await ok(amal, 'list_customers', {})).customers[0].id,
    p_data: { kind: 'note', body: 'x' } })).error.message, /free trial ended/);
  assert.equal((await call(lowcaps, 'save_customer', { p_id: null, p_data: { name: 'Lowcaps still works' } })).error, null);

  assert.equal((await call(amal, 'platform_companies')).error.code, '42501');
  const all = await ok(lowcaps, 'platform_companies');
  const a = all.find(c => c.id === companyA);
  assert.deepEqual([a.name, a.status, a.read_only, a.users, a.owner.mobile, a.invoices], ['Amal Trading', 'trial', true, 2, '+971 55 123 4567', 1]);
  assert.ok(all.some(c => c.id === 1 && c.status === 'active'));

  await ok(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'trial', trial_ends_at: `${Number(year) + 1}-01-31`, max_users: 5 } });
  assert.equal((await call(amal, 'save_customer', { p_id: null, p_data: { name: 'After extension' } })).error, null);
  assert.equal((await ok(amal, 'me')).company.max_users, 5);

  await ok(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'suspended', max_users: 5, notes: 'Not paid' } });
  assert.match((await call(amal, 'list_customers', {})).error.message, /suspended/);
  await ok(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'active', max_users: 5 } });
  assert.equal((await call(amal, 'list_customers', {})).error, null);
  assert.equal((await ok(amal, 'me')).company.days_left, null, 'active: no trial countdown');

  // Modules: all on by default; the platform owner switches them per company
  assert.deepEqual((await ok(amal, 'me')).company.modules, ['crm', 'tasks', 'renewals', 'invoices', 'finance', 'hr']);
  assert.deepEqual((await call(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'active', max_users: 5, modules: ['crm', 'payroll'] } })).error.fields,
    { modules: 'Unknown module' });
  assert.deepEqual((await call(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'active', max_users: 5, modules: [] } })).error.fields,
    { modules: 'Switch on at least one module' });
  await ok(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'active', max_users: 5, modules: ['invoices', 'crm', 'finance'] } });
  assert.deepEqual((await ok(amal, 'me')).company.modules, ['crm', 'finance', 'invoices']);
  assert.deepEqual((await ok(lowcaps, 'platform_companies')).find(c => c.id === companyA).modules, ['crm', 'finance', 'invoices']);
  assert.deepEqual((await ok(lowcaps, 'me')).company.modules, ['crm', 'tasks', 'renewals', 'invoices', 'finance', 'hr'], 'Lowcaps unchanged');
  await ok(lowcaps, 'platform_update_company', { p_id: companyA, p_data: { status: 'active', max_users: 5 } });
  assert.deepEqual((await ok(amal, 'me')).company.modules, ['crm', 'finance', 'invoices'], 'left as they were when not sent');
});

test('backups: a company administrator downloads only their own company; the platform owner downloads everything', async () => {
  const mine = await ok(amal, 'export_company_data');
  assert.deepEqual([mine.format, mine.scope, mine.company.name], ['lowcaps-erp-backup', 'company', 'Amal Trading']);
  assert.equal(Object.keys(mine.tables).length, 49, 'people and every table of company data');
  const names = mine.tables.customers.map(c => c.name);
  assert.ok(names.includes('Dubai Foods') && !names.includes('Lowcaps Secret Client'), 'own customers only');
  assert.ok(mine.tables.invoices.every(i => i.company_id === undefined), 'no internal company ids');
  assert.deepEqual(mine.tables.people.map(p => p.email).sort(), ['amal@amaltrading.ae', 'omar@amaltrading.ae']);
  assert.equal(mine.tables.accounts.length, (await ok(amal, 'list_accounts', {})).length);
  assert.ok(!JSON.stringify(mine).includes('secret@client.ae'), 'nothing of Lowcaps anywhere in it');

  const staffer = await signUp('Sara Staff', 'sara@amaltrading.ae', '+971 50 999 0000');
  await ok(amal, 'invite_user', { p_email: 'sara@amaltrading.ae', p_role: 'staff' });
  assert.equal((await call(staffer, 'export_company_data')).error.code, '42501', 'administrators only');
  assert.equal((await call(amal, 'platform_export_all')).error.code, '42501');
  const all = await ok(lowcaps, 'platform_export_all');
  assert.equal(all.scope, 'all companies');
  assert.deepEqual(all.tables.companies.map(c => c.name).sort(), ['Amal Trading', 'Lowcaps']);
  const custs = all.tables.customers.map(c => c.name);
  assert.ok(custs.includes('Lowcaps Secret Client') && custs.includes('Dubai Foods'));
});
