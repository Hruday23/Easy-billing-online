# Bharathi Prints Billing

A mobile-first inventory, POS, returns, and public digital receipt app built with Next.js, Supabase, and Tailwind CSS.

## Supabase setup

1. Create a Supabase project.
2. Open the SQL Editor and run `supabase/schema.sql`.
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

## Local setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`.

## Vercel deployment

1. Import the repository in Vercel.
2. Add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` as environment variables.
3. Deploy.

## Keep-alive cron

Add an `APP_URL` repository secret in GitHub, for example `https://your-project.vercel.app`. The workflow in `.github/workflows/keep-alive.yml` calls `/api/health` every five days.
