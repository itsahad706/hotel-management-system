// ── routes/bookings.js ────────────────────────────────────────────
// The front-desk reservation engine: create bookings, check guests in
// and out, add extra charges to a guest's folio, take payments, and
// cancel reservations. Every write that touches money runs inside a
// DB transaction and posts (or reposts) a simple double-entry ledger
// entry, mirroring the pattern used across the rest of the system.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { resolveDateRange, nextRefNumber, calcNights, logActivity } = require("../utils/helpers");

const canManage = hasRole("admin", "manager", "front_desk");

// Recompute subtotal/tax/total for a booking from its current room
// charge + extra charges, then repost the ledger entry to match.
async function recalcAndPostLedger(conn, bookingId, userId) {
  const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id=?", [bookingId]);
  const [[chargeSum]] = await conn.query(
    "SELECT COALESCE(SUM(line_total),0) AS total FROM booking_charges WHERE booking_id=?", [bookingId]
  );
  const [[settings]] = await conn.query("SELECT * FROM hotel_settings LIMIT 1");

  const roomCharge = Number(booking.rate_per_night) * Number(booking.nights);
  const extraCharges = Number(chargeSum.total);
  const subtotal = roomCharge + extraCharges;
  const taxAmount = subtotal * (Number(settings.default_tax_rate) / 100);
  const total = subtotal - Number(booking.discount_amount) + taxAmount;

  await conn.query(
    `UPDATE bookings SET room_charge=?, extra_charges=?, subtotal=?, tax_amount=?, total=? WHERE id=?`,
    [roomCharge, extraCharges, subtotal, taxAmount, total, bookingId]
  );

  // Repost the ledger: remove the old entries for this booking, insert fresh ones
  await conn.query("DELETE FROM ledger_entries WHERE reference_type='booking' AND reference_id=?", [bookingId]);
  const [[ar]] = await conn.query("SELECT id FROM accounts WHERE name='Accounts Receivable'");
  const [[roomRev]] = await conn.query("SELECT id FROM accounts WHERE name='Room Revenue'");
  const [[otherRev]] = await conn.query("SELECT id FROM accounts WHERE name='Other Revenue'");
  if (ar && roomRev && total > 0) {
    await conn.query(
      `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
       VALUES (?, 'debit', ?, ?, 'booking', ?, ?, ?)`,
      [ar.id, total, `Booking ${booking.booking_no}`, bookingId, booking.check_in_date, userId]
    );
    if (roomCharge > 0) {
      await conn.query(
        `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
         VALUES (?, 'credit', ?, ?, 'booking', ?, ?, ?)`,
        [roomRev.id, roomCharge + taxAmount - Number(booking.discount_amount), `Room charge — ${booking.booking_no}`, bookingId, booking.check_in_date, userId]
      );
    }
    if (extraCharges > 0 && otherRev) {
      await conn.query(
        `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
         VALUES (?, 'credit', ?, ?, 'booking', ?, ?, ?)`,
        [otherRev.id, extraCharges, `Extra charges — ${booking.booking_no}`, bookingId, booking.check_in_date, userId]
      );
    }
  }
}

// Overlap check: is this room already booked for any part of the requested range?
async function roomIsAvailable(conn, roomId, checkIn, checkOut, excludeBookingId) {
  let sql = `SELECT id FROM bookings WHERE room_id=? AND status NOT IN ('cancelled','no_show','checked_out')
             AND NOT (check_out_date <= ? OR check_in_date >= ?)`;
  const params = [roomId, checkIn, checkOut];
  if (excludeBookingId) { sql += " AND id != ?"; params.push(excludeBookingId); }
  const [rows] = await conn.query(sql, params);
  return rows.length === 0;
}

// ═══════════════════════════════════════ LIST ═══════════════════════

