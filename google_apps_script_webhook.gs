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
 * 4. Click Project Settings (gear icon) -> Script Properties -> Add script property:
 *      - Property: APPS_SCRIPT_SECRET
 *      - Value: (same strong random string stored in Vercel env var APPS_SCRIPT_SECRET)
 * 5. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 6. Copy the Web App URL (https://script.google.com/macros/s/.../exec)
 *    and set it as GOOGLE_APPS_SCRIPT_WEBHOOK_URL in Vercel Environment Variables.
 * 7. IMPORTANT: Always point Razorpay Webhooks to Vercel `/api/razorpay-webhook`
 *    (which verifies the HMAC-SHA256 signature and forwards here with APPS_SCRIPT_SECRET).
 *    Never expose or point Razorpay directly at this Apps Script URL.
 */

const SHEET_NAME = "Registrations";
const EVENT_TITLE = "Multiply 2027 — Chithirai Global Forum for Tamil Entrepreneurs";
const EVENT_DATE = "Saturday, 30 January 2027";
const EVENT_VENUE = "MRF Innovation Park, Madras Christian College, Chennai";
const MAPS_URL = "https://maps.google.com/?q=MRF+Innovation+Park+Madras+Christian+College+Chennai";
const SUPPORT_PHONE = "+91 63814 84021";
const EXPECTED_AMOUNT_INR = 1500;

function safeEqual(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  let diff = strA.length ^ strB.length;
  const maxLen = Math.max(strA.length, strB.length);
  for (let i = 0; i < maxLen; i++) {
    diff |= (strA.charCodeAt(i) || 0) ^ (strB.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * Prevents CSV / Spreadsheet Formula Injection in Google Sheets & Excel exports.
 * Prefixes values starting with =, +, -, @, \t, or \r (or whitespace followed by =+-@) with a single quote.
 */
function sanitizeSheetCell(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str) || /^[\t\r ]+[=+\-@]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cleanEmailAddress(value) {
  const email = String(value || "").replace(/[\r\n]/g, "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : "";
}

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
  let acquired = false;
  try {
    const rawContents = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    const payload = JSON.parse(rawContents);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return jsonResponse({ ok: false, error: "Invalid JSON payload" });
    }

    // Fail-closed shared secret verification via Script Properties
    const expectedSecret = PropertiesService.getScriptProperties().getProperty("APPS_SCRIPT_SECRET");
    if (!expectedSecret) {
      return jsonResponse({ ok: false, error: "Server secret not configured" });
    }
    const providedSecret = typeof payload.secret === "string" ? payload.secret : "";
    if (!providedSecret || !safeEqual(providedSecret, expectedSecret)) {
      return jsonResponse({ ok: false, error: "Unauthorized" });
    }

    lock.waitLock(15000);
    acquired = true;
    const sheet = getOrCreateSheet();

    // 1. Save Pending Lead BEFORE Razorpay opens
    if (payload.action === "create_lead") {
      const leadId = "LEAD-" + Utilities.formatDate(new Date(), "Asia/Kolkata", "ddHHmmss");
      sheet.appendRow([
        new Date(),
        sanitizeSheetCell(leadId),
        "",
        sanitizeSheetCell(String(payload.fullName || "").slice(0, 100)),
        sanitizeSheetCell(String(payload.mobile || "").slice(0, 20)),
        sanitizeSheetCell(cleanEmailAddress(payload.email).slice(0, 120)),
        sanitizeSheetCell(String(payload.businessName || "").slice(0, 120)),
        sanitizeSheetCell(String(payload.city || "").slice(0, 80)),
        "PENDING",
        EXPECTED_AMOUNT_INR,
        "",
        "NO"
      ]);
      return jsonResponse({ ok: true, leadId: leadId });
    }

    // 2. Confirm Payment (only via verified Vercel APIs: /api/verify-payment & /api/razorpay-webhook)
    if (payload.action === "confirm_payment") {
      return handlePaymentConfirmation(sheet, payload);
    }

    return jsonResponse({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonResponse({ ok: false, error: "Internal server error" });
  } finally {
    if (acquired) {
      lock.releaseLock();
    }
  }
}

function handlePaymentConfirmation(sheet, data) {
  const paymentId = String(data.paymentId || "").trim().slice(0, 64);
  if (!paymentId) {
    return jsonResponse({ ok: false, error: "Missing paymentId" });
  }

  const parsedAmount = data.amount !== undefined ? Number(data.amount) : EXPECTED_AMOUNT_INR;
  if (parsedAmount !== EXPECTED_AMOUNT_INR) {
    return jsonResponse({ ok: false, error: "Invalid payment amount" });
  }

  const rows = sheet.getDataRange().getValues();
  const leadIdInput = String(data.leadId || "").trim();
  const mobileInput = String(data.mobile || "").trim();
  const emailInput = cleanEmailAddress(data.email);

  // Strict idempotency guard: if this paymentId is already marked PAID, return existing Ticket ID without re-emailing
  for (let i = rows.length - 1; i >= 1; i--) {
    const rowStatus = String(rows[i][8] || "").toUpperCase();
    const rowPayId = String(rows[i][10] || "").trim();
    if (rowPayId === paymentId && rowStatus === "PAID") {
      return jsonResponse({ ok: true, ticketId: String(rows[i][2] || ""), duplicate: true });
    }
  }

  // Match pending row by Lead ID first, or fallback to unpaid Mobile/Email row
  let targetRow = -1;
  if (leadIdInput) {
    for (let i = rows.length - 1; i >= 1; i--) {
      if (String(rows[i][1] || "").trim() === leadIdInput) {
        targetRow = i + 1;
        break;
      }
    }
  }
  if (targetRow < 0 && (mobileInput || emailInput)) {
    for (let i = rows.length - 1; i >= 1; i--) {
      const rowStatus = String(rows[i][8] || "").toUpperCase();
      if (rowStatus === "PAID") continue;
      const rowMobile = String(rows[i][4] || "").trim();
      const rowEmail = cleanEmailAddress(rows[i][5]);
      if ((mobileInput && rowMobile === mobileInput) || (emailInput && rowEmail === emailInput)) {
        targetRow = i + 1;
        break;
      }
    }
  }

  const ticketId = generateTicketId(sheet);
  let attendeeName = String(data.fullName || "Delegate").slice(0, 100);
  let attendeeEmail = emailInput;
  let attendeeBiz = String(data.businessName || "-").slice(0, 120);
  let attendeeCity = String(data.city || "-").slice(0, 80);

  if (targetRow > 0) {
    attendeeName = String(sheet.getRange(targetRow, 4).getValue() || attendeeName).slice(0, 100);
    attendeeEmail = cleanEmailAddress(sheet.getRange(targetRow, 6).getValue()) || attendeeEmail;
    attendeeBiz = String(sheet.getRange(targetRow, 7).getValue() || attendeeBiz).slice(0, 120);
    attendeeCity = String(sheet.getRange(targetRow, 8).getValue() || attendeeCity).slice(0, 80);

    sheet.getRange(targetRow, 3).setValue(sanitizeSheetCell(ticketId));
    sheet.getRange(targetRow, 9).setValue("PAID").setBackground("#D1FAE5").setFontColor("#065F46").setFontWeight("bold");
    sheet.getRange(targetRow, 10).setValue(EXPECTED_AMOUNT_INR);
    sheet.getRange(targetRow, 11).setValue(sanitizeSheetCell(paymentId));
  } else {
    sheet.appendRow([
      new Date(),
      sanitizeSheetCell(leadIdInput || "DIRECT"),
      sanitizeSheetCell(ticketId),
      sanitizeSheetCell(attendeeName),
      sanitizeSheetCell(mobileInput.slice(0, 20)),
      sanitizeSheetCell(attendeeEmail.slice(0, 120)),
      sanitizeSheetCell(attendeeBiz),
      sanitizeSheetCell(attendeeCity),
      "PAID",
      EXPECTED_AMOUNT_INR,
      sanitizeSheetCell(paymentId),
      "NO"
    ]);
    targetRow = sheet.getLastRow();
  }

  // Send Branded HTML Confirmation Email automatically (all user fields HTML-escaped)
  if (attendeeEmail) {
    sendConfirmationEmail({
      to: attendeeEmail,
      name: attendeeName,
      businessName: attendeeBiz,
      city: attendeeCity,
      ticketId: ticketId,
      paymentId: paymentId,
      amount: EXPECTED_AMOUNT_INR
    });
    sheet.getRange(targetRow, 12).setValue("YES");
  }

  return jsonResponse({ ok: true, ticketId: ticketId });
}

function sendConfirmationEmail(info) {
  const safeTo = cleanEmailAddress(info.to);
  if (!safeTo) return;

  const safeTicketId = escapeHtml(String(info.ticketId || "").replace(/[\r\n]/g, ""));
  const safeName = escapeHtml(info.name);
  const safeBiz = escapeHtml(info.businessName);
  const safeCity = escapeHtml(info.city);
  const safePayId = escapeHtml(info.paymentId);
  const safeAmount = escapeHtml(info.amount);

  const subject = `Confirmed! Your Multiply 2027 Entry Pass (${String(info.ticketId || "").replace(/[\r\n]/g, "")})`;
  const htmlBody = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;background:#071535;color:#f8fafc;border-radius:12px;overflow:hidden;border:1px solid #d97706;">
      <div style="background:linear-gradient(90deg,#f59e0b,#fbbf24,#f59e0b);padding:18px 24px;color:#061026;">
        <div style="font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;">10 Years of Chithirai &bull; Official Entry Pass</div>
        <div style="font-size:24px;font-weight:900;margin-top:4px;">MULTIPLY 2027</div>
      </div>
      <div style="padding:24px;">
        <p style="font-size:15px;margin:0 0 14px;">Vanakkam <strong>${safeName}</strong>,</p>
        <p style="font-size:14px;color:#cbd5e1;line-height:1.6;margin:0 0 18px;">
          Your registration for <strong>${escapeHtml(EVENT_TITLE)}</strong> is confirmed! Please show this Ticket ID at the registration desk on event day.
        </p>
        <table style="width:100%;border-collapse:collapse;background:#0c2252;border-radius:8px;overflow:hidden;margin-bottom:18px;">
          <tr><td style="padding:10px 14px;color:#fbbf24;font-weight:bold;font-size:12px;">TICKET ID</td><td style="padding:10px 14px;color:#ffffff;font-weight:900;font-size:16px;">${safeTicketId}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">BUSINESS</td><td style="padding:10px 14px;color:#ffffff;font-size:13px;">${safeBiz}${safeCity && safeCity !== "-" ? ` (${safeCity})` : ""}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">DATE</td><td style="padding:10px 14px;color:#ffffff;font-size:13px;">${escapeHtml(EVENT_DATE)}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">VENUE</td><td style="padding:10px 14px;color:#ffffff;font-size:13px;">${escapeHtml(EVENT_VENUE)}</td></tr>
          <tr><td style="padding:10px 14px;color:#94a3b8;font-size:12px;">PAYMENT</td><td style="padding:10px 14px;color:#34d399;font-weight:bold;font-size:13px;">PAID ₹${safeAmount} (${safePayId})</td></tr>
        </table>
        <p style="margin:0 0 18px;">
          <a href="${MAPS_URL}" style="display:inline-block;background:#fbbf24;color:#061026;font-weight:bold;text-decoration:none;padding:11px 18px;border-radius:8px;font-size:13px;">View Venue on Google Maps &rarr;</a>
        </p>
        <p style="font-size:12px;color:#94a3b8;margin:0;">
          Need help? Contact the Chithirai Organizing Desk at <strong style="color:#ffffff;">${escapeHtml(SUPPORT_PHONE)}</strong>.
        </p>
      </div>
    </div>
  `;

  MailApp.sendEmail({
    to: safeTo,
    subject: subject,
    htmlBody: htmlBody,
    name: "Chithirai — Multiply 2027"
  });
}
