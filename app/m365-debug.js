// Temporary: which Microsoft 365 permission an organization keeps for admins (m365-debug.html).
// Each button opens Microsoft's sign-in in a small window, asking for one permission (or all of
// slop's at once), coming back to the app's own address, the redirect URI the app registration
// already has. The app there ignores the return (its state isn't the sign-in's), and this page reads
// the answer from the window's address: a code means the permission was granted, an error is shown
// as Microsoft gave it. The code is never exchanged, so no token is fetched or kept.
//
// To remove it: delete m365-debug.html, this file, styles/m365-debug.css and its check in tests/suites/m365.mjs.

import { loadSettings } from './storage.js';
import { PERMISSIONS } from './m365.js';

const LOGIN = 'https://login.microsoftonline.com';
const back = new URL('./', location.href).href; // the app's address: the registered redirect URI
const ASKS = [...PERMISSIONS.map((p) => [p]), PERMISSIONS];
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

const settings = await loadSettings();
const tenant = String(settings.m365Tenant ?? '').trim();
const clientId = String(settings.m365ClientId ?? '').trim();
document.getElementById('back').textContent = back;
document.getElementById('ids').textContent = tenant && clientId
  ? `Tenant ${tenant}, client ${clientId}.`
  : 'No tenant and client ID yet: fill them in under Microsoft 365 in the chat\'s Settings first.';

const rows = document.getElementById('rows');
for (const scopes of ASKS) {
  const tr = document.createElement('tr');
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: scopes.length > 1 ? 'All four (what slop asks for)' : scopes[0] });
  button.disabled = !tenant || !clientId;
  const out = document.createElement('td');
  out.className = 'result';
  const first = document.createElement('td');
  first.append(button);
  tr.append(first, out);
  rows.append(tr);
  button.addEventListener('click', () => check(scopes, out));
}

async function check(scopes, out) {
  const win = window.open('', 'm365-debug', 'width=520,height=720'); // opened at once, so it isn't blocked
  if (!win) { out.textContent = 'The browser blocked the sign-in window; allow pop-ups for this page.'; return; }
  const state = `m365debug.${random()}`;
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(random()))));
  const url = new URL(`${LOGIN}/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`);
  for (const [k, v] of Object.entries({ client_id: clientId, response_type: 'code', redirect_uri: back, response_mode: 'query', scope: ['openid', 'profile', 'offline_access', ...scopes].join(' '),
    state, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(k, v);
  out.className = 'result';
  out.textContent = 'Waiting for the sign-in window…';
  win.location.href = url.href;
  const timer = setInterval(() => {
    if (win.closed) { clearInterval(timer); show(out, null); return; }
    let at;
    try { at = new URL(win.location.href); } catch { return; } // still at Microsoft
    if (at.origin !== location.origin || at.searchParams.get('state') !== state) return;
    clearInterval(timer);
    win.close();
    show(out, at.searchParams);
  }, 250);
}

function show(out, params) {
  if (!params) {
    out.className = 'result no';
    out.textContent = 'Closed without an answer. If it said "Need admin approval", this one needs an admin.';
  } else if (params.get('code')) {
    out.className = 'result ok';
    out.textContent = 'Granted: you can use this one.';
  } else {
    out.className = 'result no';
    out.textContent = `Refused: ${params.get('error') ?? 'no reason'}${params.get('error_description') ? `: ${params.get('error_description')}` : ''}`;
  }
}
