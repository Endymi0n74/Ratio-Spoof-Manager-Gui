// Carte de session : la vitesse affichee est la consigne du moteur. Elle ne
// porte plus de pastille de variation — une consigne ne varie pas — mais elle
// alimente toujours l'historique du graphe.

import { describe, expect, it } from "vitest";
import { SessionCard } from "./SessionCard.js";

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

describe("SessionCard : vitesse UL", () => {
  it("affiche la vitesse rapportee par le moteur", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 800 }));
    expect(card.element.querySelector('[data-stat="speed"]').textContent).toContain("800");
  });

  it("met la vitesse a jour sans pastille de variation", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 800 }));
    card.update(sessionFixture({ current_upload_speed: 900 }));

    expect(card.element.querySelector('[data-stat="speed"]').textContent).toContain("900");
    expect(card.element.querySelector('[data-stat="speed-delta"]')).toBeNull();
  });

  it("historise les changements de vitesse pour le graphe, meme invisible", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 100 }));
    expect(card._isVisible).toBe(false);
    expect(card.chart).toBeNull();

    card.update(sessionFixture({ current_upload_speed: 100 }));
    card.update(sessionFixture({ current_upload_speed: 200 }));

    expect(card.speedHistory).toEqual([100, 200]);
  });
});
