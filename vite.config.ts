import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const vercelUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const appUrlFallback =
    env.VITE_APP_URL ||
    process.env.VITE_APP_URL ||
    (vercelUrl ? `https://${vercelUrl}` : "https://prtcas.com.au");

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
    },
    optimizeDeps: {
      esbuildOptions: {
        target: "es2022",
      },
    },
    define: {
      "import.meta.env.VITE_APP_URL": JSON.stringify(appUrlFallback),
    },
    plugins: [
      react(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["favicon.png", "placeholder.svg", "robots.txt"],
        workbox: {
          globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
          // With the Rust API served on this same origin (backend/README.md), a tab opened at one of its addresses
          // (a link to a stored file, made by storage or by a function) must reach the API: the navigation
          // fallback would otherwise answer it with the app's index.html.
          navigateFallbackDenylist: [/^\/~oauth/, /^\/(auth|rest|functions|storage)\/v1\//],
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
            { src: "/icon-192x192.png", sizes: "192x192", type: "image/png" },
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