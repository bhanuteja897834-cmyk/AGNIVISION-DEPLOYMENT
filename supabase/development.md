# Agnivision development authentication

Use a separate Supabase development project and synthetic identities for this
checklist. Use a local Agnivision backend with disposable verification and FIRMS
storage. Keep the project's administrator credentials in server-side tooling and
record validation outcomes without access tokens, refresh tokens, email links,
TOTP seeds, or secrets.

## Local backend ports

| Workflow | Backend address | Vite `VITE_API_BASE` |
| --- | --- | --- |
| [Standard local development](../README.md#start-the-backend) | `http://127.0.0.1:8001` | `http://127.0.0.1:8001` |
| [Isolated Windows authentication checks](#isolated-windows-startup-and-health-check) | `http://127.0.0.1:8002` | `http://127.0.0.1:8002` |

For the standard workflow, run `python -m uvicorn main:app --host 127.0.0.1 --port 8001 --workers 1`
from `backend/` after installing its requirements. Use the isolated workflow
below for this authentication checklist so verification and FIRMS data are
disposable. Vite serves both workflows on `http://127.0.0.1:5173/`.

## Hosted development configuration

| Setting | Development value or action |
| --- | --- |
| Supabase project URL | `https://<dev-project-ref>.supabase.co` |
| FastAPI `AGNI_SUPABASE_ISSUER` | `https://<dev-project-ref>.supabase.co/auth/v1` with no trailing slash. |
| Vite `VITE_SUPABASE_URL` | `https://<dev-project-ref>.supabase.co` |
| Vite public key | `VITE_SUPABASE_PUBLISHABLE_KEY` with the development project's publishable key. If needed, use `VITE_SUPABASE_ANON_KEY` with its legacy public `anon` JWT instead. |
| Vite `VITE_API_BASE` | `http://127.0.0.1:8002` for the isolated Windows backend. |
| JWT signing key | In the development project's JWT Signing Keys settings, make an elliptic-curve P-256 (`ES256`) key current. If it starts in standby, promote it through the development project's rotation workflow. |
| Auth Site URL | `http://127.0.0.1:5173/` when testing the local Vite frontend. |
| Auth Redirect URLs | Check `http://127.0.0.1:5173/\?auth_callback=1&sb_flow_id=*` for the local Vite callback. Enter a single backslash before `?` to match the literal query delimiter. The wildcard matches the SDK's variable PKCE flow ID. Keep the origin and path fixed. |
| Email provider | Enable email, signup, and email confirmation for the development registration test. Retain `{{ .ConfirmationURL }}` in the Confirmation and Magic Link templates so the browser can complete PKCE. Open the link in the browser profile that requested it. |
| SMTP | In the development project, configure a custom SMTP provider that delivers to a test mailbox or capture inbox for synthetic addresses. Supabase's default mail service restricts recipients to project team addresses. Keep SMTP credentials in the development project's server-side settings. |
| Custom Access Token Hook | Apply [the migration](migrations/20261209000000_agni_permissions_hook.sql) to the development project. In **Authentication → Hooks**, enable **Custom Access Token → Postgres** using `public.agni_custom_access_token_hook`. |
| TOTP | Enable authenticator app enrollment and verification. Use **Account** in the development app to enroll, challenge, and verify a synthetic operator's factor. |

Use a distinct issuer and matching public key for each project. For development
authentication, a backend with disposable storage should use absolute paths for
`AGNI_DB_PATH` and `AGNI_VERIFIED_EVENTS_PATH` and set
`AGNI_PERSISTENT_DATA_DIR` to the disposable directory. Initialize the
verification file to `[]`, use `FIRMS_AUTO_SYNC_ENABLED=false`, and keep FIRMS
operations stubbed in authorization tests. Keep service-role and secret keys
out of Vite and React.

[JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys) ·
[Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) ·
[Email templates](https://supabase.com/docs/guides/auth/auth-email-templates) ·
[SMTP](https://supabase.com/docs/guides/auth/auth-smtp) ·
[Auth hooks](https://supabase.com/docs/guides/auth/auth-hooks) ·
[TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp)

## Validate Auth issuance and FastAPI

1. Register a synthetic account and complete the email callback. Check the new
   JWT locally in memory. Confirm `alg=ES256`, a `kid` present in the public
   `/auth/v1/.well-known/jwks.json` from the same project, exact `iss` matching
   `AGNI_SUPABASE_ISSUER`, `aud=authenticated`, and a top-level
   `agni_permissions: []`. Check `aal=aal1` before MFA. Use the unchanged FastAPI
   verifier to check the signature and claims.
2. Use the trusted server-side Admin API's `updateUserById` to set
   `app_metadata.agni_permissions` for two synthetic accounts. Give the analyst
   `verification:read` and `verification:write`, and the operator `firms:sync`,
   `maintenance:read`, and `maintenance:backfill`. Sign in again or refresh each
   session and check the exact top-level list. [Admin API](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid)
3. Verify analyst reads and a synthetic verification save. Expect HTTP `403`
   for that analyst on operator-only routes and for the unassigned account on
   all protected routes. Verify that the operator at AAL1 receives `403` for
   manual FIRMS sync and backfill. After a TOTP challenge, confirm a new JWT has
   `aal=aal2` and the same assigned permissions. Exercise successful sync and
   backfill using the disposable backend's test doubles.
4. Remove one assigned permission through the Admin API and refresh the session.
   Verify that the new token omits it and that its route returns `403`. Set the
   list to `[]` to revoke all permissions. An earlier access token can retain
   its grants until `exp`. [Session lifetime](https://supabase.com/docs/guides/auth/sessions)
5. Use the offline backend tests for a token with an invalid signature or
   foreign issuer (`401`) and an unavailable JWKS service (`503`).

## Isolated Windows startup and health check

Use PowerShell 7.4 or later and a Python environment with the dependencies in
`backend/requirements.txt`. From the repository root, run the preflight on its
own before starting FastAPI.

```powershell
.\scripts\start-isolated-backend.ps1
# Use -PythonExecutable with the path to python.exe when using a virtual environment.
# For optional Auth testing, pass -SupabaseIssuer with the paired HTTPS issuer.
```

The script stages the application modules and FIRMS package with their original
relative paths. It copies the three static GIS assets and creates empty synthetic
verification, event, observation, and FIRMS seed fixtures. Before any server
launch it checks the staged inventory, application import paths, Python
dependency availability, and absolute storage paths. Model weights and
historical caches are outside this authentication smoke test.

In an approved local runtime, pass `-Start` after preflight succeeds. This
creates and validates a fresh staging directory and runs one worker on
`127.0.0.1:8002` with FIRMS automatic sync disabled. If automatic approval
blocks testing or startup, stop.

```powershell
.\scripts\start-isolated-backend.ps1 -Start
```

In a second terminal, verify that `http://127.0.0.1:8002/health` returns HTTP 200
with `status: ok`, that `/api/v1/hotspots/stats` reports `agnivision.db` under the
storage directory printed by the active launcher, and that `/verified-events`
returns an empty public summary. From the staged backend directory, use the
same Python interpreter to check whether the backend can load the development
issuer's public keys. This prints only the number of usable keys.

```powershell
python -E -B -c "from supabase_auth import _load_signing_keys; print(len(_load_signing_keys('https://lfpcpwazmjotprbtgrsn.supabase.co/auth/v1/.well-known/jwks.json')))"
```

In a separate PowerShell terminal at the repository root, start the frontend
with the isolated backend's API address. Install the frontend dependencies
first if needed.

```powershell
Set-Location frontend
$env:VITE_API_BASE = 'http://127.0.0.1:8002'
npm run dev -- --host 127.0.0.1 --strictPort
```

Use `http://127.0.0.1:5173/` throughout the browser flow and confirm that API
requests go to port 8002. Restart Vite with the matching API address when
switching between workflows.

## Disposable local Supabase

If an approved local stack is available, apply the same migration there and
add the following hook setting to that stack's existing CLI configuration.

```toml
[auth.hook.custom_access_token]
enabled = true
uri = "pg-functions://postgres/public/agni_custom_access_token_hook"
```

A local token can confirm Auth hook behavior. Before sending it to FastAPI,
inspect the actual `iss`, `alg`, and JWKS. The current verifier requires an
HTTPS issuer with the exact `/auth/v1` path, an ES256 signature, and public
P-256 keys from that issuer. Use the hosted development path if the local stack
cannot provide that setup through approved tooling. The
[SQL assertions](validation/agni_permissions_hook.sql) exercise the hook and
its grants directly in PostgreSQL. Authenticating through Supabase is a separate
check.
