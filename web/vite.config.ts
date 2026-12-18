import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

// The app's version, from package.json: import.meta.env.VITE_APP_VERSION in
// the code and %VITE_APP_VERSION% in the HTML pages.
process.env.VITE_APP_VERSION = pkg.version;

// BASE_PATH lets the site live under a sub-path, e.g. /HS-realkatalog/ on GitHub Pages.
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  build: {
    target: "es2022",
    // two pages: the app, and the changelog for users ("Vad är nytt?")
    rollupOptions: { input: { main: "index.html", andringar: "andringar.html" } },
  },
  plugins: [tailwindcss()],
});
