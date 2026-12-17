// Ficha do lead criada sozinha (caso Emily, 17/12): o robô mandou a 1ª mensagem
// do formulário, mas a ficha só existia se alguém abrisse o lead na calculadora.
// Agora, quando o lead novo já foi respondido, a ficha nasce com os dados do
// formulário e o mesmo orçamento da 1ª mensagem.
import type { LeadQuoteRecord, PricingConfig } from '../types/pricing';
import type { FacebookLead } from './facebookLeads';
import { buildLeadTextForParser, buildStreetAddress, extractAdCode } from './facebookLeads';
import { buildMessengerFormQuote } from './messengerFormLead';
import { calculateQuote } from './pricingEngine';
import { getLocalDateString } from './negotiationEngine';

export const AUTO_LEAD_MAX_AGE_MS = 48 * 60 * 60_000;

export function digits10(raw: string | null | undefined): string {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

function originFor(lead: FacebookLead): 'Facebook' | 'Site' | 'Thumbtack' | 'Ligação' {
  if (lead.origin !== 'site') return 'Facebook';
  if (lead.originLabel === 'Thumbtack') return 'Thumbtack';
  if (lead.originLabel === 'Ligação') return 'Ligação';
  return 'Site';
}

/** Já existe ficha para este lead (mesmo telefone ou mesmo e-mail)? */
export function hasRecordFor(history: Pick<LeadQuoteRecord, 'phone' | 'email'>[], lead: Pick<FacebookLead, 'phone' | 'email'>): boolean {
  const p = digits10(lead.phone);
  const e = (lead.email || '').trim().toLowerCase();
  return history.some((r) => (p && digits10(r.phone) === p) || (e && (r.email || '').trim().toLowerCase() === e));
}

/** Leads que precisam de ficha agora: respondidos, recentes, sem ficha, nunca criados antes. */
export function leadsNeedingRecord(
  leads: FacebookLead[],
  responded: Record<string, string>,
  history: Pick<LeadQuoteRecord, 'phone' | 'email'>[],
  alreadyCreated: Set<string>,
  isTest: (l: FacebookLead) => boolean,
  nowMs: number
): FacebookLead[] {
  const out: FacebookLead[] = [];
  const seenPhones = new Set<string>();
  for (const lead of leads) {
    if (!lead?.id || alreadyCreated.has(lead.id) || !responded[lead.id] || isTest(lead)) continue;
    const created = Date.parse(lead.createdAt);
    if (!Number.isFinite(created) || nowMs - created > AUTO_LEAD_MAX_AGE_MS) continue;
    if (!digits10(lead.phone) && !(lead.email || '').trim()) continue;
    if (hasRecordFor(history, lead)) continue;
    // O mesmo formulário pode chegar 2 vezes: uma ficha só por telefone.
    const p = digits10(lead.phone);
    if (p && seenPhones.has(p)) continue;
    if (p) seenPhones.add(p);
    out.push(lead);
  }
  return out;
}

export function buildRecordFromFormLead(lead: FacebookLead, config: PricingConfig, respondedAt: string, nowIso = new Date().toISOString()): LeadQuoteRecord {
  const overrides = {
    origin: originFor(lead),
    adCode: lead.origin === 'site' ? '' : extractAdCode(lead.adName),
    streetAddress: buildStreetAddress(lead),
  };
  const quote = buildMessengerFormQuote(buildLeadTextForParser(lead), config, lead.createdAt, lead.name, overrides);
  const input = quote.input;
  const calc = calculateQuote(input, config);
  const priced = !quote.missingHouseSize && Number.isFinite(quote.finalPrimaryPrice) && quote.finalPrimaryPrice > 0;
  return {
    id: `auto-${lead.id}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 90),
    createdAt: nowIso,
    clientName: (lead.name || input.clientName || '').trim() || 'Lead sem nome',
    phone: lead.phone || input.phone || '',
    email: (lead.email || input.email || '').trim(),
    streetAddress: input.streetAddress || '',
    zipCode: input.zipCode || '',
    city: input.city || '',
    desiredDate: input.desiredDate || '',
    bestContact: '',
    origin: overrides.origin,
    adCode: overrides.adCode,
    leadCreatedAt: lead.createdAt,
    notes: [input.notes || '', 'Ficha criada sozinha: o atendimento automático mandou a 1ª mensagem.'].filter(Boolean).join('\n'),
    squareFeet: calc.parsedSqFt,
    houseLabel: calc.selectedTier.label,
    effectiveHouseLabel: calc.effectiveTier.label,
    serviceType: input.serviceType,
    frequency: calc.isRecurring ? input.frequency : null,
    visitaAvulsaOption: null,
    houseCondition: 'padrao',
    petsOption: 'nenhum',
    tablePricePrimary: calc.primaryTablePrice,
    promoPercent: null,
    promoName: '',
    finalPricePrimary: priced ? quote.finalPrimaryPrice : 0,
    tablePriceRecurring: calc.isRecurring ? calc.recurringTablePrice : null,
    finalPriceRecurring: priced ? quote.finalRecurringPrice : null,
    aiConfidence: null,
    aiEstado: null,
    status: 'Enviado',
    lossReason: '',
    stage: 'Novo',
    objection: null,
    concession: null,
    followUpStep: 0,
    nextFollowUpDate: getLocalDateString(),
    firstOutboundAt: respondedAt || null,
    firstInboundAt: null,
    lastOutboundAt: respondedAt || null,
    lastInboundAt: null,
    consecutiveOutboundCount: 1,
    blockedUntilDate: null,
    hibernateUntilDate: null,
    priceAlreadySent: priced,
    lastGeneratedMessage: null,
    interactionHistory: [],
    dayOption1: input.dayOption1 || config.defaultDayOption1 || 'Tuesday',
    dayOption2: input.dayOption2 || config.defaultDayOption2 || 'Thursday',
    updatedAt: nowIso,
  } as LeadQuoteRecord;
}
