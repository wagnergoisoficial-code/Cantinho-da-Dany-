// Clientes fixas: a Dany anota uma vez (dia, horário, frequência, preço,
// entrada) e a Rota do dia monta os dias sozinha.
import React, { useMemo, useState } from 'react';
import { Pause, Pencil, Play, Plus, Repeat, Trash2 } from 'lucide-react';
import {
  FREQUENCY_LABEL,
  WEEKDAY_LABEL,
  formatMinutes,
  nextOccurrences,
  nyDateKey,
  timeStatsFor,
  type FixedClient,
  type FixedFrequency,
} from '../../server/agendaRoute.ts';
import type { AgendaRouteApi } from '../hooks/useAgendaRoute';

interface Draft {
  id: string;
  name: string;
  phone: string;
  address: string;
  weekday: number;
  time: string;
  frequency: FixedFrequency;
  startDate: string;
  price: string;
  durationMinutes: number;
  entryNote: string;
  active: boolean;
}

function newId(): string {
  return `fx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function emptyDraft(): Draft {
  return {
    id: newId(),
    name: '',
    phone: '',
    address: '',
    weekday: 1,
    time: '09:00',
    frequency: 'semanal',
    startDate: nyDateKey(),
    price: '',
    durationMinutes: 180,
    entryNote: '',
    active: true,
  };
}

function toDraft(c: FixedClient): Draft {
  return { ...c, price: c.price ? String(c.price) : '' };
}

function shortDate(dateKey: string): string {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}

const DURATIONS = [90, 120, 150, 180, 210, 240, 300, 360, 420, 480];

export const FixedClientsPanel: React.FC<{ route: AgendaRouteApi }> = ({ route }) => {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const today = nyDateKey();

  const clients = useMemo(
    () =>
      [...route.fixedClients].sort(
        (a, b) => Number(b.active) - Number(a.active) || a.weekday - b.weekday || a.time.localeCompare(b.time)
      ),
    [route.fixedClients]
  );

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setError(null);
    if (!draft.name.trim() || !draft.address.trim()) {
      setError('Coloque o nome e o endereço completo (rua, cidade).');
      return;
    }
    try {
      await route.saveClient({
        ...draft,
        price: Number(String(draft.price).replace(',', '.')) || 0,
      });
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não consegui salvar.');
    }
  };

  const toggleActive = async (c: FixedClient) => {
    setError(null);
    try {
      await route.saveClient({ ...c, active: !c.active });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não consegui salvar.');
    }
  };

  const remove = async (id: string) => {
    setError(null);
    try {
      await route.removeClient(id);
      setConfirmDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não consegui apagar.');
    }
  };

  const field = 'w-full h-11 px-3 rounded-xl border border-slate-300 text-base text-slate-900 bg-white';
  const label = 'block text-sm font-medium text-slate-700 mb-1';

  return (
    <section className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Repeat className="w-5 h-5 text-[#0B6273]" /> Clientes fixas
          </h3>
          <p className="text-sm text-slate-600">
            Anote uma vez. A Rota do dia coloca a cliente nos dias certos sozinha.
          </p>
        </div>
        {!draft && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setDraft(emptyDraft());
            }}
            className="h-11 px-4 rounded-xl bg-[#0B6273] text-white text-sm font-bold inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" /> Nova cliente fixa
          </button>
        )}
      </div>

      {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">{error}</p>}

      {draft && (
        <form onSubmit={save} className="rounded-2xl border border-[#BFDDE3] bg-[#F5FAFB] p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={label}>Nome</label>
              <input className={field} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Ex: Maria Silva" />
            </div>
            <div>
              <label className={label}>Telefone (opcional)</label>
              <input className={field} value={draft.phone} inputMode="tel" onChange={(e) => setDraft({ ...draft, phone: e.target.value })} placeholder="(203) 555-0100" />
            </div>
          </div>
          <div>
            <label className={label}>Endereço completo</label>
            <input className={field} value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} placeholder="Ex: 12 Oak St, Norwalk, CT 06850" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className={label}>Dia</label>
              <select className={field} value={draft.weekday} onChange={(e) => setDraft({ ...draft, weekday: Number(e.target.value) })}>
                {WEEKDAY_LABEL.map((w, i) => (
                  <option key={w} value={i}>{w}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={label}>Horário</label>
              <input type="time" className={field} value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
            </div>
            <div className="col-span-2">
              <label className={label}>Frequência</label>
              <select className={field} value={draft.frequency} onChange={(e) => setDraft({ ...draft, frequency: e.target.value as FixedFrequency })}>
                {(Object.keys(FREQUENCY_LABEL) as FixedFrequency[]).map((f) => (
                  <option key={f} value={f}>{FREQUENCY_LABEL[f]}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <label className={label}>Primeira limpeza a partir de</label>
              <input type="date" className={field} value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} />
            </div>
            <div>
              <label className={label}>Preço ($)</label>
              <input className={field} value={draft.price} inputMode="decimal" onChange={(e) => setDraft({ ...draft, price: e.target.value })} placeholder="180" />
            </div>
            <div>
              <label className={label}>Tempo previsto</label>
              <select className={field} value={draft.durationMinutes} onChange={(e) => setDraft({ ...draft, durationMinutes: Number(e.target.value) })}>
                {DURATIONS.map((m) => (
                  <option key={m} value={m}>{formatMinutes(m)}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={label}>Observação de entrada (código da porta, chave, alarme, pets)</label>
            <textarea rows={2} className="w-full p-3 rounded-xl border border-slate-300 text-base bg-white" value={draft.entryNote} onChange={(e) => setDraft({ ...draft, entryNote: e.target.value })} placeholder="Ex: código 1234, chave embaixo do vaso, cachorro no quintal" />
          </div>
          <p className="text-xs text-slate-500">
            Quinzenal e mensal contam a partir da primeira limpeza. Mensal = a cada 4 semanas, no mesmo dia da semana.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={route.saving} className="h-12 px-5 rounded-xl bg-[#0B6273] text-white font-bold disabled:opacity-60">
              {route.saving ? 'Salvando…' : 'Salvar cliente fixa'}
            </button>
            <button type="button" onClick={() => setDraft(null)} className="h-12 px-5 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold">
              Cancelar
            </button>
          </div>
        </form>
      )}

      {clients.length === 0 && !draft ? (
        <p className="py-4 text-center text-sm text-slate-500">Nenhuma cliente fixa ainda.</p>
      ) : (
        <ul className="space-y-2.5">
          {clients.map((c) => {
            const stats = timeStatsFor(route.visits, (v) => v.stopId === `f-${c.id}`);
            const next = c.active ? nextOccurrences(c, today, 3) : [];
            return (
              <li key={c.id} className={`rounded-xl border p-3.5 space-y-2 ${c.active ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-75'}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900">
                      {c.name} {!c.active && <span className="text-xs font-semibold text-slate-500">(pausada)</span>}
                    </div>
                    <div className="text-sm text-slate-700">
                      {WEEKDAY_LABEL[c.weekday]} {c.time} · {FREQUENCY_LABEL[c.frequency]}
                      {c.price ? ` · $${c.price}` : ''} · {formatMinutes(c.durationMinutes)}
                    </div>
                    <div className="text-xs text-slate-500 break-words">{c.address}</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button type="button" title="Editar" onClick={() => setDraft(toDraft(c))} className="p-2.5 rounded-lg text-slate-600 hover:bg-slate-100">
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button type="button" title={c.active ? 'Pausar' : 'Voltar a agendar'} onClick={() => toggleActive(c)} className="p-2.5 rounded-lg text-slate-600 hover:bg-slate-100">
                      {c.active ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    </button>
                    <button type="button" title="Apagar" onClick={() => setConfirmDelete(c.id)} className="p-2.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                {c.entryNote && <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2 whitespace-pre-line">Entrada: {c.entryNote}</div>}
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                  {next.length > 0 && <span>Próximas: {next.map(shortDate).join(', ')}</span>}
                  {stats.visits > 0 ? (
                    <span>
                      Tempo real médio <strong>{formatMinutes(stats.avgMinutes)}</strong> em {stats.visits}{' '}
                      {stats.visits === 1 ? 'limpeza' : 'limpezas'}
                      {stats.avgPerHour !== null && <> · <strong>${stats.avgPerHour}/hora</strong></>}
                    </span>
                  ) : (
                    <span>Tempo real: aparece depois do 1º Comecei/Terminei.</span>
                  )}
                </div>
                {confirmDelete === c.id && (
                  <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                    <span>Apagar {c.name}? Ela some dos próximos dias (as limpezas já feitas ficam guardadas).</span>
                    <button type="button" onClick={() => remove(c.id)} className="h-10 px-3 rounded-lg bg-red-600 text-white font-semibold">Apagar</button>
                    <button type="button" onClick={() => setConfirmDelete(null)} className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-slate-700">Cancelar</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

export default FixedClientsPanel;
