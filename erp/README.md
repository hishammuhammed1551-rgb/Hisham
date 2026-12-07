# Lowcaps ERP

ERP for Lowcaps and, from version 2.0, for other companies on a **free 30-day trial**: each company signs up, sets itself up and works with its own data, completely separate from every other company. It has a full CRM (leads, opportunities and sales pipeline, quotations, work confirmation, follow-ups, CRM reports), Tasks, Invoices, Payments, Renewals, HR and a complete Finance module (general ledger; payables and VAT; receivables, bank reconciliation and petty cash; management reports, recurring journals, accruals and prepayments).

It runs on **Supabase** (database and sign-in) and **GitHub Pages** (the pages), both free. There is no server to run or maintain.

**To put it online, follow [`SUPABASE-SETUP.md`](SUPABASE-SETUP.md).**

## What it does

- **Menu.** One section per module: **CRM**, **Operation** (tasks, renewals, invoices, payments), **Finance** (managers), **HR** and **Settings** (Types; Users and Company settings for admins). Clicking a section opens it at its main page and shows its pages; the others fold away. Clicking the section you're in folds or unfolds it.
- **Companies (version 2.0).** Anyone can open the ERP's link and **Create an account** (name, email, mobile number, password; Supabase emails a link to confirm the email). After signing in they **set up their company** (name, legal name, industry, emirate, address, phone, TRN and VAT registration, how many people will use it) and get a 30-day free trial with everything ready: the standard UAE chart of accounts, types of work, departments, renewal types and lost reasons. They become its administrator.
  - **Each company only ever sees its own data**, enforced by the database itself (every row carries its company, and row level security only returns the signed-in person's company's rows), and numbers its own documents (each starts at INV-2026-0001, JV-2026-0001…). Lowcaps is company 1 with everything it had before.
  - **Users:** the administrator **invites** people by email with a role, up to the company's number of users; when an invited person signs up with that email they join the company straight away (someone who had already signed up joins at once). Admins change roles or take access away under **Users**.
  - **Backup:** administrators download all of their company's data from **Company settings → Backup**, as Excel (an About sheet and one sheet per table) or JSON (the complete copy, for restoring). Only their own company's data is ever included. The platform owner can also back up all companies at once from **Companies (owner)**. For a full copy of the database itself, use `pg_dump` (see `SUPABASE-SETUP.md`).
  - **After the trial** the company can still sign in, see and export everything, but nothing can be added or changed until it is extended or activated. A banner shows the days left and when it has ended.
  - **Companies (owner)** (Settings, for Lowcaps' administrators only): every company with its owner's name, email and mobile, status and trial end, users and activity; **Manage** extends a trial, activates (paying), suspends (no access), changes the number of users, and switches **modules** on or off for that company (CRM, Tasks, Renewals, Invoices & payments, Finance, HR; all on by default). A module that is off disappears from that company's menu, dashboard and customer pages, and its pages say it isn't switched on; Customers stay available (under Operation when CRM is off). You never see inside other companies' data.
- **Accounts and roles.** Each person's role in their company:
  - **Team member:** sees everything, adds and edits leads and customers, logs activity, comments on any task, and moves the status of tasks assigned to them.
  - **Manager:** everything a team member can do, plus creating, assigning, editing and deleting tasks, managing the **Types of work** list, and deleting customers.
  - **Administrator:** everything, plus managing users.
  - **Employee (HR only):** only the HR section: their own attendance, leave, payslips and record, and colleagues' basic contact details.
- **Tasks.** A manager creates a task (title, customer, type of work, description, due date, priority) and assigns it to someone. It moves through New → In progress → Waiting → Done (or Cancelled), with a history of comments, status changes and re-assignments. Tasks show on a Tasks page (filter by status, person, type of work), on each customer's page, and as **My tasks** on the dashboard.
- **Invoices.** When a manager creates a task for a customer, the ERP goes straight on to a **proforma invoice** (`PRO-2026-0001`). When the task is marked complete, its page and the dashboard prompt for the final **tax invoice** (`INV-2026-0001`), pre-filled from the proforma's charges.
  - Each charge line is 5% VAT, 0% (zero-rated, e.g. international transport), exempt, or no VAT (disbursements such as customs duty paid on the customer's behalf). Totals and VAT are calculated in the database.
  - Invoices are downloaded as PDF (built in the browser) and emailed from your own mailbox: **Email to customer** opens Gmail or your email app with the customer's address, subject and message filled in; attach the PDF, send, then click **I've sent it**.
  - Status: Draft → Sent → Paid, or Cancelled. Sent invoices can't be edited; cancel and re-issue instead. Numbers are never reused and restart each year.
- **Payments.** Managers record money received against an invoice by **bank transfer, cash or cheque**, in full or in parts; the invoice shows Total / Paid / Balance and turns **Paid** by itself when the balance reaches zero.
  - Cheques (including post-dated) keep their number, bank and date, and are marked **Cleared** or **Bounced**; a bounced cheque puts the amount back on the balance.
  - Payments taken against a proforma (advances) move to the tax invoice when it's created.
  - A tax invoice with a balance after its due date shows as **Overdue** (in red, with days late) on the invoice, the invoice list, the customer's page and the dashboard's **Money owed to us**; **Payment reminder** emails the customer from your own mailbox with the PDF showing the balance due.
  - The **Payments** page lists everything received, with filters for method and for cheques not yet cleared.
  - Lowcaps' name, address, TRN and bank details come from **Company settings** (admins) and are copied onto each invoice when it's saved. Tax invoices can't be created until the TRN is filled in.
  - Managers and admins create and send invoices; team members can view them.
- **Renewals.** Recurring services per customer (VAT return every 3 months, trade license every year, residence visa every 2 years…), each with what it's for (e.g. an employee's name or a license number), the next due date, when to start reminding, and who looks after it.
  - The dashboard's **Renewals due** list shows everything inside its reminder period or overdue (red), so nothing is missed.
  - **Remind customer** opens Gmail or your email app with a reminder filled in and records when the customer was reminded.
  - **Mark as renewed** moves the due date on by the repeat period (or to a date you choose) and keeps a history.
  - Managers can **Create task** from a renewal to hand the work to a team member; from there the usual task → proforma → tax invoice flow applies.
  - Renewal types and their default period and reminder are edited by managers under **Types**. Anyone with access can add renewals; managers can delete them (others can **Stop** one instead).
- **Finance (phase 1).** Double-entry accounting for managers and admins; financial year January–December.
  - **Chart of accounts:** a standard UAE chart for a logistics/clearing company (bank, cash, cheques in hand, receivables, disbursements recoverable, VAT input/output, customer advances, payables, capital, revenue by service, cost of sales, expenses). Admins add, rename or switch off accounts; the accounts automatic postings use are protected.
  - **Every entry must balance** (debits = credits), enforced by the database when the entry is saved.
  - **Automatic postings:** a tax invoice when sent (Dr receivables / Cr revenue by type of work / Cr VAT output; out-of-scope disbursement lines credit "Customs duty & disbursements recoverable"); a payment when recorded (Dr the bank or cash account it was received into / Cr receivables); cheques via "Cheques in hand" until cleared, back to receivables if bounced; proforma advances in "Customer advances" until the tax invoice is issued. Cancelling an invoice or deleting a payment reverses its postings. Invoices and payments from before the finance module are posted once when `schema.sql` runs.
  - **Journal entries:** general, adjustments, accruals and prepayments (optionally reversed automatically on a date), opening balances (difference to opening balance equity in one click), reversal of any manual entry. Customer can be set on receivable lines.
  - **Bank & cash:** balances per bank account, cash box and cheques in hand; money in, money out (e.g. expenses, or customs duty paid for a customer to 1300), transfers between accounts.
  - **Reports:** trial balance (opening, movements, closing), profit and loss, balance sheet (checks assets = liabilities + equity), account ledger with running balance and drill-down to each entry and its invoice; Excel (CSV) and PDF export.
  - **Closing the books:** admins set a date up to which nothing can be posted.
- **Finance (phase 2): payables and VAT.**
  - **Suppliers:** name, TRN, contact, payment terms and the usual expense account; each supplier's page shows what is owed, bills, payments and a **statement of account** (Excel/PDF).
  - **Bills (purchase invoices) and supplier credit notes:** saved as drafts, then **posted** (Dr expense or asset / Dr VAT input / Cr payables). Each line has an account and a VAT treatment: 5%, zero-rated, exempt, out of scope, or **reverse charge** for imported services or goods (the 5% is self-accounted: VAT output and, if recoverable, VAT input). Untick **Recov.** for VAT that can't be reclaimed; it is added to the cost. The same supplier invoice number can't be entered twice. Cancelling a posted bill reverses its entry.
  - **Payment vouchers:** pay one or several bills in full or in part from a bank or cash account; anything not allocated stays as an **advance** to the supplier and can be applied to a later bill, as can a credit note. Vouchers download as PDF with signature lines; voiding one reverses its entry.
  - **Payables ageing** (Reports): not yet due, 1–30, 31–60, 61–90 and over 90 days past due, per supplier.
  - **VAT return:** for any period (quarter buttons), the FTA VAT 201 boxes 1–14 from sales invoices and bills, checked against the VAT accounts in the ledger, with the **VAT ledger** (every transaction, party TRN and box) to export as supporting documents. **Record this VAT return in the books** moves VAT output and input into "VAT payable to FTA".
- **Finance (phase 3): receivables, bank and petty cash.**
  - **Credit notes:** from a sent tax invoice, **Credit note** opens a tax credit note pre-filled with the invoice's lines (change quantities or prices, or remove lines; a reason is required). It can't credit more than the invoice total less earlier credit notes. **Issue** posts it (Dr income / Dr VAT output / Cr receivables), takes it off the invoice balance, and puts it in the VAT return as negative sales. Download as PDF ("TAX CREDIT NOTE") and email from your mailbox. Credit left over can be applied to another invoice.
  - **Receipt vouchers** (`RV-2026-0001`): money from a customer by transfer, cash or cheque, set against one or several tax invoices in full or in part ("Fill oldest first"); anything left is held as a **customer advance** and can be applied to a later invoice from its page. Cheques sit in "Cheques in hand" until **Cleared**; **Bounced** (or **Void**) undoes everything the receipt did. Receipt PDF with signature lines. (Recording a payment directly on an invoice still works as before.)
  - **Statement of account** per customer (from the customer's page): every invoice, payment, credit note and receipt with a running balance, unpaid invoices with days late, and unused advances; **Statement PDF** on your letterhead with payment details, and **Email statement**.
  - **Receivables ageing** (Reports): not yet due, 1–30, 31–60, 61–90 and over 90 days, per customer, with unused advances and credits.
  - **Recurring invoices:** a customer, lines and how often (monthly to yearly). When due, **Create due invoices** (also offered on the Finance overview) makes draft tax invoices, catching up missed periods; `{period}` in a description becomes the month, e.g. "Warehousing for November 2026". An end date stops it.
  - **Bank reconciliation:** **Import statement** reads the bank's CSV (pick the date, description, amount or debit/credit and balance columns; UAE day/month/year dates; lines already imported are skipped). **Match automatically** pairs bank lines with ledger entries of the same amount within 10 days; others are matched by hand, or **Record** adds the entry (bank charges, interest) and matches it. The summary shows book balance, items not yet on the statement, items not yet in the books, and the difference to the statement balance.
  - **Petty cash:** **Top up** from the bank, **+ Expense** with payee, account and the amount paid including VAT; recoverable VAT (with a proper receipt) goes to VAT input and box 9 of the VAT return, otherwise it's part of the cost. Balance, spending and top-ups for any period, export, and the cash book.
- **Finance (phase 4): management reports and period-end.**
  - **Profitability** (Reports) by client, by service (type of work) or by department: revenue, direct costs, gross profit and margin, other expenses, net profit; it always adds up to the profit and loss. Invoices and credit notes are tagged automatically (customer, the task's type of work and its department, also for invoices posted before this version). Costs count where a bill (Profitability box on the bill form), journal, recurring journal, schedule or petty cash expense is given a client, service or department; the rest shows as "Not assigned".
  - **Departments** are managed on the **Types** page (standard ones: Freight forwarding, Customs clearance, Transport, PRO services, Administration); each type of work belongs to one.
  - **Cash flow statement** (Reports, indirect method): profit, non-cash items (depreciation, end of service provision), changes in receivables, payables, VAT and advances, investing (fixed assets) and financing (capital, loans); checked against the cash and bank balances. Opening balance entries count as cash at the start.
  - **Detailed trial balance:** tick "Show customers and suppliers" on the trial balance to see receivables, advances and payables broken down per customer and supplier.
  - **Recurring journals:** the same entry every month, quarter or year (depreciation, rent accruals, loan instalments), posted when due with "Post due entries" (also on the Finance overview); `{period}` in the description becomes the month. Each posted entry can be reversed like any manual entry.
  - **Accruals & prepayments:** a prepayment (e.g. a year of insurance paid in advance to "Prepaid expenses") or an accrual (e.g. the audit fee built up in "Accrued expenses") is spread over its months; each ended month is posted at the month end with one click, the schedule shows what is still prepaid or to accrue, and any month can be undone.
  - **Excel export:** every report, ledger, statement, schedule and the VAT return downloads as a real Excel workbook (.xlsx, numbers as numbers), as well as CSV and PDF.
- **Finance controls** (built with the methods of Anthropic's finance plugin: close management, variance analysis, financial statements, reconciliation, journal entries, audit support):
  - **Month-end close** (Finance → Month-end close): a 16-task checklist for each month, by working day after month end (record receipts and payments, recurring journals, accruals and prepayments, recurring invoices, payslips, bank reconciliation, petty cash count, no drafts left, overdue receivables, accrued costs, ledger checks, trial balance, budget and variance review, VAT return at quarter end, statements review, lock). Tasks the ERP can verify show an **automatic check** (green when done, red with what's missing). Each task has an owner, a status (including Blocked with the reason) and notes; an administrator **finishes the close**, which locks the books to the month end. Recent months show their progress.
  - **Budgets** (Finance → Budgets): monthly amounts per income and expense account, typed in, spread evenly from a yearly figure, or copied from last year's actuals plus or minus a percentage.
  - **Budget vs actual** (Reports): actual, budget, variance and % per account and for revenue, gross profit, expenses and net profit, with last year alongside. Variances over the thresholds in Company settings (default 10% and AED 1,000) are highlighted green (better for profit) or red (worse).
  - **Comparisons** (Reports → Profit & loss / Balance sheet → Compare): against the previous period, the same period last year, or (P&L) the budget, with change and %, big changes highlighted.
  - **Ledger checks** (Finance → Ledger checks): debits equal credits; receivables agree with unpaid invoices less unused credit notes; customer advances with unused receipts; payables with unpaid bills; cheques in hand with cheques not cleared; the VAT accounts with this quarter's VAT return; each bank account with its imported statement; cash boxes not below zero; no old drafts. Manual journals on control accounts are shown separately.
  - **Audit trail** (Finance → Audit trail): every creation, change and deletion of journals, invoices, payments, bills, payment vouchers, receipts, credit notes, petty cash, accounts, company settings, users, employee records, payslips, approvals and closes, with who, when and exactly what changed (old → new). Kept by the database; nobody can edit it.
  - **Journal approval** (Company settings → Finance controls): when on, manual journals are submitted and posted only once a different manager or administrator approves them (Finance → Journal approvals); rejecting needs a reason.
- **HR.**
  - **Employee records:** job (employee no., designation, department, joining date), contact, personal and emergency details, documents (Emirates ID, passport, visa with expiry warnings), bank and monthly salary package, leave entitlement. Managers and admins see and edit everyone's full record; everyone else sees their own in full and only name, designation, department, email and phone of colleagues.
  - **Attendance:** **Sign in** on arrival and **Sign out** when leaving. The location is recorded; away from the office (or with location off) a **remark is required** saying why. Managers see the whole team for any day (on time, late, on leave, not signed in, where they signed in from, remarks) and can correct mistakes.
  - **Leave:** annual and medical leave requests (counted in working days, skipping the weekend days set in Company settings) go to a manager for approval. Everyone sees their entitlement, taken, waiting and remaining days. Managers can't approve their own leave.
  - **Payslips:** managers create the month's payslips for everyone from their salary packages in one click, adjust overtime, bonus and deductions, and publish; employees see and download only their own published payslips (PDF).
  - Office location, "counts as at office" radius, work start time (for late), weekend days and default leave days are set by admins under **Company settings**.
- **CRM** (its own section in the menu; for everyone except HR-only employees):
  - **CRM dashboard:** open leads and new this month, pipeline value (and weighted by chance of winning), quotations awaiting a reply, won this year with the conversion rate, your follow-ups due, pipeline by stage, recently won.
  - **Leads:** new enquiries captured in one form (company, contact person, source, what they need, estimated value, salesperson, first follow-up). A lead becomes a customer when work is confirmed; one that won't go ahead is **marked as lost** with a reason and can be reopened.
  - **Contacts:** every contact person across leads and customers, searchable, with export.
  - **Follow-ups:** calls, meetings, emails and reminders, given to anyone in the team; mine or everyone's, overdue / today / next 7 days / later / done, with the contact's phone to call.
  - **Opportunities:** a potential job for a lead or customer: service, estimated value, chance of winning, expected close date, salesperson, with its own history.
  - **Sales pipeline:** a board with New, Contacted, Quotation sent, Negotiation, Won and Lost; drag a card to move it (or use its menu on a phone). Losing needs a reason.
  - **Quotations** (`QUO-2026-0001`): services and fees with VAT, validity and standard terms (Company settings), PDF and email from your mailbox. Sending one moves the opportunity to "Quotation sent". **Revise fees** creates `QUO-2026-0001-R1` for negotiation; the earlier one is marked revised. A rejected quotation records the reason.
  - **Work confirmation:** when the customer accepts, a manager clicks **Confirm work**, records how (email, signed quotation, LPO with its number, WhatsApp, phone, in person) and by whom; the opportunity is won, the lead becomes a customer, and the job (task, assigned to someone) and a draft proforma invoice with the quotation's lines are created.
  - **Lost leads:** lost leads and opportunities for any period, with reasons and values; the list of reasons is edited on the Types page.
  - **CRM reports:** conversion (leads, opportunities, quotations, won, lost; win rate and quotation success), salesperson performance (leads, opportunities, quotations, won value, win rate, open pipeline, activities, overdue follow-ups), lead sources, services and lost reasons; Excel, CSV and PDF.
- **Customers.** Company or individual, status (lead / active / inactive), UAE TRN (checked as 15 digits), contact details, address, how they found Lowcaps, which services they want (shipping, clearing, customs), notes, and the staff member who owns the account.
- **Contacts.** Several people per customer, one marked as the main contact.
- **Activity log.** Notes, calls, meetings and emails on each customer, plus follow-ups with a due date that can be marked done.
- **Dashboard.** Active customers, open leads, customers assigned to you, new this month, overdue follow-ups, follow-ups due this week, and recent activity.
- **Search and filters** across names, email, phone, TRN, city and contact people; filter by status and owner; **export to CSV** (opens in Excel).

Deleting a customer also deletes its contacts and activity log; its tasks are kept without a customer. Team members can delete only their own activity entries.

## How it's built

```
erp/
  index.html, app.css, app.js   # the ERP pages (plain HTML/CSS/JS, same brand colours as the website)
  config.js                     # your Supabase project URL and public key
  vendor/                       # Supabase, jsPDF and jspdf-autotable browser builds (kept here, no CDN needed)
  supabase/schema.sql           # the whole database: tables, rules and permissions
  dev/                          # local test setup (not needed to run the ERP)
```

**Security model.** The browser never touches the tables directly. Every action calls a function in `schema.sql` (for example `save_customer` or `delete_customer`). Each function checks who is signed in, whether their account has access, and whether they're an admin, and validates the input. Direct table access is revoked and row level security is on, so the public key in `config.js` can't reach the data any other way. The pages never insert user data as HTML, and send a strict Content-Security-Policy.

## Testing locally

`dev/` runs the ERP against a real local PostgreSQL 16 loaded with `schema.sql`, plus a small stand-in for Supabase's sign-in and function-call endpoints. Requires Node.js 22 and PostgreSQL 16 server binaries (`/usr/lib/postgresql/16/bin`, or set `PG_BIN`).

```bash
cd erp/dev
npm install
npm test        # database/permission tests via supabase-js, plus browser tests if Playwright is installed
npm start       # try it at http://127.0.0.1:8787/erp/ (the first account becomes admin; data is temporary)
```

The stand-in is for testing only; the real thing is Supabase.
