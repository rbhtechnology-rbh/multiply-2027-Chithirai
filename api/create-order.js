const Razorpay = require("razorpay");

/**
 * POST /api/create-order
 * 1. Logs lead to Google Sheets with Status: PENDING (zero lost leads!)
 * 2. Creates an official ₹1,500 Razorpay Order on the server
 * 3. Returns { orderId, amount, currency, keyId, leadId } to frontend
 */
module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  try {
    const { fullName, mobile, email, businessName, city } = req.body || {};
    if (!fullName || !mobile || !email || !businessName || !city) {
      return res.status(400).json({ ok: false, error: "All fields are required." });
    }

    const amountInr = 1500;
    const amountPaise = amountInr * 100;
    let leadId = "LEAD-" + Date.now().toString().slice(-6);

    // 1. Save Pending Lead to Google Sheets Webhook
    const gasUrl = process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL;
    if (gasUrl) {
      try {
        const gasRes = await fetch(gasUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "create_lead",
            fullName,
            mobile,
            email,
            businessName,
            city,
          }),
        });
        const gasData = await gasRes.json();
        if (gasData && gasData.leadId) leadId = gasData.leadId;
      } catch (gasErr) {
        console.error("Google Sheets create_lead warning:", gasErr);
      }
    }

    // 2. Create Verified Razorpay Order
    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });

    const order = await razorpay.orders.create({
      amount: amountPaise,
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
      keyId: process.env.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    console.error("create-order error:", err);
    return res.status(500).json({ ok: false, error: "Could not create Razorpay order." });
  }
};
