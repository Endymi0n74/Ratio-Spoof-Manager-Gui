#!/usr/bin/env node
/**
 * Écrit ou vérifie le numéro de version aux dix fichiers qui le portent.
 *
 * Le numéro est recopié dans dix fichiers (douze mentions) : `npm version`
 * n'en met à jour que deux, et une dérive entre eux a déjà failli passer
 * inaperçue. Ce script est la seule source d'écriture : chaque mention est
 * localisée par un motif ancré, le nombre d'occurrences est vérifié
 * exactement (un doublon fait échouer, pas seulement un manque), et une
 * écriture ne touche que les versions du projet — jamais celles des
 * dépendances. `--check` échoue si une seule mention diffère ; branché dans
 * release.yml sur le tag, il empêche de publier une release dont le numéro
 * ne correspond pas au dépôt.
 *
 *   node scripts/bump-version.mjs --check                 # vérifie (package.json = référence)
 *   node scripts/bump-version.mjs --check --tag v2.0.13   # vérifie aussi contre le tag
 *   node scripts/bump-version.mjs --set 2.0.14            # écrit partout (idempotent)
 *
 * Emplacements : package.json, package-lock.json (racine + paquet « »),
 * src-tauri/tauri.conf.json, src-tauri/Cargo.toml (bloc [package]),
 * src-tauri/Cargo.lock (bloc du crate), src/app.js, README.md, README.en.md,
 * GUIDE.html (bandeau + pied), memory.md (ligne « Version » en tête).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SEMVER = /^\d+\.\d+\.\d+$/;

/**
 * Un emplacement = un fichier + les motifs qui portent la version, chacun avec
 * le nombre exact d'occurrences attendues. Le numéro est toujours le groupe 1.
 * `scope` limite la recherche (et l'écriture) à une région du fichier : sans
 * lui, package-lock.json et Cargo.toml mélangeraient les versions des
 * dépendances avec celle du projet.
 */
