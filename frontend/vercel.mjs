const productionOrigin = "https://legendary-space-giggle-4q75r66vgxqw3jr4g-8001.app.github.dev";
const apiPaths = [
  "/api/:path+",
  "/events/:path+", "/events",
  "/fires/:path+", "/fires",
  "/ml/:path+", "/ml",
  "/historical-baseline/:path+", "/historical-baseline",
  "/verified-events/:path+", "/verified-events", "/verify-event",
  "/assets", "/geo-validate", "/weather",
];

function backendOrigin(env) {
  if (env.VERCEL_ENV === "production") return productionOrigin;
  if (env.VERCEL_ENV === "development") return "http://127.0.0.1:8001";
  if (env.VERCEL_ENV !== "preview") {
    throw new Error("Vercel routing requires the system VERCEL_ENV variable.");
  }

  const value = env.AGNI_PREVIEW_API_ORIGIN?.trim();
  const url = URL.parse(value ?? "");
  if (!url || (value !== url.origin && value !== url.origin + "/") ||
      !/^https:\/\/[a-z0-9-]+\.up\.railway\.app$/.test(url.origin) || url.origin === productionOrigin) {
    throw new Error("Set AGNI_PREVIEW_API_ORIGIN to the development Railway HTTPS origin in Preview.");
  }
  return url.origin;
}

const origin = backendOrigin(process.env);
export const config = {
  rewrites: [
    ...apiPaths.map((source) => ({ source, destination: origin + source })),
    { source: "/(.*)", destination: "/index.html" },
  ],
};
