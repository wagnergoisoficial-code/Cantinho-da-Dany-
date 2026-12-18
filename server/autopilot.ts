// Atendimento automático (SMS): a "rodada" do motor.
//
// Cada rodada (a cada ~1 a 5 min, chamada pelo agendador ou pelo app aberto):
// 1. lê as conversas do Twilio;
// 2. decide o que fazer em cada uma (autopilotRules.ts);
// 3. prepara o rascunho com o Copiloto (mesmas regras, manual e promoções);
// 4. no modo "aprovar", PARA aqui: a Dany envia com 1 clique;
//    no modo automático com espera, envia depois da espera configurada (padrão 2 min) se todas as travas deixarem.
//
// Tudo que fala com o mundo (Twilio, Claude, Firestore) entra por `deps`, para dar
// para testar sem mandar nada.

import {
  decideForThread,
  isWithinSendingWindow,
  nextWindowOpening,
  windowFromSettings,
  windowForKind,
  ANY_TIME_WINDOW,
  clientWroteRecently,
  smsFailedWithoutReply,
  sendBlockReason,
  buildAckText,
  ackNotWanted,
  wantsHuman,
  WANTS_HUMAN_REASON,
  CANCEL_REASON,
  ACK_MIN_GAP_MS,
  type AutoDecision,
  type AutoThread,
} from './autopilotRules.ts';
import {
  phoneKey,
  testPhoneE164,
  countSinceMs,
  type AutopilotItem,
  type AutopilotState,
  type AutopilotStore,
} from './autopilotStore.ts';
import { supersedeContactedFirsts } from './autopilotFirst.ts';
import { emailFooterProblem } from './emailRules.ts';
import { decodeSlot, findAgendaMismatch, type CalendarEventLike } from './agendaCheck.ts';
import { firstNameFromGreeting } from './schedulingGuard.ts';
import { looksLikeMessengerForm } from './messengerFormLeads.ts';

export const DEFAULT_AUTO_SEND_DELAY_MS = 2 * 60_000;

export function autoSendDelayMs(minutes: number | undefined): number {
  const n = Number(minutes);
  // 0 = na hora: sai na mesma rodada em que a resposta fica pronta.
  return Number.isFinite(n) && n >= 0 && n <= 10 ? Math.round(n) * 60_000 : DEFAULT_AUTO_SEND_DELAY_MS;
}
/**
 * Números que o robô NUNCA toca (nem resposta, nem aviso, nem seguimento): a Dany fala pessoalmente.
 * Debbie (203) 527-2817: pedido do Wagner em 2026-12-16 ("não responde mais a Debbie").
 */
export const DANY_ONLY_PHONES = new Set<string>(['+12035272817', '+12039431952']); // Debbie, Ennio (Newtown)

export function isDanyOnlyPhone(phone: string): boolean {
  const digits = (phone || '').replace(/\D/g, '');
  const e164 = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith('1') ? `+${digits}` : phone;
  return DANY_ONLY_PHONES.has(e164);
}

/**
 * Clientes só da Dany pelo NOME (quando o número não está à mão). Ennio Dinino Sr. (Newtown,
 * 2026-12-16): Wagner mandou travar até ele liberar. Vale para o nome da conversa (Messenger),
 * o nome do lead e qualquer mensagem da conversa que cite o nome ("Hi Ennio").
 */
export const DANY_ONLY_NAMES: RegExp[] = [/\bennio\b/i];

export function isDanyOnlyName(text: string | null | undefined): boolean {
  const t = text || '';
  return Boolean(t) && DANY_ONLY_NAMES.some((rx) => rx.test(t));
}

/** Números das conversas que são só da Dany (pelo número fixo ou pelo nome citado na conversa). */
export function danyOnlyPhonesIn(threads: AutoThread[], leadNames: Record<string, string> = {}): Set<string> {
  const out = new Set<string>();
  for (const t of threads) {
    if (
      isDanyOnlyPhone(t.phone) ||
      isDanyOnlyName(t.name) ||
      isDanyOnlyName(leadNames[t.phone]) ||
      t.messages.some((m) => isDanyOnlyName(m.body))
    ) {
      out.add(t.phone);
    }
  }
  return out;
}

/** No máximo quantas conversas novas o Claude prepara por rodada (custo e tempo). */
export const MAX_DRAFTS_PER_TICK = 6;
/** Messenger: a Meta só deixa responder até 24 h depois da última mensagem dela (folga de 1 h). */
export const MESSENGER_REPLY_WINDOW_MS = 23 * 60 * 60_000;
/** "Enviando" travado há mais que isso vira "precisa da Dany". */
const STUCK_SENDING_MS = 10 * 60_000;
const MAX_FAIL_EMAILS_PER_TICK = 5;
/** Se o e-mail falhou (Gmail desconectado...), tenta de novo só depois de 6 h. */
const FAIL_EMAIL_RETRY_MS = 6 * 60 * 60_000;

