# deadlock-api-proxy

Cloudflare Worker behind https://api.fairfaxstats.com and https://fairfaxstats.com.

- Code: `worker.js`
- Config: `wrangler.jsonc` (KV binding, 10-minute cron, custom domains)
- Deploys: every push to `main` is built and deployed by Cloudflare Workers Builds.
  Secrets (BOTGHOST_API_KEY, BOTGHOST_WEBHOOK_URL, ...) live in the Cloudflare dashboard, not here.
- The hero/rank PNGs in this repo are loaded by the Worker via raw.githubusercontent.com, so keep their names and paths.
