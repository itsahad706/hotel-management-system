// ── routes/purchases.js ───────────────────────────────────────────
// Vendor purchase invoices — hotel supplies, linen, F&B stock, etc.
// Adapted from the same "document engine" pattern used for bookings,
// simplified since there's no room/stock dimension here — just line
// items, totals, and a ledger post (debit Operating Expenses, credit
// Accounts Payable).

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { resolveDateRange, nextRefNumber, logActivity } = require("../utils/helpers");

const canManage = hasRole("admin", "manager", "accountant");

// ── Helper: normalize the items array from the submitted form ────────
function parseItems(body) {
  let items = body.items || [];
  if (!Array.isArray(items)) items = [items];
  return items
    .filter((it) => it && it.description && Number(it.qty) > 0)
    .map((it) => {
      const qty = parseFloat(it.qty) || 0;
      const price = parseFloat(it.unit_price) || 0;
      const taxRate = parseFloat(it.tax_rate) || 0;
      const discount = parseFloat(it.discount) || 0;
      const gross = qty * price;
      const taxAmt = (gross - discount) * (taxRate / 100);
      const lineTotal = gross - discount + taxAmt;
      return { description: it.description.trim(), qty, unit_price: price, tax_rate: taxRate, discount, line_total: lineTotal, _gross: gross, _taxAmt: taxAmt };
    });
}

function computeTotals(items) {
  const subtotal = items.reduce((s, i) => s + i._gross, 0);
  const discount_amount = items.reduce((s, i) => s + i.discount, 0);
  const tax_amount = items.reduce((s, i) => s + i._taxAmt, 0);
  const total = subtotal - discount_amount + tax_amount;
  return { subtotal, discount_amount, tax_amount, total };
}

async function postLedger(conn, purchase, userId) {
  const [[debitAcc]] = await conn.query("SELECT id FROM accounts WHERE name = 'Operating Expenses' LIMIT 1");
  const [[creditAcc]] = await conn.query("SELECT id FROM accounts WHERE name = 'Accounts Payable' LIMIT 1");
  if (!debitAcc || !creditAcc) return;

  await conn.query(
    `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
     VALUES (?, 'debit', ?, ?, 'purchase', ?, ?, ?)`,
    [debitAcc.id, purchase.total, `Purchase ${purchase.purchase_no}`, purchase.id, purchase.purchase_date, userId]
  );
  await conn.query(
    `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
     VALUES (?, 'credit', ?, ?, 'purchase', ?, ?, ?)`,
    [creditAcc.id, purchase.total, `Purchase ${purchase.purchase_no}`, purchase.id, purchase.purchase_date, userId]
  );
}

// ═══════════════════════════════════════ LIST ═══════════════════════

router.get("/", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);
  const statusFilter = req.query.status || "";
  const search = req.query.q ? `%${req.query.q}%` : null;

  let sql = `SELECT p.*, c.name AS vendor_name FROM purchases p
             JOIN contacts c ON c.id = p.vendor_id
             WHERE p.purchase_date BETWEEN ? AND ?`;
  const params = [dateRange.startDate, dateRange.endDate];

  if (statusFilter) { sql += " AND p.status = ?"; params.push(statusFilter); }
  if (search) { sql += " AND (p.purchase_no LIKE ? OR c.name LIKE ?)"; params.push(search, search); }
  sql += " ORDER BY p.purchase_date DESC, p.id DESC";

  const [purchases] = await db.query(sql, params);
  const [[totals]] = await db.query(
    `SELECT COALESCE(SUM(total),0) AS grand_total, COALESCE(SUM(paid_amount),0) AS grand_paid
     FROM purchases WHERE status != 'cancelled' AND purchase_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("purchases/list", { title: "Purchases", purchases, dateRange, totals, query: req.query });
});

// ═══════════════════════════════════════ NEW / CREATE ═══════════════

router.get("/new", isLoggedIn, canManage, async (req, res) => {
  const [vendors] = await db.query("SELECT * FROM contacts WHERE (type='vendor' OR type='both') AND status='active' ORDER BY name");
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");
  res.render("purchases/form", { title: "New Purchase", vendors, settings, purchase: {}, items: [], isEdit: false });
});

router.post("/", isLoggedIn, canManage,
  [
    body("vendor_id").isInt().withMessage("Please select a vendor"),
    body("purchase_date").isDate().withMessage("Please provide a valid date"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    const items = parseItems(req.body);

    if (!errors.isEmpty() || items.length === 0) {
      req.flash("error", !errors.isEmpty() ? errors.array()[0].msg : "Add at least one line item.");
      return res.redirect("/purchases/new");
    }

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      const [[settings]] = await conn.query("SELECT * FROM hotel_settings LIMIT 1");
      const purchaseNo = await nextRefNumber(conn, "purchases", "purchase_no", settings.purchase_prefix);

      const { subtotal, discount_amount, tax_amount, total } = computeTotals(items);

      const [result] = await conn.query(
        `INSERT INTO purchases (purchase_no, vendor_id, purchase_date, due_date, subtotal, tax_amount, discount_amount, total, paid_amount, status, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'confirmed', ?, ?)`,
        [purchaseNo, req.body.vendor_id, req.body.purchase_date, req.body.due_date || null,
         subtotal, tax_amount, discount_amount, total, req.body.notes || null, req.session.user.id]
      );
      const purchaseId = result.insertId;

      for (const it of items) {
        await conn.query(
          `INSERT INTO purchase_items (purchase_id, description, qty, unit_price, tax_rate, discount, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [purchaseId, it.description, it.qty, it.unit_price, it.tax_rate, it.discount, it.line_total]
        );
      }

      await postLedger(conn, { id: purchaseId, purchase_no: purchaseNo, total, purchase_date: req.body.purchase_date }, req.session.user.id);

      await conn.commit();
      await logActivity(db, req.session.user.id, "purchase_create", `Created ${purchaseNo}`, req.ip);

      req.flash("success", `Purchase ${purchaseNo} created.`);
      res.redirect(`/purchases/${purchaseId}`);

    } catch (err) {
      await conn.rollback();
      console.error(err);
      req.flash("error", "Failed to save purchase.");
      res.redirect("/purchases/new");
    } finally {
      conn.release();
    }
  }
);

