/**
 * ============================================================================
 * MULTIPLY 2027 (CHITHIRAI) — GOOGLE SHEETS + AUTO EMAIL WEBHOOK BACKEND
 * Built by RBH Technology (rbhtechnology.com)
 * ============================================================================
 *
 * HOW TO DEPLOY (3 MINUTES — ₹0 HOSTING COST):
 * 1. Create a new Google Sheet named "Multiply 2027 — Registrations".
 * 2. Click Extensions -> Apps Script.
 * 3. Delete any default code and paste this entire file.
 * 4. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 5. Copy the Web App URL (https://script.google.com/macros/s/.../exec)
 *    and paste it into CONFIG.WEBHOOK_URL inside index.html.
 * 6. (Optional Backup) Also add this exact Web App URL in Razorpay Dashboard ->
 *    Settings -> Webhooks for the `payment.captured` event.
 */

const SHEET_NAME = "Registrations";
const EVENT_TITLE = "Multiply 2027 — Chithirai Global Forum for Tamil Entrepreneurs";
const EVENT_DATE = "Saturday, 30 January 2027";
const EVENT_VENUE = "MRF Innovation Park, Madras Christian College, Chennai";
const MAPS_URL = "https://maps.google.com/?q=MRF+Innovation+Park+Madras+Christian+College+Chennai";
const SUPPORT_PHONE = "+91 63814 84021";

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    const headers = [
      "Timestamp",
      "Lead ID",
      "Ticket ID",
      "Full Name",
      "Mobile (+91)",
      "Email",
      "Business Name",
      "City",
      "Payment Status",
      "Amount (INR)",
      "Razorpay Payment ID",
      "Email Sent"
    ];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length)
      .setFontWeight("bold")
      .setBackground("#0F2D4A")
      .setFontColor("#FFFFFF");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function generateTicketId(sheet) {
  const seq = Math.max(101, sheet.getLastRow() + 100);
  return "MUL27-" + seq;
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const payload = JSON.parse(e.postData.contents || "{}");
    const sheet = getOrCreateSheet();

    // 1. Direct Razorpay Server-to-Server Webhook (`payment.captured`)
    if (payload.event === "payment.captured" && payload.payload && payload.payload.payment) {
      const pay = payload.payload.payment.entity;
      const notes = pay.notes || {};
      return handlePaymentConfirmation(sheet, {
        leadId: notes.lead_id || "",
        paymentId: pay.id,
        email: pay.email || "",
        mobile: (pay.contact || "").replace(/^\+?91/, ""),
        fullName: notes.name || pay.email || "Delegate",
        businessName: notes.business_name || "-",
        city: notes.city || "-",
        amount: Math.round((pay.amount || 150000) / 100)
      });
    }

    // 2. Frontend Step 1: Save Pending Lead BEFORE Razorpay opens
    if (payload.action === "create_lead") {
      const leadId = "LEAD-" + Utilities.formatDate(new Date(), "Asia/Kolkata", "ddHHmmss");
      sheet.appendRow([
        new Date(),
        leadId,
        "",
        payload.fullName || "",
        payload.mobile || "",
        payload.email || "",
        payload.businessName || "",
        payload.city || "",
        "PENDING",
        1500,
        "",
        "NO"
      ]);
      return jsonResponse({ ok: true, leadId: leadId });
    }

    // 3. Frontend Step 2: Confirm Payment after Razorpay Checkout success
    if (payload.action === "confirm_payment") {
      return handlePaymentConfirmation(sheet, payload);
    }

    return jsonResponse({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function handlePaymentConfirmation(sheet, data) {
  const rows = sheet.getDataRange().getValues();
  let targetRow = -1;

  // Match by Lead ID first, or fallback to Mobile/Email
  for (let i = rows.length - 1; i >= 1; i--) {
    const rowLeadId = String(rows[i][1] || "");
    const rowMobile = String(rows[i][4] || "");
    const rowEmail = String(rows[i][5] || "").toLowerCase();
    const rowPayId = String(rows[i][10] || "");

    // Idempotency guard: if this paymentId was already processed, return existing Ticket ID
    if (data.paymentId && rowPayId === String(data.paymentId)) {
      return jsonResponse({ ok: true, ticketId: rows[i][2], duplicate: true });
    }
    if (
      (data.leadId && rowLeadId === String(data.leadId)) ||
      (data.mobile && rowMobile === String(data.mobile)) ||
      (data.email && rowEmail === String(data.email).toLowerCase())
    ) {
      targetRow = i + 1;
      break;
    }
  }

  const ticketId = generateTicketId(sheet);
  let attendeeName = data.fullName || "Delegate";
  let attendeeEmail = data.email || "";
  let attendeeBiz = data.businessName || "-";

  if (targetRow > 0) {
    attendeeName = sheet.getRange(targetRow, 4).getValue() || attendeeName;
    attendeeEmail = sheet.getRange(targetRow, 6).getValue() || attendeeEmail;
    attendeeBiz = sheet.getRange(targetRow, 7).getValue() || attendeeBiz;

    sheet.getRange(targetRow, 3).setValue(ticketId);
    sheet.getRange(targetRow, 9).setValue("PAID").setBackground("#D1FAE5").setFontColor("#065F46").setFontWeight("bold");
    sheet.getRange(targetRow, 11).setValue(data.paymentId || "");
  } else {
    sheet.appendRow([
      new Date(),
      data.leadId || "DIRECT",
      ticketId,
      attendeeName,
      data.mobile || "",
      attendeeEmail,
      attendeeBiz,
      data.city || "-",
      "PAID",
      data.amount || 1500,
      data.paymentId || "",
      "NO"
    ]);
    targetRow = sheet.getLastRow();
  }

  // Send Branded HTML Confirmation Email automatically
  if (attendeeEmail) {
    sendConfirmationEmail({
      to: attendeeEmail,
      name: attendeeName,
      businessName: attendeeBiz,
      ticketId: ticketId,
      paymentId: data.paymentId || "Verified",
      amount: data.amount || 1500
    });
    sheet.getRange(targetRow, 12).setValue("YES");
  }

  return jsonResponse({ ok: true, ticketId: ticketId });
}

function sendConfirmationEmail(info) {
  const subject = `Confirmed! Your Multiply 2027 Entry Pass (${info.ticketId})`;
  const htmlBody = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;background:#071535;color:#f8fafc;border-radius:12px;overflow:hidden;border:1px solid #d97706;">
      <div style="background:linear-gradient(90deg,#f59e0b,#fbbf24,#f59e0b);padding:18px 24px;color:#061026;">
        <div style="font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;">10 Years of Chithirai &bull; Official Entry Pass</div>
        <div style="font-size:24px;font-weight:900;margin-top:4px;">MULTIPLY 2027</div>
      </div>
      <div style="padding:24px;">
        <p style="font-size:15px;margin:0 0 14px;">Vanakkam <strong>${info.name}</strong>,</p>
        <p style="font-size:14px;color:#cbd5e1;line-height:1.6;margin:0 0 18px;">
          Your registration for <strong>${EVENT_TITLE}</strong> is confirmed! Please show this Ticket ID at the registration desk on event day.
        </p>
        <table style="width:100%;border-collapse:collapse;background:#0c2252;border-radius:8px;overflow:hidden;margin-bottom:18px;">
          <tr><td style="padding:10px 14px;color:#fbbf24;font-weight:bold;font-size:12px;">TICKET ID</td><td style="padding:10px 14px;color:#ffffff;font-weight:900;font-size:16px;">${info.ticketId}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">BUSINESS</td><td style="padding:10px 14px;color:#ffffff;font-size:13px;">${info.businessName}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">DATE</td><td style="padding:10px 14px;color:#ffffff;font-size:13px;">${EVENT_DATE}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">VENUE</td><td style="padding:10px 14px;color:#ffffff;font-size:13px;">${EVENT_VENUE}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">PAYMENT</td><td style="padding:10px 14px;color:#34d399;font-weight:bold;font-size:13px;">PAID ₹${info.amount} (${info.paymentId})</td></tr>
        </table>
        <p style="margin:0 0 18px;">
          <a href="${MAPS_URL}" style="display:inline-block;background:#fbbf24;color:#061026;font-weight:bold;text-decoration:none;padding:11px 18px;border-radius:8px;font-size:13px;">View Venue on Google Maps &rarr;</a>
        </p>
        <p style="font-size:12px;color:#94a3b8;margin:0;">
          Need help? Contact the Chithirai Organizing Desk at <strong style="color:#ffffff;">${SUPPORT_PHONE}</strong>.
        </p>
      </div>
    </div>
  `;

  MailApp.sendEmail({
    to: info.to,
    subject: subject,
    htmlBody: htmlBody,
    name: "Chithirai — Multiply 2027"
  });
}