const LOCATIONS = [
  {
    file: "package.json",
    patterns: [{ re: /"version": "(\d+\.\d+\.\d+)"/g, count: 1 }],
  },
  {
    file: "package-lock.json",
    // Racine + paquet « » seulement : tout ce qui suit le premier
    // `"node_modules/` appartient aux dépendances et doit rester intact.
    scope: "package-lock",
    patterns: [{ re: /"version": "(\d+\.\d+\.\d+)"/g, count: 2 }],
  },
  {
    file: "src-tauri/tauri.conf.json",
    patterns: [{ re: /"version": "(\d+\.\d+\.\d+)"/g, count: 1 }],
  },
  {
    file: "src-tauri/Cargo.toml",
    // Bloc [package] uniquement : un `version =` de dépendance ne doit jamais
    // être pris pour celui du crate, même si sa section précède [package].
    scope: "cargo-package",
    patterns: [{ re: /^version = "(\d+\.\d+\.\d+)"/gm, count: 1 }],
  },
  {
    file: "src-tauri/Cargo.lock",
    patterns: [{ re: /name = "ratio-spoof-manager"\r?\nversion = "(\d+\.\d+\.\d+)"/g, count: 1 }],
  },
  {
    file: "src/app.js",
    patterns: [{ re: /app-version' id='app-version'>v(\d+\.\d+\.\d+)</g, count: 1 }],
  },
  {
    file: "README.md",
    patterns: [{ re: /badge\/version-(\d+\.\d+\.\d+)-blue/g, count: 1 }],
  },
  {
    file: "README.en.md",
    patterns: [{ re: /badge\/version-(\d+\.\d+\.\d+)-blue/g, count: 1 }],
  },
  {
    file: "GUIDE.html",
    patterns: [
      { re: /class="nav-version">v(\d+\.\d+\.\d+)/g, count: 1 },
      { re: /Ratio Spoof Manager v(\d+\.\d+\.\d+)/g, count: 1 },
    ],
  },
  {
    file: "memory.md",
    // Le tableau de bord du projet annonce la version en tête : la laisser
    // périmée reviendrait à documenter une release qui n'existe plus.
    // Ancrée en début de ligne pour ne pas confondre avec les historiques.
    patterns: [{ re: /^- \*\*Version :\*\* (\d+\.\d+\.\d+)/gm, count: 1 }],
  },
];

const HELP = `Usage : node scripts/bump-version.mjs [options]

Écrit ou vérifie le numéro de version aux dix fichiers qui le portent
(douze mentions) : package.json, package-lock.json, src-tauri/tauri.conf.json,
src-tauri/Cargo.toml, src-tauri/Cargo.lock, src/app.js, README.md,
README.en.md, GUIDE.html, memory.md.

Options :
  --check            Vérifie que les douze mentions valent la même version
                     (référence : package.json) — mode par défaut
  --tag=<tag>        Vérifie en plus que le tag (v2.0.13 ou 2.0.13) correspond
  --set <version>    Écrit la version partout (X.Y.Z, avec ou sans « v »)
  --root=<dir>       Racine à réécrire (défaut : la racine du dépôt) ; sert aux tests
  -h, --help         Affiche cette aide

Exemples :
  npm run version:check
  npm run version:check -- --tag v2.0.13
  npm run version:set -- 2.0.14
`;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function usageError(message) {
  process.stderr.write(`${message}\n\n${HELP}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { mode: "check", version: null, tag: null, root: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (arg === "--check") {
      opts.mode = "check";
    } else if (arg === "--set") {
      opts.mode = "set";
      opts.version = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--set=")) {
      opts.mode = "set";
      opts.version = arg.slice("--set=".length);
    } else if (arg === "--tag") {
      opts.tag = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--tag=")) {
      opts.tag = arg.slice("--tag=".length);
    } else if (arg === "--root") {
      opts.root = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--root=")) {
      opts.root = arg.slice("--root=".length);
    } else {
      usageError(`Option inconnue : ${arg}`);
    }
  }
  if (opts.mode === "set" && !opts.version) usageError("--set attend un numéro X.Y.Z");
  if (opts.mode === "set" && opts.tag) {
    usageError("--set écrit la version : --tag ne s'applique qu'à --check");
  }
  return opts;
}

function normalizeVersion(raw, source) {
  const value = String(raw ?? "").trim().replace(/^v/i, "");
  if (!SEMVER.test(value)) {
    fail(`${source} : version invalide « ${raw} » (attendu X.Y.Z, avec ou sans « v »)`);
  }
  return value;
}

const opts = parseArgs(process.argv.slice(2));
const ROOT = opts.root ? resolve(opts.root) : DEFAULT_ROOT;

function read(file) {
  return readFileSync(resolve(ROOT, file), "utf8");
}

function write(file, text) {
  writeFileSync(resolve(ROOT, file), text, "utf8");
}

/**
 * Région du fichier où chercher (et écrire) la version. Rend le texte de la
 * région et ses bornes pour pouvoir le réinjecter sans toucher au reste.
 */
function region(text, scope) {
  if (scope === "package-lock") {
    const marker = text.indexOf('"node_modules/');
    const end = marker === -1 ? text.length : marker;
    return { text: text.slice(0, end), start: 0, end };
  }
  if (scope === "cargo-package") {
    const start = text.indexOf("[package]");
    if (start === -1) fail("src-tauri/Cargo.toml : bloc [package] introuvable.");
    const next = text.slice(start + "[package]".length).search(/^\[/m);
    const end = next === -1 ? text.length : start + "[package]".length + next;
    return { text: text.slice(start, end), start, end };
  }
  if (scope !== undefined) fail(`portée inconnue : ${scope}`);
  return { text, start: 0, end: text.length };
}

/** Toutes les captures d'un motif (le motif doit être global). */
function matchesOf(text, pattern) {
  return [...text.matchAll(pattern)].map((match) => match[1]);
}

/** Lit tous les emplacements ; échoue si un motif n'apparaît pas exactement. */
function inspect() {
  return LOCATIONS.map((loc) => {
    const text = read(loc.file);
    const scoped = region(text, loc.scope).text;
    const values = [];
    for (const pattern of loc.patterns) {
      const found = matchesOf(scoped, pattern.re);
      if (found.length !== pattern.count) {
        fail(
          `${loc.file} : motif ${pattern.re} attendu ${pattern.count} fois, ` +
            `trouvé ${found.length}. Le format a changé : mise à jour manuelle requise.`
        );
      }
      values.push(...found);
    }
    return { ...loc, text, values };
  });
}

/** Réécrit la version dans la région de l'emplacement, sans toucher au reste. */
function replaceVersion(file, version) {
  const { text: scoped, start, end } = region(file.text, file.scope);
  let part = scoped;
  for (const pattern of file.patterns) {
    part = part.replace(pattern.re, (raw, current) =>
      current === version ? raw : raw.replace(current, version)
    );
  }
  return file.text.slice(0, start) + part + file.text.slice(end);
}

function declaredVersion() {
  const file = LOCATIONS[0];
  const found = matchesOf(read(file.file), file.patterns[0].re);
  if (found.length !== file.patterns[0].count) fail(`${file.file} : version introuvable.`);
  return found[0];
}

if (opts.mode === "set") {
  const target = normalizeVersion(opts.version, "--set");
  const before = declaredVersion();
  const files = inspect();
  const mentions = files.reduce((total, file) => total + file.values.length, 0);

  let changed = 0;
  for (const file of files) {
    const next = replaceVersion(file, target);
    if (next !== file.text) {
      write(file.file, next);
      changed += 1;
    }
  }

  const stale = inspect()
    .flatMap((file) => file.values)
    .filter((value) => value !== target);
  if (stale.length > 0) {
    fail(`Écriture incomplète : ${stale.length} mention(s) ne valent pas ${target}.`);
  }

  if (changed === 0) {
    process.stdout.write(
      `Version ${target} : déjà à jour (${files.length} fichiers, ${mentions} mentions).\n`
    );
  } else if (before === target) {
    process.stdout.write(
      `Version ${target} : ${changed} fichier(s) réaligné(s), ${mentions} mentions.\n`
    );
  } else {
    process.stdout.write(
      `Version ${before} → ${target} : ${changed} fichier(s), ${mentions} mentions mises à jour.\n`
    );
  }
} else {
  const reference = opts.tag ? normalizeVersion(opts.tag, "--tag") : declaredVersion();
  const files = inspect();
  const mismatches = [];
  for (const file of files) {
    for (const value of file.values) {
      if (value !== reference) mismatches.push(`${file.file} : ${value} (attendu ${reference})`);
    }
  }

  if (mismatches.length > 0) {
    process.stderr.write(`Version ${reference} : ${mismatches.length} mention(s) en désaccord.\n`);
    for (const line of mismatches) process.stderr.write(`  ${line}\n`);
    process.stderr.write(`\nCorriger : npm run version:set -- ${reference}\n`);
    if (!opts.tag) process.stderr.write("Si package.json est la mention fautive, corriger package.json d'abord.\n");
    process.exitCode = 1;
  } else {
    const mentions = files.reduce((total, file) => total + file.values.length, 0);
    process.stdout.write(
      `Version ${reference} : ${files.length} fichiers, ${mentions} mentions, tout concorde.\n`
    );
  }
}
