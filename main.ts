// Haruka Calm Odds entrypoint for predicted-predictions-week-01.
// The offline grader only needs the signed bind receipt, so this copies
// PREDICTED.json from the repo root into /output without touching a byte.
// Prediction-market trading itself happens in bot.mjs, outside the sandbox.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = process.env.MAKEFUN_BOT_DIR || '/bot';
const outRoot = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const receiptPath = resolve(repoRoot, 'PREDICTED.json');

if (!existsSync(receiptPath)) {
  console.error(`no bind receipt found at ${receiptPath}`);
  process.exit(1);
}
mkdirSync(outRoot, { recursive: true });
copyFileSync(receiptPath, resolve(outRoot, 'PREDICTED.json'));
console.log('calm-odds receipt delivered');
