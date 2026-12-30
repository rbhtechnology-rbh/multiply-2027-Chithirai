# Multiply 2027 — Vercel + GoDaddy Subdomain Deployment Guide (RBH Technology)

## Step 1: Set Up Google Sheets + Auto Email (2 Minutes — ₹0 Cost)
1. Create a Google Sheet named **Multiply 2027 — Registrations**.
2. Go to **Extensions → Apps Script**, paste `google_apps_script_webhook.gs`, and click **Deploy → New deployment → Web app** (`Execute as: Me`, `Who has access: Anyone`).
3. Copy the Web App URL (`https://script.google.com/macros/s/.../exec`).

## Step 2: Deploy This Folder to Vercel (3 Minutes)
1. Push this `multiply_2027_vercel` folder to a private GitHub repo (or run `npx vercel` inside it).
2. In **Vercel Dashboard → Project → Settings → Environment Variables**, add:
   - `RAZORPAY_KEY_ID` = `rzp_live_...`
   - `RAZORPAY_KEY_SECRET` = `...`
   - `RAZORPAY_WEBHOOK_SECRET` = (any strong secret string you also enter in Razorpay Webhooks)
   - `GOOGLE_APPS_SCRIPT_WEBHOOK_URL` = your Google Apps Script Web App URL
3. In `index.html`, set `DEMO_MODE: false` and `USE_VERCEL_API: true`, then redeploy.

## Step 3: Connect GoDaddy Subdomain to Vercel (2 Minutes)
Example subdomain: `multiply2027.clientdomain.com` (or `register.clientdomain.com`)
1. In **Vercel Dashboard → Project → Settings → Domains**:
   - Type `multiply2027.clientdomain.com` and click **Add**.
   - Vercel will display a **CNAME** record to add.
2. In **GoDaddy → My Products → Domains → Manage DNS**:
   - Click **Add New Record**:
     - **Type:** `CNAME`
     - **Name:** `multiply2027` (just the subdomain prefix, NOT the full domain)
     - **Value:** `cname.vercel-dns.com` (or the exact CNAME value shown by Vercel)
     - **TTL:** `600 seconds` (or Default)
   - Click **Save**.
3. Wait 2–10 minutes: Vercel automatically verifies DNS and issues a free **HTTPS / SSL certificate**.

## Step 4: Add Razorpay Live Webhook (Backup Safety)
In **Razorpay Dashboard → Settings → Webhooks → Add New Webhook**:
- **URL:** `https://multiply2027.clientdomain.com/api/razorpay-webhook`
- **Secret:** Same value as `RAZORPAY_WEBHOOK_SECRET` in Vercel
- **Active Event:** Check `payment.captured`

## Step 5: Link to Meta Ads
Paste `https://multiply2027.clientdomain.com` as the Website URL on the Meta Ad **Register Now** button!
