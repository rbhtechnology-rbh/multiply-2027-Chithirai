const Razorpay = require("razorpay");

const TICKET_AMOUNT_INR = 1500;
const TICKET_AMOUNT_PAISE = TICKET_AMOUNT_INR * 100;

// Best-effort per-instance in-memory rate limit (10 requests / 10 minutes per IP).
// For distributed multi-region enforcement, pair with a Vercel Firewall WAF rule.
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 10;
const rateLimitStore = new Map();

function getClientIp(req) {
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function checkRateLimit(ip, now = Date.now()) {
  if (rateLimitStore.size > 500) {
    for (const [key, entry] of rateLimitStore.entries()) {
      if (now >= entry.resetAt) rateLimitStore.delete(key);
    }
  }

  const current = rateLimitStore.get(ip);
  if (!current || now >= current.resetAt) {
    rateLimitStore.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (current.count >= RATE_LIMIT_MAX_REQUESTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }

  current.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || "";
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, "").toLowerCase())
    .filter(Boolean);
}

function extractRequestOrigin(req) {
  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim()) {
    return originHeader.trim().replace(/\/+$/, "").toLowerCase();
  }
  const refererHeader = req.headers.referer;
  if (typeof refererHeader === "string" && refererHeader.trim()) {
    try {
      return new URL(refererHeader.trim()).origin.replace(/\/+$/, "").toLowerCase();
    } catch {
      return "";
    }
  }
  return "";
}

function cleanString(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\x00-\x1F\x7F]/g, "").trim();
}

/**
 * POST /api/create-order
 * 1. Enforces optional ALLOWED_ORIGINS, per-IP rate limiting, honeypot trap, and strict validation
 * 2. Logs lead to Google Sheets with Status: PENDING (authenticated via APPS_SCRIPT_SECRET)
 * 3. Creates an official ₹1,500 Razorpay Order on the server
 * 4. Returns { orderId, amount, currency, keyId, leadId } to frontend
 */
module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  try {
    // 1. Origin / Referer enforcement when ALLOWED_ORIGINS is configured
    const allowedOrigins = getAllowedOrigins();
    if (allowedOrigins.length > 0) {
      const reqOrigin = extractRequestOrigin(req);
      if (!reqOrigin || !allowedOrigins.includes(reqOrigin)) {
        return res.status(403).json({ ok: false, error: "Forbidden origin." });
      }
    }

    // 2. Per-IP rate limit (10 requests / 10 minutes)
    const clientIp = getClientIp(req);
    const rateCheck = checkRateLimit(clientIp);
    if (!rateCheck.allowed) {
      res.setHeader("Retry-After", String(rateCheck.retryAfterSec));
      return res.status(429).json({
        ok: false,
        error: "Too many registration attempts. Please try again in a few minutes.",
      });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ ok: false, error: "Invalid JSON payload." });
      }
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ ok: false, error: "Invalid request body." });
    }

    // 3. Anti-spam honeypot: silently reject if populated (no Sheet write, no Razorpay order)
    const honeypot = typeof body.website === "string"
      ? body.website.trim()
      : (body.website !== undefined && body.website !== null && body.website !== "" ? "filled" : "");
    if (honeypot.length > 0) {
      return res.status(200).json({ ok: true, accepted: true });
    }

    // 4. Strict server-side validation
    const fullName = cleanString(body.fullName);
    const rawMobile = cleanString(body.mobile);
    const mobile = rawMobile.replace(/[\s-]/g, "");
    const email = cleanString(body.email).toLowerCase();
    const businessName = cleanString(body.businessName);
    const city = cleanString(body.city);

    if (fullName.length < 2 || fullName.length > 100) {
      return res.status(400).json({ ok: false, error: "Enter a valid full name (2–100 characters)." });
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      return res.status(400).json({ ok: false, error: "Enter a valid 10-digit Indian mobile number." });
    }
    if (!email || email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return res.status(400).json({ ok: false, error: "Enter a valid email address (max 120 characters)." });
    }
    if (businessName.length < 2 || businessName.length > 120) {
      return res.status(400).json({ ok: false, error: "Enter a valid business name (2–120 characters)." });
    }
    if (city.length < 2 || city.length > 80) {
      return res.status(400).json({ ok: false, error: "Enter a valid city (2–80 characters)." });
    }

    const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
    const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
    if (!keyId || !keySecret) {
      console.error("create-order misconfigured: Razorpay credentials missing");
      return res.status(500).json({ ok: false, error: "Payment gateway not configured." });
    }

    let leadId = "LEAD-" + Date.now().toString().slice(-6);

    // 5. Save Pending Lead to Google Sheets Webhook (with APPS_SCRIPT_SECRET)
    const gasUrl = (process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL || "").trim();
    if (gasUrl) {
      const appsScriptSecret = (process.env.APPS_SCRIPT_SECRET || "").trim();
      if (!appsScriptSecret) {
        console.error("create-order misconfigured: APPS_SCRIPT_SECRET missing");
        return res.status(500).json({ ok: false, error: "Backend integration not configured." });
      }
      try {
        const gasRes = await fetch(gasUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            secret: appsScriptSecret,
            action: "create_lead",
            fullName,
            mobile,
            email,
            businessName,
            city,
          }),
        });
        const gasData = await gasRes.json();
        if (gasRes.ok && gasData && gasData.ok && typeof gasData.leadId === "string" && gasData.leadId.trim()) {
          leadId = cleanString(gasData.leadId).slice(0, 40);
        } else {
          console.error("Google Sheets create_lead rejected:", gasRes.status, gasData && gasData.error);
        }
      } catch (gasErr) {
        console.error("Google Sheets create_lead warning:", gasErr);
      }
    }

    // 6. Create Verified Razorpay Order (hardcoded server-side ₹1,500 INR)
    const razorpay = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });

    const order = await razorpay.orders.create({
      amount: TICKET_AMOUNT_PAISE,
      currency: "INR",
      receipt: leadId,
      notes: {
        lead_id: leadId,
        name: fullName,
        email,
        mobile,
        business_name: businessName,
        city,
        event: "Multiply 2027",
      },
    });

    return res.status(200).json({
      ok: true,
      leadId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
    });
  } catch (err) {
    console.error("create-order error:", err);
    return res.status(500).json({ ok: false, error: "Could not create Razorpay order." });
  }
};
