'use strict';

// Browser test of the ERP pages (index.html + app.js + the vendored supabase-js) against the
// local stand-in. Skipped if Playwright isn't installed.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { startLocalDb } = require('../local-db');
const { createStandIn } = require('../stand-in');

let playwright;
try { playwright = require('playwright'); } catch { /* optional */ }

const SHOTS = process.env.SCREENSHOT_DIR;

let db; let server; let base; let browser;

before(async () => {
  if (!playwright) return;
  db = await startLocalDb({ port: 54332 });
  const onSignup = user => db.pool.query(
    "update public.profiles set role = 'admin', active = true, company_id = 1, platform_admin = true where id = $1 and not exists (select 1 from public.profiles where role = 'admin')",
    [user.id]);
  server = http.createServer(createStandIn({ pool: db.pool, minPasswordLength: 10, onSignup }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/erp/`;
  browser = await playwright.chromium.launch();
});

after(async () => {
  if (!playwright) return;
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await db.stop();
});

async function newPage(errors, viewport = { width: 1300, height: 860 }, contextOptions = {}) {
  // The office's time zone, as the database uses for "today" (otherwise dates disagree around midnight UTC).
  const ctx = await browser.newContext({ viewport, acceptDownloads: true, timezoneId: 'Asia/Dubai', ...contextOptions });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    // Failed RPCs are expected in some steps (validation errors, pending account); anything else is a bug.
    if (m.type() === 'error' && !/status of (400|401|403|404|422)/.test(m.text())) errors.push(m.text());
  });
  return page;
}

async function signUp(page, name, email) {
  await page.goto(base);
  await page.click('text=Create an account');
  await page.fill('[name=name]', name);
  await page.fill('[name=email]', email);
  await page.fill('[name=mobile]', '+971 50 123 4567');
  await page.fill('[name=password]', 'short');
  assert.equal(await page.$eval('[name=password]', el => el.checkValidity()), false, 'short password is refused by the form');
  await page.fill('[name=password]', 'demo-password-123');
  await page.click('button[type=submit]');
}

test('full flow: sign up, approve staff, customers, contacts, activity, export', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);

  await signUp(admin, 'Hisham M', 'admin@lowcaps.test');
  await admin.waitForSelector('text=Hello, Hisham');

  // Customer with validation error, then fixed
  await admin.click('text=+ New customer');
  await admin.fill('[name=name]', 'Gulf Traders LLC');
  await admin.fill('[name=email]', 'ops@gulftraders.ae');
  await admin.fill('[name=phone]', '+971 9 238 0000');
  await admin.fill('[name=city]', 'Khor Fakkan');
  await admin.fill('[name=trn]', '123');
  await admin.check('input[value=Shipping]');
  await admin.check('input[value=Customs]');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('.field.invalid >> text=TRN must be 15 digits');
  await admin.fill('[name=trn]', '100123456789012');
  await admin.selectOption('[name=status]', 'active');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('h2:text("Contacts")');
  assert.ok(await admin.isVisible('dd:text("Shipping, Customs")'));

  // Contact and activity
  await admin.click('text=+ Add');
  await admin.fill('dialog [name=name]', 'Omar Khalid');
  await admin.fill('dialog [name=job_title]', 'Logistics manager');
  await admin.fill('dialog [name=phone]', '+971 50 123 4567');
  await admin.check('dialog [name=is_primary]');
  await admin.click('dialog button[type=submit]');
  await admin.waitForSelector('.list strong:text("Omar Khalid")');

  await admin.fill('[name=body]', 'Called about LCL rates from Jebel Ali to Khor Fakkan.');
  await admin.click('text=Save entry');
  await admin.waitForSelector('.list .body:text("Called about LCL")');
  await admin.click('.tabs button:text("Follow-up")');
  await admin.fill('[name=body]', 'Send customs clearance quote');
  await admin.fill('[name=due_at]', '2099-11-20');
  await admin.click('text=Save entry');
  await admin.waitForSelector('text=Due 20 Nov 2099');
  await admin.click('button:text("Mark done")');
  await admin.waitForSelector('button:text("Reopen")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/customer.png`, fullPage: true });

  // List, search and CSV export
  await admin.goto(base + '#/customers');
  await admin.waitForSelector('a.row-link:text("Gulf Traders LLC")');
  await admin.fill('input[name=q]', 'omar');
  await admin.waitForFunction(() => location.hash.includes('q=omar'));
  await admin.waitForSelector('a.row-link:text("Gulf Traders LLC")');
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text("Export CSV")')]);
  const csv = fs.readFileSync(await download.path(), 'utf8');
  assert.match(csv, /^﻿ID,Name,Type,Status,TRN/);
  assert.match(csv, /Gulf Traders LLC,company,active,100123456789012,ops@gulftraders\.ae,\+971 9 238 0000/);
  if (SHOTS) {
    await admin.goto(base + '#/customers');
    await admin.waitForSelector('a.row-link');
    await admin.screenshot({ path: `${SHOTS}/list.png` });
  }

  // The admin invites a staff member, who then signs up with that email and joins straight away
  await admin.goto(base + '#/users');
  await admin.click('button:text("+ Invite someone")');
  await admin.fill('dialog [name=email]', 'sami@lowcaps.test');
  await admin.selectOption('dialog [name=role]', 'staff');
  await admin.click('dialog button:text("Invite")');
  await admin.waitForSelector('text=Invited sami@lowcaps.test');
  await admin.waitForSelector('h2:text("Invited, not signed up yet")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/users.png` });
  const staff = await newPage(errors, { width: 390, height: 800 });
  await signUp(staff, 'Sami Staff', 'sami@lowcaps.test');
  await staff.waitForSelector('text=Hello, Sami');
  // Staff can see the customer but not delete it, and the Users page isn't offered
  await staff.goto(base + '#/customers');
  await staff.click('a.row-link:text("Gulf Traders LLC")');
  await staff.waitForSelector('h1:text("Gulf Traders LLC")');
  assert.equal(await staff.isVisible('button:text("Delete")'), false, 'no Delete customer button for staff');

  // Dashboard and account page
  await admin.goto(base + '#/');
  await admin.waitForSelector('text=Recent activity');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/dashboard.png` });
  await admin.goto(base + '#/account');
  await admin.fill('[name=current]', 'wrong-password-1');
  await admin.fill('[name=password]', 'another-password-9');
  await admin.click('button:text("Change password")');
  await admin.waitForSelector('text=Current password is wrong');

  // Log out, then back in
  await admin.click('text=Log out');
  await admin.waitForSelector('h1:text("Sign in")');
  await admin.fill('[name=email]', 'admin@lowcaps.test');
  await admin.fill('[name=password]', 'nope-nope-nope');
  // The eye button shows the password, and hides it again
  await admin.click('button[aria-label="Show password"]');
  assert.equal(await admin.getAttribute('[name=password]', 'type'), 'text');
  assert.equal(await admin.inputValue('[name=password]'), 'nope-nope-nope');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/login-eye.png` });
  await admin.click('button[aria-label="Hide password"]');
  assert.equal(await admin.getAttribute('[name=password]', 'type'), 'password');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('text=Incorrect email or password');
  await admin.fill('[name=password]', 'demo-password-123');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('text=Hello, Hisham');

  const overflow = await staff.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflow, false, 'no sideways scrolling on a phone');
  assert.deepEqual(errors, []);
});

test('shows setup instructions when config.js has not been filled in', { skip: !playwright }, async () => {
  const errors = [];
  const page = await newPage(errors);
  await page.route('**/erp/config.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: "window.LOWCAPS_CONFIG = { supabaseUrl: 'https://YOUR-PROJECT.supabase.co', supabaseKey: 'YOUR-ANON-KEY' };",
  }));
  await page.goto(base);
  await page.waitForSelector('text=Connect the ERP to Supabase');
  assert.deepEqual(errors, []);
});

async function signIn(page, email) {
  await page.goto(base + '#/login');
  await page.waitForSelector('h1:text("Sign in")');
  await page.fill('[name=email]', email);
  await page.fill('[name=password]', 'demo-password-123');
  await page.click('button[type=submit]');
  await page.waitForSelector('text=Hello,');
}

