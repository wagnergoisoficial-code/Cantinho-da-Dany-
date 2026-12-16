// Rota do dia na Agenda: clientes fixas, casas do dia, Comecei/Terminei e
// a conta de chegada. Código puro (sem banco, sem tela), usado pelo servidor
// e pelo app, para os dois fazerem a mesma conta.
//
// Regras principais:
// - A 1ª casa do dia sai do endereço de partida (nossa casa). Cada casa
//   seguinte sai da casa ANTERIOR da rota (a que acabou de terminar).
// - Hora de chegada: casa anterior terminada = hora real que terminou +
//   viagem. Ainda em andamento = começou + tempo previsto + viagem.
// - Atrasada = chegada prevista mais de 5 min depois do horário marcado.
// - Nada aqui manda mensagem para cliente.

export const AGENDA_TIME_ZONE = 'America/New_York';
export const LATE_TOLERANCE_MIN = 5;
export const MAX_FIXED_CLIENTS = 150;
export const VISITS_KEEP_DAYS = 400;

export type FixedFrequency = 'semanal' | 'quinzenal' | 'mensal';

export const FREQUENCY_LABEL: Record<FixedFrequency, string> = {
  semanal: 'Toda semana',
  quinzenal: 'A cada 2 semanas',
  mensal: 'A cada 4 semanas (mensal)',
};

const FREQUENCY_WEEKS: Record<FixedFrequency, number> = { semanal: 1, quinzenal: 2, mensal: 4 };

export const WEEKDAY_LABEL = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

