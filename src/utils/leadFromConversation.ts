// Conversa sem ficha (SMS ou formulário do Messenger) -> ficha de lead na calculadora (caso Ennio,
// 2026-12-16: o lead chegou pelo formulário do Messenger e não tinha ficha, nem botão de pausa).
// Usa o mesmo leitor do formulário e o mesmo cálculo da calculadora.
import { LeadQuoteRecord, PricingConfig } from '../types/pricing';
import { buildMessengerFormQuote } from './messengerFormLead';
import { calculateQuote } from './pricingEngine';
import { getLocalDateString } from './negotiationEngine';

/** Nome pelo nosso cumprimento ("Hi Ennio, this is Dany..."). */
export function nameFromGreeting(outbound: string[]): string {
  for (const o of outbound) {
    const m = (o || '').match(/^\s*(?:[Hh]i|[Hh]ello|[Hh]ey|[Gg]ood (?:morning|afternoon|evening)|[Oo]l[aá]|[Oo]i)[,!\s]+([A-Z][a-zà-ú'-]{1,20})\b/);
    if (m && !/^(there|dany|dani|team)$/i.test(m[1])) return m[1];
  }
  return '';
}

/** Junta o que a conversa já disse num texto que o leitor do formulário entende. */
export function conversationAsFormText(messages: { direction: 'in' | 'out'; text: string }[], phone: string, name: string): string {
  const all = messages.map((m) => m.text || '').join('\n');
  const lines: string[] = [];
  if (name) lines.push(`Full name: ${name}`);
  if (phone) lines.push(`Phone number: ${phone}`);
  const beds = all.match(/\b(\d{1,2})\s*(?:-\s*)?(?:bed(?:room)?s?|br|quartos?)\b/i);
  const baths = all.match(/\b(\d{1,2}(?:\.5)?)\s*(?:-\s*)?(?:bath(?:room)?s?|ba|banheiros?)\b/i);
  const zip = all.match(/\b0\d{4}\b/);
  if (beds) lines.push(`How many bedrooms?: ${beds[1]}`);
  if (baths) lines.push(`How many bathrooms?: ${baths[1]}`);
  if (zip) lines.push(`Zip code: ${zip[0]}`);
  // Formulário do Messenger inteiro, se ele estiver na conversa.
  const form = messages.find((m) => m.direction === 'in' && /:\s*\S/.test(m.text) && /\b(full\s*name|phone|bedrooms?|zip|post\s*code)\b/i.test(m.text));
  return [form?.text || '', ...lines].filter(Boolean).join('\n');
}

export function buildLeadFromConversation(opts: {
  phone: string;
  name: string;
  messages: { direction: 'in' | 'out'; text: string }[];
  config: PricingConfig;
  origin?: 'Facebook' | 'Messenger' | string;
}): LeadQuoteRecord {
  const nowIso = new Date().toISOString();
  const formText = conversationAsFormText(opts.messages, opts.phone, opts.name);
  const quote = buildMessengerFormQuote(formText, opts.config, nowIso, opts.name);
  const input = quote.input;
  const calc = calculateQuote(input, opts.config);
  const outbound = opts.messages.filter((m) => m.direction === 'out');
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: nowIso,
    clientName: (opts.name || input.clientName || '').trim() || 'Lead sem nome',
    phone: opts.phone,
    email: input.email || '',
    streetAddress: input.streetAddress || '',
    zipCode: input.zipCode || '',
    city: input.city || '',
    desiredDate: '',
    bestContact: '',
    origin: 'Facebook',
    adCode: '',
    notes: 'Ficha criada a partir da conversa (Conversas > Criar ficha).',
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
    finalPricePrimary: quote.finalPrimaryPrice,
    tablePriceRecurring: calc.isRecurring ? calc.recurringTablePrice : null,
    finalPriceRecurring: quote.finalRecurringPrice,
    aiConfidence: null,
    aiEstado: null,
    status: 'Enviado',
    lossReason: '',
    stage: 'Novo',
    objection: null,
    concession: null,
    followUpStep: 0,
    nextFollowUpDate: getLocalDateString(),
    firstOutboundAt: null,
    firstInboundAt: null,
    lastOutboundAt: null,
    lastInboundAt: null,
    consecutiveOutboundCount: 0,
    blockedUntilDate: null,
    hibernateUntilDate: null,
    priceAlreadySent: outbound.some((m) => /\$\s?\d/.test(m.text)),
    lastGeneratedMessage: null,
    interactionHistory: [],
    dayOption1: opts.config.defaultDayOption1 || 'Tuesday',
    dayOption2: opts.config.defaultDayOption2 || 'Thursday',
    updatedAt: nowIso,
  };
}
