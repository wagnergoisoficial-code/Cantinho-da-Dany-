// Atendimento automático: 1ª mensagem para LEAD NOVO.
//
// O app (que tem os preços e promoções das Configurações) monta a mesma 1ª
// mensagem da "Proposta pronta" e manda para cá. Aqui só viram itens do cartão
// "Atendimento automático" para a Dany enviar com 1 clique. Nunca saem sozinhas.
//
// Puro (sem Twilio/Firestore) para dar para testar.

import { countSinceMs, type AutopilotItem, type AutopilotState } from './autopilotStore.ts';

/** Lead mais velho que isso não ganha 1ª mensagem automática. */
export const FIRST_MESSAGE_MAX_AGE_MS = 48 * 60 * 60_000;
/** Por quanto tempo lembra que o lead já ganhou o item (não repetir). */
const FIRST_DONE_KEEP_MS = 10 * 24 * 60 * 60_000;
export const MAX_FIRST_OFFERS = 30;

const OPT_OUT_RE = /\s*reply\s+stop\s+to\s+(opt\s*out|unsubscribe|stop)\.?\s*$/i;
export const OPT_OUT_NOTICE = 'Reply STOP to opt out.';

export interface FirstMessageOffer {
  leadId: string;
  /** '' quando o lead só deixou e-mail. */
  phone: string;
  /** '' quando o lead não deixou e-mail. */
  email: string;
  leadName: string;
  createdAt: string;
  textEn: string;
  textPt: string;
  /** Aviso para a Dany (ex.: "o formulário não trouxe quartos/banheiros"). */
  warning: string;
  /** De onde veio o pedido (ex.: 'Facebook · formulário "Quote"'). */
  source: string;
  /** Orçamento (pedido-base do Copiloto) montado pelo servidor; {} quando veio do app. */
  context?: Record<string, unknown>;
}

/** Só valores simples (texto, número, sim/não, listas curtas de texto); no máximo 4 KB. */
export function sanitizeOfferContext(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 40)) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) continue;
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 400);
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').slice(0, 6).map((x) => (x as string).slice(0, 120));
  }
  return JSON.stringify(out).length > 4000 ? {} : out;
}

/** 1ª mensagem para um número sempre termina com o aviso de STOP. */
export function withOptOutNotice(text: string): string {
  const clean = (text || '').trim();
  if (!clean || OPT_OUT_RE.test(clean)) return clean;
  return `${clean}\n\n${OPT_OUT_NOTICE}`;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** Valida o que o app mandou. `normalizePhone` devolve '' para número inválido. */
export function sanitizeFirstOffers(
  raw: unknown,
  normalizePhone: (v: unknown) => string,
  isBlockedPhone: (phone: string) => boolean
): FirstMessageOffer[] {
  if (!Array.isArray(raw)) return [];
  const out: FirstMessageOffer[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, MAX_FIRST_OFFERS)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const leadId = str(e.leadId, 120);
    const phone = normalizePhone(e.phone);
    const emailRaw = str(e.email, 160).toLowerCase();
    const email = /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(emailRaw) ? emailRaw : '';
    const textEn = str(e.textEn, 1200);
    const createdAt = str(e.createdAt, 40);
    if (!leadId || (!phone && !email) || !textEn || !createdAt || Number.isNaN(Date.parse(createdAt))) continue;
    if (phone && isBlockedPhone(phone)) continue;
    const key = phone || email;
    if (seen.has(key)) continue;
    // Preço sempre vem da calculadora; nunca marcador sem preencher.
    if (/\[[^\]]+\]/.test(textEn)) continue;
    seen.add(key);
    out.push({
      leadId,
      phone,
      email,
      leadName: str(e.leadName, 80),
      createdAt,
      textEn: withOptOutNotice(textEn),
      textPt: str(e.textPt, 1500),
      warning: str(e.warning, 200),
      source: str(e.source, 160) || 'formulário',
      context: sanitizeOfferContext(e.context),
    });
  }
  return out;
}

/** Já existe 1ª mensagem (pronta, saindo ou enviada) para este número nas últimas 48 h. */
export function hasRecentFirstFor(state: AutopilotState, phone: string, nowMs: number, exceptId = ''): boolean {
  return Object.values(state.items).some(
    (i) =>
      i.id !== exceptId &&
      i.phone === phone &&
      i.kind === 'first' &&
      i.status !== 'superseded' &&
      i.status !== 'discarded' &&
      Date.parse(i.createdAt) >= countSinceMs(state, phone, nowMs, FIRST_MESSAGE_MAX_AGE_MS)
  );
}

function isOpen(i: AutopilotItem): boolean {
  return i.status === 'draft' || i.status === 'needs_dany' || i.status === 'sending';
}

export interface ApplyFirstResult {
  created: number;
  skipped: Record<string, string>;
}

