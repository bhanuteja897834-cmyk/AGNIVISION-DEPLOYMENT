import { createClient } from "@supabase/supabase-js";
import { publicAuthConfig } from "./publicConfig.js";
import { authCallbackUrl, createPkceStorage, takeAuthCallback } from "./sessionPolicy.js";

export function makeAuthClient(config, browserStorage, fetcher) {
  // A per-page SDK key keeps its BroadcastChannel separate from other tabs.
  // Each explicit flow shares only its own verifier with the callback page.
  const storageKey = "agnivision-" + crypto.randomUUID();
  const browserKey = "agnivision-pkce:" + config.url;
  const storage = createPkceStorage(storageKey, browserKey, browserStorage);
  const client = createClient(config.url, config.key, {
    auth: {
      flowType: "pkce",
      storage,
      storageKey,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      experimental: { appendPkceFlowIdToRedirects: true },
    },
    ...(fetcher && { global: { fetch: fetcher } }),
  });
  return { auth: client.auth, storage };
}

export function startEmailAuth(auth, email, registering, href) {
  if (!globalThis.crypto?.subtle) throw new Error("Email sign-in requires HTTPS or localhost.");
  return auth.signInWithOtp({
    email: email.trim(),
    options: { shouldCreateUser: registering, emailRedirectTo: authCallbackUrl(href) },
  });
}

export async function finishEmailAuth(runtime, location, history) {
  const callback = takeAuthCallback(location, history);
  if (!callback) return;
  if (!runtime || !callback.flowId) throw new Error("Missing sign-in flow. Request a new link.");
  if (callback.failed || !callback.code) {
    runtime.storage.discardVerifier(callback.flowId);
    throw new Error("Invalid sign-in callback");
  }
  const { error } = await runtime.auth.exchangeCodeForSession(callback.code, { flowId: callback.flowId });
  if (error) throw error;
}

export function initializeAuth() {
  try {
    const config = publicAuthConfig({
      VITE_SUPABASE_URL: import.meta.env?.VITE_SUPABASE_URL,
      VITE_SUPABASE_ANON_KEY: import.meta.env?.VITE_SUPABASE_ANON_KEY,
      VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
    return config ? makeAuthClient(config, () => window.localStorage) : null;
  } catch {
    return null;
  }
}
