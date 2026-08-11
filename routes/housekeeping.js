// ── routes/housekeeping.js ────────────────────────────────────────
// Room turnover & maintenance task board. Tasks are created manually
// here, or automatically when a guest checks out (see routes/bookings.js).
// Completing a "cleaning" or "turnover" task automatically returns the
// room to "available" status.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { logActivity } = require("../utils/helpers");

const canManage = hasRole("admin", "manager", "housekeeping");

router.get("/", isLoggedIn, async (req, res) => {
  const statusFilter = req.query.status || "";
  let sql = `SELECT h.*, r.room_number, u.name AS assigned_name
             FROM housekeeping_tasks h
             JOIN rooms r ON r.id = h.room_id
             LEFT JOIN users u ON u.id = h.assigned_to
             WHERE 1=1`;
  const params = [];
  if (statusFilter) { sql += " AND h.status = ?"; params.push(statusFilter); }
  sql += " ORDER BY FIELD(h.status,'pending','in_progress','done'), h.created_at DESC";

  const [tasks] = await db.query(sql, params);
  const [[counts]] = await db.query(
    `SELECT SUM(status='pending') AS pending, SUM(status='in_progress') AS in_progress, SUM(status='done') AS done
     FROM housekeeping_tasks`
  );
  const [rooms] = await db.query("SELECT * FROM rooms ORDER BY room_number");
  const [staff] = await db.query("SELECT id, name FROM users WHERE role IN ('housekeeping','admin','manager') AND status='active' ORDER BY name");

  res.render("housekeeping/list", { title: "Housekeeping", tasks, counts, statusFilter, rooms, staff });
});

router.post("/", isLoggedIn, canManage,
  [
    body("room_id").isInt().withMessage("Please select a room"),
    body("task_type").isIn(["cleaning", "maintenance", "inspection", "turnover"]),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/housekeeping");
    }
    const { room_id, task_type, assigned_to, notes } = req.body;
    try {
      await db.query(
        `INSERT INTO housekeeping_tasks (room_id, task_type, assigned_to, notes, created_by) VALUES (?, ?, ?, ?, ?)`,
        [room_id, task_type, assigned_to || null, notes || null, req.session.user.id]
      );
      req.flash("success", "Task created.");
    } catch (err) {
      req.flash("error", "Failed to create task.");
    }
    res.redirect("/housekeeping");
  }
);

router.put("/:id/status", isLoggedIn, canManage, async (req, res) => {
  const { status } = req.body;
  if (!["pending", "in_progress", "done"].includes(status)) {
    req.flash("error", "Invalid status.");
    return res.redirect("/housekeeping");
  }

  const conn = await db.getConnection();
  try {
    const [[task]] = await conn.query("SELECT * FROM housekeeping_tasks WHERE id=?", [req.params.id]);
    if (!task) throw new Error("Task not found");

    await conn.beginTransaction();
    await conn.query(
      `UPDATE housekeeping_tasks SET status=?, completed_at=${status === "done" ? "NOW()" : "NULL"} WHERE id=?`,
      [status, req.params.id]
    );

    // Completing a cleaning/turnover task frees the room back up
    if (status === "done" && (task.task_type === "cleaning" || task.task_type === "turnover")) {
      await conn.query("UPDATE rooms SET status='available' WHERE id=? AND status='dirty'", [task.room_id]);
    }
    if (status === "in_progress" && task.task_type === "maintenance") {
      await conn.query("UPDATE rooms SET status='maintenance' WHERE id=?", [task.room_id]);
    }

    await conn.commit();
    await logActivity(db, req.session.user.id, "housekeeping_update", `Task #${req.params.id} marked ${status}`, req.ip);
    req.flash("success", "Task updated.");
  } catch (err) {
    await conn.rollback();
    req.flash("error", err.message || "Failed to update task.");
  } finally {
    conn.release();
  }
  res.redirect("/housekeeping");
});

router.delete("/:id", isLoggedIn, canManage, async (req, res) => {
  try {
    await db.query("DELETE FROM housekeeping_tasks WHERE id=?", [req.params.id]);
    req.flash("success", "Task deleted.");
  } catch (err) {
    req.flash("error", "Failed to delete task.");
  }
  res.redirect("/housekeeping");
});

module.exports = router;
