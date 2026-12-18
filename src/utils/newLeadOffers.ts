// Lead novo (Facebook ou site) -> 1ª mensagem com o preço da calculadora.
// PURO (sem React, sem login, sem Firebase): o app usa aqui e o SERVIDOR usa o
// mesmo código (empacotado em server/generated/firstQuote.js) para responder o
// lead com tudo fechado. Mudou aqui? Rode `npm run build:first-quote`.
import { LeadOrigin, PricingConfig } from '../types/pricing';
import {
  FacebookLead,
  FacebookLeadMark,
  buildLeadTextForParser,
  buildStreetAddress,
  extractAdCode,
} from './facebookLeads';
import { buildMessengerFormQuote } from './messengerFormLead';
import { mergeSameContactLeads } from './sameContactLeads';
import { buildFirstSmsDraft, normalizeUsPhone } from './smsInbox';
import { isTestLead, isTestPhone } from './testLead';
import { AvailabilityBridge, computeLeadAvailability } from './leadAvailability';
import { FREQUENCY_LABELS, SERVICE_TYPE_LABELS } from '../data/defaultPricing';
import { isCityInServedList } from './messageBuilder';
import { resolveDateOptionsWithDeadline } from './dateOptions';

const MAX_AGE_MS = 48 * 60 * 60_000;

export interface NewLeadOffer {
  leadId: string;
  phone: string;
  email: string;
  leadName: string;
  createdAt: string;
  textEn: string;
  textPt: string;
  warning: string;
  /** Prova do pedido de orçamento: origem e formulário. */
  source: string;
  /** true = faltou dado para o preço: a mensagem NÃO tem valor e pergunta quartos/banheiros. */
  noPrice?: boolean;
  /**
   * Resumo do orçamento (mesmos campos do pedido do Copiloto) para o servidor
   * continuar a conversa com o preço certo quando o app está fechado e o lead
   * ainda não existe na calculadora (caso "Sarah Miller", 16/12).
   */
  context?: Record<string, unknown>;
}

export const NO_PRICE_WARNING =
  'SEM PREÇO: o formulário não trouxe quartos/banheiros; a mensagem pergunta. Mande o preço quando ela responder';

function firstParagraph(text: string): string {
  return (text.split(/\n\s*\n/)[0] || '').trim();
}

function lastQuestion(text: string, re: RegExp): string {
  const found = text.match(re);
  return found ? found[found.length - 1].trim() : '';
}

/**
 * Faltou quartos/banheiros: a calculadora não inventa o tamanho. A 1ª mensagem
 * cumprimenta, dá o preço "a partir de" da MENOR casa (das Configurações, ex.:
 * 1 quarto a partir de $100) e pergunta o tamanho para o valor exato.
 * Sem preço inicial válido, só pergunta o tamanho (nunca inventa valor).
 */
