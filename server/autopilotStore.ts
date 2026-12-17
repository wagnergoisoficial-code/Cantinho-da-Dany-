// Estado do atendimento automático: Firestore serverOnly/autopilot (um documento,
// o navegador não lê nem grava direto) e o contexto dos leads em
// serverOnly/autopilotContext. Sem Firestore (teste local) fica na memória.
//
// Sem "parameter properties", enum ou namespace (o servidor roda com `node server.ts`).

import type { Firestore } from 'firebase-admin/firestore';
import type { AutoActionKind } from './autopilotRules.ts';

export type SmsMode = 'off' | 'approve' | 'auto_delay';

export interface AutopilotSettings {
  /** Botão "Pausar tudo": nada sai e nada novo é preparado. */
  paused: boolean;
  /** off = motor desligado; approve = prepara e a Dany envia com 1 clique; auto_delay = envia sozinho após autoSendDelayMinutes. */
  smsMode: SmsMode;
  /** Seguimentos (dia 1/3/7) também saem sozinhos no modo automático. Começa desligado. */
  autoFollowUps: boolean;
  /** Avisa por SMS os números do aviso de lead quando precisa da Dany ou a cliente pede ligação. */
  ownerAlerts: boolean;
  /** Espera do modo automático antes de enviar (minutos, 1 a 10). */
  autoSendDelayMinutes: number;
  /** Endereço físico no rodapé do e-mail (CAN-SPAM). Sem ele, nada sai por e-mail. */
  emailFooterAddress: string;
  /** Responder também no Messenger (só funciona depois da aprovação da Meta). */
  messengerEnabled: boolean;
  /** Horário de envio (CT): de 9h a 20h é o máximo da lei; pode ser mais curto. */
  windowStartHour: number;
  /** Hora em que a 1ª resposta ao formulário pode sair (7 a 12; 0 = na hora, qualquer horário; padrão 9). */
  firstStartHour: number;
  windowEndHour: number;
  sendOnSunday: boolean;
  /** Quando a cliente pede ligação, a IA (Vapi) liga sozinha (só no modo automático e no horário). */
  autoCallOnRequest: boolean;
  /** SMS não chegou e o lead tem e-mail: manda o mesmo texto por e-mail sozinho. */
  autoEmailOnSmsFail: boolean;
  /** Lead novo com e-mail: a 1ª mensagem vai por e-mail sozinha, na hora (qualquer horário). */
  autoFirstEmail: boolean;
  /** Lead novo com telefone: a 1ª mensagem vai por SMS sozinha (9h-20h; fora disso, às 9h). */
  autoFirstSms: boolean;
  /** Cliente escreveu e a resposta não sai sozinha agora: manda na hora um aviso curto (qualquer horário). */
  autoAck: boolean;
  /** Preço/agendar/"não agora": a resposta pronta do Copiloto também sai sozinha (modo automático), a qualquer hora. */
  autoAssist: boolean;
  /** Texto do aviso ({name} = primeiro nome). Vazio = texto padrão (muda dentro/fora do horário). */
  ackText: string;
  /** Teste: este número (do dono) é tratado como CLIENTE até testClientUntil (máx. 2 h). */
  testClientPhone: string;
  testClientUntil: string | null;
  dailyCap: number;
  perContactCap: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const DEFAULT_SETTINGS: AutopilotSettings = {
  paused: false,
  smsMode: 'approve',
  autoFollowUps: false,
  ownerAlerts: false,
  autoSendDelayMinutes: 2,
  emailFooterAddress: '',
  messengerEnabled: false,
  windowStartHour: 9,
  firstStartHour: 9,
  windowEndHour: 20,
  sendOnSunday: false,
  autoCallOnRequest: false,
  autoEmailOnSmsFail: true,
  autoFirstEmail: true,
  autoFirstSms: false,
  autoAck: true,
  autoAssist: true,
  ackText: '',
  testClientPhone: '',
  testClientUntil: null,
  dailyCap: 150,
  perContactCap: 2,
  updatedAt: null,
  updatedBy: null,
};

export type ItemStatus = 'draft' | 'needs_dany' | 'sending' | 'sent' | 'discarded' | 'resolved' | 'superseded';

export interface AutopilotItem {
  id: string;
  phone: string;
  kind: AutoActionKind;
  status: ItemStatus;
  reasons: string[];
  clientText: string;
  clientTextPt: string;
  basedOnSid: string;
  followUpStep: number | null;
  draftEn: string;
  draftPt: string;
  leadName: string;
  /** E-mail da cliente (só na 1ª mensagem de lead novo, quando o formulário trouxe). */
  email?: string;
  /** Quando o e-mail saiu (ISO). */
  emailSentAt?: string;
  /** Prova do pedido: quando o lead preencheu o formulário (ISO) e de onde veio. */
  leadCreatedAt?: string;
  leadSource?: string;
  /** Ligação da IA (Vapi): id e quando. */
  /** A Dany clicou fora do horário: sai sozinho quando abrir o horário (quem confirmou). */
  scheduledBy?: string;
  callId?: string;
  callAt?: string;
  /** Aviso urgente para a Dany junto com a resposta (cliente escolheu dia e hora, ou impaciente). */
  urgent?: string;
  /** Dia e hora que a resposta confirmou ("Saturday|Dec 19|9am"). */
  agreedSlot?: string;
  /** Aviso curto que saiu na hora quando ela escreveu (ISO), o texto e erro se não saiu. */
  ackSentAt?: string;
  ackText?: string;
  ackError?: string;
  /** Envio automático só depois desta hora (modo automático com espera). */
  sendAfter: string | null;
  /** Por que não saiu sozinho (fora do horário, limite...). */
  autoBlockedReason: string;
  sentBy: string;
  sentSid: string;
  error: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutopilotStats {
  day: string;
  autoSent: number;
  perContact: Record<string, number>;
  drafted: number;
  handoffs: number;
  callRequests: number;
  stops: number;
}

export interface AutopilotState {
  settings: AutopilotSettings;
  /** Último SMS já tratado por conversa (telefone +1...). */
  handled: Record<string, string>;
  /** Conversas que a Dany assumiu, até quando (ISO). */
  takeover: Record<string, string>;
  /** Quem pediu STOP (ISO de quando). */
  stopped: Record<string, string>;
  /** E-mails que pediram para não receber mais (minúsculo -> ISO). */
  emailStopped: Record<string, string>;
  /** Leads que já ganharam o item da 1ª mensagem (id do lead -> ISO). */
  firstDone: Record<string, string>;
  /** E-mail automático porque o SMS não chegou (telefone -> ISO, ou "falhou:ISO"). */
  emailedOnFail: Record<string, string>;
  /** Último aviso na hora por número (ISO): no máximo 1 a cada 2 h. */
  lastAck: Record<string, string>;
  /** Dia e hora combinados com a cliente (telefone -> JSON {slot, name, at}). Confere com a Agenda. */
  agreed: Record<string, string>;
  /** Já avisei que a Agenda está diferente (telefone -> "AAAA-MM-DD HH:MM" da Agenda). */
  agreedAlerted: Record<string, string>;
  /** E-mail de cada lead pelo telefone (+1...), guardado a cada sincronização (sobrevive à limpeza dos itens). */
  leadEmails: Record<string, string>;
  /**
   * Orçamento do lead montado pelo SERVIDOR na 1ª mensagem (telefone -> pedido-base
   * do Copiloto). Vale quando o app não mandou o contexto desse número: a conversa
   * continua com o preço certo em vez de virar "contato sem orçamento".
   */
  leadCtx: Record<string, LeadContextEntry>;
  /** E-mail automático só vale para SMS que falhou depois disso (ISO). Antes: já tratado na mão. */
  emailOnFailSince: string | null;
  /** 1ª mensagem automática só para lead que chegou depois disso (ISO). Os de antes seguem no clique. */
  autoFirstSince: string | null;
  items: Record<string, AutopilotItem>;
  stats: AutopilotStats;
  lastTickAt: string | null;
  lastTickSummary: string;
}

export interface LeadContextEntry {
  leadId: string;
  leadName: string;
  /** Pedido-base do Copiloto montado no app (sem companyFacts, que fica em shared). */
  body: Record<string, unknown>;
  updatedAt: string;
}

export interface AutopilotContext {
  shared: Record<string, unknown>;
  leads: Record<string, LeadContextEntry>;
  updatedAt: string | null;
}

export const MAX_ITEMS = 150;
export const MAX_CONTEXT_LEADS = 300;
export const MAX_LEAD_EMAILS = 500;

/** Últimos 10 dígitos (EUA): "+1 (203) 226-8523" e "2032268523" viram o mesmo. */
export function phoneKey(phone: string): string {
  const d = (phone || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

/** Guarda telefone -> e-mail (o mais novo fica por último; corta os mais velhos). */
export function rememberLeadEmail(state: AutopilotState, phone: string, email: string): boolean {
  const key = phoneKey(phone);
  const clean = (email || '').trim().toLowerCase();
  if (!key || !/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(clean)) return false;
  if (state.leadEmails[key] === clean) return false;
  delete state.leadEmails[key];
  state.leadEmails[key] = clean;
  const keys = Object.keys(state.leadEmails);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_LEAD_EMAILS))) delete state.leadEmails[k];
  return true;
}

/** E-mail conhecido para o telefone: mapa guardado, depois qualquer item (de qualquer status) do mesmo número. */
export function knownEmailFor(state: AutopilotState, phone: string): string {
  const key = phoneKey(phone);
  if (!key) return '';
  const valid = (e: unknown) => typeof e === 'string' && /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(e.trim());
  const fromMap = state.leadEmails[key];
  if (valid(fromMap)) return fromMap.trim().toLowerCase();
  const items = Object.values(state.items)
    .filter((i) => phoneKey(i.phone) === key && valid(i.email))
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return items[0] ? (items[0].email || '').trim().toLowerCase() : '';
}

export function emptyStats(day: string): AutopilotStats {
  return { day, autoSent: 0, perContact: {}, drafted: 0, handoffs: 0, callRequests: 0, stops: 0 };
}

export function emptyState(day: string): AutopilotState {
  return {
    settings: { ...DEFAULT_SETTINGS },
    handled: {},
    takeover: {},
    stopped: {},
    emailStopped: {},
    firstDone: {},
    emailedOnFail: {},
    leadEmails: {},
    leadCtx: {},
    lastAck: {},
    agreed: {},
    agreedAlerted: {},
    emailOnFailSince: null,
    autoFirstSince: null,
    items: {},
    stats: emptyStats(day),
    lastTickAt: null,
    lastTickSummary: '',
  };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(asRecord(v))) if (typeof val === 'string') out[k] = val;
  return out;
}

