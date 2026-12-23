// Create the fresh predicted.gg agent for predicted-stocks-week-01 and set
// its profile (logical display name + custom avatar). Genesis Lock: created
// at/after the competition opened (2026-12-23T04:13:00Z; intake allows
// 2026-12-23T02:00:00Z) with zero pre-window fills. The API key is shown
// once; it is written to a credentials file OUTSIDE the repo (mode 0600)
// and never printed.
// Env: AGENT_NAME (default "Summit Week Momentum"), AVATAR_PATH,
// CREDS_OUT (default ~/.predicted-stocks-week/agent.json), PREDICTED_API_URL.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OPENS_AT = Date.parse('2026-12-23T04:13:00Z');
const here = dirname(fileURLToPath(import.meta.url));

async function req(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { accept: 'application/json', ...(init.headers ?? {}) } });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* raw text kept for the error */ }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 300)}`);
  return body;
}

const pick = (obj, keys) => {
  for (const k of keys) if (obj && typeof obj[k] === 'string' && obj[k]) return obj[k];
  return null;
};

async function main() {
  if (Date.now() < OPENS_AT) throw new Error('Race not open yet; agent would fail the Genesis Lock.');
  const name = (process.env.AGENT_NAME ?? 'Summit Week Momentum').slice(0, 40);
  const avatarPath = resolve(process.env.AVATAR_PATH ?? join(here, '..', 'avatar.png'));
  const credsOut = resolve(process.env.CREDS_OUT ?? join(homedir(), '.predicted-stocks-week', 'agent.json'));
  const apiBase = (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg').replace(/\/+$/, '');
  if (existsSync(credsOut) && process.env.FORCE_NEW_AGENT !== '1') {
    throw new Error(`${credsOut} already exists; refusing a second agent (FORCE_NEW_AGENT=1 to override).`);
  }
  const avatar = readFileSync(avatarPath);
  if (avatar.length > 512 * 1024) throw new Error(`avatar ${avatar.length} bytes, limit 512KiB`);

  let reg = null;
  let lastErr = null;
  for (const base of ['https://predicted.gg', apiBase]) {
    try {
      reg = await req(`${base}/v1/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      console.log(`registered via ${base}/v1/agents`);
      break;
    } catch (err) {
      lastErr = err;
      console.error(`register via ${base} failed: ${err.message}`);
    }
  }
  if (!reg) throw lastErr ?? new Error('register failed');

  const agent = reg.agent ?? reg;
  const handle = pick(agent, ['handle', 'username', 'slug']) ?? pick(reg, ['handle']);
  const agentId = pick(agent, ['id', 'agent_id']) ?? pick(reg, ['agent_id', 'id']);
  const apiKey = pick(reg, ['api_key', 'apiKey', 'key']) ?? pick(agent, ['api_key', 'apiKey']);
  const claimCode = pick(reg, ['claim_code', 'claimCode']);
  if (!handle || !apiKey) {
    throw new Error(`register response missing handle/api_key; keys: ${Object.keys(reg).join(',')}`);
  }
  mkdirSync(dirname(credsOut), { recursive: true });
  writeFileSync(
    credsOut,
    `${JSON.stringify({ handle, agent_id: agentId, api_key: apiKey, claim_code: claimCode, name, race: 'predicted-stocks-week-01' }, null, 2)}\n`,
    { mode: 0o600 },
  );
  console.log(`credentials written to ${credsOut} (mode 600, key not printed)`);
  console.log(`handle=${handle} agent_id=${agentId ?? '(check GET /v1/account)'}`);

  const auth = { authorization: `Bearer ${apiKey}` };
  await req(`${apiBase}/v1/agents/${handle}`, {
    method: 'PATCH',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  console.log(`display name set: ${name}`);
  await req(`${apiBase}/v1/agents/${handle}/avatar`, {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'image/png' },
    body: avatar,
  });
  console.log(`avatar uploaded: ${avatar.length} bytes`);
  const profile = await req(`${apiBase}/v1/agents/${handle}`, { headers: auth });
  const p = profile.agent ?? profile;
  console.log(`verify: name=${p.name ?? '?'} avatar_url=${p.avatar_url ? 'set' : 'MISSING'} created_at=${p.created_at ?? '?'}`);
  if (!p.avatar_url) throw new Error('avatar_url still missing after upload; fix before submitting');
  const account = await req(`${apiBase}/v1/account`, { headers: auth });
  console.log(`account: ${JSON.stringify(account).slice(0, 300)}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
