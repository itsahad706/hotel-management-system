// ── routes/reports.js ─────────────────────────────────────────────
// All reports support the same date-range filtering pattern
// (?range=today|week|month|year|all|custom&from=&to=) and each
// report page has a Print button (uses public/css/print.css).

const express = require("express");
const router = express.Router();
const db = require("../config/db");
const { isLoggedIn } = require("../middleware/auth");
const { resolveDateRange } = require("../utils/helpers");

// ── Reports hub ─────────────────────────────────────────────────────
router.get("/", isLoggedIn, (req, res) => {
  res.render("reports/index", { title: "Reports" });
});

// ── Occupancy report ──────────────────────────────────────────────────
router.get("/occupancy", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);

  const [rows] = await db.query(
    `SELECT b.*, c.name AS guest_name, r.room_number, rt.name AS room_type_name
     FROM bookings b JOIN contacts c ON c.id=b.guest_id JOIN rooms r ON r.id=b.room_id JOIN room_types rt ON rt.id=r.room_type_id
     WHERE b.status NOT IN ('cancelled','no_show') AND b.check_in_date BETWEEN ? AND ?
     ORDER BY b.check_in_date ASC`,
    [dateRange.startDate, dateRange.endDate]
  );

  const [[roomTotal]] = await db.query("SELECT COUNT(*) AS cnt FROM rooms WHERE status != 'out_of_order'");
  const [[summary]] = await db.query(
    `SELECT COUNT(*) AS booking_count, COALESCE(SUM(nights),0) AS room_nights_sold
     FROM bookings WHERE status NOT IN ('cancelled','no_show') AND check_in_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );

  const days = Math.max(1, Math.round((new Date(dateRange.endDate) - new Date(dateRange.startDate)) / 86400000) + 1);
  const roomNightsAvailable = Number(roomTotal.cnt) * days;
  const occupancyRate = roomNightsAvailable > 0 ? (Number(summary.room_nights_sold) / roomNightsAvailable) * 100 : 0;

  const [byRoomType] = await db.query(
    `SELECT rt.name, COUNT(b.id) AS bookings, COALESCE(SUM(b.nights),0) AS nights, COALESCE(SUM(b.total),0) AS revenue
     FROM bookings b JOIN rooms r ON r.id=b.room_id JOIN room_types rt ON rt.id=r.room_type_id
     WHERE b.status NOT IN ('cancelled','no_show') AND b.check_in_date BETWEEN ? AND ?
     GROUP BY rt.id ORDER BY revenue DESC`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("reports/occupancy", { title: "Occupancy Report", dateRange, rows, summary, occupancyRate, roomTotal, byRoomType });
});

// ── Revenue report ─────────────────────────────────────────────────────
router.get("/revenue", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);

  const [[summary]] = await db.query(
    `SELECT COUNT(*) AS booking_count, COALESCE(SUM(room_charge),0) AS room_revenue,
            COALESCE(SUM(extra_charges),0) AS other_revenue, COALESCE(SUM(total),0) AS total_revenue,
            COALESCE(SUM(paid_amount),0) AS total_collected
     FROM bookings WHERE status NOT IN ('cancelled','no_show') AND check_in_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );

  const [byDay] = await db.query(
    `SELECT check_in_date AS d, COALESCE(SUM(total),0) AS total FROM bookings
     WHERE status NOT IN ('cancelled','no_show') AND check_in_date BETWEEN ? AND ?
     GROUP BY check_in_date ORDER BY d ASC`,
    [dateRange.startDate, dateRange.endDate]
  );

  const [topGuests] = await db.query(
    `SELECT c.name, COUNT(b.id) AS booking_count, SUM(b.total) AS total_spent
     FROM bookings b JOIN contacts c ON c.id=b.guest_id
     WHERE b.status NOT IN ('cancelled','no_show') AND b.check_in_date BETWEEN ? AND ?
     GROUP BY c.id ORDER BY total_spent DESC LIMIT 10`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("reports/revenue", { title: "Revenue Report", dateRange, summary, byDay, topGuests });
});

// ── Purchases report ────────────────────────────────────────────────────
router.get("/purchases", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);

  const [rows] = await db.query(
    `SELECT p.*, c.name AS vendor_name FROM purchases p JOIN contacts c ON c.id=p.vendor_id
     WHERE p.status != 'cancelled' AND p.purchase_date BETWEEN ? AND ?
     ORDER BY p.purchase_date ASC`,
    [dateRange.startDate, dateRange.endDate]
  );

  const [[summary]] = await db.query(
    `SELECT COUNT(*) AS purchase_count, COALESCE(SUM(total),0) AS total_purchases,
            COALESCE(SUM(paid_amount),0) AS total_paid
     FROM purchases WHERE status != 'cancelled' AND purchase_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );

  const [topVendors] = await db.query(
    `SELECT c.name, COUNT(p.id) AS purchase_count, SUM(p.total) AS total_spent
     FROM purchases p JOIN contacts c ON c.id=p.vendor_id
     WHERE p.status != 'cancelled' AND p.purchase_date BETWEEN ? AND ?
     GROUP BY c.id ORDER BY total_spent DESC LIMIT 10`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("reports/purchases", { title: "Purchases Report", dateRange, rows, summary, topVendors });
});

// ── Guests report ────────────────────────────────────────────────────────
router.get("/guests", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);

  const [rows] = await db.query(
    `SELECT c.id, c.name, c.phone, c.email, c.nationality,
            COUNT(b.id) AS total_bookings, COALESCE(SUM(b.total),0) AS total_spent,
            COALESCE(SUM(b.total - b.paid_amount),0) AS balance_due
     FROM contacts c JOIN bookings b ON b.guest_id = c.id
     WHERE (c.type='guest' OR c.type='both') AND b.status NOT IN ('cancelled','no_show') AND b.check_in_date BETWEEN ? AND ?
     GROUP BY c.id ORDER BY total_spent DESC`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("reports/guests", { title: "Guests Report", dateRange, rows });
});

// ── Financial summary (Profit & Loss, simplified) ──────────────────────
router.get("/financial", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);

  const [[revenue]] = await db.query(
    `SELECT COALESCE(SUM(total),0) AS total FROM bookings
     WHERE status NOT IN ('cancelled','no_show') AND check_in_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );
  const [[purchases]] = await db.query(
    `SELECT COALESCE(SUM(total),0) AS total FROM purchases
     WHERE status != 'cancelled' AND purchase_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );
  const [[expenses]] = await db.query(
    `SELECT COALESCE(SUM(amount),0) AS total FROM expenses WHERE expense_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );
  const [expenseBreakdown] = await db.query(
    `SELECT category, COALESCE(SUM(amount),0) AS total FROM expenses
     WHERE expense_date BETWEEN ? AND ? GROUP BY category ORDER BY total DESC`,
    [dateRange.startDate, dateRange.endDate]
  );

  const netProfit = Number(revenue.total) - Number(purchases.total) - Number(expenses.total);

  res.render("reports/financial", { title: "Financial Summary", dateRange, revenue, purchases, expenses, expenseBreakdown, netProfit });
});

module.exports = router;
