// ── routes/accounting.js ──────────────────────────────────────────
// Simplified double-entry accounting: chart of accounts, ledger detail,
// and a trial balance report — all filterable by date range.

const express = require("express");
const router = express.Router();
const { body, validationResult } = require("express-validator");

const db = require("../config/db");
const { isLoggedIn, hasRole } = require("../middleware/auth");
const { resolveDateRange } = require("../utils/helpers");

const canManage = hasRole("admin", "accountant");

// ── Chart of accounts ─────────────────────────────────────────────
router.get("/accounts", isLoggedIn, async (req, res) => {
  const [accounts] = await db.query(
    `SELECT a.*,
       COALESCE((SELECT SUM(amount) FROM ledger_entries WHERE account_id=a.id AND entry_type='debit'),0) AS total_debit,
       COALESCE((SELECT SUM(amount) FROM ledger_entries WHERE account_id=a.id AND entry_type='credit'),0) AS total_credit
     FROM accounts a ORDER BY a.type, a.name`
  );
  res.render("accounting/accounts", { title: "Chart of Accounts", accounts });
});

router.post("/accounts", isLoggedIn, canManage,
  [body("name").trim().notEmpty(), body("type").isIn(["asset","liability","equity","income","expense"])],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) { req.flash("error", "Please provide a valid account name and type."); return res.redirect("/accounting/accounts"); }
    try {
      await db.query("INSERT INTO accounts (name, type, opening_balance) VALUES (?, ?, ?)",
        [req.body.name.trim(), req.body.type, req.body.opening_balance || 0]);
      req.flash("success", "Account added.");
    } catch (err) {
      req.flash("error", "Failed to add account.");
    }
    res.redirect("/accounting/accounts");
  }
);

// ── Ledger detail for one account ─────────────────────────────────
router.get("/ledger/:accountId", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);
  const [[account]] = await db.query("SELECT * FROM accounts WHERE id=?", [req.params.accountId]);
  if (!account) { req.flash("error", "Account not found."); return res.redirect("/accounting/accounts"); }

  const [entries] = await db.query(
    `SELECT * FROM ledger_entries WHERE account_id=? AND entry_date BETWEEN ? AND ? ORDER BY entry_date ASC, id ASC`,
    [req.params.accountId, dateRange.startDate, dateRange.endDate]
  );

  let running = Number(account.opening_balance);
  const rows = entries.map((e) => {
    running += e.entry_type === "debit" ? Number(e.amount) : -Number(e.amount);
    return { ...e, balance: running };
  });

  res.render("accounting/ledger", { title: `Ledger — ${account.name}`, account, entries: rows, dateRange });
});

// ── Trial balance ──────────────────────────────────────────────────
router.get("/trial-balance", isLoggedIn, async (req, res) => {
  const dateRange = resolveDateRange(req.query);
  const [accounts] = await db.query(
    `SELECT a.*,
       COALESCE((SELECT SUM(amount) FROM ledger_entries WHERE account_id=a.id AND entry_type='debit' AND entry_date BETWEEN ? AND ?),0) AS period_debit,
       COALESCE((SELECT SUM(amount) FROM ledger_entries WHERE account_id=a.id AND entry_type='credit' AND entry_date BETWEEN ? AND ?),0) AS period_credit
     FROM accounts a ORDER BY a.type, a.name`,
    [dateRange.startDate, dateRange.endDate, dateRange.startDate, dateRange.endDate]
  );

  const totalDebit = accounts.reduce((s, a) => s + Number(a.period_debit), 0);
  const totalCredit = accounts.reduce((s, a) => s + Number(a.period_credit), 0);

  res.render("accounting/trial-balance", { title: "Trial Balance", accounts, totalDebit, totalCredit, dateRange });
});

module.exports = router;
