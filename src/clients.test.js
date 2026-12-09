// Alignement des codes clients, sur trois plans :
//   1. le module `src/clients.js` est la seule source (pas de doublon) ;
//   2. les **deux** menus rendus (formulaire + « Client par défaut ») proposent
//      exactement ces codes ;
//   3. ces codes sont ceux que le sidecar **réellement épinglé** embarque,
//      vérifié en exécutant son bloc d'usage (`-h`).
//
// Le point 3 est le seul qui attrape le cas qui a réellement cassé une session :
// une option proposée par l'interface alors que le binaire épinglé ne connaît
// pas `static/<code>.json` et s'arrête au démarrage. Le sidecar est installé par
// `node scripts/fetch-engine.mjs`, que les deux workflows lancent avant
// `npm test` ; sans binaire en local, ce test est ignoré (et le signale).

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SUPPORTED_CLIENTS, CUSTOM_CLIENT_ID, DEFAULT_CLIENT_ID, clientOptionsHtml, resolveClientId } from "./clients.js";
import { invoke } from "@tauri-apps/api/core";

// Vitest est transforme par Vite : `import.meta.url` y vaut une URL http, pas
// un chemin de fichier. Le runner demarre a la racine du projet.
const ROOT = process.cwd();

// Mêmes doubles Tauri que `app.test.js` : instancier `App` déclenche des IPC.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd) => {
    switch (cmd) {
      case "get_settings":
        return { success: true, data: { default_client: "qbit-4.0.3", default_port: 8999, polling_interval_sec: 2, ratio_target: 2.0, auto_restart: true, theme: "dark" } };
      case "get_presets":
        return { success: true, data: [] };
      case "get_sessions":
        return { success: true, data: [] };
      default:
        return { success: true, data: null };
    }
  }),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => "granted"),
  sendNotification: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

const { App } = await import("./app.js");

/** Cible Rust de la machine courante, comme dans `scripts/fetch-engine.mjs`. */
const TRIPLES = {
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
};

/** Chemin du sidecar épinglé installé, ou `null` s'il est absent. */
function pinnedSidecarPath() {
  const triple = TRIPLES[`${process.platform}-${process.arch}`];
  if (!triple) return null;
  const lock = JSON.parse(readFileSync(join(ROOT, "engine.lock.json"), "utf8"));
  const entry = lock.assets?.[triple];
  if (!entry?.name) return null;
  const path = join(ROOT, "src-tauri", "binaries", entry.name);
  return existsSync(path) ? path : null;
}

/**
 * Codes clients annoncés par le binaire (`[CLIENT_CODE] options: a, b, c`).
 * `-h` sort parfois en code non nul : on lit stdout et stderr dans les deux cas.
 */
function engineClientCodes(binaryPath) {
  let output = "";
  try {
    output = execFileSync(binaryPath, ["-h"], { encoding: "utf8", timeout: 15_000 });
  } catch (e) {
    output = `${e?.stdout ?? ""}${e?.stderr ?? ""}`;
  }

  const line = output.split(/\r?\n/).find((l) => l.includes("[CLIENT_CODE] options:"));
  if (!line) {
    throw new Error(
      `Le bloc d'usage de ${binaryPath} ne liste pas [CLIENT_CODE] ; sortie :\n${output.slice(0, 500)}`,
    );
  }
  return line
    .slice(line.indexOf("[CLIENT_CODE] options:") + "[CLIENT_CODE] options:".length)
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean);
}

describe("codes clients : source unique", () => {
  it("n'a ni doublon ni code vide", () => {
    const ids = SUPPORTED_CLIENTS.map((c) => c.id);
    expect(new Set(ids).size, "identifiants en double").toBe(ids.length);
    expect(ids).not.toContain(CUSTOM_CLIENT_ID);
    for (const client of SUPPORTED_CLIENTS) {
      expect(client.id, "code client vide").toMatch(/^[A-Za-z0-9._-]+$/);
      expect(client.name.trim().length, "libellé vide").toBeGreaterThan(0);
    }
  });

  it("génère les options dans l'ordre de la liste", () => {
    const html = clientOptionsHtml();
    const ids = [...html.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(SUPPORTED_CLIENTS.map((c) => c.id));
    expect(html).not.toContain(`value="${CUSTOM_CLIENT_ID}"`);
  });
});

describe("les deux menus restent alignés sur la même source", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
  });

  it("le menu du formulaire et celui des Paramètres proposent les mêmes codes", () => {
    new App().render();

    const formSelect = document.getElementById("field-client");
    const settingsSelect = document.getElementById("setting-client");
    expect(formSelect, "menu Client du formulaire").not.toBeNull();
    expect(settingsSelect, "menu Client par défaut").not.toBeNull();

    const formIds = [...formSelect.options].map((o) => o.value);
    const settingsIds = [...settingsSelect.options].map((o) => o.value);

    // Le formulaire ajoute la saisie libre, et rien d'autre.
    expect(formIds).toEqual([...SUPPORTED_CLIENTS.map((c) => c.id), CUSTOM_CLIENT_ID]);
    // Les Paramètres n'ont pas d'entrée libre : uniquement des codes connus.
    expect(settingsIds).toEqual(SUPPORTED_CLIENTS.map((c) => c.id));
  });

  it("les libellés sont identiques dans les deux menus", () => {
    new App().render();
    const formLabels = [...document.getElementById("field-client").options].map((o) => o.text);
    const settingsLabels = [...document.getElementById("setting-client").options].map((o) => o.text);

    expect(settingsLabels).toEqual(SUPPORTED_CLIENTS.map((c) => c.name));
    expect(formLabels.slice(0, SUPPORTED_CLIENTS.length)).toEqual(settingsLabels);
  });
});

