// ==========================================================
// Fluxo "Novo lead": peças puras (sem React) usadas pelo cartão
// NewLeadFlowCard e pelo App.
//
// 1. Duração do serviço  -> quanto espaço precisa na agenda.
// 2. Vagas na agenda      -> dias/horários livres de verdade no Google Calendar,
//                            dando preferência a dias com serviço perto.
// 3. Regras de fotos      -> quando pedir fotos à cliente.
// 4. Valores permitidos   -> os únicos valores em dólar que a mensagem pode citar
//                            (sempre vindos da tabela de Ajustes).
// ==========================================================
import {
  HouseCondition,
  LeadInputState,
  PriceCalculationResult,
  ServiceType,
} from '../types/pricing';
import {
  CalendarAvailabilityResult,
  CalendarWorkspaceBridge,
  GoogleCalendarEvent,
  getCalendarEventDateKey,
  isSlotFreeOnDate,
} from './googleCalendarApi';
import {
  formatDateOptionEn,
  formatDateOptionPt,
  getWeekdayChoice,
  isUsHoliday,
  resolveDateOptionsForCity,
} from './dateOptions';
import {
  SMART_SCHEDULE_MAX_JOBS_PER_DAY,
  buildSmartScheduleSuggestions,
  describeNearSuggestion,
  isDayOffEvent,
} from './smartSchedule';
import { computeDeepCleanRangeMax } from './pricingEngine';
import { getDayControls } from './claudeOrders';

// ----------------------------------------------------------
// 1. Duração do serviço
// ----------------------------------------------------------

/**
 * Horas que cada tipo de serviço ocupa na agenda (casa de até 3 quartos,
 * sujeira normal). Deep clean e move-in/out precisam de uma janela maior.
 */
export const BASE_JOB_HOURS: Record<ServiceType, number> = {
  recorrente: 3,
  primeira_avulsa: 4,
  deep_clean: 5,
  move_in_out: 5,
  visita_avulsa: 2,
};

/** Fim do dia de trabalho: o serviço precisa terminar até este horário. */
export const WORKDAY_END_HOUR = 18;

/** Horários de início testados, na ordem de preferência. */
const START_TIMES = [
  { time24: '09:00', en: '9:00 AM', pt: '09:00' },
  { time24: '10:00', en: '10:00 AM', pt: '10:00' },
  { time24: '13:00', en: '1:00 PM', pt: '13:00' },
  { time24: '14:00', en: '2:00 PM', pt: '14:00' },
] as const;

/** Até quantos dias à frente procurar vaga. */
export const LEAD_SLOT_HORIZON_DAYS = 21;

export function getBedroomCountFromTier(tierId: string, label: string): number {
  const m = /^(\d+)/.exec(tierId.trim()) || /^(\d+)/.exec(label.trim());
  return m ? Number(m[1]) : 2;
}

export function estimateJobHours(
  serviceType: ServiceType,
  bedrooms: number,
  condition: HouseCondition
): number {
  let hours = BASE_JOB_HOURS[serviceType] ?? 3;
  if (serviceType !== 'visita_avulsa') {
    if (bedrooms >= 4) hours += 1;
    if (condition === 'pesado') hours += 1;
  }
  return Math.min(hours, 8);
}

// ----------------------------------------------------------
// 2. Vagas na agenda
// ----------------------------------------------------------

export interface LeadSlot {
  id: string;
  dateKey: string;
  time24: string;
  en: string; // "Tuesday, Dec 9 at 9:00 AM"
  pt: string; // "ter, 09/12 às 09:00"
  /** Por que este dia é bom, em português (ex.: "2 milhas de um serviço em Norwalk"). */
  whyPt: string;
  kind: 'perto' | 'dia-da-cidade' | 'livre';
  distanceMiles: number | null;
}

export type LeadSlotsStatus =
  | 'ok'
  | 'disconnected'
  | 'loading'
  | 'error'
  | 'not_synced'
  | 'none_free';

export interface LeadSlotsResult {
  status: LeadSlotsStatus;
  durationHours: number;
  slots: LeadSlot[];
  statusPt: string;
}

function toDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function firstFreeStart(
  dateKey: string,
  durationHours: number,
  events: GoogleCalendarEvent[]
) {
  for (const start of START_TIMES) {
    const startHour = Number(start.time24.slice(0, 2));
    if (startHour + durationHours > WORKDAY_END_HOUR) continue;
    if (isSlotFreeOnDate(dateKey, start.time24, durationHours, events)) {
      return start;
    }
  }
  return null;
}

/**
 * Procura vagas reais na agenda da Dani para o novo lead.
 * Ordem: dias com serviço perto (economiza estrada) -> dias fixos/padrão da
 * cidade -> outros dias livres de segunda a sexta. Domingo e feriados ficam de fora.
 * Só devolve horários que cabem inteiros (duração do serviço) sem bater em
 * nenhum evento e que terminam até as 18h.
 */
export function findLeadSlots(params: {
  bridge: Pick<
    CalendarWorkspaceBridge,
    'connected' | 'syncSucceeded' | 'isLoading' | 'error' | 'events'
  >;
  input: Pick<
    LeadInputState,
    'city' | 'zipCode' | 'streetAddress' | 'dayOption1' | 'dayOption2'
  >;
  cityFixedDays: Array<{ city: string; weekday: string }>;
  defaultDay1: string;
  defaultDay2: string;
  durationHours: number;
  maxSlots?: number;
  referenceDate?: Date;
}): LeadSlotsResult {
  const {
    bridge,
    input,
    cityFixedDays,
    durationHours,
    maxSlots = 4,
    referenceDate = new Date(),
  } = params;
  const base = { durationHours, slots: [] as LeadSlot[] };

  if (!bridge.connected) {
    return {
      ...base,
      status: 'disconnected',
      statusPt:
        'Agenda não conectada. A mensagem vai perguntar o melhor dia, sem prometer horário.',
    };
  }
  if (bridge.isLoading) {
    return { ...base, status: 'loading', statusPt: 'Lendo a agenda…' };
  }
  if (bridge.error) {
    return {
      ...base,
      status: 'error',
      statusPt:
        'A agenda deu erro agora. A mensagem vai perguntar o melhor dia, sem prometer horário.',
    };
  }
  if (!bridge.syncSucceeded) {
    return {
      ...base,
      status: 'not_synced',
      statusPt:
        'A agenda ainda não terminou de carregar. A mensagem vai perguntar o melhor dia.',
    };
  }

  const events = bridge.events || [];
  const byDay = new Map<string, GoogleCalendarEvent[]>();
  for (const evt of events) {
    const key = getCalendarEventDateKey(evt);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(evt);
    else byDay.set(key, [evt]);
  }
  // Recados para o Claude: "Não pode" bloqueia o dia; "Pode" libera (até fim de semana).
  const controls = getDayControls(events);
  const dayBlocked = (key: string) => {
    if (controls.get(key)?.state === 'bloqueado') return true;
    const list = byDay.get(key) || [];
    if (list.some(isDayOffEvent)) return true;
    const timed = list.filter((e) => e.status !== 'cancelled' && e.start?.dateTime);
    return timed.length >= SMART_SCHEDULE_MAX_JOBS_PER_DAY;
  };

  const smart = buildSmartScheduleSuggestions({
    leadZip: input.zipCode,
    leadCity: input.city,
    leadStreetAddress: input.streetAddress,
    events,
    cityFixedDays,
    defaultDay1: input.dayOption1 || params.defaultDay1,
    defaultDay2: input.dayOption2 || params.defaultDay2,
    referenceDate,
  });
  const standard = resolveDateOptionsForCity(
    input.city,
    cityFixedDays,
    input.dayOption1 || params.defaultDay1,
    input.dayOption2 || params.defaultDay2,
    referenceDate
  );
  const fixedDayIndex = standard.isFixedCityDay
    ? getWeekdayChoice(standard.fixedWeekday).dayIndex
    : null;

  const candidates: Array<{
    dateKey: string;
    kind: LeadSlot['kind'];
    whyPt: string;
    distanceMiles: number | null;
  }> = [];
  const seen = new Set<string>();
  const push = (c: (typeof candidates)[number]) => {
    if (seen.has(c.dateKey)) return;
    seen.add(c.dateKey);
    candidates.push(c);
  };

  for (const s of smart.near) {
    push({
      dateKey: s.dateKey,
      kind: 'perto',
      whyPt: describeNearSuggestion(s),
      distanceMiles: s.distanceMiles,
    });
  }
  for (const [key, ctrl] of controls) {
    if (ctrl.state !== 'liberado') continue;
    push({
      dateKey: key,
      kind: 'livre',
      whyPt: 'Dia liberado nos Recados para o Claude',
      distanceMiles: null,
    });
  }
  for (const d of standard.dates) {
    push({
      dateKey: d.dateKey,
      kind: 'dia-da-cidade',
      whyPt: standard.isFixedCityDay
        ? `Dia fixo da cidade (${standard.fixedWeekdayPt})`
        : 'Dia padrão de atendimento',
      distanceMiles: null,
    });
  }
  const start = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  );
  for (let offset = 1; offset <= LEAD_SLOT_HORIZON_DAYS; offset += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
    // Sem vizinho, só oferece dias de semana (sábado só entra se já houver serviço perto).
    if (date.getDay() === 0 || date.getDay() === 6) continue;
    if (fixedDayIndex !== null && date.getDay() !== fixedDayIndex) continue;
    push({
      dateKey: toDateKey(date),
      kind: 'livre',
      whyPt: 'Dia com espaço livre na agenda',
      distanceMiles: null,
    });
  }

  const slots: LeadSlot[] = [];
  for (const c of candidates) {
    if (slots.length >= maxSlots) break;
    const date = parseDateKey(c.dateKey);
    const diffDays = Math.round((date.getTime() - start.getTime()) / 86_400_000);
    if (diffDays < 1 || diffDays > 28) continue;
    const liberado = controls.get(c.dateKey)?.state === 'liberado';
    if (!liberado && (date.getDay() === 0 || isUsHoliday(date))) continue;
    if (dayBlocked(c.dateKey)) continue;
    const free = firstFreeStart(c.dateKey, durationHours, events);
    if (!free) continue;
    slots.push({
      id: `${c.dateKey}T${free.time24}`,
      dateKey: c.dateKey,
      time24: free.time24,
      en: `${formatDateOptionEn(date)} at ${free.en}`,
      pt: `${formatDateOptionPt(date)} às ${free.pt}`,
      whyPt: c.whyPt,
      kind: c.kind,
      distanceMiles: c.distanceMiles,
    });
  }

  if (slots.length === 0) {
    return {
      ...base,
      status: 'none_free',
      statusPt: `Não achei um espaço de ${durationHours}h livre nas próximas semanas. A mensagem vai perguntar o melhor dia.`,
    };
  }
  return {
    durationHours,
    slots,
    status: 'ok',
    statusPt: `${slots.length} ${slots.length === 1 ? 'opção livre' : 'opções livres'} com ${durationHours}h de espaço.`,
  };
}

