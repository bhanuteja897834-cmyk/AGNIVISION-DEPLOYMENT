# AGNIVISION frontend

See the [root README](../README.md#start-the-frontend) for local installation, API configuration and build instructions. Use Node.js 22.12 or newer. Run `npm ci` in this directory and copy `.env.example` to `.env.local` for a fresh workspace. Set `VITE_API_BASE` to the local FastAPI origin, normally `http://127.0.0.1:8001` or `http://127.0.0.1:8002` for the isolated Windows workflow.

## AGNIVISION account setup

Supabase is optional. Without its settings, public dashboard browsing works and Account explains that sign-in is unavailable.

| Frontend variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | Origin of the environment's Supabase project |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Its public `sb_publishable_...` key, preferred |
| `VITE_SUPABASE_ANON_KEY` | Its legacy public `anon` JWT, if a publishable key is unavailable |

Set these in `.env.local` before starting Vite or building locally. Each environment’s frontend project must match the issuer configured on its FastAPI backend. Keep Supabase secret and service-role keys and signing keys on the server. Vite rejects unsupported `VITE_SUPABASE_*` settings before bundling.

Configure Supabase email authentication and the project signup policy. Allow the callback on each environment's application origin and path. The pinned SDK's experimental flow-ID option adds an `sb_flow_id` query parameter after `auth_callback=1`. Configure the Supabase redirect allowlist to match that generated URL while allowing the variable flow ID. For local development, the callback starts with `http://127.0.0.1:5173/?auth_callback=1&sb_flow_id=`. The email template needs to deliver Supabase's confirmation link (`{{ .ConfirmationURL }}`). **Send sign-in link** is for existing users. **Register** asks Supabase to allow account creation under its configured policy. Account creation grants public browsing only until an administrator assigns permissions through the trusted mapping used by the token hook.

The browser requires HTTPS or localhost for PKCE. Open the email link in the same browser profile within 15 minutes, including when it opens in another tab. The pinned SDK supports multiple pending flows through its experimental flow-ID option. Each link uses its own verifier, and signing out in one tab leaves other tabs' pending flows intact. The SDK limits pending flows initiated by the same page to five. Request a new link if a callback lacks a flow ID or its verifier no longer exists. Only PKCE verifiers use browser storage. Access and refresh tokens live in page memory and a reload discards the session. Set the short access-token lifetime in Supabase Auth for the environment. Browser permission and AAL checks control presentation. FastAPI validates and authorizes every protected request.

Analysts can submit a decision in the map inspection drawer or Event Evaluation. To edit a saved decision, open it in Event Evaluation with both verification permissions. Manual FIRMS sync requires the operator permission and a verified TOTP authenticator under Account. Users enroll or challenge their own second factor. After reload or re-login, an unfinished setup can be completed with the code from the existing authenticator setup or cancelled before starting a new one. Recovery only removes unverified TOTP factors. Administrator-controlled permissions remain independent of MFA.

The map creates decisions and Event Evaluation also edits them. The verification API requires `expected_revision` on every save. Send `null` when creating, or the revision read from the protected verification details when updating. A conflict returns HTTP 409 and requires reloading the saved decision. The JSON-backed verification store assumes the application's single backend writer process.

Run the focused offline frontend tests with `npm run test:auth`. The SDK tests use synthetic credentials and an injected HTTP fixture.
