// Trava da conversa (regras puras, sem rede): memória do que já sabemos e nunca repetir.
//
// Caso real (Debbie, 2026-12-15): ela respondeu quinta/sexta 10h umas 7 vezes e o agente
// repetiu "What day and time do you prefer so I can confirm availability?" 5 vezes,
// repetiu preço e "2,000 cleanings", e chegou a chamá-la de "Maddy" (nome de outra cliente).
//
// As 7 regras do Wagner (2026-12-16), todas aplicadas aqui na resposta pronta:
// 1. Memória: lê a conversa toda (nome, quartos, banheiros, preço, dia, hora, endereço);
//    o que já foi respondido nunca é perguntado de novo.
// 2. Cliente escolheu dia e hora: a próxima mensagem confirma. Nunca devolve a pergunta.
// 3. Uma pergunta por mensagem; no máximo 2 mensagens seguidas perguntando sem avançar,
//    depois disso chama a Dany.
// 4. Nome de outra pessoa na mensagem = envio bloqueado.
// 5. Irritação ou ultimato: desculpa uma vez, confirma o que ela escolheu e chama a Dany.
// 6. Sem texto repetido (preço, lista de serviços, "2,000 cleanings"): uma vez só.
// 7. Fechamento: "Scheduled [dia] at [hora]. Can you send me your address, please?"
//
// Sem "parameter properties", enum ou namespace (o servidor roda com `node server.ts`).

export interface ChosenSlot {
  day: string; // "Thursday" ou "12/18"
  time: string; // "10am" ou '' (não disse)
  /** Data colada no dia da semana ("Saturday, Dec 19" -> "Dec 19"). */
  date?: string;
}

export interface ConversationState {
  /** Dias/horários que ela escolheu ou aceitou; o 1º é o principal. */
  slots: ChosenSlot[];
  /** "Thursday at 10am or Friday at 10am" ('' se ela não escolheu dia). */
  choiceLabel: string;
  /** O principal tem dia E hora. */
  hasDayAndTime: boolean;
  bedrooms: string;
  bathrooms: string;
  address: string;
  /** Já mandamos preço em dólar. */
  priceSent: boolean;
  /** Irritação ou ultimato na última mensagem dela. */
  frustrated: boolean;
  frustrationQuote: string;
  /** Quantas mensagens nossas já perguntaram dia ou horário. */
  timesAsked: number;
  /** Mensagens nossas seguidas (no fim) que terminam em pergunta. */
  trailingQuestions: number;
  /** A última mensagem dela trouxe informação nova (dia, hora, quartos, endereço...). */
  progressed: boolean;
  /** Já pedimos desculpa antes. */
  apologized: boolean;
  /**
   * A conversa está no assunto agenda agora: a última dela fala de dia/hora ou aceita
   * a nossa proposta, ela está irritada, ou a nossa última mensagem perguntou dia/hora.
   */
  active: boolean;
}

/** Nome antigo, mantido para quem já importava. */
export type SchedulingContext = ConversationState;

const DAY_NAMES: [RegExp, string][] = [
  [/^mon(?:day)?$/i, 'Monday'],
  [/^tue(?:s|sday)?$|^tuesday$/i, 'Tuesday'],
  [/^wed(?:s|nesday)?$/i, 'Wednesday'],
  [/^thu(?:r|rs|rsday)?$/i, 'Thursday'],
  [/^fri(?:day)?$/i, 'Friday'],
  [/^sat(?:urday)?$/i, 'Saturday'],
  [/^sun(?:day)?$/i, 'Sunday'],
  [/^segunda$/i, 'Monday'],
  [/^ter[cç]a$/i, 'Tuesday'],
  [/^quarta$/i, 'Wednesday'],
  [/^quinta$/i, 'Thursday'],
  [/^sexta$/i, 'Friday'],
  [/^s[aá]bado$/i, 'Saturday'],
  [/^domingo$/i, 'Sunday'],
];

// Nomes curtos ("sat", "sun", "wed", "mon") só valem com ponto ou antes de hora,
// para "sat down" ou "sun" não virarem dia.
const DAY_TOKEN =
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tues|thurs|thur|thu|weds|fri|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|(?:mon|tue|wed|sat|sun)(?=\.|\s+(?:at\s+)?\d|\s+(?:is|works?|would|will|sounds|ok|okay|fine|good|please|then|morning|afternoon|am|pm)\b|\s*[,!?]|\s*$))\b\.?/gi;

const DATE_TOKEN = /\b(\d{1,2})\/(\d{1,2})\b(?!\/\d)|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi;