export interface DraftResult {
  replyEn: string;
  replyPt: string;
  clientTextPt: string;
  needsDany: boolean;
  danyReason: string;
  /** A resposta sai, mas a Dany recebe aviso urgente (ex.: cliente escolheu dia e hora). */
  urgentPt?: string;
  /** Dia e hora que a resposta confirma ("Saturday|Dec 19|9am"), para conferir com a Agenda. */
  agreedSlot?: string;
}

export interface AutopilotDeps {
  store: AutopilotStore;
  loadThreads: (settings: AutopilotState['settings']) => Promise<AutoThread[]>;
  /** Nome do lead pelo telefone (quando a calculadora conhece). */
  leadNameFor: (phone: string) => Promise<string>;
  draftReply: (thread: AutoThread, decision: AutoDecision) => Promise<DraftResult>;
  /** null = não dá para fazer seguimento automático deste número (sem orçamento). */
  draftFollowUp: (thread: AutoThread, decision: AutoDecision) => Promise<DraftResult | null>;
  sendSms: (to: string, text: string) => Promise<{ sid: string }>;
  alertOwners: (text: string) => Promise<void>;
  /** Ligação da IA quando a cliente pede (opcional). */
  placeCall?: (item: AutopilotItem) => Promise<{ callId: string }>;
  /** E-mail do lead pelo telefone ('' se não tem). */
  emailFor?: (phone: string, state: AutopilotState) => Promise<string>;
  /** Envia e-mail pelo Gmail da empresa (rodapé já incluso). */
  sendEmail?: (to: string, smsText: string, footer: string) => Promise<{ id: string }>;
  /** Eventos da Agenda (próximos dias) para conferir a hora combinada. Opcional. */
  loadCalendarEvents?: () => Promise<CalendarEventLike[] | null>;
  now?: () => Date;
  dayOf: (date: Date) => string;
}

export interface TickResult {
  skipped?: string;
  threads: number;
  decisions: number;
  drafts: number;
  handoffs: number;
  autoSent: number;
  autoBlocked: number;
  errors: number;
  emailsSent?: number;
  acksSent?: number;
}

function newId(phone: string, sid: string): string {
  return `${phone.replace(/\D/g, '')}-${sid}`.slice(0, 80);
}

function last4(phone: string): string {
  return phone.replace(/\D/g, '').slice(-4);
}

function openItemsFor(state: AutopilotState, phone: string): AutopilotItem[] {
  return Object.values(state.items).filter(
    (i) => i.phone === phone && (i.status === 'draft' || i.status === 'needs_dany')
  );
}

/** O robô já mandou algo para este número nas últimas 48 h (outro item). */
function sentRecentlyTo(state: AutopilotState, phone: string, exceptId: string, now: Date): boolean {
  return Object.values(state.items).some(
    (i) =>
      i.id !== exceptId &&
      i.phone === phone &&
      (i.status === 'sent' || i.status === 'sending') &&
      Date.parse(i.updatedAt) >= countSinceMs(state, phone, now.getTime())
  );
}

function isTakenOver(state: AutopilotState, phone: string, now: Date): boolean {
  const until = state.takeover[phone];
  return Boolean(until) && Date.parse(until) > now.getTime();
}

function ownerAlertText(item: AutopilotItem): string {
  const where = item.phone.startsWith('fb:') ? 'Messenger' : `final ${last4(item.phone)}`;
  const who = item.leadName ? `${item.leadName} (${where})` : where;
  const what =
    item.kind === 'call_request'
      ? 'PEDIU LIGAÇÃO'
      : item.kind === 'failed'
      ? 'SMS NÃO CHEGOU'
      : item.urgent
      ? 'URGENTE, FECHAR AGENDA'
      : item.status === 'draft'
      ? 'CLIENTE ESCREVEU, RESPOSTA PRONTA'
      : 'PRECISA DE VOCÊ';
  const ack = item.ackSentAt ? ' Ela já recebeu um aviso de que você responde logo.' : '';
  return `Dany Clean Pro: ${what}. ${who}: ${item.reasons[0] || ''}.${ack} Abra a calculadora > Atendimento.`.slice(0, 300);
}

let running: Promise<TickResult> | null = null;

/** Uma rodada por vez neste servidor (o agendador e o app podem chamar juntos). */
export function runAutopilotTick(deps: AutopilotDeps): Promise<TickResult> {
  if (running) return running.then(() => ({ skipped: 'rodada já em andamento', threads: 0, decisions: 0, drafts: 0, handoffs: 0, autoSent: 0, autoBlocked: 0, errors: 0 }));
  running = tick(deps).finally(() => {
    running = null;
  });
  return running;
}

