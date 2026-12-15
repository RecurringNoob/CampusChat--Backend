/**
 * src/auth/middleware/validate.middleware.js
 *
 * Express parses JSON bodies into real objects, so `{"email": {"$ne": null}}` reaches
 * Mongoose, which happily casts it into a query operator. Every auth route therefore
 * validates TYPES at the boundary and writes normalised values back to req.body.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const bad = (field, msg) =>
  Object.assign(new Error(`${field}: ${msg}`), { code: "INVALID_INPUT" });

const rules = {
  email(v) {
    if (typeof v !== "string") throw bad("email", "must be a string");
    const e = v.trim().toLowerCase();
    if (e.length > 254 || !EMAIL_RE.test(e)) throw bad("email", "invalid email");
    return e;
  },
  // login: any non-empty string (existing accounts may predate the register policy)
  passwordAny(v) {
    if (typeof v !== "string" || v.length === 0 || v.length > 128) throw bad("password", "invalid");
    return v;
  },
  // register: >= 8 chars; bcrypt only uses the first 72 BYTES, so reject longer input
  passwordNew(v) {
    if (typeof v !== "string" || v.length < 8) throw bad("password", "must be at least 8 characters");
    if (Buffer.byteLength(v) > 72) throw bad("password", "must be at most 72 bytes");
    return v;
  },
  fullName(v) {
    if (typeof v !== "string") throw bad("fullName", "must be a string");
    const n = v.trim();
    if (n.length < 1 || n.length > 50) throw bad("fullName", "must be 1-50 characters");
    return n;
  },
  code(v) {
    const c = typeof v === "number" ? String(v).padStart(6, "0") : v;
    if (typeof c !== "string" || !/^\d{6}$/.test(c)) throw bad("code", "must be a 6-digit code");
    return c;
  },
};

/** validate({ email: "email", password: "passwordNew" }) */
export const validate = (spec) => (req, _res, next) => {
  try {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const clean = {};
    for (const [field, rule] of Object.entries(spec)) clean[field] = rules[rule](body[field]);
    req.body = clean; // drop everything we did not explicitly validate
    next();
  } catch (e) {
    next(e);
  }
};
