import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// BASE_PATH lets the site live under a sub-path, e.g. /HS-realkatalog/ on GitHub Pages.
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  build: { target: "es2022" },
  plugins: [tailwindcss()],
});