export function sanitizeSettings(raw: unknown, base: AutopilotSettings = DEFAULT_SETTINGS): AutopilotSettings {
  const r = asRecord(raw);
  const mode = r.smsMode === 'off' || r.smsMode === 'approve' || r.smsMode === 'auto_delay' ? r.smsMode : base.smsMode;
  const num = (v: unknown, def: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  return {
    paused: typeof r.paused === 'boolean' ? r.paused : base.paused,
    smsMode: mode,
    autoFollowUps: typeof r.autoFollowUps === 'boolean' ? r.autoFollowUps : base.autoFollowUps,
    ownerAlerts: typeof r.ownerAlerts === 'boolean' ? r.ownerAlerts : base.ownerAlerts,
    autoSendDelayMinutes: num(r.autoSendDelayMinutes, base.autoSendDelayMinutes, 0, 10),
    emailFooterAddress:
      typeof r.emailFooterAddress === 'string' ? r.emailFooterAddress.replace(/[\r\n]+/g, ' ').trim().slice(0, 160) : base.emailFooterAddress,
    windowStartHour: num(r.windowStartHour, base.windowStartHour, 9, 19),
    firstStartHour: Number(r.firstStartHour) === 0 && r.firstStartHour !== null && r.firstStartHour !== '' ? 0 : num(r.firstStartHour, base.firstStartHour ?? 9, 7, 12),
    windowEndHour: num(r.windowEndHour, base.windowEndHour, 10, 20),
    sendOnSunday: typeof r.sendOnSunday === 'boolean' ? r.sendOnSunday : base.sendOnSunday,
    messengerEnabled: typeof r.messengerEnabled === 'boolean' ? r.messengerEnabled : base.messengerEnabled,
    autoCallOnRequest: typeof r.autoCallOnRequest === 'boolean' ? r.autoCallOnRequest : base.autoCallOnRequest,
    autoEmailOnSmsFail: typeof r.autoEmailOnSmsFail === 'boolean' ? r.autoEmailOnSmsFail : base.autoEmailOnSmsFail,
    autoFirstEmail: typeof r.autoFirstEmail === 'boolean' ? r.autoFirstEmail : base.autoFirstEmail,
    autoFirstSms: typeof r.autoFirstSms === 'boolean' ? r.autoFirstSms : base.autoFirstSms,
    autoAck: typeof r.autoAck === 'boolean' ? r.autoAck : base.autoAck,
    autoAssist: typeof r.autoAssist === 'boolean' ? r.autoAssist : base.autoAssist,
    ackText: typeof r.ackText === 'string' ? r.ackText.replace(/[\r\n]+/g, ' ').trim().slice(0, 300) : base.ackText,
    testClientPhone: typeof r.testClientPhone === 'string' ? r.testClientPhone.replace(/[^\d+]/g, '').slice(0, 16) : base.testClientPhone || '',
    testClientUntil: (() => {
      const v = r.testClientUntil === undefined ? base.testClientUntil : r.testClientUntil;
      if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return null;
      // Nunca mais que 2 h para frente.
      return new Date(Math.min(Date.parse(v), Date.now() + 2 * 60 * 60_000)).toISOString();
    })(),
    dailyCap: num(r.dailyCap, base.dailyCap, 1, 300),
    perContactCap: num(r.perContactCap, base.perContactCap, 1, 3),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : base.updatedAt,
    updatedBy: typeof r.updatedBy === 'string' ? r.updatedBy : base.updatedBy,
  };
}

export function normalizeState(raw: unknown, day: string): AutopilotState {
  const r = asRecord(raw);
  const state = emptyState(day);
  state.settings = sanitizeSettings(r.settings);
  state.handled = asStringMap(r.handled);
  state.takeover = asStringMap(r.takeover);
  state.stopped = asStringMap(r.stopped);
  state.firstDone = asStringMap(r.firstDone);
  state.emailStopped = asStringMap(r.emailStopped);
  state.emailedOnFail = asStringMap(r.emailedOnFail);
  state.leadEmails = asStringMap(r.leadEmails);
  state.leadCtx = sanitizeLeadCtx(r.leadCtx);
  state.lastAck = asStringMap(r.lastAck);
  state.agreed = asStringMap(r.agreed);
  state.agreedAlerted = asStringMap(r.agreedAlerted);
  state.autoFirstSince = typeof r.autoFirstSince === 'string' && !Number.isNaN(Date.parse(r.autoFirstSince)) ? r.autoFirstSince : null;
  state.emailOnFailSince = typeof r.emailOnFailSince === 'string' && !Number.isNaN(Date.parse(r.emailOnFailSince)) ? r.emailOnFailSince : null;
  const items = asRecord(r.items);
  for (const [id, item] of Object.entries(items)) {
    const it = asRecord(item);
    if (typeof it.phone !== 'string' || typeof it.status !== 'string') continue;
    state.items[id] = it as unknown as AutopilotItem;
  }
  const stats = asRecord(r.stats);
  if (stats.day === day) state.stats = { ...emptyStats(day), ...(stats as unknown as AutopilotStats), perContact: asRecord(stats.perContact) as Record<string, number> };
  state.lastTickAt = typeof r.lastTickAt === 'string' ? r.lastTickAt : null;
  state.lastTickSummary = typeof r.lastTickSummary === 'string' ? r.lastTickSummary : '';
  return state;
}

export const MAX_LEAD_CTX = 25;
const LEAD_CTX_KEEP_MS = 7 * 24 * 60 * 60_000;

/** Orçamentos do servidor: só os 25 mais novos e de até 7 dias (o documento é pago por tamanho). */
export function sanitizeLeadCtx(raw: unknown, nowMs = Date.now()): Record<string, LeadContextEntry> {
  const list: [string, LeadContextEntry][] = [];
  for (const [phone, v] of Object.entries(asRecord(raw))) {
    const e = asRecord(v);
    const body = asRecord(e.body);
    const updatedAt = typeof e.updatedAt === 'string' ? e.updatedAt : '';
    const at = Date.parse(updatedAt);
    if (!phone || !Number.isFinite(at) || nowMs - at > LEAD_CTX_KEEP_MS || Object.keys(body).length === 0) continue;
    list.push([
      phone,
      {
        leadId: typeof e.leadId === 'string' ? e.leadId.slice(0, 120) : '',
        leadName: typeof e.leadName === 'string' ? e.leadName.slice(0, 80) : '',
        body,
        updatedAt,
      },
    ]);
  }
  list.sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt));
  return Object.fromEntries(list.slice(0, MAX_LEAD_CTX));
}