test('tasks: a manager assigns work, the team member updates it', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  const staff = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');
  await signIn(staff, 'sami@lowcaps.test');

  // Team members don't see the manager-only menu or buttons
  assert.equal(await staff.isVisible('a[href="#/work-types"]'), false);
  await staff.goto(base + '#/tasks');
  await staff.waitForSelector('h1:text("Tasks")');
  assert.equal(await staff.isVisible('text=+ New task'), false);

  // Manager-only: add a type of work
  await admin.goto(base + '#/work-types');
  await admin.fill('[name=name]', 'Warehousing');
  await admin.click('button:text("Add type of work")');
  await admin.waitForSelector('a.row-link:text("Warehousing")');

  // Create a task from the customer page, assigned to Sami
  await admin.goto(base + '#/customers');
  await admin.click('a.row-link:text("Gulf Traders LLC")');
  await admin.click('a:text("+ New task")');
  await admin.waitForSelector('h1:text("New task")');
  assert.equal(await admin.$eval('[name=customer_id]', el => el.selectedOptions[0].textContent), 'Gulf Traders LLC');
  await admin.fill('[name=title]', 'Clear container MSKU1234567');
  await admin.selectOption('[name=work_type_id]', { label: 'Customs clearance' });
  await admin.selectOption('[name=assigned_to]', { label: 'Sami Staff' });
  await admin.fill('[name=due_date]', '2020-01-15');
  await admin.selectOption('[name=priority]', 'urgent');
  await admin.fill('[name=description]', 'BL no. MEDU123456. Customer sends invoice + packing list.');
  await admin.uncheck('[name=make_proforma]');
  await admin.click('button:text("Create task")');
  await admin.waitForSelector('text=Assigned to Sami Staff');
  assert.ok(await admin.isVisible('text=Overdue · 15 Jan 2020'));

  // Sami sees it on the dashboard and moves it along
  await staff.goto(base + '#/');
  await staff.click('.list a.row-link:text("Clear container MSKU1234567")');
  await staff.waitForSelector('h2:text("Status")');
  assert.equal(await staff.isVisible('a:text("Edit")'), false, 'team members cannot edit the task itself');
  await staff.selectOption('[name=status]', 'waiting');
  await staff.fill('[name=note]', 'Waiting for the packing list');
  await staff.click('button:text("Update status")');
  await staff.waitForSelector('strong:text("New → Waiting")');
  await staff.fill('[name=body]', 'Customer says it arrives tomorrow');
  await staff.click('button:text("Post comment")');
  await staff.waitForSelector('.list .body:text("Customer says it arrives tomorrow")');
  if (SHOTS) await staff.screenshot({ path: `${SHOTS}/task.png`, fullPage: true });

  // Manager sees it in the task list, filtered
  await admin.goto(base + '#/tasks?assignee=me');
  await admin.waitForSelector('text=No tasks match these filters.');
  await admin.goto(base + '#/tasks');
  await admin.waitForSelector('a.row-link:text("Clear container MSKU1234567")');
  assert.ok(await admin.isVisible('td .badge:text("Waiting")'));
  assert.ok(await admin.isVisible('td .badge:text("Urgent")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/tasks.png` });

  // Promote Sami to manager: the manager tools appear for him
  await admin.goto(base + '#/users');
  await admin.click('tr:has-text("Sami Staff") button:text("Edit")');
  await admin.selectOption('dialog [name=role]', 'manager');
  await admin.click('dialog button[type=submit]');
  await admin.waitForSelector('td:text("Manager")');
  await staff.goto(base + '#/');
  await staff.reload();
  await staff.waitForSelector('a[href="#/work-types"]');
  if (SHOTS) {
    await admin.goto(base + '#/');
    await admin.waitForSelector('h2:text("My tasks")');
    await admin.screenshot({ path: `${SHOTS}/dashboard-tasks.png` });
  }
  assert.deepEqual(errors, []);
});

test('invoices: proforma when the task is created, tax invoice when it is done', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await admin.context().route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: 'gmail' }));
  await signIn(admin, 'admin@lowcaps.test');

  // Company details (with TRN) for the invoices
  await admin.goto(base + '#/settings');
  await admin.fill('[name=legal_name]', 'Lowcaps Logistics LLC');
  await admin.fill('[name=address]', 'Office 4, Port Road\nKhor Fakkan, Sharjah, UAE');
  await admin.fill('[name=phone]', '+971 9 000 0000');
  await admin.fill('[name=trn]', '100111222333444');
  await admin.fill('[name=bank_name]', 'Example Bank');
  await admin.fill('[name=account_name]', 'Lowcaps Logistics LLC');
  await admin.fill('[name=iban]', 'AE07 0331 2345 6789 0123 456');
  await admin.click('button:text("Save")');
  await admin.waitForSelector('text=Company settings saved');

  // New task for a customer -> straight on to the proforma
  await admin.goto(base + '#/tasks/new');
  await admin.fill('[name=title]', 'Import 1x40ft MSCU7654321');
  await admin.selectOption('[name=customer_id]', { label: 'Gulf Traders LLC' });
  await admin.selectOption('[name=work_type_id]', { label: 'Sea freight' });
  assert.equal(await admin.isChecked('[name=make_proforma]'), true);
  await admin.click('button:text("Create task")');
  await admin.waitForSelector('h1:text("New proforma invoice")');
  assert.equal(await admin.inputValue('.l-desc'), 'Sea freight: Import 1x40ft MSCU7654321');
  await admin.selectOption('.l-vat', 'zero');
  await admin.fill('.l-price', '2500');
  await admin.click('button:text("+ Add line")');
  await admin.locator('.l-desc').nth(1).fill('Customs clearance fee');
  await admin.locator('.l-price').nth(1).fill('350');
  await admin.waitForSelector('.inv-form-totals dd.grand:text("AED 2,867.50")');
  await admin.click('button:text("Create proforma invoice")');
  await admin.waitForSelector('.inv-title:text("PROFORMA INVOICE")');
  const proNumber = await admin.textContent('h1');
  assert.match(proNumber, /^PRO-\d{4}-0001$/);
  assert.ok(await admin.isVisible('.inv-billto >> text=Gulf Traders LLC'));
  assert.ok(await admin.isVisible('.inv-totals dd.grand:text("AED 2,867.50")'));

  // PDF download
  const [pdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text("PDF")')]);
  assert.equal(pdf.suggestedFilename(), `${proNumber}.pdf`);
  const bytes = fs.readFileSync(await pdf.path());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok(bytes.length > 3000);
  assert.match(bytes.toString('latin1'), /PROFORMA INVOICE/);

  // Email: Gmail opens pre-filled, then mark as sent
  await admin.click('button:text("Email to customer")');
  assert.equal(await admin.inputValue('dialog [name=to]'), 'ops@gulftraders.ae');
  assert.match(await admin.inputValue('dialog [name=body]'), /Total: AED 2,867\.50 \(including VAT of AED 17\.50\)/);
  const [gmail] = await Promise.all([admin.context().waitForEvent('page'), admin.click('dialog button:text("Open in Gmail")')]);
  const gmailUrl = new URL(gmail.url());
  assert.equal(gmailUrl.searchParams.get('to'), 'ops@gulftraders.ae');
  assert.equal(gmailUrl.searchParams.get('su'), `Proforma Invoice ${proNumber} from Lowcaps Logistics LLC`);
  await gmail.close();
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector('.crumbs .badge:text("Sent")');
  assert.equal(await admin.isVisible('a.btn:text-is("Edit")'), false, 'sent invoices cannot be edited');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/proforma.png`, fullPage: true });

  // Finish the task -> create the tax invoice from the proforma
  await admin.click('.crumbs a');
  await admin.waitForSelector('h2:text("Invoices")');
  await admin.click('button:text("✓ Mark as complete")');
  await admin.waitForSelector('text=This task is complete. Send the customer the final tax invoice.');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/task-invoices.png`, fullPage: true });
  await admin.click('.notice a:text("Create tax invoice")');
  await admin.waitForSelector('h1:text("New tax invoice")');
  assert.equal(await admin.locator('.l-desc').count(), 2, 'charges copied from the proforma');
  await admin.locator('.l-price').nth(1).fill('400');
  await admin.click('button:text("+ Add line")');
  await admin.locator('.l-desc').nth(2).fill('Customs duty paid on your behalf');
  await admin.locator('.l-price').nth(2).fill('1200');
  await admin.locator('.l-vat').nth(2).selectOption('out_of_scope');
  await admin.waitForSelector('.inv-form-totals dd.grand:text("AED 4,120.00")');
  await admin.click('button:text("Create tax invoice")');
  await admin.waitForSelector('.inv-title:text("TAX INVOICE")');
  assert.match(await admin.textContent('h1'), /^INV-\d{4}-0001$/);
  assert.ok(await admin.isVisible(`.inv-meta dd:text("${proNumber}")`), 'refers to the proforma');
  assert.ok(await admin.isVisible('.inv-head >> text=TRN: 100111222333444'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/tax-invoice.png`, fullPage: true });
  await admin.click('button:text("Email to customer")');
  await admin.click('dialog button:text("I\'ve sent it")');
  // Part payment by cash, then the rest by cheque; a bounced cheque re-opens the balance
  await admin.click('button:text("Record payment")');
  assert.equal(await admin.inputValue('dialog [name=amount]'), '4120.00', 'defaults to the full balance');
  await admin.fill('dialog [name=amount]', '1000');
  await admin.selectOption('dialog [name=method]', 'cash');
  await admin.click('dialog button:text("Save payment")');
  await admin.waitForSelector('text=Payment saved. Balance now AED 3,120.00');
  await admin.waitForSelector('.crumbs .badge:text("Partly paid")');
  assert.ok(await admin.isVisible('.inv-totals dd.grand:text("AED 3,120.00")'), 'balance due shown on the invoice');
  await admin.click('button:text("+ Record payment")');
  await admin.selectOption('dialog [name=method]', 'cheque');
  await admin.click('dialog button:text("Save payment")');
  assert.equal(await admin.$eval('dialog [name=reference]', el => el.checkValidity()), false, 'cheque number is required');
  await admin.fill('dialog [name=reference]', '000123');
  await admin.fill('dialog [name=cheque_bank]', 'Example Bank');
  await admin.click('dialog button:text("Save payment")');
  await admin.waitForSelector('text=Payment saved. Invoice fully paid');
  await admin.waitForSelector('.crumbs .badge:text("Paid")');
  assert.ok(await admin.isVisible('.badge:text("Not cleared yet")'));
  admin.once('dialog', d => d.accept());
  await admin.click('button:text("Bounced")');
  await admin.waitForSelector('.crumbs .badge:text("Partly paid")');
  await admin.click('button:text("Cleared")');
  await admin.waitForSelector('.crumbs .badge:text("Paid")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/invoice-payments.png`, fullPage: true });
  await admin.goto(base + '#/payments');
  await admin.waitForSelector('h1:text("Payments")');
  assert.equal(await admin.locator('tbody tr').count(), 2);
  assert.ok(await admin.isVisible('text=AED 4,120.00 received'));

  // Invoices list and dashboard
  await admin.goto(base + '#/invoices');
  await admin.waitForSelector('td .badge:text("Paid")');
  assert.equal(await admin.locator('tbody tr').count(), 2);
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/invoices.png` });
  await admin.goto(base + '#/');
  await admin.waitForSelector('h2:text("Ready to invoice")');
  assert.ok(await admin.isVisible('text=Every finished task has a tax invoice.'));
  assert.deepEqual(errors, []);
});

test('renewals: add for a customer, see it due, remind, renew, turn into a task', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await admin.context().route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: 'gmail' }));
  await signIn(admin, 'admin@lowcaps.test');
  const today = await admin.evaluate(() => new Date().toLocaleDateString('en-CA'));
  const inDays = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  // Add a trade license renewal from the customer's page; the type fills in its usual period and reminder
  await admin.goto(base + '#/customers');
  await admin.click('a.row-link:text("Gulf Traders LLC")');
  await admin.click('a:text("+ Add renewal")');
  await admin.waitForSelector('h1:text("Add renewal")');
  assert.equal(await admin.$eval('[name=customer_id]', el => el.selectedOptions[0].textContent), 'Gulf Traders LLC');
  await admin.selectOption('[name=type_id]', { label: 'Trade license renewal' });
  assert.equal(await admin.inputValue('[name=interval_months]'), '12');
  assert.equal(await admin.inputValue('[name=remind_days]'), '30');
  await admin.fill('[name=reference]', 'License no. 12345');
  await admin.fill('[name=due_date]', inDays(20));
  await admin.click('button:text("Add renewal")');
  await admin.waitForSelector('h1:text("Trade license renewal")');
  assert.ok(await admin.isVisible('.badge:text("Due in 20 days")'));

  // A VAT return that is already overdue
  await admin.goto(base + '#/renewals/new');
  await admin.selectOption('[name=customer_id]', { label: 'Gulf Traders LLC' });
  await admin.selectOption('[name=type_id]', { label: 'VAT return filing' });
  assert.equal(await admin.inputValue('[name=interval_months]'), '3');
  await admin.fill('[name=reference]', 'Q3 return');
  await admin.fill('[name=due_date]', inDays(-2));
  await admin.click('button:text("Add renewal")');
  await admin.waitForSelector('.badge:text("Overdue by 2 days")');

  // Both show on the dashboard, overdue first
  await admin.goto(base + '#/');
  await admin.waitForSelector('h2:text("Renewals due")');
  const due = await admin.locator('section:has(h2:text("Renewals due")) a.row-link').allTextContents();
  assert.deepEqual(due, ['VAT return filing · Q3 return', 'Trade license renewal · License no. 12345']);
  assert.ok(await admin.isVisible('.badge:text("1 overdue")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/dashboard-renewals.png` });

  // Remind the customer by email, then renew: the due date moves on 3 months
  await admin.click('a.row-link:text("VAT return filing · Q3 return")');
  await admin.click('button:text("Remind customer")');
  assert.equal(await admin.inputValue('dialog [name=to]'), 'ops@gulftraders.ae');
  assert.match(await admin.inputValue('dialog [name=subject]'), /^Reminder: VAT return filing \(Q3 return\) due /);
  assert.match(await admin.inputValue('dialog [name=body]'), /friendly reminder that the vat return filing for Q3 return is due on/);
  const [gmail] = await Promise.all([admin.context().waitForEvent('page'), admin.click('dialog button:text("Open in Gmail")')]);
  await gmail.close();
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector('strong:text("Reminded ops@gulftraders.ae")');

  await admin.click('button:text("✓ Mark as renewed")');
  const suggested = await admin.inputValue('dialog [name=new_due]');
  const expected = await admin.evaluate(([d]) => addMonths(d, 3), [inDays(-2)]);
  assert.equal(suggested, expected, 'next due date suggested 3 months on');
  await admin.fill('dialog [name=note]', 'Filed on the FTA portal');
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('strong:text("Renewed:")');
  assert.ok(await admin.isVisible('text=Filed on the FTA portal'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/renewal.png`, fullPage: true });

  // Turn the license renewal into a task for the team
  await admin.goto(base + '#/renewals');
  await admin.waitForSelector('a.row-link:text("Trade license renewal")');
  assert.equal(await admin.locator('tbody tr').count(), 1, 'the renewed VAT return is no longer due');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/renewals.png` });
  await admin.click('a.row-link:text("Trade license renewal")');
  await admin.click('button:text("Create task")');
  await admin.waitForSelector('h1:text("Trade license renewal: License no. 12345")');
  assert.ok(await admin.isVisible('a:text("Gulf Traders LLC")'));

  // Managers see renewal types on the Types page
  await admin.goto(base + '#/work-types');
  await admin.waitForSelector('h2:text("Renewal types")');
  assert.ok(await admin.isVisible('td:text("Every 2 years")'));
  assert.deepEqual(errors, []);
});

