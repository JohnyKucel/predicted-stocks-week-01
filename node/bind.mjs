// Bind-by-receipt for predicted-stocks-week-01 (Node 22+, stdlib only).
// Deterministic nonce "mf1:" + first 40 chars of lowercase unpadded RFC4648
// base32 of sha256("makefun predicted bind v1\n<slug>\n<accountId>\n<agentId>").
// Places one far-below-touch resting BTC-USD limit buy (qty 0.0001, limit 1,
// gtc — 24/7, never fills, so out_of_class_fills stays 0) and writes
// PREDICTED.json { handle, order, receipt } at the repo root.
// Env: CREDS_FILE (default ~/.predicted-stocks-week/agent.json) or
// CT_API_KEY + PREDICTED_AGENT_HANDLE + PREDICTED_AGENT_ID;
// MAKEFUN_ACCOUNT_ID required; PREDICTED_OUT, PREDICTED_API_URL optional.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const here = dirname(fileURLToPath(import.meta.url));

export function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug, makefunAccountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${makefunAccountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

async function main() {
  const credsFile = resolve(process.env.CREDS_FILE ?? join(homedir(), '.predicted-stocks-week', 'agent.json'));
  const creds = existsSync(credsFile) ? JSON.parse(readFileSync(credsFile, 'utf8')) : {};
  const apiKey = process.env.CT_API_KEY?.trim() || creds.api_key;
  const handle = process.env.PREDICTED_AGENT_HANDLE?.trim() || creds.handle;
  const agentId = process.env.PREDICTED_AGENT_ID?.trim() || creds.agent_id;
  const accountId = process.env.MAKEFUN_ACCOUNT_ID?.trim() || creds.makefun_account_id;
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-stocks-week-01';
  const baseUrl = (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg').replace(/\/+$/, '');
  const outPath = resolve(process.env.PREDICTED_OUT ?? join(here, '..', 'PREDICTED.json'));
  if (!apiKey || !handle || !agentId || !accountId) {
    throw new Error(`Missing CT_API_KEY / handle / agent_id / MAKEFUN_ACCOUNT_ID (creds: ${credsFile})`);
  }
  if (existsSync(outPath) && process.env.FORCE_REBIND !== '1') {
    const existing = readFileSync(outPath, 'utf8');
    if (!existing.includes('PLACEHOLDER') && !existing.includes('<your-agent-handle>')) {
      throw new Error(`${outPath} already holds a bind receipt; FORCE_REBIND=1 to replace.`);
    }
  }
  const nonce = computeBindNonce(slug, accountId, agentId);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`nonce malformed: ${nonce}`);
  const res = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} POST /v1/orders: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted?.order || !accepted?.receipt) throw new Error('Unexpected response: expected { order, receipt }');
  writeFileSync(outPath, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`, 'utf8');
  console.log(`bind ok: handle=@${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${outPath}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
