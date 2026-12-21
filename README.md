# Bharathi Prints Billing

A mobile-first inventory, POS, returns, and public digital receipt app built with Next.js, Supabase, and Tailwind CSS.

## Supabase setup

1. Create a Supabase project.
2. Open the SQL Editor and run `supabase/schema.sql`.
3. In Supabase Auth, create each admin user.
4. Add each user to `admin_users`:
   ```sql
   insert into public.admin_users (user_id, email)
   values ('<AUTH_USER_UUID>', 'admin@example.com');
   ```
5. In Authentication settings, disable "Allow new users to sign up".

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