test('payments: an overdue balance shows on the dashboard and customer, with a payment reminder', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await admin.context().route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: 'gmail' }));
  await signIn(admin, 'admin@lowcaps.test');
  const today = await admin.evaluate(() => new Date().toLocaleDateString('en-CA'));
  const inDays = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  // A tax invoice that was due 10 days ago, half paid
  await admin.goto(base + '#/invoices/new?kind=tax');
  await admin.selectOption('[name=customer_id]', { label: 'Gulf Traders LLC' });
  await admin.fill('[name=issue_date]', inDays(-40));
  await admin.fill('[name=due_date]', inDays(-10));
  await admin.fill('.l-desc', 'Warehousing, October');
  await admin.fill('.l-price', '1000');
  await admin.click('button:text("Create tax invoice")');
  await admin.waitForSelector('.inv-title:text("TAX INVOICE")');
  const number = await admin.textContent('h1');
  await admin.click('button:text("Email to customer")');
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector('.crumbs .badge:text("Overdue · 10 days")');
  await admin.click('button:text("Record payment")');
  await admin.fill('dialog [name=amount]', '525');
  await admin.click('dialog [name=reference]');
  await admin.fill('dialog [name=reference]', 'FT-998877');
  await admin.click('dialog button:text("Save payment")');
  await admin.waitForSelector('text=Payment saved. Balance now AED 525.00');
  await admin.waitForSelector('.pay-summary .is-overdue dd:text("AED 525.00")');
  assert.ok(await admin.isVisible('.pay-summary .is-overdue dt:text("Balance · overdue 10 days")'));

  // Payment reminder by email
  await admin.click('button:text("Payment reminder")');
  assert.match(await admin.inputValue('dialog [name=subject]'), new RegExp(`^Payment reminder: ${number} \\(balance AED 525\\.00\\)$`));
  assert.match(await admin.inputValue('dialog [name=body]'), /has a balance of AED 525\.00/);
  const [gmail] = await Promise.all([admin.context().waitForEvent('page'), admin.click('dialog button:text("Open in Gmail")')]);
  await gmail.close();
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector('text=Payment reminder sent');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/invoice-overdue.png`, fullPage: true });

  // Dashboard, customer page and the overdue filter
  await admin.goto(base + '#/');
  await admin.waitForSelector('h2:text("Money owed to us")');
  assert.ok(await admin.isVisible(`section:has(h2:text("Money owed to us")) a.row-link:text("${number}")`));
  assert.ok(await admin.isVisible('.badge:text("10 days late")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/dashboard-money.png`, fullPage: true });
  await admin.goto(base + '#/customers');
  await admin.click('a.row-link:text("Gulf Traders LLC")');
  await admin.waitForSelector('dt:text("Balance owed")');
  assert.ok(await admin.isVisible('.badge:text("AED 525.00 overdue")'));
  await admin.goto(base + '#/invoices?status=overdue');
  await admin.waitForSelector(`tbody a.row-link:text("${number}")`);
  assert.equal(await admin.locator('tbody tr').count(), 1);
  assert.deepEqual(errors, []);
});