const TIME_TOKEN =
  /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?|h\b)|\b(?:at|around|by|@|after|before|às|as)\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?(?![\w/])(?!\s*(?:\/|bed|bath|br|ba|sq|min|hour|hr|dollar|\$|%|day|week))|\b(noon|midday|meio[- ]dia)\b|\b(morning|afternoon|manh[aã]|tarde)\b/gi;

const NEGATED_DAY_AFTER =
  /^\s*(?:(?:at|around)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*)?(?:isn'?t|does(?:n'?t| not)|won'?t|can'?t|will not|is not|wouldn'?t)\s*(?:work|good|ok|okay|possible)?(?:\s+for me)?\s*(?:,|\.|$)|^\s*(?:is|are)\s+(?:no good|bad|busy|out)|^\s*(?:n[aã]o\s+(?:d[aá]|posso|serve))/i;
const NEGATED_DAY_BEFORE = /\b(?:not|no|except|but not|can'?t do|cannot do|n[aã]o(?: posso| d[aá])?(?: na| no)?)\s*$/i;

function canonicalDay(token: string): string {
  const t = token.replace(/\.$/, '').trim();
  for (const [rx, name] of DAY_NAMES) if (rx.test(t)) return name;
  return '';
}

function normalizeTime(hourRaw: string, minRaw: string | undefined, suffixRaw: string | undefined): string {
  const hour = Number(hourRaw);
  if (!Number.isFinite(hour) || hour < 1 || hour > 23) return '';
  const min = minRaw && minRaw !== '00' ? `:${minRaw}` : '';
  const suffix = (suffixRaw || '').toLowerCase().replace(/[^apmh]/g, '');
  if (suffix === 'am' || suffix === 'pm') return `${hour > 12 ? hour - 12 : hour}${min}${suffix}`;
  if (hour > 12) return `${hour - 12}${min}pm`;
  if (hour === 12) return `12${min}pm`;
  // Sem am/pm: limpeza de casa é de dia (7 a 11 = manhã, 1 a 6 = tarde).
  return hour >= 7 ? `${hour}${min}am` : `${hour}${min}pm`;
}

interface Found {
  index: number;
  value: string;
  end?: number;
}

function findDays(text: string): Found[] {
  const out: Found[] = [];
  DAY_TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DAY_TOKEN.exec(text))) {
    const day = canonicalDay(m[1]);
    if (!day) continue;
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (NEGATED_DAY_BEFORE.test(before) || NEGATED_DAY_AFTER.test(after)) continue;
    out.push({ index: m.index, value: day, end: m.index + m[0].length });
  }
  DATE_TOKEN.lastIndex = 0;
  while ((m = DATE_TOKEN.exec(text))) {
    if (m[1] && m[2]) {
      const mo = Number(m[1]);
      const d = Number(m[2]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) out.push({ index: m.index, value: `${mo}/${d}`, end: m.index + m[0].length });
    } else if (m[3] && m[4]) {
      const mon = m[3].charAt(0).toUpperCase() + m[3].slice(1, 3).toLowerCase();
      out.push({ index: m.index, value: `${mon} ${Number(m[4])}`, end: m.index + m[0].length });
    }
  }
  out.sort((a, b) => a.index - b.index);
  // "Saturday, Dec 19" é UM dia só: a data fica colada no dia da semana.
  const merged: Found[] = [];
  for (const f of out) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      WEEKDAYS.has(prev.value) &&
      !WEEKDAYS.has(f.value) &&
      /^[\s,]{0,3}(?:the\s+)?$/i.test(text.slice(prev.end ?? prev.index, f.index))
    ) {
      prev.value = `${prev.value}|${f.value}`;
      prev.end = f.end;
      continue;
    }
    merged.push({ ...f });
  }
  return merged;
}

const WEEKDAYS = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);

function findTimes(text: string): Found[] {
  const out: Found[] = [];
  TIME_TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TIME_TOKEN.exec(text))) {
    let value = '';
    if (m[1]) value = normalizeTime(m[1], m[2], m[3]);
    else if (m[4]) value = normalizeTime(m[4], m[5], m[6]);
    else if (m[7]) value = '12pm';
    else if (m[8]) value = /^(?:morning|manh)/i.test(m[8]) ? 'in the morning' : 'in the afternoon';
    if (value) out.push({ index: m.index, value });
  }
  return out;
}

