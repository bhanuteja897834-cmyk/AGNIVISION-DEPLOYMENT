import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { publicAuthConfig } from "../src/auth/publicConfig.js";
import { actionBlock, createPkceStorage, emailLinkFeedback, sessionAccess, takeAuthCallback } from "../src/auth/sessionPolicy.js";
import { finishEmailAuth, makeAuthClient, startEmailAuth } from "../src/auth/supabaseClient.js";
import { cancelTotpEnrollment, prepareTotp } from "../src/auth/totpEnrollment.js";
import { getVerificationDetails, protectedApiRequest, submitVerification, VerificationConflict } from "../src/api/protectedApi.js";
import { triggerFIRMSSync } from "../src/api/firmsApi.js";

const app = "https://dashboard.example.invalid/";
const config = { url: "https://project.example.invalid", key: "sb_publishable_synthetic" };
const environment = { VITE_SUPABASE_URL: config.url };
const permissions = ["verification:write", "firms:sync"];

function token(claims) {
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
  return encode({ alg: "ES256", typ: "JWT" }) + "." + encode(claims) + ".synthetic";
}

function claims(extra = {}) {
  return {
    sub: "synthetic-user", role: "authenticated", aal: "aal1",
    exp: Math.floor(Date.now() / 1000) + 300, agni_permissions: permissions, ...extra,
  };
}