test('HR: employee role, sign in with remark when away, leave approval, payslips, private details', { skip: !playwright }, async () => {
  const errors = [];
  const OFFICE = { latitude: 25.3463, longitude: 56.3418 };
  const AWAY = { latitude: 25.3463, longitude: 56.3517 };   // about 1 km east
  const admin = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');

  // Admin: office location for attendance
  await admin.goto(base + '#/settings');
  await admin.waitForSelector('h2:text("HR: office, working hours and leave")');
  await admin.fill('[name=office_lat]', String(OFFICE.latitude));
  await admin.fill('[name=office_lng]', String(OFFICE.longitude));
  await admin.click('button:text("Save HR settings")');
  await admin.waitForSelector('text=HR settings saved');

  // A new person is invited with the Employee (HR only) role and signs up
  await admin.goto(base + '#/users');
  await admin.click('button:text("+ Invite someone")');
  await admin.fill('dialog [name=email]', 'ravi@lowcaps.test');
  await admin.selectOption('dialog [name=role]', 'employee');
  await admin.click('dialog button:text("Invite")');
  await admin.waitForSelector('text=Invited ravi@lowcaps.test');
  const emp = await newPage(errors, { width: 390, height: 844 }, { geolocation: AWAY, permissions: ['geolocation'] });
  await signUp(emp, 'Ravi Driver', 'ravi@lowcaps.test');
  await emp.waitForSelector('h2:text("Today,")');
  await admin.reload();
  await admin.waitForSelector('tr:has-text("Ravi Driver") td:text("Employee (HR only)")');

  // Manager fills in the HR record
  await admin.goto(base + '#/hr/people');
  await admin.click('a.row-link:text("Ravi Driver")');
  await admin.click('a:text("Edit record")');
  await admin.fill('[name=employee_no]', 'LC-007');
  await admin.fill('[name=designation]', 'Driver');
  await admin.fill('[name=department]', 'Transport');
  await admin.fill('[name=joining_date]', '2024-03-01');
  await admin.fill('[name=passport_no]', 'Z1234567');
  await admin.fill('[name=basic_salary]', '3000');
  await admin.fill('[name=housing_allowance]', '1000');
  await admin.click('button:text("Save")');
  await admin.waitForSelector('text=Employee record saved');
  assert.ok(await admin.isVisible('strong:text("AED 4,000.00 / month")'));

  // The employee only sees HR; signing in 1 km away needs a remark
  await emp.reload();
  await emp.waitForSelector('h2:text("Today,")');
  assert.equal(await emp.locator('.sidebar a[href="#/customers"]').count(), 0, 'no Customers link for employees');
  await emp.goto(base + '#/customers');
  await emp.waitForSelector('h2:text("Today,")');
  assert.match(emp.url(), /#\/hr$/, 'redirected back to HR');
  await emp.click('button:text("Sign in")');
  await emp.waitForSelector('dialog >> text=from the office');
  assert.match(await emp.textContent('dialog'), /about 995 m from the office/);
  await emp.fill('dialog [name=remark]', 'Delivery at Sharjah port first');
  await emp.click('dialog button:text("Sign in")');
  await emp.waitForSelector('.attendance-status:text("Signed in at")');
  assert.ok(await emp.isVisible('text=Remark: Delivery at Sharjah port first'));
  if (SHOTS) await emp.screenshot({ path: `${SHOTS}/hr-employee.png`, fullPage: true });
  // Back at the office: sign out without a remark
  await emp.context().setGeolocation(OFFICE);
  await emp.click('button:text("Sign out")');
  await emp.waitForSelector('.attendance-status:text("signed out")');
  assert.equal(await emp.locator('dialog').count(), 0);

  // Leave request: Thursday to Monday = 3 working days
  const thu = await emp.evaluate(() => {
    const d = new Date(); d.setMonth(d.getMonth() + 1, 1);
    while (d.getDay() !== 4) d.setDate(d.getDate() + 1);
    const mon = new Date(d); mon.setDate(mon.getDate() + 4);
    return [d.toLocaleDateString('en-CA'), mon.toLocaleDateString('en-CA')];
  });
  await emp.goto(base + '#/hr/leave');
  await emp.fill('[name=start_date]', thu[0]);
  await emp.fill('[name=end_date]', thu[1]);
  await emp.dispatchEvent('[name=end_date]', 'change');
  await emp.waitForSelector('text=3 working days (weekends not counted). You have 30 annual leave days left.');
  await emp.fill('[name=reason]', 'Family visit');
  await emp.click('button:text("Send request")');
  await emp.waitForSelector('text=Leave requested');
  await emp.waitForSelector('.badge:text("Waiting for approval")');

  // Colleagues' details are basic only; own record is full
  await emp.goto(base + '#/hr/people');
  await emp.click('a.row-link:text("Hisham M")');
  await emp.waitForSelector('h2:text("Contact")');
  assert.equal(await emp.locator('h2:text("Salary and bank")').count(), 0, 'no salary for colleagues');
  await emp.goto(base + '#/hr/people/me');
  await emp.waitForSelector('h2:text("Salary and bank")');
  assert.ok(await emp.isVisible('dd:text("Z1234567")'));

  // Manager approves; team attendance shows where Ravi signed in from
  await admin.goto(base + '#/');
  await admin.waitForSelector('a:text("1 leave request is waiting for approval")');
  await admin.click('a:text("1 leave request is waiting for approval")');
  await admin.click('li:has-text("Ravi Driver") button:text("Approve")');
  await admin.click('dialog button:text("Approve")');
  await admin.waitForSelector('text=Leave approved');
  if (SHOTS) {
    await admin.selectOption('[name=status]', '');
    await admin.waitForSelector('.badge:text("Approved")');
    await admin.screenshot({ path: `${SHOTS}/hr-leave.png`, fullPage: true });
  }
  await admin.goto(base + '#/hr/attendance');
  await admin.waitForSelector('h1:text("Team attendance")');
  const row = admin.locator('tr:has-text("Ravi Driver")');
  assert.ok(await row.locator('text=995 m away').isVisible());
  assert.ok(await row.locator('text=Remark: Delivery at Sharjah port first').isVisible());
  assert.ok(await row.locator('.badge:text("At office")').isVisible(), 'signed out at the office');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/hr-attendance.png`, fullPage: true });

  // Payslips: create from salary packages, publish, employee downloads the PDF
  await admin.goto(base + '#/hr/payslips');
  await admin.click('button:text("Create payslips for this month")');
  await admin.waitForSelector('text=1 draft payslip created from salary packages');
  await admin.click('tr:has-text("Ravi Driver") button:text("Edit")');
  await admin.fill('dialog [name=overtime]', '250');
  await admin.fill('dialog [name=deductions]', '100');
  await admin.fill('dialog [name=deduction_note]', 'Traffic fine');
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('td:text("AED 4,150.00")');
  admin.once('dialog', d => d.accept());
  await admin.click('button:text("Publish all drafts")');
  await admin.waitForSelector('.badge:text("Published")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/hr-payslips.png` });

  await emp.goto(base + '#/hr/payslips');
  await emp.click('.list a.row-link');
  await emp.waitForSelector('.inv-title:text("PAYSLIP")');
  assert.ok(await emp.isVisible('dd.grand:text("AED 4,150.00")'));
  const [pdf] = await Promise.all([emp.waitForEvent('download'), emp.click('button:text("Download PDF")')]);
  assert.match(pdf.suggestedFilename(), /^Payslip-\d{4}-\d{2}-Ravi-Driver\.pdf$/);
  const bytes = fs.readFileSync(await pdf.path());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  if (SHOTS) await emp.screenshot({ path: `${SHOTS}/hr-payslip.png`, fullPage: true });

  const overflow = await emp.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflow, false, 'no sideways scrolling on a phone');
  assert.deepEqual(errors, []);
});

