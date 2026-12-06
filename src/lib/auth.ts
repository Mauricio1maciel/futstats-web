import { fetchWithTimeout, parseBody } from './http';
import { storageGet, storageRemove, storageSet } from './storage';

const DEVICE_ID_KEY = 'device_id';
const DEVICE_SECRET_KEY = 'device_secret';
const GUEST_TOKEN_KEY = 'jwt_token';

// =========================================================================
// Convidado: um device_id por navegador e um token de 30 dias
// =========================================================================

function randomUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Safari antigo (< 15.4) não tem randomUUID
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getOrCreateDeviceId() {
  let deviceId = storageGet(DEVICE_ID_KEY);
  if (!deviceId) {
    deviceId = randomUUID();
    storageSet(DEVICE_ID_KEY, deviceId);
  }
  return deviceId;
}

// Segredo do aparelho (docs/API.md, "Segredo do aparelho"): vai junto com o device_id em todo
// /auth/guest e prova que o pedido vem deste navegador. Quem só sabe o device_id não ganha token
function getOrCreateDeviceSecret() {
  let secret = storageGet(DEVICE_SECRET_KEY);
  if (!secret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    secret = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    storageSet(DEVICE_SECRET_KEY, secret);
  }
  return secret;
}

// A API recusou o par device_id + segredo (o device_id já é de outro aparelho): começa outro
function resetDevice() {
  storageRemove(DEVICE_ID_KEY);
  storageRemove(DEVICE_SECRET_KEY);
  storageRemove(GUEST_TOKEN_KEY);
}

export const getGuestToken = () => storageGet(GUEST_TOKEN_KEY);

// O que interessa do token (JWT): quando vence, se saiu com o segredo do aparelho (convidado)
// e o papel (conta). Só serve para a tela: quem confere a assinatura e decide é a API
function tokenClaims(token: string): { exp?: number; dv?: boolean; role?: string } | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload + '='.repeat((4 - (payload.length % 4)) % 4)));
  } catch {
    return null;
  }
}

/**
 * O token de convidado serve para ligar o aparelho a uma conta (login, cadastro): foi pedido
 * com o segredo do aparelho e não vence no próximo minuto. Quem fica logado mais de 30 dias
 * volta com um token de convidado vencido, que a API recusaria com 403
 */
export function guestTokenCanLink(token: string | null) {
  const claims = token ? tokenClaims(token) : null;
  return !!claims?.dv && typeof claims.exp === 'number' && claims.exp * 1000 > Date.now() + 60_000;
}

export const clearGuestToken = () => storageRemove(GUEST_TOKEN_KEY);

// Várias telas pedem dados ao mesmo tempo: todas esperam a MESMA chamada a /auth/guest
let guestAuthInFlight: Promise<string | null> | null = null;

export function authenticateGuest(baseUrl: string) {
  if (!guestAuthInFlight) {
    guestAuthInFlight = requestGuestToken(baseUrl).finally(() => {
      guestAuthInFlight = null;
    });
  }
  return guestAuthInFlight;
}

async function requestGuestToken(baseUrl: string): Promise<string | null> {
  try {
    const send = () =>
      fetchWithTimeout(`${baseUrl}/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: getOrCreateDeviceId(), device_secret: getOrCreateDeviceSecret() }),
      });
    let response = await send();
    if (response.status === 403) {
      // O device_id já tem outro segredo registrado: este navegador vira um aparelho novo
      resetDevice();
      response = await send();
    }
    if (!response.ok) return null;
    const data = (await parseBody(response)) as { token?: string } | null;
    if (!data?.token) return null;
    storageSet(GUEST_TOKEN_KEY, data.token);
    return data.token;
  } catch {
    // A falha aparece no aviso de rede da requisição que pediu o token
    return null;
  }
}

// =========================================================================
// Conta de usuário (e-mail + senha). Guarda só o token e os dados da conta, nunca a senha.
// O token de convidado continua guardado: é para ele que se volta ao sair
// =========================================================================

const ACCOUNT_TOKEN_KEY = 'account_token';
const ACCOUNT_USER_KEY = 'account_user';

export type AccountUser = { id: number; email: string; display_name?: string; role?: string };
export type AccountSession = { token: string; user: AccountUser };

export const getAccountToken = () => storageGet(ACCOUNT_TOKEN_KEY);

export function getAccountUser(): AccountUser | null {
  try {
    return JSON.parse(storageGet(ACCOUNT_USER_KEY) || 'null') as AccountUser | null;
  } catch {
    return null;
  }
}

const accountListeners = new Set<(renew: boolean) => void>();

/** Avisado a cada troca de token. renew = só renovou (refresh, /me): a conta é a mesma */
export function subscribeAccount(listener: (renew: boolean) => void) {
  accountListeners.add(listener);
  return () => {
    accountListeners.delete(listener);
  };
}

// A ÚNICA função que troca o token da conta. session null = volta ao convidado.
// renew: só renovou o token ou os dados (refresh, /me): quem depende da conta não recarrega
export function switchAccountToken(session: AccountSession | null, { renew = false } = {}) {
  if (session) {
    storageSet(ACCOUNT_TOKEN_KEY, session.token);
    storageSet(ACCOUNT_USER_KEY, JSON.stringify(session.user));
  } else {
    storageRemove(ACCOUNT_TOKEN_KEY);
    storageRemove(ACCOUNT_USER_KEY);
  }
  accountListeners.forEach(listener => listener(renew));
}

// =========================================================================
// Admin: é uma conta com o papel "admin". Entra pela mesma tela da conta (/conta), com o mesmo
// token, e o modo admin liga sozinho. O papel lido aqui só decide o que a tela mostra: a API
// confere o papel dentro do token assinado em cada rota de admin
// =========================================================================

// Token de admin separado, de antes do login único: não vale mais
const LEGACY_ADMIN_TOKEN_KEY = 'admin_jwt_token';
storageRemove(LEGACY_ADMIN_TOKEN_KEY);

/** O token da conta, se ela é de admin (null para convidado e conta comum) */
export function getAdminToken() {
  const token = getAccountToken();
  return token && tokenClaims(token)?.role === 'admin' ? token : null;
}

export const isAdminLoggedIn = () => !!getAdminToken();

export function subscribeAdmin(listener: () => void) {
  const unsubscribe = subscribeAccount(() => listener());
  // Entrou ou saiu em outra aba do mesmo navegador
  const onStorage = (event: StorageEvent) => {
    if (event.key === ACCOUNT_TOKEN_KEY || event.key === null) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    unsubscribe();
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}
