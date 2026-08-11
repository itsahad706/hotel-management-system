// ── routes/contacts.js ────────────────────────────────────────────
// Guests & Vendors share one "contacts" table (type = guest / vendor /
// both) — one module, one set of views, less duplication.
// Filter by ?type=guest or ?type=vendor to view each list.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");

const canManage = hasRole("admin", "manager", "front_desk", "accountant");

router.get("/", isLoggedIn, async (req, res) => {
  const partyType = req.query.type === "vendor" ? "vendor" : "guest";
  const search = req.query.q ? `%${req.query.q}%` : null;

  let sql = `SELECT c.*,
      (SELECT COALESCE(SUM(b.total - b.paid_amount),0) FROM bookings b
       WHERE b.guest_id = c.id AND b.status NOT IN ('cancelled','no_show')) AS balance_due_guest,
      (SELECT COALESCE(SUM(p.total - p.paid_amount),0) FROM purchases p
       WHERE p.vendor_id = c.id AND p.status != 'cancelled') AS balance_due_vendor
     FROM contacts c WHERE (c.type = ? OR c.type = 'both')`;
  const params = [partyType];

  if (search) { sql += " AND (c.name LIKE ? OR c.company LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)"; params.push(search, search, search, search); }
  sql += " ORDER BY c.name ASC";

  const [contactsRaw] = await db.query(sql, params);
  const contacts = contactsRaw.map((c) => ({
    ...c,
    balance_due: partyType === "guest" ? c.balance_due_guest : c.balance_due_vendor,
  }));

  res.render("contacts/list", {
    title: partyType === "guest" ? "Guests" : "Vendors",
    contacts, partyType, query: req.query,
  });
});

router.get("/new", isLoggedIn, canManage, (req, res) => {
  const partyType = req.query.type === "vendor" ? "vendor" : "guest";
  res.render("contacts/form", { title: `New ${partyType === 'guest' ? 'Guest' : 'Vendor'}`, contact: { type: partyType }, partyType, isEdit: false });
});

router.post("/", isLoggedIn, canManage,
  [body("name").trim().notEmpty().withMessage("Name is required")],
  async (req, res) => {
    const errors = validationResult(req);
    const partyType = req.body.type === "vendor" ? "vendor" : "guest";
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect(`/contacts/new?type=${partyType}`);
    }
    const { name, company, email, phone, address, city, id_number, nationality, tax_number, opening_balance, type } = req.body;
    try {
      await db.query(
        `INSERT INTO contacts (type, name, company, email, phone, address, city, id_number, nationality, tax_number, opening_balance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [type || "guest", name.trim(), company || null, email || null, phone || null,
         address || null, city || null, id_number || null, nationality || null, tax_number || null, opening_balance || 0]
      );
      req.flash("success", `${partyType === "guest" ? "Guest" : "Vendor"} added.`);
      res.redirect(`/contacts?type=${partyType}`);
    } catch (err) {
      req.flash("error", "Failed to save contact.");
      res.redirect(`/contacts/new?type=${partyType}`);
    }
  }
);

router.get("/:id/edit", isLoggedIn, canManage, async (req, res) => {
  const [[contact]] = await db.query("SELECT * FROM contacts WHERE id=?", [req.params.id]);
  if (!contact) { req.flash("error", "Not found."); return res.redirect("/contacts"); }
  res.render("contacts/form", {
    title: "Edit Contact", contact, partyType: contact.type === "vendor" ? "vendor" : "guest", isEdit: true,
  });
});

router.put("/:id", isLoggedIn, canManage,
  [body("name").trim().notEmpty()],
  async (req, res) => {
    const { name, company, email, phone, address, city, id_number, nationality, tax_number, opening_balance, type, status } = req.body;
    try {
      await db.query(
        `UPDATE contacts SET type=?, name=?, company=?, email=?, phone=?, address=?, city=?, id_number=?, nationality=?, tax_number=?, opening_balance=?, status=?
         WHERE id=?`,
        [type, name.trim(), company || null, email || null, phone || null, address || null,
         city || null, id_number || null, nationality || null, tax_number || null, opening_balance || 0, status || "active", req.params.id]
      );
      req.flash("success", "Contact updated.");
      res.redirect(`/contacts?type=${type === "vendor" ? "vendor" : "guest"}`);
    } catch (err) {
      req.flash("error", "Failed to update contact.");
      res.redirect(`/contacts/${req.params.id}/edit`);
    }
  }
);

router.delete("/:id", isLoggedIn, canManage, async (req, res) => {
  try {
    await db.query("DELETE FROM contacts WHERE id=?", [req.params.id]);
    req.flash("success", "Contact deleted.");
  } catch (err) {
    req.flash("error", "Cannot delete — contact has existing bookings or purchases. Set status to Inactive instead.");
  }
  res.redirect("/contacts");
});

// Contact statement — full transaction history for this guest/vendor
router.get("/:id/statement", isLoggedIn, async (req, res) => {
  const [[contact]] = await db.query("SELECT * FROM contacts WHERE id=?", [req.params.id]);
  if (!contact) { req.flash("error", "Not found."); return res.redirect("/contacts"); }

  const [bookings] = await db.query(
    `SELECT b.*, r.room_number FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.guest_id=? ORDER BY b.check_in_date DESC`, [req.params.id]
  );
  const [purchases] = await db.query(
    `SELECT * FROM purchases WHERE vendor_id=? ORDER BY purchase_date DESC`, [req.params.id]
  );
  const [payments] = await db.query(
    `SELECT * FROM payments WHERE contact_id=? ORDER BY payment_date DESC`, [req.params.id]
  );

  res.render("contacts/statement", { title: `Statement — ${contact.name}`, contact, bookings, purchases, payments });
});

module.exports = router;
