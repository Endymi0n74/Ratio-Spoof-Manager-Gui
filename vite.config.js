import { defineConfig } from "vite";

// Vitest est execute dans un DOM simule (jsdom) : le frontend est du JS de
// navigateur et n'a aucun sens sous Node. Le test lance `new App()` comme le
// ferait le chargement de page, puis verifie que le DOM a ete rempli.
//
// `url` est indispensable : avec l'URL par defaut (`about:blank`), jsdom
// n'expose pas de `localStorage` (pas d'origine). Or l'application s'en sert
// pour les presets personnalises, le theme et la restauration des sessions —
// les chemins `localStorage` seraient donc tous en `try/catch` et le test ne
// testerait pas le vrai comportement.
//
// `setupFiles` installe un `localStorage` de repli : sous Node >= 22, le
// `localStorage` global experimental ecrase celui de jsdom et laisse
// `window.localStorage` a `undefined` (voir le fichier pour le detail).
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Sous Windows, cargo reecrit ses binaires dans `src-tauri/target` et les
      // caches locaux (`.tmp`, `.npm-cache`, `.appdata`, `.cache`) tournent
      // pendant `tauri dev` ; le watcher de Vite tombe alors sur un EBUSY
      // (`watch ... build_script_build.exe` ou un `lnk{...}.tmp`) et tue le
      // serveur de dev, donc Tauri. Ce sont des artefacts, pas du frontend.
      ignored: [
        "**/src-tauri/**",
        "**/.tmp/**",
        "**/.npm-cache/**",
        "**/.appdata/**",
        "**/.cache/**",
      ],
    },
  },
  build: {
    // Exigé par tauri.conf.json (`frontendDist: ../dist`) et par
    // `tauri::generate_context!` : sans `dist/`, le crate ne compile pas.
    // Ne pas monter à Vite 6 sans Vitest 3 (ERESOLVE, cf. memory.md).
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    environment: "jsdom",
    environmentOptions: {
      jsdom: { url: "http://localhost:1420/" },
    },
    setupFiles: ["./src/test-setup.js"],
    // `scripts/` : les scripts de build (sync-lock, etc.) se testent en lancant
    // un vrai processus Node, pas dans le DOM simule — voir
    // `scripts/sync-lock.test.js`, qui declare `@vitest-environment node`.
    include: ["src/**/*.test.js", "scripts/**/*.test.js"],
    // Le rapport doit rester lisible dans les logs de la CI.
    reporter: "verbose",
  },
});
