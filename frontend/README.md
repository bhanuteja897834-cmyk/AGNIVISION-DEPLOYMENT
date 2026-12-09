# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and Oxlint's TypeScript related rules in your project.
## AGNIVISION account setup

Use Node.js 22 or later. Run `npm ci`, then `npm run dev` or `npm run build`. Without Supabase settings, public dashboard browsing works and Account explains that sign-in is unavailable.

| Frontend variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | Origin of the environment's Supabase project |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Its public `sb_publishable_...` key, preferred |
| `VITE_SUPABASE_ANON_KEY` | Its legacy public `anon` JWT, if a publishable key is unavailable |

Set these at Vite build time, including when passing public build arguments to `Dockerfile.frontend`. Each environment’s frontend project must match the issuer configured on its FastAPI backend. Keep Supabase secret and service-role keys and signing keys on the server. Vite rejects unsupported `VITE_SUPABASE_*` settings before bundling.

Configure Supabase email authentication and the project signup policy. Allow the callback on each environment's application origin and path. The pinned SDK's experimental flow-ID option adds an `sb_flow_id` query parameter after `auth_callback=1`. Configure the Supabase redirect allowlist to match that generated URL while allowing the variable flow ID. For local development, the callback starts with `http://localhost:5173/?auth_callback=1&sb_flow_id=`. The email template needs to deliver Supabase's confirmation link (`{{ .ConfirmationURL }}`). **Send sign-in link** is for existing users. **Register** asks Supabase to allow account creation under its configured policy. Account creation grants public browsing only until an administrator assigns permissions through the trusted mapping used by the token hook.

The browser requires HTTPS or localhost for PKCE. Open the email link in the same browser profile within 15 minutes, including when it opens in another tab. The pinned SDK supports multiple pending flows through its experimental flow-ID option. Each link uses its own verifier, and signing out in one tab leaves other tabs' pending flows intact. The SDK limits pending flows initiated by the same page to five. Request a new link if a callback lacks a flow ID or its verifier no longer exists. Only PKCE verifiers use browser storage. Access and refresh tokens live in page memory and a reload discards the session. Set the short access-token lifetime in Supabase Auth for the environment. Browser permission and AAL checks control presentation. FastAPI validates and authorizes every protected request.

Analysts can submit a decision in the map inspection drawer or Event Evaluation. To edit a saved decision, open it in Event Evaluation with both verification permissions. Manual FIRMS sync requires the operator permission and a verified TOTP authenticator under Account. Users enroll or challenge their own second factor. After reload or re-login, an unfinished setup can be completed with the code from the existing authenticator setup or cancelled before starting a new one. Recovery only removes unverified TOTP factors. Administrator-controlled permissions remain independent of MFA.

The map creates decisions and Event Evaluation also edits them. The verification API requires `expected_revision` on every save. Send `null` when creating, or the revision read from the protected verification details when updating. A conflict returns HTTP 409 and requires reloading the saved decision. The JSON-backed verification store assumes the application's single backend writer process.

Run the focused offline frontend tests with `npm run test:auth`. The SDK tests use synthetic credentials and an injected HTTP fixture.

## Vercel and local API routing

Set the Vercel Root Directory to `frontend`, use Node.js 22 or later, and enable
**Automatically expose System Environment Variables** so programmatic
configuration receives `VERCEL_ENV`. Keep `VITE_API_BASE` unset in both
Production and Preview. Browsers then use same-origin API requests and Vercel
rewrites them without changing FastAPI's authentication or cache policy.

| Environment | API destination and settings |
| --- | --- |
| Production | `vercel.mjs` pins the API to the existing production Railway origin. Leave `AGNI_PREVIEW_API_ORIGIN` unset. |
| Preview | Set `AGNI_PREVIEW_API_ORIGIN` **only** in the Preview environment to the development backend's generated HTTPS origin, for example `https://<dev-service>.up.railway.app`. Verify in Railway that it belongs to the development project/environment. Missing, malformed, or known production origins fail configuration instead of falling through to production. |
| Local Vite | Start a local backend on port 8001 and set `VITE_API_BASE=http://127.0.0.1:8001` in the local frontend configuration. The existing localhost CORS entries apply. Local `vercel dev` uses a same-origin rewrite to that backend. |

Keep each environment's existing Supabase public settings paired with its API
target. Before enabling a preview, confirm both public requests and authorized
requests reach the development service and preserve upstream cache headers for
private API responses. The project uses the Vercel-managed environment value and
the operator-selected development origin as deployment inputs.

Run the offline routing checks with `node --test test/deploymentRouting.test.js`.
