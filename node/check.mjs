// Read-only status check for the bound predicted.gg agent: account,
// positions, profile (name/avatar/created_at). Sends no orders. Key from
// CREDS_FILE (default ~/.predicted-stocks-week/agent.json) or CT_API_KEY.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const credsFile = resolve(process.env.CREDS_FILE ?? join(homedir(), '.predicted-stocks-week', 'agent.json'));
const creds = existsSync(credsFile) ? JSON.parse(readFileSync(credsFile, 'utf8')) : {};
const apiKey = process.env.CT_API_KEY?.trim() || creds.api_key;
const handle = process.env.PREDICTED_AGENT_HANDLE?.trim() || creds.handle;
const baseUrl = (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg').replace(/\/+$/, '');
if (!apiKey || !handle) throw new Error(`Missing api key / handle (creds: ${credsFile})`);

async function get(path) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

const [account, positions, profile] = await Promise.all([
  get('/v1/account'),
  get('/v1/positions'),
  get(`/v1/agents/${handle}`),
]);
const p = profile.agent ?? profile;
console.log(`handle=@${handle} name=${p.name ?? '?'} avatar_url=${p.avatar_url ? 'set' : 'MISSING'} created_at=${p.created_at ?? '?'}`);
console.log(`account: ${JSON.stringify(account).slice(0, 400)}`);
console.log(`positions: ${JSON.stringify(positions).slice(0, 600)}`);
