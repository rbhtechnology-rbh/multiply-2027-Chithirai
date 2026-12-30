const crypto = require("crypto");

const EXPECTED_AMOUNT_PAISE = 150000;
const EXPECTED_CURRENCY = "INR";
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function cleanString(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, maxLen);
}

function cleanMobile(value) {
  if (typeof value !== "string") return "";
  const digits = value.replace(/\D/g, "").replace(/^91(?=[6-9]\d{9}$)/, "");
  return /^[6-9]\d{9}$/.test(digits) ? digits : "";
}

function cleanEmail(value) {
  const email = cleanString(value, 120).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : "";
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        const err = new Error("Payload too large");
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * POST /api/razorpay-webhook
 * Server-to-Server backup webhook configured in Razorpay Dashboard (event: payment.captured).
 * Fail-closed: verifies exact raw-body HMAC-SHA256 using timingSafeEqual,
 * enforces INR 1500 (150000 paise), and authenticates to Apps Script with APPS_SCRIPT_SECRET.
 */
async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  try {
    const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
    if (!webhookSecret) {
      console.error("razorpay-webhook misconfigured: RAZORPAY_WEBHOOK_SECRET missing");
      return res.status(500).json({ ok: false, error: "Webhook not configured." });
    }

    const sigHeader = req.headers["x-razorpay-signature"];
    const signature = typeof sigHeader === "string" ? sigHeader.trim().toLowerCase() : "";
    if (!signature) {
      return res.status(401).json({ ok: false, error: "Missing webhook signature." });
    }
    if (!/^[0-9a-f]{64}$/.test(signature)) {
      return res.status(401).json({ ok: false, error: "Invalid webhook signature." });
    }

    const rawBody = await readRawBody(req);
    if (!rawBody || rawBody.length === 0) {
      return res.status(400).json({ ok: false, error: "Empty request body." });
    }

    const expectedBuf = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest();
    const providedBuf = Buffer.from(signature, "hex");
    if (
      expectedBuf.length !== providedBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      return res.status(401).json({ ok: false, error: "Invalid webhook signature." });
    }

    let body;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON payload." });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ ok: false, error: "Invalid payload format." });
    }

    if (body.event === "payment.captured") {
      const pay = body.payload && body.payload.payment && body.payload.payment.entity;
      if (!pay || typeof pay !== "object") {
        return res.status(400).json({ ok: false, error: "Missing payment entity." });
      }

      if (pay.amount !== EXPECTED_AMOUNT_PAISE || pay.currency !== EXPECTED_CURRENCY) {
        console.warn("razorpay-webhook rejected amount/currency mismatch:", {
          paymentId: cleanString(pay.id, 64),
          amount: pay.amount,
          currency: pay.currency,
        });
        return res.status(400).json({ ok: false, error: "Payment amount or currency mismatch." });
      }

      if (pay.status !== undefined && pay.status !== "captured") {
        return res.status(400).json({ ok: false, error: "Payment is not captured." });
      }

      const gasUrl = (process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL || "").trim();
      const appsScriptSecret = (process.env.APPS_SCRIPT_SECRET || "").trim();
      if (!gasUrl || !appsScriptSecret) {
        console.error("razorpay-webhook misconfigured: Apps Script URL or secret missing");
        return res.status(500).json({ ok: false, error: "Backend integration not configured." });
      }

      const notes = pay.notes && typeof pay.notes === "object" ? pay.notes : {};
      const gasRes = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          secret: appsScriptSecret,
          action: "confirm_payment",
          leadId: cleanString(notes.lead_id, 40),
          paymentId: cleanString(pay.id, 64),
          orderId: cleanString(pay.order_id, 64),
          fullName: cleanString(notes.name, 100) || "Delegate",
          mobile: cleanMobile(pay.contact),
          email: cleanEmail(pay.email),
          businessName: cleanString(notes.business_name, 120) || "-",
          city: cleanString(notes.city, 80) || "-",
          amount: 1500,
        }),
      });

      let gasData = null;
      try {
        gasData = await gasRes.json();
      } catch {
        gasData = null;
      }

      if (!gasRes.ok || !gasData || !gasData.ok) {
        console.error("razorpay-webhook Apps Script error:", gasRes.status, gasData && gasData.error);
        return res.status(502).json({ ok: false, error: "Could not record payment." });
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    if (err && err.statusCode === 413) {
      return res.status(413).json({ ok: false, error: "Payload too large." });
    }
    console.error("razorpay-webhook error:", err);
    return res.status(500).json({ ok: false, error: "Webhook error." });
  }
}

module.exports = handler;
module.exports.config = {
  api: {
    bodyParser: false,
  },
};
