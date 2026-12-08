/** @vitest-environment node */
// scripts/sync-lock.mjs : écriture du tag et des cinq empreintes depuis un
// SHA256SUMS de release.
//
// Ce qui est verrouillé ici, et pourquoi :
//   1. l'association se fait **par nom d'asset**, pas par position dans le
//      fichier — c'est tout l'intérêt du script face à une recopie à la main, et
//      une empreinte collée sous la mauvaise cible ne se verrait qu'au build
//      suivant (`Empreinte SHA-256 inattendue`) ;
//   2. un asset absent du SHA256SUMS échoue sans toucher au lock : une release
//      incomplète doit arrêter le bump, pas épingler quatre cibles sur cinq ;
//   3. `--dry-run` n'écrit rien ;
//   4. un tag plus ancien est refusé (sauf `--allow-downgrade`), et l'écriture
//      remplace le fichier au lieu de le réécrire en place (aucun lock tronqué
//      ne doit pouvoir être laissé derrière).
//
// Le script est lancé comme un vrai processus (comme le garde-fou sidecar dans
// `clients.test.js`) : c'est son code de sortie et sa sortie standard qui
// comptent, pas un import interne. Aucun réseau : `--sums` pointe un fichier de
// test et `--lock` une copie, donc le `engine.lock.json` du dépôt n'est jamais lu
// en écriture.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SCRIPT = join(ROOT, "scripts", "sync-lock.mjs");

const TRIPLES = [
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
];

/** Lock minimal, de la même forme que `engine.lock.json`. */
function lockFixture() {
  const assets = {};
  for (const [index, triple] of TRIPLES.entries()) {
    assets[triple] = {
      name: triple === "x86_64-pc-windows-msvc" ? `ratio-spoof-${triple}.exe` : `ratio-spoof-${triple}`,
      sha256: String(index + 1).repeat(64),
    };
  }
  return {
    $comment: "fixture de test",
    repository: "Endymi0n74/ratio-spoof",
    tag: "v1.0.0",
    checksumsAsset: "SHA256SUMS",
    assets,
  };
}

/** Empreintes distinctes et reconnaissables, une par asset. */
function sumsByAsset(lock) {
  const sums = {};
  for (const [index, triple] of TRIPLES.entries()) {
    sums[lock.assets[triple].name] = `a${index}`.padEnd(64, "b");
  }
  return sums;
}

function sumsText(sums, { extra = [], separator = "  " } = {}) {
  return [...Object.entries(sums), ...extra]
    .map(([name, sha]) => `${sha}${separator}${name}`)
    .join("\n") + "\n";
}

let workdir;

function prepare({ sums, lock = lockFixture() }) {
  workdir = mkdtempSync(join(tmpdir(), "sync-lock-test-"));
  const lockPath = join(workdir, "engine.lock.json");
  const sumsPath = join(workdir, "SHA256SUMS");
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  writeFileSync(sumsPath, sums);
  return { lockPath, sumsPath, lock };
}

/** Lance le script et rend les deux flux : les avertissements vont sur stderr. */
function runScript(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Fichiers restés dans le dossier de travail (hors lock et SHA256SUMS). */
function leftovers() {
  return readdirSync(workdir).filter((name) => name !== "engine.lock.json" && name !== "SHA256SUMS");
}

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
  workdir = null;
});

