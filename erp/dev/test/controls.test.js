'use strict';

// Tests for finance controls: ledger checks, budgets and budget vs actual, the audit trail,
// journal approval, and the month-end close (checklist, automatic checks, finishing and locking).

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

let admin; let manager; let staff; let today; let acc; let cust; let inv;
const id = code => acc[code].id;
const monthStart = n => { const d = new Date(today.slice(0, 8) + '01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
const check = (res, key) => res.checks.find(c => c.key === key);

before(async () => {
  db = await startLocalDb({ port: 54366 });
  server = http.createServer(createStandIn({ pool: db.pool }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await member('Aisha Admin', 'admin@example.com', 'admin');
  manager = await member('Maya Manager', 'maya@example.com', 'manager');
  staff = await member('Sami', 'sami@example.com', 'staff');
  today = (await ok(manager, 'get_finance_settings')).today;
  acc = Object.fromEntries((await ok(manager, 'list_accounts', {})).map(a => [a.code, a]));
  await ok(admin, 'save_company_settings', { p_data: { legal_name: 'Lowcaps', trn: '100111222333444' } });
  cust = await ok(staff, 'save_customer', { p_id: null, p_data: { name: 'Gulf Traders LLC' } });
  inv = await ok(manager, 'save_invoice', { p_id: null, p_data: { kind: 'tax', customer_id: cust, issue_date: today,
    lines: [{ description: 'Clearance', quantity: 1, unit_price: 1000, vat_code: 'standard' }] } });
  await ok(manager, 'mark_invoice_sent', { p_id: inv, p_to: 'a@b.ae' });
  await ok(manager, 'record_payment', { p_invoice_id: inv, p_data: { amount: 300, method: 'cheque', paid_on: today, reference: 'CHQ1' } });
  const sup = await ok(manager, 'save_supplier', { p_id: null, p_data: { name: 'Port Services' } });
  const bill = await ok(manager, 'save_bill', { p_id: null, p_data: { supplier_id: sup, supplier_ref: 'PS-1', bill_date: today,
    lines: [{ description: 'Handling', account_id: id('5110'), quantity: 1, unit_price: 400, vat_code: 'standard' }] } });
  await ok(manager, 'post_bill', { p_id: bill });
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await db.stop();
});

test('ledger checks: receivables, payables, advances, cheques, VAT, bank, cash; a mismatch is caught', async () => {
  assert.equal((await call(staff, 'ledger_checks')).error.code, '42501');
  let res = await ok(manager, 'ledger_checks');
  for (const k of ['balanced', 'receivables', 'advances', 'payables', 'cheques', 'vat']) assert.equal(check(res, k).status, 'ok', `${k}: ${JSON.stringify(check(res, k))}`);
  assert.deepEqual([Number(check(res, 'receivables').ledger), Number(check(res, 'payables').ledger), Number(check(res, 'cheques').ledger)], [750, 420, 300]);
  assert.equal(check(res, `bank_${id('1100')}`).status, 'warning', 'no statement imported yet');

  // A manual journal to receivables is accounted for; a document out of step with the ledger is caught
  await ok(manager, 'post_manual_journal', { p_data: { entry_date: today, memo: 'Opening debt', lines: [
    { account_id: id('1200'), debit: 50, customer_id: cust }, { account_id: id('3900'), credit: 50 }] } });
  res = await ok(manager, 'ledger_checks');
  assert.equal(check(res, 'receivables').status, 'ok');
  assert.match(check(res, 'receivables').detail, /manual journals AED 50.00/);
  await db.pool.query('update public.invoices set amount_paid = amount_paid + 100 where id = $1', [inv]);
  res = await ok(manager, 'ledger_checks');
  assert.deepEqual([check(res, 'receivables').status, Number(check(res, 'receivables').difference)], ['error', 100]);
  await db.pool.query('update public.invoices set amount_paid = amount_paid - 100 where id = $1', [inv]);
});

test('budgets and budget vs actual, with variance thresholds', async () => {
  const months = v => Array(12).fill(v);
  const year = Number(today.slice(0, 4));
  assert.equal((await call(staff, 'save_budget', { p_year: year, p_rows: [] })).error.code, '42501');
  assert.match((await call(manager, 'save_budget', { p_year: year, p_rows: [{ account_id: id('1100'), months: months(1) }] })).error.message, /income and expense/);
  await ok(manager, 'save_budget', { p_year: year, p_rows: [{ account_id: id('4190'), months: months(2000) }, { account_id: id('5110'), months: months(100) }] });
  const b = await ok(manager, 'get_budget', { p_year: year });
  assert.deepEqual(b.rows.find(r => r.code === '4190').months, months(2000));
  assert.equal(b.rows.find(r => r.code === '6200').months.reduce((x, y) => x + y, 0), 0);

  const v = await ok(manager, 'budget_vs_actual', { p_from: monthStart(0), p_to: today });
  const rev = v.rows.find(r => r.code === '4190');
  assert.deepEqual([Number(rev.actual), Number(rev.budget)], [1000, 2000]);
  const port = v.rows.find(r => r.code === '5110');
  assert.deepEqual([Number(port.actual), Number(port.budget)], [400, 100]);
  assert.deepEqual([v.threshold_pct, Number(v.threshold_amount), v.has_budget], [10, 1000, true]);
  await ok(admin, 'save_company_settings', { p_data: { legal_name: 'Lowcaps', trn: '100111222333444', variance_pct: 25, variance_amount: '250' } });
  const v2 = await ok(manager, 'budget_vs_actual', { p_from: monthStart(0), p_to: today });
  assert.deepEqual([v2.threshold_pct, Number(v2.threshold_amount)], [25, 250]);
});

test('audit trail: who created and changed what; managers only', async () => {
  assert.equal((await call(staff, 'list_audit', {})).error.code, '42501');
  const a = await ok(manager, 'list_audit', { p_entity: 'invoices' });
  assert.ok(a.rows.some(r => r.action === 'insert' && r.user_name === 'Maya Manager' && /^INV-/.test(r.reference)));
  assert.ok(a.rows.some(r => r.action === 'update' && /status: draft → sent/.test(r.changes)));
  assert.ok((await ok(manager, 'list_audit', { p_entity: 'journals' })).rows.some(r => /Opening debt/.test(r.changes || '')));
  assert.ok((await ok(manager, 'list_audit', { p_entity: 'company_settings' })).rows.some(r => /variance_pct: 10 → 25/.test(r.changes)));
  assert.ok(a.entities.includes('payments') && a.entities.includes('bills'));
  // Nobody can write to it through the API, or even read it directly
  const direct = await db.pool.query("select has_table_privilege('authenticated', 'public.audit_log', 'select') as s");
  assert.equal(direct.rows[0].s, false);
});

test('journal approval: a second person approves manual journals when switched on', async () => {
  const entry = { entry_date: today, memo: 'Rent accrual', lines: [{ account_id: id('6200'), debit: 5000 }, { account_id: id('2300'), credit: 5000 }] };
  assert.ok((await ok(manager, 'submit_manual_journal', { p_data: entry })).journal_id, 'off: posted straight away');
  await ok(admin, 'save_company_settings', { p_data: { legal_name: 'Lowcaps', trn: '100111222333444', journal_approval: true } });
  assert.match((await call(manager, 'post_manual_journal', { p_data: entry })).error.message, /second person's approval/);
  assert.deepEqual((await call(manager, 'submit_manual_journal', { p_data: { ...entry, lines: [{ account_id: id('6200'), debit: 10 }, { account_id: id('2300'), credit: 9 }] } })).error.fields.lines,
    'Debits (AED 10.00) and credits (AED 9.00) differ by AED 1.00');
  const draft = (await ok(manager, 'submit_manual_journal', { p_data: entry })).draft_id;
  const pending = await ok(admin, 'list_journal_drafts', {});
  assert.deepEqual([pending.length, pending[0].memo, Number(pending[0].total), pending[0].lines.length], [1, 'Rent accrual', 5000, 2]);
  assert.match((await call(manager, 'decide_journal_draft', { p_id: draft, p_approve: true })).error.message, /Someone else/);
  assert.deepEqual((await call(admin, 'decide_journal_draft', { p_id: draft, p_approve: false })).error.fields, { note: 'Say why it is rejected' });
  const jid = await ok(admin, 'decide_journal_draft', { p_id: draft, p_approve: true });
  const j = (await ok(manager, 'get_journal', { p_id: jid })).journal;
  assert.deepEqual([j.memo, j.created_by_name, j.approved_by === admin.id], ['Rent accrual', 'Maya Manager', true]);
  const d2 = (await ok(manager, 'submit_manual_journal', { p_data: entry })).draft_id;
  await ok(admin, 'decide_journal_draft', { p_id: d2, p_approve: false, p_note: 'Wrong amount' });
  assert.equal((await ok(manager, 'list_journal_drafts', { p_status: 'rejected' }))[0].decision_note, 'Wrong amount');
  const d3 = (await ok(manager, 'submit_manual_journal', { p_data: entry })).draft_id;
  await ok(manager, 'withdraw_journal_draft', { p_id: d3 });
  assert.equal((await ok(manager, 'list_journal_drafts', {})).length, 0);
  await ok(admin, 'save_company_settings', { p_data: { legal_name: 'Lowcaps', trn: '100111222333444', journal_approval: false } });
});

test('month-end close: checklist with automatic checks, owners and blockers; finishing locks the books', async () => {
  const period = monthStart(-1);
  assert.equal((await call(staff, 'open_close', { p_period: period })).error.code, '42501');
  assert.match((await call(manager, 'open_close', { p_period: monthStart(1) })).error.message, /hasn't started/);
  let c = await ok(manager, 'open_close', { p_period: period });
  assert.equal(c.tasks.length, 16);
  assert.deepEqual([...new Set(c.tasks.map(t => t.day))], ['T+1', 'T+2', 'T+3', 'T+4', 'T+5']);
  const byKey = k => c.tasks.find(t => t.check_key === k);
  assert.equal(byKey('trial_balance').check.status, 'ok');
  assert.equal(byKey('recurring_journals').check.status, 'ok');
  assert.equal(byKey('bank').check.status, 'todo', 'no statement imported');
  assert.equal(byKey('locked').check.status, 'todo');
  assert.equal(byKey('vat').check.status, new Date(period).getUTCMonth() % 3 === 2 ? 'todo' : 'not_needed');
  assert.equal((await ok(manager, 'open_close', { p_period: period })).tasks.length, 16, 'opening again keeps the same checklist');

  const t1 = c.tasks[0];
  assert.deepEqual((await call(manager, 'update_close_task', { p_id: t1.id, p_data: { status: 'blocked' } })).error.fields, { blocker: 'Say what is blocking it' });
  await ok(manager, 'update_close_task', { p_id: t1.id, p_data: { status: 'blocked', blocker: 'Waiting for the bank statement', owner_id: staff.id } });
  c = await ok(manager, 'open_close', { p_period: period });
  assert.deepEqual([c.tasks[0].status, c.tasks[0].owner_name, c.tasks[0].blocker], ['blocked', 'Sami', 'Waiting for the bank statement']);

  assert.equal((await call(manager, 'finish_close', { p_period: period })).error.code, '42501', 'administrators finish the close');
  assert.match((await call(admin, 'finish_close', { p_period: period })).error.message, /15 task\(s\) are not complete/);
  for (const t of c.tasks.filter(x => x.check_key !== 'locked')) {
    await ok(manager, 'update_close_task', { p_id: t.id, p_data: { status: t.check && t.check.status === 'not_needed' ? 'not_needed' : 'complete' } });
  }
  await ok(admin, 'finish_close', { p_period: period });
  c = await ok(manager, 'open_close', { p_period: period });
  const end = new Date(Date.parse(monthStart(0) + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  assert.deepEqual([c.period.status, c.books_locked_until, c.period.closed_by_name], ['closed', end, 'Aisha Admin']);
  assert.equal(c.tasks.find(t => t.check_key === 'locked').status, 'complete');
  assert.equal(c.tasks.find(t => t.check_key === 'locked').check.status, 'ok');
  assert.match((await call(manager, 'update_close_task', { p_id: t1.id, p_data: { status: 'in_progress' } })).error.message, /closed/);
  assert.deepEqual(c.history.map(h => [h.period, h.status, h.done, h.total]), [[period, 'closed', 16, 16]]);
  await ok(admin, 'finish_close', { p_period: period, p_reopen: true });
  assert.equal((await ok(manager, 'open_close', { p_period: period })).period.status, 'open');
});
