# M/S Hindustan-Brassiers — Wholesaler Billing, Inventory & GST Reports System

Local-first, mobile-friendly B2B wholesale billing and inventory management application built for **M/S Hindustan-Brassiers** (Gandhinagar, Kolhapur, Maharashtra) for **Shop Owners (Admin)** and **Staff (Worker)** — backed primarily by **local PostgreSQL** with automated & manual **Supabase cloud backups** and one-click PC/USB pendrive exports.

---

## Key Features

### Wholesaler-Only Staff Portals & Security
- **Three Staff Roles:** `SUPER_ADMIN` (owner, full access), `ADMIN` and `WORKER`. Every API route checks a **permission** on the server (`requirePermission`), not only the role. The Super Admin can change what Admins and Workers may do under **Roles & Permissions** (stored in `role_permissions`, every change audited). Only the Super Admin can create or remove other Admins, change roles, edit GST settings and cancel credit notes. The last active Super Admin can never be removed or demoted.
- **Parties (Retailers) Master Directory:** Manage buyer parties (`firm_name`, `owner_name`, `mobile`, `state`, `gstin`, Billing/Shipping addresses, Active status) under **Accounts & Parties** without party logins.
- **Session & Input Hardening:** HTTP-only signed JWT cookies, live DB `token_version` & `is_active` checks, `helmet` security headers, `trust proxy`, CSRF origin/referer verification, API/login/OTP rate limiting, and magic-byte image upload validation.
- **Staff Onboarding & OTP Recovery:** First-login profile completion (`/onboarding`) and Mobile OTP password reset (`/forgot-password`) for staff accounts.

### Inventory, 3-Step Order Lifecycle & Editable Billing
- **Company → Category → Product Workflow:** Manage Companies, Categories with canonical auto-sorted size sequences (e.g., `S, M, L, XL, 2XL` or `22, 24, 26...`), optional MRP, optional Markdown %, Rate (worked out from MRP − Markdown, or typed directly when there is no MRP), optional product GST %, Pieces per Pack, HSN code, colors, and multi-photo zoom galleries.
- **Dedicated Update Stock:** Fast mobile-friendly packet stock editor per `(color, size)` variant.
- **Simplified 3-Step Lifecycle:**
  1. **Create Order (`TO_BILL`):** Select an active Party, browse Company/Category/Size filters with live godown stock indicators, and save items as `TO_BILL` without locking stock prematurely.
  2. **Editable Billing (`BILLED`):** Edit `Pcs/Pkt`, `Packs`, `Total Pcs` (bidirectional pack sync or custom loose-piece override), `MRP/pc`, `Markdown %`, `Rate/pc`, and `Amount`, delete rows, or add extra variants inline via `+ Add Product / Item`. The **Bill Editor** below the rows adds any number of bill discounts (% or ₹, applied one after another **before GST**), extra charges (freight, packing), buyer / place-of-supply changes (permission `billing.edit_customer`) and an optional payment received. Every change is re-priced by the server (integer paise). The bill can be **saved as a draft** and finished later. **Finalize** is only possible after ticking the mandatory **Billing Summary**; the server re-checks the summary (`409 SUMMARY_MISMATCH` if anything changed). On finalize, stock is atomically deducted (`SELECT ... FOR UPDATE`), shortfalls move to **Master Pending**, and the immutable A4 Tax Invoice opens with **Save** (Enter key, default bills folder), **Save to…** and **Set folder**.
     - **GST:** automatic. The product's own GST % if set, otherwise the Super Admin's slab (default `5%` up to ₹2,500 per piece after discounts, `18%` above). Same state as the shop → `CGST + SGST`, other state → `IGST`.
     - **Finalized bills are never edited or deleted.** Corrections are made with a **Credit Note**.
  3. **Dispatch (`DISPATCHED`):** Record Shipping Date, No. of Parcels, and Transport Name as the final milestone.

### Miracle-Style Reports, Master Pending & Tax Invoices
- **Reports & Summaries (`/reports`):** Filter by `Today`, `This Month`, `Last Month`, `Financial Year`, or custom IST dates, and export formatted Excel (`.xlsx`) via `exceljs` or PDF via `pdfkit`:
  - **Sales Register:** All invoices with clickable receipt preview, Taxable, CGST/SGST/IGST, Discount, and Grand Total.
  - **Party-Wise Summary:** Aggregated bills, packs, total pieces, taxable value, GST, and total billed per buyer party.
  - **Company & Product Summary:** Brand-wise and product-wise sales with size breakdowns.
  - **GST Summary (CA / GSTR-1):** 5% vs. 12% Slab × Supply Type, B2B (Valid GSTIN) vs. B2C, and HSN-wise totals.