function memoryStorage() {
  const entries = new Map();
  return {
    entries,
    get length() { return entries.size; },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
}

test("configuration accepts only Supabase project origins and public keys", () => {
  assert.equal(publicAuthConfig({}), null);
  assert.deepEqual(publicAuthConfig({
    ...environment, VITE_SUPABASE_PUBLISHABLE_KEY: config.key,
  }), config);
  assert.equal(publicAuthConfig({
    ...environment, VITE_SUPABASE_ANON_KEY: token({ role: "anon" }),
  }).url, config.url);
  assert.throws(() => publicAuthConfig({ ...environment, VITE_SUPABASE_PUBLISHABLE_KEY: "sb_secret_synthetic" }));
  assert.throws(() => publicAuthConfig({
    ...environment, VITE_SUPABASE_PUBLISHABLE_KEY: config.key, VITE_SUPABASE_ANON_KEY: token({ role: "service_role" }),
  }));
  assert.throws(() => publicAuthConfig({
    VITE_SUPABASE_URL: "http://example.invalid", VITE_SUPABASE_PUBLISHABLE_KEY: config.key,
  }));
});

test("only the verifier survives a page instance and it expires", () => {
  const persisted = memoryStorage();
  let clock = 0;
  const one = createPkceStorage("page-1", "shared-verifier", () => persisted, () => clock);
  const two = createPkceStorage("page-2", "shared-verifier", () => persisted, () => clock);
  one.setItem("page-1", "synthetic-session");
  one.setItem("page-1-user", "synthetic-user");
  one.setItem("page-1-code-verifier", "memory-only-compatibility-verifier");
  one.setItem("page-1-flows-code-verifier", '["flow-123"]');
  one.setItem("page-1-flow-flow-123-code-verifier", "synthetic-verifier");
  assert.deepEqual([...persisted.entries.keys()], ["shared-verifier:flow-123"]);
  assert.equal(two.getItem("page-2"), null);
  assert.equal(two.getItem("page-2-code-verifier"), null);
  assert.equal(two.getItem("page-2-flow-flow-123-code-verifier"), "synthetic-verifier");
  clock = 15 * 60 * 1000;
  assert.equal(two.getItem("page-2-flow-flow-123-code-verifier"), null);
  assert.equal(persisted.entries.size, 0);
  one.clearSession();
  assert.equal(one.getItem("page-1"), null);
});

test("callback extraction removes its parameters while preserving unrelated query values", () => {
  let replaced;
  const history = { state: null, replaceState: (_, __, url) => { replaced = url.href; } };
  assert.equal(takeAuthCallback({ href: app + "?code=unrelated" }, history), null);
  assert.equal(replaced, undefined);
  assert.deepEqual(takeAuthCallback({ href: app + "?view=map&auth_callback=1&error=access_denied#error=access_denied" }, history),
    { code: null, flowId: null, failed: true });
  assert.equal(replaced, app + "?view=map");
});

test("PKCE callback rejects provider errors and ambiguous parameters before exchange", async () => {
  const flow = "synthetic-flow";
  const runtime = {
    auth: { exchangeCodeForSession() { assert.fail("A failed callback must not exchange a code"); } },
    storage: { discardVerifier(id) { assert.equal(id, flow); } },
  };
  for (const suffix of ["&error_code=otp_expired", "#error_description=expired", "&code=duplicate", "&sb_flow_id=another-flow"]) {
    let cleaned;
    const history = { state: null, replaceState: (_, __, url) => { cleaned = url.href; } };
    await assert.rejects(finishEmailAuth(runtime, { href: `${app}?view=map&auth_callback=1&sb_flow_id=${flow}&code=synthetic${suffix}` }, history));
    assert.equal(cleaned, `${app}?view=map`);
  }
});

test("email link feedback diagnoses delivery failures without exposing provider text or account existence", () => {
  const message = "synthetic-provider-detail";
  const eligible = emailLinkFeedback(null, false);
  for (const code of ["user_not_found", "user_already_exists", "email_exists"]) {
    assert.deepEqual(emailLinkFeedback({ code, message }, true), eligible);
  }
  assert.deepEqual(emailLinkFeedback({ code: "signup_disabled", message }, false), eligible);
  assert.match(emailLinkFeedback({ code: "signup_disabled", message }, true).message, /disabled/);
  assert.match(emailLinkFeedback({ code: "over_email_send_rate_limit", message }, false).message, /Too many/);
  assert.match(emailLinkFeedback({ name: "AuthRetryableFetchError", message }, false).message, /unreachable/);
  assert.doesNotMatch(emailLinkFeedback({ code: "unexpected_failure", message }, false).message, /synthetic-provider-detail/);
});

test("real SDK generates S256 PKCE, exchanges across page instances and signs out without persisting tokens", async (t) => {
  const persisted = memoryStorage();
  const authEvents = [];
  const access = token(claims());
  const elevated = token(claims({ aal: "aal2" }));
  let challenge;
  let flowId;
  let exchange;
  let logout = false;
  const fakeSession = (accessToken) => ({
    access_token: accessToken,
    refresh_token: "synthetic-refresh-token",
    token_type: "bearer",
    expires_in: 300,
    user: { id: "synthetic-user", app_metadata: {}, user_metadata: {}, aud: "authenticated" },
  });

  const fetcher = async (input, init) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : null;
    assert.equal(url.origin, config.url);
    assert.equal(init.method, "POST");
    if (url.pathname === "/auth/v1/otp") {
      assert.equal(body.create_user, false);
      assert.deepEqual(body.data, {});
      assert.equal(body.code_challenge_method, "s256");
      const callbackUrl = new URL(url.searchParams.get("redirect_to"));
      assert.equal(callbackUrl.origin + callbackUrl.pathname, app);
      assert.equal(callbackUrl.searchParams.get("auth_callback"), "1");
      flowId = callbackUrl.searchParams.get("sb_flow_id");
      assert.match(flowId, /^[a-f0-9]{32}$/);
      challenge = body.code_challenge;
      return Response.json({});
    }
    if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
      exchange = body;
      return Response.json(fakeSession(access));
    }
    if (url.pathname === "/auth/v1/factors/totp-synthetic/challenge") return Response.json({ id: "synthetic-challenge" });
    if (url.pathname === "/auth/v1/factors/totp-synthetic/verify") {
      assert.equal(body.code, "123456");
      assert.equal(body.challenge_id, "synthetic-challenge");
      return Response.json(fakeSession(elevated));
    }
    if (url.pathname === "/auth/v1/logout") {
      logout = true;
      assert.equal(url.searchParams.get("scope"), "local");
      return new Response(null, { status: 204 });
    }
    assert.fail("Unexpected offline SDK request " + url.pathname);
  };

  const first = makeAuthClient(config, () => persisted, fetcher);
  t.after(() => first.auth.dispose());
  assert.equal((await startEmailAuth(first.auth, "test@example.invalid", false, app)).error, null);
  assert.ok(challenge);
  assert.equal(persisted.entries.size, 1);

  const callback = makeAuthClient(config, () => persisted, fetcher);
  t.after(() => callback.auth.dispose());
  const subscription = callback.auth.onAuthStateChange((event) => authEvents.push(event)).data.subscription;
  t.after(() => subscription.unsubscribe());
  await finishEmailAuth(callback, { href: app + "?auth_callback=1&code=synthetic-code&sb_flow_id=" + flowId }, {
    replaceState(_, __, url) { assert.equal(url.href, app); },
  });
  assert.equal(exchange.auth_code, "synthetic-code");
  assert.equal(createHash("sha256").update(exchange.code_verifier).digest("base64url"), challenge);
  assert.equal(persisted.entries.size, 0);
  assert.equal((await callback.auth.getSession()).data.session.access_token, access);
  assert.equal((await first.auth.getSession()).data.session, null);

  assert.equal((await callback.auth.mfa.challengeAndVerify({ factorId: "totp-synthetic", code: "123456" })).error, null);
  assert.equal((await callback.auth.getSession()).data.session.access_token, elevated);
  assert.ok(authEvents.includes("MFA_CHALLENGE_VERIFIED"));
  assert.equal(persisted.entries.size, 0);

  assert.equal((await startEmailAuth(first.auth, "second@example.invalid", false, app)).error, null);
  assert.equal(persisted.entries.size, 1);
  assert.equal((await callback.auth.signOut({ scope: "local" })).error, null);
  assert.equal(persisted.entries.size, 1);
  assert.ok([...persisted.entries.keys()][0].endsWith(":" + flowId));
  assert.equal(logout, true);
  assert.equal((await callback.auth.getSession()).data.session, null);
  assert.ok(authEvents.includes("SIGNED_OUT"));
});