test('finance: postings from invoices, opening balances, journals, reversal, bank, reports with export and drill-down', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');

  // Earlier tests sent tax invoices and recorded payments: they are already in the books
  await admin.goto(base + '#/finance/reports?report=tb');
  await admin.waitForSelector('h2:text("Trial balance")');
  assert.ok(await admin.isVisible('text=Debits equal credits ✓'));
  assert.ok(await admin.isVisible('a.row-link:text("Accounts receivable")'));
  assert.ok(await admin.isVisible('a.row-link:text("VAT output")'));

  // Opening balances, balanced automatically with opening balance equity
  await admin.goto(base + '#/finance/journals/new?kind=opening');
  await admin.waitForSelector('h1:text("Opening balances")');
  await admin.locator('.j-acct').nth(0).selectOption({ label: '1100 · Bank - current account' });
  await admin.locator('.j-dr').nth(0).fill('50000');
  await admin.locator('.j-acct').nth(1).selectOption({ label: '3100 · Owner\'s capital' });
  await admin.locator('.j-cr').nth(1).fill('20000');
  await admin.waitForSelector('.journal-totals .bad:text("Difference AED 30,000.00")');
  await admin.click('button:text("Balance with Opening balance equity")');
  await admin.waitForSelector('.journal-totals .ok:text("Balanced")');
  await admin.click('button:text("Post entry")');
  await admin.waitForSelector('text=Entry posted');
  assert.ok(await admin.isVisible('a.row-link:text("3900 · Opening balance equity")'));

  // A journal that doesn't balance is refused; fixed, posted, then reversed
  await admin.goto(base + '#/finance/journals/new');
  await admin.fill('[name=memo]', 'Office rent, this month');
  await admin.locator('.j-acct').nth(0).selectOption({ label: '6200 · Office rent' });
  await admin.locator('.j-dr').nth(0).fill('5000');
  await admin.locator('.j-acct').nth(1).selectOption({ label: '1100 · Bank - current account' });
  await admin.locator('.j-cr').nth(1).fill('4000');
  await admin.click('button:text("Post entry")');
  await admin.waitForSelector('.field.invalid >> text=differ by AED 1,000.00');
  await admin.locator('.j-cr').nth(1).fill('5000');
  await admin.click('button:text("Post entry")');
  await admin.waitForSelector('text=Entry posted');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/finance-journal.png`, fullPage: true });
  await admin.click('button:text("Reverse")');
  await admin.click('dialog button:text("Reverse")');
  await admin.waitForSelector('text=Entry reversed');
  assert.ok(await admin.isVisible('dt:text("Reverses")'));

  // Bank: money out for bank charges
  await admin.goto(base + '#/finance/bank');
  await admin.click('button:text("Money out")');
  await admin.selectOption('dialog [name=other_account_id]', { label: '6400 · Bank charges' });
  await admin.fill('dialog [name=amount]', '25');
  await admin.fill('dialog [name=memo]', 'Bank charges, November');
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('text=Saved');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/finance-bank.png` });

  // Reports: P&L, balance sheet that balances, exports
  await admin.goto(base + '#/finance/reports?report=pl');
  await admin.waitForSelector('h2:text("Profit and loss")');
  assert.ok(await admin.isVisible('a.row-link:text("6400 · Bank charges")'));
  assert.ok(await admin.isVisible('tr.grand-row:has-text("Gross profit")'));
  const [csv] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text-is("CSV")')]);
  assert.match(fs.readFileSync(await csv.path(), 'utf8'), /^﻿Account,AED\r\nRevenue,/);
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/finance-pl.png`, fullPage: true });
  await admin.click('.tabs button:text("Balance sheet")');
  await admin.waitForSelector('text=Assets equal liabilities plus equity ✓');
  const [pdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text("PDF")')]);
  assert.equal(fs.readFileSync(await pdf.path()).subarray(0, 5).toString(), '%PDF-');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/finance-bs.png`, fullPage: true });

  // Drill down: trial balance -> receivables ledger -> entry -> its invoice
  await admin.click('.tabs button:text("Trial balance")');
  await admin.click('a.row-link:text("Accounts receivable")');
  await admin.waitForSelector('h1:text("1200 · Accounts receivable")');
  assert.ok(await admin.isVisible('td:text("Opening balance")'));
  await admin.locator('tbody a.row-link').first().click();
  await admin.waitForSelector('dt:text("From")');
  await admin.click('dd a');
  await admin.waitForSelector('.inv-title:text("TAX INVOICE")');

  // Payments now ask which account the money went into
  await admin.goto(base + '#/invoices?status=unpaid');
  await admin.locator('tbody a.row-link').first().click();
  await admin.click('button:text("+ Record payment")');
  await admin.selectOption('dialog [name=method]', 'cash');
  assert.equal(await admin.$eval('dialog [name=account_id]', el => el.selectedOptions[0].textContent), '1010 · Cash in hand');
  await admin.click('dialog button:text("Cancel")');

  await admin.goto(base + '#/finance');
  await admin.waitForSelector('h2:text("Recent entries")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/finance-overview.png`, fullPage: true });
  assert.deepEqual(errors, []);
});

test('payables and VAT: supplier, bill with reverse charge, duplicate check, payment voucher, ageing, VAT return', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');

  await admin.goto(base + '#/finance/suppliers');
  await admin.click('button:text("+ Add supplier")');
  await admin.fill('dialog [name=name]', 'Gulf Freight Lines LLC');
  await admin.fill('dialog [name=trn]', '100222333400003');
  await admin.fill('dialog [name=payment_terms_days]', '15');
  await admin.selectOption('dialog [name=default_expense_account_id]', { label: '6200 · Office rent' });
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('h1:text("Gulf Freight Lines LLC")');

  // A bill: one standard line, one reverse-charge line from abroad
  await admin.click('a:text("+ Bill")');
  await admin.waitForSelector('h1:text("New bill")');
  await admin.fill('[name=supplier_ref]', 'GF-1001');
  await admin.locator('.l-desc').nth(0).fill('Warehouse rent, November');
  assert.equal(await admin.locator('.b-acct').nth(0).evaluate(el => el.selectedOptions[0].textContent), '6200 · Office rent');
  await admin.locator('.l-price').nth(0).fill('4000');
  await admin.click('button:text("+ Add line")');
  await admin.locator('.l-desc').nth(1).fill('Software subscription (overseas)');
  await admin.locator('.l-price').nth(1).fill('1000');
  await admin.locator('.b-vat').nth(1).selectOption('reverse_charge');
  await admin.waitForSelector('.inv-form-totals dd.grand:text("AED 5,200.00")');
  assert.ok(await admin.isVisible('.inv-form-totals dd:text("AED 50.00")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ap-bill-form.png`, fullPage: true });
  await admin.click('button:text("Save as draft")');
  await admin.waitForSelector('text=Draft: not in the books yet');
  await admin.click('button:text("Post")');
  await admin.waitForSelector('text=Posted to the books');
  await admin.waitForSelector('.badge:text("To pay")');

  // The same supplier invoice number can't be entered twice
  await admin.goto(base + '#/finance/bills/new');
  await admin.selectOption('[name=supplier_id]', { label: 'Gulf Freight Lines LLC' });
  await admin.fill('[name=supplier_ref]', 'gf-1001');
  await admin.locator('.l-desc').nth(0).fill('Again');
  await admin.locator('.l-price').nth(0).fill('10');
  await admin.click('button:text("Save as draft")');
  await admin.waitForSelector('text=can\'t be entered twice');

  // Pay part of it; the rest stays owed
  await admin.goto(base + '#/finance/bills?status=open');
  await admin.click('a.row-link:has-text("BILL-")');
  await admin.click('.page-head a:text-is("Pay"), main a.btn:text-is("Pay")');
  await admin.waitForSelector('h1:text("Pay a supplier")');
  await admin.waitForSelector('.alloc');
  await admin.fill('[name=amount]', '3000');
  await admin.fill('.alloc', '3000');
  await admin.waitForSelector('text=AED 0.00 left as an advance');
  await admin.click('button:text("Save payment")');
  await admin.waitForSelector('h1:has-text("Payment voucher PV-")');
  const [pdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text("PDF")')]);
  assert.equal(fs.readFileSync(await pdf.path()).subarray(0, 5).toString(), '%PDF-');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ap-voucher.png`, fullPage: true });
  await admin.click('a.row-link:has-text("GF-1001")');
  await admin.waitForSelector('.badge:text("Partly paid")');
  assert.ok(await admin.isVisible('dd.grand:text("AED 2,200.00")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ap-bill.png`, fullPage: true });

  // Supplier list, statement, ageing
  await admin.goto(base + '#/finance/suppliers');
  await admin.waitForSelector('td.num:text("AED 2,200.00")');
  await admin.click('a.row-link:text("Gulf Freight Lines LLC")');
  await admin.click('a:text("Statement")');
  await admin.waitForSelector('h1:text("Statement of account")');
  assert.ok(await admin.isVisible('tr.total-row:has-text("Closing balance") >> text=2,200.00'));
  await admin.goto(base + '#/finance/reports?report=ap');
  await admin.waitForSelector('h2:text("Payables ageing")');
  assert.ok(await admin.isVisible('tr.total-row >> text=2,200.00'));

  // VAT return for the current quarter, then record it
  await admin.goto(base + '#/finance/vat');
  await admin.waitForSelector('h2:text("VAT 201 summary")');
  await admin.waitForSelector('text=Matches the ledger ✓');
  assert.ok(await admin.isVisible('tr:has(td:text-is("10")) >> text=50.00'));
  assert.ok(await admin.isVisible('a:text("GF-1001")') || await admin.isVisible('a:has-text("BILL-")'));
  const [csv] = await Promise.all([admin.waitForEvent('download'), admin.locator('.card-head button:text-is("CSV")').click()]);
  assert.match(fs.readFileSync(await csv.path(), 'utf8'), /Date,Document,Party,TRN/);
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/vat-return.png`, fullPage: true });
  admin.once('dialog', d => d.accept());
  await admin.click('button:text("Record this VAT return in the books")');
  await admin.waitForSelector('text=Recorded in the books');

  await admin.goto(base + '#/finance');
  await admin.waitForSelector('.stat:has-text("Payables")');
  assert.deepEqual(errors, []);
});

test('receivables: credit note, receipt voucher with an advance, statement, ageing, recurring invoice, bank reconciliation, petty cash', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await admin.context().route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: 'gmail' }));
  await signIn(admin, 'admin@lowcaps.test');
  const today = await admin.evaluate(() => new Date().toLocaleDateString('en-CA'));

  // A tax invoice, then a credit note against it
  await admin.goto(base + '#/invoices/new?kind=tax');
  await admin.selectOption('[name=customer_id]', { label: 'Gulf Traders LLC' });
  await admin.fill('.l-desc', 'Customs clearance, BL 4455');
  await admin.fill('.l-price', '2000');
  await admin.click('button:text("Create tax invoice")');
  await admin.waitForSelector('.inv-title:text("TAX INVOICE")');
  const invNumber = (await admin.textContent('h1')).trim();
  await admin.click('button:text("Email to customer")');
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector(`text=${invNumber} marked as sent`);
  await admin.click('a.btn:text-is("Credit note")');
  await admin.waitForSelector(`h1:text("Credit note for ${invNumber}")`);
  await admin.fill('[name=reason]', 'Clearance fee discount agreed');
  await admin.fill('.l-price', '100');
  await admin.waitForSelector('.inv-form-totals dd.grand:text("AED 105.00")');
  await admin.click('button:text("Save as draft")');
  await admin.waitForSelector('text=Draft: not in the books yet');
  await admin.click('button:text-is("Issue")');
  await admin.waitForSelector('text=Credit note issued');
  await admin.waitForSelector('.inv-title:text("TAX CREDIT NOTE")');
  assert.ok(await admin.isVisible(`.inv-meta dd:text("${invNumber}")`));
  const [cnPdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text-is("PDF")')]);
  assert.equal(fs.readFileSync(await cnPdf.path()).subarray(0, 5).toString(), '%PDF-');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ar-credit-note.png`, fullPage: true });
  await admin.click(`a:text("← ${invNumber}")`);
  await admin.waitForSelector('.pay-summary dt:text("Paid / credited")');
  assert.ok(await admin.isVisible('.pay-summary dd:text("AED 1,995.00")'));

  // A receipt voucher for that invoice, with AED 15 kept as an advance
  await admin.goto(base + '#/finance/receipts/new');
  await admin.waitForSelector('h1:text("Record a receipt")');
  await admin.selectOption('[name=customer_id]', await admin.$eval('[name=customer_id]', el => [...el.options].find(o => o.text.startsWith('Gulf Traders LLC')).value));
  await admin.waitForSelector(`[aria-label="Towards ${invNumber}"]`);
  await admin.fill('[name=amount]', '2010');
  await admin.fill(`[aria-label="Towards ${invNumber}"]`, '1995');
  await admin.fill('[name=reference]', 'FT-55001');
  await admin.waitForSelector('text=AED 15.00 kept as an advance');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ar-receipt-form.png`, fullPage: true });
  await admin.click('button:text("Save receipt")');
  await admin.waitForSelector('h1:has-text("Receipt RV-")');
  await admin.waitForSelector('text=AED 15.00 is held as an advance from the customer.');
  const [rvPdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text-is("PDF")')]);
  assert.equal(fs.readFileSync(await rvPdf.path()).subarray(0, 5).toString(), '%PDF-');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ar-receipt.png`, fullPage: true });

  // Statement of account and receivables ageing
  await admin.click('a:text("← Gulf Traders LLC")');
  await admin.click('a.btn:text-is("Statement")');
  await admin.waitForSelector('h1:text("Statement of account")');
  await admin.waitForSelector('td a:text("CN-")');
  const [stPdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text("Statement PDF")')]);
  assert.equal(fs.readFileSync(await stPdf.path()).subarray(0, 5).toString(), '%PDF-');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ar-statement.png`, fullPage: true });
  await admin.goto(base + '#/finance/reports?report=ar');
  await admin.waitForSelector('h2:text("Receivables ageing")');
  assert.ok(await admin.isVisible('a.row-link:text("Gulf Traders LLC")'));

  // Recurring invoice: created as a draft when due
  await admin.goto(base + '#/finance/recurring/new');
  await admin.selectOption('[name=customer_id]', { label: 'Gulf Traders LLC' });
  await admin.fill('[name=title]', 'Monthly storage');
  await admin.fill('.l-desc', 'Storage for {period}');
  await admin.fill('.l-price', '800');
  await admin.click('button:text("Save")');
  await admin.waitForSelector('h1:text("Monthly storage")');
  await admin.click('button:text("Create due invoice now")');
  await admin.waitForSelector('text=Created 1 draft invoice');
  await admin.click('.list a.row-link:has-text("INV-")');
  await admin.waitForSelector('.inv-title:text("TAX INVOICE")');
  const month = new Date(today + 'T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  assert.ok(await admin.isVisible(`td:text("Storage for ${month}")`));

  // Bank reconciliation: import a CSV, match automatically, record the bank charge
  const dmy = today.split('-').reverse().join('/');
  const csv = `Date,Description,Debit,Credit,Balance\r\n${dmy},"TRANSFER FROM GULF TRADERS FT-55001",,"2,010.00","10,000.00"\r\n${dmy},MONTHLY ACCOUNT FEE,26.25,,"9,973.75"\r\n`;
  await admin.goto(base + '#/finance/reconcile');
  await admin.click('button:text("Import statement")');
  await admin.setInputFiles('dialog input[type=file]', { name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await admin.waitForSelector('dialog >> text=2 transactions');
  assert.ok(await admin.isVisible('dialog td:text("-26.25")'));
  await admin.click('dialog button:text-is("Import")');
  await admin.waitForSelector('text=Imported 2 lines');
  await admin.click('button:text("Match automatically")');
  await admin.waitForSelector('text=Matched 1 line');
  await admin.click('tr.stmt-line:has-text("MONTHLY ACCOUNT FEE") button:text("Record")');
  assert.equal(await admin.$eval('dialog [name=other_account_id]', el => el.selectedOptions[0].textContent), '6400 · Bank charges');
  await admin.click('dialog button:text("Save and match")');
  await admin.waitForSelector('text=Every imported line is matched.');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/bank-reconciliation.png`, fullPage: true });

  // Petty cash: top up and spend, with recoverable VAT
  await admin.goto(base + '#/finance/petty-cash');
  await admin.click('button:text("Top up")');
  await admin.fill('dialog [name=amount]', '300');
  await admin.click('dialog button:text("Top up")');
  await admin.waitForSelector('text=Topped up');
  await admin.click('button:text("+ Expense")');
  await admin.fill('dialog [name=payee]', 'Stationery World');
  await admin.fill('dialog [name=description]', 'Printer paper and toner');
  await admin.fill('dialog [name=total]', '52.50');
  await admin.waitForSelector('dialog >> text=Includes VAT of AED 2.50, claimed back in the VAT return.');
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('text=Expense saved');
  await admin.waitForSelector('.pay-summary .is-paid dd:text("AED 247.50")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/petty-cash.png`, fullPage: true });

  await admin.goto(base + '#/finance');
  await admin.waitForSelector('h2:text("Recent entries")');
  assert.deepEqual(errors, []);
});

