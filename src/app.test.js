// Test de fumee du frontend : verifie que l'application se rend sans lever.
//
// Pourquoi ce test existe
// -----------------------
// Le 10/10/2026, la v2.0.9 s'ouvrait sur une fenetre **entirement vide**. Une
// seule ligne du gabarit de `render()` lisait `${this.icons.download}`, or la
// classe `App` n'a pas de propriete `icons` : le `TypeError` etait leve pendant
// l'evaluation du litteral de gabarit, donc **avant** l'affectation de
// `app.innerHTML`. Rien ne s'affichait, sans le moindre message.
//
// Pourquoi la CI ne l'a pas vu :
//   - `node --check` ne verifie que la **syntaxe**, or le bundle etait
//     syntaxiquement valide ;
//   - `cargo test` ne touche qu'au backend Rust ;
//   - clippy ne voit pas le JavaScript.
//
// Aucun maillon de la chaine ne verifiait que le frontend **s'execute**. Ce
// test comble ce trou : il instancie reellement `App`, dans un DOM, et exige
// que le header soit rendu.
//
// Ce qu'il attrape : toute expression `this.x` dans un gabarit ou une methode
// de `App` ou `x` n'est pas declare, toute reference a une API inexistante,
// toute exception de premier niveau au demarrage. C'est-a-dire exactement la
// famille de fautes qui rend l'application inutilisable sans que rien ne le
// signale.

import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Doubles des API Tauri -------------------------------------------------
// L'application appelle `invoke`, `check` et `relaunch` au demarrage. Sous
// jsdom, le bridge IPC n'existe pas : sans ces doubles, le premier `invoke`
// echouerait et le test mesurerait l'echec du mock plutot que celui du code.

const fakeSettings = {
  success: true,
  data: {
    default_downloaded: "100%",
    default_uploaded: "50%",
    default_port: 8999,
    default_client: "qbit-4.0.3",
    default_dl_speed: "",
    default_ul_speed: "",
    polling_interval_sec: 2,
    ratio_target: 2.0,
    auto_restart: true,
    theme: "dark",
  },
};

const fakePresets = {
  success: true,
  data: [
    { id: "seed", name: "Seed pur", description: "", config: { downloaded: "100%", dl_speed: "0kbps", uploaded: "0%", ul_speed: "5mbps", port: 8999 } },
    { id: "leech", name: "Leech", description: "", config: { downloaded: "0%", dl_speed: "10mbps", uploaded: "0%", ul_speed: "0kbps", port: 8999 } },
  ],
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd) => {
    switch (cmd) {
      case "get_settings":
        return fakeSettings;
      case "get_presets":
        return fakePresets;
      case "get_sessions":
        return { success: true, data: [] };
      case "get_build_info":
        return { success: true, data: { version: "2.0.10" } };
      default:
        return { success: true, data: null };
    }
  }),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
}));

// `Notification` n'existe pas dans jsdom ; l'application l'utilise pour les
// alertes. On le definit pour que le chemin ne leve pas.
if (!("Notification" in window)) {
  window.Notification = class {
    static permission = "granted";
    static requestPermission() { return Promise.resolve("granted"); }
    constructor() {}
  };
}

// jsdom n'a pas de `matchMedia` ; l'application ne l'utilise pas, mais la
// libelle par defaut pour tout ce qui interroge les media.
if (!window.matchMedia) {
  window.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });
}

// --- Import tardif : apres les mocks ---------------------------------------
// `app.js` instancie `App` sur `DOMContentLoaded`. On l'importe une fois le
// DOM pret, puis on declenche l'evenement nous-memes pour controlling
// l'initialisation.
import { App, compareVersions } from "./app.js";
import { escapeHtml, escapeAttr } from "./components/escape.js";
import { SessionCard } from "./components/SessionCard.js";

