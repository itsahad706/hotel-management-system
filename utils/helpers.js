// ── utils/helpers.js ──────────────────────────────────────────────
// Shared helper functions used across routes and views.

// ── DATE RANGE RESOLVER ─────────────────────────────────────────────
// This is what powers "show 1 day / week / month / custom range" on
// every report and list page. Pass req.query into this and get back
// clean startDate/endDate strings ('YYYY-MM-DD') ready for SQL
// `WHERE some_date BETWEEN ? AND ?`.
//
// Accepted query params:
//   ?range=today | yesterday | week | month | year | all | custom
//   ?from=YYYY-MM-DD&to=YYYY-MM-DD   (used when range=custom, or alone)
function resolveDateRange(query) {
  const pad = (n) => String(n).padStart(2, "0");
  const toStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const now = new Date();
  let range = query.range || "month"; // sensible default
  let start, end;

  // Explicit custom dates always take priority if both are provided
  if (query.from && query.to) {
    range = "custom";
    start = query.from;
    end = query.to;
    return { range, startDate: start, endDate: end, label: `${start} to ${end}` };
  }

  switch (range) {
    case "today": {
      start = end = toStr(now);
      break;
    }
    case "yesterday": {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      start = end = toStr(y);
      break;
    }
    case "week": {
      const day = now.getDay(); // 0 = Sunday
      const monday = new Date(now);
      const diff = day === 0 ? 6 : day - 1;
      monday.setDate(now.getDate() - diff);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      start = toStr(monday);
      end = toStr(sunday);
      break;
    }
    case "year": {
      start = `${now.getFullYear()}-01-01`;
      end = `${now.getFullYear()}-12-31`;
      break;
    }
    case "all": {
      start = "2000-01-01";
      end = "2100-01-01";
      break;
    }
    case "month":
    default: {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      start = toStr(first);
      end = toStr(last);
      range = "month";
      break;
    }
  }

  const labels = {
    today: "Today", yesterday: "Yesterday", week: "This Week",
    month: "This Month", year: "This Year", all: "All Time",
  };

  return { range, startDate: start, endDate: end, label: labels[range] || `${start} to ${end}` };
}

// ── REFERENCE NUMBER GENERATOR ───────────────────────────────────────
// Builds the next sequential number using the prefix from hotel
// settings, e.g. BKG-000001, PO-000042. Generic across any table/column
// (bookings.booking_no, purchases.purchase_no, ...).
async function nextRefNumber(db, table, column, prefix) {
  const [rows] = await db.query(
    `SELECT ${column} AS ref FROM ${table} ORDER BY id DESC LIMIT 1`
  );
  let nextNum = 1;
  if (rows.length > 0) {
    const lastNo = rows[0].ref;
    const numPart = lastNo.replace(prefix, "");
    const parsed = parseInt(numPart, 10);
    if (!isNaN(parsed)) nextNum = parsed + 1;
  }
  return `${prefix}${String(nextNum).padStart(6, "0")}`;
}

// ── NIGHTS CALCULATOR ────────────────────────────────────────────────
// Whole nights between two YYYY-MM-DD date strings, minimum of 1.
function calcNights(checkIn, checkOut) {
  const inD = new Date(checkIn);
  const outD = new Date(checkOut);
  const diffMs = outD.getTime() - inD.getTime();
  const nights = Math.round(diffMs / (1000 * 60 * 60 * 24));
  return nights > 0 ? nights : 1;
}

// ── CURRENCY FORMATTER ───────────────────────────────────────────────
function money(amount, symbol = "$") {
  const n = Number(amount || 0);
  return `${symbol}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ── ACTIVITY LOGGER ───────────────────────────────────────────────────
async function logActivity(db, userId, action, description, ip) {
  try {
    await db.query(
      "INSERT INTO activity_logs (user_id, action, description, ip_address) VALUES (?, ?, ?, ?)",
      [userId || null, action, description || null, ip || null]
    );
  } catch (err) {
    console.error("Activity log failed:", err.message);
  }
}

module.exports = { resolveDateRange, nextRefNumber, calcNights, money, logActivity };
