import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { VitePWA } from "vite-plugin-pwa";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // Bake a sane fallback for VITE_APP_URL so a missing hosting env var can
  // never blank the production page. Real value still wins when set.
  const vercelUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const appUrlFallback =
    env.VITE_APP_URL ||
    process.env.VITE_APP_URL ||
    (vercelUrl ? `https://${vercelUrl}` : "https://protectorcare.com.au");

  return {
    server: {
      host: "::",
      port: 8080,
      hmr: {
        overlay: false,
      },
    },
    build: {
      target: "es2022",
      chunkSizeWarningLimit: 700,
      rollupOptions: {
        output: {
          // Split heavy vendor libraries out of the entry chunk so first paint
          // stays small and route-specific deps lazy-load with their features.
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;
            if (/[\\/]recharts[\\/]/.test(id)) return "vendor-charts";
            if (/[\\/]xlsx[\\/]/.test(id)) return "vendor-xlsx";
            if (/[\\/]pdfjs-dist[\\/]/.test(id)) return "vendor-pdf";
            if (/[\\/]mammoth[\\/]/.test(id)) return "vendor-docx";
            if (/[\\/]@supabase[\\/]/.test(id)) return "vendor-supabase";
            if (/[\\/]@sentry[\\/]/.test(id)) return "vendor-sentry";
            if (/[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
            if (/[\\/]@radix-ui[\\/]/.test(id)) return "vendor-radix";
            if (/[\\/]lucide-react[\\/]/.test(id)) return "vendor-icons";
            if (/[\\/]@tanstack[\\/]/.test(id)) return "vendor-query";
            if (/[\\/]date-fns[\\/]/.test(id)) return "vendor-datefns";
            if (/[\\/]tone[\\/]/.test(id)) return "vendor-audio";
            if (/[\\/]@dnd-kit[\\/]/.test(id)) return "vendor-dnd";
            if (/[\\/](react-markdown|remark|rehype|micromark|mdast|unist|hast|unified|vfile)[\\/]/.test(id)) return "vendor-markdown";
            if (/[\\/]embla-carousel[\\/]/.test(id)) return "vendor-carousel";
            if (/[\\/]dexie[\\/]/.test(id)) return "vendor-offline";
            if (/[\\/]papaparse[\\/]/.test(id)) return "vendor-csv";
            if (/[\\/](@hookform|react-hook-form)[\\/]/.test(id)) return "vendor-forms";
            return "vendor-misc";
          },
        },
      },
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
      // Ensures import.meta.env.VITE_APP_URL is always defined at build time.
      "import.meta.env.VITE_APP_URL": JSON.stringify(appUrlFallback),
    },
    plugins: [
      react(),
      mode === "development" && componentTagger(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["favicon.ico", "placeholder.svg", "robots.txt"],
        workbox: {
          globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
          navigateFallbackDenylist: [/^\/~oauth/],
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
          theme_color: "#1a8a7a",
          background_color: "#f8fafc",
          display: "standalone",
          orientation: "any",
          start_url: "/dashboard",
          scope: "/",
          icons: [
            { src: "/favicon.ico", sizes: "64x64", type: "image/x-icon" },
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
