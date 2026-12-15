// Trava de agendamento da conversa (regras puras, sem rede): nunca repetir pergunta.
//
// Caso real (Debbie, 2026-12-15): ela respondeu "quinta às 10", depois "sexta às 10",
// disse que outro dia não serve, e o agente perguntou 5 vezes
// "What day and time do you prefer so I can confirm availability?".
// Causa: a trava de agenda colava essa pergunta no fim de TODA resposta.
//
// Regras deste arquivo:
// 1. Se a cliente já disse dia e hora, ninguém pergunta de novo: a resposta confirma.
// 2. Nenhuma pergunta que já saiu numa mensagem nossa sai de novo.
// 3. Irritação ou ultimato: para de enrolar; confirma (se ela já escolheu) ou chama a Dany.
//
// Sem "parameter properties", enum ou namespace (o servidor roda com `node server.ts`).

export interface ChosenSlot {
  day: string; // "Thursday" ou "12/18"
  time: string; // "10am" ou '' (não disse)
}

export interface SchedulingContext {
  /** O que ela escolheu, na ordem em que disse (sem dias que ela recusou). */
  slots: ChosenSlot[];
  /** "Thursday at 10am or Friday at 10am" ('' se ela não escolheu dia). */
  choiceLabel: string;
  /** Ela deu dia E hora (pelo menos um dia com hora). */
  hasDayAndTime: boolean;
  /** Irritação ou ultimato na última mensagem dela. */
  frustrated: boolean;
  /** Trecho que mostrou a irritação (para a Dany ler). */
  frustrationQuote: string;
  /** Quantas mensagens nossas já perguntaram dia ou horário. */
  timesAsked: number;
  /**
   * A conversa está no assunto agenda agora: a última dela fala de dia/hora,
   * ela está irritada, ou a nossa última mensagem perguntou dia/hora.
   * (Se ela marcou semana passada e agora pergunta outra coisa, não força confirmação.)
   */
  active: boolean;
}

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
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tues|thurs|thur|thu|weds|fri|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|(?:mon|tue|wed|sat|sun)(?=\.|\s+(?:at\s+)?\d))\b\.?/gi;

const DATE_TOKEN = /\b(\d{1,2})\/(\d{1,2})\b(?!\/\d)|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi;

const TIME_TOKEN =
  /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?|h\b)|\b(?:at|around|by|@|after|before|às|as)\s*(\d{1,2})(?::(\d{2}))?\b(?!\s*(?:\/|bed|bath|br|ba|sq|min|hour|hr|dollar|\$|%|day|week))|\b(noon|midday|meio[- ]dia)\b|\b(morning|afternoon|manh[aã]|tarde)\b/gi;

const NEGATED_DAY_AFTER =
  /^\s*(?:(?:at|around)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*)?(?:is|isn'?t|does(?:n'?t| not)|won'?t|can'?t|will not|is not|wouldn'?t)\s*(?:work|good|ok|okay|possible)?(?:\s+for me)?\s*(?:,|\.|$)|^\s*(?:is|are)\s+(?:no good|bad|busy|out)|^\s*(?:n[aã]o\s+(?:d[aá]|posso|serve))/i;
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
    out.push({ index: m.index, value: day });
  }
  DATE_TOKEN.lastIndex = 0;
  while ((m = DATE_TOKEN.exec(text))) {
    if (m[1] && m[2]) {
      const mo = Number(m[1]);
      const d = Number(m[2]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) out.push({ index: m.index, value: `${mo}/${d}` });
    } else if (m[3] && m[4]) {
      const mon = m[3].charAt(0).toUpperCase() + m[3].slice(1, 3).toLowerCase();
      out.push({ index: m.index, value: `${mon} ${Number(m[4])}` });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

function findTimes(text: string): Found[] {
  const out: Found[] = [];
  TIME_TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TIME_TOKEN.exec(text))) {
    let value = '';
    if (m[1]) value = normalizeTime(m[1], m[2], m[3]);
    else if (m[4]) value = normalizeTime(m[4], m[5], undefined);
    else if (m[6]) value = '12pm';
    else if (m[7]) value = /^(?:morning|manh)/i.test(m[7]) ? 'in the morning' : 'in the afternoon';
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
    return { day: d.value, time: (after || before)?.value || '' };
  });
  // "Thursday or Friday at 10": a única hora vale para todos os dias sem hora.
  const distinctTimes = [...new Set(times.map((t) => t.value))];
  if (distinctTimes.length === 1) for (const s of slots) if (!s.time) s.time = distinctTimes[0];
  return slots;
}

