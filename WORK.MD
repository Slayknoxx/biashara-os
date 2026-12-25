# BiasharaOS — Work Log by Phase

This document records the changes made across the project in phases, with the main files touched and the verification performed.

---

## Phase 1 — Backend API & Data Model Alignment

Brought the Prisma schema and module APIs in line with the data-entry forms used by the frontend, added missing tenant scoping, and implemented real persistence for previously stubbed modules.

### Database schema (`backend/prisma/schema.prisma`)
- Added `Account`, `Tax` and `Lead` models and relations on `Tenant`.
- Extended `Employee` with `firstName`, `lastName`, `nationalId`, `gender`, `dob` and `employmentType`.
- Extended `FeeStructure` with `transport`, `uniform` and `pta`; added `paymentMode` to `FeePayment`.
- Extended `Invoice` with `customerId`, `amountPaid`, `balance`, `invoiceDate`, `notes` and the `PARTIAL` status.
- Extended `Customer` with `customerType`, `county`, `totalRevenue` and invoice relations.
- Extended `Supplier` with `code`, `contactName` and `paymentTerms`.
- Updated `PurchaseOrder`/`PurchaseOrderItem` (`poNumber`, `taxAmount`, `orderDate`, `expectedDate`, nullable product reference).
- Updated `Product`, `Sale`, `SaleItem` and `StockMovement` fields/enums for full retail and inventory support.
- Added `Bundle` and `SubscriptionBundle` models and linked them to `Subscription`.

### Backend routes
- **Auth** (`backend/src/routes/auth.js`, `backend/src/middleware/auth.js`): consistent JWT secret/token payloads, login returns tenant details, safe user object without password, tenant bootstrap on registration, and forgot-password endpoint.
- **Retail** (`backend/src/routes/retail.js`): tenant-scoped product CRUD, stock adjustment with movement types, sales with stock validation/deduction, VAT totals, receipt numbers, credit sales and refunds.
- **Inventory** (`backend/src/routes/inventory.js`): tenant-scoped products, suppliers, warehouses, purchase orders and receiving; all stock adjustment types supported; opening stock records a stock movement.
- **CRM** (`backend/src/routes/crm.js`): replaced static demo data with database-backed customers, leads and invoices (create/update/delete/list, tenant-scoped, duplicate checks).
- **Finance** (`backend/src/routes/finance.js`, `backend/src/routes/expenses.js`): chart of accounts CRUD with duplicate-code handling, expenses CRUD/filtering, and tenant-scoped deletion.
- **Schools** (`backend/src/routes/schools.js`): student registration/edit, fee structures (plural and legacy singular routes), fee payments, defaulters, stats and reminders.
- **Rentals** (`backend/src/routes/rentals.js`): properties, units, leases, rent payments, defaulters, stats, reminders and lease termination; tenant-scoped.
- **Payroll** (`backend/src/routes/payroll.js`): employee CRUD, tax calculator (`POST /calculate`), payroll runs with payslips, approve, disburse, payslips and P9; allowance normalization and tenant checks.
- **Dashboard / Invoices** (`backend/src/routes/dashboard.js`, `backend/src/routes/invoice.js`): real aggregate dashboard statistics, low-stock and receivables data, and full invoice creation/mark-paid logic.
- **Integrations** (`backend/src/integrations/africastalking/notifications.js`): SMS degrades gracefully with `SMS not configured` when credentials are missing instead of failing at startup.
- **App wiring** (`backend/src/app.js`): allowed CORS origins for local dev and deployed frontend, added `PATCH` to allowed methods, protected CRM/api routes, removed duplicate route mounts, and seeded the bundle catalog on startup.
- **Container** (`Dockerfile`): health check uses `127.0.0.1` for reliable in-container checks.

### Frontend cleanup
- Wrapped async `load()` calls in block-bodied `useEffect` hooks across CRM, Finance, Rentals, Schools and Reports to avoid returning a Promise from an effect.

---

## Phase 2 — Modular Subscription Bundles & Module Gating

Replaced fixed plans with independently selectable module bundles while keeping legacy plan labels compatible.

### Bundle catalog and rules
- Added `backend/src/lib/bundles.js`:
  - **Retail & POS** — KES 2,500/month (`retail`)
  - **HR & Payroll** — KES 2,000/month (`payroll`)
  - **Rentals** — KES 1,500/month (`rentals`)
  - **Schools** — KES 3,000/month (`schools`)
  - **10% discount** when 3 or more bundles are selected in one checkout.
  - **14-day free trial** includes all bundles.
  - Legacy plan backfill mapping for existing tenants.
