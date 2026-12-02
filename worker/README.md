# Travel admin Worker

The public site is static GitHub Pages, so the admin editor uses a Cloudflare Worker for OAuth and repository writes. The Worker accepts GitHub OAuth sign-in only for `ADMIN_GITHUB_LOGIN`; a separate fine-grained GitHub token is kept in Cloudflare and limited to this repository's `Contents` permission. Neither credential is placed in the site or repository.

## One-time setup

1. The KV namespace has been created. `wrangler.toml` is configured with binding `TRAVEL_ADMIN_AUTHy` and namespace ID `e3f4d3dc07094d0a80a34415d3e01b5b`; keep this binding name unchanged unless you also rename it in `src/index.js`. To replace the namespace, create one with:

   ```powershell
   npx wrangler@latest login
   npx wrangler@latest kv namespace create TRAVEL_ADMIN_AUTH
   ```

   Replace the configured namespace ID in `wrangler.toml` with the returned ID.

2. The configured Worker origin is `https://khanliu-travel-admin.cnkhanliu.workers.dev`. Create a GitHub OAuth App with homepage `https://khanliu.github.io/admin/` and callback `https://khanliu-travel-admin.cnkhanliu.workers.dev/auth/callback`. The callback must exactly match the Worker URL. Keep its client secret private.

3. Create a fine-grained personal access token for **only** `KhanLiu/KhanLiu.github.io`, with repository permission **Contents: Read and write**. Do not paste the token into chat or commit it.

4. Set the OAuth client ID in `wrangler.toml`, then set the two secrets and deploy:

   ```powershell
   npx wrangler@latest secret put GITHUB_CLIENT_SECRET
   npx wrangler@latest secret put GITHUB_WRITE_TOKEN
   npx wrangler@latest deploy
   ```

   Wrangler prompts for each secret value. Use the Cloudflare dashboard's Worker settings instead if preferred.

5. `admin/index.html` is already configured with the Worker origin. Deploy the Worker after changing `src/index.js`. The public site reads one normalized dataset from `_data/travel_dataset.json`; the editor reads and writes that complete dataset through `/api/dataset`, validating cross-table references before each GitHub commit. The old `/api/trips` and `/api/flights` routes remain as compatibility adapters for already-open editor tabs, but translate reads and writes into the normalized JSON dataset and never recreate archived YAML files.

The admin editor manages the normalized tables: cities, city visits, trips, trip-city links, trip details, airports, flights, rail routes, road routes, ski sessions, and bike rides. City visits use month-level dates and overnight-night counts (use `0` for a visit without an overnight stay); flights can optionally link to a trip. Ski and bike logs have their own tables and public pages, with optional activity metrics and route details. Flight dates may be in the future; ticket numbers are not supported. Cross-table references are validated before saving. Each successful save commits the normalized dataset to GitHub, after which GitHub Pages rebuilds the public views.

## Private location-history import

`scripts/import-location-csv.mjs` processes a local CSV without uploading or retaining the source file. It filters fixes to horizontal accuracy at most 100 m and speed at most 2 m/s, matches them to known city centres within 25 km, and detects at most one overnight city per local date. Dates are reduced to month-level city visit rows. It never writes raw coordinates, exact timestamps, or a route trace. The default run is a preview; `--apply` adds only city-months that have no existing visit record and leaves all conflicting or existing city-months untouched.

```powershell
node scripts/import-location-csv.mjs "C:\path\to\location-history.csv"
node scripts/import-location-csv.mjs "C:\path\to\location-history.csv" --apply
```

The Worker OAuth callback is `https://khanliu-travel-admin.cnkhanliu.workers.dev/auth/callback`. Only the configured GitHub login is accepted. OAuth requests only `read:user`; repository writes use the separate repository-scoped token. Browser sessions are random, expire after two hours, and are held in the configured KV namespace. API calls require the exact Pages origin and a bearer session token.

The OAuth callback, secrets, KV namespace, and Worker URL must be configured before hosted sign-in and editing can work. Do not put secret values in `wrangler.toml`, source files, or GitHub Pages.
