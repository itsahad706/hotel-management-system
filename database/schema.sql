-- ═══════════════════════════════════════════════════════════════════
-- HOTEL MANAGEMENT SYSTEM — DATABASE SCHEMA (MySQL 8+)
-- ═══════════════════════════════════════════════════════════════════
-- Import with:  mysql -u root -p < database/schema.sql
-- Creates the database, all tables, indexes, foreign keys, and seeds
-- default settings, chart of accounts, room types, and sample rooms.
-- ═══════════════════════════════════════════════════════════════════

CREATE DATABASE IF NOT EXISTS hotel_management
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE hotel_management;

-- ── USERS & ROLES ─────────────────────────────────────────────────
-- role controls what a user can access (see middleware/auth.js)
--   admin       → everything, including Users & Settings
--   manager     → everything except Users & Settings
--   front_desk  → Guests, Bookings, Check-in/out, Payments
--   housekeeping→ Rooms status, Housekeeping tasks
--   accountant  → Purchases, Expenses, Accounting, Payments, Reports
CREATE TABLE users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  username      VARCHAR(50)  NOT NULL UNIQUE,
  email         VARCHAR(150) NOT NULL UNIQUE,
  password      VARCHAR(255) NOT NULL,          -- bcrypt hash, never plain text
  role          ENUM('admin','manager','front_desk','housekeeping','accountant') NOT NULL DEFAULT 'front_desk',
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  last_login    DATETIME NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ── HOTEL / SYSTEM SETTINGS (single row, editable) ──────────────────
CREATE TABLE hotel_settings (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  hotel_name       VARCHAR(150) NOT NULL DEFAULT 'My Hotel',
  address          VARCHAR(255) DEFAULT NULL,
  phone            VARCHAR(50)  DEFAULT NULL,
  email            VARCHAR(150) DEFAULT NULL,
  tax_number       VARCHAR(50)  DEFAULT NULL,
  currency_symbol  VARCHAR(10)  NOT NULL DEFAULT '$',
  default_tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0.00,   -- percentage e.g. 15.00
  check_in_time    TIME NOT NULL DEFAULT '14:00:00',
  check_out_time   TIME NOT NULL DEFAULT '12:00:00',
  booking_prefix   VARCHAR(10)  NOT NULL DEFAULT 'BKG-',
  purchase_prefix  VARCHAR(10)  NOT NULL DEFAULT 'PO-',
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ── ROOM TYPES ────────────────────────────────────────────────────
CREATE TABLE room_types (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(255) DEFAULT NULL,
  base_rate   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  capacity    INT NOT NULL DEFAULT 2,
  amenities   VARCHAR(255) DEFAULT NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ── ROOMS ─────────────────────────────────────────────────────────
CREATE TABLE rooms (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  room_number   VARCHAR(10) NOT NULL UNIQUE,
  room_type_id  INT NOT NULL,
  floor         VARCHAR(20) DEFAULT NULL,
  status        ENUM('available','occupied','dirty','maintenance','out_of_order') NOT NULL DEFAULT 'available',
  notes         VARCHAR(255) DEFAULT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (room_type_id) REFERENCES room_types(id) ON DELETE RESTRICT,
  INDEX idx_rooms_status (status),
  INDEX idx_rooms_type (room_type_id)
) ENGINE=InnoDB;

-- ── CONTACTS (Guests & Vendors unified — like the ERP's address book) ─
-- type = 'guest' | 'vendor' | 'both'
CREATE TABLE contacts (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  type             ENUM('guest','vendor','both') NOT NULL DEFAULT 'guest',
  name             VARCHAR(150) NOT NULL,
  company          VARCHAR(150) DEFAULT NULL,     -- business name (for vendors) / employer (optional for guests)
  email            VARCHAR(150) DEFAULT NULL,
  phone            VARCHAR(50)  DEFAULT NULL,
  address          VARCHAR(255) DEFAULT NULL,
  city             VARCHAR(100) DEFAULT NULL,
  id_number        VARCHAR(50)  DEFAULT NULL,      -- CNIC / passport number
  nationality      VARCHAR(50)  DEFAULT NULL,
  tax_number       VARCHAR(50)  DEFAULT NULL,
  opening_balance  DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status           ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_contacts_type (type),
  INDEX idx_contacts_name (name)
) ENGINE=InnoDB;

-- ── BOOKINGS (reservations / guest folios) ───────────────────────────
CREATE TABLE bookings (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  booking_no       VARCHAR(30) NOT NULL UNIQUE,
  guest_id         INT NOT NULL,
  room_id          INT NOT NULL,
  check_in_date    DATE NOT NULL,
  check_out_date   DATE NOT NULL,
  actual_check_in  DATETIME DEFAULT NULL,
  actual_check_out DATETIME DEFAULT NULL,
  adults           INT NOT NULL DEFAULT 1,
  children         INT NOT NULL DEFAULT 0,
  rate_per_night   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  nights           INT NOT NULL DEFAULT 1,
  room_charge      DECIMAL(12,2) NOT NULL DEFAULT 0.00,  -- rate_per_night * nights
  extra_charges    DECIMAL(12,2) NOT NULL DEFAULT 0.00,  -- sum of booking_charges
  subtotal         DECIMAL(12,2) NOT NULL DEFAULT 0.00,  -- room_charge + extra_charges
  tax_amount       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  discount_amount  DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  paid_amount      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status           ENUM('reserved','checked_in','checked_out','cancelled','no_show') NOT NULL DEFAULT 'reserved',
  notes            VARCHAR(500) DEFAULT NULL,
  created_by       INT DEFAULT NULL,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (guest_id) REFERENCES contacts(id) ON DELETE RESTRICT,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_bookings_dates (check_in_date, check_out_date),
  INDEX idx_bookings_status (status),
  INDEX idx_bookings_room (room_id)
) ENGINE=InnoDB;

-- ── BOOKING CHARGES (room service, minibar, laundry, etc. on the folio) ─
CREATE TABLE booking_charges (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  booking_id    INT NOT NULL,
  description   VARCHAR(255) NOT NULL,
  qty           DECIMAL(12,2) NOT NULL DEFAULT 1,
  unit_price    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax_rate      DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  discount      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  line_total    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  charge_date   DATE NOT NULL,
  created_by    INT DEFAULT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ── PURCHASES (vendor invoices — hotel supplies, linen, F&B stock, etc.) ─
CREATE TABLE purchases (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  purchase_no     VARCHAR(30) NOT NULL UNIQUE,
  vendor_id       INT NOT NULL,
  purchase_date   DATE NOT NULL,
  due_date        DATE DEFAULT NULL,
  subtotal        DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax_amount      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total           DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  paid_amount     DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status          ENUM('confirmed','partial','paid','cancelled') NOT NULL DEFAULT 'confirmed',
  notes           VARCHAR(500) DEFAULT NULL,
  created_by      INT DEFAULT NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (vendor_id) REFERENCES contacts(id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_purchases_date (purchase_date),
  INDEX idx_purchases_status (status)
) ENGINE=InnoDB;

CREATE TABLE purchase_items (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  purchase_id   INT NOT NULL,
  description   VARCHAR(255) NOT NULL,
  qty           DECIMAL(12,2) NOT NULL DEFAULT 1,
  unit_price    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax_rate      DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  discount      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  line_total    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── PAYMENTS (received against bookings, or paid against vendor purchases) ─
CREATE TABLE payments (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  payment_type   ENUM('booking','purchase') NOT NULL,
  reference_id   INT DEFAULT NULL,           -- bookings.id or purchases.id
  contact_id     INT NOT NULL,
  amount         DECIMAL(12,2) NOT NULL,
  payment_method ENUM('cash','bank','card','other') NOT NULL DEFAULT 'cash',
  payment_date   DATE NOT NULL,
  reference_no   VARCHAR(50) DEFAULT NULL,
  notes          VARCHAR(255) DEFAULT NULL,
  created_by     INT DEFAULT NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_payments_date (payment_date)
) ENGINE=InnoDB;

-- ── EXPENSES (operating expenses — utilities, salaries, maintenance) ────
CREATE TABLE expenses (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  category       VARCHAR(100) NOT NULL,
  description    VARCHAR(255) DEFAULT NULL,
  amount         DECIMAL(12,2) NOT NULL,
  expense_date   DATE NOT NULL,
  payment_method ENUM('cash','bank','card','other') NOT NULL DEFAULT 'cash',
  created_by     INT DEFAULT NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_expenses_date (expense_date)
) ENGINE=InnoDB;

-- ── HOUSEKEEPING TASKS ───────────────────────────────────────────────
CREATE TABLE housekeeping_tasks (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  room_id       INT NOT NULL,
  task_type     ENUM('cleaning','maintenance','inspection','turnover') NOT NULL DEFAULT 'cleaning',
  status        ENUM('pending','in_progress','done') NOT NULL DEFAULT 'pending',
  assigned_to   INT DEFAULT NULL,
  notes         VARCHAR(255) DEFAULT NULL,
  created_by    INT DEFAULT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at  DATETIME DEFAULT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_housekeeping_status (status),
  INDEX idx_housekeeping_room (room_id)
) ENGINE=InnoDB;

-- ── BASIC ACCOUNTING: CHART OF ACCOUNTS + LEDGER ─────────────────────
CREATE TABLE accounts (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  name             VARCHAR(100) NOT NULL,
  type             ENUM('asset','liability','equity','income','expense') NOT NULL,
  opening_balance  DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status           ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE ledger_entries (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  account_id      INT NOT NULL,
  entry_type      ENUM('debit','credit') NOT NULL,
  amount          DECIMAL(12,2) NOT NULL,
  description     VARCHAR(255) DEFAULT NULL,
  reference_type  VARCHAR(30) DEFAULT NULL,     -- 'booking' | 'purchase' | 'payment' | 'expense'
  reference_id    INT DEFAULT NULL,
  entry_date      DATE NOT NULL,
  created_by      INT DEFAULT NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_ledger_date (entry_date)
) ENGINE=InnoDB;

-- ── ACTIVITY LOG (who did what, security audit trail) ────────────────
CREATE TABLE activity_logs (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  user_id      INT DEFAULT NULL,
  action       VARCHAR(100) NOT NULL,
  description  VARCHAR(255) DEFAULT NULL,
  ip_address   VARCHAR(50) DEFAULT NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_activity_date (created_at)
) ENGINE=InnoDB;

-- ═══════════════════════════════════════════════════════════════════
-- SEED DATA
-- ═══════════════════════════════════════════════════════════════════

-- Default settings row
INSERT INTO hotel_settings (hotel_name, currency_symbol, default_tax_rate, check_in_time, check_out_time, booking_prefix, purchase_prefix)
VALUES ('My Hotel', '$', 0.00, '14:00:00', '12:00:00', 'BKG-', 'PO-');

-- Default chart of accounts
INSERT INTO accounts (name, type, opening_balance) VALUES
  ('Cash',                'asset',     0),
  ('Bank',                'asset',     0),
  ('Accounts Receivable', 'asset',     0),
  ('Accounts Payable',    'liability', 0),
  ('Owner Equity',        'equity',    0),
  ('Room Revenue',        'income',    0),
  ('Other Revenue',       'income',    0),
  ('Operating Expenses',  'expense',   0);

-- Sample room types
INSERT INTO room_types (name, description, base_rate, capacity, amenities) VALUES
  ('Standard',  'Comfortable room with the essentials',            80.00,  2, 'Wi-Fi, TV, AC'),
  ('Deluxe',    'Larger room with a better view and extras',       120.00, 2, 'Wi-Fi, TV, AC, Mini-fridge'),
  ('Suite',     'Spacious suite with a separate sitting area',     200.00, 4, 'Wi-Fi, TV, AC, Mini-fridge, Sofa'),
  ('Family',    'Extra space for families and groups',             160.00, 5, 'Wi-Fi, TV, AC, Extra beds');

-- Sample rooms
INSERT INTO rooms (room_number, room_type_id, floor, status) VALUES
  ('101', 1, '1', 'available'), ('102', 1, '1', 'available'), ('103', 1, '1', 'available'),
  ('104', 1, '1', 'available'), ('105', 1, '1', 'available'),
  ('201', 2, '2', 'available'), ('202', 2, '2', 'available'), ('203', 2, '2', 'available'),
  ('204', 2, '2', 'available'),
  ('301', 3, '3', 'available'), ('302', 3, '3', 'available'),
  ('401', 4, '4', 'available'), ('402', 4, '4', 'available');

-- NOTE: The default admin user is NOT created here because a bcrypt hash
-- must be generated at run time. After importing this schema, run:
--   npm run seed
-- which creates: username "admin" / password "Admin@123" (change it after first login).