router.get("/", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);
  const statusFilter = req.query.status || "";
  const search = req.query.q ? `%${req.query.q}%` : null;

  let sql = `SELECT b.*, c.name AS guest_name, r.room_number
             FROM bookings b
             JOIN contacts c ON c.id = b.guest_id
             JOIN rooms r ON r.id = b.room_id
             WHERE b.check_in_date BETWEEN ? AND ?`;
  const params = [dateRange.startDate, dateRange.endDate];

  if (statusFilter) { sql += " AND b.status = ?"; params.push(statusFilter); }
  if (search) { sql += " AND (b.booking_no LIKE ? OR c.name LIKE ? OR r.room_number LIKE ?)"; params.push(search, search, search); }
  sql += " ORDER BY b.check_in_date DESC, b.id DESC";

  const [bookings] = await db.query(sql, params);
  const [[totals]] = await db.query(
    `SELECT COALESCE(SUM(total),0) AS grand_total, COALESCE(SUM(paid_amount),0) AS grand_paid
     FROM bookings WHERE status != 'cancelled' AND check_in_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("bookings/list", { title: "Bookings", bookings, dateRange, totals, query: req.query });
});

// ═══════════════════════════════════════ NEW / CREATE ═══════════════

router.get("/new", isLoggedIn, canManage, async (req, res) => {
  const [guests] = await db.query("SELECT * FROM contacts WHERE (type='guest' OR type='both') AND status='active' ORDER BY name");
  const [rooms] = await db.query(
    `SELECT r.*, rt.name AS room_type_name, rt.base_rate FROM rooms r
     JOIN room_types rt ON rt.id = r.room_type_id
     WHERE r.status != 'out_of_order' ORDER BY r.room_number`
  );
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");

  res.render("bookings/form", {
    title: "New Booking", guests, rooms, settings, booking: {}, isEdit: false,
    preselectRoom: req.query.room_id || "",
  });
});

router.post("/", isLoggedIn, canManage,
  [
    body("guest_id").isInt().withMessage("Please select a guest"),
    body("room_id").isInt().withMessage("Please select a room"),
    body("check_in_date").isDate().withMessage("Please provide a valid check-in date"),
    body("check_out_date").isDate().withMessage("Please provide a valid check-out date"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/bookings/new");
    }

    const { guest_id, room_id, check_in_date, check_out_date, adults, children, rate_per_night, discount_amount, notes } = req.body;

    if (new Date(check_out_date) <= new Date(check_in_date)) {
      req.flash("error", "Check-out date must be after the check-in date.");
      return res.redirect("/bookings/new");
    }

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      const available = await roomIsAvailable(conn, room_id, check_in_date, check_out_date);
      if (!available) throw new Error("That room is already booked for part of the selected dates.");

      const [[settings]] = await conn.query("SELECT * FROM hotel_settings LIMIT 1");
      const bookingNo = await nextRefNumber(conn, "bookings", "booking_no", settings.booking_prefix);

      const nights = calcNights(check_in_date, check_out_date);
      const rate = parseFloat(rate_per_night) || 0;
      const roomCharge = rate * nights;
      const discount = parseFloat(discount_amount) || 0;
      const taxAmount = (roomCharge - discount) * (Number(settings.default_tax_rate) / 100);
      const total = roomCharge - discount + taxAmount;

      const [result] = await conn.query(
        `INSERT INTO bookings (booking_no, guest_id, room_id, check_in_date, check_out_date, adults, children,
           rate_per_night, nights, room_charge, extra_charges, subtotal, tax_amount, discount_amount, total, paid_amount, status, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, 'reserved', ?, ?)`,
        [bookingNo, guest_id, room_id, check_in_date, check_out_date, adults || 1, children || 0,
         rate, nights, roomCharge, roomCharge, taxAmount, discount, total, notes || null, req.session.user.id]
      );
      const bookingId = result.insertId;

      await recalcAndPostLedger(conn, bookingId, req.session.user.id);

      await conn.commit();
      await logActivity(db, req.session.user.id, "booking_create", `Created ${bookingNo}`, req.ip);

      req.flash("success", `Booking ${bookingNo} created.`);
      res.redirect(`/bookings/${bookingId}`);

    } catch (err) {
      await conn.rollback();
      console.error(err);
      req.flash("error", err.message || "Failed to create booking.");
      res.redirect("/bookings/new");
    } finally {
      conn.release();
    }
  }
);

// ═══════════════════════════════════════ VIEW / FOLIO ═══════════════

router.get("/:id", isLoggedIn, async (req, res) => {
  const [[booking]] = await db.query(
    `SELECT b.*, c.name AS guest_name, c.phone, c.email, c.address, c.id_number, c.nationality,
            r.room_number, rt.name AS room_type_name
     FROM bookings b
     JOIN contacts c ON c.id = b.guest_id
     JOIN rooms r ON r.id = b.room_id
     JOIN room_types rt ON rt.id = r.room_type_id
     WHERE b.id = ?`, [req.params.id]
  );
  if (!booking) { req.flash("error", "Booking not found."); return res.redirect("/bookings"); }

  const [charges] = await db.query("SELECT * FROM booking_charges WHERE booking_id = ? ORDER BY charge_date, id", [req.params.id]);
  const [payments] = await db.query("SELECT * FROM payments WHERE payment_type='booking' AND reference_id = ? ORDER BY payment_date DESC", [req.params.id]);
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");

  res.render("bookings/view", { title: booking.booking_no, booking, charges, payments, settings });
});

// ═══════════════════════════════════════ EDIT / UPDATE ══════════════
// Editing dates/room/rate is only allowed before check-in, to keep the
// folio and ledger trail simple and trustworthy.

router.get("/:id/edit", isLoggedIn, canManage, async (req, res) => {
  const [[booking]] = await db.query("SELECT * FROM bookings WHERE id = ?", [req.params.id]);
  if (!booking) { req.flash("error", "Not found."); return res.redirect("/bookings"); }
  if (booking.status !== "reserved") {
    req.flash("error", "Only reserved (not yet checked-in) bookings can be edited.");
    return res.redirect(`/bookings/${booking.id}`);
  }

  const [guests] = await db.query("SELECT * FROM contacts WHERE (type='guest' OR type='both') ORDER BY name");
  const [rooms] = await db.query(
    `SELECT r.*, rt.name AS room_type_name, rt.base_rate FROM rooms r
     JOIN room_types rt ON rt.id = r.room_type_id WHERE r.status != 'out_of_order' ORDER BY r.room_number`
  );
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");

  res.render("bookings/form", { title: `Edit ${booking.booking_no}`, guests, rooms, settings, booking, isEdit: true, preselectRoom: "" });
});

router.put("/:id", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id = ?", [req.params.id]);
    if (!booking) throw new Error("Booking not found");
    if (booking.status !== "reserved") throw new Error("Only reserved bookings can be edited");

    const { guest_id, room_id, check_in_date, check_out_date, adults, children, rate_per_night, discount_amount, notes } = req.body;
    if (new Date(check_out_date) <= new Date(check_in_date)) throw new Error("Check-out date must be after the check-in date");

    await conn.beginTransaction();

    const available = await roomIsAvailable(conn, room_id, check_in_date, check_out_date, booking.id);
    if (!available) throw new Error("That room is already booked for part of the selected dates.");

    const nights = calcNights(check_in_date, check_out_date);

    await conn.query(
      `UPDATE bookings SET guest_id=?, room_id=?, check_in_date=?, check_out_date=?, adults=?, children=?,
         rate_per_night=?, nights=?, discount_amount=?, notes=? WHERE id=?`,
      [guest_id, room_id, check_in_date, check_out_date, adults || 1, children || 0,
       parseFloat(rate_per_night) || 0, nights, parseFloat(discount_amount) || 0, notes || null, req.params.id]
    );

    await recalcAndPostLedger(conn, req.params.id, req.session.user.id);

    await conn.commit();
    req.flash("success", `${booking.booking_no} updated.`);
    res.redirect(`/bookings/${booking.id}`);

  } catch (err) {
    await conn.rollback();
    console.error(err);
    req.flash("error", err.message || "Failed to update booking.");
    res.redirect(`/bookings/${req.params.id}/edit`);
  } finally {
    conn.release();
  }
});

// ═══════════════════════════════════════ CHECK-IN / CHECK-OUT ═══════

router.post("/:id/check-in", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id=?", [req.params.id]);
    if (!booking) throw new Error("Booking not found");
    if (booking.status !== "reserved") throw new Error("Only reserved bookings can be checked in");

    await conn.beginTransaction();
    await conn.query("UPDATE bookings SET status='checked_in', actual_check_in=NOW() WHERE id=?", [booking.id]);
    await conn.query("UPDATE rooms SET status='occupied' WHERE id=?", [booking.room_id]);
    await conn.commit();

    await logActivity(db, req.session.user.id, "booking_checkin", `Checked in ${booking.booking_no}`, req.ip);
    req.flash("success", `Guest checked in — ${booking.booking_no}.`);
  } catch (err) {
    await conn.rollback();
    req.flash("error", err.message || "Failed to check in.");
  } finally {
    conn.release();
  }
  res.redirect(`/bookings/${req.params.id}`);
});

router.post("/:id/check-out", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id=?", [req.params.id]);
    if (!booking) throw new Error("Booking not found");
    if (booking.status !== "checked_in") throw new Error("Only checked-in bookings can be checked out");

    await conn.beginTransaction();
    await conn.query("UPDATE bookings SET status='checked_out', actual_check_out=NOW() WHERE id=?", [booking.id]);
    await conn.query("UPDATE rooms SET status='dirty' WHERE id=?", [booking.room_id]);
    // Automatically queue a housekeeping cleaning task for the vacated room
    await conn.query(
      `INSERT INTO housekeeping_tasks (room_id, task_type, status, notes, created_by) VALUES (?, 'cleaning', 'pending', ?, ?)`,
      [booking.room_id, `Checkout turnover — ${booking.booking_no}`, req.session.user.id]
    );
    await conn.commit();

    await logActivity(db, req.session.user.id, "booking_checkout", `Checked out ${booking.booking_no}`, req.ip);
    req.flash("success", `Guest checked out — ${booking.booking_no}. Room queued for housekeeping.`);
  } catch (err) {
    await conn.rollback();
    req.flash("error", err.message || "Failed to check out.");
  } finally {
    conn.release();
  }
  res.redirect(`/bookings/${req.params.id}`);
});

// ═══════════════════════════════════════ ADD CHARGE TO FOLIO ════════

router.post("/:id/charges", isLoggedIn, canManage,
  [
    body("description").trim().notEmpty().withMessage("Description is required"),
    body("qty").isFloat({ gt: 0 }).withMessage("Quantity must be greater than 0"),
    body("unit_price").isFloat({ min: 0 }).withMessage("Unit price must be 0 or more"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect(`/bookings/${req.params.id}`);
    }

    const conn = await db.getConnection();
    try {
      const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id=?", [req.params.id]);
      if (!booking) throw new Error("Booking not found");
      if (booking.status === "cancelled" || booking.status === "no_show") throw new Error("Cannot add charges to a cancelled booking");

      const qty = parseFloat(req.body.qty) || 1;
      const price = parseFloat(req.body.unit_price) || 0;
      const taxRate = parseFloat(req.body.tax_rate) || 0;
      const discount = parseFloat(req.body.discount) || 0;
      const gross = qty * price;
      const lineTotal = gross - discount + (gross - discount) * (taxRate / 100);

      await conn.beginTransaction();
      await conn.query(
        `INSERT INTO booking_charges (booking_id, description, qty, unit_price, tax_rate, discount, line_total, charge_date, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, CURDATE(), ?)`,
        [booking.id, req.body.description.trim(), qty, price, taxRate, discount, lineTotal, req.session.user.id]
      );
      await recalcAndPostLedger(conn, booking.id, req.session.user.id);
      await conn.commit();

      req.flash("success", "Charge added to folio.");
    } catch (err) {
      await conn.rollback();
      console.error(err);
      req.flash("error", err.message || "Failed to add charge.");
    } finally {
      conn.release();
    }
    res.redirect(`/bookings/${req.params.id}`);
  }
);

router.delete("/:id/charges/:chargeId", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("DELETE FROM booking_charges WHERE id=? AND booking_id=?", [req.params.chargeId, req.params.id]);
    await recalcAndPostLedger(conn, req.params.id, req.session.user.id);
    await conn.commit();
    req.flash("success", "Charge removed.");
  } catch (err) {
    await conn.rollback();
    req.flash("error", "Failed to remove charge.");
  } finally {
    conn.release();
  }
  res.redirect(`/bookings/${req.params.id}`);
});

// ═══════════════════════════════════════ CANCEL / NO-SHOW ═══════════
// Bookings are never hard-deleted (preserves the audit trail).

router.delete("/:id", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id = ?", [req.params.id]);
    if (!booking) throw new Error("Not found");
    if (booking.status !== "reserved") throw new Error("Only reserved bookings can be cancelled — check the guest out instead if they've already arrived");

    await conn.beginTransaction();
    await conn.query("DELETE FROM ledger_entries WHERE reference_type='booking' AND reference_id = ?", [booking.id]);
    await conn.query("UPDATE bookings SET status='cancelled' WHERE id = ?", [booking.id]);
    await conn.commit();

    await logActivity(db, req.session.user.id, "booking_cancel", `Cancelled ${booking.booking_no}`, req.ip);
    req.flash("success", `${booking.booking_no} has been cancelled.`);
    res.redirect("/bookings");
    return;
  } catch (err) {
    await conn.rollback();
    req.flash("error", err.message || "Failed to cancel booking.");
    res.redirect(`/bookings/${req.params.id}`);
  } finally {
    conn.release();
  }
});

router.post("/:id/no-show", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[booking]] = await conn.query("SELECT * FROM bookings WHERE id = ?", [req.params.id]);
    if (!booking) throw new Error("Not found");
    if (booking.status !== "reserved") throw new Error("Only reserved bookings can be marked no-show");

    await conn.beginTransaction();
    await conn.query("DELETE FROM ledger_entries WHERE reference_type='booking' AND reference_id = ?", [booking.id]);
    await conn.query("UPDATE bookings SET status='no_show' WHERE id = ?", [booking.id]);
    await conn.commit();

    req.flash("success", `${booking.booking_no} marked as no-show.`);
  } catch (err) {
    await conn.rollback();
    req.flash("error", err.message || "Failed to update booking.");
  } finally {
    conn.release();
  }
  res.redirect(`/bookings/${req.params.id}`);
});

module.exports = router;
