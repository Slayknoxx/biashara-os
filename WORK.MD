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

## Known Limitations / Follow-ups

- Live M-Pesa STK push, rental/school STK and B2C disbursement require real Daraja credentials in `.env` (currently placeholders).
- SMS delivery requires real Africa's Talking credentials (`AT_API_KEY`, `AT_USERNAME`); the code degrades gracefully without them.
- Settings → Integrations **Configure** buttons and the Security tab remain placeholder UI and are not wired to backend actions yet.
