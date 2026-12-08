// Presets libres : ce qui part dans `config.client`.
//
// « custom » est l'entree du menu qui ouvre la saisie libre, pas un code client.
// L'enregistrer tel quel produisait un preset qui, une fois reapplique,
// affichait « ID personnalise... » avec un Peer ID vide — et le moteur recevait
// `-c custom`. Ce test verrouille le remplacement par la valeur saisie.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import { NewSessionForm } from "./NewSessionForm.js";
import { SUPPORTED_CLIENTS, CUSTOM_CLIENT_ID } from "../clients.js";

/** Formulaire monte dans son conteneur, avec un espion sur l'enregistrement. */
function mountForm() {
  document.body.innerHTML = '<div id="app"></div>';
  const onSavePreset = vi.fn();
  const form = new NewSessionForm(document.getElementById("app"), {
    presets: [],
    settings: {},
    onSavePreset,
  });
  return { form, onSavePreset };
}

describe("saveCurrentPreset : client enregistre", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("enregistre le Peer ID saisi, pas le mot « custom »", () => {
    const { form, onSavePreset } = mountForm();
    document.getElementById("field-client").value = CUSTOM_CLIENT_ID;
    document.getElementById("field-client-custom").value = "QB4650";
    vi.stubGlobal("prompt", () => "Mon preset");

    form.saveCurrentPreset();

    expect(onSavePreset).toHaveBeenCalledTimes(1);
    const { client } = onSavePreset.mock.calls[0][0].config;
    expect(client).toBe("QB4650");
    expect(client).not.toBe(CUSTOM_CLIENT_ID);
  });

  it("enregistre le code du client connu tel quel", () => {
    const { form, onSavePreset } = mountForm();
    const known = SUPPORTED_CLIENTS[0].id;
    document.getElementById("field-client").value = known;
    vi.stubGlobal("prompt", () => "Mon preset");

    form.saveCurrentPreset();

    expect(onSavePreset.mock.calls[0][0].config.client).toBe(known);
  });

  it("refuse d'enregistrer « custom » quand aucun Peer ID n'est saisi", () => {
    const { form, onSavePreset } = mountForm();
    document.getElementById("field-client").value = CUSTOM_CLIENT_ID;
    document.getElementById("field-client-custom").value = "   ";
    vi.stubGlobal("prompt", () => "Mon preset");

    form.saveCurrentPreset();

    expect(onSavePreset).not.toHaveBeenCalled();
  });
});