export function buildNoPriceTexts(
  english: string,
  portuguese: string,
  startingPrice: number | null = null,
  startingLabel = '1-bedroom'
): { en: string; pt: string } {
  const helloEn = firstParagraph(english);
  const helloPt = firstParagraph(portuguese);
  const oven = /inside of (?:your|the) oven as a gift/i.test(english);
  const ovenPt = /forno por dentro/i.test(portuguese);
  const hasStart = Number.isFinite(startingPrice) && (startingPrice as number) > 0;
  const labelPt = startingLabel.replace(/^(\d+)-bedroom$/, (_m, n) => `${n} ${n === '1' ? 'quarto' : 'quartos'}`);
  const en = [
    helloEn,
    [
      hasStart
        ? `Our first regular cleaning starts at $${startingPrice} for a ${startingLabel} home${oven ? ', and I include the inside of the oven as a gift' : ''}.`
        : oven
          ? 'Your first regular cleaning includes the inside of the oven as a gift.'
          : '',
      'To give you the exact price, how many bedrooms and bathrooms does your home have?',
    ]
      .filter(Boolean)
      .join(' '),
  ]
    .filter(Boolean)
    .join('\n\n');
  const pt = [
    helloPt,
    [
      hasStart
        ? `Nossa primeira limpeza regular fica a partir de $${startingPrice} para uma casa de ${labelPt}${ovenPt ? ', e eu incluo o forno por dentro de presente' : ''}.`
        : ovenPt
          ? 'Sua primeira limpeza regular inclui o forno por dentro de presente.'
          : '',
      'Para te passar o preço certo, quantos quartos e banheiros tem a sua casa?',
    ]
      .filter(Boolean)
      .join(' '),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { en, pt };
}

/**
 * Preço "a partir de" da menor casa (1 quarto, 1 banheiro) com as Configurações e
 * promoções de hoje: o mesmo cálculo da calculadora, só trocando o tamanho.
 */
export function startingPriceFor(formText: string, config: PricingConfig, createdAt: string, name: string, overrides: Parameters<typeof buildMessengerFormQuote>[4]): number | null {
  try {
    const text = `${formText}\nHow many bedrooms?: 1\nHow many bathrooms?: 1`;
    const q = buildMessengerFormQuote(text, config, createdAt, name, overrides);
    if (q.missingHouseSize) return null;
    return Number.isFinite(q.finalPrimaryPrice) && q.finalPrimaryPrice > 0 ? q.finalPrimaryPrice : null;
  } catch {
    return null;
  }
}

function originFor(lead: FacebookLead): LeadOrigin {
  if (lead.origin !== 'site') return 'Facebook';
  if (lead.originLabel === 'Thumbtack') return 'Thumbtack';
  if (lead.originLabel === 'Ligação') return 'Ligação';
  return 'Site';
}

export function buildNewLeadOffers(
  leads: FacebookLead[],
  marks: Record<string, { mark: FacebookLeadMark; at: string }>,
  config: PricingConfig,
  now = Date.now(),
  calendar: AvailabilityBridge | null = null
): NewLeadOffer[] {
  const out: NewLeadOffer[] = [];
  // Mesmo telefone/e-mail em 2 formulários (caso Daniel): junta quartos/banheiros e o com tamanho vem 1º.
  for (const lead of mergeSameContactLeads(leads)) {
    if (isTestLead(lead) || marks[lead.id]?.mark === 'dispensado') continue;
    const created = Date.parse(lead.createdAt);
    if (!Number.isFinite(created) || now - created > MAX_AGE_MS) continue;
    const rawPhone = normalizeUsPhone(lead.phone || '');
    if (rawPhone && isTestPhone(rawPhone)) continue;
    const phone = rawPhone;
    const email = /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/.test((lead.email || '').trim()) ? lead.email.trim().toLowerCase() : '';
    if (!phone && !email) continue;
    try {
      const overrides = {
        origin: originFor(lead),
        adCode: lead.origin === 'site' ? '' : extractAdCode(lead.adName),
        streetAddress: buildStreetAddress(lead),
      };
      const formText = buildLeadTextForParser(lead);
      // 1ª conta sem agenda só para saber cidade/serviço; depois com os horários reais.
      const draft = buildMessengerFormQuote(formText, config, lead.createdAt, lead.name, overrides);
      const availability = computeLeadAvailability(draft.input, calendar, config, new Date(now));
      const quote = availability
        ? buildMessengerFormQuote(formText, config, lead.createdAt, lead.name, overrides, availability)
        : draft;
      if (!quote.english.trim()) continue;
      const priceOk = Number.isFinite(quote.finalPrimaryPrice) && quote.finalPrimaryPrice > 0;
      const noPrice = quote.missingHouseSize || !priceOk;
      const startingPrice = noPrice ? startingPriceFor(formText, config, lead.createdAt, lead.name, overrides) : null;
      const texts = noPrice ? buildNoPriceTexts(quote.english, quote.portuguese, startingPrice) : { en: quote.english, pt: quote.portuguese };
      if (!texts.en.trim()) continue;
      // Sem tamanho, o único valor permitido é o "a partir de" da menor casa.
      if (noPrice && (texts.en.match(/\$\s*\d+/g) || []).some((v) => Number(v.replace(/\D/g, '')) !== startingPrice)) continue;
      const dates = resolveDateOptionsWithDeadline(
        quote.input.city,
        config.cityFixedDays,
        quote.input.dayOption1 || config.defaultDayOption1,
        quote.input.dayOption2 || config.defaultDayOption2,
        new Date(now),
        quote.input.desiredDate
      );
      out.push({
        leadId: lead.id,
        phone,
        email,
        leadName: lead.name || quote.input.clientName || '',
        createdAt: lead.createdAt,
        // Sem telefone: o texto vai só por e-mail (o servidor tira o STOP no e-mail).
        textEn: buildFirstSmsDraft(texts.en, true),
        textPt: texts.pt,
        warning: noPrice ? NO_PRICE_WARNING : '',
        noPrice,
        context: {
          clientName: lead.name || quote.input.clientName || '',
          origin: quote.input.origin || '',
          adCode: quote.input.adCode || '',
          city: quote.input.city || '',
          cityAlreadyServed: isCityInServedList(quote.input.city || '', config.servedCities),
          // Caso Bryant (17/12): sem tamanho, a calculadora usa a casa padrão (2q/2b) e a IA
          // falava "2 bedrooms / 2 bathrooms" sem ela ter dito. Sem tamanho = rótulo vazio.
          houseLabel: noPrice ? '' : config.tiers?.find((t) => t.id === quote.input.selectedTierId)?.label || '',
          houseSizeUnknown: noPrice,
          serviceType: SERVICE_TYPE_LABELS[quote.input.serviceType] || '',
          isRecurring: !noPrice && quote.finalRecurringPrice !== null,
          frequency: quote.finalRecurringPrice !== null && quote.input.frequency ? FREQUENCY_LABELS[quote.input.frequency] : null,
          desiredDate: quote.input.desiredDate || '',
          notes: quote.input.notes || '',
          stage: 'Novo',
          priceAlreadySent: !noPrice,
          // Sem tamanho: o "a partir de" que já foi na 1ª mensagem (menor casa, das Configurações).
          startingPriceFrom1Bedroom: noPrice ? startingPrice : null,
          finalPricePrimary: noPrice ? 0 : quote.finalPrimaryPrice,
          finalPriceRecurring: noPrice ? null : quote.finalRecurringPrice,
          recurringPriceStatus: noPrice || quote.finalRecurringPrice === null ? 'not_applicable' : 'available',
          twoHourPackagePrice: config.negotiation?.twoHourPackagePrice,
          cityWeekdayForProof: dates.proofWeekdayEn,
          dayOption1: dates.dates[0]?.en || '',
          dayOption2: dates.dates[1]?.en || '',
          calendarVerified: Boolean(availability?.verifiedAvailable),
          verifiedSlotsEn: availability?.verifiedAvailable ? availability.verifiedSlots.map((x) => x.en) : [],
          verifiedSlotsPt: availability?.verifiedAvailable ? availability.verifiedSlots.map((x) => x.pt) : [],
          leadCreatedAt: lead.createdAt,
          leadEmail: email,
          concessionAlreadyUsedByClient: false,
          concession: null,
        },
        source: [
          lead.originLabel || originFor(lead),
          lead.formName ? `formulário "${lead.formName}"` : '',
          lead.adName ? `anúncio "${lead.adName}"` : '',
        ]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 160),
      });
    } catch {
      // Lead com dado quebrado: fica para a Dany abrir pela lista de leads.
    }
  }
  return out;
}

