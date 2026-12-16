import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";
import { readFileSync } from "node:fs";
import { PROMOTER_HASH_PLACEHOLDER, promoterVersionPlugin } from "./scripts/promoter-version.mjs";

// Hora da build gravada no app (o prebuild gera public/version.json antes).
// O aviso de atualização compara com o version.json publicado no servidor.
const buildTime = (() => {
  try {
    return JSON.parse(readFileSync(path.resolve(__dirname, "public/version.json"), "utf8")).buildTime || new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
})();

export default defineConfig(() => ({
  define: {
    __APP_BUILD_TIME__: JSON.stringify(buildTime),
    __PROMOTER_APP_HASH__: JSON.stringify(PROMOTER_HASH_PLACEHOLDER),
  },
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    promoterVersionPlugin(__dirname),
    VitePWA({
      registerType: "prompt",
      includeAssets: ["favicon.ico", "apple-touch-icon.png", "masked-icon.svg"],
      workbox: {
        globPatterns: ["**/*.{js,css,html,ico,png,svg,webp,woff2}"],
        globIgnores: ["face-models/**"],
        navigateFallbackDenylist: [/^\/api\//, /^\/uploads\//],
        runtimeCaching: [
          {
            // Reconhecimento facial precisa funcionar sem internet.
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/npm\/@vladmandic\/face-api\/model\//,
            handler: "CacheFirst",
            options: { cacheName: "face-models", cacheableResponse: { statuses: [200] } },
          },
        ],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10 MB
      },
      manifest: {
        name: "Promotor Ayratech",
        short_name: "Promotor Ayratech",
        description: "Plataforma de Gestão e Merchandising",
        theme_color: "#000000",
        background_color: "#000000",
        display: "standalone",
        icons: [
          {
            src: "/icons/pwa-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icons/pwa-512.png",
            sizes: "512x512",
            type: "image/png",
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));