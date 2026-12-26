# Bharathi Prints Billing

A mobile-first inventory, POS, returns, and public digital receipt app built with Next.js, Supabase, and Tailwind CSS.

## Supabase setup

1. Create a Supabase project.
2. Open the SQL Editor and run `supabase/schema.sql`.
   If the schema was already installed, run the updated file again to add payment tracking, exchanges, payment corrections, custom saree codes, image storage, and required policies. Existing invoices are initialized as fully paid.
3. In Supabase Auth, create exactly one admin user with the intended login email and a strong password.
4. Add that user's UUID and email to `admin_users`:
   ```sql
   insert into public.admin_users (user_id, email)
   values ('<AUTH_USER_UUID>', 'admin@example.com');
   ```
   The database enforces a single allowlisted admin. Additional admin rows cannot be inserted.
5. In Authentication settings, disable "Allow new users to sign up". Do not create or invite other Auth users unless you intend to change the single-admin setup.
6. The app has no signup page. `/admin/*` requires a Supabase login and a matching `admin_users` row; knowing the URL alone grants no access.

Admin login credentials belong in Supabase Auth, not GitHub Secrets. Vercel cannot read GitHub Actions secrets at runtime, and putting a shared password in frontend code or public environment variables would expose it. GitHub Secrets are only used here for the non-login `APP_URL` workflow setting.

## Inventory codes and photos

Enter a custom saree code when adding inventory; codes are saved in uppercase as entered, without an automatic `SR-` prefix or sequence number. Existing numeric `SR-` codes remain searchable by their digits. Use **Open Camera** to capture a saree photo in the browser, or choose an image from the device. Images are stored in the public `saree-images` Supabase Storage bucket, which is created with admin upload and public read policies by `supabase/schema.sql`. Camera access requires browser permission and HTTPS (or localhost during development).

## Payments and exchanges

The POS records full, partial, or deferred payments. Entering a customer's WhatsApp number looks up previous invoices and shows their outstanding balance. During checkout, staff can pay previous bills and today's bill together, pay previous bills only, pay today's bill only, or enter a custom split; payments are applied to the oldest previous bills first, and any excess is applied to today's bill. Receipts show the total collected at sale, how much went to previous bills, how much went to today's bill, and the remaining balance on today's bill. Admins can record any partial amount up to the remaining balance from Past Bills, or record the full balance, and can correct a saved payment; corrections retain the previous and updated values in the payment history. **Open Live Google Sheet** syncs the latest customer, bill, payment, return, exchange, and payment-correction data, then opens the online spreadsheet. Each click refreshes the sheet; it does not continuously update while the sheet is open. The first click creates the spreadsheet and shares it with `GOOGLE_SHEETS_SHARE_EMAIL`.

For Google Sheets, enable the Google Sheets API and Google Drive API in a Google Cloud project, create a service account, and add its email and private key as the private Vercel environment variables `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`. Set `GOOGLE_SHEETS_SHARE_EMAIL` to the Google account that should access the sheet. Never commit or paste the private key into source control or chat. Run the updated `supabase/schema.sql` so the app can save the spreadsheet ID.

Payment rows represent money received and remain visible after a return. Returns and refunds are recorded separately in the **Returns** sheet, so a returned purchase shows both its original payment and any refund or credit.

Selecting **Exchange** prompts for the previously sold saree code. The original saree must have been sold within the last 30 days; its sale history remains available. The old item is replaced on its original invoice, the replacement price updates the invoice total, and payments already received are preserved. Any resulting unpaid balance remains due; only an overpayment is refunded using the selected method.

## Local setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`.

## Vercel deployment

1. Import the repository in Vercel.
2. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, and `GOOGLE_SHEETS_SHARE_EMAIL` as environment variables.
3. Deploy.

## Keep-alive cron

Add an `APP_URL` repository secret in GitHub, for example `https://your-project.vercel.app`. The workflow in `.github/workflows/keep-alive.yml` calls `/api/health` every five days.
