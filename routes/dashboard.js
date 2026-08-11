// ── routes/dashboard.js ───────────────────────────────────────────
// Landing page after login. Shows a snapshot of the hotel: today's
// arrivals/departures, current occupancy, this-month revenue,
// outstanding guest balances, pending housekeeping, and recent activity.

const express = require("express");
const router = express.Router();
const db = require("../config/db");
const { isLoggedIn } = require("../middleware/auth");
const { resolveDateRange } = require("../utils/helpers");

router.get("/", isLoggedIn, async (req, res) => {
  try {
    const month = resolveDateRange({ range: "month" });
    const today = resolveDateRange({ range: "today" });

    const [[revenueMonth]] = await db.query(
      `SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS cnt FROM bookings
       WHERE status != 'cancelled' AND status != 'no_show' AND check_in_date BETWEEN ? AND ?`,
      [month.startDate, month.endDate]
    );
    const [[purchasesMonth]] = await db.query(
      `SELECT COALESCE(SUM(total),0) AS total FROM purchases
       WHERE status != 'cancelled' AND purchase_date BETWEEN ? AND ?`,
      [month.startDate, month.endDate]
    );
    const [[arrivalsToday]] = await db.query(
      `SELECT COUNT(*) AS cnt FROM bookings WHERE check_in_date = ? AND status = 'reserved'`, [today.startDate]
    );
    const [[departuresToday]] = await db.query(
      `SELECT COUNT(*) AS cnt FROM bookings WHERE check_out_date = ? AND status = 'checked_in'`, [today.startDate]
    );
    const [[receivable]] = await db.query(
      `SELECT COALESCE(SUM(total - paid_amount),0) AS total FROM bookings
       WHERE status NOT IN ('cancelled','no_show')`
    );
    const [[roomCounts]] = await db.query(
      `SELECT COUNT(*) AS total, SUM(status='occupied') AS occupied, SUM(status='available') AS available,
              SUM(status='dirty') AS dirty, SUM(status='maintenance') AS maintenance, SUM(status='out_of_order') AS out_of_order
       FROM rooms`
    );
    const occupancyRate = roomCounts.total > 0 ? (Number(roomCounts.occupied) / Number(roomCounts.total)) * 100 : 0;

    const [[pendingTasks]] = await db.query("SELECT COUNT(*) AS cnt FROM housekeeping_tasks WHERE status != 'done'");

    const [todaysArrivals] = await db.query(
      `SELECT b.id, b.booking_no, c.name AS guest_name, r.room_number, b.status
       FROM bookings b JOIN contacts c ON c.id=b.guest_id JOIN rooms r ON r.id=b.room_id
       WHERE b.check_in_date = ? AND b.status IN ('reserved','checked_in') ORDER BY b.id LIMIT 8`,
      [today.startDate]
    );
    const [todaysDepartures] = await db.query(
      `SELECT b.id, b.booking_no, c.name AS guest_name, r.room_number, b.status
       FROM bookings b JOIN contacts c ON c.id=b.guest_id JOIN rooms r ON r.id=b.room_id
       WHERE b.check_out_date = ? AND b.status = 'checked_in' ORDER BY b.id LIMIT 8`,
      [today.startDate]
    );
    const [recentBookings] = await db.query(
      `SELECT b.id, b.booking_no, b.check_in_date, b.total, b.status, c.name AS guest_name
       FROM bookings b JOIN contacts c ON c.id = b.guest_id
       ORDER BY b.id DESC LIMIT 6`
    );
    const [recentActivity] = await db.query(
      `SELECT a.action, a.description, a.created_at, u.name AS user_name
       FROM activity_logs a LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.id DESC LIMIT 8`
    );

    // Last 7 days occupied-room trend for the chart
    const [occupancyTrend] = await db.query(
      `SELECT check_in_date AS d, COUNT(DISTINCT room_id) AS occupied FROM bookings
       WHERE status IN ('checked_in','checked_out') AND check_in_date >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)
       GROUP BY check_in_date ORDER BY d ASC`
    );

    res.render("dashboard/index", {
      title: "Dashboard",
      currentPath: "/dashboard",
      revenueMonth, purchasesMonth, arrivalsToday, departuresToday, receivable,
      roomCounts, occupancyRate, pendingTasks, todaysArrivals, todaysDepartures,
      recentBookings, recentActivity, occupancyTrend,
    });

  } catch (err) {
    console.error(err);
    req.flash("error", "Failed to load dashboard.");
    res.render("dashboard/index", {
      title: "Dashboard", currentPath: "/dashboard",
      revenueMonth: { total: 0 }, purchasesMonth: { total: 0 },
      arrivalsToday: { cnt: 0 }, departuresToday: { cnt: 0 }, receivable: { total: 0 },
      roomCounts: { total: 0, occupied: 0, available: 0, dirty: 0, maintenance: 0, out_of_order: 0 },
      occupancyRate: 0, pendingTasks: { cnt: 0 },
      todaysArrivals: [], todaysDepartures: [], recentBookings: [], recentActivity: [], occupancyTrend: [],
    });
  }
});

module.exports = router;