function slotLabel(s: ChosenSlot): string {
  if (!s.time) return s.day;
  return s.time.startsWith('in the') ? `${s.day} ${s.time}` : `${s.day} at ${s.time}`;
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

function countAsks(outbound: string[]): number {
  return outbound.filter((m) => splitSentences(m).some(asksDayOrTime)).length;
}

/**
 * Lê a conversa: o que ela escolheu, se está irritada e quantas vezes já perguntamos.
 * clientMessages e outbound em ordem cronológica.
 */
export function analyzeScheduling(clientMessages: string[], outbound: string[]): SchedulingContext {
  const byDay = new Map<string, ChosenSlot>();
  const msgs = clientMessages.map((m) => (m || '').trim()).filter(Boolean);
  for (const msg of msgs) {
    for (const s of extractSlots(msg)) {
      const prev = byDay.get(s.day);
      byDay.set(s.day, { day: s.day, time: s.time || prev?.time || '' });
    }
    // Hora sozinha ("10am is better") completa o último dia sem hora.
    if (extractSlots(msg).length === 0) {
      const times = findTimes(msg.replace(/[’]/g, "'"));
      const lastOpen = [...byDay.values()].reverse().find((s) => !s.time);
      if (times.length === 1 && lastOpen) lastOpen.time = times[0].value;
    }
  }
  const slots = [...byDay.values()].slice(0, 3);
  const last = msgs[msgs.length - 1] || '';
  const quote = frustrationQuote(last);
  const lastOut = outbound[outbound.length - 1] || '';
  const active =
    extractSlots(last).length > 0 || findTimes(last).length > 0 || Boolean(quote) || splitSentences(lastOut).some(asksDayOrTime);
  return {
    slots,
    choiceLabel: slots.map(slotLabel).join(' or '),
    hasDayAndTime: slots.some((s) => Boolean(s.time)),
    frustrated: Boolean(quote),
    frustrationQuote: quote,
    timesAsked: countAsks(outbound),
    active,
  };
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

function similar(a: string, b: string): boolean {
  const A = tokens(a);
  const B = tokens(b);
  if (A.size === 0 || B.size === 0) return false;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter) >= 0.6;
}

/** Tira de um texto as perguntas que já saíram antes e, se `noScheduleQuestion`, toda pergunta de dia/hora. */
export function removeRepeatedQuestions(text: string, outbound: string[], noScheduleQuestion: boolean): string {
  const sentOnes = outbound.flatMap(splitSentences).filter((s) => /\?\s*$/.test(s) || asksDayOrTime(s));
  const kept = splitSentences(text).filter((s) => {
    const isQuestion = /\?\s*$/.test(s) || asksDayOrTime(s);
    if (!isQuestion) return true;
    if (noScheduleQuestion && asksDayOrTime(s)) return false;
    return !sentOnes.some((prev) => similar(prev, s));
  });
  return kept.join(' ').replace(/\s{2,}/g, ' ').trim();
}

/** A mensagem cita algum dia que ela escolheu? */
export function mentionsChoice(text: string, ctx: SchedulingContext): boolean {
  const t = (text || '').toLowerCase();
  return ctx.slots.some((s) => t.includes(s.day.toLowerCase()));
}

/** Confirmação direta, sem pergunta. A Dany recebe aviso urgente para fechar a agenda. */
export function buildChoiceConfirmation(firstName: string, ctx: SchedulingContext, isPortuguese: boolean): string {
  const [first, ...rest] = ctx.slots;
  if (!first) return '';
  if (isPortuguese) {
    const ptDay: Record<string, string> = {
      Monday: 'segunda',
      Tuesday: 'terça',
      Wednesday: 'quarta',
      Thursday: 'quinta',
      Friday: 'sexta',
      Saturday: 'sábado',
      Sunday: 'domingo',
    };
    const lab = (s: ChosenSlot) => `${ptDay[s.day] || s.day}${s.time ? ` (${s.time})` : ''}`;
    const backup = rest.length ? `, e ${rest.map(lab).join(' ou ')} como segunda opção` : '';
    return `Perfeito${firstName ? `, ${firstName}` : ''}. Já anotei você para ${lab(first)}${backup}. A Dany te manda a confirmação em seguida.`;
  }
  const backup = rest.length ? `, with ${rest.map(slotLabel).join(' or ')} as a backup` : '';
  return `Perfect${firstName ? `, ${firstName}` : ''}. I have you down for ${slotLabel(first)}${backup}. Dany will text you the confirmation shortly.`;
}

/** Instruções extras para o prompt do Copiloto. */
export function schedulingPromptBlock(ctx: SchedulingContext): string[] {
  const lines: string[] = [
    'REGRA DURA DE CONVERSA: NUNCA repita uma pergunta que já está nas mensagens enviadas ou que a cliente já respondeu no histórico. Releia o histórico antes de perguntar qualquer coisa.',
  ];
  if (ctx.choiceLabel && !ctx.active) {
    lines.push(`A cliente já escolheu dia e horário antes (${ctx.choiceLabel}). PROIBIDO perguntar dia ou horário de novo.`);
  }
  if (ctx.choiceLabel && ctx.active) {
    lines.push(
      `DIA E HORÁRIO JÁ ESCOLHIDOS PELA CLIENTE: ${ctx.choiceLabel}. Ela JÁ RESPONDEU. PROIBIDO perguntar dia, horário ou preferência de novo e PROIBIDO a frase "What day and time do you prefer". A regra c) NÃO vale aqui: confirme direto o que ela escolheu ("I have you down for ...") e diga que a Dany manda a confirmação em seguida. Sem pergunta no final. No máximo 2 frases. Não oferecer outros dias.`
    );
  }
  if (ctx.frustrated) {
    lines.push(
      `A CLIENTE ESTÁ IRRITADA OU DEU ULTIMATO ("${ctx.frustrationQuote}"). Pare de enrolar: sem argumento de venda, sem pergunta repetida, mensagem curta.`
    );
  }
  if (ctx.timesAsked >= 1 && !ctx.choiceLabel) {
    lines.push('Já perguntamos dia e horário antes: não repita a mesma pergunta. Se ela não falou de dia, responda o que ela perguntou e no máximo convide de outro jeito, uma vez.');
  }
  return lines;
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

/**
 * Última trava antes de sair: aplica as 3 regras na resposta pronta (EN e PT).
 */
export function applySchedulingGuard(
  replyEn: string,
  replyPt: string,
  ctx: SchedulingContext,
  outbound: string[],
  firstName: string
): GuardResult {
  const locked = Boolean(ctx.choiceLabel);
  let en = removeRepeatedQuestions(replyEn, outbound, locked);
  let pt = removeRepeatedQuestions(replyPt, [], locked);
  let urgentPt = '';

  if (locked && ctx.active) {
    // Confirma direto: se a resposta não cita o dia dela, troca pela confirmação.
    if (!en || !mentionsChoice(en, ctx) || /\?/.test(en)) {
      en = buildChoiceConfirmation(firstName, ctx, false);
      pt = buildChoiceConfirmation(firstName, ctx, true);
    }
    urgentPt = `${firstName || 'A cliente'} escolheu ${ctx.choiceLabel}${
      ctx.frustrated ? ` e está impaciente ("${ctx.frustrationQuote}")` : ''
    }. Confirme a agenda com ela agora.`;
    return { en, pt, needsDany: false, danyReasonPt: '', urgentPt };
  }

  if (ctx.frustrated && !locked) {
    return {
      en: '',
      pt: '',
      needsDany: true,
      danyReasonPt: `cliente irritada ou deu ultimato ("${ctx.frustrationQuote}"): responda você agora`,
      urgentPt: '',
    };
  }

  if (!en && replyEn.trim()) {
    // Só sobrou pergunta repetida: melhor a Dany responder do que perguntar de novo.
    return { en: '', pt: '', needsDany: true, danyReasonPt: 'a resposta só repetia uma pergunta já feita', urgentPt: '' };
  }
  if (!pt) pt = replyPt;
  return { en, pt, needsDany: false, danyReasonPt: '', urgentPt };
}
