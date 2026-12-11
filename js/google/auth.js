// Google sign-in with Google Identity Services (token model). The access token lives in
// memory and in this tab's sessionStorage only (cleared when the tab closes), and expires
// after an hour. Viewers can sign in read-only.
import { CONFIG } from '../config.js';

const KEY = 'kuwenta.session';
let token = null;
let expiresAt = 0;
let scopeMode = 'full';

export function restoreSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (s && s.expiresAt > Date.now() + 60_000) ({ token, expiresAt, mode: scopeMode } = s);
  } catch { /* ignore */ }
  return isSignedIn();
}

export const isSignedIn = () => Boolean(token) && Date.now() < expiresAt - 30_000;
export const isReadOnlySession = () => scopeMode === 'readonly';

function waitForGis(timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function poll() {
      if (window.google?.accounts?.oauth2) resolve(window.google.accounts.oauth2);
      else if (Date.now() - started > timeoutMs) reject(new Error('Google sign-in did not load. Check your connection or any ad/script blocker.'));
      else setTimeout(poll, 100);
    })();
  });
}

// Must be called from a click (it opens Google's popup).
export async function signIn(clientId, { readonly = false } = {}) {
  if (!clientId) throw new Error('Add your Google OAuth client ID on the Settings page first.');
  const oauth2 = await waitForGis();
  const scope = readonly ? CONFIG.scopes.readonly : CONFIG.scopes.full;
  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope,
      callback: (resp) => {
        if (resp.error) return reject(new Error(resp.error_description || resp.error));
        if (!oauth2.hasGrantedAllScopes(resp, scope)) return reject(new Error('Google Sheets access was not granted, so Kuwenta cannot read your sheet.'));
        token = resp.access_token;
        expiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
        scopeMode = readonly ? 'readonly' : 'full';
        sessionStorage.setItem(KEY, JSON.stringify({ token, expiresAt, mode: scopeMode }));
        resolve(token);
      },
      error_callback: (err) => reject(new Error(err?.type === 'popup_closed' ? 'Sign-in window was closed.' : (err?.message || 'Sign-in failed.'))),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

export function getToken() {
  if (isSignedIn()) return token;
  const e = new Error('Your Google session expired. Sign in again.');
  e.code = 'signed-out';
  throw e;
}

export function signOut() {
  const t = token;
  token = null;
  expiresAt = 0;
  sessionStorage.removeItem(KEY);
  if (t && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(t, () => {});
}