/** Dia(s) e hora(s) que a cliente deu numa mensagem. */
export function extractSlots(text: string): ChosenSlot[] {
  const clean = (text || '').replace(/[’]/g, "'");
  const days = findDays(clean);
  const times = findTimes(clean);
  if (days.length === 0) return [];
  const slots: ChosenSlot[] = days.map((d, i) => {
    const nextDayAt = i + 1 < days.length ? days[i + 1].index : Infinity;
    // Hora depois do dia (até o próximo dia), ou logo antes ("10am on Thursday").
    const after = times.find((t) => t.index > d.index && t.index < nextDayAt);
    const prevDayAt = i > 0 ? days[i - 1].index : -1;
    const before = [...times].reverse().find((t) => t.index < d.index && t.index > prevDayAt && d.index - t.index < 20);
    const [day, date] = d.value.split('|');
    return { day, time: (after || before)?.value || '', ...(date ? { date } : {}) };
  });
  // "Thursday or Friday at 10": a única hora vale para todos os dias sem hora.
  const distinctTimes = [...new Set(times.map((t) => t.value))];
  if (distinctTimes.length === 1) for (const s of slots) if (!s.time) s.time = distinctTimes[0];
  return slots;
}

function slotLabel(s: ChosenSlot): string {
  const day = s.date ? `${s.day}, ${s.date}` : s.day;
  if (!s.time) return day;
  return s.time.startsWith('in the') ? `${day} ${s.time}` : `${day} at ${s.time}`;
}