- **A4 Tax Invoice PDF & Preview:** Size-matrix table (`Sr. | Product Name | Pcs/Pkt | [Sizes] | Qty (Pkts) | Total Pcs | Rate | Amount`), Shop Logo, and Scan & Pay UPI QR (`pdfkit`).
- **Sales Overview (`/reports/sales`) & Graph Reports (`/reports/graphs`):** KPIs (sales, net sales after credit notes, bills, quantity, discounts, GST, outstanding), breakdowns by party / product / category / day, CSV and PDF export, and charts (daily and monthly sales, top products and parties, categories, discounts, GST, sales growth, outstanding payments) with Today / Yesterday / This Week / This Month / Last Month / custom range and product, category and party filters.
- **Credit Notes (`/credit-notes`):** Against a finalized invoice, by returned packs or by amount, with GST at the invoice's own rates, optional restock, own numbering (`CN/1/26-27`), PDF, and a GST time-limit warning. A full credit note is how a bill is cancelled.
- **Excel bills & "Save as…" clean-up:** Bills are produced as Excel workbooks (`/api/invoices/:id/xlsx`). **Save** (Enter) writes the file to the default bills folder and changes nothing else. **Save as…** asks for confirmation, writes the file to the folder the user picks and only then deletes that bill and its order from the database (order, items, Master Pending lines, invoice, invoice lines, payments, credit notes, notifications and audit entries). Stock stays reduced. Nothing is deleted if the save is cancelled, fails, or the browser can only download (Safari, Firefox, phones). Permission `invoices.delete_after_save_as`; one audit entry keeps who deleted which invoice number. The daily Supabase backup only adds and updates rows, so a bill backed up before deletion stays in the backup database.
- **Payments & Balances:** Record payments against an invoice (Sales Transactions → Unpaid / Due badge); balances take credit notes into account.
- **Master Pending Queue:** Grouped **Pending by Parties** and **Pending by Products** with audited deletions.

### Local PostgreSQL + Automated Supabase & Pendrive Backups
- **Primary Local Database:** Fast offline-capable PostgreSQL via `DATABASE_URL` (see [LOCAL_DB_SETUP.md](./LOCAL_DB_SETUP.md)).
- **Dual Backup System (Settings → Database & Backups):**
  - Automatic daily cloud backup to `SUPABASE_BACKUP_DATABASE_URL` at **20:30 IST** via `node-cron` (gracefully logs offline failures without disrupting billing).
  - Manual **Backup to Supabase Now** trigger and **Save Backup to PC / Pendrive** JSON snapshot exporter.

---

## Tech Stack

- **Frontend (`/client`):** React 18, TypeScript, Vite 6, Tailwind CSS, React Router, TanStack Query, Zustand, React Hook Form + Zod, Socket.IO Client
- **Backend (`/server`):** Node.js 22, Express, TypeScript, Prisma ORM, PostgreSQL, Socket.IO, PDFKit, ExcelJS, `node-cron`, Multer, Helmet, Zod
- **Database Assets:** Uploaded images (`/uploads/...`) are validated and persisted inside PostgreSQL (`uploaded_assets`).

---

## Quick Start (Local Development)

See [LOCAL_DB_SETUP.md](./LOCAL_DB_SETUP.md) for full Windows PostgreSQL & Supabase backup instructions.

```bash
npm install
npx prisma migrate deploy --schema=server/prisma/schema.prisma
npm run db:generate --workspace=server
npm run db:seed --workspace=server
npm run dev
```

Default seeded owner login (Super Admin): `admin` / `Admin@12345`

### Upgrading an existing installation

```bash
# 1. Back up the live database first (Settings → Database & Backups → Save Backup to PC / Pendrive, or pg_dump)
npm install
npm run db:migrate --workspace=server      # applies the new migrations (see below)
npm run build
```

The upgrade adds 5 migrations (`20261216110000` … `20261216110400`): optional product pricing, the billing engine (bill lines, discounts, charges, drafts, payments), the `SUPER_ADMIN` role, role permissions and credit notes. Existing `ADMIN` users become `SUPER_ADMIN`. Existing invoices are kept as they are and still print the same way. If `SUPABASE_BACKUP_DATABASE_URL` is used, run the same migrations against that database too (`DATABASE_URL=<backup url> npx prisma migrate deploy --schema=server/prisma/schema.prisma`), otherwise the daily cloud backup fails on the new tables.

---

## Verification & Tests

```bash
npm run typecheck                  # Typecheck both server and client
npm run build                      # Build server (tsc) and client (Vite)
npm test --workspace=server        # Run server unit, reports, backup & security tests
INTEGRATION_DATABASE_URL=postgresql://user:pass@localhost:5432/empty_test_db \
  npm run test:integration --workspace=server   # Billing, GST, stock locking, credit notes. Use a throwaway database that has had `prisma migrate deploy`; the tests wipe it
```
