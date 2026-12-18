# Local PostgreSQL & Dual Backup Setup (Windows)

This application runs **offline-capable and local-first** against a local PostgreSQL database (`DATABASE_URL`), while optionally syncing daily backups (at **20:30 IST**) and manual cloud backups to Supabase (`SUPABASE_BACKUP_DATABASE_URL`).

---

## 1. Install PostgreSQL on Windows

1. Download the official Windows installer (PostgreSQL 15 or 16) from [postgresql.org/download/windows](https://www.postgresql.org/download/windows/).
2. Run the installer, leave port as **`5432`**, and set a strong `postgres` superuser password (remember this password for `.env`).
3. Keep the PostgreSQL Windows service enabled so it starts automatically whenever the shop PC boots.

---

## 2. Create the Local Database

Open **Command Prompt** or **SQL Shell (`psql`)**:

```powershell
psql -U postgres
```

Inside `psql`, run:

```sql
CREATE DATABASE hindustan_b2b;
\q
```

---

## 3. Configure `server/.env`

Copy `.env.example` or update `server/.env`:

```env
# Primary Local PostgreSQL Database (Required)
DATABASE_URL="postgresql://postgres:YOUR_LOCAL_PASSWORD@localhost:5432/hindustan_b2b"

# Optional Secondary Supabase Cloud Backup Database
# When omitted or offline, the app runs normally using local PostgreSQL.
SUPABASE_BACKUP_DATABASE_URL="postgresql://postgres.YOUR_PROJECT_REF:YOUR_DB_PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres"

# Security
JWT_SECRET="replace-with-a-random-32-plus-byte-secret"
NODE_ENV="development"
PORT=4000
CLIENT_ORIGIN="http://localhost:5173"
```

---

## 4. Run Prisma Migrations & Seed Data

From the project root (`e:\Hindustan_garments`):

```powershell
# Apply all database migrations to your local PostgreSQL database
npx prisma migrate deploy --schema=server/prisma/schema.prisma

# (Optional) Prepare the Supabase backup database schema identically
# Set DATABASE_URL temporarily to SUPABASE_BACKUP_DATABASE_URL and run migrate deploy

# Generate Prisma Client
npm run db:generate --workspace=server

# Seed default shop settings, admin login, and base Ladies category
npm run db:seed --workspace=server
```

Default seeded Admin credentials (change password after first login in Settings):
- **Username:** `admin`
- **Password:** `Admin@12345`

---

## 5. Run Locally

```powershell
npm run dev
```

- Frontend runs on `http://localhost:5173`
- Backend runs on `http://localhost:4000`

---

## 6. Backups & Recovery

Open **⚙️ Settings → Shop & Invoice Settings → Database & Backups** as Admin:
- **Backup to Supabase Now:** Pushes a full relational snapshot (`parties`, `companies`, `categories`, `products`, `product_variants`, `orders`, `order_items`, `sales_invoices`, `pending_order_items`, `activity_logs`, `shop_settings`, staff accounts) into `SUPABASE_BACKUP_DATABASE_URL`. If internet is unavailable, it records a non-blocking failure log without stopping shop billing.
- **Automatic Daily Sync:** Runs automatically every evening at **20:30 IST** (`30 20 * * *` in `Asia/Kolkata`) via `node-cron`.
- **Save Backup to PC / Pendrive:** Exports a timestamped `.json` database snapshot directly to any folder or USB pendrive (uses Chrome/Edge folder picker with automatic browser download fallback).
