// Rota do dia: casas em ordem, Comecei / Terminei, tempo de viagem da casa
// anterior até a próxima e hora de chegada. Nenhum clique aqui manda
// mensagem para a cliente.
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  Clock,
  Home,
  KeyRound,
  MapPin,
  Navigation,
  Play,
  RotateCcw,
  SkipForward,
  Square,
} from 'lucide-react';
import {
  addDays,
  buildDayStops,
  computeRoute,
  formatClock,
  formatMinutes,
  nyDateKey,
  nyMinutesOf,
  routePairs,
  weekdayOf,
  WEEKDAY_LABEL,
  type CalendarEventLike,
  type DayStop,
  type RouteRow,
  type VisitAction,
} from '../../server/agendaRoute.ts';
import {
  driveKey,
  fetchDriveTimes,
  getCachedDriveLeg,
  withRegion,
  type DriveLeg,
  type DriveTimesStatus,
} from '../utils/driveTimes';
import type { AgendaRouteApi } from '../hooks/useAgendaRoute';

interface DayRoutePanelProps {
  route: AgendaRouteApi;
  events: CalendarEventLike[];
  homeAddress: string;
  onOpenSettings: () => void;
  /** Só para teste: hora "agora" fixa. */
  nowOverride?: Date;
}

function formatDayPt(dateKey: string): string {
  const [y, m, d] = dateKey.split('-');
  return `${WEEKDAY_LABEL[weekdayOf(dateKey)]}, ${d}/${m}/${y}`;
}

