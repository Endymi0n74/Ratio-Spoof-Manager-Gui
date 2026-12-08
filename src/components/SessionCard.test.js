// Variation de la vitesse d'upload en temps reel.
//
// Ce qui est verrouille ici :
//   1. la variation compare la derniere mesure a la moyenne des cinq
//      precedentes, pas au seul point d'avant (sinon la pastille saute d'un
//      rafraichissement a l'autre alors que la vitesse bouge a peine) ;
//   2. aucune base comparable = aucune pastille (demarrage, vitesse nulle) :
//      un pourcentage invente est pire qu'un vide ;
//   3. une chute a zero rend -100 %, c'est une vraie information ;
//   4. la carte affiche la pastille et la met a jour a chaque changement.

import { describe, expect, it } from "vitest";
import { SessionCard, speedVariation, formatSpeedVariation, recordSpeed } from "./SessionCard.js";

function sessionFixture(overrides = {}) {
  return {
    id: "s1",
    status: "running",
    config: { client: "QB5310", port: 6881, torrent_path: "C:/torrents/film.torrent" },
    total_uploaded_mb: 120,
    current_upload_speed: 0,
    ratio: 1.4,
    progress_percent: 100,
    elapsed_seconds: 42,
    ...overrides,
  };
}

/** Carte telle que l'app la cree : graphe paresseux, jamais encore visible. */
function makeCard(session) {
  const layer = document.createElement("div");
  document.body.appendChild(layer);
  const card = new SessionCard(session, { lazyChart: true });
  layer.appendChild(card.element);
  return card;
}

describe("speedVariation", () => {
  it("rend null sans mesure precedente", () => {
    expect(speedVariation([])).toBeNull();
    expect(speedVariation([120])).toBeNull();
  });

  it("rend null quand la base est nulle (pas de pourcentage calculable)", () => {
    expect(speedVariation([0, 0])).toBeNull();
    expect(speedVariation([0, 0, 300])).toBeNull();
  });

  it("compare a la moyenne des mesures precedentes", () => {
    // base = moyenne de [100, 100, 100, 100, 100] = 100 -> +50 %
    expect(speedVariation([100, 100, 100, 100, 100, 150])).toBeCloseTo(50, 5);
    // base = moyenne de [200, 200] = 200 -> -50 %
    expect(speedVariation([200, 200, 100])).toBeCloseTo(-50, 5);
  });

  it("ne regarde que les cinq mesures precedentes", () => {
    const samples = [1000, 1000, 100, 100, 100, 100, 100, 200];
    // Les deux 1000 sont hors fenetre : base = 100 -> +100 %.
    expect(speedVariation(samples)).toBeCloseTo(100, 5);
  });

  it("rend -100 % quand la vitesse tombe a zero", () => {
    expect(speedVariation([500, 400, 0])).toBeCloseTo(-100, 5);
  });
});

describe("formatSpeedVariation", () => {
  it("ecrit la tendance avec une fleche et un pourcentage arrondi", () => {
    expect(formatSpeedVariation(12.4)).toBe("▲ 12 %");
    expect(formatSpeedVariation(-7.6)).toBe("▼ 8 %");
  });

  it("reste vide sans variation mesurable", () => {
    expect(formatSpeedVariation(null)).toBe("");
    expect(formatSpeedVariation(0)).toBe("");
    // Sous le demi-pourcent, l'arrondi donne « 0 % » : rien a afficher.
    expect(formatSpeedVariation(0.2)).toBe("");
    expect(formatSpeedVariation(-0.4)).toBe("");
  });
});

describe("recordSpeed", () => {
  it("borne l'historique comme le graphe, en gardant les mesures recentes", () => {
    const history = [];
    for (let i = 1; i <= 70; i++) recordSpeed(history, i);

    expect(history).toHaveLength(60);
    expect(history[0]).toBe(11);
    expect(history[history.length - 1]).toBe(70);
  });

  it("compte une vitesse absente comme zero", () => {
    const history = [];
    recordSpeed(history, undefined);

    expect(history).toEqual([0]);
  });
});

describe("SessionCard : pastille de variation", () => {
  it("reste vide tant qu'il n'y a qu'une mesure", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 100 }));
    card.update(sessionFixture({ current_upload_speed: 100 }));
    const delta = card.element.querySelector('[data-stat="speed-delta"]');
    expect(delta.textContent).toBe("");
    expect(delta.className).toBe("session-metric-delta");
  });

  it("historise meme quand le graphe n'est pas encore visible", () => {
    // Regression : l'historique etait alimente seulement si `_isVisible` ou le
    // graphe existait, donc une carte en `lazyChart` non defilee n'affichait
    // jamais la pastille.
    const card = makeCard(sessionFixture({ current_upload_speed: 100 }));
    expect(card._isVisible).toBe(false);
    expect(card.chart).toBeNull();

    card.update(sessionFixture({ current_upload_speed: 100 }));
    card.update(sessionFixture({ current_upload_speed: 200 }));

    expect(card.speedHistory).toEqual([100, 200]);
    const delta = card.element.querySelector('[data-stat="speed-delta"]');
    expect(delta.textContent).toBe("▲ 100 %");
  });

  it("affiche la hausse puis la baisse a chaque changement de vitesse", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 100 }));
    card.update(sessionFixture({ current_upload_speed: 100 }));

    card.update(sessionFixture({ current_upload_speed: 150 }));
    let delta = card.element.querySelector('[data-stat="speed-delta"]');
    expect(delta.textContent).toBe("▲ 50 %");
    expect(delta.classList.contains("up")).toBe(true);

    // Historique [100, 150, 60] : base = 125 -> -52 %.
    card.update(sessionFixture({ current_upload_speed: 60 }));
    delta = card.element.querySelector('[data-stat="speed-delta"]');
    expect(delta.textContent).toBe("▼ 52 %");
    expect(delta.classList.contains("down")).toBe(true);
  });

  it("ne montre pas de variation quand la vitesse est nulle depuis le debut", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 0 }));
    card.update(sessionFixture({ current_upload_speed: 0 }));
    expect(card.element.querySelector('[data-stat="speed-delta"]').textContent).toBe("");
  });
});