export interface FixedClient {
  id: string;
  name: string;
  address: string;
  /** 0 = domingo ... 6 = sábado */
  weekday: number;
  /** "HH:MM" */
  time: string;
  frequency: FixedFrequency;
  /** 1ª limpeza (YYYY-MM-DD). Quinzenal e mensal contam a partir daqui. */
  startDate: string;
  price: number;
  durationMinutes: number;
  /** Código da porta, chave, alarme, pets... */
  entryNote: string;
  phone: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VisitRecord {
  /** `${dateKey}|${stopId}` */
  key: string;
  dateKey: string;
  stopId: string;
  name: string;
  address: string;
  scheduledTime: string;
  price: number | null;
  durationMinutes: number;
  startedAt: string | null;
  finishedAt: string | null;
  skipped: boolean;
  startedBy: string | null;
  finishedBy: string | null;
  updatedAt: string;
}

export interface DayStop {
  id: string;
  source: 'fixa' | 'google';
  name: string;
  address: string;
  /** "HH:MM" */
  time: string;
  durationMinutes: number;
  price: number | null;
  entryNote: string;
  fixedClientId: string | null;
}

export interface DriveLegInfo {
  ok: boolean;
  miles: number | null;
  minutes: number | null;
}

export type StopStatus = 'feita' | 'em-andamento' | 'atual' | 'proxima' | 'pulada';

export interface RouteRow {
  stop: DayStop;
  visit: VisitRecord | null;
  status: StopStatus;
  /** De onde sai: "casa" (endereço de partida) ou o id da casa anterior. */
  originKind: 'casa' | 'anterior';
  originName: string;
  originAddress: string;
  leg: DriveLegInfo | null;
  scheduledMin: number;
  /** Minutos do dia (Nova York). null quando não dá para calcular. */
  etaMin: number | null;
  /** Hora de sair da casa anterior para chegar no horário. */
  leaveByMin: number | null;
  lateMinutes: number;
  /** Tempo real gasto (Terminei - Comecei), em minutos. */
  realMinutes: number | null;
}

// ---------------------------------------------------------------------------
// Datas e horas (sempre no fuso de Nova York)

const pad = (n: number) => String(n).padStart(2, '0');

export function isDateKey(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

export function isHHMM(v: unknown): v is string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

export function hhmmToMin(v: string): number {
  const [h, m] = v.split(':').map(Number);
  return h * 60 + m;
}

export function minToHHMM(total: number): string {
  const t = Math.round(total);
  const day = ((t % 1440) + 1440) % 1440;
  return `${pad(Math.floor(day / 60))}:${pad(day % 60)}`;
}

/** Hora no formato 24 h ("13:05"). */
export function formatClock(total: number | null): string {
  return total === null ? '--:--' : minToHHMM(total);
}

function nyParts(date: Date): { dateKey: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: AGENDA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '0';
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

export function nyDateKey(date: Date = new Date()): string {
  return nyParts(date).dateKey;
}

/** Minutos do dia em Nova York de um horário ISO. */
export function nyMinutesOf(iso: string | Date): number | null {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return nyParts(d).minutes;
}

function dateKeyToUtcDay(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function weekdayOf(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** 1º dia >= from que cai no dia da semana pedido. */
export function firstWeekdayOnOrAfter(from: string, weekday: number): string {
  const diff = (weekday - weekdayOf(from) + 7) % 7;
  return addDays(from, diff);
}

// ---------------------------------------------------------------------------
// Clientes fixas

function cleanText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function cleanNote(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : '';
}

function cleanNumber(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(',', '.')) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

export function cleanId(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^[a-zA-Z0-9_-]{1,64}$/.test(s) ? s : '';
}

/** Arruma o que veio da tela ou do banco. null = faltou o essencial. */
export function sanitizeFixedClient(raw: unknown): FixedClient | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = cleanId(r.id);
  const name = cleanText(r.name, 80);
  const address = cleanText(r.address, 200);
  const weekday = cleanNumber(r.weekday, 0, 6);
  const time = isHHMM(r.time) ? r.time : '';
  const frequency: FixedFrequency =
    r.frequency === 'quinzenal' || r.frequency === 'mensal' ? r.frequency : 'semanal';
  if (!id || !name || !address || weekday === null || !Number.isInteger(weekday) || !time) return null;
  const startRaw = isDateKey(r.startDate) ? r.startDate : nyDateKey();
  const startDate = firstWeekdayOnOrAfter(startRaw, weekday);
  const now = new Date().toISOString();
  return {
    id,
    name,
    address,
    weekday,
    time,
    frequency,
    startDate,
    price: cleanNumber(r.price, 0, 5000) ?? 0,
    durationMinutes: Math.round(cleanNumber(r.durationMinutes, 30, 720) ?? 180),
    entryNote: cleanNote(r.entryNote, 500),
    phone: cleanText(r.phone, 30),
    active: r.active !== false,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt.slice(0, 40) : now,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt.slice(0, 40) : now,
  };
}

export function sanitizeFixedClients(raw: unknown): FixedClient[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: FixedClient[] = [];
  for (const item of raw) {
    const c = sanitizeFixedClient(item);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out.slice(0, MAX_FIXED_CLIENTS);
}

/** A cliente fixa tem limpeza neste dia? */
export function fixedClientOccursOn(client: FixedClient, dateKey: string): boolean {
  if (!client.active || !isDateKey(dateKey)) return false;
  if (weekdayOf(dateKey) !== client.weekday) return false;
  const diffDays = dateKeyToUtcDay(dateKey) - dateKeyToUtcDay(client.startDate);
  if (diffDays < 0) return false;
  const weeks = Math.round(diffDays / 7);
  return weeks % FREQUENCY_WEEKS[client.frequency] === 0;
}

/** Próximas datas da cliente fixa (para mostrar na lista). */
export function nextOccurrences(client: FixedClient, fromDateKey: string, count = 3): string[] {
  const out: string[] = [];
  let d = firstWeekdayOnOrAfter(fromDateKey, client.weekday);
  for (let i = 0; i < 60 && out.length < count; i++) {
    if (fixedClientOccursOn(client, d)) out.push(d);
    d = addDays(d, 7);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Registro de Comecei / Terminei

export function visitKey(dateKey: string, stopId: string): string {
  return `${dateKey}|${stopId}`;
}

function cleanIso(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function sanitizeVisit(raw: unknown): VisitRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const dateKey = isDateKey(r.dateKey) ? r.dateKey : '';
  const stopId = typeof r.stopId === 'string' ? r.stopId.slice(0, 200) : '';
  if (!dateKey || !stopId) return null;
  return {
    key: visitKey(dateKey, stopId),
    dateKey,
    stopId,
    name: cleanText(r.name, 80) || 'Casa',
    address: cleanText(r.address, 200),
    scheduledTime: isHHMM(r.scheduledTime) ? r.scheduledTime : '',
    price: cleanNumber(r.price, 0, 5000),
    durationMinutes: Math.round(cleanNumber(r.durationMinutes, 0, 720) ?? 0),
    startedAt: cleanIso(r.startedAt),
    finishedAt: cleanIso(r.finishedAt),
    skipped: r.skipped === true,
    startedBy: typeof r.startedBy === 'string' ? r.startedBy.slice(0, 160) : null,
    finishedBy: typeof r.finishedBy === 'string' ? r.finishedBy.slice(0, 160) : null,
    updatedAt: cleanIso(r.updatedAt) || new Date(0).toISOString(),
  };
}

export function sanitizeVisits(raw: unknown): Record<string, VisitRecord> {
  const out: Record<string, VisitRecord> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const value of Object.values(raw as Record<string, unknown>)) {
    const v = sanitizeVisit(value);
    if (v) out[v.key] = v;
  }
  return out;
}

export type VisitAction =
  | 'comecei'
  | 'terminei'
  | 'desfazer-terminei'
  | 'desfazer-comecei'
  | 'pular'
  | 'desfazer-pular';

export const VISIT_ACTIONS: VisitAction[] = [
  'comecei',
  'terminei',
  'desfazer-terminei',
  'desfazer-comecei',
  'pular',
  'desfazer-pular',
];

/**
 * Aplica um clique. `at` é a hora do clique (o app manda; se faltar sinal na
 * casa, o clique sai depois com a hora certa). Devolve o registro novo.
 */
export function applyVisitAction(
  current: VisitRecord | null,
  stop: Pick<DayStop, 'id' | 'name' | 'address' | 'time' | 'price' | 'durationMinutes'>,
  dateKey: string,
  action: VisitAction,
  at: string,
  by: string
): VisitRecord {
  const base: VisitRecord = current
    ? { ...current }
    : {
        key: visitKey(dateKey, stop.id),
        dateKey,
        stopId: stop.id,
        name: stop.name,
        address: stop.address,
        scheduledTime: stop.time,
        price: stop.price,
        durationMinutes: stop.durationMinutes,
        startedAt: null,
        finishedAt: null,
        skipped: false,
        startedBy: null,
        finishedBy: null,
        updatedAt: at,
      };
  // Os dados da casa podem ter mudado (preço, endereço): guarda o de agora.
  base.name = stop.name || base.name;
  base.address = stop.address || base.address;
  base.scheduledTime = stop.time || base.scheduledTime;
  base.price = stop.price ?? base.price;
  base.durationMinutes = stop.durationMinutes || base.durationMinutes;
  base.updatedAt = at;

  switch (action) {
    case 'comecei':
      if (!base.startedAt) {
        base.startedAt = at;
        base.startedBy = by;
      }
      base.skipped = false;
      break;
    case 'terminei':
      // Sem Comecei antes: a casa conta como feita, só não tem tempo real.
      if (!base.finishedAt) {
        base.finishedAt = at;
        base.finishedBy = by;
      }
      base.skipped = false;
      break;
    case 'desfazer-terminei':
      base.finishedAt = null;
      base.finishedBy = null;
      break;
    case 'desfazer-comecei':
      base.startedAt = null;
      base.startedBy = null;
      base.finishedAt = null;
      base.finishedBy = null;
      break;
    case 'pular':
      base.skipped = true;
      break;
    case 'desfazer-pular':
      base.skipped = false;
      break;
  }
  return base;
}

/** Tira registros muito antigos para o documento não crescer sem fim. */
export function pruneVisits(
  visits: Record<string, VisitRecord>,
  todayKey: string,
  keepDays = VISITS_KEEP_DAYS
): Record<string, VisitRecord> {
  const limit = addDays(todayKey, -keepDays);
  const out: Record<string, VisitRecord> = {};
  for (const [k, v] of Object.entries(visits)) if (v.dateKey >= limit) out[k] = v;
  return out;
}

export function realMinutesOf(v: VisitRecord | null): number | null {
  if (!v || !v.startedAt || !v.finishedAt) return null;
  const diff = (Date.parse(v.finishedAt) - Date.parse(v.startedAt)) / 60000;
  return Number.isFinite(diff) && diff >= 0 ? Math.round(diff) : null;
}

// ---------------------------------------------------------------------------
// Casas do dia (fixas + Google Agenda)

export interface CalendarEventLike {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

const NOT_A_HOUSE = /\b(folga|day ?off|bloquead|block|feriado|holiday|f[eé]rias|vacation)\b/i;

function normName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Limpeza - Emily (Norwalk)" -> "Emily" */
export function nameFromEventTitle(summary: string): string {
  const s = (summary || '').trim();
  const m = s.match(/^(?:limpeza|cleaning|faxina)\s*[-–:]\s*(.+?)(?:\s*\(.*\))?$/i);
  return (m ? m[1] : s).trim().slice(0, 80) || 'Casa';
}

function priceFromText(text: string): number | null {
  const m = (text || '').match(/\$\s?(\d{2,4}(?:[.,]\d{1,2})?)/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

export function buildDayStops(
  dateKey: string,
  fixedClients: FixedClient[],
  events: CalendarEventLike[]
): DayStop[] {
  const stops: DayStop[] = [];
  const fixedToday = fixedClients.filter((c) => fixedClientOccursOn(c, dateKey));
  for (const c of fixedToday) {
    stops.push({
      id: `f-${c.id}`,
      source: 'fixa',
      name: c.name,
      address: c.address,
      time: c.time,
      durationMinutes: c.durationMinutes,
      price: c.price || null,
      entryNote: c.entryNote,
      fixedClientId: c.id,
    });
  }
  const fixedNames = fixedToday.map((c) => normName(c.name)).filter(Boolean);

  for (const evt of events) {
    if (!evt || evt.status === 'cancelled') continue;
    const startIso = evt.start?.dateTime;
    if (!startIso) continue; // dia inteiro (folga, lembrete) não é casa
    const start = new Date(startIso);
    if (Number.isNaN(start.getTime()) || nyDateKey(start) !== dateKey) continue;
    const summary = evt.summary || '';
    if (NOT_A_HOUSE.test(summary)) continue;
    const name = nameFromEventTitle(summary);
    const n = normName(name);
    // Cliente fixa que também foi posta no Google: não aparece duas vezes.
    const first = n.split(' ')[0];
    if (n && fixedNames.some((f) => f === n || (first.length >= 3 && f.split(' ')[0] === first))) {
      continue;
    }
    const startMin = nyMinutesOf(start) ?? 0;
    const endMin = evt.end?.dateTime ? nyMinutesOf(evt.end.dateTime) : null;
    const duration = endMin !== null && endMin > startMin ? endMin - startMin : 180;
    stops.push({
      id: `g-${evt.id}`,
      source: 'google',
      name,
      address: (evt.location || '').trim(),
      time: minToHHMM(startMin),
      durationMinutes: duration,
      price: priceFromText(`${summary} ${evt.description || ''}`),
      entryNote: '',
      fixedClientId: null,
    });
  }
  return stops.sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// A rota

export interface RouteInput {
  dateKey: string;
  stops: DayStop[];
  visits: Record<string, VisitRecord>;
  homeAddress: string;
  /** Tempo de carro entre dois endereços (null = ainda não sabe). */
  legFor: (origin: string, destination: string) => DriveLegInfo | null;
  now: Date;
}

/** Os pares "de onde sai -> para onde vai" que a rota precisa. */
export function routePairs(
  stops: DayStop[],
  visits: Record<string, VisitRecord>,
  dateKey: string,
  homeAddress: string
): Array<{ origin: string; destination: string }> {
  const pairs: Array<{ origin: string; destination: string }> = [];
  let origin = homeAddress.trim();
  for (const stop of stops) {
    const v = visits[visitKey(dateKey, stop.id)];
    if (v?.skipped) continue;
    if (origin && stop.address) pairs.push({ origin, destination: stop.address });
    origin = stop.address || origin;
  }
  return pairs;
}

export function computeRoute(input: RouteInput): RouteRow[] {
  const { dateKey, stops, visits, homeAddress, legFor, now } = input;
  const todayKey = nyDateKey(now);
  const isToday = dateKey === todayKey;
  const isPast = dateKey < todayKey;
  const nowMin = isToday ? nyMinutesOf(now) ?? 0 : null;

  const rows: RouteRow[] = [];
  let prev = null as { stop: DayStop; endMin: number | null } | null;
  let currentAssigned = false;

  for (const stop of stops) {
    const visit = visits[visitKey(dateKey, stop.id)] || null;
    const scheduledMin = hhmmToMin(stop.time);
    const originKind: RouteRow['originKind'] = prev ? 'anterior' : 'casa';
    const originAddress: string = prev ? prev.stop.address : homeAddress.trim();
    const originName = prev ? prev.stop.name : 'Casa (partida)';

    if (visit?.skipped) {
      rows.push({
        stop,
        visit,
        status: 'pulada',
        originKind,
        originName,
        originAddress,
        leg: null,
        scheduledMin,
        etaMin: null,
        leaveByMin: null,
        lateMinutes: 0,
        realMinutes: null,
      });
      continue; // casa pulada não conta na rota: a próxima sai da anterior a ela
    }

    const leg: DriveLegInfo | null = originAddress && stop.address ? legFor(originAddress, stop.address) : null;
    const travel: number | null = leg && leg.ok && leg.minutes !== null ? leg.minutes : null;

    const startedMin = visit?.startedAt ? nyMinutesOf(visit.startedAt) : null;
    const finishedMin = visit?.finishedAt ? nyMinutesOf(visit.finishedAt) : null;

    let status: StopStatus;
    if (visit?.finishedAt) status = 'feita';
    else if (visit?.startedAt) status = 'em-andamento';
    else if (!currentAssigned) status = 'atual';
    else status = 'proxima';
    if (status === 'em-andamento' || status === 'atual') currentAssigned = true;

    let etaMin: number | null;
    let leaveByMin: number | null = null;
    if (startedMin !== null) {
      etaMin = startedMin; // chegou de verdade
    } else if (finishedMin !== null) {
      etaMin = null; // terminou sem clicar Comecei
    } else if (!prev) {
      // 1ª casa: sai de casa a tempo; se já passou da hora, chega agora + viagem.
      etaMin = scheduledMin;
      if (nowMin !== null) {
        const ifLeaveNow: number = nowMin + (travel ?? 0);
        if (ifLeaveNow > scheduledMin) etaMin = ifLeaveNow;
      }
      if (travel !== null) leaveByMin = scheduledMin - travel;
    } else if (prev.endMin === null) {
      etaMin = null;
    } else {
      const arrive: number = prev.endMin + (travel ?? 0);
      // Já devia ter chegado e não clicou Comecei: conta a partir de agora.
      etaMin = nowMin !== null && arrive < nowMin ? nowMin : arrive;
      if (travel !== null) leaveByMin = scheduledMin - travel;
    }

    const lateMinutes =
      etaMin !== null && !isPast && status !== 'feita' && etaMin - scheduledMin > LATE_TOLERANCE_MIN
        ? etaMin - scheduledMin
        : 0;

    // Quando esta casa termina (para a conta da próxima).
    let endMin: number | null;
    if (finishedMin !== null) endMin = finishedMin;
    else if (startedMin !== null) {
      endMin = startedMin + stop.durationMinutes;
      if (nowMin !== null && endMin < nowMin) endMin = nowMin; // passou do previsto
    } else if (etaMin !== null) endMin = Math.max(etaMin, scheduledMin) + stop.durationMinutes;
    else endMin = null;

    rows.push({
      stop,
      visit,
      status,
      originKind,
      originName,
      originAddress,
      leg,
      scheduledMin,
      etaMin,
      leaveByMin,
      lateMinutes,
      realMinutes: realMinutesOf(visit),
    });
    prev = { stop, endMin };
  }
  return rows;
}

/** Resumo do tempo real de uma cliente (para saber se o preço está certo). */
export interface TimeStats {
  visits: number;
  avgMinutes: number | null;
  avgPerHour: number | null;
  lastMinutes: number | null;
}

export function timeStatsFor(
  visits: Record<string, VisitRecord>,
  match: (v: VisitRecord) => boolean
): TimeStats {
  const done = Object.values(visits)
    .filter((v) => match(v) && realMinutesOf(v) !== null && (realMinutesOf(v) as number) > 0)
    .sort((a, b) => (a.finishedAt || '').localeCompare(b.finishedAt || ''));
  if (done.length === 0) return { visits: 0, avgMinutes: null, avgPerHour: null, lastMinutes: null };
  const mins = done.map((v) => realMinutesOf(v) as number);
  const avg = mins.reduce((a, b) => a + b, 0) / mins.length;
  const withPrice = done.filter((v) => v.price && v.price > 0);
  const perHour = withPrice.length
    ? withPrice.reduce((a, v) => a + (v.price as number) / ((realMinutesOf(v) as number) / 60), 0) / withPrice.length
    : null;
  return {
    visits: done.length,
    avgMinutes: Math.round(avg),
    avgPerHour: perHour === null ? null : Math.round(perHour),
    lastMinutes: mins[mins.length - 1],
  };
}

export function formatMinutes(total: number | null): string {
  if (total === null) return '—';
  const h = Math.floor(total / 60);
  const m = Math.round(total % 60);
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