/** Mantém só os itens mais novos (os abertos sempre ficam). */
export function pruneItems(items: Record<string, AutopilotItem>): Record<string, AutopilotItem> {
  const list = Object.values(items);
  if (list.length <= MAX_ITEMS) return items;
  const isOpen = (i: AutopilotItem) => i.status === 'draft' || i.status === 'needs_dany' || i.status === 'sending';
  const open = list.filter(isOpen);
  const closed = list
    .filter((i) => !isOpen(i))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(0, MAX_ITEMS - open.length));
  const out: Record<string, AutopilotItem> = {};
  for (const i of [...open, ...closed]) out[i.id] = i;
  return out;
}

/** Batida do relógio ("Última verificação") só é gravada sozinha a cada 15 min. */
export const TICK_HEARTBEAT_MS = 15 * 60_000;

/** Tudo do estado menos a hora/resumo da última rodada (que muda a cada minuto). */
export function stateFingerprint(state: AutopilotState): string {
  const { lastTickAt: _at, lastTickSummary: _sum, ...rest } = JSON.parse(JSON.stringify(state)) as AutopilotState;
  return JSON.stringify(rest);
}

/** Grava se mudou algo além da batida, ou se a última batida gravada ficou velha. */
export function shouldWriteState(beforeFingerprint: string, beforeTickAt: string | null, after: AutopilotState): boolean {
  if (!beforeFingerprint) return true;
  if (stateFingerprint(after) !== beforeFingerprint) return true;
  if (after.lastTickAt === beforeTickAt) return false;
  const prev = beforeTickAt ? Date.parse(beforeTickAt) : NaN;
  const next = after.lastTickAt ? Date.parse(after.lastTickAt) : NaN;
  if (!Number.isFinite(prev) || !Number.isFinite(next)) return true;
  return next - prev >= TICK_HEARTBEAT_MS;
}

