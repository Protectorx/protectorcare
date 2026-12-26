import { defineConfig, loadEnv, transformWithEsbuild, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";
import { resolveAppUrl } from "./scripts/app-url.mjs";
import { NAVIGATION_FALLBACK_DENYLIST } from "./scripts/service-worker-paths.mjs";

/**
 * Script files Vite copies into the build without bundling them (the pdf.js worker, imported with `?url`) keep their
 * own console calls and a `sourceMappingURL` comment pointing at a map that is not shipped. A production build drops
 * both from them too, as esbuild's `drop` does for the bundled code. (Board task SEC3; scripts/check-bundle.mjs checks.)
 */
function stripCopiedScriptDebug(): Plugin {
  return {
    name: "strip-copied-script-debug",
    apply: "build",
    async generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== "asset" || !/\.m?js$/.test(file.fileName)) continue;
        const code = typeof file.source === "string" ? file.source : new TextDecoder().decode(file.source);
        const out = await transformWithEsbuild(code, file.fileName, {
          loader: "js", target: "esnext", drop: ["console", "debugger"], sourcemap: false, legalComments: "inline",
        });
        file.source = out.code.replace(/^[ \t]*\/\/[#@][ \t]*sourceMappingURL=.*$/gm, "");
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // The app's own address, for auth and calendar links. No built-in fallback: a build without it fails
  // (scripts/app-url.mjs, board task CFG1). loadEnv with no prefix also holds process.env, which wins over .env files.
  // VERCEL_PROJECT_PRODUCTION_URL is Vercel's own setting, so it is read from the process alone.
  const appUrl = resolveAppUrl(
    { VITE_APP_URL: env.VITE_APP_URL, VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL },
    { mode, command },
  );

  return {
    server: {
      // With the API proxied (below) the dev server stays on this machine: the proxy would otherwise put the
      // loopback-only API on the local network.
      host: env.API_PROXY_TARGET ? "localhost" : "::",
      port: 8080,
      hmr: {
        overlay: false,
      },
      // Local development against the Rust backend (backend/README.md): with API_PROXY_TARGET set, the API is
      // served from this same origin, as it will be in production, so the page's content security policy
      // ('self') and the browser's same-origin rules need no exceptions.
      proxy: env.API_PROXY_TARGET
        ? Object.fromEntries(
            ["/auth/v1", "/rest/v1", "/functions/v1", "/storage/v1", "/v1"].map((path) => [path, { target: env.API_PROXY_TARGET, changeOrigin: false }]),
          )
        : undefined,
    },
    build: {
      target: "es2022",
      chunkSizeWarningLimit: 700,
      // No source maps in a production build: they would publish the original source (comments included) next
      // to the minified bundle. scripts/check-bundle.mjs fails the build if a .map file or a sourceMappingURL
      // appears in dist (board task SEC3).
      sourcemap: false,
      // NOTE: manualChunks intentionally removed. Aggressive vendor splitting
      // created cross-chunk evaluation races where libraries reading React
      // internals at module top level (forwardRef, createContext) crashed when
      // their chunk evaluated before vendor-react. Affected libs included
      // Radix UI, the markdown processor pipeline, and the catch-all
      // vendor-misc chunk. Ship one vendor bundle for now (larger first paint,
      // but reliable). Revisit chunk splitting with proper dependency analysis.
    },
    esbuild: {
      target: "es2022",
      // A build drops every console call and debugger statement (ours and the libraries'): nothing is printed in
      // the browser console in production, so no log can show a client's or worker's details there. Errors still
      // reach Sentry through src/lib/error-logger.ts. The dev server keeps them. (Board task SEC3.)
      ...(command === "build" && mode === "production" ? { drop: ["console", "debugger"] as ("console" | "debugger")[] } : {}),
    },
    optimizeDeps: {
      esbuildOptions: {
        target: "es2022",
      },
    },
    // Left out when the dev server or a development build has none: the app then uses the page's own origin
    // (src/lib/auth-config.ts).
    define: appUrl ? { "import.meta.env.VITE_APP_URL": JSON.stringify(appUrl) } : {},
    plugins: [
      react(),
      mode === "production" && stripCopiedScriptDebug(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["favicon.png", "placeholder.svg", "robots.txt"],
        workbox: {
          globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
          // With the Rust API served on this same origin (backend/README.md), a tab opened at one of its addresses
          // (a link to a stored file, made by storage or by a function) must reach the API: the navigation
          // fallback would otherwise answer it with the app's index.html.
          // A calendar feed link (/calendar/<token>.ics, rewritten to the feed function in vercel.json) must reach the
          // feed, not the app, when opened in a browser that has the app installed (P11B).
          // The shared list also covers Rust /v1/* and /health and is checked in the generated production worker.
          navigateFallbackDenylist: NAVIGATION_FALLBACK_DENYLIST,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: "CacheFirst",
              options: {
                cacheName: "google-fonts-cache",
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
              },
            },
          ],
        },
        manifest: {
          name: "ProtectorCare — Care Operations Platform",
          short_name: "ProtectorCare",
          description: "NDIS & aged care operations platform",
          theme_color: "#f3f2f2",
          background_color: "#f3f2f2",
          display: "standalone",
          orientation: "any",
          start_url: "/dashboard",
          scope: "/",
          icons: [
            { src: "/icon-192x192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
            { src: "/icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
          ],
        },
      }),
    ].filter(Boolean),
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
  };
});
