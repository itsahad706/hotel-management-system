# Hotel Management System

A complete, self-hosted Hotel Management System built with Node.js, Express, EJS, and MySQL. Covers the full front-desk-to-finance workflow: room inventory, reservations, check-in/check-out, guest folios, housekeeping, vendor purchasing, payments, basic double-entry accounting, and reports.

This was adapted from an existing ERP codebase, so it follows the same battle-tested patterns: session-based auth with role-based access control, CSRF protection, a MySQL connection pool, server-rendered EJS views with Bootstrap 5, and a simple ledger-posting pattern for every money-moving action.

## Features

- **Rooms** — room types (with base rates & capacity) and individual rooms, each with a live status: available / occupied / dirty / maintenance / out of order. A visual room status board plus a manageable list.
- **Bookings (Front Desk)** — create reservations with automatic overlap checking, check guests in/out, add extra charges to a guest's folio (minibar, room service, laundry, etc.), record payments, cancel or mark no-show. Every folio is printable.
- **Housekeeping** — a task board (cleaning / maintenance / inspection / turnover). Checking a guest out automatically queues a cleaning task; finishing that task automatically frees the room back to "available".
- **Guests & Vendors** — one unified address book (type = guest / vendor / both), each with a full statement of bookings/purchases and payment history.
- **Purchases** — vendor invoices for hotel supplies, with dynamic line items, tax, and discounts.
- **Payments** — record money received from guests or paid to vendors; automatically updates balances and posts to the ledger.
- **Expenses** — simple operating-expense tracking (utilities, salaries, maintenance, etc.) by category.
- **Accounting** — a small chart of accounts with automatic double-entry ledger postings for every booking, purchase, payment, and expense, plus a trial balance report.
- **Reports** — Occupancy, Revenue, Guests, Purchases, and Financial Summary (P&L), all with day/week/month/year/custom date filtering and a print view.
- **Users & Roles** — admin, manager, front_desk, housekeeping, accountant. Each role sees only what it needs.
- **Settings** — hotel profile, currency, tax rate, check-in/check-out times, and document number prefixes — all editable without touching code.

## Tech stack

- **Backend:** Node.js + Express
- **Views:** EJS + Bootstrap 5 (server-rendered, no build step)
- **Database:** MySQL / MariaDB (via `mysql2`)
- **Auth:** `express-session` (stored in MySQL) + `bcrypt` password hashing + `csurf` CSRF protection + `express-rate-limit` on login
- **Charts:** Chart.js (loaded from CDN, used on the dashboard and revenue report)

## Getting started

### 1. Prerequisites
- Node.js 18+
- MySQL 8+ or MariaDB 10.6+

### 2. Install dependencies
```bash
npm install
```

### 3. Configure environment
```bash
cp .env.example .env
```
Edit `.env` and set your database credentials and a long random `SESSION_SECRET`:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### 4. Create the database
```bash
mysql -u root -p < database/schema.sql
```
This creates the `hotel_management` database, all tables, seed room types/rooms, and a starter chart of accounts.

### 5. Create the admin user
```bash
npm run seed
```
This reads `SEED_ADMIN_USERNAME` / `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `.env` (defaults to `admin` / `Admin@123`) and creates a properly bcrypt-hashed admin account. **Log in and change this password immediately.**

### 6. Run it
```bash
npm start          # production
npm run dev         # nodemon, auto-restarts on file changes
```
Visit `http://localhost:3000`.

## Project structure

```
app.js                  # entry point — middleware, sessions, routes
config/db.js             # MySQL connection pool
database/schema.sql      # full schema + seed data
database/seed.js         # creates the admin user (bcrypt-hashed)
middleware/auth.js        # isLoggedIn, hasRole, attachUserToLocals
utils/helpers.js          # date-range filter, ref numbers, money formatting, activity log
routes/                    # one file per module (auth, rooms, bookings, contacts, purchases,
                            # payments, expenses, housekeeping, accounting, reports, users, settings)
views/                     # EJS templates, one folder per module, plus views/partials/ for
                            # the shared layout (sidebar, header, alerts, CSRF field, date filter)
public/css/style.css       # app styling incl. room status board & housekeeping task cards
public/css/print.css       # strips app chrome when printing a folio/invoice/report
public/js/main.js          # sidebar toggle, confirm dialogs, dynamic line-item totals
```

## User roles

| Role         | Can access                                                            |
|--------------|------------------------------------------------------------------------|
| admin        | Everything, including Users & Settings                                 |
| manager      | Everything except Users & Settings                                     |
| front_desk   | Guests, Bookings, Check-in/out, Payments                               |
| housekeeping | Rooms status, Housekeeping tasks                                       |
| accountant   | Purchases, Expenses, Accounting, Payments, Reports                     |

`admin` always has full access regardless of route restrictions — it's the superuser role.

## How the booking → folio → ledger flow works

1. **Create a booking** — pick a guest, a room, dates, and a nightly rate. The system checks the room isn't already booked for an overlapping date range, computes nights × rate + tax, and posts a ledger entry (debit Accounts Receivable, credit Room Revenue).
2. **Check in** — sets the booking to `checked_in` and the room to `occupied`.
3. **Add charges** — anything added to the folio (minibar, room service...) recomputes the booking's totals and reposts the ledger entry so it always matches the current total.
4. **Record a payment** — reduces the guest's balance due and posts a Cash/Bank ↔ Accounts Receivable entry.
5. **Check out** — sets the booking to `checked_out`, the room to `dirty`, and automatically queues a housekeeping cleaning task for that room.
6. **Housekeeping finishes cleaning** — the room automatically flips back to `available`.

Every ledger-affecting action runs inside a database transaction, so a failure partway through never leaves partial data behind.

## Security notes

- Passwords are hashed with bcrypt — never stored in plain text.
- Every state-changing form includes a CSRF token (`views/partials/csrf.ejs`).
- Login is rate-limited (10 attempts / 15 minutes per IP).
- Sessions are stored server-side in MySQL, not in the client, and regenerated on login to prevent session fixation.
- All SQL queries are parameterized — no string-concatenated SQL anywhere.

## Customizing

- **Add a room amenity, tax rule, or new room status:** edit `database/schema.sql`'s `rooms.status` ENUM and the corresponding badge colors in `public/css/style.css`.
- **Add a new report:** add a route in `routes/reports.js` and a matching view in `views/reports/`, then link it from `views/reports/index.ejs`.
- **Change branding:** `views/partials/head.ejs` (title) and `views/partials/app-top.ejs` (sidebar brand).