describe("repli d'un client par défaut hérité d'un client retiré", () => {
  // Code qui n'existe dans aucune version du moteur : le test reste valable
  // tel quel quand la liste s'étoffe (un vrai code retiré pourrait revenir
  // après un bump du lock, et ferait alors échouer un test pour rien).
  const RETIRED_CLIENT = "qbit-9.9.9";

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
  });

  it("ramène un code inconnu au premier client proposé", () => {
    expect(DEFAULT_CLIENT_ID).toBe(SUPPORTED_CLIENTS[0].id);
    expect(DEFAULT_CLIENT_ID).toBe("qbit-4.0.3");
    expect(resolveClientId(RETIRED_CLIENT)).toBe(DEFAULT_CLIENT_ID);
    expect(resolveClientId(undefined)).toBe(DEFAULT_CLIENT_ID);
    expect(resolveClientId("")).toBe(DEFAULT_CLIENT_ID);
    expect(resolveClientId("qbit-4.3.3")).toBe("qbit-4.3.3");
  });

  it("affiche qBittorrent 4.0.3 dans les Paramètres, pas une sélection vide", async () => {
    const app = new App();
    await app.init();
    app.settings = { ...app.settings, default_client: RETIRED_CLIENT };
    app.render();
    app.openSettings();

    const select = document.getElementById("setting-client");
    expect(select.value).toBe("qbit-4.0.3");
    expect(select.selectedIndex).toBe(0);
    app.destroy();
  });

  it("n'enregistre jamais une valeur vide à la place du client retiré", async () => {
    const app = new App();
    await app.init();
    app.settings = {
      ...app.settings,
      default_client: RETIRED_CLIENT,
      default_port: 8999,
      polling_interval_sec: 2,
      ratio_target: 2,
    };
    app.render();
    app.openSettings();

    invoke.mockClear();
    document.getElementById("modal-save").click();
    await new Promise((r) => setTimeout(r, 20));

    const saves = invoke.mock.calls.filter(([cmd]) => cmd === "save_settings");
    expect(saves).toHaveLength(1);
    expect(saves[0][1].newSettings.default_client).toBe("qbit-4.0.3");
    app.destroy();
  });
});

const sidecar = pinnedSidecarPath();

// Garde-fou bloquant, volontairement **sans repli** : un code proposé par
// l'interface doit exister dans le sidecar épinglé, sinon la session sort au
// démarrage — c'est exactement la panne qBittorrent 5.3.1 avec un moteur
// v1.9.1. Si le binaire manque, on échoue plutôt que d'ignorer le test :
// un garde-fou silencieusement sauté ne garde rien. Les deux workflows
// installent le sidecar (`node scripts/fetch-engine.mjs`) avant `npm test`.
it("le sidecar épinglé embarque exactement ces codes clients", () => {
  expect(
    sidecar,
    "Sidecar épinglé absent : lancez « npm run engine:fetch » avant « npm test ». " +
      "Ce test exécute le vrai binaire parce que c'est la seule source fiable des codes embarqués.",
  ).not.toBeNull();

  const engineCodes = engineClientCodes(sidecar);
  const menuCodes = SUPPORTED_CLIENTS.map((c) => c.id);

  const notInEngine = menuCodes.filter((code) => !engineCodes.includes(code));
  expect(
    notInEngine,
    `L'interface propose un client que le sidecar épinglé n'embarque pas : ${notInEngine.join(", ")} ` +
      `(embarqués : ${engineCodes.join(", ")}). Choisir ce client ferait échouer la session au démarrage.`,
  ).toEqual([]);

  // Sens inverse : un client embarqué mais absent du menu n'est pas une panne,
  // mais c'est le signe que le bump du lock attend sa mise à jour d'interface.
  const notInMenu = engineCodes.filter((code) => !menuCodes.includes(code));
  expect(
    notInMenu,
    `Client embarqué par le sidecar mais absent du menu : ${notInMenu.join(", ")}. ` +
      "Ajoutez-le à src/clients.js (et aux docs) pour que l'interface le propose.",
  ).toEqual([]);
});