/**
 * Cria os itens "Lead novo: 1ª mensagem". `contactedPhones` = números que já têm
 * qualquer SMS na conta (enviado ou recebido): esses não ganham 1ª mensagem.
 */
export function applyFirstOffers(
  state: AutopilotState,
  offers: FirstMessageOffer[],
  contactedPhones: Set<string>,
  now: Date
): ApplyFirstResult {
  const result: ApplyFirstResult = { created: 0, skipped: {} };
  const nowMs = now.getTime();
  // Esquece marcas velhas.
  for (const [id, at] of Object.entries(state.firstDone)) {
    if (nowMs - Date.parse(at) > FIRST_DONE_KEEP_MS) delete state.firstDone[id];
  }
  for (const offer of offers) {
    const skip = (why: string) => {
      result.skipped[offer.leadId] = why;
    };
    if (state.firstDone[offer.leadId]) {
      skip('já preparada');
      continue;
    }
    if (nowMs - Date.parse(offer.createdAt) > FIRST_MESSAGE_MAX_AGE_MS) {
      skip('lead com mais de 48 h');
      continue;
    }
    if (offer.phone && contactedPhones.has(offer.phone)) {
      // A cliente já escreveu antes da 1ª mensagem: sem 1ª mensagem, mas a conversa
      // continua com o orçamento do formulário (caso Sarah Miller, 2º teste 16/12).
      if (offer.context && Object.keys(offer.context).length > 0 && !state.leadCtx?.[offer.phone]) {
        state.leadCtx = state.leadCtx || {};
        state.leadCtx[offer.phone] = { leadId: offer.leadId, leadName: offer.leadName, body: { ...offer.context, priceAlreadySent: false }, updatedAt: now.toISOString() };
      }
      skip('já tem conversa por SMS');
      continue;
    }
    if (offer.phone && state.stopped[offer.phone]) {
      skip('pediu STOP');
      continue;
    }
    if (!offer.phone && state.emailStopped[offer.email]) {
      skip('pediu para não receber e-mail');
      continue;
    }
    const until = offer.phone ? state.takeover[offer.phone] : '';
    if (until && Date.parse(until) > nowMs) {
      skip('a Dany assumiu');
      continue;
    }
    if (offer.phone && Object.values(state.items).some((i) => i.phone === offer.phone && isOpen(i))) {
      skip('já tem item aberto');
      continue;
    }
    // Uma 1ª mensagem só por número (caso Emily, 17/12: o mesmo formulário chegou como
    // 2 leads e saíram 2 "primeiras mensagens" com preços diferentes).
    if (offer.phone && hasRecentFirstFor(state, offer.phone, nowMs)) {
      skip('número já recebeu a 1ª mensagem');
      continue;
    }
    if (!offer.phone && offer.email && Object.values(state.items).some((i) => i.kind === 'first' && !i.phone && i.email === offer.email && i.status !== 'superseded' && i.status !== 'discarded' && nowMs - Date.parse(i.createdAt) < FIRST_MESSAGE_MAX_AGE_MS)) {
      skip('e-mail já recebeu a 1ª mensagem');
      continue;
    }
    const nowIso = now.toISOString();
    const item: AutopilotItem = {
      id: `first-${offer.leadId}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80),
      phone: offer.phone,
      kind: 'first',
      status: 'draft',
      reasons: [offer.warning ? `lead novo: ${offer.warning}` : 'lead novo: 1ª mensagem com o preço da calculadora'],
      clientText: '',
      clientTextPt: '',
      basedOnSid: '',
      followUpStep: null,
      draftEn: offer.textEn,
      draftPt: offer.textPt,
      leadName: offer.leadName,
      email: offer.email,
      leadCreatedAt: offer.createdAt,
      leadSource: offer.source || 'formulário',
      // 1ª mensagem NUNCA sai sozinha: sempre o clique da Dany.
      sendAfter: null,
      autoBlockedReason: '',
      sentBy: '',
      sentSid: '',
      error: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.items[item.id] = item;
    state.firstDone[offer.leadId] = nowIso;
    if (offer.phone && offer.context && Object.keys(offer.context).length > 0) {
      state.leadCtx = state.leadCtx || {};
      state.leadCtx[offer.phone] = { leadId: offer.leadId, leadName: offer.leadName, body: offer.context, updatedAt: nowIso };
    }
    state.stats.drafted += 1;
    result.created += 1;
  }
  return result;
}

/** Se a Dany já mandou SMS por outro caminho (ou a cliente escreveu), a 1ª mensagem some. */
export function supersedeContactedFirsts(state: AutopilotState, contactedPhones: Set<string>, now: Date): number {
  let n = 0;
  for (const it of Object.values(state.items)) {
    if (it.kind === 'first' && it.phone && (it.status === 'draft' || it.status === 'needs_dany') && contactedPhones.has(it.phone)) {
      it.status = 'superseded';
      it.updatedAt = now.toISOString();
      n += 1;
    }
  }
  return n;
}