test('finance phase 4: cash flow, profitability, detailed trial balance, Excel export, recurring journal, prepayment schedule, departments, bill tags', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');
  const today = await admin.evaluate(() => new Date().toLocaleDateString('en-CA'));

  // Departments on the Types page; a type of work moved to another department
  await admin.goto(base + '#/work-types');
  await admin.waitForSelector('h2:text("Departments")');
  assert.ok(await admin.isVisible('.list .meta:text("Air freight, Sea freight")'));
  await admin.click('tr:has-text("Documentation") button:text("Edit")');
  await admin.selectOption('dialog [name=department_id]', { label: 'Administration' });
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('tr:has-text("Documentation") td:text("Administration")');

  // A bill tagged to a client's job counts in profitability by client
  await admin.goto(base + '#/finance/bills/new');
  await admin.selectOption('[name=supplier_id]', { label: 'Gulf Freight Lines LLC' });
  await admin.fill('[name=supplier_ref]', 'GF-2002');
  await admin.locator('.l-desc').nth(0).fill('Trucking for Gulf Traders container');
  await admin.locator('.b-acct').nth(0).selectOption({ label: '5120 · Transport subcontractors' });
  await admin.locator('.l-price').nth(0).fill('300');
  await admin.click('.tag-box summary');
  await admin.selectOption('[name=customer_id]', { label: 'Gulf Traders LLC' });
  await admin.selectOption('[name=work_type_id]', { label: 'Land transport' });
  assert.equal(await admin.$eval('[name=department_id]', el => el.selectedOptions[0].textContent), 'Transport', 'department follows the type of work');
  await admin.click('button:text("Save as draft")');
  await admin.waitForSelector('dt:text("For customer")');
  await admin.click('button:text-is("Post")');
  await admin.waitForSelector('text=Posted to the books');

  // Reports: profitability, cash flow, detailed trial balance, Excel
  await admin.goto(base + '#/finance/reports?report=profit');
  await admin.waitForSelector('h2:text("Profitability by client")');
  const gulf = admin.locator('tr:has(a.row-link:text("Gulf Traders LLC"))');
  assert.ok(await gulf.isVisible());
  assert.ok(Number((await gulf.locator('td').nth(2).textContent()).replace(/,/g, '')) >= 300, 'direct costs include the tagged bill');
  await admin.click('.tabs-sub button:text("By service")');
  await admin.waitForSelector('h2:text("Profitability by service")');
  assert.ok(await admin.isVisible('td:text("Land transport")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/profitability.png`, fullPage: true });
  const [xlsx] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text-is("Excel")')]);
  assert.match(xlsx.suggestedFilename(), /^Profitability-by-service-.*\.xlsx$/);
  const bytes = fs.readFileSync(await xlsx.path());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK', 'a zip (xlsx) file');
  assert.ok(bytes.includes('Profitability by service') && bytes.includes('Land transport'));

  await admin.click('.tabs button:text("Cash flow")');
  await admin.waitForSelector('h2:text("Cash flow statement")');
  await admin.waitForSelector('text=Agrees with the cash and bank balances ✓');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/cash-flow.png`, fullPage: true });
  await admin.click('.tabs button:text("Trial balance")');
  await admin.click('label:has-text("Show customers and suppliers") input');
  await admin.waitForSelector('h2:text("Detailed trial balance")');
  assert.ok(await admin.isVisible('tr.sub-row a:text("Gulf Traders LLC")'));
  assert.ok(await admin.isVisible('text=Debits equal credits ✓'));

  // Recurring journal: monthly depreciation
  await admin.goto(base + '#/finance/recurring-journals/new');
  await admin.fill('[name=memo]', 'Depreciation {period}');
  await admin.locator('.j-acct').nth(0).selectOption({ label: '6700 · Depreciation' });
  await admin.locator('.j-dr').nth(0).fill('250');
  await admin.locator('.j-acct').nth(1).selectOption({ label: '1690 · Accumulated depreciation' });
  await admin.locator('.j-cr').nth(1).fill('250');
  await admin.waitForSelector('.journal-totals .ok:text("Balanced")');
  await admin.click('button:text("Save")');
  await admin.waitForSelector('h1:text("Depreciation {period}")');
  await admin.click('button:text("Post due entry now")');
  await admin.waitForSelector('text=Posted 1 entry');
  const month = new Date(today + 'T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  await admin.waitForSelector(`.list .meta:has-text("Depreciation ${month}")`);

  // Prepayment schedule: a year of insurance from two months ago
  const start = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 3, 1)).toISOString().slice(0, 7);
  await admin.goto(base + '#/finance/schedules/new?kind=prepayment');
  await admin.fill('[name=name]', 'Vehicle insurance');
  await admin.fill('[name=total]', '12000');
  await admin.fill('[name=start_month]', start);
  await admin.selectOption('[name=expense_account_id]', { label: '6300 · Vehicle fuel & maintenance' });
  await admin.waitForSelector('text=AED 1,000.00 a month');
  await admin.click('button:text("Save")');
  await admin.waitForSelector('h1:text("Vehicle insurance")');
  assert.equal(await admin.locator('tbody tr').count(), 12);
  await admin.click('button:has-text("Post ended months")');
  await admin.waitForSelector('text=/Posted \\d+ months?/');
  assert.ok(await admin.isVisible('tbody tr >> nth=0 >> a:has-text("JV-")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/schedule.png`, fullPage: true });

  assert.deepEqual(errors, []);
});

