#!/usr/bin/env node
/**
 * Aligne `engine.lock.json` sur le `SHA256SUMS` d'une release du dépôt moteur.
 *
 * Le tag et les cinq empreintes doivent être écrits **ensemble** : `fetch-engine.mjs`
 * recroise l'empreinte épinglée avec le `SHA256SUMS` publié avant de télécharger
 * et refuse tout écart. Bumper le tag en laissant les anciennes empreintes, ou
 * l'inverse, casse donc le build sans rien dire d'utile. Ce script lit le
 * `SHA256SUMS` de la release et écrit les deux d'un coup : aucune valeur n'est
 * recopiée à la main, et une empreinte ne peut pas être associée au mauvais asset.
 *
 *   node scripts/sync-lock.mjs --tag=v1.10.0 --dry-run   # montre les changements
 *   node scripts/sync-lock.mjs --tag=v1.10.0             # écrit le lock
 *   node scripts/sync-lock.mjs                           # réécrit le tag actuel (idempotent)
 *
 * Puis, par cible : `npm run engine:fetch -- --target=<triple> --force`,
 * `npm run engine:update-lock -- --target=<triple> --force` (doit être un no-op)
 * et `npm run engine:check`.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_LOCK = resolve(ROOT, "engine.lock.json");

const HELP = `Usage : node scripts/sync-lock.mjs [options]

Écrit le tag et les cinq empreintes de engine.lock.json depuis le SHA256SUMS
publié sur la release du dépôt moteur (rien n'est recopié à la main).

Options :
  --tag=<tag>    Tag de la release à épingler (défaut : tag déjà présent dans le lock)
  --dry-run      Affiche les changements sans écrire le fichier
  --lock=<path>  Lock à réécrire (défaut : engine.lock.json) ; utile pour tester
  --sums=<path>  Lit un SHA256SUMS local au lieu de le télécharger (hors ligne)
  --allow-downgrade  Autorise un tag plus ancien que celui du lock
  -h, --help     Affiche cette aide

Après écriture, par cible : engine:fetch --force, engine:update-lock --force, engine:check.
`;

function parseArgs(argv) {
  const opts = { tag: null, dryRun: false, lock: DEFAULT_LOCK, sums: null, allowDowngrade: false };
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg.startsWith("--tag=")) opts.tag = arg.slice("--tag=".length);
    else if (arg.startsWith("--lock=")) opts.lock = resolve(arg.slice("--lock=".length));
    else if (arg.startsWith("--sums=")) opts.sums = resolve(arg.slice("--sums=".length));
    else if (arg === "--allow-downgrade") opts.allowDowngrade = true;
    else {
      process.stderr.write(`Option inconnue : ${arg}\n\n${HELP}`);
      process.exit(2);
    }
  }
  return opts;
}

async function fetchText(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        headers: { "user-agent": "ratio-spoof-manager/sync-lock" },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
        throw new Error(`réponse ${response.status} ${response.statusText}`);
      }
      if (!response.ok) {
        // Erreur définitive (tag absent, release incomplète) : inutile de réessayer.
        const status = `${response.status} ${response.statusText}`.trim();
        const error = new Error(
          `${status} pour ${url}\n` +
            `  Le tag existe-t-il, et la release publie-t-elle bien son SHA256SUMS ?`,
        );
        error.permanent = true;
        throw error;
      }
      return await response.text();
    } catch (e) {
      lastError = e;
      if (e.permanent) throw e;
      if (attempt < 3) {
        const wait = 1000 * attempt;
        process.stderr.write(`  tentative ${attempt}/3 échouée (${e.message}), nouvel essai dans ${wait} ms…\n`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastError;
}

/** Compare deux tuples `[majeur, mineur, correctif]` : -1, 0 ou 1. */
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** `vX.Y.Z` → [X, Y, Z], ou `null` si le tag n'est pas de cette forme. */
function versionTuple(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return match ? match.slice(1).map(Number) : null;
}

