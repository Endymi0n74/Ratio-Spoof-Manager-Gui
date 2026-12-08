// Carte de session : la vitesse affichee est la consigne du moteur, affichee
// telle que le backend la rapporte.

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

/** Carte telle que l'app la cree. */
function makeCard(session) {
  const layer = document.createElement("div");
  document.body.appendChild(layer);
  const card = new SessionCard(session, {});
  layer.appendChild(card.element);
  return card;
}

describe("SessionCard : vitesse UL", () => {
  it("affiche la vitesse rapportee par le moteur", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 800 }));
    expect(card.element.querySelector('[data-stat="speed"]').textContent).toContain("800");
  });

  it("met la vitesse a jour", () => {
    const card = makeCard(sessionFixture({ current_upload_speed: 800 }));
    card.update(sessionFixture({ current_upload_speed: 900 }));

    expect(card.element.querySelector('[data-stat="speed"]').textContent).toContain("900");
  });
});