test("overlapping PKCE flows survive a separate failure and reject callbacks with no flow id", async (t) => {
  const shared = memoryStorage();
  const issued = new Map();
  const exchanges = [];
  const access = token(claims());
  const fetcher = async (input, init) => {
    const url = new URL(input);
    const body = JSON.parse(init.body);
    if (url.pathname.endsWith("/otp")) {
      const id = new URL(url.searchParams.get("redirect_to")).searchParams.get("sb_flow_id");
      issued.set(body.email, { id, challenge: body.code_challenge });
      return Response.json({});
    }
    assert.equal(url.pathname, "/auth/v1/token");
    const expected = issued.get(body.auth_code);
    assert.equal(createHash("sha256").update(body.code_verifier).digest("base64url"), expected.challenge);
    exchanges.push(body.auth_code);
    if (body.auth_code === "analyst-a@example.invalid") return Response.json({ message: "Expired code" }, { status: 400 });
    return Response.json({
      access_token: access, refresh_token: "synthetic-refresh", token_type: "bearer", expires_in: 300,
      user: { id: "synthetic-user", aud: "authenticated", app_metadata: {}, user_metadata: {} },
    });
  };
  function tab() {
    const client = makeAuthClient(config, () => shared, fetcher);
    t.after(() => client.auth.dispose());
    return client;
  }
  const first = "analyst-a@example.invalid";
  const second = "analyst-b@example.invalid";
  const started = await Promise.all([
    startEmailAuth(tab().auth, first, false, app),
    startEmailAuth(tab().auth, second, false, app),
  ]);
  assert.ok(started.every((result) => result.error === null));
  assert.notEqual(issued.get(first).id, issued.get(second).id);
  assert.equal(shared.length, 2);
  const history = { replaceState() {} };
  await assert.rejects(finishEmailAuth(tab(), { href: app + "?auth_callback=1&code=orphan" }, history), /Missing sign-in flow/);
  assert.equal(shared.length, 2);
  assert.deepEqual(exchanges, []);

  const callback = (email) => ({ href: app + "?auth_callback=1&code=" + encodeURIComponent(email) +
    "&sb_flow_id=" + issued.get(email).id });
  await assert.rejects(finishEmailAuth(tab(), callback(first), history), /Expired code/);
  assert.equal(shared.length, 1);
  assert.ok(shared.key(0).endsWith(":" + issued.get(second).id));
  const completed = tab();
  await finishEmailAuth(completed, callback(second), history);
  assert.equal((await completed.auth.getSession()).data.session.access_token, access);
  assert.deepEqual(exchanges, [first, second]);
  assert.equal(shared.length, 0);
});

test("registration requests account creation without carrying role metadata", async (t) => {
  const stored = memoryStorage();
  const runtime = makeAuthClient(config, () => stored, async (_, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.create_user, true);
    assert.deepEqual(body.data, {});
    return Response.json({ code: "signup_disabled", message: "Disabled in fixture" }, {
      status: 422, headers: { "x-supabase-api-version": "2024-01-01" },
    });
  });
  t.after(() => runtime.auth.dispose());
  const result = await startEmailAuth(runtime.auth, "test@example.invalid", true, app);
  assert.equal(result.error.code, "signup_disabled");
  assert.equal((await runtime.auth.getSession()).data.session, null);
});

