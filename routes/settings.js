// ── routes/settings.js ────────────────────────────────────────────
// Hotel profile & system configuration — currency, tax rate, check-in
// / check-out times, booking/purchase number prefixes. Editing here
// changes behavior across the whole app without touching any code.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { logActivity } = require("../utils/helpers");

router.get("/", isLoggedIn, async (req, res) => {
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");
  res.render("settings/index", { title: "Settings", settings });
});

router.put("/", isLoggedIn, hasRole("admin"),
  [
    body("hotel_name").trim().notEmpty().withMessage("Hotel name is required"),
    body("default_tax_rate").isFloat({ min: 0, max: 100 }).withMessage("Tax rate must be between 0 and 100"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/settings");
    }
    const {
      hotel_name, address, phone, email, tax_number,
      currency_symbol, default_tax_rate, check_in_time, check_out_time,
      booking_prefix, purchase_prefix,
    } = req.body;

    try {
      await db.query(
        `UPDATE hotel_settings SET hotel_name=?, address=?, phone=?, email=?, tax_number=?,
         currency_symbol=?, default_tax_rate=?, check_in_time=?, check_out_time=?, booking_prefix=?, purchase_prefix=?`,
        [hotel_name.trim(), address || null, phone || null, email || null, tax_number || null,
         currency_symbol || "$", default_tax_rate || 0, check_in_time || "14:00", check_out_time || "12:00",
         booking_prefix || "BKG-", purchase_prefix || "PO-"]
      );
      await logActivity(db, req.session.user.id, "settings_update", "Updated hotel settings", req.ip);
      req.flash("success", "Settings updated successfully.");
    } catch (err) {
      console.error(err);
      req.flash("error", "Failed to update settings.");
    }
    res.redirect("/settings");
  }
);

module.exports = router;
