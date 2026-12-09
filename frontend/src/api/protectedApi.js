function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRevision(value) {
  return typeof value === "string" && /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/.test(value);
}

export class VerificationConflict extends Error {}

export async function protectedApiRequest(path, { token, payload, signal, validate, onUnauthorized, fetcher = fetch }) {
  if (!/^\/(?![\/\\])/.test(path)) throw new Error("Invalid API path.");
  if (!token) throw new Error("Sign in under Account to continue.");
  let response;
  try {
    response = await fetcher((import.meta.env?.VITE_API_BASE || "") + path, {
      method: payload === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + token,
        ...(payload !== undefined && { "Content-Type": "application/json" }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Could not reach the API. Try again.");
  }
  if (response.status === 401) {
    onUnauthorized?.();
    throw new Error("Your session expired or is no longer valid. Sign in again.");
  }
  if (response.status === 403) throw new Error("The server denied this action. Check your permissions and sign-in level.");
  if (response.status === 503) throw new Error("The service is temporarily unavailable. Try again later.");
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 409 && data?.detail?.code === "verification_conflict") {
      const message = data.detail.message;
      throw new VerificationConflict(typeof message === "string" && message.trim()
        ? message : "Another analyst changed this decision. Reload the saved decision.");
    }
    const detail = data?.detail?.message ?? data?.detail;
    throw new Error(typeof detail === "string" ? detail : "Request failed (HTTP " + response.status + ").");
  }
  if (!isObject(data) || (payload !== undefined && !validate) || (validate && !validate(data))) {
    throw new Error("The API returned an unexpected response. The action could not be confirmed.");
  }
  return data;
}

export function submitVerification(request, payload) {
  return request("/verify-event", {
    payload,
    validate: (data) => data.ok === true && data.status === "VERIFIED" &&
      data.event_id === payload.event_id.trim().toUpperCase() && data.label === payload.label &&
      data.replaced_existing === (payload.expected_revision !== null) &&
      isRevision(data.revision) && data.revision !== payload.expected_revision &&
      Number.isSafeInteger(data.dataset_count) && data.dataset_count > 0 && isObject(data.record),
  });
}

export function getVerificationDetails(request, eventId, mode, signal) {
  return request("/events/" + encodeURIComponent(eventId) + "/verification/details?mode=" + encodeURIComponent(mode), {
    signal,
    validate: (data) => data.event_id === eventId.trim().toUpperCase() && typeof data.notes === "string" &&
      (data.verified === true
        ? data.status === "VERIFIED" && typeof data.label === "string" && isRevision(data.revision) && isObject(data.record)
        : data.verified === false && data.status === "UNVERIFIED" && data.revision === null && data.record === null),
  });
}
