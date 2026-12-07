// Monta o registro do lead para o histórico (sem React). Usado pela
// calculadora ("Salvar no histórico") e pela lista de leads do Facebook
// (depois de enviar a primeira mensagem).
import {
  AiPhotoAnalysis,
  LeadInputState,
  LeadInteractionEntry,
  LeadOrigin,
  LeadQuoteRecord,
  MapsRouteInsight,
  NegotiationStage,
  PriceCalculationResult,
} from '../types/pricing';
import { formatOfficialCityName } from './cityFormatter';
import { addDaysToDateString, getLocalDateString } from './negotiationEngine';

export function buildNewLeadRecord(params: {
  /** Id já pronto (lead do Facebook leva o ID da Meta). */
  id?: string;
  input: LeadInputState;
  origin: LeadOrigin;
  calc: PriceCalculationResult;
  finalPrimaryPrice: number;
  finalRecurringPrice: number | null;
  english: string;
  portuguese: string;
  stage: NegotiationStage;
  leadText: string;
  analysis?: AiPhotoAnalysis | null;
  mapsInsight?: MapsRouteInsight | null;
  dayOption1?: string;
  dayOption2?: string;
  /** false quando a mensagem não citou preço (faltavam dados). */
  priceSent?: boolean;
  now?: Date;
}): LeadQuoteRecord {
  const { input, calc, finalPrimaryPrice, finalRecurringPrice, analysis = null } = params;
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const today = getLocalDateString(now);
  const stage = params.stage;

  const initialInteraction: LeadInteractionEntry = {
    id: `${now.getTime()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: nowIso,
    clientMessageEn: params.leadText.trim(),
    clientMessagePt: '',
    realIntentPt: 'Solicitação inicial de orçamento',
    objection: 'duvida_sem_objeccao',
    sentReplyEn: params.english,
    sentReplyPt: params.portuguese,
    step: 0,
    kind: 'initial_quote',
  };

  return {
    id: params.id || `${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: nowIso,
    clientName: input.clientName.trim() || 'Lead sem nome',
    phone: input.phone.trim(),
    email: input.email.trim(),
    streetAddress: (input.streetAddress || '').trim(),
    zipCode: input.zipCode.trim(),
    city: formatOfficialCityName(input.city),
    desiredDate: input.desiredDate.trim(),
    bestContact: input.bestContact.trim(),
    origin: params.origin,
    adCode: params.origin === 'Facebook' ? input.adCode.trim() : '',
    notes: input.notes.trim(),
    squareFeet: calc.parsedSqFt,
    houseLabel: calc.selectedTier.label,
    effectiveHouseLabel: calc.effectiveTier.label,
    serviceType: input.serviceType,
    frequency: input.serviceType === 'recorrente' ? input.frequency : null,
    visitaAvulsaOption:
      input.serviceType === 'visita_avulsa' ? input.visitaAvulsaOption : null,
    houseCondition: input.serviceType === 'visita_avulsa' ? null : input.houseCondition,
    petsOption: input.serviceType === 'visita_avulsa' ? null : input.petsOption,
    tablePricePrimary: calc.primaryTablePrice,
    promoPercent: calc.promoPercent > 0 ? calc.promoPercent : null,
    promoName: input.promoName.trim(),
    finalPricePrimary: finalPrimaryPrice,
    tablePriceRecurring: calc.recurringTablePrice,
    finalPriceRecurring: finalRecurringPrice,
    aiConfidence: analysis ? analysis.confianca : null,
    aiEstado: analysis ? analysis.estado : null,
    status: 'Enviado',
    lossReason: '',
    stage,
    objection: null,
    concession: null,
    followUpStep: 2,
    nextFollowUpDate: addDaysToDateString(today, 1),
    firstOutboundAt: nowIso,
    firstInboundAt: null,
    lastOutboundAt: nowIso,
    lastInboundAt: null,
    consecutiveOutboundCount: 1,
    blockedUntilDate: null,
    hibernateUntilDate: null,
    priceAlreadySent: (params.priceSent ?? true) && stage !== 'Aguardando fotos',
    lastGeneratedMessage: {
      english: params.english,
      portuguese: params.portuguese,
      generatedAt: nowIso,
      step: 0,
      objection: null,
    },
    interactionHistory: [initialInteraction],
    mapsInsight: params.mapsInsight ?? null,
    dayOption1: params.dayOption1 ?? input.dayOption1,
    dayOption2: params.dayOption2 ?? input.dayOption2,
    updatedAt: nowIso,
  };
}