/** Converte as vagas escolhidas no formato que o gerador padrão de mensagem entende. */
export function slotsToAvailability(slots: LeadSlot[]): CalendarAvailabilityResult {
  if (slots.length === 0) {
    return { verifiedAvailable: false, reason: 'no_free_slots', verifiedSlots: [] };
  }
  return {
    verifiedAvailable: true,
    reason: 'verified',
    verifiedSlots: slots.map((s) => ({
      dateKey: s.dateKey,
      startTime: s.time24,
      en: s.en,
      pt: s.pt,
    })),
  };
}

// ----------------------------------------------------------
// 3. Quando pedir fotos
// ----------------------------------------------------------

const DIRTY_WORDS_RE =
  /\b(very dirty|really dirty|filthy|messy|mess|hoard\w*|neglected|hasn'?t been cleaned|haven'?t cleaned|years|construction|renovat\w*|pet hair|dog hair|cat hair|mold|grease|greasy|smok\w*|sujo|sujeira|bagun[cç]a|obra)\b/i;

export interface PhotoRuleResult {
  required: boolean;
  reasonsPt: string[];
}

/**
 * Regras fixas (o Claude pode acrescentar um motivo, mas nunca tira estes):
 * primeira limpeza, deep clean, move-in/out, sujeira moderada/pesada,
 * casa de 4+ quartos ou texto do lead falando em muita sujeira.
 */
