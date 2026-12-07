// ==========================================================
// Proposta pronta para cada lead do Facebook (sem React).
//
// Lead do formulário -> campos da calculadora -> preço da tabela de Ajustes
// -> vaga na agenda -> regra de fotos -> pedido ao Claude (/api/lead-reply).
// Quando falta quartos/banheiros ou o tipo de limpeza, NÃO chuta preço: a
// mensagem pergunta o que falta.
// ==========================================================
import {
  CONDITION_LABELS,
  FREQUENCY_LABELS,
  INITIAL_LEAD_STATE,
  PETS_LABELS,
  SERVICE_TYPE_LABELS,
} from '../data/defaultPricing';
import {
  FrequencyType,
  HouseTier,
  LeadOrigin,
  LeadInputState,
  ParsedLeadPayload,
  PriceCalculationResult,
  PricingConfig,
  ServiceType,
} from '../types/pricing';
import { CalendarWorkspaceBridge } from './googleCalendarApi';
import { formatOfficialCityName, inferConnecticutCityFromZip } from './cityFormatter';
import { calculateQuote, mapRoomsToTierId } from './pricingEngine';
import { parseLeadLocally } from './localLeadParser';
import { buildQuoteMessages, isCityInServedList } from './messageBuilder';
import {
  LeadPriceFacts,
  LeadSlotsResult,
  buildLeadPriceFacts,
  estimateJobHours,
  findLeadSlots,
  getBedroomCountFromTier,
  photoRules,
  slotsToAvailability,
} from './leadFlow';
import {
  FacebookLead,
  buildLeadTextForParser,
  buildStreetAddress,
  extractAdCode,
} from './facebookLeads';
import { isTestLead } from './testLead';
import { getCurrentOwnerOrders } from './claudeOrders';

/** Campos que a leitura do lead conseguiu preencher (vazio = não informado). */
export function leadInputFromParsed(
  payload: Partial<ParsedLeadPayload>,
  prev: Pick<LeadInputState, 'serviceType' | 'frequency'>,
  tiers: HouseTier[]
): { fields: Partial<LeadInputState>; missing: Set<string> } {
    const zipCode = (payload.zip_code ?? '').trim();
    // Link (ex.: página do Facebook) não é cidade: descarta e tenta pelo ZIP.
    const rawCity = formatOfficialCityName(payload.cidade ?? '');
    const deducedCity = rawCity || inferConnecticutCityFromZip(zipCode);
    const formattedCity = deducedCity ? formatOfficialCityName(deducedCity) : '';

    const quartos =
      typeof payload.quartos === 'number' && Number.isFinite(payload.quartos)
        ? payload.quartos
        : null;
    const banheiros =
      typeof payload.banheiros === 'number' && Number.isFinite(payload.banheiros)
        ? payload.banheiros
        : null;
    const mappedTierId = mapRoomsToTierId(quartos, banheiros, tiers);

    const rawFreq =
      payload.frequencia && payload.frequencia !== 'nao_informado'
        ? payload.frequencia
        : '';
    const rawTipo =
      payload.tipo && payload.tipo !== 'nao_informado' ? payload.tipo : '';

    let nextServiceType: ServiceType = prev.serviceType;
    let serviceIdentified = false;
    if (
      rawTipo === 'recorrente' ||
      rawTipo === 'deep_clean' ||
      rawTipo === 'move_in_out' ||
      rawTipo === 'visita_avulsa'
    ) {
      nextServiceType = rawTipo;
      serviceIdentified = true;
    } else if (
      rawFreq === 'semanal' ||
      rawFreq === 'quinzenal' ||
      rawFreq === 'mensal'
    ) {
      nextServiceType = 'recorrente';
      serviceIdentified = true;
    } else if (rawFreq === 'unica') {
      nextServiceType = 'primeira_avulsa';
      serviceIdentified = true;
    }

    let nextFrequency: FrequencyType = prev.frequency;
    let frequencyIdentified = false;
    if (
      rawFreq === 'semanal' ||
      rawFreq === 'quinzenal' ||
      rawFreq === 'mensal'
    ) {
      nextFrequency = rawFreq;
      frequencyIdentified = true;
    }

    const promoActive = Boolean(payload.promocao);
    const promoPct =
      promoActive &&
      typeof payload.promocao_percentual === 'number' &&
      payload.promocao_percentual > 0
        ? String(payload.promocao_percentual)
        : '';
    const promoLabel = promoActive ? (payload.promocao_nome ?? '').trim() : '';

    const missing = new Set<string>();
    const nome = (payload.nome ?? '').trim();
    const telefone = (payload.telefone ?? '').trim();
    const email = (payload.email ?? '').trim();
    const dataDesejada = (payload.data_desejada ?? '').trim();
    const melhorContato = (payload.melhor_contato ?? '').trim();
    const observacoes = (payload.observacoes ?? '').trim();

    if (!nome) missing.add('clientName');
    if (!telefone) missing.add('phone');
    if (!email) missing.add('email');
    if (!zipCode) missing.add('zipCode');
    if (!formattedCity) missing.add('city');
    if (!dataDesejada) missing.add('desiredDate');
    if (!melhorContato) missing.add('bestContact');
    if (!mappedTierId) missing.add('selectedTierId');
    if (!serviceIdentified) missing.add('serviceType');
    if (nextServiceType === 'recorrente' && !frequencyIdentified) {
      missing.add('frequency');
    }

    const fields = {
      clientName: nome,
      phone: telefone,
      email,
      zipCode,
      city: formattedCity,
      desiredDate: dataDesejada,
      bestContact: melhorContato,
      notes: observacoes,
      ...(mappedTierId ? { selectedTierId: mappedTierId } : {}),
      serviceType: nextServiceType,
      frequency: nextFrequency,
      promoPercent: promoPct,
      promoName: promoLabel,
    };

  return { fields, missing };
}