test("presentation uses agni_permissions from the access token and enforces AAL2 visibility", () => {
  const access = sessionAccess({ access_token: token(claims()), user: { user_metadata: { agni_permissions: ["verification:read"] } } });
  const state = { phase: "signed-in", access };
  assert.equal(actionBlock(state, "verification:write"), "");
  assert.match(actionBlock(state, "verification:read"), /permission/);
  assert.match(actionBlock(state, "firms:sync", true), /two-step/);
  assert.equal(actionBlock({ ...state, access: { ...access, aal: "aal2" } }, "firms:sync", true), "");
  assert.match(actionBlock({ phase: "signed-out", access: null }, "firms:sync"), /Sign in/);
  assert.match(actionBlock({ phase: "expired", access: null }, "firms:sync"), /expired/);
  assert.match(actionBlock({ phase: "unavailable", access: null }, "firms:sync"), /unavailable/);
});

test("expired, anonymous and malformed sessions grant no UI access", () => {
  for (const access_token of [
    token(claims({ exp: 1 })), token(claims({ is_anonymous: true })),
    token(claims({ nbf: Math.floor(Date.now() / 1000) + 300 })), "not-a-session",
  ]) assert.equal(sessionAccess({ access_token }), null);
  assert.deepEqual(sessionAccess({ access_token: token(claims({ agni_permissions: "firms:sync" })) }).permissions, []);
});

const verificationPayload = { event_id: "EVT-001", label: "ACTIVE_FIRE", expected_revision: null };
const savedVerification = {
  event_id: "EVT-001", label: "ACTIVE_FIRE", ok: true, status: "VERIFIED", revision: "f".repeat(32),
  replaced_existing: false, dataset_count: 1, record: { event_id: "EVT-001" },
};

test("protected API helpers carry the access token for verification, details and manual sync", async () => {
  const recorded = [];
  const request = (path, options) => protectedApiRequest(path, {
    ...options,
    token: "synthetic-access-token",
    onUnauthorized: () => assert.fail("Unexpected 401"),
    fetcher: async (url, init) => {
      recorded.push([url, init]);
      if (url === "/verify-event") return Response.json(savedVerification);
      if (url === "/api/v1/hotspots/sync") return Response.json({ status: "success", inserted: 3 });
      return Response.json({
        event_id: "EVT-001", status: "VERIFIED", verified: true, label: "ACTIVE_FIRE",
        revision: savedVerification.revision, record: savedVerification.record, notes: "Saved notes",
      });
    },
  });
  const payload = verificationPayload;
  await submitVerification(request, payload);
  await getVerificationDetails(request, "EVT-001", "india");
  await triggerFIRMSSync(request, { days: 3 });
  assert.deepEqual(recorded.map(([url, init]) => [url, init.method]), [
    ["/verify-event", "POST"], ["/events/EVT-001/verification/details?mode=india", "GET"],
    ["/api/v1/hotspots/sync", "POST"],
  ]);
  for (const [, init] of recorded) {
    assert.equal(init.headers.Authorization, "Bearer synthetic-access-token");
    assert.equal(init.redirect, "error");
  }
  assert.deepEqual(JSON.parse(recorded[0][1].body), payload);
});

test("malformed JSON, null and wrong verification response shapes do not confirm a save", async () => {
  const cases = [
    new Response("<html>proxy response</html>", { status: 200 }),
    Response.json(null),
    Response.json({ unexpected: true }),
    Response.json({ ...savedVerification, revision: "none" }),
    Response.json({ ...savedVerification, event_id: "EVT-OTHER" }),
    Response.json({ ...savedVerification, replaced_existing: true }),
  ];
  for (const response of cases) {
    let attempts = 0;
    const request = (path, options) => protectedApiRequest(path, {
      ...options,
      token: "synthetic-token",
      fetcher: async () => { attempts++; return response; },
    });
    await assert.rejects(submitVerification(request, verificationPayload), /action could not be confirmed/);
    assert.equal(attempts, 1);
  }
});

