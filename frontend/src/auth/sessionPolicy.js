import { readJwtClaims } from "./publicConfig.js";

export function sessionAccess(session, now = Date.now()) {
  const claims = readJwtClaims(session?.access_token);
  if (!claims || claims.role !== "authenticated" || (claims.is_anonymous ?? false) !== false ||
      typeof claims.sub !== "string" || !claims.sub.trim() ||
      !Number.isInteger(claims.exp) || claims.exp * 1000 <= now ||
      (claims.nbf !== undefined && (!Number.isInteger(claims.nbf) || claims.nbf * 1000 > now))) {
    return null;
  }
  const permissions = claims.agni_permissions;
  return {
    subject: claims.sub,
    expiresAt: claims.exp * 1000,
    aal: claims.aal,
    permissions: Array.isArray(permissions) && permissions.every((permission) =>
      typeof permission === "string" && permission.length > 0) ? permissions : [],
  };
}

export function actionBlock(state, permission, requireAal2 = false) {
  if (state.phase === "loading") return "Checking sign-in…";
  if (state.phase === "unavailable") return "Account sign-in is unavailable.";
  if (state.phase === "expired") return "Your session expired. Sign in again under Account.";
  if (!state.access) return "Sign in under Account to continue.";
  if (!state.access.permissions.includes(permission)) return "Your account does not have permission for this action.";
  if (requireAal2 && state.access.aal !== "aal2") return "Complete two-step verification under Account.";
  return "";
}

export function emailLinkFeedback(error, registering) {
  const code = error?.code;
  if (!error || ["user_not_found", "user_already_exists", "email_exists"].includes(code) ||
      (code === "signup_disabled" && !registering)) {
    return { message: "If this address is eligible, you'll receive a link. Open it in this browser within 15 minutes." };
  }
  if (code === "signup_disabled") {
    return { error: true, message: "Registration is disabled. Contact your administrator." };
  }
  if (error.status === 429 || ["over_email_send_rate_limit", "over_request_rate_limit"].includes(code)) {
    return { error: true, message: "Too many email link requests. Wait a few minutes before trying again." };
  }
  if (error.name === "AuthRetryableFetchError") {
    return { error: true, message: "The sign-in service is temporarily unreachable. Check your connection and try again." };
  }
  return { error: true, message: "Could not send the email link. Check the address and try again shortly." };
}

const PKCE_TTL = 15 * 60 * 1000;
const flowIdPattern = /^[a-zA-Z0-9_-]{8,64}$/;
const flowSlot = /^-flow-([a-zA-Z0-9_-]{8,64})-code-verifier$/;

export function createPkceStorage(storageKey, browserKey, browserStorage, now = Date.now) {
  const memory = new Map();
  const prefix = browserKey + ":";

  function storedFlow(key) {
    return key.startsWith(storageKey) ? flowSlot.exec(key.slice(storageKey.length))?.[1] : undefined;
  }

  function readVerifier(storage, name) {
    const raw = storage.getItem(name);
    if (!raw) return null;
    try {
      const entry = JSON.parse(raw);
      if (typeof entry?.value === "string" && entry.expiresAt > now()) return entry.value;
    } catch {
      // An invalid entry cannot be used for code exchange.
    }
    storage.removeItem(name);
    return null;
  }

  return {
    getItem(key) {
      const flowId = storedFlow(key);
      return flowId ? readVerifier(browserStorage(), prefix + flowId) : memory.get(key) ?? null;
    },
    setItem(key, value) {
      const flowId = storedFlow(key);
      if (!flowId) {
        // Session, SDK flow index, and SDK compatibility verifier stay page-local.
        memory.set(key, value);
        return;
      }
      const storage = browserStorage();
      for (let i = storage.length - 1; i >= 0; i--) {
        const name = storage.key(i);
        if (name?.startsWith(prefix)) readVerifier(storage, name);
      }
      storage.setItem(prefix + flowId, JSON.stringify({ value, expiresAt: now() + PKCE_TTL }));
    },
    removeItem(key) {
      const flowId = storedFlow(key);
      if (flowId) browserStorage().removeItem(prefix + flowId);
      else memory.delete(key);
    },
    discardVerifier(flowId) {
      if (flowIdPattern.test(flowId ?? "")) browserStorage().removeItem(prefix + flowId);
    },
    clearSession() {
      memory.clear();
    },
  };
}

export function takeAuthCallback(location, history) {
  const url = new URL(location.href);
  if (url.searchParams.get("auth_callback") !== "1") return null;
  const codes = url.searchParams.getAll("code");
  const flowIds = url.searchParams.getAll("sb_flow_id");
  const fragment = new URLSearchParams(url.hash.slice(1));
  const errors = ["error", "error_code", "error_description"];
  const callback = {
    code: codes.length === 1 ? codes[0] : null,
    flowId: flowIds.length === 1 && flowIdPattern.test(flowIds[0]) ? flowIds[0] : null,
    failed: codes.length > 1 || flowIds.length > 1 || errors.some((name) => url.searchParams.has(name) || fragment.has(name)),
  };
  for (const key of ["auth_callback", "sb_flow_id", "code", ...errors]) url.searchParams.delete(key);
  url.hash = "";
  history.replaceState(history.state, "", url);
  return callback;
}

export function authCallbackUrl(href) {
  const url = new URL(href);
  url.search = "?auth_callback=1";
  url.hash = "";
  return url.href;
}
