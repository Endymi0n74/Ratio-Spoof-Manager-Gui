/** @vitest-environment node */
// scripts/bump-version.mjs : écriture et vérification du numéro de version aux
// dix emplacements suivis.
//
// Ce qui est verrouillé ici, et pourquoi :
//   1. `--check` compte **toutes** les occurrences : un badge README ou un
//      « Ratio Spoof Manager vX » dupliqué doit faire échouer, sinon la
//      vérification laisserait une mention périmée derrière elle ;
//   2. l'écriture ne touche que les versions du projet — les dépendances de
//      package-lock.json et de Cargo.lock gardent la leur ;
//   3. Cargo.toml est lu dans le bloc `[package]`, pas au premier
//      `^version =` venu : une section de dépendance placée avant ne doit pas
//      être modifiée ;
//   4. un format inattendu (mention retirée ou dupliquée) échoue **avant**
//      toute écriture.
//
// Le script est lancé comme un vrai processus : c'est son code de sortie qui
// compte. `--root` pointe une copie temporaire, jamais le dépôt.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SCRIPT = join(ROOT, "scripts", "bump-version.mjs");

const FIXTURES = {
  "package.json": `{\n  "name": "ratio-spoof-manager",\n  "version": "1.0.0"\n}\n`,
  "package-lock.json": `{\n  "name": "ratio-spoof-manager",\n  "version": "1.0.0",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "ratio-spoof-manager",\n      "version": "1.0.0"\n    },\n    "node_modules/dep": {\n      "version": "0.0.1"\n    }\n  }\n}\n`,
  "src-tauri/tauri.conf.json": `{\n  "version": "1.0.0"\n}\n`,
  "src-tauri/Cargo.toml": `[package]\nname = "ratio-spoof-manager"\nversion = "1.0.0"\n\n[dependencies]\nserde = "1"\n`,
  "src-tauri/Cargo.lock": `[[package]]\nname = "ratio-spoof-manager"\nversion = "1.0.0"\n\n[[package]]\nname = "dep"\nversion = "0.0.1"\n`,
  "src/app.js": `<span class='app-version' id='app-version'>v1.0.0</span>\n`,
  "README.md": `![Version](https://img.shields.io/badge/version-1.0.0-blue)\n`,
  "README.en.md": `![Version](https://img.shields.io/badge/version-1.0.0-blue)\n`,
  "GUIDE.html": `<span class="nav-version">v1.0.0</span>\n<p>Ratio Spoof Manager v1.0.0 — fixture</p>\n`,
  "memory.md": `# Memoire\n\n- **Version :** 1.0.0 (\`package.json\`)\n`,
};

let workdir;

function prepare(overrides = {}) {
  workdir = mkdtempSync(join(tmpdir(), "bump-version-test-"));
  for (const [rel, content] of Object.entries({ ...FIXTURES, ...overrides })) {
    const path = join(workdir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return workdir;
}

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, "--root", workdir, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function read(rel) {
  return readFileSync(join(workdir, rel), "utf8");
}

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
  workdir = undefined;
});

describe("bump-version.mjs", () => {
  it("vérifie les douze mentions des dix fichiers", () => {
    prepare();
    const result = run(["--check"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("10 fichiers, 12 mentions");
  });

  it("écrit partout sans toucher aux versions des dépendances", () => {
    prepare();
    const result = run(["--set", "1.0.1"]);
    expect(result.status).toBe(0);
    for (const rel of Object.keys(FIXTURES)) {
      expect(read(rel)).toContain("1.0.1");
    }
    expect(read("package-lock.json")).toContain('"version": "0.0.1"');
    expect(read("src-tauri/Cargo.lock")).toContain('name = "dep"\nversion = "0.0.1"');
    expect(run(["--check"]).status).toBe(0);
  });

  it("échoue sur une mention dupliquée, sans rien écrire", () => {
    prepare({
      "README.md":
        FIXTURES["README.md"] +
        "![Version](https://img.shields.io/badge/version-1.0.0-blue)\n",
    });
    const before = read("package.json");
    const result = run(["--set", "1.0.1"]);
    expect(result.status).toBe(1);
    expect(read("package.json")).toBe(before);
  });

  it("échoue quand une mention a disparu, sans rien écrire", () => {
    prepare({ "GUIDE.html": `<span class="nav-version">v1.0.0</span>\n` });
    const result = run(["--set", "1.0.1"]);
    expect(result.status).toBe(1);
    expect(read("package.json")).toContain("1.0.0");
  });

  it("lit Cargo.toml dans le bloc [package], pas au premier version =", () => {
    prepare({
      "src-tauri/Cargo.toml": `[dependencies.fake]\nversion = "9.9.9"\n\n[package]\nname = "ratio-spoof-manager"\nversion = "1.0.0"\n`,
    });
    expect(run(["--set", "1.0.1"]).status).toBe(0);
    const toml = read("src-tauri/Cargo.toml");
    expect(toml).toContain('[dependencies.fake]\nversion = "9.9.9"');
    expect(toml).toContain('[package]\nname = "ratio-spoof-manager"\nversion = "1.0.1"');
  });

  it("échoue quand memory.md annonce une version périmée", () => {
    prepare({ "memory.md": `# Memoire\n\n- **Version :** 0.9.9 (\`package.json\`)\n` });
    const result = run(["--check"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("memory.md : 0.9.9 (attendu 1.0.0)");
  });

  it("refuse un tag différent de la version déclarée", () => {
    prepare();
    const result = run(["--check", "--tag", "v1.0.1"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("attendu 1.0.1");
  });
});
