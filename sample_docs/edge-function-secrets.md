# Environment variables and secrets in Edge Functions

Edge Functions can read environment variables with `Deno.env.get()`:

```ts
const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
```

Some are there by default, including `SUPABASE_URL` and
`SUPABASE_PUBLISHABLE_KEYS`, which are enough to create a Supabase client.

## Setting secrets in production

Set your own with the CLI, one at a time or from a file:

```bash
supabase secrets set STRIPE_SECRET_KEY=your-key
supabase secrets set --env-file .env
supabase secrets list
```

The dashboard's Edge Function Secrets page does the same job. Functions read a
new secret immediately, so there is no need to redeploy. Names can't start with
`SUPABASE_`, because that prefix is reserved.

## Local development
Locally, functions read `supabase/functions/.env`, which the local stack loads
on `supabase start`. To use a different file, pass it to
`supabase functions serve` with `--env-file`. Keep these files out of git.

Source: https://supabase.com/docs/guides/functions/secrets
