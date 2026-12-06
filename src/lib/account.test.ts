import { deleteAccount, login, refreshAccount, register, validateAccountForm } from './account';
import { fetchApi } from './api';
import { getAccountToken, getAccountUser, getGuestToken, switchAccountToken } from './auth';

type Call = { url: string; auth: string | null; body: Record<string, unknown> | null; method: string };

function mockFetch(handler: (url: string) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, auth: new Headers(init.headers).get('Authorization'), body: init.body ? JSON.parse(String(init.body)) : null, method: init.method || 'GET' });
      return handler(url);
    }),
  );
  return calls;
}

// Token de convidado no formato da API (JWT): dv = pedido com o segredo do aparelho
const guestJwt = ({ dv = true, expIn = 86400 }: { dv?: boolean; expIn?: number } = {}) =>
  `h.${btoa(JSON.stringify({ device_id: 'device-1', dv, exp: Math.floor(Date.now() / 1000) + expIn })).replace(/=+$/, '')}.s`;
const GUEST = guestJwt();

const json = (body: unknown, status = 200) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const user = { id: 7, email: 'ana@x.dev', display_name: 'Ana', role: 'user' };

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('jwt_token', GUEST);
  localStorage.setItem('device_id', 'device-1');
});
afterEach(() => vi.unstubAllGlobals());

describe('validação do formulário', () => {
  it('e-mail, senha de 8 a 72 e nome até 60', () => {
    expect(validateAccountForm({ email: 'ana', password: '12345678' })).toMatch(/e-mail/);
    expect(validateAccountForm({ email: 'ana@x.dev', password: '1234567' })).toMatch(/8/);
    expect(validateAccountForm({ email: 'ana@x.dev', password: 'x'.repeat(73) })).toMatch(/72/);
    expect(validateAccountForm({ email: 'ana@x.dev', password: '12345678', name: 'n'.repeat(61) })).toMatch(/60/);
    expect(validateAccountForm({ email: ' ana@x.dev ', password: '12345678', name: 'Ana' })).toBeNull();
  });
});

describe('entrar e criar conta', () => {
  it('manda o device_id e o token de convidado do aparelho; guarda só o token da conta', async () => {
    const calls = mockFetch(() => json({ token: 'acc-1', type: 'user', role: 'user', user }, 201));
    expect(await register('ana@x.dev', 'senha-forte', 'Ana')).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ method: 'POST', auth: `Bearer ${GUEST}`, body: { email: 'ana@x.dev', password: 'senha-forte', display_name: 'Ana', device_id: 'device-1' } });
    expect(getAccountToken()).toBe('acc-1');
    expect(getAccountUser()).toEqual(user);
    expect(getGuestToken()).toBe(GUEST); // guardado para quando sair
    expect(JSON.stringify(localStorage)).not.toContain('senha-forte');
  });

  it('token de convidado vencido ou sem o segredo do aparelho: pede outro antes de entrar', async () => {
    for (const old of [guestJwt({ expIn: -60 }), guestJwt({ dv: false }), 'nao-e-jwt']) {
      localStorage.setItem('jwt_token', old);
      const fresh = guestJwt();
      const calls = mockFetch(url => (url.endsWith('/auth/guest') ? json({ token: fresh }) : json({ token: 'acc-1', user })));
      expect(await login('ana@x.dev', 'senha-forte')).toEqual({ ok: true });
      expect(calls.map(c => c.url.split('/').pop())).toEqual(['guest', 'login']);
      expect(calls[0].body).toMatchObject({ device_id: 'device-1', device_secret: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(calls[1].auth).toBe(`Bearer ${fresh}`);
      switchAccountToken(null);
    }
  });

  it('403 no login: pede um token de convidado novo e repete', async () => {
    const fresh = guestJwt({ expIn: 7200 });
    const calls = mockFetch(url => {
      if (url.endsWith('/auth/guest')) return json({ token: fresh });
      return calls.filter(c => c.url.endsWith('/auth/login')).length === 1 ? json({ error: 'x' }, 403) : json({ token: 'acc-1', user });
    });
    expect(await login('ana@x.dev', 'senha-forte')).toEqual({ ok: true });
    expect(calls.map(c => c.url.split('/').pop())).toEqual(['login', 'guest', 'login']);
    expect(calls[2].auth).toBe(`Bearer ${fresh}`);
  });

  it('mensagens dos erros da API', async () => {
    mockFetch(() => json({ error: 'x' }, 409));
    expect(await register('ana@x.dev', 'senha-forte', '')).toEqual({ ok: false, error: 'Já existe uma conta com este e-mail' });
    mockFetch(() => json({ error: 'x' }, 401));
    expect(await login('ana@x.dev', 'errada123')).toEqual({ ok: false, error: 'E-mail ou senha incorretos' });
    mockFetch(() => json({ error: 'x' }, 429));
    expect(await login('ana@x.dev', 'errada123')).toEqual({ ok: false, error: 'Muitas tentativas, tente em alguns segundos' });
    expect(getAccountToken()).toBeNull();
  });
});

describe('logado', () => {
  beforeEach(() => switchAccountToken({ token: 'acc-1', user }));

  it('as rotas usam o token da conta', async () => {
    const calls = mockFetch(() => json({ matches: [] }));
    await fetchApi('/push/subscriptions', {}, { guestOnly: true });
    expect(calls[0].auth).toBe('Bearer acc-1');
  });

  it('refresh troca o token; 401 volta ao convidado', async () => {
    mockFetch(() => json({ token: 'acc-2', user }));
    await refreshAccount();
    expect(getAccountToken()).toBe('acc-2');
    mockFetch(() => json({ error: 'expirado' }, 401));
    await refreshAccount();
    expect(getAccountToken()).toBeNull();
  });

  it('token da conta recusado numa rota qualquer: volta ao convidado e repete', async () => {
    const calls = mockFetch(() => (calls.length === 1 ? json({ error: 'x' }, 401) : json(['2026'])));
    expect(await fetchApi('/seasons?league=ACC')).toEqual(['2026']);
    expect(calls.map(c => c.auth)).toEqual(['Bearer acc-1', `Bearer ${GUEST}`]);
    expect(getAccountToken()).toBeNull();
  });

  it('conta recusada e o token de convidado guardado também vencido: pede outro e repete', async () => {
    const fresh = guestJwt({ expIn: 7200 });
    const calls = mockFetch(url => {
      if (url.endsWith('/auth/guest')) return json({ token: fresh });
      return calls[calls.length - 1].auth === `Bearer ${fresh}` ? json(['2026']) : json({ error: 'x' }, 401);
    });
    expect(await fetchApi('/seasons?league=ACC2')).toEqual(['2026']);
    expect(calls.map(c => c.auth)).toEqual(['Bearer acc-1', `Bearer ${GUEST}`, null, `Bearer ${fresh}`]);
  });

  it('apagar: 401 = senha incorreta; 204 volta ao convidado', async () => {
    mockFetch(() => json({ error: 'x' }, 401));
    expect(await deleteAccount('errada')).toEqual({ ok: false, error: 'Senha incorreta' });
    expect(getAccountToken()).toBe('acc-1');
    const calls = mockFetch(() => new Response(null, { status: 204 }));
    expect(await deleteAccount('senha-forte')).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ method: 'DELETE', auth: 'Bearer acc-1', body: { password: 'senha-forte' } });
    expect(getAccountToken()).toBeNull();
  });
});