test("a validated verification response supplies its revision and a conflict never retries", async () => {
  let calls = 0;
  const request = (path, options) => protectedApiRequest(path, {
    ...options,
    token: "synthetic-token",
    fetcher: async () => {
      calls++;
      return calls === 1 ? Response.json(savedVerification) : Response.json({
        detail: { code: "verification_conflict", reason: "stale", message: "Another analyst changed this decision." },
      }, { status: 409 });
    },
  });
  const saved = await submitVerification(request, verificationPayload);
  assert.equal(saved.revision, savedVerification.revision);
  await assert.rejects(submitVerification(request, { ...verificationPayload, expected_revision: saved.revision }),
    (error) => error instanceof VerificationConflict && error.message === "Another analyst changed this decision.");
  assert.equal(calls, 2);
});

test("manual sync requires recognized status and a nonnegative count", async () => {
  let calls = 0;
  for (const data of [{ status: "success" }, { status: "success", inserted: -1 }, { status: "partial_error", inserted: 2 }]) {
    const request = (path, options) => protectedApiRequest(path, {
      ...options,
      token: "synthetic-token",
      fetcher: async () => { calls++; return Response.json(data); },
    });
    if (data.inserted >= 0) assert.deepEqual(await triggerFIRMSSync(request), data);
    else await assert.rejects(triggerFIRMSSync(request), /action could not be confirmed/);
  }
  assert.equal(calls, 3);
});

test("an anonymous protected call does not reach fetch", async () => {
  await assert.rejects(protectedApiRequest("/verify-event", {
    payload: { event_id: "EVT-001" },
    fetcher: () => assert.fail("Missing credential must stop before fetch"),
  }), /Sign in/);
});

test("backend denial is respected and never replays a mutation", async () => {
  let invalidations = 0;
  let calls = 0;
  for (const [status, message] of [[401, /expired/], [403, /denied/], [503, /temporarily unavailable/], [409, /sync in progress/]]) {
    await assert.rejects(protectedApiRequest("/api/v1/hotspots/sync", {
      token: "synthetic-access-token", payload: { days: 3 },
      onUnauthorized: () => { invalidations += 1; },
      fetcher: async () => {
        calls += 1;
        return Response.json({ detail: "sync in progress" }, { status });
      },
    }), message);
  }
  assert.equal(invalidations, 1);
  assert.equal(calls, 4);
});

test("unfinished TOTP enrollment is recovered after re-login and can be cancelled and restarted", async () => {
  let enrolled = 0;
  let factors = [];
  const removed = [];
  function newSession() {
    return {
      listFactors: async () => ({ data: { all: factors }, error: null }),
      enroll: async () => {
        const factor = { id: "pending-" + ++enrolled, factor_type: "totp", status: "unverified" };
        factors = [...factors, factor];
        return { data: { ...factor, totp: { secret: "synthetic-setup-key" } }, error: null };
      },
      unenroll: async ({ factorId }) => {
        removed.push(factorId);
        factors = factors.filter((factor) => factor.id !== factorId);
        return { error: null };
      },
    };
  }
  const first = await prepareTotp(newSession());
  assert.deepEqual(first, { factors: [], factorId: "pending-1", pending: true, setupKey: "synthetic-setup-key" });
  const reopened = await prepareTotp(newSession());
  assert.deepEqual(reopened, { ...first, setupKey: "" });
  assert.equal(enrolled, 1);
  await cancelTotpEnrollment(newSession(), reopened.factorId);
  const restarted = await prepareTotp(newSession());
  assert.equal(restarted.factorId, "pending-2");
  assert.equal(restarted.pending, true);
  assert.deepEqual(removed, ["pending-1"]);
});

test("TOTP recovery keeps all verified factors, including an enrollment verified elsewhere", async () => {
  const verified = { id: "verified-totp", status: "verified", factor_type: "totp" };
  const upgraded = { id: "formerly-pending", status: "verified", factor_type: "totp" };
  const mfa = {
    listFactors: async () => ({ data: { all: [verified, upgraded] }, error: null }),
    enroll: () => assert.fail("An existing verified factor is available"),
    unenroll: () => assert.fail("A verified factor must never be removed by recovery"),
  };
  assert.deepEqual(await prepareTotp(mfa), {
    factors: [verified, upgraded], factorId: verified.id, pending: false, setupKey: "",
  });
  await assert.rejects(cancelTotpEnrollment(mfa, upgraded.id), /no longer an unfinished/);
});
