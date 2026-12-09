import { createContext, useContext, useEffect, useRef, useState } from "react";
import { protectedApiRequest } from "../api/protectedApi.js";
import { actionBlock, sessionAccess } from "./sessionPolicy.js";
import { finishEmailAuth, initializeAuth, startEmailAuth } from "./supabaseClient.js";

const runtime = initializeAuth();
const AuthContext = createContext(null);
// Remove Auth callback parameters before dashboard effects make requests.
const callback = typeof window === "undefined"
  ? Promise.resolve()
  : finishEmailAuth(runtime, window.location, window.history).catch(
    () => "The email link is invalid or expired. Request a new link in this browser."
  );

function stateFor(phase, access = null) {
  return { phase, access };
}

export function AuthProvider({ children }) {
  const [state, setState] = useState(() => stateFor(runtime ? "loading" : "unavailable"));
  const [authError, setAuthError] = useState("");
  const currentSession = useRef(null);
  const acceptingSession = useRef(true);

  function clearSession(phase) {
    acceptingSession.current = false;
    currentSession.current = null;
    runtime.storage.clearSession();
    setState(stateFor(phase));
  }

  useEffect(() => {
    let active = true;
    let subscription;
    callback.then((message) => {
      if (!active) return;
      if (message) setAuthError(message);
      if (!runtime) return;
      subscription = runtime.auth.onAuthStateChange((event, session) => {
        if (!active || !acceptingSession.current) return;
        const access = sessionAccess(session);
        if (access) {
          currentSession.current = session;
          setState(stateFor("signed-in", access));
        } else if (event === "INITIAL_SESSION" || event === "SIGNED_OUT" || session) {
          const expired = session || currentSession.current;
          currentSession.current = null;
          setState(stateFor(expired ? "expired" : "signed-out"));
        }
      }).data.subscription;
    });
    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!state.access) return;
    const access = state.access;
    const timeout = setTimeout(async () => {
      try {
        const { data, error } = await runtime.auth.getSession();
        if (!error && sessionAccess(data.session)) return;
      } catch {
        // A token past its expiry is unusable when refresh also fails.
      }
      if (currentSession.current?.access_token && sessionAccess(currentSession.current)) return;
      if (acceptingSession.current) clearSession("expired");
    }, Math.max(0, access.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [state.access]);

  async function getFreshToken() {
    const observed = currentSession.current;
    if (!observed) throw new Error("Sign in under Account to continue.");
    let data;
    let error;
    try {
      ({ data, error } = await runtime.auth.getSession());
    } catch {
      throw new Error("Unable to check your session. Try again.");
    }
    if (!acceptingSession.current || (!currentSession.current && !error)) {
      throw new Error("Your session ended. Sign in again.");
    }
    if (error?.name === "AuthRetryableFetchError") throw new Error("Unable to refresh your session. Try again.");
    if (error || !sessionAccess(data?.session)) {
      clearSession("expired");
      throw new Error("Your session expired. Sign in again.");
    }
    return data.session.access_token;
  }

  async function request(path, options) {
    const token = await getFreshToken();
    return protectedApiRequest(path, {
      ...options,
      token,
      onUnauthorized() {
        if (currentSession.current?.access_token === token) clearSession("expired");
      },
    });
  }

  async function sendEmailLink(email, registering) {
    setAuthError("");
    return startEmailAuth(runtime.auth, email, registering, window.location.href);
  }

  async function logout() {
    acceptingSession.current = false;
    currentSession.current = null;
    setAuthError("");
    setState(stateFor("signed-out"));
    try {
      const { error } = await runtime.auth.signOut({ scope: "local" });
      if (error) setAuthError("Signed out on this page. The server could not confirm sign-out.");
    } catch {
      setAuthError("Signed out on this page. The server could not confirm sign-out.");
    } finally {
      runtime.storage.clearSession();
    }
  }

  return (
    <AuthContext.Provider value={{
      state, authError, request, sendEmailLink, logout,
      mfa: runtime?.auth.mfa,
      block: (permission, requireAal2) => actionBlock(state, permission, requireAal2),
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