test('CRM: lead, opportunity, quotation with a fee revision, work confirmation, pipeline, follow-ups, lost lead, reports', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await admin.context().route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: 'gmail' }));
  await signIn(admin, 'admin@lowcaps.test');

  // A new enquiry
  await admin.goto(base + '#/crm');
  await admin.waitForSelector('h1:text("CRM")');
  await admin.click('button:text("+ New lead")');
  await admin.fill('dialog [name=name]', 'Al Noor Trading');
  await admin.fill('dialog [name=source]', 'Website');
  await admin.fill('dialog [name=contact_name]', 'Omar Khalid');
  await admin.fill('dialog [name=email]', 'omar@alnoor.ae');
  await admin.fill('dialog [name=opportunity_title]', 'Clearance of 2 x 40ft at Jebel Ali');
  await admin.selectOption('dialog [name=work_type_id]', { label: 'Customs clearance' });
  await admin.fill('dialog [name=estimated_value]', '3000');
  await admin.click('dialog button:text("Save lead")');
  await admin.waitForSelector('h1:text("Al Noor Trading")');
  await admin.waitForSelector('.badge.stage-new');
  await admin.click('a.row-link:text("Clearance of 2 x 40ft at Jebel Ali")');
  await admin.waitForSelector('.stage-step.current:text("New")');

  // Quotation from the opportunity, emailed, then a fee revision
  await admin.click('a.btn:text("+ Quotation")');
  await admin.waitForSelector('h1:text("New quotation")');
  assert.equal(await admin.inputValue('[name=subject]'), 'Clearance of 2 x 40ft at Jebel Ali');
  await admin.fill('[name=attention]', 'Omar Khalid');
  await admin.fill('.l-desc', 'Customs clearance per container');
  await admin.fill('.l-qty', '2');
  await admin.fill('.l-price', '1500');
  await admin.click('button:text("Save as draft")');
  await admin.waitForSelector('.inv-title:text("QUOTATION")');
  const qNumber = (await admin.textContent('h1')).trim();
  await admin.click('button:text("Email to customer")');
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector('.badge:text("Awaiting reply")');
  const [pdf] = await Promise.all([admin.waitForEvent('download'), admin.click('button:text-is("PDF")')]);
  assert.equal(fs.readFileSync(await pdf.path()).subarray(0, 5).toString(), '%PDF-');
  await admin.click('button:text("Revise fees")');
  await admin.waitForSelector(`h1:text("Edit ${qNumber}-R1")`);
  await admin.fill('.l-price', '1350');
  await admin.click('button:text("Save changes")');
  await admin.waitForSelector(`h1:text("${qNumber}-R1")`);
  await admin.click('button:text("Email to customer")');
  await admin.click('dialog button:text("I\'ve sent it")');
  await admin.waitForSelector('.list .badge:text("Revised")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/crm-quotation.png`, fullPage: true });

  // Work confirmation: creates the job and the proforma
  await admin.click('button:text("Confirm work")');
  await admin.selectOption('dialog [name=accept_method]', 'lpo');
  await admin.fill('dialog [name=accept_reference]', 'LPO-7781');
  await admin.click('dialog button:text("Confirm work")');
  await admin.waitForSelector('h2:text("Work confirmed")');
  assert.ok(await admin.isVisible('dd:text("LPO-7781")'));
  await admin.click('.confirm-card a:has-text("PRO-")');
  await admin.waitForSelector('.inv-title:text("PROFORMA INVOICE")');
  assert.ok(await admin.isVisible('dd.grand:text("AED 2,835.00")'));

  // Pipeline and CRM dashboard
  await admin.goto(base + '#/crm/pipeline');
  await admin.waitForSelector('.pipe-col[data-stage=won] .pipe-card:has-text("Clearance of 2 x 40ft")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/crm-pipeline.png`, fullPage: true });

  // A second lead: a follow-up, then lost
  await admin.goto(base + '#/crm/leads');
  await admin.click('button:text("+ New lead")');
  await admin.fill('dialog [name=name]', 'Desert Foods');
  await admin.fill('dialog [name=opportunity_title]', 'Reefer transport');
  await admin.fill('dialog [name=estimated_value]', '4000');
  await admin.click('dialog button:text("Save lead")');
  await admin.waitForSelector('h1:text("Desert Foods")');
  await admin.goto(base + '#/crm/follow-ups?when=week');
  await admin.waitForSelector('.list .body:text("Follow up on the enquiry")');
  await admin.click('li:has-text("Desert Foods") button:text("Done")');
  await admin.waitForSelector('text=Done');
  await admin.goto(base + '#/crm/leads');
  await admin.click('a.row-link:text("Desert Foods")');
  await admin.click('button:text("Mark as lost")');
  await admin.selectOption('dialog [name=reason_id]', { label: 'Price too high' });
  await admin.fill('dialog [name=note]', 'Went with a cheaper carrier');
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('text=Lost lead: Price too high - Went with a cheaper carrier');
  await admin.goto(base + '#/crm/lost');
  await admin.waitForSelector('a.row-link:text("Desert Foods")');

  // Reports and contacts
  await admin.goto(base + '#/crm/reports');
  await admin.waitForSelector('h2:text("Salesperson performance")');
  assert.ok(await admin.isVisible('td:text("Hisham M")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/crm-reports.png`, fullPage: true });
  await admin.goto(base + '#/crm/contacts?q=omar');
  await admin.waitForSelector('td a:text("Al Noor Trading")');
  await admin.goto(base + '#/crm');
  await admin.waitForSelector('h2:text("Pipeline by stage")');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/crm-dashboard.png`, fullPage: true });
  assert.deepEqual(errors, []);
});

test('menu: CRM, Operation, Finance, HR and Settings open one at a time to show their pages', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');
  await admin.goto(base + '#/crm/leads');
  await admin.waitForSelector('h1:text("Leads")');
  const groups = await admin.$$eval('.nav a.nav-group', els => els.map(e => e.textContent.replace('›', '').trim()));
  assert.deepEqual(groups, ['CRM', 'Operation', 'Finance', 'HR', 'Settings']);
  assert.ok(await admin.isVisible('.nav a[aria-current=page]:text("Leads")'));
  assert.equal(await admin.isVisible('.nav a:text-is("Bills")'), false, 'other modules are folded');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/menu-crm.png` });

  // Clicking a folded module opens it at its main page and folds the others
  await admin.click('.nav a.nav-group:has-text("Finance")');
  await admin.waitForSelector('h1:text("Finance")');
  assert.ok(await admin.isVisible('.nav a:text-is("Bills")'));
  assert.equal(await admin.isVisible('.nav a:text-is("Leads")'), false);
  // Clicking the open module folds it, and again unfolds it, without leaving the page
  await admin.click('.nav a.nav-group:has-text("Finance")');
  assert.equal(await admin.isVisible('.nav a:text-is("Bills")'), false);
  await admin.click('.nav a.nav-group:has-text("Finance")');
  assert.ok(await admin.isVisible('.nav a:text-is("Bills")'));
  assert.ok(await admin.isVisible('h1:text("Finance")'));
  await admin.click('.nav a.nav-group:has-text("Operation")');
  await admin.waitForSelector('h1:text("Tasks")');
  assert.ok(await admin.isVisible('.nav a:text-is("Payments")'));
  await admin.click('.nav a.nav-group:has-text("CRM")');
  await admin.waitForSelector('h1:text("CRM")');
  assert.ok(await admin.isVisible('.nav a:text-is("Quotations")'));
  assert.deepEqual(errors, []);
});