async function tick(deps: AutopilotDeps): Promise<TickResult> {
  const now = (deps.now || (() => new Date()))();
  const day = deps.dayOf(now);
  const result: TickResult = { threads: 0, decisions: 0, drafts: 0, handoffs: 0, autoSent: 0, autoBlocked: 0, errors: 0 };
  const state = await deps.store.read(day);
  const settings = state.settings;
  // Modo teste: o número do dono (ele consentiu) recebe a qualquer hora, para testar de verdade.
  const testPhone = testPhoneE164(settings, now.getTime());
  const windowFor = (kind: string, phone: string, s: typeof settings) =>
    testPhone && phone === testPhone ? ANY_TIME_WINDOW : windowForKind(kind, s);

  if (settings.smsMode === 'off') {
    result.skipped = 'motor desligado';
  } else if (settings.paused) {
    result.skipped = 'pausado';
  }
  if (result.skipped) {
    await deps.store.update(day, (s) => {
      s.lastTickAt = now.toISOString();
      s.lastTickSummary = result.skipped || '';
    });
    return result;
  }

  // Conversas só da Dany ficam fora da rodada inteira; e nenhum SMS sai para elas, por nenhum caminho.
  const allThreads = await deps.loadThreads(settings);
  const blocked = danyOnlyPhonesIn(allThreads);
  for (const it of Object.values(state.items)) {
    if (isDanyOnlyName(it.leadName)) blocked.add(it.phone);
  }
  const isBlocked = (phone: string) => isDanyOnlyPhone(phone) || blocked.has(phone);
  const threads = allThreads.filter((t) => !isBlocked(t.phone));
  const rawSendSms = deps.sendSms;
  const rawPlaceCall = deps.placeCall;
  const rawSendEmail = deps.sendEmail;
  deps = {
    ...deps,
    sendSms: async (to, text) => {
      if (isBlocked(to) || isDanyOnlyName(text)) throw new Error('cliente só da Dany: o robô não envia');
      // Botão "Pausar agente" da conversa (ou "Eu assumo"): nada sai para este número.
      if (isTakenOver(await deps.store.read(day), to, now)) throw new Error('agente pausado nesta conversa');
      return rawSendSms(to, text);
    },
    placeCall: rawPlaceCall
      ? async (item) => {
          if (isBlocked(item.phone) || isDanyOnlyName(item.leadName)) throw new Error('cliente só da Dany: a IA não liga');
          if (isTakenOver(await deps.store.read(day), item.phone, now)) throw new Error('agente pausado nesta conversa: a IA não liga');
          const t = allThreads.find((x) => x.phone === item.phone);
          if (t && t.messages.some((m) => m.direction === 'in' && wantsHuman(m.body))) {
            throw new Error('a cliente pediu pessoa, não IA: a IA não liga');
          }
          return rawPlaceCall(item);
        }
      : undefined,
    sendEmail: rawSendEmail
      ? async (to, smsText, footer) => {
          if (isDanyOnlyName(smsText)) throw new Error('cliente só da Dany: o robô não manda e-mail');
          return rawSendEmail(to, smsText, footer);
        }
      : undefined,
  };
  result.threads = threads.length;
  const byPhone = new Map(threads.map((t) => [t.phone, t]));
  // 1ª mensagem de lead novo que perdeu o sentido (já houve SMS com o número).
  const contacted = new Set(threads.filter((t) => t.messages.length > 0).map((t) => t.phone));
  if (Object.values(state.items).some((i) => i.kind === 'first' && (i.status === 'draft' || i.status === 'needs_dany') && contacted.has(i.phone))) {
    await deps.store.update(day, (s) => {
      supersedeContactedFirsts(s, contacted, now);
    });
  }

  // ---------- 1) decidir e preparar ----------
  const newItems: AutopilotItem[] = [];
  const handledUpdates: Record<string, string> = {};
  const stops: string[] = [];
  /** Itens que nasceram de mensagem DELA (podem ganhar o aviso na hora). */
  const inboundIds = new Set<string>();
  let draftsBudget = MAX_DRAFTS_PER_TICK;

  for (const thread of threads) {
    const decision = decideForThread(thread, now, state.handled[thread.phone] || null);
    if (decision.kind === 'none') continue;
    // A Dany assumiu: só o STOP continua valendo.
    if (decision.kind !== 'stop' && isTakenOver(state, thread.phone, now)) continue;
    if (decision.kind === 'followup' && state.stopped[thread.phone]) continue;
    // Messenger: sem seguimento (regra das 24 h da Meta) e só responde dentro da janela.
    if (thread.phone.startsWith('fb:')) {
      if (decision.kind === 'followup' || decision.kind === 'failed') continue;
      const lastIn = [...thread.messages].reverse().find((m) => m.direction === 'in');
      if (!lastIn || now.getTime() - Date.parse(lastIn.at) > MESSENGER_REPLY_WINDOW_MS) continue;
      // Caso Daniel (18/12): o formulário do anúncio que chega pelo Messenger NÃO é conversa.
      // A 1ª mensagem (por SMS) já responde a ele; responder aqui também = 2 mensagens.
      if (decision.kind !== 'stop' && looksLikeMessengerForm(lastIn.body || '')) {
        handledUpdates[thread.phone] = decision.basedOnSid;
        continue;
      }
    }
    result.decisions += 1;

    const nowIso = now.toISOString();
    const base: AutopilotItem = {
      id: newId(thread.phone, decision.basedOnSid),
      phone: thread.phone,
      kind: decision.kind,
      status: 'needs_dany',
      reasons: decision.reasons,
      clientText: decision.clientText.slice(0, 1500),
      clientTextPt: '',
      basedOnSid: decision.basedOnSid,
      followUpStep: decision.followUpStep ?? null,
      draftEn: '',
      draftPt: '',
      leadName: '',
      sendAfter: null,
      autoBlockedReason: '',
      sentBy: '',
      sentSid: '',
      error: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    if (decision.kind === 'reply' || decision.kind === 'handoff' || decision.kind === 'call_request') inboundIds.add(base.id);
    try {
      base.leadName = (
        thread.name ||
        (await deps.leadNameFor(thread.phone)) ||
        // Conversa sem ficha (caso Ennio): o nome do nosso cumprimento "Hi Ennio, ...".
        firstNameFromGreeting(thread.messages.filter((m) => m.direction === 'out').map((m) => m.body))
      ).slice(0, 80);
    } catch {
      base.leadName = '';
    }

    if (decision.kind === 'stop') {
      stops.push(thread.phone);
      handledUpdates[thread.phone] = decision.basedOnSid;
      newItems.push({ ...base, status: 'resolved' });
      continue;
    }
    if (decision.kind === 'failed' || decision.kind === 'handoff' || decision.kind === 'call_request') {
      handledUpdates[thread.phone] = decision.basedOnSid;
      newItems.push(base);
      result.handoffs += 1;
      continue;
    }

    // reply / followup: precisa do Claude.
    if (draftsBudget <= 0) continue; // fica para a próxima rodada (não marca como tratado)
    draftsBudget -= 1;
    try {
      const draft =
        decision.kind === 'reply'
          ? await deps.draftReply(thread, decision)
          : await deps.draftFollowUp(thread, decision);
      handledUpdates[thread.phone] = decision.basedOnSid;
      if (!draft) continue; // sem orçamento: seguimento fica com a Dany pelo "Mandar hoje"
      base.clientTextPt = draft.clientTextPt.slice(0, 1500);
      if (draft.needsDany || !draft.replyEn.trim()) {
        newItems.push({
          ...base,
          kind: 'handoff',
          reasons: [draft.danyReason || 'o Copiloto pediu para confirmar com a Dany'],
        });
        result.handoffs += 1;
        continue;
      }
      const autoAllowed =
        settings.smsMode === 'auto_delay' &&
        (!decision.assist || settings.autoAssist) &&
        (decision.kind === 'reply' || settings.autoFollowUps);
      const urgent = (draft.urgentPt || '').trim().slice(0, 240);
      newItems.push({
        ...base,
        ...(urgent ? { urgent, reasons: [urgent, ...base.reasons] } : {}),
        ...(urgent && draft.agreedSlot ? { agreedSlot: draft.agreedSlot.slice(0, 80) } : {}),
        status: 'draft',
        draftEn: draft.replyEn.slice(0, 1200),
        draftPt: draft.replyPt.slice(0, 1500),
        sendAfter: autoAllowed ? new Date(now.getTime() + autoSendDelayMs(settings.autoSendDelayMinutes)).toISOString() : null,
      });
      result.drafts += 1;
    } catch (err) {
      result.errors += 1;
      handledUpdates[thread.phone] = decision.basedOnSid;
      newItems.push({
        ...base,
        kind: 'handoff',
        reasons: ['não consegui preparar a resposta, responda pela aba Conversas'],
        error: err instanceof Error ? err.message.slice(0, 200) : 'erro',
      });
      result.handoffs += 1;
    }
  }

  // Grava decisões (de uma vez, sem duplicar se outra rodada já tratou).
  const alerts: AutopilotItem[] = [];
  const stored: AutopilotItem[] = [];
  await deps.store.update(day, (s) => {
    for (const phone of stops) {
      s.stopped[phone] = s.stopped[phone] || now.toISOString();
      for (const open of openItemsFor(s, phone)) {
        open.status = 'superseded';
        open.updatedAt = now.toISOString();
      }
      s.stats.stops += 1;
    }
    for (const item of newItems) {
      if (s.items[item.id]) continue;
      if (s.handled[item.phone] === item.basedOnSid && !stops.includes(item.phone)) continue;
      // Item novo substitui o que estava aberto para o mesmo número.
      for (const open of openItemsFor(s, item.phone)) {
        open.status = 'superseded';
        open.updatedAt = now.toISOString();
      }
      s.items[item.id] = item;
      stored.push(item);
      // Pediu pessoa / não quer IA: o robô sai desta conversa por 30 dias (igual "Eu assumo").
      // Agenda já confirmada (dia, hora e endereço): não pergunta mais nada, sem seguimento por 30 dias.
      if (item.reasons.includes(WANTS_HUMAN_REASON) || item.reasons.some((r) => /agenda já confirmada/.test(r))) {
        s.takeover[item.phone] = new Date(now.getTime() + 30 * 24 * 60 * 60_000).toISOString();
      }
      if (item.status === 'draft') s.stats.drafted += 1;
      // Cliente marcou dia/hora ou está impaciente: a Dany fica sabendo na hora.
      if (item.status === 'draft' && item.urgent) alerts.push(item);
      if (item.status === 'needs_dany') {
        s.stats.handoffs += 1;
        if (item.kind === 'call_request') s.stats.callRequests += 1;
        alerts.push(item);
      }
    }
    for (const [phone, sid] of Object.entries(handledUpdates)) s.handled[phone] = sid;
  });

  // ---------- 1a) aviso na hora: ela escreveu e a resposta não sai sozinha agora ----------
  // (qualquer horário: é resposta a quem escreveu, não mensagem que nós começamos)
  if (settings.autoAck) {
    const fresh = await deps.store.read(day);
    const inHours = isWithinSendingWindow(now, windowFromSettings(settings));
    let sentTotal = fresh.stats.autoSent;
    for (const item of stored) {
      if (!inboundIds.has(item.id)) continue;
      const autoSoon = item.status === 'draft' && Boolean(item.sendAfter);
      if (autoSoon) continue; // a resposta de verdade sai sozinha em poucos minutos
      if (item.status !== 'draft' && item.status !== 'needs_dany') continue;
      if (ackNotWanted(item.reasons)) continue;
      const thread = byPhone.get(item.phone);
      if (!thread || thread.optedOut || fresh.stopped[item.phone] || isTakenOver(fresh, item.phone, now)) continue;
      const lastAck = fresh.lastAck[item.phone];
      if (lastAck && now.getTime() - Date.parse(lastAck) < ACK_MIN_GAP_MS) continue;
      if (sentTotal >= settings.dailyCap) break;
      const text = buildAckText(settings.ackText, item.leadName, inHours || item.phone === testPhone);
      const { result: claimed } = await deps.store.update(day, (s) => {
        const it = s.items[item.id];
        if (!it || it.ackSentAt) return false;
        const prev = s.lastAck[item.phone];
        if (prev && now.getTime() - Date.parse(prev) < ACK_MIN_GAP_MS) return false;
        it.ackSentAt = 'sending';
        s.lastAck[item.phone] = now.toISOString();
        return true;
      });
      if (!claimed) continue;
      try {
        await deps.sendSms(item.phone, text);
        sentTotal += 1;
        result.acksSent = (result.acksSent || 0) + 1;
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (it) {
            it.ackSentAt = new Date().toISOString();
            it.ackText = text;
            it.updatedAt = new Date().toISOString();
          }
          // Conta no teto do dia, mas não no limite por cliente (para a resposta da Dany sair).
          s.stats.autoSent += 1;
          // Limpa avisos velhos (o documento não cresce).
          for (const [p, at] of Object.entries(s.lastAck)) if (now.getTime() - Date.parse(at) > 24 * 60 * 60_000) delete s.lastAck[p];
        });
        const already = alerts.find((a) => a.id === item.id);
        if (already) already.ackSentAt = 'ok';
        else alerts.push({ ...item, ackSentAt: 'ok' });
      } catch (err) {
        result.errors += 1;
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (it && it.ackSentAt === 'sending') {
            delete it.ackSentAt;
            it.ackError = err instanceof Error ? err.message.slice(0, 200) : 'o aviso não saiu';
          }
        });
      }
    }
  }

  if (settings.ownerAlerts) {
    for (const item of alerts.slice(0, 3)) {
      try {
        await deps.alertOwners(ownerAlertText(item));
      } catch {
        result.errors += 1;
      }
    }
  }

  // ---------- 1b) ligação da IA quando a cliente pede (só com a chave ligada) ----------
  if (
    deps.placeCall &&
    settings.autoCallOnRequest &&
    settings.smsMode === 'auto_delay' &&
    isWithinSendingWindow(now, windowFromSettings(settings))
  ) {
    for (const item of alerts.filter((i) => i.kind === 'call_request' && !i.phone.startsWith('fb:')).slice(0, 2)) {
      const { result: claimed } = await deps.store.update(day, (s) => {
        const it = s.items[item.id];
        if (!it || it.callAt || s.stopped[it.phone]) return false;
        it.callAt = 'calling';
        return true;
      });
      if (!claimed) continue;
      try {
        const call = await deps.placeCall(item);
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (!it) return;
          it.callId = call.callId;
          it.callAt = new Date().toISOString();
          it.reasons = [...it.reasons, 'a IA ligou para ela'];
          it.updatedAt = new Date().toISOString();
        });
      } catch (err) {
        result.errors += 1;
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (!it) return;
          delete it.callAt;
          it.error = err instanceof Error ? err.message.slice(0, 200) : 'a ligação falhou';
        });
      }
    }
  }

  // ---------- 1c) lead novo: 1ª mensagem sozinha (e-mail na hora; SMS no horário) ----------
  if (settings.autoFirstEmail || settings.autoFirstSms) {
    // Primeira rodada com a chave ligada: só leads que chegarem daqui para frente.
    if (!state.autoFirstSince) {
      await deps.store.update(day, (s) => {
        if (!s.autoFirstSince) s.autoFirstSince = now.toISOString();
      });
    }
    const fresh = await deps.store.read(day);
    const since = fresh.autoFirstSince || now.toISOString();
    const win = windowForKind('first', settings);
    const inWindow = isWithinSendingWindow(now, win);
    const firsts = Object.values(fresh.items).filter((i) => i.kind === 'first' && i.status === 'draft' && i.createdAt >= since);
    let emailsNow = 0;
    for (const item of firsts) {
      const blockedPhone = Boolean(item.phone && (fresh.stopped[item.phone] || isTakenOver(fresh, item.phone, now)));
      const thread = item.phone ? byPhone.get(item.phone) : undefined;
      if (thread && thread.messages.length > 0) continue; // já houve SMS: não é mais 1ª mensagem
      // SMS sai sozinho no horário: no horário o e-mail só vai se o SMS falhar (seção 2b).
      const smsAuto = settings.autoFirstSms && Boolean(item.phone) && !blockedPhone;
      const wantEmail =
        settings.autoFirstEmail &&
        Boolean(item.email) &&
        !item.emailSentAt &&
        !fresh.emailStopped[item.email || ''] &&
        !(smsAuto && inWindow) &&
        Boolean(deps.sendEmail) &&
        !emailFooterProblem(settings.emailFooterAddress) &&
        emailsNow < MAX_FAIL_EMAILS_PER_TICK;
      if (wantEmail && deps.sendEmail) {
        const { result: claimed } = await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (!it || it.status !== 'draft' || it.emailSentAt) return false;
          it.emailSentAt = 'sending';
          it.updatedAt = now.toISOString();
          return true;
        });
        if (claimed) {
          try {
            await deps.sendEmail(item.email || '', item.draftEn, settings.emailFooterAddress);
            emailsNow += 1;
            await deps.store.update(day, (s) => {
              const it = s.items[item.id];
              if (!it) return;
              it.emailSentAt = new Date().toISOString();
              it.reasons = [...it.reasons, 'lead novo: 1ª mensagem foi por e-mail na hora'];
              if (!it.phone) {
                it.status = 'sent';
                it.sentBy = 'automático (e-mail)';
              }
              it.updatedAt = new Date().toISOString();
            });
          } catch (err) {
            result.errors += 1;
            await deps.store.update(day, (s) => {
              const it = s.items[item.id];
              if (it && it.emailSentAt === 'sending') {
                delete it.emailSentAt;
                it.error = err instanceof Error ? err.message.slice(0, 200) : 'erro ao enviar e-mail';
              }
            });
          }
        }
      }
      if (smsAuto && !item.scheduledBy) {
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (!it || it.status !== 'draft' || it.scheduledBy) return;
          it.scheduledBy = 'automático';
          it.sendAfter = (inWindow || (testPhone && item.phone === testPhone) ? now : nextWindowOpening(now, win)).toISOString();
          it.updatedAt = now.toISOString();
        });
      }
    }
    result.emailsSent = (result.emailsSent || 0) + emailsNow;
  }

  // ---------- 2) envio automático (modo automático) e AGENDADO pela Dany (qualquer modo) ----------
  const hasScheduled = Object.values((await deps.store.read(day)).items).some((i) => i.status === 'draft' && i.scheduledBy);
  if (settings.smsMode === 'auto_delay' || hasScheduled) {
    const fresh = await deps.store.read(day);
    const due = Object.values(fresh.items).filter(
      (i) =>
        i.status === 'draft' &&
        i.sendAfter &&
        Date.parse(i.sendAfter) <= now.getTime() &&
        (i.scheduledBy || fresh.settings.smsMode === 'auto_delay')
    );
    for (const item of due) {
      const thread = byPhone.get(item.phone);
      const latestSid = thread ? [...thread.messages].sort((a, b) => a.at.localeCompare(b.at)).pop()?.sid : '';
      const block = sendBlockReason({
        now,
        window: windowFor(item.kind, item.phone, fresh.settings),
        paused: fresh.settings.paused || (!item.scheduledBy && fresh.settings.smsMode !== 'auto_delay'),
        sentTodayToContact: fresh.stats.perContact[item.phone] || 0,
        sentTodayTotal: fresh.stats.autoSent,
        dailyCap: fresh.settings.dailyCap,
        perContactCap: fresh.settings.perContactCap,
        previousOutbound: (thread?.messages || []).filter((m) => m.direction === 'out').map((m) => m.body),
        text: item.draftEn,
        // 1ª mensagem: muda se já apareceu qualquer SMS com o número.
        // (e qualquer mensagem já enviada pelo robô a este número: a lista do Twilio pode atrasar)
        threadChanged:
          item.kind === 'first'
            ? Boolean(thread && thread.messages.length > 0) || sentRecentlyTo(fresh, item.phone, item.id, now)
            : !thread || latestSid !== item.basedOnSid,
        optedOut: Boolean(fresh.stopped[item.phone]) || Boolean(thread?.optedOut),
        takenOver: isTakenOver(fresh, item.phone, now),
        // Resposta a quem escreveu primeiro (até 2 h) sai em qualquer horário; 1ª mensagem e seguimento não.
        replyToRecentClient: item.kind === 'reply' && Boolean(thread && clientWroteRecently(thread.messages, now)),
      });
      if (block) {
        result.autoBlocked += 1;
        const outOfHours = !isWithinSendingWindow(now, windowFor(item.kind, item.phone, fresh.settings));
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (!it || it.status !== 'draft') return;
          it.autoBlockedReason = block;
          it.updatedAt = now.toISOString();
          // Fora do horário espera a próxima janela; o resto vira aprovação da Dany.
          if (!outOfHours) {
            it.sendAfter = null;
            delete it.scheduledBy;
          }
        });
        continue;
      }
      // Reserva o envio (outra rodada não pega o mesmo).
      const { result: claimed } = await deps.store.update(day, (s) => {
        const it = s.items[item.id];
        if (!it || it.status !== 'draft' || !it.sendAfter) return false;
        it.status = 'sending';
        it.updatedAt = now.toISOString();
        return true;
      });
      if (!claimed) continue;
      try {
        const sent = await deps.sendSms(item.phone, item.draftEn);
        result.autoSent += 1;
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (it) {
            it.status = 'sent';
            it.sentBy = it.scheduledBy && it.scheduledBy !== 'automático' ? `${it.scheduledBy} (agendado)` : 'automático';
            it.sentSid = sent.sid;
            it.updatedAt = new Date().toISOString();
            // Agenda confirmada (ou cliente impaciente): daqui para frente quem fala é a Dany.
            // O robô fica 7 dias sem mexer nesta conversa (igual ao botão "Eu assumo").
            if (it.urgent) s.takeover[it.phone] = new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString();
            // Cancelou ou disse não: depois da resposta carinhosa o robô para (sem seguimento) por 30 dias.
            if (it.reasons.some((r) => r === CANCEL_REASON || /^disse não/.test(r))) {
              s.takeover[it.phone] = new Date(now.getTime() + 30 * 24 * 60 * 60_000).toISOString();
            }
            // Guarda o dia e a hora combinados para conferir com a Agenda.
            if (it.agreedSlot) s.agreed[it.phone] = JSON.stringify({ slot: it.agreedSlot, name: it.leadName, at: now.toISOString() });
          }
          s.stats.autoSent += 1;
          s.stats.perContact[item.phone] = (s.stats.perContact[item.phone] || 0) + 1;
        });
      } catch (err) {
        result.errors += 1;
        await deps.store.update(day, (s) => {
          const it = s.items[item.id];
          if (it) {
            it.status = 'needs_dany';
            it.error = err instanceof Error ? err.message.slice(0, 200) : 'erro ao enviar';
            it.updatedAt = new Date().toISOString();
          }
        });
      }
    }
  }

  // ---------- 2b) SMS não chegou: manda o mesmo texto por e-mail (uma vez por lead) ----------
  if (settings.autoEmailOnSmsFail && deps.sendEmail && deps.emailFor && !emailFooterProblem(settings.emailFooterAddress)) {
    // Primeira rodada desta versão: marca "a partir de agora". SMS que falhou antes já foi tratado na mão.
    if (!state.emailOnFailSince) {
      await deps.store.update(day, (s) => {
        if (!s.emailOnFailSince) s.emailOnFailSince = now.toISOString();
      });
    }
    const fresh = await deps.store.read(day);
    const since = Date.parse(fresh.emailOnFailSince || now.toISOString());
    let sentNow = 0;
    for (const thread of threads) {
      if (sentNow >= MAX_FAIL_EMAILS_PER_TICK) break;
      if (thread.phone.startsWith('fb:') || thread.optedOut || fresh.stopped[thread.phone]) continue;
      const failed = smsFailedWithoutReply(thread.messages, now);
      if (!failed || Date.parse(failed.at) < since) continue;
      // Já foi e-mail para esse número por outro caminho (botão "Enviar e-mail" do cartão).
      if (Object.values(fresh.items).some((i) => i.emailSentAt && phoneKey(i.phone) === phoneKey(thread.phone) && i.emailSentAt >= failed.at)) continue;
      const mark = fresh.emailedOnFail[thread.phone] || '';
      if (mark && !mark.startsWith('falhou:')) continue;
      if (mark.startsWith('falhou:') && now.getTime() - Date.parse(mark.slice(7)) < FAIL_EMAIL_RETRY_MS) continue;
      const email = await deps.emailFor(thread.phone, fresh).catch(() => '');
      if (!email || fresh.emailStopped[email]) continue;
      const { result: claimed } = await deps.store.update(day, (s) => {
        const m = s.emailedOnFail[thread.phone] || '';
        if (m && !m.startsWith('falhou:')) return false;
        s.emailedOnFail[thread.phone] = now.toISOString();
        return true;
      });
      if (!claimed) continue;
      try {
        const sent = await deps.sendEmail(email, failed.body, settings.emailFooterAddress);
        sentNow += 1;
        const iso = new Date().toISOString();
        const leadName = thread.name || (await deps.leadNameFor(thread.phone).catch(() => ''));
        await deps.store.update(day, (s) => {
          const id = `email-${newId(thread.phone, failed.sid)}`;
          s.items[id] = {
            id,
            phone: thread.phone,
            kind: 'failed',
            status: 'sent',
            reasons: ['SMS não chegou: o mesmo texto foi por e-mail'],
            clientText: '',
            clientTextPt: '',
            basedOnSid: failed.sid,
            followUpStep: null,
            draftEn: failed.body,
            draftPt: '',
            leadName,
            email,
            emailSentAt: iso,
            sendAfter: null,
            autoBlockedReason: '',
            sentBy: 'automático (e-mail)',
            sentSid: sent.id,
            error: '',
            createdAt: iso,
            updatedAt: iso,
          };
        });
      } catch (err) {
        result.errors += 1;
        await deps.store.update(day, (s) => {
          s.emailedOnFail[thread.phone] = `falhou:${now.toISOString()}`;
        });
        console.error('Atendimento: e-mail após SMS falho não saiu:', err instanceof Error ? err.message : err);
      }
    }
    result.emailsSent = (result.emailsSent || 0) + sentNow;
  }

  // ---------- 2c) Agenda com hora diferente da combinada: avisa o dono (uma vez por diferença) ----------
  if (deps.loadCalendarEvents) {
    try {
      await checkAgreedAgenda(deps, day, now);
    } catch {
      result.errors += 1;
    }
  }

  // ---------- 3) limpeza e resumo ----------
  await deps.store.update(day, (s) => {
    for (const it of Object.values(s.items)) {
      if (it.status === 'sending' && now.getTime() - Date.parse(it.updatedAt) > STUCK_SENDING_MS) {
        it.status = 'needs_dany';
        it.error = 'envio automático não confirmou: confira a conversa antes de mandar de novo';
        it.updatedAt = now.toISOString();
      }
    }
    s.lastTickAt = now.toISOString();
    s.lastTickSummary = `${result.drafts} rascunho(s), ${result.handoffs} para a Dany, ${result.autoSent} enviado(s) sozinho(s)${result.acksSent ? `, ${result.acksSent} aviso(s) na hora` : ''}${result.emailsSent ? `, ${result.emailsSent} e-mail(s) por SMS que não chegou` : ''}`;
  });

  return result;
}