describe("demarrage de l'application", () => {
  let errors;

  beforeEach(() => {
    // jsdom part d'un document vide : `index.html` (qui declare
    // `<div id="app">`) n'est pas charge. On recree le conteneur racine,
    // sinon `render()` echoue sur un `null` et le test mesurerait l'absence du
    // squelette HTML plutot que celle du code de l'application.
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    errors = [];
    // Une exception levee dans un listener DOM n'est pas relancee par vitest :
    // on l'attrape pour la transformer en echec de test explicite.
    window.addEventListener("error", (e) => errors.push(e.error || e.message));
  });

  it("instancie App sans lever", () => {
    expect(() => new App()).not.toThrow();
  });

  it("remplit l'en-tete de la page (le DOM est bien rendu)", () => {
    const app = new App();
    app.render();

    const header = document.querySelector("header.app-header");
    expect(header, "le header doit exister dans le DOM").not.toBeNull();
    expect(document.querySelector(".app-logo")?.textContent).toContain("RSM");
  });

  it("affiche la version dans le bandeau", () => {
    const app = new App();
    app.render();
    const versionEl = document.getElementById("app-version");
    expect(versionEl, "le bandeau de version doit exister").not.toBeNull();
    expect(versionEl.textContent).toMatch(/^v\d+\.\d+\.\d+$/);
  });

  it("contient les zones principales (formulaire, sessions, journal)", () => {
    const app = new App();
    app.render();

    expect(document.getElementById("new-session-container"), "formulaire de session").not.toBeNull();
    expect(document.getElementById("sessions-container"), "liste des sessions").not.toBeNull();
    expect(document.getElementById("log-panel-container"), "journal").not.toBeNull();
  });

  it("expose le bouton de verification de mise a jour dans « A propos »", () => {
    const app = new App();
    app.render();
    // Regression 2.0.9 : ce bouton vit dans le gabarit de la modale. Si une
    // expression y leve, le DOM entier reste vide et ce test echoue avec
    // « bouton introuvable » plutot qu'avec un TypeError illisible.
    const btn = document.getElementById("btn-about-update");
    expect(btn, "le bouton de mise a jour doit etre rendu").not.toBeNull();
    expect(document.getElementById("about-version"), "version dans « A propos »").not.toBeNull();
  });

  it("ne leve aucune erreur JavaScript pendant l'initialisation", async () => {
    const app = new App();
    await app.init();
    // laisse passer les appels asynchrones (loadSettings, loadPresets...)
    await new Promise((r) => setTimeout(r, 50));
    expect(errors, "aucune erreur ne doit etre levee au demarrage").toEqual([]);
  });
});

describe("garde anti-downgrade", () => {
  it("compare les versions en semver", () => {
    expect(compareVersions("2.0.10", "2.0.9")).toBe(1);
    expect(compareVersions("2.0.9", "2.0.10")).toBe(-1);
    expect(compareVersions("2.0.10", "2.0.10")).toBe(0);
    expect(compareVersions("v2.0.10", "2.0.9")).toBe(1);
  });
});

describe("echappement XSS", () => {
  it("neutralise les balises dans les textes", () => {
    expect(escapeHtml('"><img src=x onerror=alert(1)>')).not.toContain("<img");
    expect(escapeAttr('a"b')).toContain("&quot;");
  });

  it("la carte de session n'injecte pas le nom du torrent", () => {
    const evil = {
      id: "s1",
      status: "running",
      config: { torrent_path: '"><svg onload=alert(1)>.torrent', client: "<b>moi</b>", port: 8999 },
      total_uploaded_mb: 1,
      current_upload_speed: 1,
      total_downloaded_mb: 1,
      ratio: 1,
      progress_percent: 10,
      elapsed_seconds: 5,
    };
    const card = new SessionCard(evil, { icons: {}, lazyChart: true });
    // Les entités échappées (`&lt;svg`) restent lisibles en chaîne : on
    // vérifie donc l'absence de vrais nœuds injectés, pas de sous-chaînes.
    expect(card.element.querySelector("svg"), "aucun svg injecté").toBeNull();
    expect(card.element.querySelector("img"), "aucun img injecté").toBeNull();
    expect(card.element.querySelector("b"), "aucun b injecté").toBeNull();
    expect(card.element.querySelector(".session-name")?.textContent).toContain(".torrent");
  });
});

