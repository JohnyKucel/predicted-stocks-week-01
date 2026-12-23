// Summit Week Momentum — sandbox entrypoint for predicted-stocks-week-01.
// The make.fun grader runs this offline with no secrets; all it must do is
// hand over PREDICTED.json, the bind-by-receipt file that links this entry
// to the fresh predicted.gg agent racing live US equities paper markets
// across five NYSE sessions. The trading bot itself lives in node/bot.mjs
// and runs on our own machine.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const source = join(botDir, 'PREDICTED.json');
const target = join(outputDir, 'PREDICTED.json');

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(source, target);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`PREDICTED.json could not be copied from ${botDir}: ${message}`);
  process.exit(1);
}
console.log(`Summit Week Momentum: PREDICTED.json copied to ${target}`);