// ----------------------------------------------------------
// Fatos da proposta (tudo calculado aqui, sem IA)
// ----------------------------------------------------------

export interface LeadAskedItem {
  labelPt: string;
  /** null = a cliente não informou (aparece em amarelo). */
  valuePt: string | null;
}

export interface LeadProposalFacts {
  input: LeadInputState;
  calc: PriceCalculationResult;
  /** false = faltam quartos/banheiros ou o tipo de limpeza: sem preço. */
  priceKnown: boolean;
  missingPt: string[];
  missingQuestionEn: string;
  missingQuestionPt: string;
  askedPt: LeadAskedItem[];
  prices: LeadPriceFacts | null;
  finalPrimaryPrice: number;
  finalRecurringPrice: number | null;
  priceLinePt: string;
  serviceLinePt: string;
  bedrooms: number;
  durationHours: number;
  slots: LeadSlotsResult;
  photo: { required: boolean; reasonsPt: string[] };
  /** Texto do lead para o Claude, sem telefone e e-mail. */
  leadTextForAi: string;
  /** Texto completo (vai para o histórico). */
  leadText: string;
}

const FREQ_PT: Record<string, string> = {
  semanal: 'semanal',
  quinzenal: 'a cada 2 semanas',
  mensal: 'mensal',
  unica: 'uma vez só',
};

function missingQuestion(tierMissing: boolean, serviceMissing: boolean) {
  if (tierMissing && serviceMissing) {
    return {
      en: 'How many bedrooms and bathrooms does your home have, and how often would you like it cleaned?',
      pt: 'Quantos quartos e banheiros tem a sua casa, e com que frequência quer a limpeza?',
    };
  }
  if (tierMissing) {
    return {
      en: 'How many bedrooms and bathrooms does your home have?',
      pt: 'Quantos quartos e banheiros tem a sua casa?',
    };
  }
  return {
    en: 'Would you like a one-time cleaning or regular visits (weekly, every other week or monthly)?',
    pt: 'Quer uma limpeza só ou visitas regulares (semanal, a cada 2 semanas ou mensal)?',
  };
}

