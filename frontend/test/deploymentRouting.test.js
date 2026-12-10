import assert from "node:assert/strict";
import { test } from "node:test";

const production = "https://legendary-space-giggle-4q75r66vgxqw3jr4g-8001.app.github.dev";
const development = "https://agnivision-development-test.up.railway.app";
let imports = 0;

async function routing(environment, previewOrigin) {
  const previousEnvironment = process.env.VERCEL_ENV;
  const previousOrigin = process.env.AGNI_PREVIEW_API_ORIGIN;
  try {
    if (environment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = environment;
    if (previewOrigin === undefined) delete process.env.AGNI_PREVIEW_API_ORIGIN;
    else process.env.AGNI_PREVIEW_API_ORIGIN = previewOrigin;
    const { config } = await import(new URL(`../vercel.mjs?test=${++imports}`, import.meta.url));
    return config.rewrites;
  } finally {
    if (previousEnvironment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousEnvironment;
    if (previousOrigin === undefined) delete process.env.AGNI_PREVIEW_API_ORIGIN;
    else process.env.AGNI_PREVIEW_API_ORIGIN = previousOrigin;
  }
}

function checkRoutes(rewrites, origin) {
  const [fallback] = rewrites.slice(-1);
  assert.deepEqual(fallback, { source: "/(.*)", destination: "/index.html" });
  const routes = new Map(rewrites.slice(0, -1).map(({ source, destination }) => [source, destination]));
  for (const path of ["/api/:path+", "/verify-event", "/events/:path+", "/verified-events/:path+", "/weather"]) {
    assert.equal(routes.get(path), origin + path);
  }
  for (const [source, destination] of routes) assert.equal(destination, origin + source);
}

test("production is pinned to temporary Codespaces backend even with a preview origin present", async () => {
  checkRoutes(await routing("production", development), production);
});

test("preview routes reads and mutations only to its configured development Railway origin", async () => {
  checkRoutes(await routing("preview", development + "/"), development);
});

test("preview rejects missing, production and malformed upstreams", async () => {
  for (const value of [undefined, production, production + "/", production + ":443",
    "https://other.invalid", development + "/api", development + "?query=1"]) {
    await assert.rejects(routing("preview", value), /AGNI_PREVIEW_API_ORIGIN/);
  }
});

test("local Vercel development uses localhost and unknown environments fail closed", async () => {
  checkRoutes(await routing("development"), "http://127.0.0.1:8001");
  await assert.rejects(routing(undefined, development), /VERCEL_ENV/);
});
