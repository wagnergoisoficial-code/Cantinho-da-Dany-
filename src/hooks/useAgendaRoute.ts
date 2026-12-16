// Clientes fixas e cliques Comecei/Terminei da Agenda.
// - Lê do servidor ao abrir e a cada 60 s (só com a tela visível).
// - O clique aparece na hora (sem esperar a internet). Se faltar sinal na
//   casa, o clique fica guardado neste aparelho, com a hora certa, e é
//   enviado sozinho quando a internet voltar.
// - Nada aqui manda mensagem para cliente.
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../utils/apiClient';
import {
  applyVisitAction,
  sanitizeFixedClients,
  sanitizeVisits,
  visitKey,
  type DayStop,
  type FixedClient,
  type VisitAction,
  type VisitRecord,
} from '../../server/agendaRoute.ts';

const CACHE_KEY = 'dany_agenda_rota_v1';
const QUEUE_KEY = 'dany_agenda_rota_fila_v1';
const POLL_MS = 60_000;

interface PendingClick {
  dateKey: string;
  stop: Pick<DayStop, 'id' | 'name' | 'address' | 'time' | 'price' | 'durationMinutes'>;
  action: VisitAction;
  at: string;
}

export interface AgendaRouteState {
  fixedClients: FixedClient[];
  visits: Record<string, VisitRecord>;
  loading: boolean;
  error: string | null;
  pendingCount: number;
  saving: boolean;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // sem espaço: segue sem cópia local
  }
}

function applyQueue(visits: Record<string, VisitRecord>, queue: PendingClick[], by: string) {
  const out = { ...visits };
  for (const p of queue) {
    const k = visitKey(p.dateKey, p.stop.id);
    out[k] = applyVisitAction(out[k] || null, p.stop, p.dateKey, p.action, p.at, by);
  }
  return out;
}

async function readError(resp: Response, fallback: string) {
  const data = (await resp.json().catch(() => ({}))) as { error?: string };
  return data.error || fallback;
}

export function useAgendaRoute(userEmail: string | null) {
  const cached = readJson<{ fixedClients?: unknown; visits?: unknown }>(CACHE_KEY, {});
  const queueRef = useRef<PendingClick[]>(readJson<PendingClick[]>(QUEUE_KEY, []));
  const serverVisitsRef = useRef<Record<string, VisitRecord>>(sanitizeVisits(cached.visits));
  const flushingRef = useRef(false);
  const by = userEmail || '';

  const [state, setState] = useState<AgendaRouteState>(() => ({
    fixedClients: sanitizeFixedClients(cached.fixedClients),
    visits: applyQueue(sanitizeVisits(cached.visits), queueRef.current, by),
    loading: true,
    error: null,
    pendingCount: queueRef.current.length,
    saving: false,
  }));

  const takeSnapshot = useCallback(
    (payload: { fixedClients?: unknown; visits?: unknown }) => {
      const fixedClients = sanitizeFixedClients(payload.fixedClients);
      const visits = sanitizeVisits(payload.visits);
      serverVisitsRef.current = visits;
      writeJson(CACHE_KEY, { fixedClients, visits });
      setState((s) => ({
        ...s,
        fixedClients,
        visits: applyQueue(visits, queueRef.current, by),
        pendingCount: queueRef.current.length,
        loading: false,
        error: null,
      }));
    },
    [by]
  );

  const saveQueue = () => writeJson(QUEUE_KEY, queueRef.current);

  /** Manda os cliques guardados, em ordem. Para no 1º que falhar. */
  const flush = useCallback(async () => {
    if (flushingRef.current || queueRef.current.length === 0) return;
    flushingRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const next = queueRef.current[0];
        let resp: Response;
        try {
          resp = await apiFetch('/api/agenda-rota/visita', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(next),
          });
        } catch {
          setState((s) => ({ ...s, error: 'Sem internet: o clique ficou guardado e vai sozinho quando voltar.' }));
          return;
        }
        if (!resp.ok && resp.status !== 400) {
          setState((s) => ({ ...s, error: 'O servidor não respondeu: o clique ficou guardado e vai de novo em 1 min.' }));
          return;
        }
        queueRef.current = queueRef.current.slice(1);
        saveQueue();
        if (resp.ok) takeSnapshot(await resp.json());
      }
    } finally {
      flushingRef.current = false;
      setState((s) => ({ ...s, pendingCount: queueRef.current.length }));
    }
  }, [takeSnapshot]);

  const refresh = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/agenda-rota');
      if (!resp.ok) throw new Error(await readError(resp, 'Não consegui ler a rota agora.'));
      takeSnapshot(await resp.json());
      void flush();
    } catch (err) {
      setState((s) => ({
        ...s,
        loading: false,
        error: err instanceof Error ? err.message : 'Não consegui ler a rota agora.',
      }));
    }
  }, [takeSnapshot, flush]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [refresh]);

  /** Comecei / Terminei / Desfazer / Pular. Aparece na hora; envia em seguida. */
  const click = useCallback(
    (dateKey: string, stop: DayStop, action: VisitAction) => {
      const pending: PendingClick = {
        dateKey,
        stop: {
          id: stop.id,
          name: stop.name,
          address: stop.address,
          time: stop.time,
          price: stop.price,
          durationMinutes: stop.durationMinutes,
        },
        action,
        at: new Date().toISOString(),
      };
      queueRef.current = [...queueRef.current, pending];
      saveQueue();
      setState((s) => ({
        ...s,
        visits: applyQueue(serverVisitsRef.current, queueRef.current, by),
        pendingCount: queueRef.current.length,
      }));
      void flush();
      return pending.at;
    },
    [by, flush]
  );

  const saveClient = useCallback(
    async (client: Partial<FixedClient>) => {
      setState((s) => ({ ...s, saving: true }));
      try {
        const resp = await apiFetch('/api/agenda-rota/cliente', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client }),
        });
        if (!resp.ok) throw new Error(await readError(resp, 'Não consegui salvar a cliente fixa.'));
        takeSnapshot(await resp.json());
      } finally {
        setState((s) => ({ ...s, saving: false }));
      }
    },
    [takeSnapshot]
  );

  const removeClient = useCallback(
    async (id: string) => {
      setState((s) => ({ ...s, saving: true }));
      try {
        const resp = await apiFetch('/api/agenda-rota/cliente/apagar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        });
        if (!resp.ok) throw new Error(await readError(resp, 'Não consegui apagar a cliente fixa.'));
        takeSnapshot(await resp.json());
      } finally {
        setState((s) => ({ ...s, saving: false }));
      }
    },
    [takeSnapshot]
  );

  return { ...state, refresh, click, saveClient, removeClient };
}

export type AgendaRouteApi = ReturnType<typeof useAgendaRoute>;
