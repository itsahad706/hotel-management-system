// ── routes/rooms.js ───────────────────────────────────────────────
// Room Types (categories of room with a base rate) and Rooms
// (physical rooms, each with a live status: available / occupied /
// dirty / maintenance / out_of_order). Front desk & housekeeping both
// read this; only admin/manager edit the room inventory itself.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");

const canManage = hasRole("admin", "manager");
const canChangeStatus = hasRole("admin", "manager", "housekeeping", "front_desk");

// ═══════════════════════════════════ ROOM TYPES ═══════════════════

router.get("/types", isLoggedIn, async (req, res) => {
  const [roomTypes] = await db.query(
    `SELECT rt.*, (SELECT COUNT(*) FROM rooms r WHERE r.room_type_id = rt.id) AS room_count
     FROM room_types rt ORDER BY rt.base_rate ASC`
  );
  res.render("rooms/types", { title: "Room Types", roomTypes });
});

router.post("/types", isLoggedIn, canManage,
  [
    body("name").trim().notEmpty().withMessage("Room type name is required"),
    body("base_rate").isFloat({ min: 0 }).withMessage("Base rate must be a positive number"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/rooms/types");
    }
    const { name, description, base_rate, capacity, amenities } = req.body;
    try {
      await db.query(
        `INSERT INTO room_types (name, description, base_rate, capacity, amenities) VALUES (?, ?, ?, ?, ?)`,
        [name.trim(), description || null, base_rate, capacity || 2, amenities || null]
      );
      req.flash("success", "Room type added.");
    } catch (err) {
      req.flash("error", err.code === "ER_DUP_ENTRY" ? "A room type with that name already exists." : "Failed to add room type.");
    }
    res.redirect("/rooms/types");
  }
);

router.put("/types/:id", isLoggedIn, canManage,
  [body("name").trim().notEmpty(), body("base_rate").isFloat({ min: 0 })],
  async (req, res) => {
    const { name, description, base_rate, capacity, amenities, status } = req.body;
    try {
      await db.query(
        `UPDATE room_types SET name=?, description=?, base_rate=?, capacity=?, amenities=?, status=? WHERE id=?`,
        [name.trim(), description || null, base_rate, capacity || 2, amenities || null, status || "active", req.params.id]
      );
      req.flash("success", "Room type updated.");
    } catch (err) {
      req.flash("error", "Failed to update room type.");
    }
    res.redirect("/rooms/types");
  }
);

router.delete("/types/:id", isLoggedIn, canManage, async (req, res) => {
  try {
    await db.query("DELETE FROM room_types WHERE id=?", [req.params.id]);
    req.flash("success", "Room type deleted.");
  } catch (err) {
    req.flash("error", "Cannot delete — rooms are still assigned to this type.");
  }
  res.redirect("/rooms/types");
});

// ═══════════════════════════════════ ROOMS ═════════════════════════

router.get("/", isLoggedIn, async (req, res) => {
  const statusFilter = req.query.status || "";
  let sql = `SELECT r.*, rt.name AS room_type_name, rt.base_rate
             FROM rooms r JOIN room_types rt ON rt.id = r.room_type_id WHERE 1=1`;
  const params = [];
  if (statusFilter) { sql += " AND r.status = ?"; params.push(statusFilter); }
  sql += " ORDER BY r.room_number ASC";

  const [rooms] = await db.query(sql, params);
  const [[counts]] = await db.query(
    `SELECT
       SUM(status='available') AS available, SUM(status='occupied') AS occupied,
       SUM(status='dirty') AS dirty, SUM(status='maintenance') AS maintenance,
       SUM(status='out_of_order') AS out_of_order, COUNT(*) AS total
     FROM rooms`
  );
  const [roomTypes] = await db.query("SELECT * FROM room_types WHERE status='active' ORDER BY name");

  res.render("rooms/list", { title: "Rooms", rooms, counts, statusFilter, roomTypes });
});

router.get("/new", isLoggedIn, canManage, async (req, res) => {
  const [roomTypes] = await db.query("SELECT * FROM room_types WHERE status='active' ORDER BY name");
  res.render("rooms/form", { title: "New Room", room: {}, roomTypes, isEdit: false });
});

router.post("/", isLoggedIn, canManage,
  [
    body("room_number").trim().notEmpty().withMessage("Room number is required"),
    body("room_type_id").isInt().withMessage("Please select a room type"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/rooms/new");
    }
    const { room_number, room_type_id, floor, notes } = req.body;
    try {
      await db.query(
        `INSERT INTO rooms (room_number, room_type_id, floor, notes) VALUES (?, ?, ?, ?)`,
        [room_number.trim(), room_type_id, floor || null, notes || null]
      );
      req.flash("success", `Room ${room_number} added.`);
      res.redirect("/rooms");
    } catch (err) {
      req.flash("error", err.code === "ER_DUP_ENTRY" ? "That room number already exists." : "Failed to add room.");
      res.redirect("/rooms/new");
    }
  }
);

router.get("/:id/edit", isLoggedIn, canManage, async (req, res) => {
  const [[room]] = await db.query("SELECT * FROM rooms WHERE id=?", [req.params.id]);
  if (!room) { req.flash("error", "Room not found."); return res.redirect("/rooms"); }
  const [roomTypes] = await db.query("SELECT * FROM room_types ORDER BY name");
  res.render("rooms/form", { title: `Edit Room ${room.room_number}`, room, roomTypes, isEdit: true });
});

router.put("/:id", isLoggedIn, canManage,
  [body("room_number").trim().notEmpty(), body("room_type_id").isInt()],
  async (req, res) => {
    const { room_number, room_type_id, floor, notes, status } = req.body;
    try {
      await db.query(
        `UPDATE rooms SET room_number=?, room_type_id=?, floor=?, notes=?, status=? WHERE id=?`,
        [room_number.trim(), room_type_id, floor || null, notes || null, status || "available", req.params.id]
      );
      req.flash("success", "Room updated.");
      res.redirect("/rooms");
    } catch (err) {
      req.flash("error", err.code === "ER_DUP_ENTRY" ? "That room number already exists." : "Failed to update room.");
      res.redirect(`/rooms/${req.params.id}/edit`);
    }
  }
);

router.delete("/:id", isLoggedIn, canManage, async (req, res) => {
  try {
    await db.query("DELETE FROM rooms WHERE id=?", [req.params.id]);
    req.flash("success", "Room deleted.");
  } catch (err) {
    req.flash("error", "Cannot delete — this room has booking or housekeeping history. Mark it Out of Order instead.");
  }
  res.redirect("/rooms");
});

// ── Quick status change (used from the room board & housekeeping) ────
router.post("/:id/status", isLoggedIn, canChangeStatus, async (req, res) => {
  const { status } = req.body;
  const allowed = ["available", "occupied", "dirty", "maintenance", "out_of_order"];
  if (!allowed.includes(status)) {
    req.flash("error", "Invalid room status.");
    return res.redirect("/rooms");
  }
  try {
    await db.query("UPDATE rooms SET status=? WHERE id=?", [status, req.params.id]);
    req.flash("success", "Room status updated.");
  } catch (err) {
    req.flash("error", "Failed to update room status.");
  }
  res.redirect(req.get("Referrer") || "/rooms");
});

module.exports = router;
