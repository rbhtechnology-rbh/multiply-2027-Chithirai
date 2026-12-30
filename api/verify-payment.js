const crypto = require("crypto");

/**
 * POST /api/verify-payment
 * 1. Verifies Razorpay HMAC-SHA256 signature on the server (tamper-proof)
 * 2. Updates Google Sheets row from PENDING -> PAID, generates Ticket ID (MUL27-XXXX)
 * 3. Triggers automatic branded HTML Confirmation Email via Google Apps Script
 */
module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      leadId,
      fullName,
      mobile,
      email,
      businessName,
      city,
    } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ ok: false, error: "Missing payment verification fields." });
    }

    // 1. Verify HMAC-SHA256 Signature
    const expectedSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ ok: false, error: "Invalid payment signature." });
    }

    // 2. Mark PAID in Google Sheets + Dispatch Confirmation Email
    let ticketId = "MUL27-" + String(Math.floor(1000 + Math.random() * 9000));
    const gasUrl = process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL;
    if (gasUrl) {
      const gasRes = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "confirm_payment",
          leadId,
          paymentId: razorpay_payment_id,
          orderId: razorpay_order_id,
          fullName,
          mobile,
          email,
          businessName,
          city,
          amount: 1500,
        }),
      });
      const gasData = await gasRes.json();
      if (gasData && gasData.ticketId) ticketId = gasData.ticketId;
    }

    return res.status(200).json({
      ok: true,
      verified: true,
      ticketId,
      paymentId: razorpay_payment_id,
    });
  } catch (err) {
    console.error("verify-payment error:", err);
    return res.status(500).json({ ok: false, error: "Payment verification failed." });
  }
};
