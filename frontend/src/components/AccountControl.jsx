import { useState } from "react";
import { useAuth } from "../auth/AuthProvider.jsx";
import { emailLinkFeedback } from "../auth/sessionPolicy.js";
import { cancelTotpEnrollment, prepareTotp } from "../auth/totpEnrollment.js";
import "./AccountControl.css";

function TwoStep({ mfa }) {
  const [factors, setFactors] = useState([]);
  const [factorId, setFactorId] = useState("");
  const [setupKey, setSetupKey] = useState("");
  const [pending, setPending] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function prepare() {
    setBusy(true);
    setError("");
    try {
      const next = await prepareTotp(mfa);
      setFactors(next.factors);
      setFactorId(next.factorId);
      setSetupKey(next.setupKey);
      setPending(next.pending);
    } catch {
      setError("Could not prepare two-step verification. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelEnrollment() {
    if (!pending || busy) return;
    setBusy(true);
    setError("");
    try {
      await cancelTotpEnrollment(mfa, factorId);
      setFactorId("");
      setSetupKey("");
      setCode("");
      setPending(false);
    } catch {
      setError("Could not cancel the unfinished setup. Only unverified TOTP factors can be removed here.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { error: verifyError } = await mfa.challengeAndVerify({ factorId, code });
      if (verifyError) throw verifyError;
      setSetupKey("");
    } catch {
      setError("The authenticator code could not be verified. Check the code and try again.");
    } finally {
      setCode("");
      setBusy(false);
    }
  }

  return (
    <div className="account-two-step">
      {factorId ? (
        <form onSubmit={verify}>
          {setupKey && <p>Add this time-based setup key to your authenticator app <code>{setupKey}</code></p>}
          {pending && !setupKey && <p>An earlier setup is unfinished. Enter its code or cancel it to start again.</p>}
          {factors.length > 1 && (
            <label>Authenticator
              <select value={factorId} onChange={(event) => setFactorId(event.target.value)}>
                {factors.map((factor, index) => (
                  <option value={factor.id} key={factor.id}>{factor.friendly_name || "Authenticator " + (index + 1)}</option>
                ))}
              </select>
            </label>
          )}
          <label>Authenticator code
            <input value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric"
              pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required />
          </label>
          <button type="submit" disabled={busy}>Verify code</button>
          {pending && (
            <button type="button" disabled={busy} onClick={cancelEnrollment}>Cancel unfinished setup</button>
          )}
        </form>
      ) : (
        <button type="button" disabled={busy} onClick={prepare}>Set up or verify two-step sign-in</button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function EmailAccount({ sendEmailLink }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  async function submit(event) {
    event.preventDefault();
    const registering = event.nativeEvent.submitter?.value === "register";
    setBusy(true);
    setFeedback(null);
    try {
      const { error } = await sendEmailLink(email, registering);
      setFeedback(emailLinkFeedback(error, registering));
    } catch (error) {
      setFeedback({ error: true, message: error?.message === "Email sign-in requires HTTPS or localhost."
        ? "Email sign-in requires HTTPS or localhost." : "Could not start sign-in. Check browser storage and try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label>Email
        <input type="email" value={email} onChange={(event) => setEmail(event.target.value)}
          autoComplete="email" required />
      </label>
      <div className="account-actions">
        <button type="submit" value="sign-in" disabled={busy}>Send sign-in link</button>
        <button type="submit" value="register" disabled={busy}>Register</button>
      </div>
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.message}</p>}
    </form>
  );
}

export default function AccountControl() {
  const { state, authError, sendEmailLink, logout, mfa } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const { access, phase } = state;
  const operator = access?.permissions.some((permission) => ["firms:sync", "maintenance:backfill"].includes(permission));

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <details className="account-control" open={authError ? true : undefined}>
      <summary>{access ? "Account · Signed in" : phase === "expired" ? "Account · Session expired" : "Account"}</summary>
      <div className="account-content">
        {authError && <p role="alert">{authError}</p>}
        {phase === "loading" && <p role="status">Checking sign-in…</p>}
        {phase === "unavailable" && <p>Account sign-in is unavailable. Public browsing is open.</p>}
        {signingOut && <p role="status">Signing out…</p>}
        {!signingOut && (phase === "signed-out" || phase === "expired") && (
          <>
            <p>{phase === "expired" ? "Your session expired. Request a new sign-in link." : "Signed out. Public browsing is open."}</p>
            <EmailAccount sendEmailLink={sendEmailLink} />
          </>
        )}
        {access && (
          <>
            <p>{access.permissions.length ? "Signed in." : "Signed in. Ask your administrator for analyst or operator access."}</p>
            {operator && (access.aal === "aal2"
              ? <p role="status">Two-step sign-in verified.</p>
              : <TwoStep key={access.subject} mfa={mfa} />)}
            <button type="button" onClick={handleLogout}>Sign out</button>
          </>
        )}
      </div>
    </details>
  );
}