/** Quanto tempo uma leitura do banco vale (economiza a cota diária de leituras). */
export const READ_CACHE_MS = 45_000;

export interface AutopilotStore {
  read(day: string): Promise<AutopilotState>;
  /** Lê, muda e grava de uma vez (transação no Firestore). */
  update<T>(day: string, fn: (state: AutopilotState) => T): Promise<{ state: AutopilotState; result: T }>;
  readContext(): Promise<AutopilotContext>;
  writeContext(ctx: AutopilotContext): Promise<void>;
}

export function createAutopilotStore(getDb: () => Firestore | null): AutopilotStore {
  let memState: unknown = null;
  let memContext: AutopilotContext = { shared: {}, leads: {}, updatedAt: null };
  let lastContextJson: string | null = null;
  let lastContextWriteAt = 0;
  /** Contexto sem as horas (updatedAt muda a cada envio mesmo sem mudar nada). */
  const contextJson = (ctx: AutopilotContext) =>
    JSON.stringify({
      shared: ctx.shared,
      leads: Object.fromEntries(Object.entries(ctx.leads).map(([k, v]) => [k, { ...v, updatedAt: '' }])),
    });
  // Leitura guardada por pouco tempo: várias rodadas por minuto (relógio do Cloud,
  // app aberto em 2 aparelhos, servidor) liam o mesmo documento grande do banco.
  let stateCache: { at: number; data: unknown } | null = null;
  let contextCache: { at: number; ctx: AutopilotContext } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    async read(day) {
      const db = getDb();
      if (!db) return normalizeState(memState, day);
      if (stateCache && Date.now() - stateCache.at < READ_CACHE_MS) {
        return normalizeState(JSON.parse(JSON.stringify(stateCache.data)), day);
      }
      const snap = await db.collection('serverOnly').doc('autopilot').get();
      const data = snap.exists ? snap.data() : null;
      stateCache = { at: Date.now(), data: JSON.parse(JSON.stringify(data ?? null)) };
      return normalizeState(data, day);
    },
    update(day, fn) {
      return serialize(async () => {
        const db = getDb();
        if (!db) {
          const state = normalizeState(memState, day);
          const result = fn(state);
          state.items = pruneItems(state.items);
          memState = JSON.parse(JSON.stringify(state));
          return { state, result };
        }
        const ref = db.collection('serverOnly').doc('autopilot');
        return db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const state = normalizeState(snap.exists ? snap.data() : null, day);
          const before = snap.exists ? stateFingerprint(state) : '';
          const beforeTick = state.lastTickAt;
          const result = fn(state);
          state.items = pruneItems(state.items);
          // Banco grátis tem cota diária de gravação (por KB). Só grava se mudou algo
          // de verdade; o "Última verificação" é gravado no máximo a cada 15 min.
          if (!shouldWriteState(before, beforeTick, state)) return { state, result };
          tx.set(ref, JSON.parse(JSON.stringify(state)));
          return { state, result };
        }).then((out) => {
          // Depois da transação o estado certo é o que acabou de ser lido/gravado.
          stateCache = null;
          return out;
        });
      });
    },
    async readContext() {
      const db = getDb();
      if (!db) return memContext;
      if (contextCache && Date.now() - contextCache.at < READ_CACHE_MS) return contextCache.ctx;
      const snap = await db.collection('serverOnly').doc('autopilotContext').get();
      const data = asRecord(snap.exists ? snap.data() : null);
      const ctx: AutopilotContext = {
        shared: asRecord(data.shared),
        leads: asRecord(data.leads) as unknown as Record<string, LeadContextEntry>,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
      };
      contextCache = { at: Date.now(), ctx };
      return ctx;
    },
    async writeContext(ctx) {
      const db = getDb();
      const clean = JSON.parse(JSON.stringify(ctx)) as AutopilotContext;
      if (!db) {
        memContext = clean;
        return;
      }
      // Mesmo conteúdo de antes (o app reenvia de tempos em tempos): só grava de novo
      // depois de 1 h, para os horários livres não ficarem "velhos" (limite de 2 h).
      const json = contextJson(clean);
      if (json === lastContextJson && Date.now() - lastContextWriteAt < 60 * 60_000) return;
      await db.collection('serverOnly').doc('autopilotContext').set(clean);
      contextCache = { at: Date.now(), ctx: clean };
      lastContextJson = json;
      lastContextWriteAt = Date.now();
    },
  };
}