// ═══════════════════════════════════════ VIEW / PRINT ═══════════════

router.get("/:id", isLoggedIn, async (req, res) => {
  const [[purchase]] = await db.query(
    `SELECT p.*, c.name AS vendor_name, c.company, c.address, c.phone, c.email, c.tax_number
     FROM purchases p JOIN contacts c ON c.id = p.vendor_id WHERE p.id = ?`, [req.params.id]
  );
  if (!purchase) { req.flash("error", "Purchase not found."); return res.redirect("/purchases"); }

  const [items] = await db.query("SELECT * FROM purchase_items WHERE purchase_id = ?", [req.params.id]);
  const [payments] = await db.query("SELECT * FROM payments WHERE payment_type='purchase' AND reference_id = ? ORDER BY payment_date DESC", [req.params.id]);
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");

  res.render("purchases/view", { title: purchase.purchase_no, purchase, items, payments, settings });
});

// ═══════════════════════════════════════ EDIT / UPDATE ══════════════

router.get("/:id/edit", isLoggedIn, canManage, async (req, res) => {
  const [[purchase]] = await db.query("SELECT * FROM purchases WHERE id = ?", [req.params.id]);
  if (!purchase) { req.flash("error", "Not found."); return res.redirect("/purchases"); }
  if (Number(purchase.paid_amount) > 0) {
    req.flash("error", "Cannot edit a purchase that already has payments recorded. Cancel it instead.");
    return res.redirect(`/purchases/${purchase.id}`);
  }

  const [items] = await db.query("SELECT * FROM purchase_items WHERE purchase_id = ?", [req.params.id]);
  const [vendors] = await db.query("SELECT * FROM contacts WHERE (type='vendor' OR type='both') ORDER BY name");
  const [[settings]] = await db.query("SELECT * FROM hotel_settings LIMIT 1");

  res.render("purchases/form", { title: `Edit ${purchase.purchase_no}`, vendors, settings, purchase, items, isEdit: true });
});

router.put("/:id", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[purchase]] = await conn.query("SELECT * FROM purchases WHERE id = ?", [req.params.id]);
    if (!purchase) throw new Error("Purchase not found");
    if (Number(purchase.paid_amount) > 0) throw new Error("Cannot edit a purchase with payments recorded");

    const items = parseItems(req.body);
    if (items.length === 0) throw new Error("Add at least one line item");

    await conn.beginTransaction();

    await conn.query("DELETE FROM purchase_items WHERE purchase_id = ?", [req.params.id]);
    await conn.query("DELETE FROM ledger_entries WHERE reference_type='purchase' AND reference_id = ?", [req.params.id]);

    const { subtotal, discount_amount, tax_amount, total } = computeTotals(items);

    await conn.query(
      `UPDATE purchases SET vendor_id=?, purchase_date=?, due_date=?, subtotal=?, tax_amount=?, discount_amount=?, total=?, notes=?
       WHERE id=?`,
      [req.body.vendor_id, req.body.purchase_date, req.body.due_date || null, subtotal, tax_amount, discount_amount, total, req.body.notes || null, req.params.id]
    );

    for (const it of items) {
      await conn.query(
        `INSERT INTO purchase_items (purchase_id, description, qty, unit_price, tax_rate, discount, line_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [req.params.id, it.description, it.qty, it.unit_price, it.tax_rate, it.discount, it.line_total]
      );
    }

    await postLedger(conn, { id: purchase.id, purchase_no: purchase.purchase_no, total, purchase_date: req.body.purchase_date }, req.session.user.id);

    await conn.commit();
    req.flash("success", `${purchase.purchase_no} updated.`);
    res.redirect(`/purchases/${purchase.id}`);

  } catch (err) {
    await conn.rollback();
    console.error(err);
    req.flash("error", err.message || "Failed to update purchase.");
    res.redirect(`/purchases/${req.params.id}/edit`);
  } finally {
    conn.release();
  }
});

// ═══════════════════════════════════════ CANCEL ═════════════════════

router.delete("/:id", isLoggedIn, canManage, async (req, res) => {
  const conn = await db.getConnection();
  try {
    const [[purchase]] = await conn.query("SELECT * FROM purchases WHERE id = ?", [req.params.id]);
    if (!purchase) throw new Error("Not found");
    if (purchase.status === "cancelled") throw new Error("Already cancelled");

    await conn.beginTransaction();
    await conn.query("DELETE FROM ledger_entries WHERE reference_type='purchase' AND reference_id = ?", [purchase.id]);
    await conn.query("UPDATE purchases SET status='cancelled' WHERE id = ?", [purchase.id]);
    await conn.commit();

    await logActivity(db, req.session.user.id, "purchase_cancel", `Cancelled ${purchase.purchase_no}`, req.ip);
    req.flash("success", `${purchase.purchase_no} has been cancelled.`);
    res.redirect("/purchases");
    return;
  } catch (err) {
    await conn.rollback();
    req.flash("error", err.message || "Failed to cancel purchase.");
    res.redirect(`/purchases/${req.params.id}`);
  } finally {
    conn.release();
  }
});

module.exports = router;
