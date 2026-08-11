// ── routes/users.js ───────────────────────────────────────────────
// Admin-only: create/manage user accounts and roles.
// This is the module that makes the system's access control
// configurable — no code changes needed to grant/revoke permissions,
// just change a user's role here.

const express = require("express");
const router = express.Router();
const bcrypt = require("bcrypt");
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { logActivity } = require("../utils/helpers");

const adminOnly = hasRole("admin");
const ROLES = ["admin", "manager", "front_desk", "housekeeping", "accountant"];

router.get("/", isLoggedIn, adminOnly, async (req, res) => {
  const [users] = await db.query(
    "SELECT id, name, username, email, role, status, last_login, created_at FROM users ORDER BY name"
  );
  res.render("users/list", { title: "Users", users });
});

router.get("/new", isLoggedIn, adminOnly, (req, res) => {
  res.render("users/form", { title: "New User", userRecord: {}, isEdit: false });
});

router.post("/", isLoggedIn, adminOnly,
  [
    body("name").trim().notEmpty().withMessage("Name is required"),
    body("username").trim().isLength({ min: 3 }).withMessage("Username must be at least 3 characters"),
    body("email").trim().isEmail().withMessage("A valid email is required"),
    body("password").isLength({ min: 6 }).withMessage("Password must be at least 6 characters"),
    body("role").isIn(ROLES),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/users/new");
    }
    const { name, username, email, password, role } = req.body;
    try {
      const hash = await bcrypt.hash(password, 10);
      await db.query(
        "INSERT INTO users (name, username, email, password, role, status) VALUES (?, ?, ?, ?, ?, 'active')",
        [name.trim(), username.trim(), email.trim(), hash, role]
      );
      await logActivity(db, req.session.user.id, "user_create", `Created user ${username}`, req.ip);
      req.flash("success", "User created successfully.");
      res.redirect("/users");
    } catch (err) {
      req.flash("error", err.code === "ER_DUP_ENTRY" ? "Username or email already in use." : "Failed to create user.");
      res.redirect("/users/new");
    }
  }
);

router.get("/:id/edit", isLoggedIn, adminOnly, async (req, res) => {
  const [[userRecord]] = await db.query("SELECT id, name, username, email, role, status FROM users WHERE id=?", [req.params.id]);
  if (!userRecord) { req.flash("error", "User not found."); return res.redirect("/users"); }
  res.render("users/form", { title: "Edit User", userRecord, isEdit: true });
});

router.put("/:id", isLoggedIn, adminOnly,
  [
    body("name").trim().notEmpty(),
    body("email").trim().isEmail(),
    body("role").isIn(ROLES),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect(`/users/${req.params.id}/edit`);
    }

    // Prevent an admin from locking themselves out by demoting/deactivating their own account
    if (Number(req.params.id) === req.session.user.id && req.body.role !== "admin") {
      req.flash("error", "You cannot change your own role away from admin.");
      return res.redirect(`/users/${req.params.id}/edit`);
    }

    const { name, email, role, status } = req.body;
    try {
      await db.query("UPDATE users SET name=?, email=?, role=?, status=? WHERE id=?",
        [name.trim(), email.trim(), role, status || "active", req.params.id]);

      if (req.body.password) {
        if (req.body.password.length < 6) {
          req.flash("error", "New password must be at least 6 characters.");
          return res.redirect(`/users/${req.params.id}/edit`);
        }
        const hash = await bcrypt.hash(req.body.password, 10);
        await db.query("UPDATE users SET password=? WHERE id=?", [hash, req.params.id]);
      }

      await logActivity(db, req.session.user.id, "user_update", `Updated user #${req.params.id}`, req.ip);
      req.flash("success", "User updated.");
      res.redirect("/users");
    } catch (err) {
      req.flash("error", "Failed to update user.");
      res.redirect(`/users/${req.params.id}/edit`);
    }
  }
);

router.delete("/:id", isLoggedIn, adminOnly, async (req, res) => {
  if (Number(req.params.id) === req.session.user.id) {
    req.flash("error", "You cannot delete your own account.");
    return res.redirect("/users");
  }
  try {
    await db.query("DELETE FROM users WHERE id=?", [req.params.id]);
    req.flash("success", "User deleted.");
  } catch (err) {
    req.flash("error", "Cannot delete — user has created records. Set status to Inactive instead.");
  }
  res.redirect("/users");
});

// ── Activity log (admin visibility into everything happening) ──────
router.get("/activity/log", isLoggedIn, adminOnly, async (req, res) => {
  const [logs] = await db.query(
    `SELECT a.*, u.name AS user_name FROM activity_logs a LEFT JOIN users u ON u.id=a.user_id
     ORDER BY a.id DESC LIMIT 300`
  );
  res.render("users/activity", { title: "Activity Log", logs });
});

module.exports = router;
