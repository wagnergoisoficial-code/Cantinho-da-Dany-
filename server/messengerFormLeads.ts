// Lead do formulário do anúncio que chega pelo MESSENGER -> lead com telefone.
//
// A Meta ainda não deixa o app responder no Messenger (app em modo dev), então a
// cliente que manda o formulário por lá ficava sem resposta. Aqui o servidor lê o
// texto do formulário ("Full name: ... Phone number: ... How many bedrooms?: ..."),
// pega o telefone e transforma num lead igual ao do formulário instantâneo. A
// 1ª mensagem (com preço) sai por SMS pelo mesmo caminho dos outros leads.
//
// Puro (sem rede), para dar para testar. Sem enum/namespace (node server.ts).

import type { FacebookLeadDto, FacebookLeadAnswer } from './facebookLeads.ts';

export interface MessengerLikeMessage {
  id: string;
  at: string;
  direction: 'in' | 'out';
  text: string;
  auto?: boolean;
}

export interface MessengerLikeThread {
  psid: string;
  name: string;
  messages: MessengerLikeMessage[];
}

/** Perguntas conhecidas do formulário (servem para cortar o texto quando vem numa linha só). */
const KNOWN_LABELS =
  /(full\s*name|first\s*name|last\s*name|phone(?:\s*number)?|mobile(?:\s*number)?|e-?mail(?:\s*address)?|post(?:al)?\s*code|zip(?:\s*code)?|city|street(?:\s*address)?|address|when would you like[^:?]{0,60}|how often[^:?]{0,60}|how many[^:?]{0,40}|number of[^:?]{0,40}|(?:home|house)\s*size|size of[^:?]{0,40}|what(?:'s| is) the size[^:?]{0,40}|bedrooms?(?:\s*(?:and|&|\/)\s*bathrooms?)?|bathrooms?|what type[^:?]{0,60}|what kind[^:?]{0,60}|which service[^:?]{0,60}|do you have[^:?]{0,60}|anything else[^:?]{0,60})\s*\??\s*:/gi;

/** O texto parece o formulário do anúncio (pelo menos 3 perguntas conhecidas e um contato ou o tamanho da casa). */
export function looksLikeMessengerForm(text: string): boolean {
  const t = text || '';
  const found = t.match(KNOWN_LABELS) || [];
  if (found.length < 3) return false;
  return /(phone|e-?mail|bedrooms?|bathrooms?|zip|post\s*code)/i.test(found.join(' '));
}

/** "Pergunta: resposta" do formulário, venha em várias linhas ou numa linha só. */
export function parseFormPairs(text: string): FacebookLeadAnswer[] {
  const t = (text || '').replace(/\r/g, '');
  const marks: { index: number; label: string; end: number }[] = [];
  const re = new RegExp(KNOWN_LABELS.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) marks.push({ index: m.index, label: m[1].trim(), end: m.index + m[0].length });
  const out: FacebookLeadAnswer[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    const stop = i + 1 < marks.length ? marks[i + 1].index : t.length;
    // Resposta vai até a próxima pergunta ou o fim da linha.
    const raw = t.slice(marks[i].end, stop).split('\n')[0].trim();
    if (!raw) continue;
    const question = marks[i].label.replace(/\s+/g, ' ');
    out.push({ key: question.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), question: `${question}?`, answer: raw.slice(0, 300) });
  }
  return out;
}

function answerFor(pairs: FacebookLeadAnswer[], pattern: RegExp): string {
  return pairs.find((p) => pattern.test(p.question))?.answer || '';
}

/** Telefone dos EUA em +1XXXXXXXXXX (ou ''). */
export function extractUsPhone(text: string): string {
  const m = (text || '').match(/(?:\+?1[\s.-]*)?\(?(\d{3})\)?[\s.-]*(\d{3})[\s.-]*(\d{4})\b/);
  if (!m) return '';
  const digits = `${m[1]}${m[2]}${m[3]}`;
  if (/^[01]/.test(digits) || /^(\d)\1{9}$/.test(digits)) return '';
  return `+1${digits}`;
}

const WORD_NUMBERS: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6' };

function countBefore(text: string, noun: RegExp): string {
  const re = new RegExp(`\\b(\\d{1,2}(?:[.,]5)?|one|two|three|four|five|six)\\s*\\+?\\s*(?:-\\s*)?(?:${noun.source})`, 'i');
  const m = text.match(re);
  if (!m) return '';
  const v = m[1].toLowerCase();
  return WORD_NUMBERS[v] || v.replace(',', '.');
}

/** Quartos/banheiros que vieram no texto e não em "How many bedrooms?: N". */
export function houseSizeFromText(text: string, answers: FacebookLeadAnswer[]): FacebookLeadAnswer[] {
  const t = text || '';
  const out: FacebookLeadAnswer[] = [];
  const beds = countBefore(t, /bed(?:room)?s?\b|br\b|quartos?\b/);
  const baths = countBefore(t, /bath(?:room)?s?\b|ba\b|banheiros?\b/);
  const hasBeds = answers.some((a) => /bedroom|quarto/i.test(a.question) && /^\s*\d/.test(a.answer));
  const hasBaths = answers.some((a) => /bathroom|banheiro/i.test(a.question) && /^\s*\d/.test(a.answer));
  if (beds && !hasBeds) out.push({ key: 'how_many_bedrooms', question: 'How many bedrooms?', answer: beds });
  if (baths && !hasBaths) out.push({ key: 'how_many_bathrooms', question: 'How many bathrooms?', answer: baths });
  return out;
}

/**
 * Conversas do Messenger com o formulário do anúncio e telefone -> leads.
 * id = "fbm-<psid>" (o mesmo lead nunca ganha duas 1ª mensagens).
 */
export function messengerFormLeads(threads: MessengerLikeThread[], nowMs: number, maxAgeMs: number): FacebookLeadDto[] {
  const out: FacebookLeadDto[] = [];
  for (const t of threads) {
    if (!t || !/^\d{5,25}$/.test(t.psid || '')) continue;
    const form = [...(t.messages || [])]
      .filter((m) => m.direction === 'in' && looksLikeMessengerForm(m.text || ''))
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    if (!form) continue;
    // A Dany já respondeu por lá (Caixa de entrada da Meta): não manda SMS por cima.
    if ((t.messages || []).some((m) => m.direction === 'out' && !m.auto && (m.text || '').trim() && m.at > form.at)) continue;
    const at = Date.parse(form.at);
    if (!Number.isFinite(at) || nowMs - at > maxAgeMs || at - nowMs > 5 * 60_000) continue;
    const pairs = parseFormPairs(form.text);
    const phone = extractUsPhone(answerFor(pairs, /phone|mobile/i)) || extractUsPhone(form.text);
    if (!phone) continue;
    const emailRaw = answerFor(pairs, /e-?mail/i) || ((form.text.match(/[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}/i) || [])[0] ?? '');
    const email = (emailRaw.match(/[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}/i) || [])[0]?.toLowerCase() || '';
    const zip = (answerFor(pairs, /post|zip/i).match(/\b\d{5}\b/) || [])[0] || '';
    const name = (answerFor(pairs, /full\s*name/i) || t.name || '').slice(0, 80);
    const answers = pairs.filter((p) => !/full\s*name|phone|mobile|e-?mail|post|zip/i.test(p.question));
    // Caso Daniel/Bryant (18/12): tamanho escrito de outro jeito ("4 bedrooms / 1.5 baths").
    for (const extra of houseSizeFromText(form.text, answers)) answers.push(extra);
    out.push({
      id: `fbm-${t.psid}`,
      createdAt: new Date(at).toISOString(),
      formId: '',
      formName: 'Messenger',
      adName: '',
      campaignName: '',
      isOrganic: false,
      name,
      phone,
      email,
      city: answerFor(pairs, /^city/i),
      zip,
      street: answerFor(pairs, /street|address/i),
      state: '',
      answers,
      origin: 'facebook',
      originLabel: 'Messenger',
    });
  }
  return out;
}

/**
 * Telefone que a cliente deu dentro da conversa do Messenger (formulário ou "my number is ...").
 * Serve para responder por SMS enquanto a Meta não deixa o app responder no Messenger.
 * Procura da mensagem dela mais nova para a mais velha; formulário tem prioridade.
 */
export function phoneFromMessengerThread(messages: MessengerLikeMessage[]): string {
  const inbound = messages
    .filter((m) => m.direction === 'in' && !m.auto && m.text)
    .sort((a, b) => b.at.localeCompare(a.at));
  for (const m of inbound) {
    if (!looksLikeMessengerForm(m.text)) continue;
    const pairs = parseFormPairs(m.text);
    const phoneAnswer = pairs.find((p) => /phone|mobile/i.test(p.question))?.answer || '';
    const phone = extractUsPhone(phoneAnswer) || extractUsPhone(m.text);
    if (phone) return phone;
  }
  for (const m of inbound) {
    const phone = extractUsPhone(m.text);
    if (phone) return phone;
  }
  return '';
}
