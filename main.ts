// Frostlight Patrol — hand-in entrypoint for Node 22.
//
// The playable game is the dependency-free static site in game/: an
// aurora-night supply-drop flight down a frozen fjord, drawn on a 2D
// canvas with synthesized WebAudio and no network requests. Running
// this file stages that site plus the screenshots into the output
// folder, then asks the vendored make.fun helper to build
// dossier.json, the compact summary the judges score from.
//
// Try it locally with:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function stageFolder(name: string): void {
  const from = join(rootDir, name);
  if (!existsSync(from)) return;
  cpSync(from, join(outputDir, name), { recursive: true });
}

mkdirSync(outputDir, { recursive: true });
stageFolder('game');
stageFolder('screenshots');

// Mirror the scorer's limits so an oversized hand-in fails here, on
// this machine, instead of after the entry has been counted: four
// screenshots at 256 KiB apiece, a bounded game tree, and a text
// budget for the dossier the judge view is rendered from.
const limits: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  const dossier = buildDossier(outputDir, limits);
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
  console.log(`Frostlight Patrol: dossier.json written (${dossier.length} bytes)`);
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error(`Frostlight Patrol: dossier refused — ${err.message}`);
  process.exitCode = 1;
}
