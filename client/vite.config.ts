// Vite builds the four web apps (multi-page React) and, in development, forwards API calls to the server.
import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const page = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const API = process.env.MAIKI_API_URL || "http://localhost:4000";
// xfwd: tell the API the real caller's address (X-Forwarded-For), so the audit trail shows which machine acted.
const proxy = { "/v1": { target: API, xfwd: true } };

// Pretty URLs, same as the server in production: /tech -> tech.html, /guest -> guest.html, /tv -> tv.html
const prettyUrls: Connect.NextHandleFunction = (req, _res, next) => {
  const m = req.url && req.url.match(/^\/(tech|guest|tv)\/?(\?.*)?$/);
  if (m) req.url = `/${m[1]}.html${m[2] || ""}`;
  next();
};

export default defineConfig({
  appType: "mpa",
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "maiki-pretty-urls",
      configureServer: (server) => { server.middlewares.use(prettyUrls); },
      configurePreviewServer: (server) => { server.middlewares.use(prettyUrls); },
    },
  ],
  server: { port: 5173, strictPort: true, host: true, proxy },
  preview: { port: 4173, strictPort: true, proxy },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsInlineLimit: 0, // no data: URLs (fonts included), so the strict content-security policy holds
    rollupOptions: { input: { index: page("./index.html"), tech: page("./tech.html"), guest: page("./guest.html"), tv: page("./tv.html") } },
  },
});