/** `<sha>  <nom>` ou `<sha> *<nom>` (mode binaire de sha256sum) → Map nom → sha. */
function parseSums(text) {
  const sums = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue; // ligne d'en-tête ou commentaire : ignorée
    sums.set(match[2].replace(/^\.\//, "").trim(), match[1].toLowerCase());
  }
  return sums;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!existsSync(opts.lock)) throw new Error(`Lock introuvable : ${opts.lock}`);
  const original = readFileSync(opts.lock, "utf8");
  const lock = JSON.parse(original);
  if (!lock.repository || !lock.tag || !lock.assets) {
    throw new Error(`${opts.lock} doit déclarer "repository", "tag" et "assets".`);
  }

  const tag = (opts.tag ?? lock.tag).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error(`Tag invalide : « ${tag} »`);

  // Une faute de frappe sur --tag épinglerait une release plus ancienne sans
  // rien signaler (elle a un SHA256SUMS valide, donc tout le reste passerait).
  const from = versionTuple(lock.tag);
  const to = versionTuple(tag);
  if (from && to && compareVersions(to, from) < 0 && !opts.allowDowngrade) {
    throw new Error(
      `Rétrogradation refusée : ${lock.tag} → ${tag}\n` +
        `  Le tag demandé est plus ancien que celui du lock. Relancez avec --allow-downgrade si c'est voulu.`,
    );
  }

  const sumsName = lock.checksumsAsset || "SHA256SUMS";
  let sumsText;
  if (opts.sums) {
    if (!existsSync(opts.sums)) throw new Error(`SHA256SUMS introuvable : ${opts.sums}`);
    sumsText = readFileSync(opts.sums, "utf8");
  } else {
    const url = `https://github.com/${lock.repository}/releases/download/${tag}/${sumsName}`;
    process.stdout.write(`↓ ${sumsName} (${lock.repository} ${tag})\n`);
    sumsText = await fetchText(url);
  }
  if (opts.sums) process.stdout.write(`  ${sumsName} local : ${opts.sums}\n`);
  const sums = parseSums(sumsText);
  if (sums.size === 0) throw new Error(`${sumsName} ne contient aucune empreinte lisible.`);

  const triples = Object.keys(lock.assets);
  const missing = triples.filter((triple) => !sums.has(lock.assets[triple].name));
  if (missing.length > 0) {
    throw new Error(
      `${sumsName} ne liste pas ${missing.length} asset(s) attendu(s) :\n` +
        missing.map((triple) => `  - ${triple} (${lock.assets[triple].name})`).join("\n") +
        `\n  Release incomplète, ou mauvaise release.`,
    );
  }

  // Un asset publié que le lock ne connaît pas est un signal, pas une erreur :
  // c'est peut-être une nouvelle cible à épingler (édition manuelle du lock).
  for (const name of sums.keys()) {
    if (!triples.some((triple) => lock.assets[triple].name === name)) {
      process.stderr.write(`  (hors lock, ignoré : ${name})\n`);
    }
  }

  const tagChanges = lock.tag !== tag;
  const changes = triples
    .map((triple) => ({ triple, name: lock.assets[triple].name, before: lock.assets[triple].sha256, after: sums.get(lock.assets[triple].name) }))
    .filter((c) => c.before !== c.after);

  if (!tagChanges && changes.length === 0) {
    process.stdout.write(`✓ ${opts.lock} déjà aligné sur ${tag} (${triples.length} assets)\n`);
    return;
  }

  if (tagChanges) process.stdout.write(`  tag : ${lock.tag} → ${tag}\n`);
  for (const c of changes) {
    process.stdout.write(`  ${c.triple}\n    avant : ${c.before ?? "(absent)"}\n    après : ${c.after}\n`);
  }

  if (opts.dryRun) {
    process.stdout.write(`--dry-run : rien écrit (${changes.length} empreinte(s) à changer)\n`);
    return;
  }

  lock.tag = tag;
  for (const triple of triples) lock.assets[triple].sha256 = sums.get(lock.assets[triple].name);
  // Même fin de ligne que le fichier lu : sinon un lock en CRLF serait réécrit
  // en LF, avec un diff de toutes les lignes à la clé.
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  // Écriture atomique : un lock tronqué par une interruption casserait le build
  // (le fichier est lu par fetch-engine et par les hooks Tauri).
  const tmpPath = `${opts.lock}.tmp-${process.pid}`;
  try {
    writeFileSync(tmpPath, JSON.stringify(lock, null, 2).replace(/\n/g, eol) + eol);
    renameSync(tmpPath, opts.lock);
  } finally {
    rmSync(tmpPath, { force: true });
  }
  process.stdout.write(
    `✓ ${opts.lock} : tag ${tag}, ${changes.length} empreinte(s) mise(s) à jour\n` +
      `  Ensuite, par cible : engine:fetch --force, engine:update-lock --force, engine:check\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`\nsync-lock : ${error.message}\n`);
  process.exit(1);
});
