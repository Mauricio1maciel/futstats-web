'use client';

import { Loader2, Play, Server, ShieldCheck, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { LEAGUE_CODES } from '@/config/leagues';
import { Pills } from '@/components/ui/Pills';
import { TopBar } from '@/components/ui/TopBar';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { buildEndpoint, requestApi } from '@/lib/api';
import { getOrCreateDeviceId } from '@/lib/auth';

type ActionResult = { loading: boolean; status?: number; text?: string };

// Resume a resposta para caber na tela (listas grandes viram só a contagem)
function formatResult(data: unknown) {
  if (data == null) return 'Sem resposta';
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return `OK: ${data.length} itens`;
  const error = (data as { error?: unknown }).error;
  if (error) return String(error);
  const text = JSON.stringify(data, (_key, value) => (Array.isArray(value) ? `[${value.length} itens]` : value), 2);
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

const inputClass =
  'w-full rounded-xl border border-line-2 bg-card-2 px-4 py-3.5 text-base text-ink outline-none placeholder:text-faint focus:border-accent';

// Sem conta de admin: o login é o mesmo da conta (canto superior direito da home)
function SignInHint() {
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <ShieldCheck size={36} className="text-faint" />
      <h2 className="mt-3 text-xl font-bold text-ink">Acesso de administrador</h2>
      <p className="mt-2 max-w-xs text-sm text-muted">Entre com a sua conta de administrador: o modo admin liga sozinho.</p>
      <Link href="/conta/" className="mt-6 flex w-full items-center justify-center rounded-xl bg-accent py-3.5 text-base font-bold text-white">
        Entrar
      </Link>
    </div>
  );
}

function AdminPanel() {
  const [league, setLeague] = useState(LEAGUE_CODES[0]);
  const [teamId, setTeamId] = useState('');
  const [results, setResults] = useState<Record<string, ActionResult>>({});

  const run = async (key: string, endpoint: string) => {
    setResults(prev => ({ ...prev, [key]: { loading: true } }));
    // Push de teste: vai para ESTE navegador (precisa estar com "Avisos de jogos" ativado)
    const options: RequestInit =
      endpoint === '/admin/push/test' ? { method: 'POST', body: JSON.stringify({ device_id: getOrCreateDeviceId() }) } : {};
    const result = await requestApi(endpoint, options);
    setResults(prev => ({
      ...prev,
      [key]: { loading: false, status: result?.status, text: result ? formatResult(result.data) : 'Falha na requisição' },
    }));
  };

  const action = (key: string, label: string, endpoint: string, disabled = false) => {
    const result = results[key];
    const isError = result?.status != null && result.status >= 400;
    return (
      <div key={key} className="mb-2.5">
        <button
          type="button"
          onClick={() => run(key, endpoint)}
          disabled={result?.loading || disabled}
          className="flex w-full items-center justify-between gap-3 rounded-xl border border-line-2 bg-card-2 px-4 py-3.5 text-left disabled:opacity-50"
        >
          <span className="text-sm font-semibold text-ink">{label}</span>
          {result?.loading ? <Loader2 size={16} className="animate-spin text-accent" /> : <Play size={16} className="text-accent" />}
        </button>
        {result && !result.loading && (
          <pre className={`mt-1.5 whitespace-pre-wrap break-words px-1 font-mono text-xs ${isError ? 'text-red-400' : 'text-muted'}`}>
            {result.status ? `[${result.status}] ` : ''}
            {result.text}
          </pre>
        )}
      </div>
    );
  };

  const sectionTitle = (text: string) => <h2 className="mb-3 mt-7 text-xs font-bold uppercase tracking-wider text-faint">{text}</h2>;

  return (
    <div>
      <div className="mx-auto mb-2 flex w-fit items-center gap-2 rounded-full border border-gold-2 px-4 py-1.5">
        <ShieldCheck size={16} className="text-gold-2" />
        <span className="text-sm font-bold text-gold-2">Modo admin</span>
      </div>

      {sectionTitle('Notificações')}
      {action('push-test', 'Enviar push de teste para este aparelho', '/admin/push/test')}

      {sectionTitle('Sincronizações gerais')}
      {action('sync-daily', 'Sincronização diária (background)', '/admin/sync-daily')}
      {action('sync-teams', 'Vincular times à ESPN', '/admin/sync-teams')}
      {action('image-bot', 'Ligar robô de fotos', '/admin/run-image-bot')}

      {sectionTitle('Por liga')}
      <Pills
        variant="outline"
        value={league}
        onChange={setLeague}
        options={LEAGUE_CODES.map(code => ({ value: code, label: code }))}
        className="-mx-4 mb-3 px-4"
        label="Liga"
      />
      {action(`matches-${league}`, 'Atualizar jogos', buildEndpoint('/matches', { league, update: 'true' }))}
      {action(`standings-${league}`, 'Recalcular classificação', buildEndpoint('/standings', { league, update: 'true' }))}
      {action(`stats-${league}`, 'Atualizar artilharia e assistências', buildEndpoint('/league/stats', { league, update: 'true' }))}
      {action(`teams-${league}`, 'Atualizar times', buildEndpoint('/teams', { league, update: 'true' }))}
      {action(`players-${league}`, 'Atualizar elencos', buildEndpoint('/players', { league, force_update: 'true' }))}
      {action(`force-sync-${league}`, 'Completar detalhes ESPN dos jogos passados', buildEndpoint('/admin/force-sync', { league }))}

      {sectionTitle('Elenco de um time (ESPN)')}
      <input
        inputMode="numeric"
        placeholder="ID do time"
        value={teamId}
        onChange={e => setTeamId(e.target.value.replace(/\D/g, ''))}
        className={`${inputClass} mb-2.5`}
      />
      {action(
        `team-espn-${league}`,
        `Atualizar elenco (${league})`,
        buildEndpoint('/team/players_espn', { teamID: teamId.trim(), league }),
        !teamId.trim(),
      )}

      <Link
        href="/conta/"
        className="mx-auto mt-8 flex w-fit items-center gap-2 rounded-xl border border-line-2 px-6 py-3 text-sm font-bold text-ink"
      >
        <UserRound size={18} />
        Minha conta (sair)
      </Link>
    </div>
  );
}

// Painel de admin: aberto pelo selo "Modo admin" da home ou pela tela da conta
export function AdminScreen() {
  const isAdmin = useIsAdmin();
  return (
    <div className="pb-[calc(40px+env(safe-area-inset-bottom))]">
      <TopBar
        title="Administração"
        right={
          <Link href="/servidor/" aria-label="Servidor da API" className="rounded-full p-2 text-muted active:bg-white/10">
            <Server size={22} />
          </Link>
        }
      />
      <div className="px-4 pt-4">{isAdmin ? <AdminPanel /> : <SignInHint />}</div>
    </div>
  );
}
