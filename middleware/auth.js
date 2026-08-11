// ── middleware/auth.js ────────────────────────────────────────────
// Authentication guard + role-based access control (RBAC).
//
// Usage in routes:
//   router.get("/users", isLoggedIn, hasRole("admin"), handler)
//   router.get("/rooms", isLoggedIn, hasRole("admin","manager","housekeeping"), handler)

// ── isLoggedIn ───────────────────────────────────────────────────────
// Blocks any request without an active session.
function isLoggedIn(req, res, next) {
  if (req.session && req.session.user) {
    return next();
  }
  req.flash("error", "Please log in to continue.");
  return res.redirect("/auth/login");
}

// ── isGuest ────────────────────────────────────────────────────────────
// Logged-in users shouldn't see the login page again.
// (Named for the Express convention of guarding guest-only pages —
// unrelated to hotel "guests", the contact type.)
function isGuest(req, res, next) {
  if (req.session && req.session.user) {
    return res.redirect("/dashboard");
  }
  next();
}

// ── hasRole ────────────────────────────────────────────────────────────
// Restricts a route to specific roles. 'admin' always has full access
// regardless of which roles are listed (admin is the superuser role).
function hasRole(...allowedRoles) {
  return (req, res, next) => {
    const role = req.session?.user?.role;
    if (!role) {
      req.flash("error", "Please log in to continue.");
      return res.redirect("/auth/login");
    }
    if (role === "admin" || allowedRoles.includes(role)) {
      return next();
    }
    req.flash("error", "You don't have permission to access that page.");
    return res.redirect("/dashboard");
  };
}

// ── attachUserToLocals ───────────────────────────────────────────────
// Makes the logged-in user + flash messages available in every EJS
// view automatically, without passing them manually in every route.
function attachUserToLocals(req, res, next) {
  res.locals.currentUser = req.session.user || null;
  res.locals.success = req.flash("success");
  res.locals.error = req.flash("error");
  next();
}

module.exports = { isLoggedIn, isGuest, hasRole, attachUserToLocals };