export function buildPriceLinePt(prices: LeadPriceFacts): string {
  return [
    prices.rangeMax ? `$${prices.primary} a $${prices.rangeMax}` : `$${prices.primary}`,
    prices.recurring ? `depois $${prices.recurring} por visita` : '',
    prices.biweeklyOption ? `(ou $${prices.biweeklyOption} a cada duas semanas)` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function buildServiceLinePt(input: LeadInputState, calc: PriceCalculationResult): string {
  return `${SERVICE_TYPE_LABELS[input.serviceType]}${
    input.serviceType === 'recorrente' ? ` ${FREQUENCY_LABELS[input.frequency].toLowerCase()}` : ''
  } · ${calc.effectiveTier.label} · sujeira ${CONDITION_LABELS[input.houseCondition].toLowerCase()}`;
}

/** Origem do lead para o histórico (Facebook ou o site danycleanpro.com). */
export function leadOriginFor(lead: FacebookLead): LeadOrigin | '' {
  // Lead de teste não entra como origem de verdade (não conta nos números).
  if (isTestLead(lead)) return '';
  if (lead.origin !== 'site') return 'Facebook';
  if (lead.originLabel === 'Thumbtack') return 'Thumbtack';
  if (lead.originLabel === 'Ligação') return 'Ligação';
  return 'Site';
}

/** Vagas por lead na lista (cada vaga só é oferecida a um lead por vez). */
export const SLOTS_PER_LEAD = 2;

export function buildLeadProposalFacts(params: {
  lead: FacebookLead;
  config: PricingConfig;
  bridge: Pick<
    CalendarWorkspaceBridge,
    'connected' | 'syncSucceeded' | 'isLoading' | 'error' | 'events'
  >;
  /** Vagas já oferecidas a outros leads (não oferecer de novo). */
  reservedSlotIds?: Set<string>;
  referenceDate?: Date;
  slotAllowed?: (dateKey: string, startTime: string) => boolean;
}): LeadProposalFacts {
  const { lead, config, bridge } = params;
  const reserved = params.reservedSlotIds ?? new Set<string>();
  const leadText = buildLeadTextForParser(lead);
  const { payload } = parseLeadLocally(leadText);
  const { fields, missing } = leadInputFromParsed(payload, INITIAL_LEAD_STATE, config.tiers);
  const input: LeadInputState = {
    ...INITIAL_LEAD_STATE,
    dayOption1: config.defaultDayOption1 || INITIAL_LEAD_STATE.dayOption1,
    dayOption2: config.defaultDayOption2 || INITIAL_LEAD_STATE.dayOption2,
    ...fields,
    origin: leadOriginFor(lead),
    adCode: lead.origin === 'site' ? '' : extractAdCode(lead.adName),
    streetAddress: buildStreetAddress(lead),
  };

  const tierMissing = missing.has('selectedTierId');
  const serviceMissing = missing.has('serviceType');
  const priceKnown = !tierMissing && !serviceMissing;
  const missingPt = [
    tierMissing ? 'quartos e banheiros' : '',
    serviceMissing ? 'tipo de limpeza / frequência' : '',
  ].filter(Boolean);
  const question = missingQuestion(tierMissing, serviceMissing);

  const quartos = typeof payload.quartos === 'number' ? payload.quartos : null;
  const banheiros = typeof payload.banheiros === 'number' ? payload.banheiros : null;
  const freq = payload.frequencia && payload.frequencia !== 'nao_informado' ? payload.frequencia : '';
  const tipo = payload.tipo && payload.tipo !== 'nao_informado' ? payload.tipo : '';
  const askedPt: LeadAskedItem[] = [
    { labelPt: 'Quartos', valuePt: quartos !== null ? String(quartos) : null },
    { labelPt: 'Banheiros', valuePt: banheiros !== null ? String(banheiros) : null },
    { labelPt: 'Frequência', valuePt: freq ? FREQ_PT[freq] || freq : null },
    {
      labelPt: 'Tipo',
      valuePt: tipo
        ? SERVICE_TYPE_LABELS[tipo as ServiceType] || tipo
        : serviceMissing
        ? null
        : SERVICE_TYPE_LABELS[input.serviceType],
    },
  ];

  const calc = calculateQuote(input, config);
  const finalPrimaryPrice = calc.effectiveDefaultPrimaryPrice;
  const finalRecurringPrice = calc.isRecurring ? calc.recurringTablePrice : null;
  const prices = priceKnown
    ? buildLeadPriceFacts({
        input,
        calc,
        finalPrimaryPrice,
        finalRecurringPrice,
        deepCleanRangeMarginPercent: config.deepCleanRangeMarginPercent,
      })
    : null;

  const bedrooms = getBedroomCountFromTier(calc.effectiveTier.id, calc.effectiveTier.label);
  const durationHours = estimateJobHours(input.serviceType, bedrooms, input.houseCondition);

  let slots: LeadSlotsResult;
  if (!priceKnown) {
    slots = {
      status: 'none_free',
      durationHours,
      slots: [],
      statusPt: 'Sem vaga nesta mensagem: primeiro precisamos saber o tamanho da casa.',
    };
  } else {
    const found = findLeadSlots({
      bridge,
      input,
      cityFixedDays: config.cityFixedDays,
      defaultDay1: config.defaultDayOption1,
      defaultDay2: config.defaultDayOption2,
      durationHours,
      maxSlots: 8,
      referenceDate: params.referenceDate,
      slotAllowed: params.slotAllowed,
    });
    if (found.status !== 'ok') {
      slots = found;
    } else {
      const free = found.slots.filter((s) => !reserved.has(s.id)).slice(0, SLOTS_PER_LEAD);
      slots =
        free.length > 0
          ? {
              ...found,
              slots: free,
              statusPt: `${free.length} ${free.length === 1 ? 'opção livre' : 'opções livres'} com ${durationHours}h de espaço.`,
            }
          : {
              ...found,
              status: 'none_free',
              slots: [],
              statusPt:
                'As vagas livres já foram oferecidas a outros leads. A mensagem vai perguntar o melhor dia.',
            };
    }
  }

  const photo = priceKnown
    ? photoRules({ serviceType: input.serviceType, condition: input.houseCondition, bedrooms, leadText })
    : { required: false, reasonsPt: [] as string[] };

  const leadTextForAi = leadText
    .split('\n')
    .filter((line) => !/^(phone|email)\s*:/i.test(line.trim()))
    .join('\n');

  return {
    input,
    calc,
    priceKnown,
    missingPt,
    missingQuestionEn: question.en,
    missingQuestionPt: question.pt,
    askedPt,
    prices,
    finalPrimaryPrice,
    finalRecurringPrice,
    priceLinePt: prices ? buildPriceLinePt(prices) : 'Sem preço: faltam dados',
    serviceLinePt: priceKnown
      ? buildServiceLinePt(input, calc)
      : `Falta: ${missingPt.join(' e ')}`,
    bedrooms,
    durationHours,
    slots,
    photo,
    leadTextForAi,
    leadText,
  };
}

/** Corpo do pedido para /api/lead-reply (o Claude escreve a primeira mensagem). */
export function buildLeadReplyRequestBody(facts: LeadProposalFacts, config: PricingConfig) {
  const { input, calc, prices } = facts;
  return {
    leadText: facts.leadTextForAi,
    clientName: input.clientName,
    city: formatOfficialCityName(input.city),
    origin: input.origin,
    houseLabel: facts.priceKnown ? calc.effectiveTier.label : 'não informado',
    bedrooms: facts.bedrooms,
    serviceTypeLabel: facts.priceKnown ? SERVICE_TYPE_LABELS[input.serviceType] : 'não informado',
    frequencyLabel:
      facts.priceKnown && input.serviceType === 'recorrente' ? FREQUENCY_LABELS[input.frequency] : '',
    conditionLabel: CONDITION_LABELS[input.houseCondition],
    petsLabel: PETS_LABELS[input.petsOption],
    notes: input.notes,
    primaryPrice: prices ? prices.primary : 0,
    primaryLabelEn: prices ? prices.primaryLabelEn : '',
    rangeMax: prices ? prices.rangeMax : null,
    recurringPrice: prices ? prices.recurring : null,
    recurringLabelEn: prices ? prices.recurringLabelEn : null,
    biweeklyOption: prices ? prices.biweeklyOption : null,
    slots: facts.slots.slots.map((s) => ({ id: s.id, en: s.en, pt: s.pt, whyPt: s.whyPt })),
    durationHours: facts.durationHours,
    photosRequired: facts.photo.required,
    photoReasonsPt: facts.photo.reasonsPt,
    cityAlreadyServed: isCityInServedList(input.city, config.servedCities),
    companyFacts: config.companyFacts,
    priceKnown: facts.priceKnown,
    missingPt: facts.missingPt,
    missingQuestionEn: facts.missingQuestionEn,
    ownerOrders: getCurrentOwnerOrders(),
  };
}

/** Mensagem padrão quando o Claude não responde ou não passa na conferência. */
export function buildFallbackMessage(
  facts: LeadProposalFacts,
  config: PricingConfig
): { english: string; portuguese: string } {
  if (facts.priceKnown) {
    return buildQuoteMessages(
      facts.input,
      facts.calc,
      facts.finalPrimaryPrice,
      facts.finalRecurringPrice,
      config.deepCleanRangeMarginPercent,
      config.servedCities,
      new Date(),
      config.cityFixedDays,
      slotsToAvailability(facts.slots.slots)
    );
  }
  const first = facts.input.clientName.trim().split(/\s+/)[0] || '';
  return {
    english: `Hi${first ? ` ${first}` : ''}, this is Dani from Dany Clean Pro. Thanks for your cleaning request! To send you the exact price: ${facts.missingQuestionEn}`,
    portuguese: `Oi${first ? ` ${first}` : ''}, aqui é a Dani da Dany Clean Pro. Obrigada pelo pedido de limpeza! Para mandar o preço exato: ${facts.missingQuestionPt}`,
  };
}

// ----------------------------------------------------------
// Proposta pronta (o que fica guardado no aparelho por lead)
// ----------------------------------------------------------

export type LeadDirtLevel = 'padrao' | 'moderado' | 'pesado' | 'desconhecido';

export interface LeadProposal {
  leadId: string;
  generatedAt: string;
  input: LeadInputState;
  priceKnown: boolean;
  missingPt: string[];
  askedPt: LeadAskedItem[];
  finalPrimaryPrice: number;
  finalRecurringPrice: number | null;
  priceLinePt: string;
  serviceLinePt: string;
  slots: LeadSlotsResult;
  chosenSlotIds: string[];
  askPhotos: boolean;
  photoReasonsPt: string[];
  english: string;
  portuguese: string;
  /** Texto em inglês foi editado à mão (a tradução pode não bater). */
  edited: boolean;
  source: 'claude' | 'padrao';
  fallbackReasonPt: string | null;
  strategyPt: string;
  dirtLevel: LeadDirtLevel;
  dirtReasonPt: string;
  leadText: string;
}

export interface LeadReplyPayload {
  error?: string;
  english?: string;
  portuguese?: string;
  askPhotos?: boolean;
  photosReasonPt?: string;
  chosenSlotIds?: string[];
  dirtLevel?: string;
  dirtReasonPt?: string;
  strategyPt?: string;
  problems?: string[];
}

/** Junta os fatos com a resposta do Claude (ou com a mensagem padrão). */
export function finishLeadProposal(params: {
  leadId: string;
  facts: LeadProposalFacts;
  config: PricingConfig;
  reply: LeadReplyPayload | null;
  /** Motivo de cair na mensagem padrão (erro de rede, IA fora do ar...). */
  failurePt?: string | null;
  now?: Date;
}): LeadProposal {
  const { facts, reply } = params;
  const base = {
    leadId: params.leadId,
    generatedAt: (params.now ?? new Date()).toISOString(),
    input: facts.input,
    priceKnown: facts.priceKnown,
    missingPt: facts.missingPt,
    askedPt: facts.askedPt,
    finalPrimaryPrice: facts.finalPrimaryPrice,
    finalRecurringPrice: facts.finalRecurringPrice,
    priceLinePt: facts.priceLinePt,
    serviceLinePt: facts.serviceLinePt,
    slots: facts.slots,
    leadText: facts.leadText,
    edited: false,
  };
  const problem =
    params.failurePt ||
    (reply?.problems && reply.problems.length > 0
      ? `O texto do Claude não passou na conferência (${reply.problems.join(' ')}).`
      : !reply?.english
      ? 'O Claude não devolveu mensagem.'
      : null);
  if (problem || !reply) {
    const fallback = buildFallbackMessage(facts, params.config);
    return {
      ...base,
      chosenSlotIds: facts.slots.slots.map((s) => s.id),
      askPhotos: false,
      photoReasonsPt: facts.photo.reasonsPt,
      english: fallback.english,
      portuguese: fallback.portuguese,
      source: 'padrao',
      fallbackReasonPt: `${problem} Usei a mensagem padrão${
        facts.photo.required ? '; ela não pede fotos, peça se achar preciso' : ''
      }.`,
      strategyPt: '',
      dirtLevel: 'desconhecido',
      dirtReasonPt: '',
    };
  }
  const reasons = [...facts.photo.reasonsPt];
  if (!facts.photo.required && reply.askPhotos && reply.photosReasonPt) {
    reasons.push(reply.photosReasonPt);
  }
  const dirt = reply.dirtLevel;
  return {
    ...base,
    chosenSlotIds: reply.chosenSlotIds || [],
    askPhotos: Boolean(reply.askPhotos),
    photoReasonsPt: reasons,
    english: reply.english || '',
    portuguese: reply.portuguese || '',
    source: 'claude',
    fallbackReasonPt: null,
    strategyPt: reply.strategyPt || '',
    dirtLevel:
      dirt === 'padrao' || dirt === 'moderado' || dirt === 'pesado' ? dirt : 'desconhecido',
    dirtReasonPt: reply.dirtReasonPt || '',
  };
}

/** Vagas que esta proposta está segurando (oferecidas na mensagem). */
export function offeredSlotIds(proposal: LeadProposal): string[] {
  return proposal.chosenSlotIds.length > 0
    ? proposal.chosenSlotIds
    : proposal.slots.slots.map((s) => s.id);
}