export function photoRules(params: {
  serviceType: ServiceType;
  condition: HouseCondition;
  bedrooms: number;
  leadText: string;
}): PhotoRuleResult {
  const reasonsPt: string[] = [];
  const { serviceType, condition, bedrooms, leadText } = params;
  if (serviceType === 'visita_avulsa') return { required: false, reasonsPt };
  if (serviceType === 'deep_clean') reasonsPt.push('Deep clean (limpeza pesada)');
  if (serviceType === 'move_in_out') reasonsPt.push('Move-in/out');
  if (serviceType === 'primeira_avulsa') reasonsPt.push('Primeira limpeza');
  if (condition !== 'padrao') reasonsPt.push(`Sujeira ${condition}`);
  if (bedrooms >= 4) reasonsPt.push(`Casa grande (${bedrooms} quartos)`);
  if (DIRTY_WORDS_RE.test(leadText)) reasonsPt.push('A cliente fala em muita sujeira');
  return { required: reasonsPt.length > 0, reasonsPt };
}

// ----------------------------------------------------------
// 4. Valores em dólar que a mensagem pode citar
// ----------------------------------------------------------

export interface LeadPriceFacts {
  primary: number;
  primaryLabelEn: string;
  /** Deep clean é passado como faixa. */
  rangeMax: number | null;
  recurring: number | null;
  recurringLabelEn: string | null;
  /** Mensal: opção a cada duas semanas. */
  biweeklyOption: number | null;
  allowedAmounts: number[];
}

export function buildLeadPriceFacts(params: {
  input: LeadInputState;
  calc: PriceCalculationResult;
  finalPrimaryPrice: number;
  finalRecurringPrice: number | null;
  deepCleanRangeMarginPercent: number;
}): LeadPriceFacts {
  const { input, calc, finalPrimaryPrice, finalRecurringPrice } = params;
  const isDeep = input.serviceType === 'deep_clean';
  const rangeMax = isDeep
    ? Math.max(
        finalPrimaryPrice,
        computeDeepCleanRangeMax(finalPrimaryPrice, params.deepCleanRangeMarginPercent)
      )
    : null;
  const recurring =
    calc.isRecurring && typeof finalRecurringPrice === 'number' && finalRecurringPrice > 0
      ? finalRecurringPrice
      : null;
  const biweeklyOption =
    recurring !== null && input.frequency === 'mensal'
      ? calc.biweeklyTablePrice ?? calc.effectiveTier.quinzenal
      : null;
  const primaryLabelEn =
    input.serviceType === 'recorrente'
      ? 'first cleaning'
      : input.serviceType === 'deep_clean'
      ? 'deep cleaning (price range)'
      : input.serviceType === 'move_in_out'
      ? 'move-in/move-out cleaning (includes oven, fridge, cabinets, windows)'
      : input.serviceType === 'visita_avulsa'
      ? 'single task visit'
      : 'one-time cleaning';
  const recurringLabelEn =
    recurring === null
      ? null
      : input.frequency === 'semanal'
      ? 'weekly visits, per visit'
      : input.frequency === 'quinzenal'
      ? 'every other week visits, per visit'
      : 'monthly visits, per visit';
  const allowedAmounts = [finalPrimaryPrice, rangeMax, recurring, biweeklyOption].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
  );
  return {
    primary: finalPrimaryPrice,
    primaryLabelEn,
    rangeMax,
    recurring,
    recurringLabelEn,
    biweeklyOption,
    allowedAmounts: Array.from(new Set(allowedAmounts)),
  };
}

/** Valores em dólar citados no texto que NÃO vieram da tabela. */
export function findUnknownDollarAmounts(text: string, allowed: number[]): number[] {
  const found = Array.from(text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/g)).map(
    (m) => Number(m[1].replace(/,/g, ''))
  );
  return found.filter((n) => !allowed.some((a) => Math.abs(a - n) < 0.01));
}
