// ── database/seed.js ──────────────────────────────────────────────
// Creates the default admin user with a PROPERLY HASHED password.
// Run once after importing schema.sql:   npm run seed
// Reads credentials from .env (SEED_ADMIN_*) so nothing is hardcoded.

require("dotenv").config();
const bcrypt = require("bcrypt");
const db = require("../config/db");

async function seed() {
  const username = process.env.SEED_ADMIN_USERNAME || "admin";
  const email    = process.env.SEED_ADMIN_EMAIL    || "admin@example.com";
  const password = process.env.SEED_ADMIN_PASSWORD || "Admin@123";

  try {
    const [existing] = await db.query(
      "SELECT id FROM users WHERE username = ? OR email = ?",
      [username, email]
    );

    if (existing.length > 0) {
      console.log(`ℹ️  Admin user "${username}" already exists — skipping.`);
      process.exit(0);
    }

    const hash = await bcrypt.hash(password, 10);

    await db.query(
      `INSERT INTO users (name, username, email, password, role, status)
       VALUES (?, ?, ?, ?, 'admin', 'active')`,
      ["System Admin", username, email, hash]
    );

    console.log("✅  Admin user created successfully:");
    console.log(`    username: ${username}`);
    console.log(`    password: ${password}`);
    console.log("    ⚠️  Log in and change this password immediately.");
    process.exit(0);

  } catch (err) {
    console.error("❌  Seeding failed:", err.message);
    process.exit(1);
  }
}

seed();
