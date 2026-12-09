export function readJwtClaims(value) {
  try {
    const [header, payload, signature, extra] = value.split(".");
    if (!header || !payload || !signature || extra !== undefined) return null;
    const bytes = Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export function isPublishableKey(value) {
  return /^sb_publishable_[\w-]+$/.test(value);
}

export function isAnonKey(value) {
  return readJwtClaims(value)?.role === "anon";
}

export function publicAuthConfig(env) {
  const url = env.VITE_SUPABASE_URL?.trim();
  const publishable = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || "";
  const anon = env.VITE_SUPABASE_ANON_KEY?.trim() || "";
  if (!url && !publishable && !anon) return null;

  for (const [name, value, accepts] of [
    ["VITE_SUPABASE_PUBLISHABLE_KEY", publishable, isPublishableKey],
    ["VITE_SUPABASE_ANON_KEY", anon, isAnonKey],
  ]) {
    if (value && !accepts(value)) throw new Error(name + " must contain the corresponding public Supabase key.");
  }

  let project;
  try {
    project = new URL(url);
  } catch {
    throw new Error("VITE_SUPABASE_URL must be a Supabase project origin.");
  }
  const localHttp = project.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(project.hostname);
  if ((!localHttp && project.protocol !== "https:") || project.username || project.password ||
      project.pathname !== "/" || project.search || project.hash || !(publishable || anon)) {
    throw new Error("Set a Supabase project origin and a public Supabase key.");
  }
  return { url: project.origin, key: publishable || anon };
}
