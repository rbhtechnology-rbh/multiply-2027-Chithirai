const crypto = require("crypto");

/**
 * POST /api/razorpay-webhook
 * Server-to-Server backup webhook configured in Razorpay Dashboard (event: payment.captured).
 * Guarantees PAID status + confirmation email even if user closes browser right after UPI payment!
 */
module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const signature = req.headers["x-razorpay-signature"];
    const rawBody = JSON.stringify(req.body || {});

    if (webhookSecret && signature) {
      const expected = crypto
        .createHmac("sha256", webhookSecret)
        .update(rawBody)
        .digest("hex");
      if (expected !== signature) {
        return res.status(400).json({ ok: false, error: "Invalid webhook signature" });
      }
    }

    const event = req.body && req.body.event;
    if (event === "payment.captured" && req.body.payload && req.body.payload.payment) {
      const pay = req.body.payload.payment.entity;
      const notes = pay.notes || {};
      const gasUrl = process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL;
      if (gasUrl) {
        await fetch(gasUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "confirm_payment",
            leadId: notes.lead_id || "",
            paymentId: pay.id,
            orderId: pay.order_id || "",
            fullName: notes.name || "Delegate",
            mobile: (pay.contact || "").replace(/^\+?91/, ""),
            email: pay.email || "",
            businessName: notes.business_name || "-",
            city: notes.city || "-",
            amount: Math.round((pay.amount || 150000) / 100),
          }),
        });
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("razorpay-webhook error:", err);
    return res.status(500).json({ ok: false, error: "Webhook error" });
  }
};