const FRUSTRATION_PATTERNS: RegExp[] = [
  /\bi'?m all set\b/i,
  /\bwe'?re all set\b/i,
  /\bif (?:you|u) (?:can'?t|cannot|can not|don'?t|are not able to|aren'?t able to)\b/i,
  /\b(?:i|we) (?:already|just) (?:told|said|answered|gave|replied|responded)\b/i,
  /\b(?:i|we) (?:told|said|answered) (?:you|u)\b/i,
  /\b(?:as|like) i (?:said|told you|mentioned)\b/i,
  /\b(?:how many times|again\?|same question|stop asking|keep asking|you asked (?:me )?(?:that|this|already))\b/i,
  /\b(?:are you|r u) (?:even )?(?:reading|listening)\b/i,
  /\b(?:forget it|never ?mind|nvm|waste of (?:my )?time|ridiculous|annoying|frustrat\w*)\b/i,
  /\b(?:i'?ll|i will|gonna|going to) (?:find|look for|go with|call|hire) (?:someone|somebody|another|a different)\b/i,
  /\b(?:no other|any other) days? (?:work|works|is good)?\b|\b(?:other|another|any other) days? (?:don'?t|doesn'?t|do not|does not|won'?t|will not|can'?t) work\b|\bonly (?:those|these|that|this) (?:two |2 )?days?\b/i,
  /\b(?:take it or leave it|last chance|final answer)\b/i,
  /\?{2,}|!{2,}/,
  /\b(?:j[aá] (?:te )?(?:disse|falei|respondi)|esquece|deixa pra l[aá]|de novo\?)\b/i,
];

/** Irritação ou ultimato numa mensagem da cliente ('' = não). */
export function frustrationQuote(text: string): string {
  const t = (text || '').replace(/[’]/g, "'");
  for (const rx of FRUSTRATION_PATTERNS) {
    const m = t.match(rx);
    if (m) {
      const start = Math.max(0, (m.index || 0) - 30);
      return t.slice(start, (m.index || 0) + m[0].length + 30).replace(/\s+/g, ' ').trim();
    }
  }
  return '';
}

const SCHEDULE_WORDS =
  /\b(day|days|date|time|times|when|schedule|availability|available|morning|afternoon|monday|tuesday|wednesday|thursday|friday|saturday|sunday|works? (?:best|better)|dia|hor[aá]rio|hora|quando|agenda|disponibilidade|manh[aã]|tarde)\b/i;

function splitSentences(text: string): string[] {
  return (text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** A frase pergunta dia ou horário? */
export function asksDayOrTime(sentence: string): boolean {
  const s = (sentence || '').trim();
  if (!SCHEDULE_WORDS.test(s)) return false;
  if (/\?\s*$/.test(s)) return true;
  return /\b(let me know (?:what|which|when)|tell me (?:what|which|when)|me (?:diga|fala|avisa) (?:qual|quando))\b/i.test(s);
}


const QUESTION_END = /\?\s*$/;

function hasQuestion(text: string): boolean {
  return /\?/.test(text || '');
}

function countAsks(outbound: string[]): number {
  return outbound.filter((m) => splitSentences(m).some(asksDayOrTime)).length;
}

const AFFIRMATIVE =
  /^\s*(?:yes|yeah|yep|yup|sure|ok|okay|k|sounds good|that works|works for me|perfect|great|good|fine|deal|let'?s do (?:it|that)|book it|confirmed?|sim|pode ser|fechado|combinado|beleza)\b/i;

const BEDROOMS = /\b(\d{1,2})\s*(?:-\s*)?(?:bed(?:room)?s?|br|bd|quartos?)\b/i;
const BATHROOMS = /\b(\d{1,2}(?:\.5)?)\s*(?:-\s*)?(?:bath(?:room)?s?|ba|banheiros?)\b/i;
const ADDRESS =
  /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s){0,4}(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|blvd|boulevard|way|pl|place|ter|terrace|cir|circle|hwy|highway|pkwy|parkway|trl|trail|sq|square)\b\.?(?:[^\n]{0,40}?\b\d{5}\b)?/i;

/** "Apt. 1-404", "Unit 3B", "Suite 200": também é endereço (prédio sem rua na mesma mensagem). */
const APARTMENT = /\b(?:apt|apartment|unit|suite|ste)\.?\s*#?\s*[A-Za-z0-9][\w-]{0,8}\b[^\n]{0,60}/i;

/** A proposta mais recente com UM dia e hora (a mais nova primeiro). null = não propusemos ou demos opções. */
function latestProposal(outs: string[]): ChosenSlot | null {
  for (let i = outs.length - 1; i >= 0; i -= 1) {
    const withTime = extractSlots(outs[i]).filter((x) => x.time);
    if (withTime.length === 1) return withTime[0];
    if (withTime.length > 1) return null;
  }
  return null;
}

/** Lê a conversa toda (mensagens dela e nossas, em ordem) e monta o que já sabemos. */
export interface TranscriptLine {
  dir: 'in' | 'out';
  text: string;
}

export function analyzeConversation(
  clientMessages: string[],
  outbound: string[],
  known: { houseLabel?: string; transcript?: TranscriptLine[] } = {}
): ConversationState {
  const msgs = clientMessages.map((m) => (m || '').replace(/[’]/g, "'").trim()).filter(Boolean);
  const outs = outbound.map((m) => (m || '').replace(/[’]/g, "'").trim()).filter(Boolean);
  const byDay = new Map<string, ChosenSlot>();
  let accepted: ChosenSlot | null = null;
  for (const msg of msgs) {
    const found = extractSlots(msg);
    for (const s of found) {
      const prev = byDay.get(s.day);
      byDay.set(s.day, { day: s.day, time: s.time || prev?.time || '' });
    }
    if (found.length === 0) {
      // Hora sozinha ("10am is better") completa o último dia sem hora.
      const times = findTimes(msg);
      const lastOpen = [...byDay.values()].reverse().find((s) => !s.time);
      if (times.length === 1 && lastOpen) lastOpen.time = times[0].value;
    }
  }
  // "Yes" logo depois de nós propormos um dia e hora = ela aceitou essa proposta. Vale a proposta
  // mais recente entre as nossas mensagens desde a última dela (caso Ennio: proposta às 07:48,
  // seguimento do preço às 09:00, "Yes" às 09:07 = aceitou sábado às 9h).
  const lastMsg = msgs[msgs.length - 1] || '';
  const lastOut = outs[outs.length - 1] || '';
  const lines = (known.transcript || []).map((l) => ({ dir: l.dir, text: (l.text || '').replace(/[’]/g, "'").trim() })).filter((l) => l.text);
  const streakBefore = (i: number): string[] => {
    const out: string[] = [];
    let k = i - 1;
    while (k >= 0 && lines[k].dir === 'in') k -= 1; // várias mensagens dela seguidas
    for (; k >= 0 && lines[k].dir === 'out'; k -= 1) out.unshift(lines[k].text);
    return out;
  };
  let acceptedNow = false;
  if (AFFIRMATIVE.test(lastMsg) && extractSlots(lastMsg).length === 0) {
    const lastIn = [...lines].map((l, i) => ({ l, i })).reverse().find((x) => x.l.dir === 'in');
    const candidates = lines.length && lastIn ? streakBefore(lastIn.i) : [lastOut];
    const proposed = latestProposal(candidates.length ? candidates : [lastOut]);
    if (proposed) {
      accepted = proposed;
      acceptedNow = true;
    }
  }
  // Conversa em ordem (quando temos): "Yes" a uma proposta nossa lá atrás também vale.
  if (!accepted && lines.length) {
    for (let i = 1; i < lines.length; i += 1) {
      const l = lines[i];
      if (l.dir !== 'in' || !AFFIRMATIVE.test(l.text) || extractSlots(l.text).length > 0) continue;
      const proposed = latestProposal(streakBefore(i));
      if (proposed) accepted = proposed;
    }
  }
  // O que nós já confirmamos ("Scheduled Friday at 9:30am") também é dia escolhido.
  if (!accepted) {
    for (const o of outs) {
      const m = o.match(/\b(?:scheduled|have you down for)\s+(?:for\s+)?([^.?!]+)/i);
      const conf = m ? extractSlots(m[1]).filter((x) => x.time) : [];
      if (conf[0]) accepted = conf[0];
    }
  }
  // Ela disse só o dia ("Sat is good") e nós tínhamos proposto esse dia com hora: vale a nossa hora.
  for (const slot of byDay.values()) {
    if (slot.time) continue;
    for (let i = outs.length - 1; i >= 0; i -= 1) {
      const same = extractSlots(outs[i]).find((x) => x.day === slot.day && x.time);
      if (same) {
        slot.time = same.time;
        if (same.date) slot.date = same.date;
        break;
      }
    }
  }
  if (accepted) {
    const a: ChosenSlot = accepted;
    const sameDay = byDay.get(a.day);
    if (sameDay && !sameDay.time) byDay.delete(a.day);
  }
  let slots = [...byDay.values()];
  if (accepted) slots = [accepted, ...slots.filter((s) => s.day !== accepted!.day)];
  slots = slots.slice(0, 3);

  const allClient = msgs.join('\n');
  const house = `${known.houseLabel || ''}\n${allClient}`;
  const bedrooms = (house.match(BEDROOMS) || [])[1] || '';
  const bathrooms = (house.match(BATHROOMS) || [])[1] || '';
  const address = (((allClient.match(ADDRESS) || allClient.match(APARTMENT) || [])[0]) || '').trim();

  const quote = frustrationQuote(lastMsg);
  let trailingQuestions = 0;
  for (let i = outs.length - 1; i >= 0 && hasQuestion(outs[i]); i -= 1) trailingQuestions += 1;

  // Progresso: a última mensagem dela trouxe algo que a anterior ainda não tinha.
  const before = msgs.slice(0, -1).join('\n');
  const progressed =
    acceptedNow ||
    extractSlots(lastMsg).some((s) => !extractSlots(before).some((b) => b.day === s.day && b.time === s.time)) ||
    (BEDROOMS.test(lastMsg) && !BEDROOMS.test(before)) ||
    (BATHROOMS.test(lastMsg) && !BATHROOMS.test(before)) ||
    ((ADDRESS.test(lastMsg) || APARTMENT.test(lastMsg)) && !(ADDRESS.test(before) || APARTMENT.test(before))) ||
    (hasQuestion(lastMsg) && !frustrationQuote(lastMsg));

  // Ela acabou de mandar o endereço depois de escolher dia e hora: é a hora de fechar.
  const gaveAddressNow = Boolean(ADDRESS.test(lastMsg) || APARTMENT.test(lastMsg));
  const active =
    acceptedNow ||
    (gaveAddressNow && (byDay.size > 0 || Boolean(accepted))) ||
    extractSlots(lastMsg).length > 0 ||
    findTimes(lastMsg).length > 0 ||
    Boolean(quote) ||
    splitSentences(lastOut).some(asksDayOrTime);

  return {
    slots,
    choiceLabel: slots.map(slotLabel).join(' or '),
    hasDayAndTime: Boolean(slots[0]?.time),
    bedrooms,
    bathrooms,
    address,
    priceSent: outs.some((m) => /\$\s?\d/.test(m)),
    frustrated: Boolean(quote),
    frustrationQuote: quote,
    timesAsked: countAsks(outs),
    trailingQuestions,
    progressed,
    apologized: outs.some((m) => /\b(?:sorry|apologi[sz]e|desculp)/i.test(m)),
    active,
  };
}

/** Compatível com a 1ª versão: (mensagens dela, mensagens nossas). */
export function analyzeScheduling(clientMessages: string[], outbound: string[]): ConversationState {
  return analyzeConversation(clientMessages, outbound);
}

function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9à-ÿ\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

function similar(a: string, b: string, min = 0.6): boolean {
  const A = tokens(a);
  const B = tokens(b);
  if (A.size === 0 || B.size === 0) return false;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter) >= min;
}

/** A frase pergunta algo que já sabemos (quartos, banheiros, endereço, nome)? */
function asksKnownThing(sentence: string, st: ConversationState, firstName: string): boolean {
  if (!QUESTION_END.test(sentence) && !/\b(let me know|send me|tell me)\b/i.test(sentence)) return false;
  if (st.bedrooms && /\b(bed(?:room)?s?|quartos?)\b/i.test(sentence)) return true;
  if (st.bathrooms && /\b(bath(?:room)?s?|banheiros?)\b/i.test(sentence)) return true;
  if (st.address && /\b(address|endere[cç]o|where (?:is|are) (?:the|your) (?:home|house))\b/i.test(sentence)) return true;
  if (firstName && /\b(your name|seu nome)\b/i.test(sentence)) return true;
  return false;
}

/** Tira de um texto as perguntas que já saíram antes e, se `noScheduleQuestion`, toda pergunta de dia/hora. */
export function removeRepeatedQuestions(text: string, outbound: string[], noScheduleQuestion: boolean): string {
  const sentOnes = outbound.flatMap(splitSentences).filter((s) => QUESTION_END.test(s) || asksDayOrTime(s));
  const kept = splitSentences(text).filter((s) => {
    const isQuestion = QUESTION_END.test(s) || asksDayOrTime(s);
    if (!isQuestion) return true;
    if (noScheduleQuestion && asksDayOrTime(s)) return false;
    return !sentOnes.some((prev) => similar(prev, s));
  });
  return kept.join(' ').replace(/\s{2,}/g, ' ').trim();
}

const PRICE_QUESTION = /\b(how much|price|cost|quote|rate|charge|\$|quanto|pre[cç]o|valor)\b/i;
const SOCIAL_PROOF = /\b2,?000\b|\bthousands? of (?:cleanings|homes)\b/i;
const SERVICE_LIST = /\b(?:we (?:also )?(?:offer|do|provide)|includes?|including|our services)\b/i;

/** Regra 6: tira preço, prova social, lista de serviços e frases que já saíram antes. */
export function removeRepeatedContent(text: string, outbound: string[], clientMessage: string): string {
  const prevSentences = outbound.flatMap(splitSentences);
  const prevAll = outbound.join('\n');
  const askedPrice = PRICE_QUESTION.test(clientMessage || '');
  const kept = splitSentences(text).filter((s) => {
    if (/\$\s?\d/.test(s) && /\$\s?\d/.test(prevAll) && !askedPrice) return false;
    if (SOCIAL_PROOF.test(s) && SOCIAL_PROOF.test(prevAll)) return false;
    if (SERVICE_LIST.test(s) && (s.match(/,/g) || []).length >= 2 && prevSentences.some((p) => SERVICE_LIST.test(p))) return false;
    // Saudação curta ("Hi Debbie,") não conta como repetida.
    if (tokens(s).size >= 4 && prevSentences.some((p) => similar(p, s, 0.7))) return false;
    return true;
  });
  return kept.join(' ').replace(/\s{2,}/g, ' ').trim();
}

/** Regra 3: uma pergunta por mensagem (fica a última). */
export function keepOneQuestion(text: string): string {
  const sentences = splitSentences(text);
  let lastQ = -1;
  sentences.forEach((s, i) => {
    if (QUESTION_END.test(s)) lastQ = i;
  });
  return sentences
    .filter((s, i) => !QUESTION_END.test(s) || i === lastQ)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const NOT_A_NAME = new Set([
  'dany', 'dani', 'there', 'again', 'so', 'team', 'friend', 'all', 'everyone', 'and', 'for', 'from', 'yes', 'no', 'ok', 'okay',
  'sure', 'perfect', 'great', 'thanks', 'thank', 'you', 'got', 'it', 'just', 'quick', 'sorry', 'hi', 'hello', 'hey', 'good',
  'morning', 'afternoon', 'evening', 'scheduled', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'the', 'this', 'that', 'we', 'i', 'my', 'our', 'your', 'can', 'could', 'would', 'will', 'please', 'awesome', 'wonderful', 'oi', 'ola', 'olá',
  'obrigado', 'obrigada', 'perfeito', 'connecticut', 'waterbury', 'dear', 'absolutely', 'definitely', 'excellent', 'amazing',
  'noted', 'understood', 'gotcha', 'cool', 'nice', 'done', 'welcome', 'totally', 'exactly', 'right', 'correct', 'certainly',
  'wow', 'oh', 'ah', 'hmm', 'alright', 'agreed', 'booked', 'confirmed', 'tomorrow', 'today', 'soon', 'later', 'cheers', 'regards',
  'best', 'congrats', 'clean', 'pro', 'otimo', 'ótimo', 'claro', 'certo', 'combinado', 'agendado', 'beleza', 'tudo',
]);

/**
 * Regra 4: nome de outra pessoa na mensagem. Devolve o nome errado ('' = tudo certo).
 * Olha o nome logo depois de saudação ("Hi Maddy", "Thanks Maddy,", "Perfect, Maddy.")
 * e no começo ("Maddy, ...").
 */
export function wrongNameIn(text: string, firstName: string): string {
  const own = (firstName || '').trim().toLowerCase();
  const t = text || '';
  const word = /[A-Za-zÀ-ÿ]{2,21}(?=\s*[,.!?]|\s*$)/g;
  const before =
    /(?:^|[.!?]\s+|\b(?:hi|hey|hello|thanks|thank you|ok|okay|perfect|great|sorry|good morning|good afternoon|good evening|oi|ol[aá]|obrigad[oa]|perfeito|dear)\s*,?\s+)$/i;
  let m: RegExpExecArray | null;
  while ((m = word.exec(t))) {
    const name = m[0];
    if (!/^[A-Z]/.test(name)) continue; // nome próprio começa com maiúscula
    const low = name.toLowerCase();
    if (NOT_A_NAME.has(low)) continue;
    if (own && low === own) continue;
    if (!before.test(t.slice(0, m.index))) continue;
    return name;
  }
  return '';
}

/** A mensagem cita algum dia que ela escolheu? */
export function mentionsChoice(text: string, st: ConversationState): boolean {
  const t = (text || '').toLowerCase();
  return st.slots.some((s) => t.includes(s.day.toLowerCase()));
}

const PT_DAY: Record<string, string> = {
  Monday: 'segunda',
  Tuesday: 'terça',
  Wednesday: 'quarta',
  Thursday: 'quinta',
  Friday: 'sexta',
  Saturday: 'sábado',
  Sunday: 'domingo',
};

/**
 * Regra 7: fechamento. Dia e hora aceitos = "Scheduled [dia] at [hora]. Can you send me
 * your address, please?" (se já temos o endereço, diz que a Dany manda a confirmação).
 * Irritada: desculpa uma vez antes.
 */
export function buildChoiceConfirmation(firstName: string, st: ConversationState, isPortuguese: boolean): string {
  const [first, ...rest] = st.slots;
  if (!first) return '';
  const sorry = st.frustrated && !st.apologized;
  if (isPortuguese) {
    const lab = (s: ChosenSlot) => `${PT_DAY[s.day] || s.day}${s.time ? ` às ${s.time}` : ''}`;
    const backup = rest.length ? ` (${rest.map(lab).join(' ou ')} como segunda opção)` : '';
    const open = sorry ? `Desculpe a confusão${firstName ? `, ${firstName}` : ''}.` : `Perfeito${firstName ? `, ${firstName}` : ''}.`;
    const end = st.address ? 'A Dany te manda a confirmação em seguida.' : 'Pode me mandar seu endereço, por favor?';
    return `${open} Agendado para ${lab(first)}${backup}. ${end}`;
  }
  const backup = rest.length ? ` (${rest.map(slotLabel).join(' or ')} as a backup)` : '';
  const open = sorry ? `Sorry for the back and forth${firstName ? `, ${firstName}` : ''}.` : `Perfect${firstName ? `, ${firstName}` : ''}.`;
  const end = st.address ? 'Dany will text you the confirmation shortly.' : 'Can you send me your address, please?';
  return `${open} Scheduled ${slotLabel(first)}${backup}. ${end}`;
}

/** Instruções extras para o prompt do Copiloto (o que já sabemos e o que é proibido). */
export function schedulingPromptBlock(st: ConversationState): string[] {
  const knows: string[] = [];
  if (st.bedrooms) knows.push(`${st.bedrooms} quartos`);
  if (st.bathrooms) knows.push(`${st.bathrooms} banheiros`);
  if (st.priceSent) knows.push('preço já enviado');
  if (st.choiceLabel) knows.push(`dia e horário: ${st.choiceLabel}`);
  if (st.address) knows.push(`endereço: ${st.address}`);
  const lines: string[] = [
    'MEMÓRIA DA CONVERSA (regra dura): leia o histórico inteiro antes de responder. O que já foi respondido NUNCA é perguntado de novo.',
    knows.length ? `JÁ SABEMOS PELA CONVERSA: ${knows.join('; ')}. PROIBIDO perguntar qualquer um desses de novo.` : '',
    'NO MÁXIMO UMA pergunta por mensagem. Não repita preço, lista de serviços nem "2,000 cleanings" que já foram enviados: cada informação uma vez só.',
    'Use SOMENTE o nome desta cliente. Nome de qualquer outra pessoa é erro grave.',
  ];
  if (st.choiceLabel && st.active && st.hasDayAndTime) {
    lines.push(
      `A CLIENTE JÁ ESCOLHEU: ${st.choiceLabel}. PROIBIDO perguntar dia, horário ou preferência de novo (nunca "What day and time do you prefer"). Confirme assim: "Scheduled ${slotLabel(st.slots[0])}. ${st.address ? 'Dany will text you the confirmation shortly.' : 'Can you send me your address, please?'}"`
    );
  } else if (st.choiceLabel) {
    lines.push(`A cliente já disse o dia (${st.choiceLabel}). PROIBIDO perguntar o dia de novo.`);
  }
  if (st.frustrated) {
    lines.push(
      `A CLIENTE ESTÁ IRRITADA OU DEU ULTIMATO ("${st.frustrationQuote}"). Pare de perguntar${st.apologized ? '' : ', peça desculpa UMA vez'}, confirme o que ela escolheu. Mensagem curta, sem argumento de venda.`
    );
  }
  if (st.timesAsked >= 1 && !st.choiceLabel) {
    lines.push('Já perguntamos dia e horário antes: não repita a mesma pergunta.');
  }
  return lines.filter(Boolean);
}

export interface GuardResult {
  en: string;
  pt: string;
  /** Mandar para a Dany em vez de responder sozinho. */
  needsDany: boolean;
  danyReasonPt: string;
  /** Aviso urgente para a Dany (a resposta sai, mas ela precisa fechar a agenda agora). */
  urgentPt: string;
}

function toDany(reason: string): GuardResult {
  return { en: '', pt: '', needsDany: true, danyReasonPt: reason, urgentPt: '' };
}

/**
 * Última trava antes de sair: aplica as 7 regras na resposta pronta (EN e PT).
 * `clientMessage` = o que ela acabou de escrever (para saber se pediu preço).
 */
export function applySchedulingGuard(
  replyEn: string,
  replyPt: string,
  st: ConversationState,
  outbound: string[],
  firstName: string,
  clientMessage = ''
): GuardResult {
  const first = (firstName || '').trim().split(/\s+/)[0] || '';

  // Regra 4: nome de outra pessoa = bloqueia antes de qualquer coisa.
  const wrong = wrongNameIn(replyEn, first);
  if (wrong) {
    return toDany(`nome errado na mensagem ("${wrong}"${first ? `, a cliente é ${first}` : ''}): envio bloqueado`);
  }

  // Regras 2, 5 e 7: dia e hora escolhidos (ou aceitos) = confirma e pede o endereço.
  if (st.choiceLabel && st.active && st.hasDayAndTime) {
    // Já confirmamos esse horário antes: não repete a confirmação, a conversa é da Dany.
    const label = slotLabel(st.slots[0]).toLowerCase();
    if (outbound.some((m) => /\bscheduled\b|\bhave you down\b/i.test(m) && m.toLowerCase().includes(label))) {
      return toDany(`agenda já confirmada (${st.choiceLabel}${st.address ? `, endereço: ${st.address}` : ''}): a Dany assume a conversa, o robô não pergunta mais nada`);
    }
    const en = buildChoiceConfirmation(first, st, false);
    const pt = buildChoiceConfirmation(first, st, true);
    const urgentPt = `${first || 'A cliente'} ${st.frustrated ? 'está impaciente e ' : ''}escolheu ${st.choiceLabel}${
      st.frustrated ? ` ("${st.frustrationQuote}")` : ''
    }. A resposta confirmou${st.address ? '' : ' e pediu o endereço'}: assuma a conversa e feche a agenda agora.`;
    return { en, pt, needsDany: false, danyReasonPt: '', urgentPt };
  }

  // Regra 5 sem dia escolhido: para de perguntar e chama a Dany.
  if (st.frustrated) {
    return toDany(`cliente irritada ou deu ultimato ("${st.frustrationQuote}"): responda você agora`);
  }

  // Regras 1 e 6: tira o que repete (pergunta já feita, coisa que já sabemos, preço, "2,000"...).
  // Também trava se a própria resposta já cita dia e hora ("Friday at 9:30 is noted... Is that still the day you prefer?").
  const lockDay = Boolean(st.choiceLabel) || extractSlots(replyEn).some((x) => x.time);
  let en = removeRepeatedQuestions(replyEn, outbound, lockDay);
  en = splitSentences(en).filter((s) => !asksKnownThing(s, st, first)).join(' ');
  en = removeRepeatedContent(en, outbound, clientMessage);
  // Regra 3: uma pergunta por mensagem.
  en = keepOneQuestion(en);

  if (!en && replyEn.trim()) return toDany('a resposta só repetia o que já foi dito ou perguntado');
  // Regra 3: 2 mensagens seguidas perguntando sem avançar = chama a Dany.
  if (hasQuestion(en) && st.trailingQuestions >= 2 && !st.progressed) {
    return toDany('2 perguntas seguidas sem a conversa avançar: responda você');
  }

  let pt = removeRepeatedQuestions(replyPt, [], lockDay);
  pt = keepOneQuestion(pt);
  // Se o inglês mudou muito, o português (só para a Dany ler) segue a mesma ideia.
  if (en !== replyEn.trim() && !pt) pt = replyPt;
  return { en, pt, needsDany: false, danyReasonPt: '', urgentPt: '' };
}

/** Nome da cliente pelo nosso cumprimento ("Hi Ennio, this is Dany..."), para conversa sem ficha. */
export function firstNameFromGreeting(outbound: string[]): string {
  for (const o of outbound) {
    const m = (o || '').match(/^\s*(?:[Hh]i|[Hh]ello|[Hh]ey|[Gg]ood (?:morning|afternoon|evening)|[Oo]l[aá]|[Oo]i)[,!\s]+([A-Z][a-zà-ú'-]{1,20})\b/);
    if (m && !NOT_A_NAME.has(m[1].toLowerCase())) return m[1];
  }
  return '';
}
