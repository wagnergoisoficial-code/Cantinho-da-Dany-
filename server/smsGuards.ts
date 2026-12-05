// Travas de envio de SMS (conferidas no servidor antes de chamar o Twilio).
//
// 1. Horário: Connecticut só permite mensagem de venda das 9h às 20h no horário
//    da cliente (lei estadual de 2023); a regra federal é 8h–21h. Usamos a mais
//    rígida, no fuso de Nova York (CT e NY).
// 2. Pedido de saída escrito de outro jeito ("stop texting me", "pare", "não
//    quero mais"): o Twilio só entende palavras exatas como STOP, então o app
//    bloqueia também essas frases.
// 3. Duplicado: antes de mandar a primeira mensagem para um lead, confere no
//    próprio Twilio se já saiu mensagem para aquele número (outro aparelho,
//    clique duplo, servidor reiniciado).
//
// Sem "parameter properties", enum ou namespace: o servidor publicado roda com
// `node server.ts` (só remove tipos).

export const SMS_TIME_ZONE = 'America/New_York';
export const SMS_WINDOW_START_HOUR = 9;
export const SMS_WINDOW_END_HOUR = 20;

export interface SmsWindowCheck {
  allowed: boolean;
  /** "19:42" no horário da cliente. */
  localTime: string;
  /** Mensagem em português para a tela quando bloqueado. */
  reasonPt: string;
}

function localHourMinute(now: Date, timeZone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return { hour, minute };
}

export function checkSmsWindow(now: Date = new Date()): SmsWindowCheck {
  const { hour, minute } = localHourMinute(now, SMS_TIME_ZONE);
  const localTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const allowed = hour >= SMS_WINDOW_START_HOUR && hour < SMS_WINDOW_END_HOUR;
  return {
    allowed,
    localTime,
    reasonPt: allowed
      ? ''
      : `Agora são ${localTime} em Connecticut. SMS para cliente só das ${SMS_WINDOW_START_HOUR}h às ${SMS_WINDOW_END_HOUR}h (lei de CT). Envie a partir das ${SMS_WINDOW_START_HOUR}h.`,
  };
}

// Frases de "não me mande mais" que não são a palavra exata STOP.
const SOFT_OPT_OUT_RE = new RegExp(
  [
    String.raw`\bstop\s+(texting|messaging|sending|contacting)\b`,
    String.raw`\b(do\s*n['’]?t|do\s+not|please\s+don['’]?t)\s+(text|message|contact)\s+me\b`,
    String.raw`\bremove\s+me\b`,
    String.raw`\btake\s+me\s+off\b`,
    String.raw`\bunsubscribe\s+me\b`,
    String.raw`\bno\s+more\s+(texts|messages)\b`,
    String.raw`\bleave\s+me\s+alone\b`,
    String.raw`^\s*pare\s*[.!]*\s*$`,
    String.raw`\bpar[ae]\s+de\s+(me\s+)?(mandar|enviar)\b`,
    String.raw`\bn[ãa]o\s+(quero|desejo)\s+(mais|receber)\b`,
    String.raw`\bme\s+(tire|remova)\b`,
    String.raw`\bdeja\s+de\s+(escribir|enviar)\b`,
    String.raw`\bno\s+me\s+(escribas|env[ií]es)\b`,
  ].join('|'),
  'i'
);

/** true quando a cliente pediu para parar com outras palavras. */
export function isSoftOptOut(body: string): boolean {
  return SOFT_OPT_OUT_RE.test(body || '');
}

export interface OutboundLike {
  body: string;
  at: string;
  direction: 'in' | 'out';
  status?: string;
}

const FAILED_STATUSES = new Set(['failed', 'undelivered', 'canceled']);

function normalizeBody(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface DuplicateCheck {
  blocked: boolean;
  reasonPt: string;
  lastSentAt: string | null;
}

/**
 * - firstContact: bloqueia se já saiu qualquer mensagem (não falhada) para o número.
 * - sempre: bloqueia o mesmo texto enviado nas últimas 24h.
 */
export function checkDuplicateSend(params: {
  messages: OutboundLike[];
  body: string;
  firstContact: boolean;
  now?: Date;
}): DuplicateCheck {
  const now = (params.now || new Date()).getTime();
  const sent = params.messages
    .filter((m) => m.direction === 'out' && !FAILED_STATUSES.has(String(m.status || '').toLowerCase()))
    .sort((a, b) => b.at.localeCompare(a.at));
  const last = sent[0] || null;
  if (params.firstContact && last) {
    return {
      blocked: true,
      lastSentAt: last.at,
      reasonPt:
        'Este lead já recebeu mensagem pelo número da empresa (talvez de outro aparelho). Abra a conversa em Conversas SMS em vez de mandar a primeira mensagem de novo.',
    };
  }
  const target = normalizeBody(params.body);
  const same = sent.find(
    (m) => normalizeBody(m.body) === target && now - Date.parse(m.at) < 24 * 3_600_000
  );
  if (same) {
    return {
      blocked: true,
      lastSentAt: same.at,
      reasonPt: 'Esta mesma mensagem já foi enviada para este número nas últimas 24 horas.',
    };
  }
  return { blocked: false, reasonPt: '', lastSentAt: last ? last.at : null };
}

/** Primeira mensagem precisa dizer quem envia e ter o "Reply STOP" (regras da Twilio/CTIA). */
export function checkFirstMessageIdentity(body: string): string | null {
  if (!/dany\s*clean\s*pro/i.test(body)) {
    return 'A primeira mensagem precisa dizer que é da Dany Clean Pro.';
  }
  if (!/reply\s+stop/i.test(body)) {
    return 'A primeira mensagem precisa terminar com "Reply STOP to opt out."';
  }
  return null;
}