// La barre de statistiques n'affichait qu'un cumul d'octets : la vitesse UL
// agregee y est ajoutee avec la pastille de variation des cartes de session
// (moyenne des 5 mesures precedentes), donc on verifie les deux ensemble :
// la somme des sessions, et la tendance qui en decoule.
describe("barre de statistiques : vitesse UL agregee", () => {
  function session(id, speed) {
    return {
      id,
      status: "running",
      config: { client: "QB5310", port: 6881, torrent_path: `C:/torrents/${id}.torrent` },
      total_uploaded_mb: 0,
      total_downloaded_mb: 1,
      ratio: 0,
      progress_percent: 0,
      elapsed_seconds: 0,
      current_upload_speed: speed,
    };
  }

  /** App rendue, sessions injectees, statistiques recalculees une fois. */
  function statsFor(...sessions) {
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.clear();
    const app = new App();
    app.render();
    app.sessions = sessions;
    app.updateStats();
    return app;
  }

  // La carte separe la valeur de l'unite comme les autres statistiques.
  const speedValue = () => document.getElementById("stat-speed").firstChild.textContent;
  const speedUnit = () => document.getElementById("stat-speed").querySelector(".stat-unit")?.textContent;
  const delta = () => document.getElementById("stat-speed-delta");

  it("additionne la vitesse de toutes les sessions", () => {
    statsFor(session("a", 600), session("b", 300));
    expect(speedValue()).toBe("900");
    expect(speedUnit()).toBe("KB/s");
  });

  it("ignore une vitesse absente au lieu de rendre NaN", () => {
    const broken = session("a", 300);
    delete broken.current_upload_speed;
    statsFor(broken, session("b", 100));
    expect(speedValue()).toBe("100");
    expect(speedUnit()).toBe("KB/s");
  });

  it("ne compte que les sessions en cours", () => {
    // Une session restauree au demarrage garde sa derniere vitesse connue :
    // l'additionner affichait une vitesse alors que rien ne tourne.
    statsFor(
      session("a", 600),
      { ...session("b", 900), status: "paused" },
      { ...session("c", 800), status: "stopped" },
    );
    expect(speedValue()).toBe("600");
    expect(speedUnit()).toBe("KB/s");

    // Plus aucune session en cours : plus de vitesse, plus de pastille.
    statsFor({ ...session("a", 800), status: "stopped" });
    expect(speedValue()).toBe("—");
    expect(speedUnit()).toBeUndefined();
    expect(delta().textContent).toBe("");
  });

  it("le graphe global suit la meme regle que la carte", () => {
    // Les deux lisent la meme somme : le graphe ne doit pas tracer une vitesse
    // que la carte a cessee d'afficher.
    const app = statsFor(session("a", 600), { ...session("b", 900), status: "stopped" });
    const push = vi.fn();
    app.globalChart = { push };
    app.updateGlobalChart();

    expect(push).toHaveBeenCalledWith(600);
  });

  it("reste vide sur la premiere mesure", () => {
    statsFor(session("a", 500));
    expect(delta().textContent).toBe("");
    expect(delta().className).toBe("stat-delta");
  });

  it("affiche la hausse de la vitesse agregee", () => {
    const app = statsFor(session("a", 600), session("b", 400));
    app.sessions = [session("a", 900), session("b", 600)];
    app.updateStats();

    expect(speedValue()).toBe("1.5");
    expect(speedUnit()).toBe("MB/s");
    expect(delta().textContent).toBe("▲ 50 %");
    expect(delta().classList.contains("up")).toBe(true);
  });

  it("affiche la baisse de la vitesse agregee", () => {
    const app = statsFor(session("a", 1000));
    app.sessions = [session("a", 500)];
    app.updateStats();

    expect(speedValue()).toBe("500");
    expect(speedUnit()).toBe("KB/s");
    expect(delta().textContent).toBe("▼ 50 %");
    expect(delta().classList.contains("down")).toBe(true);
  });
});