function useNow(override?: Date): Date {
  const [now, setNow] = useState(() => override || new Date());
  useEffect(() => {
    if (override) {
      setNow(override);
      return;
    }
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, [override]);
  return now;
}

/** Tempos de carro dos pares da rota (cache no aparelho + Google Maps). */
function useRouteLegs(pairs: Array<{ origin: string; destination: string }>) {
  const [legs, setLegs] = useState<Record<string, DriveLeg>>({});
  const [status, setStatus] = useState<DriveTimesStatus>('idle');
  const signature = pairs.map((p) => `${p.origin}>${p.destination}`).join('||');

  useEffect(() => {
    let cancelled = false;
    const byDest = new Map<string, string[]>();
    const found: Record<string, DriveLeg> = {};
    for (const p of pairs) {
      const o = withRegion(p.origin);
      const d = withRegion(p.destination);
      const hit = getCachedDriveLeg(o, d);
      if (hit) found[driveKey(o, d)] = hit;
      else byDest.set(d, [...(byDest.get(d) || []), o]);
    }
    setLegs(found);
    if (byDest.size === 0) {
      setStatus('ok');
      return;
    }
    setStatus('loading');
    (async () => {
      let last: DriveTimesStatus = 'ok';
      for (const [dest, origins] of byDest) {
        const r = await fetchDriveTimes(origins, dest);
        if (cancelled) return;
        if (r.status !== 'ok') last = r.status;
        setLegs((prev) => {
          const next = { ...prev };
          r.legs.forEach((leg, key) => {
            next[key] = leg;
          });
          return next;
        });
      }
      if (!cancelled) setStatus(last);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const legFor = (origin: string, destination: string) =>
    legs[driveKey(withRegion(origin), withRegion(destination))] || null;
  return { legFor, status };
}

function mapsLink(origin: string, destination: string): string {
  const p = new URLSearchParams({ api: '1', destination: withRegion(destination), travelmode: 'driving' });
  if (origin) p.set('origin', withRegion(origin));
  return `https://www.google.com/maps/dir/?${p.toString()}`;
}

const STATUS_CHIP: Record<RouteRow['status'], { label: string; cls: string }> = {
  feita: { label: 'Feita', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  'em-andamento': { label: 'Limpando agora', cls: 'bg-amber-100 text-amber-900 border-amber-200' },
  atual: { label: 'Próxima casa', cls: 'bg-[#EAF4F6] text-[#0B6273] border-[#BFDDE3]' },
  proxima: { label: 'Depois', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
  pulada: { label: 'Não vai hoje', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
};

export const DayRoutePanel: React.FC<DayRoutePanelProps> = ({
  route,
  events,
  homeAddress,
  onOpenSettings,
  nowOverride,
}) => {
  const now = useNow(nowOverride);
  const todayKey = nyDateKey(now);
  const [dateKey, setDateKey] = useState(todayKey);
  const [undo, setUndo] = useState<{ stop: DayStop; dateKey: string; label: string } | null>(null);

  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 20_000);
    return () => window.clearTimeout(t);
  }, [undo]);

  const stops = useMemo(
    () => buildDayStops(dateKey, route.fixedClients, events),
    [dateKey, route.fixedClients, events]
  );
  const pairs = useMemo(
    () => routePairs(stops, route.visits, dateKey, homeAddress),
    [stops, route.visits, dateKey, homeAddress]
  );
  const { legFor, status: mapsStatus } = useRouteLegs(pairs);
  const rows = computeRoute({ dateKey, stops, visits: route.visits, homeAddress, legFor, now });

  const isToday = dateKey === todayKey;
  const done = rows.filter((r) => r.status === 'feita').length;
  const active = rows.filter((r) => r.status !== 'pulada').length;
  const lateRow = rows.find((r) => r.lateMinutes > 0 && (r.status === 'atual' || r.status === 'proxima'));

  const act = (row: RouteRow, action: VisitAction) => {
    const at = route.click(dateKey, row.stop, action);
    if (action === 'terminei') {
      setUndo({ stop: row.stop, dateKey, label: `${row.stop.name} feita às ${formatClock(nyMinutesOf(at))}.` });
    } else if (action === 'desfazer-terminei') {
      setUndo(null);
    }
  };

  const dayButton = (key: string, label: string) => (
    <button
      type="button"
      onClick={() => setDateKey(key)}
      className={`h-11 px-4 rounded-xl border text-sm font-semibold ${
        dateKey === key
          ? 'bg-[#0B6273] text-white border-[#0B6273]'
          : 'bg-white text-slate-700 border-slate-300'
      }`}
    >
      {label}
    </button>
  );

  return (
    <section className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Navigation className="w-5 h-5 text-[#0B6273]" />
            Rota do dia
          </h3>
          <p className="text-sm text-slate-600">
            {formatDayPt(dateKey)} · {active} {active === 1 ? 'casa' : 'casas'}
            {active > 0 && ` · ${done} feita${done === 1 ? '' : 's'}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dayButton(todayKey, 'Hoje')}
          {dayButton(addDays(todayKey, 1), 'Amanhã')}
          <input
            type="date"
            value={dateKey}
            onChange={(e) => e.target.value && setDateKey(e.target.value)}
            aria-label="Escolher dia"
            className="h-11 px-2.5 rounded-xl border border-slate-300 text-sm bg-white"
          />
        </div>
      </div>

      {!homeAddress.trim() && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            Falta o <strong>endereço de partida (nossa casa)</strong>. Sem ele, a 1ª casa do dia fica sem tempo de viagem.
          </span>
          <button type="button" onClick={onOpenSettings} className="font-semibold underline py-1">
            Abrir Ajustes
          </button>
        </div>
      )}

      {mapsStatus === 'sem-chave' && (
        <p className="text-xs text-slate-500">O Google Maps não está ligado no servidor: os tempos de viagem não aparecem.</p>
      )}
      {mapsStatus === 'erro-maps' && (
        <p className="text-xs text-slate-500">O Google Maps não respondeu para algum endereço. Confira se o endereço está completo.</p>
      )}

      {lateRow && isToday && (
        <div role="alert" className="p-3.5 rounded-xl bg-red-50 border-2 border-red-300 text-red-800 flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="text-sm">
            <strong className="block text-base">
              Atrasada {formatMinutes(lateRow.lateMinutes)} para {lateRow.stop.name}
            </strong>
            Marcado {lateRow.stop.time}, chegada prevista {formatClock(lateRow.etaMin)}. Se precisar avisar a cliente, avise você mesma:
            o app não manda nada sozinho.
          </div>
        </div>
      )}

      {undo && (
        <div className="p-3 rounded-xl bg-slate-900 text-white flex items-center justify-between gap-3">
          <span className="text-sm">{undo.label}</span>
          <button
            type="button"
            onClick={() => {
              route.click(undo.dateKey, undo.stop, 'desfazer-terminei');
              setUndo(null);
            }}
            className="h-11 px-4 rounded-lg bg-white text-slate-900 text-sm font-bold inline-flex items-center gap-1.5 shrink-0"
          >
            <RotateCcw className="w-4 h-4" /> Desfazer
          </button>
        </div>
      )}

      {route.error && (
        <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">{route.error}</p>
      )}
      {route.pendingCount > 0 && !route.error && (
        <p className="text-xs text-slate-500">Enviando {route.pendingCount} clique(s)…</p>
      )}

      {route.loading && rows.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500">Carregando a rota…</div>
      ) : rows.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Nenhuma casa neste dia. As clientes fixas e os horários do Google Agenda aparecem aqui sozinhos.
        </div>
      ) : (
        <ol className="space-y-3">
          {homeAddress.trim() && (
            <li className="flex items-center gap-2 text-sm text-slate-600 px-1">
              <Home className="w-4 h-4 text-slate-400" />
              <span>
                Saída: <strong className="text-slate-800">nossa casa</strong> ({homeAddress})
              </span>
            </li>
          )}
          {rows.map((row, idx) => (
            <RouteStopCard key={row.stop.id} row={row} index={idx + 1} isToday={isToday} onAction={(a) => act(row, a)} />
          ))}
        </ol>
      )}

      <p className="text-xs text-slate-500 border-t border-slate-100 pt-3">
        Comecei e Terminei só guardam a hora aqui no app. <strong>Nenhuma mensagem é enviada para a cliente.</strong>
      </p>
    </section>
  );
};

const RouteStopCard: React.FC<{
  row: RouteRow;
  index: number;
  isToday: boolean;
  onAction: (a: VisitAction) => void;
}> = ({ row, index, isToday, onAction }) => {
  const { stop, visit, status, leg } = row;
  const chip = STATUS_CHIP[status];
  const travel = leg && leg.ok && leg.minutes !== null ? leg : null;
  const highlight =
    status === 'atual' || status === 'em-andamento'
      ? 'border-[#0B6273] ring-2 ring-[#0B6273]/15 bg-white'
      : status === 'feita'
        ? 'border-emerald-200 bg-emerald-50/40'
        : status === 'pulada'
          ? 'border-slate-200 bg-slate-50 opacity-70'
          : 'border-slate-200 bg-white';
  const started = visit?.startedAt ? nyMinutesOf(visit.startedAt) : null;
  const finished = visit?.finishedAt ? nyMinutesOf(visit.finishedAt) : null;

  return (
    <li className={`rounded-2xl border p-4 space-y-3 ${highlight}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span className="w-8 h-8 rounded-full bg-[#0B6273] text-white text-sm font-bold flex items-center justify-center shrink-0">
            {index}
          </span>
          <div className="min-w-0">
            <div className="text-base font-bold text-slate-900 break-words">{stop.name}</div>
            <div className="text-sm text-slate-700 flex items-center gap-1">
              <Clock className="w-4 h-4 text-slate-400 shrink-0" /> Marcado {stop.time} · {formatMinutes(stop.durationMinutes)}
              {stop.price ? ` · $${stop.price}` : ''}
            </div>
          </div>
        </div>
        <span className={`text-xs font-bold px-2.5 py-1 rounded-full border shrink-0 ${chip.cls}`}>{chip.label}</span>
      </div>

      <a
        href={mapsLink(row.originAddress, stop.address)}
        target="_blank"
        rel="noreferrer"
        className="flex items-start gap-1.5 text-sm text-slate-700 hover:text-[#0B6273]"
      >
        <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
        <span className="break-words underline decoration-slate-300">{stop.address || 'Sem endereço'}</span>
      </a>

      {status !== 'pulada' && (
        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
            <div className="text-xs text-slate-500 flex items-center gap-1">
              <Car className="w-3.5 h-3.5" /> Viagem, saindo de {row.originKind === 'casa' ? 'nossa casa' : row.originName}
            </div>
            <div className="font-bold text-slate-900">
              {travel
                ? `${travel.minutes} min · ${travel.miles?.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
                : row.originAddress && stop.address
                  ? 'calculando…'
                  : '—'}
            </div>
          </div>
          <div className={`rounded-xl border p-2.5 ${row.lateMinutes > 0 ? 'bg-red-50 border-red-200' : 'bg-slate-50 border-slate-200'}`}>
            <div className="text-xs text-slate-500">
              {started !== null ? 'Chegou às' : 'Chegada prevista'}
            </div>
            <div className={`font-bold ${row.lateMinutes > 0 ? 'text-red-700' : 'text-slate-900'}`}>
              {formatClock(started ?? row.etaMin)}
              {row.lateMinutes > 0 && ` (+${row.lateMinutes} min)`}
            </div>
          </div>
        </div>
      )}

      {row.leaveByMin !== null && row.lateMinutes === 0 && (status === 'atual' || status === 'proxima') && !visit?.startedAt && (
        <p className="text-xs text-slate-600">
          Para chegar às {stop.time}, sair {row.originKind === 'casa' ? 'de casa' : `da ${row.originName}`} até{' '}
          <strong>{formatClock(row.leaveByMin)}</strong>.
        </p>
      )}

      {stop.entryNote && status !== 'feita' && (
        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 flex items-start gap-2 whitespace-pre-line">
          <KeyRound className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{stop.entryNote}</span>
        </div>
      )}

      {status === 'feita' && (
        <div className="text-sm text-emerald-900 space-y-0.5">
          <div className="font-semibold flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            {started !== null ? `Começou ${formatClock(started)} · terminou ${formatClock(finished)}` : `Terminou ${formatClock(finished)}`}
          </div>
          {row.realMinutes !== null && (
            <div>
              Tempo real <strong>{formatMinutes(row.realMinutes)}</strong> (previsto {formatMinutes(stop.durationMinutes)})
              {stop.price && row.realMinutes > 0
                ? ` · $${Math.round(stop.price / (row.realMinutes / 60))} por hora`
                : ''}
            </div>
          )}
        </div>
      )}

      {/* Botões grandes para o celular */}
      {status === 'feita' ? (
        <button
          type="button"
          onClick={() => onAction('desfazer-terminei')}
          className="w-full h-12 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold inline-flex items-center justify-center gap-2"
        >
          <RotateCcw className="w-4 h-4" /> Desfazer “Terminei”
        </button>
      ) : status === 'pulada' ? (
        <button
          type="button"
          onClick={() => onAction('desfazer-pular')}
          className="w-full h-12 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold"
        >
          Voltar para a rota
        </button>
      ) : status === 'em-andamento' ? (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => onAction('terminei')}
            className="w-full h-16 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xl font-extrabold inline-flex items-center justify-center gap-2 shadow-sm"
          >
            <Square className="w-6 h-6" /> Terminei
          </button>
          <div className="flex items-center justify-between text-xs text-slate-600">
            <span>Começou às {formatClock(started)}</span>
            <button type="button" onClick={() => onAction('desfazer-comecei')} className="underline py-2">
              Desfazer “Comecei”
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => onAction('comecei')}
            disabled={!isToday}
            className="w-full h-16 rounded-2xl bg-[#0B6273] hover:bg-[#094f5d] disabled:bg-slate-300 text-white text-xl font-extrabold inline-flex items-center justify-center gap-2 shadow-sm"
          >
            <Play className="w-6 h-6" /> Comecei
          </button>
          <div className="flex items-center justify-between text-xs text-slate-600">
            {!isToday ? <span>Comecei e Terminei só no dia da limpeza.</span> : <span />}
            <button
              type="button"
              onClick={() => onAction('pular')}
              className="underline py-2 inline-flex items-center gap-1"
            >
              <SkipForward className="w-3.5 h-3.5" /> Não vai hoje
            </button>
          </div>
        </div>
      )}
    </li>
  );
};

export default DayRoutePanel;