/** Confere a Agenda contra o dia e a hora que a conversa confirmou (caso Ennio: 9h combinado, Agenda 08:30). */
export async function checkAgreedAgenda(deps: AutopilotDeps, day: string, now: Date): Promise<number> {
  if (!deps.loadCalendarEvents) return 0;
  const state = await deps.store.read(day);
  const entries = Object.entries(state.agreed);
  if (entries.length === 0) return 0;
  const events = await deps.loadCalendarEvents();
  if (!events) return 0;
  let alerted = 0;
  for (const [phone, raw] of entries) {
    let rec: { slot?: string; name?: string; at?: string } = {};
    try {
      rec = JSON.parse(raw);
    } catch {
      continue;
    }
    const slot = decodeSlot(rec.slot || '');
    const at = new Date(rec.at || '');
    if (!slot || Number.isNaN(at.getTime())) continue;
    if (now.getTime() - at.getTime() > 21 * 24 * 60 * 60_000) continue;
    const miss = findAgendaMismatch(events, rec.name || '', slot, at, last4(phone));
    if (!miss) continue;
    const mark = `${miss.dateKey} ${miss.calendar}`;
    if (state.agreedAlerted[phone] === mark) continue;
    await deps.store.update(day, (s) => {
      s.agreedAlerted[phone] = mark;
    });
    const [, mm, dd] = miss.dateKey.split('-');
    await deps.alertOwners(
      `Dany Clean Pro: AGENDA DIFERENTE. ${rec.name || `final ${last4(phone)}`} combinou ${dd}/${mm} às ${miss.agreed}, mas a Agenda está às ${miss.calendar}. Corrija a Agenda para ${miss.agreed}.`.slice(0, 300)
    );
    alerted += 1;
  }
  return alerted;
}
