// Presets libres : ce qui part dans `config.client` (cle du preset, puis
// config envoyee au moteur au lancement).
//
// « custom » est l'entree du menu qui ouvre la saisie libre, pas un code client.
// L'enregistrer tel quel produisait un preset qui, une fois reapplique, affichait
// « ID personnalise... » avec un Peer ID vide — et le moteur recevait
// `-c custom`. Ces tests verrouillent l'aller-retour complet : sauvegarde,
// rechargement du preset, lancement.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import { NewSessionForm } from "./NewSessionForm.js";
import { SUPPORTED_CLIENTS, CUSTOM_CLIENT_ID } from "../clients.js";

/** Formulaire monte dans son conteneur, avec des espions sur les rappels. */
function mountForm(presets = []) {
  document.body.innerHTML = '<div id="app"></div>';
  const onSavePreset = vi.fn();
  const onLaunch = vi.fn();
  const form = new NewSessionForm(document.getElementById("app"), {
    presets,
    settings: {},
    onSavePreset,
    onLaunch,
  });
  return { form, onSavePreset, onLaunch };
}

/** Remplit le formulaire avec des valeurs valides et un Peer ID libre. */
function fillFreePeerIdForm(peerId) {
  document.getElementById("field-dl").value = "100%";
  document.getElementById("field-dl-speed").value = "5";
  document.getElementById("unit-dl-speed").value = "kbps";
  document.getElementById("field-ul").value = "0%";
  document.getElementById("field-ul-speed").value = "2";
  document.getElementById("unit-ul-speed").value = "kbps";
  document.getElementById("field-port").value = "8999";
  document.getElementById("field-client").value = CUSTOM_CLIENT_ID;
  document.getElementById("field-client-custom").value = peerId;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("saveCurrentPreset : client enregistre", () => {
  it("enregistre le Peer ID saisi, pas le mot « custom »", () => {
    const { form, onSavePreset } = mountForm();
    document.getElementById("field-client").value = CUSTOM_CLIENT_ID;
    document.getElementById("field-client-custom").value = "QB4650";
    vi.stubGlobal("prompt", () => "Mon preset");

    form.saveCurrentPreset();

    expect(onSavePreset).toHaveBeenCalledTimes(1);
    expect(onSavePreset.mock.calls[0][0].config.client).toBe("QB4650");
  });

  it("enregistre le code du client connu tel quel", () => {
    const { form, onSavePreset } = mountForm();
    const known = SUPPORTED_CLIENTS[0].id;
    document.getElementById("field-client").value = known;
    vi.stubGlobal("prompt", () => "Mon preset");

    form.saveCurrentPreset();

    expect(onSavePreset.mock.calls[0][0].config.client).toBe(known);
  });

  it("refuse un Peer ID vide avant meme de demander le nom", () => {
    const { form, onSavePreset } = mountForm();
    document.getElementById("field-client").value = CUSTOM_CLIENT_ID;
    document.getElementById("field-client-custom").value = "   ";
    const promptSpy = vi.fn(() => "Mon preset");
    vi.stubGlobal("prompt", promptSpy);

    form.saveCurrentPreset();

    expect(onSavePreset).not.toHaveBeenCalled();
    // Fail-fast : pas de nom tape puis jete par le refus.
    expect(promptSpy).not.toHaveBeenCalled();
  });
});

describe("applyPreset : preset a Peer ID libre", () => {
  // Non-regression : l'aller-retour complet, pas seulement la cle du preset.
  // Un preset sauvegarde puis relance doit renvoyer le Peer ID au moteur, et
  // jamais le mot « custom ».
  it("recharge le Peer ID puis lance la session avec lui", async () => {
    const first = mountForm();
    fillFreePeerIdForm("QB4650");
    vi.stubGlobal("prompt", () => "Libre");

    first.form.saveCurrentPreset();
    const preset = first.onSavePreset.mock.calls[0][0];
    expect(preset.config.client).toBe("QB4650");

    // Nouveau formulaire, comme apres un redemarrage : le preset vient du stockage.
    const second = mountForm([preset]);
    second.form.setTorrent("libre.torrent");
    second.form.applyPreset(preset.id);

    const select = document.getElementById("field-client");
    const customInput = document.getElementById("field-client-custom");
    expect(select.value).toBe(CUSTOM_CLIENT_ID);
    expect(customInput.classList.contains("hidden")).toBe(false);
    expect(customInput.value).toBe("QB4650");

    await second.form.launch();
    expect(second.onLaunch).toHaveBeenCalledTimes(1);
    expect(second.onLaunch.mock.calls[0][0].client).toBe("QB4650");
  });

  it("n'injecte pas le mot « custom » d'un preset enregistre avant la correction", () => {
    const legacy = {
      id: "old",
      name: "Ancien preset",
      config: {
        downloaded: "100%",
        dl_speed: "0kbps",
        uploaded: "0%",
        ul_speed: "5mbps",
        port: 8999,
        client: CUSTOM_CLIENT_ID,
      },
    };
    const { form } = mountForm([legacy]);

    form.applyPreset(legacy.id);

    expect(document.getElementById("field-client").value).toBe(CUSTOM_CLIENT_ID);
    expect(document.getElementById("field-client-custom").value).toBe("");
  });

  it("vide le Peer ID en reserve quand le preset nomme un client connu", () => {
    const presets = [
      {
        id: "free",
        name: "Libre",
        config: { downloaded: "100%", dl_speed: "0kbps", uploaded: "0%", ul_speed: "5mbps", port: 8999, client: "QB4650" },
      },
      {
        id: "known",
        name: "Connu",
        config: { downloaded: "100%", dl_speed: "0kbps", uploaded: "0%", ul_speed: "5mbps", port: 8999, client: SUPPORTED_CLIENTS[0].id },
      },
    ];
    const { form } = mountForm(presets);

    form.applyPreset("free");
    form.applyPreset("known");

    expect(document.getElementById("field-client").value).toBe(SUPPORTED_CLIENTS[0].id);
    expect(document.getElementById("field-client-custom").value).toBe("");
    expect(document.getElementById("field-client-custom").classList.contains("hidden")).toBe(true);
  });
});