describe("scripts/sync-lock.mjs", () => {
  it("associe chaque empreinte à son asset par son nom, pas par sa position", () => {
    const lock = lockFixture();
    const sums = sumsByAsset(lock);
    // Ordre inversé + une entrée hors lock : une association par position, ou
    // une entrée inconnue prise en compte, changerait le résultat.
    const reversed = Object.fromEntries(Object.entries(sums).reverse());
    const { lockPath, sumsPath } = prepare({
      lock,
      sums: sumsText(reversed, { extra: [["ratio-spoof-riscv64-unknown-linux-gnu", "c".repeat(64)]] }),
    });

    const result = runScript(["--tag=v2.0.0", `--lock=${lockPath}`, `--sums=${sumsPath}`]);
    expect(result.status).toBe(0);

    const written = JSON.parse(readFileSync(lockPath, "utf8"));
    expect(written.tag).toBe("v2.0.0");
    for (const triple of TRIPLES) {
      expect(written.assets[triple], triple).toEqual({
        name: lock.assets[triple].name,
        sha256: sums[lock.assets[triple].name],
      });
    }
    // L'asset hors lock n'a pas été ajouté au fichier.
    expect(Object.keys(written.assets)).toEqual(TRIPLES);
    expect(result.stderr).toContain("hors lock, ignoré");
  });

  it("échoue sans rien écrire quand un asset manque dans le SHA256SUMS", () => {
    const lock = lockFixture();
    const sums = sumsByAsset(lock);
    const missingTriple = "aarch64-apple-darwin";
    const missingName = lock.assets[missingTriple].name;
    delete sums[missingName];

    const { lockPath, sumsPath } = prepare({ lock, sums: sumsText(sums) });
    const before = readFileSync(lockPath, "utf8");

    const result = runScript(["--tag=v2.0.0", `--lock=${lockPath}`, `--sums=${sumsPath}`]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(missingName);
    expect(result.stderr).toContain(missingTriple);
    expect(readFileSync(lockPath, "utf8")).toBe(before);
  });

  it("n'écrit rien avec --dry-run, même quand tout changerait", () => {
    const lock = lockFixture();
    const { lockPath, sumsPath } = prepare({ lock, sums: sumsText(sumsByAsset(lock)) });
    const before = readFileSync(lockPath, "utf8");

    const result = runScript(["--tag=v2.0.0", "--dry-run", `--lock=${lockPath}`, `--sums=${sumsPath}`]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--dry-run : rien écrit");
    // Le tag et les cinq empreintes auraient changé : le fichier doit rester tel quel.
    expect(readFileSync(lockPath, "utf8")).toBe(before);
  });

  it("refuse un tag plus ancien que celui du lock, sans rien écrire", () => {
    // Une faute de frappe (-v1.9.0 au lieu de -v1.10.0) a un SHA256SUMS valide :
    // sans ce refus, le bump épinglerait une release ancienne en silence.
    const lock = { ...lockFixture(), tag: "v2.0.0" };
    const { lockPath, sumsPath } = prepare({ lock, sums: sumsText(sumsByAsset(lock)) });
    const before = readFileSync(lockPath, "utf8");

    const result = runScript(["--tag=v1.9.0", `--lock=${lockPath}`, `--sums=${sumsPath}`]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Rétrogradation refusée");
    expect(result.stderr).toContain("--allow-downgrade");
    expect(readFileSync(lockPath, "utf8")).toBe(before);
    expect(leftovers()).toEqual([]);
  });

  it("accepte la rétrogradation avec --allow-downgrade", () => {
    const lock = { ...lockFixture(), tag: "v2.0.0" };
    const sums = sumsByAsset(lock);
    const { lockPath, sumsPath } = prepare({ lock, sums: sumsText(sums) });

    const result = runScript([
      "--tag=v1.9.0",
      "--allow-downgrade",
      `--lock=${lockPath}`,
      `--sums=${sumsPath}`,
    ]);

    expect(result.status).toBe(0);
    const written = JSON.parse(readFileSync(lockPath, "utf8"));
    expect(written.tag).toBe("v1.9.0");
    for (const triple of TRIPLES) {
      expect(written.assets[triple].sha256, triple).toBe(sums[lock.assets[triple].name]);
    }
  });

  it("ne bloque pas un tag qui n'a pas la forme vX.Y.Z", () => {
    // Le garde ne compare que des versions lisibles ; un tag daté doit passer.
    const lock = { ...lockFixture(), tag: "v2.0.0" };
    const { lockPath, sumsPath } = prepare({ lock, sums: sumsText(sumsByAsset(lock)) });

    const result = runScript(["--tag=nightly-20260701", `--lock=${lockPath}`, `--sums=${sumsPath}`]);

    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).tag).toBe("nightly-20260701");
  });

  it("remplace le fichier au lieu de le réécrire en place, sans laisser de temporaire", () => {
    // Écriture atomique : le lock passe par un fichier temporaire puis un
    // renommage. Une réécriture en place laisserait le même fichier (donc un lock
    // tronqué possible si le processus meurt), et le temporaire doit disparaître.
    const lock = lockFixture();
    const { lockPath, sumsPath } = prepare({ lock, sums: sumsText(sumsByAsset(lock)) });
    const before = statSync(lockPath);

    const result = runScript(["--tag=v2.0.0", `--lock=${lockPath}`, `--sums=${sumsPath}`]);
    expect(result.status).toBe(0);

    // `ino` vaut 0 sur les systèmes de fichiers qui ne l'exposent pas : on ne
    // peut alors rien conclure sur l'identité du fichier.
    if (before.ino !== 0) expect(statSync(lockPath).ino).not.toBe(before.ino);
    expect(leftovers()).toEqual([]);
  });
});
