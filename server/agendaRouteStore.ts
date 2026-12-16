// Onde ficam as clientes fixas e os cliques Comecei/Terminei: um documento só,
// Firestore serverOnly/agendaRoute (o navegador não lê nem grava direto; tudo
// passa pela API com login). Assim não precisa mexer nas regras do Firestore,
// e cada abertura da Agenda custa 1 leitura. Sem Firestore (teste local),
// fica na memória do servidor.

import type { Firestore } from 'firebase-admin/firestore';
import {
  MAX_FIXED_CLIENTS,
  applyVisitAction,
  nyDateKey,
  pruneVisits,
  sanitizeFixedClient,
  sanitizeFixedClients,
  sanitizeVisits,
  visitKey,
  type DayStop,
  type FixedClient,
  type VisitAction,
  type VisitRecord,
} from './agendaRoute.ts';

export interface AgendaRouteSnapshot {
  fixedClients: FixedClient[];
  visits: Record<string, VisitRecord>;
  updatedAt: string | null;
}

export interface AgendaRouteStore {
  load(): Promise<AgendaRouteSnapshot>;
  upsertClient(raw: unknown): Promise<{ snap: AgendaRouteSnapshot; client: FixedClient }>;
  removeClient(id: string): Promise<AgendaRouteSnapshot>;
  visit(
    dateKey: string,
    stop: Pick<DayStop, 'id' | 'name' | 'address' | 'time' | 'price' | 'durationMinutes'>,
    action: VisitAction,
    at: string,
    by: string
  ): Promise<{ snap: AgendaRouteSnapshot; visit: VisitRecord }>;
}

const DOC_PATH = ['serverOnly', 'agendaRoute'] as const;

function empty(): AgendaRouteSnapshot {
  return { fixedClients: [], visits: {}, updatedAt: null };
}

function fromData(data: Record<string, unknown> | undefined): AgendaRouteSnapshot {
  if (!data) return empty();
  return {
    fixedClients: sanitizeFixedClients(data.fixedClients),
    visits: sanitizeVisits(data.visits),
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
  };
}

export function createAgendaRouteStore(getDb: () => Firestore | null): AgendaRouteStore {
  let memory: AgendaRouteSnapshot = empty();

  async function mutate(
    change: (snap: AgendaRouteSnapshot) => AgendaRouteSnapshot
  ): Promise<AgendaRouteSnapshot> {
    const db = getDb();
    if (!db) {
      memory = change(structuredClone(memory));
      return memory;
    }
    const ref = db.collection(DOC_PATH[0]).doc(DOC_PATH[1]);
    return db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      const next = change(fromData(doc.exists ? (doc.data() as Record<string, unknown>) : undefined));
      next.visits = pruneVisits(next.visits, nyDateKey());
      next.updatedAt = new Date().toISOString();
      tx.set(ref, {
        fixedClients: next.fixedClients,
        visits: next.visits,
        updatedAt: next.updatedAt,
      });
      return next;
    });
  }

  return {
    async load() {
      const db = getDb();
      if (!db) return structuredClone(memory);
      const doc = await db.collection(DOC_PATH[0]).doc(DOC_PATH[1]).get();
      return fromData(doc.exists ? (doc.data() as Record<string, unknown>) : undefined);
    },

    async upsertClient(raw) {
      const now = new Date().toISOString();
      const clean = sanitizeFixedClient({ ...(raw as object), updatedAt: now });
      if (!clean) throw Object.assign(new Error('Falta nome, endereço, dia ou horário.'), { statusCode: 400 });
      let saved = clean;
      const snap = await mutate((s) => {
        const idx = s.fixedClients.findIndex((c) => c.id === clean.id);
        if (idx >= 0) {
          saved = { ...clean, createdAt: s.fixedClients[idx].createdAt };
          s.fixedClients[idx] = saved;
        } else {
          if (s.fixedClients.length >= MAX_FIXED_CLIENTS) {
            throw Object.assign(new Error(`No máximo ${MAX_FIXED_CLIENTS} clientes fixas.`), { statusCode: 400 });
          }
          saved = { ...clean, createdAt: now };
          s.fixedClients.push(saved);
        }
        return s;
      });
      return { snap, client: saved };
    },

    async removeClient(id) {
      return mutate((s) => {
        s.fixedClients = s.fixedClients.filter((c) => c.id !== id);
        return s;
      });
    },

    async visit(dateKey, stop, action, at, by) {
      let result: VisitRecord | null = null;
      const snap = await mutate((s) => {
        const key = visitKey(dateKey, stop.id);
        result = applyVisitAction(s.visits[key] || null, stop, dateKey, action, at, by);
        s.visits[key] = result;
        return s;
      });
      return { snap, visit: result as unknown as VisitRecord };
    },
  };
}
