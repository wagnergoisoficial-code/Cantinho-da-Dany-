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
import { TEAM_LINE_EN, TEAM_LINE_PT } from './messageBuilder';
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
 * Faltou quartos/banheiros: em vez de inventar um preço (a calculadora usaria o
 * tamanho padrão), a 1ª mensagem cumprimenta, diz de onde veio o pedido, pergunta
 * o tamanho da casa e já oferece os dias. Nunca leva valor em dólar.
 */
export function buildNoPriceTexts(english: string, portuguese: string): { en: string; pt: string } {
  const helloEn = firstParagraph(english);
  const helloPt = firstParagraph(portuguese);
  const daysEn = lastQuestion(english, /(?:Would you prefer|Which day)[^?$]*\?/g);
  const daysPt = lastQuestion(portuguese, /(?:Qual dia|Você prefere)[^?$]*\?/g);
  // Treinamento da Lorena: mesmo sem preço, fala do presente e da equipe, e faz UMA pergunta.
  const giftEn = /inside of (?:your|the) oven as a gift/i.test(english)
    ? 'Your first regular cleaning includes the inside of the oven as a gift.'
    : '';
  const giftPt = /forno por dentro/i.test(portuguese) ? 'Sua primeira limpeza regular inclui o forno por dentro de presente.' : '';
  const team = /My team, trained by me/.test(english);
  const en = [
    helloEn,
    [
      giftEn,
      team ? TEAM_LINE_EN : '',
      'To give you the exact price, how many bedrooms and bathrooms does your home have?',
      team ? '' : daysEn,
    ]
      .filter(Boolean)
      .join(' '),
  ]
    .filter(Boolean)
    .join('\n\n');
  const pt = [
    helloPt,
    [
      giftPt,
      team ? TEAM_LINE_PT : '',
      'Para te passar o preço certo, quantos quartos e banheiros tem a sua casa?',
      team ? '' : daysPt,
    ]
      .filter(Boolean)
      .join(' '),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { en, pt };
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
  for (const lead of leads) {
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
      const texts = noPrice ? buildNoPriceTexts(quote.english, quote.portuguese) : { en: quote.english, pt: quote.portuguese };
      if (!texts.en.trim() || (noPrice && /\$\s*\d/.test(texts.en))) continue;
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
          houseLabel: config.tiers?.find((t) => t.id === quote.input.selectedTierId)?.label || '',
          serviceType: SERVICE_TYPE_LABELS[quote.input.serviceType] || '',
          isRecurring: !noPrice && quote.finalRecurringPrice !== null,
          frequency: quote.finalRecurringPrice !== null && quote.input.frequency ? FREQUENCY_LABELS[quote.input.frequency] : null,
          desiredDate: quote.input.desiredDate || '',
          notes: quote.input.notes || '',
          stage: 'Novo',
          priceAlreadySent: !noPrice,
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

