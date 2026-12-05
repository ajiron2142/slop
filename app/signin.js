// Signing in from the browser with OpenID Connect (authorization code + PKCE): no backend, no secret.
// GitLab and Microsoft 365 each use one. Tokens live in this tab's sessionStorage, so they're gone when
// the tab closes; the redirect address is this page's own.

// Seconds before a token expires that it's refreshed.
const EARLY = 60;

const base64url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// A JWT's claims, decoded but not checked: only for showing who's signed in and the nonce.
function claims(jwt) {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  } catch {
    return null;
  }
}

function read(key) {
  try {
    return JSON.parse(sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

function write(key, value) {
  if (value) {
    sessionStorage.setItem(key, JSON.stringify(value));
  } else {
    sessionStorage.removeItem(key);
  }
}

// `name` keeps this sign-in's tokens apart; `allowed`, when given, lists the only scopes a token may
// have. A token that can do more is refused and never kept, so a misconfigured app can't make this
// read-only app able to write.
export function createSignIn({ name, issuer, clientId, scope, allowed = null }) {
  const KEY = `${name}-tokens`;
  const PENDING = `${name}-pending`;
  issuer = issuer.replace(/\/+$/, '');
  const redirectUri = location.origin + location.pathname;
  let discovery = null;
  let refreshing = null;

  async function endpoints() {
    if (discovery) return discovery;
    const res = await fetch(`${issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`couldn't read the sign-in settings from ${issuer} (HTTP ${res.status})`);
    discovery = await res.json();
    return discovery;
  }

  async function postToken(params) {
    const res = await fetch((await endpoints()).token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...params }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error_description || body.error || `HTTP ${res.status}`);
    return body;
  }

  function save(body, previous = null) {
    const granted = String(body.scope ?? '').split(/\s+/).filter(Boolean);
    const extra = granted.filter((s) => allowed && !allowed.includes(s));
    if (extra.length) {
      write(KEY, null);
      throw new Error(`the token can do more than read (${extra.join(', ')}). ` +
        `Give the app only ${allowed.join(', ')}, then connect again.`);
    }
    const tokens = {
      access_token: body.access_token,
      id_token: body.id_token ?? previous?.id_token,
      refresh_token: body.refresh_token ?? previous?.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(body.expires_in ?? 0),
    };
    write(KEY, tokens);
    return tokens;
  }

  async function refresh() {
    const tokens = read(KEY);
    try {
      return save(await postToken({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, scope }),
        tokens);
    } catch (e) {
      write(KEY, null);
      throw e;
    }
  }

  return {
    signedIn: () => Boolean(read(KEY)),

    user() {
      const c = claims(read(KEY)?.id_token) ?? {};
      return c.preferred_username || c.email || c.name || '';
    },

    async signIn() {
      const verifier = random();
      const pending = { verifier, state: `${name}.${random()}`, nonce: random() };
      write(PENDING, pending);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope,
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: base64url(new Uint8Array(digest)),
        code_challenge_method: 'S256',
      });
      location.assign(`${(await endpoints()).authorization_endpoint}?${params}`);
    },

    // On the way back from the provider: swaps ?code= for tokens and tidies the address. Returns a
    // message when sign-in failed, '' otherwise (also when this page load isn't a return from it).
    async finishSignIn() {
      const url = new URL(location.href);
      const [code, state, error, why] = ['code', 'state', 'error', 'error_description']
        .map((p) => url.searchParams.get(p));
      if ((!code && !error) || !state?.startsWith(`${name}.`)) return '';
      const pending = read(PENDING);
      write(PENDING, null);
      for (const p of ['code', 'state', 'error', 'error_description', 'session_state', 'iss']) {
        url.searchParams.delete(p);
      }
      history.replaceState(null, '', url);
      // The state is checked first, so a link that only looks like a return can't put text on the page.
      const mismatch = "Sign-in failed: the reply didn't match this sign-in. Try again.";
      if (!pending || state !== pending.state) return mismatch;
      if (error) return `Sign-in failed: ${why || error}`;
      try {
        const tokens = save(await postToken({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: pending.verifier,
        }));
        const nonce = claims(tokens.id_token)?.nonce;
        if (nonce !== undefined && nonce !== pending.nonce) {
          write(KEY, null);
          return mismatch;
        }
        return '';
      } catch (e) {
        return `Sign-in failed: ${e.message}`;
      }
    },

    signOut: () => write(KEY, null),

    // The access token, refreshed when it's about to expire or when `force`d after a 401. Null when
    // signed out or when the refresh fails (which signs out).
    async token({ force = false } = {}) {
      let tokens = read(KEY);
      if (!tokens) return null;
      if (force || tokens.expires_at - EARLY <= Date.now() / 1000) {
        refreshing ??= refresh().finally(() => {
          refreshing = null;
        });
        try {
          tokens = await refreshing;
        } catch {
          return null;
        }
      }
      return tokens.access_token ?? null;
    },
  };
}