/** Número do dono liberado como cliente (teste), se ainda vale. Devolve como está salvo. */
export function activeTestClientPhone(settings: Pick<AutopilotSettings, 'testClientPhone' | 'testClientUntil'>, nowMs = Date.now()): string {
  if (!settings.testClientPhone || !settings.testClientUntil) return '';
  return Date.parse(settings.testClientUntil) > nowMs ? settings.testClientPhone : '';
}

/** Número de teste em +1XXXXXXXXXX (como as conversas guardam), ou '' se o teste acabou. */
export function testPhoneE164(settings: Pick<AutopilotSettings, 'testClientPhone' | 'testClientUntil'>, nowMs = Date.now()): string {
  const digits = activeTestClientPhone(settings, nowMs).replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return '';
}

/**
 * Modo teste ligado ou renovado: o número de teste começa limpo, como uma cliente nova.
 * Tira "Agente pausado", agenda combinada e aviso de testes antigos e fecha itens abertos
 * desse número. STOP continua valendo (só a pessoa desfaz).
 */
const RESET_KEEP_RECENT_MS = 15 * 60_000;
export function resetTestPhoneState(state: AutopilotState, phone: string, nowIso: string): number {
  if (!phone) return 0;
  let changed = 0;
  for (const map of [state.takeover, state.agreed, state.agreedAlerted, state.lastAck]) {
    if (map && map[phone]) {
      delete map[phone];
      changed += 1;
    }
  }
  // O que acabou de chegar (formulário de agora) fica: só limpa o que é de antes.
  const fresh = (iso: string | undefined) => Boolean(iso) && Date.parse(nowIso) - Date.parse(iso as string) < RESET_KEEP_RECENT_MS;
  if (state.leadCtx && state.leadCtx[phone] && !fresh(state.leadCtx[phone].updatedAt)) {
    delete state.leadCtx[phone];
    changed += 1;
  }
  for (const it of Object.values(state.items)) {
    if (it.phone === phone && (it.status === 'draft' || it.status === 'needs_dany') && !fresh(it.createdAt)) {
      it.status = 'superseded';
      it.reasons = [...it.reasons, 'modo teste renovado: conversa começa do zero'];
      it.updatedAt = nowIso;
      changed += 1;
    }
  }
  return changed;
}

/**
 * Desde quando contar mensagens já enviadas a este número (para não mandar 2 "primeiras").
 * Número de teste: só desde que o modo teste foi ligado (os testes de antes não contam).
 */
export function countSinceMs(state: AutopilotState, phone: string, nowMs: number, windowMs = 48 * 60 * 60_000): number {
  const base = nowMs - windowMs;
  if (phone && phone === testPhoneE164(state.settings, nowMs)) {
    const start = Date.parse(state.settings.testClientUntil || '') - 60 * 60_000;
    if (Number.isFinite(start)) return Math.max(base, start);
  }
  return base;
}
