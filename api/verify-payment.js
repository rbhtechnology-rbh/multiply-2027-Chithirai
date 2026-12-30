const crypto = require("crypto");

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

/**
 * POST /api/verify-payment
 * 1. Fails closed if RAZORPAY_KEY_SECRET (or APPS_SCRIPT_SECRET when Sheets URL is set) is missing
 * 2. Verifies Razorpay HMAC-SHA256 signature using crypto.timingSafeEqual
 * 3. Sanitizes all string fields before forwarding to Google Apps Script with APPS_SCRIPT_SECRET
 */
module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  try {
    const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
    if (!keySecret) {
      console.error("verify-payment misconfigured: RAZORPAY_KEY_SECRET missing");
      return res.status(500).json({ ok: false, error: "Payment verification not configured." });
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

    const orderId = cleanString(body.razorpay_order_id, 64);
    const paymentId = cleanString(body.razorpay_payment_id, 64);
    const signature = typeof body.razorpay_signature === "string"
      ? body.razorpay_signature.trim().toLowerCase()
      : "";

    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({ ok: false, error: "Missing payment verification fields." });
    }

    if (!/^[A-Za-z0-9_-]{6,64}$/.test(orderId) || !/^[A-Za-z0-9_-]{6,64}$/.test(paymentId)) {
      return res.status(400).json({ ok: false, error: "Invalid payment identifiers." });
    }

    if (!/^[0-9a-f]{64}$/.test(signature)) {
      return res.status(400).json({ ok: false, error: "Invalid payment signature." });
    }

    // 1. Constant-time HMAC-SHA256 signature verification
    const expectedBuf = crypto
      .createHmac("sha256", keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest();
    const providedBuf = Buffer.from(signature, "hex");

    if (
      expectedBuf.length !== providedBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      return res.status(400).json({ ok: false, error: "Invalid payment signature." });
    }

    // 2. Sanitize all user-supplied fields before forwarding
    const sanitizedLead = {
      leadId: cleanString(body.leadId, 40),
      fullName: cleanString(body.fullName, 100) || "Delegate",
      mobile: cleanMobile(body.mobile),
      email: cleanEmail(body.email),
      businessName: cleanString(body.businessName, 120) || "-",
      city: cleanString(body.city, 80) || "-",
    };

    // 3. Mark PAID in Google Sheets + Dispatch Confirmation Email
    let ticketId = "MUL27-" + String(crypto.randomInt(1000, 10000));
    const gasUrl = (process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL || "").trim();
    if (gasUrl) {
      const appsScriptSecret = (process.env.APPS_SCRIPT_SECRET || "").trim();
      if (!appsScriptSecret) {
        console.error("verify-payment misconfigured: APPS_SCRIPT_SECRET missing");
        return res.status(500).json({ ok: false, error: "Backend integration not configured." });
      }

      const gasRes = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          secret: appsScriptSecret,
          action: "confirm_payment",
          leadId: sanitizedLead.leadId,
          paymentId,
          orderId,
          fullName: sanitizedLead.fullName,
          mobile: sanitizedLead.mobile,
          email: sanitizedLead.email,
          businessName: sanitizedLead.businessName,
          city: sanitizedLead.city,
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
        console.error("verify-payment Apps Script error:", gasRes.status, gasData && gasData.error);
        return res.status(502).json({
          ok: false,
          error: "Could not confirm registration. Please contact support with your payment ID.",
        });
      }

      if (typeof gasData.ticketId === "string" && gasData.ticketId.trim()) {
        ticketId = cleanString(gasData.ticketId, 40);
      }
    }

    return res.status(200).json({
      ok: true,
      verified: true,
      ticketId,
      paymentId,
    });
  } catch (err) {
    console.error("verify-payment error:", err);
    return res.status(500).json({ ok: false, error: "Payment verification failed." });
  }
};