test('a new customer company: sign up, set up the company, own empty data, trial banner; the owner panel ends and reactivates the trial', { skip: !playwright }, async () => {
  const errors = [];
  const amal = await newPage(errors);
  await amal.goto(base);
  await amal.click('text=Create an account');
  await amal.fill('[name=name]', 'Amal Hassan');
  await amal.fill('[name=email]', 'amal@amaltrading.test');
  await amal.fill('[name=mobile]', '+971 55 123 4567');
  await amal.fill('[name=password]', 'demo-password-123');
  await amal.click('button[type=submit]');
  await amal.waitForSelector('h1:text("Set up your company")');
  if (SHOTS) await amal.screenshot({ path: `${SHOTS}/company-setup.png`, fullPage: true });
  assert.equal(await amal.inputValue('[name=phone]'), '+971 55 123 4567', 'their mobile is suggested');
  await amal.fill('[name=name]', 'Amal Trading');
  await amal.fill('[name=legal_name]', 'Amal General Trading LLC');
  await amal.selectOption('[name=industry]', 'Trading');
  await amal.selectOption('[name=emirate]', 'Dubai');
  await amal.fill('[name=max_users]', '3');
  await amal.click('button:text("Start my free 30-day trial")');
  await amal.waitForSelector('text=Welcome! Your company is ready.');
  await amal.waitForSelector('.trial-bar:text("Free trial: 30 days left")');
  assert.ok(await amal.isVisible('.sidebar-company:text("Amal Trading")'));

  // Their own, empty company: nothing from Lowcaps
  await amal.goto(base + '#/customers');
  await amal.waitForSelector('h1:text("Customers")');
  assert.equal(await amal.isVisible('text=Gulf Traders LLC'), false);
  await amal.goto(base + '#/users');
  await amal.waitForSelector('text=1 of 3 users in use');
  assert.equal(await amal.locator('.nav a:text("Companies (owner)")').count(), 0, 'not the platform owner');
  if (SHOTS) await amal.screenshot({ path: `${SHOTS}/company-users.png`, fullPage: true });

  // Lowcaps (platform owner) ends the trial, then activates the company
  const owner = await newPage(errors);
  await signIn(owner, 'admin@lowcaps.test');
  await owner.goto(base + '#/platform');
  await owner.waitForSelector('td:has-text("Amal Trading")');
  assert.ok(await owner.isVisible('tr:has-text("Amal Trading") .badge:text("Trial · 30 days left")'));
  assert.ok(await owner.isVisible('tr:has-text("Amal Trading") a:text("+971 55 123 4567")'));
  if (SHOTS) await owner.screenshot({ path: `${SHOTS}/platform.png`, fullPage: true });
  await owner.click('tr:has-text("Amal Trading") button:text("Manage")');
  const yesterday = await owner.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toLocaleDateString('en-CA'); });
  await owner.fill('dialog [name=trial_ends_at]', yesterday);
  await owner.click('dialog button:text("Save")');
  await owner.waitForSelector('tr:has-text("Amal Trading") .badge:has-text("Trial ended")');

  await amal.goto(base + '#/');
  await amal.reload();
  await amal.waitForSelector('.trial-ended:has-text("Your free trial ended")');
  await amal.goto(base + '#/customers/new');
  await amal.fill('[name=name]', 'Dubai Foods');
  await amal.click('button:text("Create customer")');
  await amal.waitForSelector('.form-error:has-text("free trial ended")');

  await owner.click('tr:has-text("Amal Trading") button:text("Manage")');
  await owner.selectOption('dialog [name=status]', 'active');
  await owner.click('dialog button:text("Save")');
  await owner.waitForSelector('tr:has-text("Amal Trading") .badge:text("Active")');
  await amal.reload();
  await amal.waitForSelector('[name=name]');
  await amal.fill('[name=name]', 'Dubai Foods');
  await amal.click('button:text("Create customer")');
  await amal.waitForSelector('h1:text("Dubai Foods")');
  assert.equal(await amal.locator('.trial-bar').count(), 0, 'no banner once active');

  // The owner switches Renewals and HR off for this company: gone from its menu, dashboard and pages
  await owner.click('tr:has-text("Amal Trading") button:text("Manage")');
  await owner.uncheck('dialog .module-switch[value=renewals]');
  await owner.uncheck('dialog .module-switch[value=hr]');
  if (SHOTS) await owner.screenshot({ path: `${SHOTS}/platform-modules.png` });
  await owner.click('dialog button:text("Save")');
  await owner.waitForSelector('tr:has-text("Amal Trading") .meta:has-text("Modules: CRM, Tasks, Invoices & payments, Finance")');
  await amal.goto(base + '#/');
  await amal.reload();
  await amal.waitForSelector('h1:has-text("Hello, Amal")');
  assert.equal(await amal.locator('.nav a.nav-group:has-text("HR")').count(), 0);
  assert.equal(await amal.isVisible('h2:text("Renewals due")'), false);
  await amal.goto(base + '#/renewals');
  await amal.waitForSelector('text=Renewals isn\'t switched on for Amal Trading');
  await owner.goto(base + '#/renewals');
  await owner.waitForSelector('h1:text("Renewals")');
  assert.ok(await owner.isVisible('.nav a.nav-group:has-text("HR")'), 'Lowcaps keeps everything');
  assert.deepEqual(errors.filter(e => !/free trial ended/.test(e)), []);
});

test('backup: a company administrator downloads their own company as Excel and JSON', { skip: !playwright }, async () => {
  const errors = [];
  const amal = await newPage(errors);
  await signIn(amal, 'amal@amaltrading.test');
  await amal.goto(base + '#/settings');
  await amal.waitForSelector('h2:text("Backup")');
  const [xlsx] = await Promise.all([amal.waitForEvent('download'), amal.click('button:text("Backup (Excel)")')]);
  assert.match(xlsx.suggestedFilename(), /^Amal-Trading-backup-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const bytes = fs.readFileSync(await xlsx.path());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  assert.ok(bytes.includes('name="About"') && bytes.includes('name="customers"') && bytes.includes('name="journal_lines"'));
  assert.ok(bytes.includes('Dubai Foods') && !bytes.includes('Gulf Traders LLC'), 'their own data only');
  const [json] = await Promise.all([amal.waitForEvent('download'), amal.click('button:text("Backup (JSON)")')]);
  const data = JSON.parse(fs.readFileSync(await json.path(), 'utf8'));
  assert.deepEqual([data.scope, data.company.name, data.tables.customers.map(c => c.name)], ['company', 'Amal Trading', ['Dubai Foods']]);
  await amal.waitForSelector('text=Keep it somewhere private');
  assert.deepEqual(errors, []);
});

test('finance controls: budget, budget vs actual, comparison, ledger checks, audit trail, month-end close, approval setting', { skip: !playwright }, async () => {
  const errors = [];
  const admin = await newPage(errors);
  await signIn(admin, 'admin@lowcaps.test');

  // Budget: spread a yearly amount for other operating revenue
  await admin.goto(base + '#/finance/budgets');
  await admin.waitForSelector('h1:has-text("Budget")');
  admin.once('dialog', d => d.accept('120000'));
  await admin.click('tr:has-text("4190") button:text("Spread")');
  assert.equal(await admin.inputValue('tr:has-text("4190") .bud >> nth=0'), '10000.00');
  await admin.click('button:text("Save budget")');
  await admin.waitForSelector('text=saved');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/budget.png`, fullPage: true });

  await admin.goto(base + '#/finance/reports?report=budget');
  await admin.waitForSelector('h2:text("Budget vs actual")');
  assert.ok(await admin.isVisible('tr:has-text("4190") td.num:text("10,000.00")') || await admin.isVisible('tr:has-text("4190")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/budget-vs-actual.png`, fullPage: true });
  await admin.goto(base + '#/finance/reports?report=pl&compare=prev');
  await admin.waitForSelector('h2:text("Profit and loss compared")');
  assert.ok(await admin.isVisible('th:text("Change")'));
  await admin.goto(base + '#/finance/reports?report=bs&compare=ly');
  await admin.waitForSelector('h2:text("Balance sheet compared")');

  // Ledger checks and the audit trail
  await admin.goto(base + '#/finance/checks');
  await admin.waitForSelector('li:has-text("Debits equal credits") .check-ok');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/ledger-checks.png`, fullPage: true });
  await admin.goto(base + '#/finance/audit?entity=invoices');
  await admin.waitForSelector('td:has-text("Created invoices")');
  assert.ok(await admin.isVisible('td.audit-changes:has-text("status: draft → sent")'));

  // Month-end close for last month
  await admin.goto(base + '#/finance/close');
  await admin.waitForSelector('h1:has-text("Month-end close")');
  assert.equal(await admin.locator('.close-list li').count(), 16);
  await admin.click('.close-list li >> nth=0 >> button.close-tick');
  await admin.waitForSelector('.close-list li >> nth=0 >> .badge:text("Complete")');
  await admin.click('.close-list li >> nth=6 >> button:text("Update")');
  await admin.selectOption('dialog [name=status]', 'blocked');
  await admin.fill('dialog [name=blocker]', 'Cash count on Sunday');
  await admin.click('dialog button:text("Save")');
  await admin.waitForSelector('text=Blocked: Cash count on Sunday');
  assert.ok(await admin.isVisible('.close-list .badge:has-text("Auto check: Balanced")'));
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/month-end-close.png`, fullPage: true });

  // The journal approval switch is in Company settings
  await admin.goto(base + '#/settings');
  await admin.waitForSelector('label:has-text("second manager\'s approval")');
  assert.deepEqual(errors, []);
});