- Added `backend/src/routes/bundles.js` (public catalog endpoint) and `backend/src/middleware/moduleAccess.js` (blocks module routes with `403 BUNDLE_REQUIRED` when the tenant's subscription lacks the module).
- `GET /api/subscription/status` now returns active bundles, available modules, trial/expiry state and discount rule.
- `POST /api/subscription/pay` accepts `bundleIds` (or legacy `plan`), prices the selection with the multi-bundle discount, and records purchased bundles on the subscription.

### Frontend
- Registration page (`frontend/src/pages/auth/Register.jsx`) now loads the bundle catalog and explains the all-bundles 14-day trial instead of selecting a fixed plan.
- Auth store (`frontend/src/lib/store.js`) tracks subscription `access`.
- Layout (`frontend/src/components/layout/Layout.jsx`) loads subscription status and hides module navigation entries not included in the tenant's access.
- Dashboard (`frontend/src/pages/dashboard/Dashboard.jsx`) shows a trial/subscription CTA linking to billing.

---

## Phase 3 — Billing UI & Platform M-Pesa Checkout

- Reworked Settings → Billing & Plan (`frontend/src/pages/settings/SettingsPage.jsx`) to show current subscription/trial state, included bundles, expiry messaging, bundle picker with live subtotal/discount/total, and an M-Pesa checkout form.
- Subscription collections use the platform shortcode (`MPESA_SUBSCRIPTION_SHORTCODE` / `MPESA_SUBSCRIPTION_PASSKEY`, falling back to `MPESA_SHORTCODE` / `MPESA_PASSKEY`), so new tenants can subscribe before configuring their own tenant M-Pesa credentials.
- Frontend no longer blocks payment when a tenant shortcode is missing.
- Documented the optional subscription shortcode variables in `.env.example`.

---

## Phase 4 — QA Audit & Data-Entry Fixes

Tested every data-entry form payload against the running API: HR & Payroll, Retail & POS, Inventory, CRM, Finance, Schools, Rentals, Auth and Settings.

### Fixes
- **HR & Payroll empty-state UX** (`frontend/src/pages/payroll/PayrollPage.jsx`, `backend/src/routes/payroll.js`):
  - Detected the cause of the reported error: clicking **Run Payroll** before adding employees returned `400 No active employees`.
  - The Payroll Runs tab now loads active employees, disables **Run Payroll** when there are none, and shows an amber onboarding notice with an **Add Employees** button.
  - The failure modal now presents an actionable "Add Employees First" message with navigation to the Employees tab.
  - Backend error message now tells the user where to add employees.
- **Settings → Business Profile save** (`frontend/src/pages/settings/SettingsPage.jsx`, `backend/src/routes/auth.js`):
  - Added authenticated `PATCH /api/auth/profile` endpoint with validation for business name/email and tenant updates.
  - Profile form now persists changes, updates the auth store/sidebar immediately, and surfaces real API errors instead of showing a false success toast.
- **Verified working flows:** employee add/edit/calculate/run/payslips/P9; retail product/stock/sale/refund; inventory product/stock/supplier/PO; CRM customers/leads; finance expenses/accounts/reports; schools students/fees/payments; rentals properties/units/leases/payments/termination; registration/login/profile.
- Temporary QA tenants and test data were removed after testing.

---

## Phase 5 — Global Form Modal Overlay Fix

- Removed `forwards` fill-mode from the animation utility classes in `frontend/src/index.css` (`.anim-up`, `.anim-in`, `.anim-scale`, `.anim-left`).
- Root cause: `.anim-up` on the content wrapper kept a `transform` after the entrance animation, creating a containing block for `fixed inset-0` modals. This left part of the viewport undimmed/white when opening data-entry forms.
- Because the fix is global, all form modals across Payroll, Retail, Inventory, CRM, Finance, Schools, Rentals, Settings and shared UI now cover the full viewport.

---

## Build & Verification

- Backend rebuilt and restarted with Docker Compose (`docker compose up --build -d api`); API health confirmed.
- Frontend production build verified with `npm run build` in `frontend/`.
- All QA requests exercised against `http://localhost:3001/api` with the same payloads the UI sends.

## Phase 6 — Schools Module Removed (Local-Only Branch)

Created the `no-school-module` branch, which removes the Schools module from the application while keeping it intact on `main`.

### Removed from the branch
- Backend: `backend/src/routes/schools.js`, `backend/src/routes/school.js`, `backend/src/modules/schools/feeReminders.js`.
- Frontend: `frontend/src/pages/schools/SchoolsPage.jsx`.
- Prisma schema: `Student`, `FeeStructure` and `FeePayment` models and the `Tenant.students` relation.
- App wiring: `/api/schools` route mount and the monthly fee-reminder cron in `backend/src/app.js`.
- Bundles: the **Schools** bundle was removed from `backend/src/lib/bundles.js` (legacy `SCHOOLS` catalog rows are deactivated at startup); legacy plan module lists no longer include `schools`.
- Revenue/reporting: school fee aggregates and UI cards removed from `dashboard`, `finance`, `expenses`, `Dashboard.jsx` and `FinancePage.jsx`.
- Notifications: fee balance/receipt SMS templates removed.
- Frontend routing/navigation: Schools route, sidebar item and trial copy reference removed.

### Local backup
- The original module files and pre-removal versions of every modified file were copied to `E:\biashara-os-school-module-local\` (outside the repository, not committed or pushed), with a `README.md` explaining the layout and restore steps.
- The full Schools module also remains available on the `main` branch.

## Phase 7 — POS Cashier Accounts (Employee POS Access)

Added POS-only user accounts so a business owner can give an employee a separate login to make sales from another computer while keeping all other modules admin-only.

### Backend
- Added `CASHIER` to the `UserRole` enum and linked `Sale.cashierId` to the user who made the sale.
- Added `backend/src/routes/users.js` (`/api/users`): OWNER/MANAGER can list, create, edit, disable/enable and reset passwords for POS cashier logins under the same tenant.
- Added role guards (`denyCashier`, `requireRoles`) and blocked POS users from dashboard, inventory, CRM, finance, payroll, rentals, reports, expenses, suppliers, invoices, subscription and profile endpoints.
- POS cashiers can only call `GET /api/retail/products`, `POST /api/retail/sales` and `GET /api/customers`; product management, refunds, sales history and reports are blocked with `403`.
- Login rejects disabled accounts.

### Frontend
- Login redirects POS cashiers directly to `/retail`.
- Admin-only routes redirect POS cashiers back to the Point of Sale.
- Sidebar shows only **Point of Sale** for cashiers, with no dashboard data, integrations, notifications or back-office links; cashiers can log out from the sidebar.
- Retail page hides product management, sales history and reports tabs for cashiers.
- Sales history (admin view) shows the cashier who made each sale.
- Settings now has a **POS Users** tab for OWNER/MANAGER to create a cashier login, disable/enable it and reset its password.

## Phase 8 — POS Module Audit & Fixes

Audited the full Point of Sale module (products, POS terminal, sales history, refunds, reports) and fixed the following:

### Product creation / SKU handling
- SKU uniqueness is now scoped per business tenant instead of globally, so another business can no longer block a SKU. Deleted products no longer reserve their SKU forever.
- Duplicate SKU checks are case-insensitive and trimmed; a clear message (`SKU "..." already exists in your product list`) is returned and shown in the UI.
- POS product creation now records an `OPENING_STOCK` stock movement and validates/clamps numeric fields. Editing a product's stock records an adjustment movement.
- Same SKU fixes applied to Inventory product create/update so both modules behave consistently.

### Sales / refunds / cashier integrity
- POS sales validate the payment method; a missing customer is rejected instead of silently creating a walk-in sale.
- Credit sales require a customer and enforce the customer's credit limit.
- Cashier sales use the product's shelf price server-side (a cashier cannot tamper with `unitPrice`); discounts are still supported.
- Refunds now reverse customer totals and cancel any outstanding credit sale balance (marking it `WRITTEN_OFF`), in addition to restoring stock.
- Sales history payment-method filter now sends the `method` parameter to the API and resets pagination when filters change.

### POS terminal / UI
- Cart quantity controls now enforce available stock before checkout.
- Receipt **Print** now opens a print-ready receipt window instead of closing the receipt.
- Receipts show the cashier who served the sale and use a non-hardcoded `VAT (included)` label.
- Editing a 0% VAT or 0 stock/low-stock product no longer resets those values to defaults in POS or Inventory.
- Product save errors surface the backend message instead of a generic "Failed".

## Phase 9 — Employee Creation / Network Error Fix

- Root cause of the reported "takes time then Network Error" when adding an employee: the API container takes ~30-40s to boot (Prisma generate + schema sync), while `start.bat` launched the frontend immediately. Requests sent during that window failed at the network level, and the UI showed axios's raw "Network Error" after the timeout.
- `start.bat` now waits for `http://localhost:3001/health` (up to 90s) before starting Vite, and prints a clear status.
- `frontend/src/lib/api.js` now maps network/timeout/proxy failures to clear, actionable messages, retries safe GET requests once after 1.5s on transient failures, and no longer leaks HTML error pages as error text.
- Employee form: guards against double-submit, disables the submit button while saving, shows specific error messages/titles, and surfaces list-load errors with a Retry button instead of silently showing "No employees yet".
- Backend `POST /api/payroll/employees`: trims inputs, validates salary and email, coerces allowance values to non-negative numbers, and generates the next `EMP-####` number from the highest existing number (with retry on concurrent number collisions) instead of `count + 1`.
- Backend CORS now also allows localhost/LAN origins so the app can be used from another PC on the same network.
- POS user create/password reset bcrypt cost reduced from 12 to 10 to cut POS user creation time (~1s → ~250ms) without weakening storage meaningfully.
- Frontend build passes; API employee create/validation and browser UI add-employee flows verified. Test tenant/data cleaned up.

## Phase 10 - Full Module Audit & Error Fixes

Audited every backend module and fixed validation, tenant-scoping, status/state, crash and data-integrity issues. Verified with `node --check` on all backend JS, a rebuilt API container, a 139-check API smoke test across every module (all passing), and `npm run build` in `frontend/`.

### Point of Sale (`routes/retail.js`)
- Sales only look up active products, reject non-finite/non-positive quantities and prices, reduce VAT proportionally when a global discount is applied, and re-check/decrement stock atomically inside a transaction.
- Stock adjustment validates type/qty against a whitelist and re-reads stock inside its transaction.
- Sales history date filters are validated.

### Customers & credit (`routes/customers.js`)
- Statements, credit payments and credit summary are tenant-scoped; customer creation uses a field whitelist; credit limit, due date and payment amounts are validated.
- Credit payments reject negatives, overpayment and payments on paid/written-off credit; STK requests guard missing/null config/phone and are wrapped in error handling.
- Sales report `days` is clamped and tenant-scoped.

### Inventory & suppliers (`routes/inventory.js`, `routes/suppliers.js`)
- `lowStock=true` now filters before paginating so totals/pages match.
- Stock adjustments validate type/qty in a transaction; supplier codes use max-based `SUP-####` with retry to avoid collisions.
- Purchase order items validate qty/cost/tax/date and tenant ownership; receiving is blocked for `CANCELLED`/`RECEIVED` orders and increments tenant-checked stock with a `StockMovement`.
- PATCH cannot bypass receiving by setting `RECEIVED` or edit received orders; `amountPaid` is validated.
- Legacy suppliers module rewritten with try/catch, whitelisted fields, validated order items and tenant-scoped receiving.

### Finance, expenses & reports
- Period validation (`month` 1-12, `year`) for P&L/VAT in both finance and legacy expenses; VAT summary computed from actual per-product `vatRate` groups instead of hardcoded 16/116; fixed filing-period/deadline month indexing.
- Account balances, expenses, tax rates and recurring days validated as finite/non-negative; create/patch use whitelists.
- Reports routes wrapped in try/catch; `days` clamped; attendance clock validates action (`in`/`out`) and tenant-scoped employee/attendance.

### Payroll & employees
- Employee create/patch validate names, email format, salary and numeric allowances.
- Payroll run bounds month/year and blocks regenerating an approved/paid run; approve blocks paid runs; disburse requires `APPROVED` with payslips, handles per-payslip failures, reports sent/failed/skipped and marks `PAID` only when all payslips are sent.
- Attendance/employee routes scoped by tenant.

### Rentals (`routes/rentals.js`, `modules/rentals/rentReminders.js`, frontend)
- Full validation for properties (type whitelist, totalUnits), units (rent/deposit, duplicate unit number per property), leases (dates, active-lease conflicts, unit occupancy) and payments (month/year, non-negative amount, only active leases).
- Defaulters now account for all unpaid months since the last paid month (`monthsOwed`, `totalOwed`); UI shows total owed and months, and Call is a `tel:` link.
- Reminder job skips only when payments cover rent, counts only successful sends, and isolates per-lease errors.

### CRM, invoices, auth & users
- CRM customers/leads/invoices validate names, phone, amounts, VAT, `amountPaid`, dates and statuses; invoice numbering collisions return a friendly 400.
- Legacy invoices validate items/totals/amountPaid/date/status and block mark-paid on cancelled invoices.
- Login/register and employee/cashier email checks are case-insensitive and trimmed; login/profile no longer expose `mpesaPasskey`.
- Removed the unreachable shadowed legacy `POST /api/mpesa/callback` route; real callbacks remain in `routes/mpesa.js`.
- Fixed missing `crypto` import in legacy unmounted `routes/product.js`.
- Dashboard low-stock count now counts all low-stock products (not just the first page); Africa's Talking helper coerces/validates phone numbers and detects failed sends; CRM M-Pesa STK controller guards missing phone and uses the correct callback URL; inventory controller returns proper error messages.

## Known Limitations / Follow-ups

- Live M-Pesa STK push, rental/school STK and B2C disbursement require real Daraja credentials in `.env` (currently placeholders).
- SMS delivery requires real Africa's Talking credentials (`AT_API_KEY`, `AT_USERNAME`); the code degrades gracefully without them.
- Settings → Integrations **Configure** buttons and the Security tab remain placeholder UI and are not wired to backend actions yet.
