// ── routes/payments.js ────────────────────────────────────────────
// Recording payments received (against bookings) or paid (against
// vendor purchases). Updates the parent record's paid_amount/status
// and posts a ledger entry.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { resolveDateRange, logActivity } = require("../utils/helpers");

const canManage = hasRole("admin", "manager", "front_desk", "accountant");

router.get("/", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);
  const paymentType = req.query.type || "";

  let sql = `SELECT pay.*, c.name AS contact_name,
             b.booking_no, pu.purchase_no
             FROM payments pay
             JOIN contacts c ON c.id = pay.contact_id
             LEFT JOIN bookings b ON b.id = pay.reference_id AND pay.payment_type = 'booking'
             LEFT JOIN purchases pu ON pu.id = pay.reference_id AND pay.payment_type = 'purchase'
             WHERE pay.payment_date BETWEEN ? AND ?`;
  const params = [dateRange.startDate, dateRange.endDate];
  if (paymentType) { sql += " AND pay.payment_type = ?"; params.push(paymentType); }
  sql += " ORDER BY pay.payment_date DESC, pay.id DESC";

  const [payments] = await db.query(sql, params);
  const [[totals]] = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN payment_type='booking' THEN amount ELSE 0 END),0) AS received,
            COALESCE(SUM(CASE WHEN payment_type='purchase' THEN amount ELSE 0 END),0) AS paid
     FROM payments WHERE payment_date BETWEEN ? AND ?`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("payments/list", { title: "Payments", payments, dateRange, totals, query: req.query });
});

router.get("/new", isLoggedIn, canManage, async (req, res) => {
  let booking = null, purchase = null;
  if (req.query.booking_id) {
    const [[b]] = await db.query(
      `SELECT b.*, c.name AS guest_name FROM bookings b JOIN contacts c ON c.id=b.guest_id WHERE b.id=?`,
      [req.query.booking_id]
    );
    booking = b;
  }
  if (req.query.purchase_id) {
    const [[p]] = await db.query(
      `SELECT p.*, c.name AS vendor_name FROM purchases p JOIN contacts c ON c.id=p.vendor_id WHERE p.id=?`,
      [req.query.purchase_id]
    );
    purchase = p;
  }
  const [contacts] = await db.query("SELECT * FROM contacts WHERE status='active' ORDER BY name");
  res.render("payments/form", { title: "Record Payment", booking, purchase, contacts });
});

router.post("/", isLoggedIn, canManage,
  [
    body("contact_id").isInt().withMessage("Select a contact"),
    body("amount").isFloat({ gt: 0 }).withMessage("Amount must be greater than 0"),
    body("payment_date").isDate().withMessage("Provide a valid date"),
    body("payment_type").isIn(["booking", "purchase"]),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      const back = req.body.reference_id
        ? `/payments/new?${req.body.payment_type === "booking" ? "booking_id" : "purchase_id"}=${req.body.reference_id}`
        : "/payments/new";
      return res.redirect(back);
    }

    const { contact_id, reference_id, amount, payment_method, payment_date, reference_no, notes, payment_type } = req.body;
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      await conn.query(
        `INSERT INTO payments (payment_type, reference_id, contact_id, amount, payment_method, payment_date, reference_no, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [payment_type, reference_id || null, contact_id, amount, payment_method || "cash", payment_date, reference_no || null, notes || null, req.session.user.id]
      );

      if (reference_id) {
        const table = payment_type === "booking" ? "bookings" : "purchases";
        const label = payment_type === "booking" ? "booking_no" : "purchase_no";
        const [[record]] = await conn.query(`SELECT * FROM ${table} WHERE id=?`, [reference_id]);

        const newPaid = Number(record.paid_amount) + Number(amount);
        let newStatus = record.status;
        if (payment_type === "purchase") {
          newStatus = newPaid >= Number(record.total) ? "paid" : newPaid > 0 ? "partial" : record.status;
          await conn.query("UPDATE purchases SET paid_amount=?, status=? WHERE id=?", [newPaid, newStatus, reference_id]);
        } else {
          await conn.query("UPDATE bookings SET paid_amount=? WHERE id=?", [newPaid, reference_id]);
        }

        // Post cash/bank movement against Accounts Receivable/Payable
        const debitAcc = payment_type === "booking" ? (payment_method === "bank" ? "Bank" : "Cash") : "Accounts Payable";
        const creditAcc = payment_type === "booking" ? "Accounts Receivable" : (payment_method === "bank" ? "Bank" : "Cash");
        const [[da]] = await conn.query("SELECT id FROM accounts WHERE name=?", [debitAcc]);
        const [[ca]] = await conn.query("SELECT id FROM accounts WHERE name=?", [creditAcc]);
        if (da && ca) {
          await conn.query(
            `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
             VALUES (?, 'debit', ?, ?, 'payment', ?, ?, ?)`,
            [da.id, amount, `Payment for ${record[label]}`, reference_id, payment_date, req.session.user.id]
          );
          await conn.query(
            `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
             VALUES (?, 'credit', ?, ?, 'payment', ?, ?, ?)`,
            [ca.id, amount, `Payment for ${record[label]}`, reference_id, payment_date, req.session.user.id]
          );
        }
      }

      await conn.commit();
      await logActivity(db, req.session.user.id, "payment_record", `Recorded payment of ${amount}`, req.ip);
      req.flash("success", "Payment recorded successfully.");
      res.redirect(reference_id ? `/${payment_type === "booking" ? "bookings" : "purchases"}/${reference_id}` : "/payments");

    } catch (err) {
      await conn.rollback();
      console.error(err);
      req.flash("error", "Failed to record payment.");
      res.redirect("/payments/new");
    } finally {
      conn.release();
    }
  }
);

module.exports = router;
