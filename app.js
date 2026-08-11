// ── app.js ────────────────────────────────────────────────────────
// Application entry point. Wires up security middleware, sessions,
// view engine, and mounts every route module.

require("dotenv").config();

const express        = require("express");
const path           = require("path");
const helmet         = require("helmet");
const session         = require("express-session");
const MySQLStore      = require("express-mysql-session")(session);
const flash            = require("connect-flash");
const cookieParser     = require("cookie-parser");
const methodOverride   = require("method-override");
const csrf              = require("csurf");
const rateLimit          = require("express-rate-limit");

const db = require("./config/db");
const { attachUserToLocals } = require("./middleware/auth");

const app = express();
const PORT = process.env.PORT || 3000;

// ── SECURITY HEADERS ─────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false, // relaxed for CDN assets (Bootstrap/Chart.js); tighten in production
}));

// ── VIEW ENGINE ───────────────────────────────────────────────────────
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// ── BODY PARSING & STATIC FILES ────────────────────────────────────────
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cookieParser());
app.use(methodOverride("_method"));
app.use(express.static(path.join(__dirname, "public")));

// ── SESSION STORE (persisted in MySQL — survives server restarts) ───────
const sessionStore = new MySQLStore({
  host:     process.env.DB_HOST || "localhost",
  port:     process.env.DB_PORT || 3306,
  user:     process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "hotel_management",
});

app.use(session({
  key:               "hotel.sid",
  secret:            process.env.SESSION_SECRET || "insecure_dev_secret_change_me",
  store:             sessionStore,
  resave:            false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,                                    // JS can't read the cookie (XSS protection)
    maxAge:   1000 * 60 * 60 * 8,                        // 8 hour session
    secure:   process.env.NODE_ENV === "production",     // HTTPS only in production
    sameSite: "lax",
  },
}));

app.use(flash());

// ── CSRF PROTECTION ───────────────────────────────────────────────────
// Every form in the app must include the hidden _csrf field
// (views/partials/csrf.ejs handles this automatically).
app.use(csrf());
app.use((req, res, next) => {
  res.locals.csrfToken = req.csrfToken();
  next();
});

// ── RATE LIMITING ON LOGIN (brute-force protection) ───────────────────
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,                   // 10 attempts per IP per window
  message: "Too many login attempts. Please try again in 15 minutes.",
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/auth/login", loginLimiter);

// ── MAKE db, currentUser, flash available everywhere ───────────────────
app.use(attachUserToLocals);
app.use((req, res, next) => { res.locals.currentPath = req.path; next(); });
app.locals.appName = "Hotel Management System";

// ── ROUTES ─────────────────────────────────────────────────────────────
app.use("/auth",         require("./routes/auth"));
app.use("/dashboard",    require("./routes/dashboard"));
app.use("/rooms",        require("./routes/rooms"));
app.use("/contacts",     require("./routes/contacts"));
app.use("/bookings",     require("./routes/bookings"));
app.use("/purchases",    require("./routes/purchases"));
app.use("/payments",     require("./routes/payments"));
app.use("/expenses",     require("./routes/expenses"));
app.use("/housekeeping", require("./routes/housekeeping"));
app.use("/accounting",   require("./routes/accounting"));
app.use("/reports",      require("./routes/reports"));
app.use("/users",        require("./routes/users"));
app.use("/settings",     require("./routes/settings"));

app.get("/", (req, res) => res.redirect(req.session.user ? "/dashboard" : "/auth/login"));

// ── 404 ─────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).render("errors/404", { title: "Not Found" });
});

// ── CENTRAL ERROR HANDLER ─────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err.code === "EBADCSRFTOKEN") {
    req.flash("error", "Form expired or invalid. Please try again.");
    return res.redirect("back");
  }
  console.error(err.stack);
  res.status(500).render("errors/500", { title: "Server Error", error: err });
});

// ── START ─────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log("─".repeat(50));
  console.log(`  🏨  Hotel Management System running: http://localhost:${PORT}`);
  console.log("─".repeat(50));
});
