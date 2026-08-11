// ── routes/expenses.js ────────────────────────────────────────────
// Simple operating-expense tracking (utilities, salaries, maintenance,
// etc.) with date-range filtering, used by dashboards and financial
// reports.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { resolveDateRange, logActivity } = require("../utils/helpers");

const canManage = hasRole("admin", "manager", "accountant");

router.get("/", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);
  const [expenses] = await db.query(
    `SELECT e.*, u.name AS user_name FROM expenses e LEFT JOIN users u ON u.id = e.created_by
     WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date DESC, e.id DESC`,
    [dateRange.startDate, dateRange.endDate]
  );
  const [[totals]] = await db.query(
    "SELECT COALESCE(SUM(amount),0) AS total FROM expenses WHERE expense_date BETWEEN ? AND ?",
    [dateRange.startDate, dateRange.endDate]
  );
  const [byCategory] = await db.query(
    `SELECT category, COALESCE(SUM(amount),0) AS total FROM expenses
     WHERE expense_date BETWEEN ? AND ? GROUP BY category ORDER BY total DESC`,
    [dateRange.startDate, dateRange.endDate]
  );

  res.render("expenses/list", { title: "Expenses", expenses, dateRange, totals, byCategory });
});

router.post("/", isLoggedIn, canManage,
  [
    body("category").trim().notEmpty().withMessage("Category is required"),
    body("amount").isFloat({ gt: 0 }).withMessage("Amount must be greater than 0"),
    body("expense_date").isDate().withMessage("Provide a valid date"),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      req.flash("error", errors.array()[0].msg);
      return res.redirect("/expenses");
    }
    const { category, description, amount, expense_date, payment_method } = req.body;
    try {
      const [result] = await db.query(
        `INSERT INTO expenses (category, description, amount, expense_date, payment_method, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [category.trim(), description || null, amount, expense_date, payment_method || "cash", req.session.user.id]
      );
      const expenseId = result.insertId;

      // Post to ledger: debit Operating Expenses, credit Cash/Bank
      const [[expAcc]] = await db.query("SELECT id FROM accounts WHERE name='Operating Expenses'");
      const [[cashAcc]] = await db.query("SELECT id FROM accounts WHERE name=?", [payment_method === "bank" ? "Bank" : "Cash"]);
      if (expAcc && cashAcc) {
        await db.query(
          `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
           VALUES (?, 'debit', ?, ?, 'expense', ?, ?, ?)`,
          [expAcc.id, amount, `Expense: ${category}`, expenseId, expense_date, req.session.user.id]
        );
        await db.query(
          `INSERT INTO ledger_entries (account_id, entry_type, amount, description, reference_type, reference_id, entry_date, created_by)
           VALUES (?, 'credit', ?, ?, 'expense', ?, ?, ?)`,
          [cashAcc.id, amount, `Expense: ${category}`, expenseId, expense_date, req.session.user.id]
        );
      }

      await logActivity(db, req.session.user.id, "expense_create", `Recorded expense: ${category} (${amount})`, req.ip);
      req.flash("success", "Expense recorded.");
    } catch (err) {
      console.error(err);
      req.flash("error", "Failed to record expense.");
    }
    res.redirect("/expenses");
  }
);

router.delete("/:id", isLoggedIn, canManage, async (req, res) => {
  try {
    await db.query("DELETE FROM ledger_entries WHERE reference_type='expense' AND reference_id=?", [req.params.id]);
    await db.query("DELETE FROM expenses WHERE id=?", [req.params.id]);
    req.flash("success", "Expense deleted.");
  } catch (err) {
    req.flash("error", "Failed to delete expense.");
  }
  res.redirect("/expenses");
});

module.exports = router;
