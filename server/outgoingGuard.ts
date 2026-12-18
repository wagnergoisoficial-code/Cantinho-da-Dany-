// Última trava de TODA mensagem que o robô manda à cliente (caso Ennio, 2026-12-16).
//
// 1. Brinde é o FORNO por dentro na primeira limpeza regular. Nunca geladeira: se a IA (ou
//    uma configuração antiga) escrever geladeira como presente, vira forno.
// 2. Nada de número inventado ("over 2,000 cleanings", "500 happy clients"): a frase sai.
//
// Puro (sem Node): servidor e testes usam o mesmo código.

const GIFT_WORDS = /\b(gift|free|on us|complimentary|bonus|no (?:extra )?charge|presente|brinde|gr[aá]tis|de gra[cç]a|cortesia)\b/i;

const FRIDGE_EN = /\b(?:the\s+)?(?:inside\s+(?:of\s+)?)?(?:your\s+|the\s+)?(?:fridge|refrigerator)(?:\s+inside)?\b/gi;
const FRIDGE_PT = /\b(?:a\s+)?(?:limpeza\s+(?:d[ae]\s+)?)?(?:geladeira|refrigerador)(?:\s+por\s+dentro)?\b/gi;
const FIRST_VISIT_EN = /\bon (?:the|your) first (?:visit|cleaning)\b/gi;

/** Número de "prova" que ninguém confirmou: "over 2,000 cleanings", "500+ happy clients", "milhares de casas". */
const NOUNS =
  '(?:cleanings?|cleans|homes|houses|clients?|customers?|families|reviews?|jobs|visits|limpezas?|casas|clientes|fam[ií]lias|avalia[cç](?:[oõ]es|ao|ão))';
const INVENTED_NUMBER = new RegExp(
  [
    // número (não preço) seguido do substantivo em até 3 palavras
    `(?<![$\\d.,])\\b\\d{1,3}(?:[.,]\\d{3})+\\+?\\s+(?:[a-zà-ú'’-]+\\s+){0,3}${NOUNS}\\b`,
    `(?<![$\\d.,])\\b\\d{3,}\\+?\\s+(?:[a-zà-ú'’-]+\\s+){0,3}${NOUNS}\\b`,
    `\\b(?:hundreds|thousands)\\s+of\\s+(?:[a-zà-ú'’-]+\\s+){0,2}${NOUNS}\\b`,
    `\\b(?:centenas|milhares)\\s+de\\s+(?:[a-zà-ú'’-]+\\s+){0,2}${NOUNS}\\b`,
  ].join('|'),
  'i'
);

function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=\S)/);
}

export function hasInventedNumber(sentence: string): boolean {
  return INVENTED_NUMBER.test(sentence || '');
}

export function mentionsFridgeGift(text: string): boolean {
  return splitSentences(text || '').some((s) => GIFT_WORDS.test(s) && /\b(fridge|refrigerator|geladeira|refrigerador)\b/i.test(s));
}

function fixSentence(s: string): string {
  if (!GIFT_WORDS.test(s)) return s;
  if (!/\b(fridge|refrigerator|geladeira|refrigerador)\b/i.test(s)) return s;
  return s
    .replace(FRIDGE_EN, 'the inside of your oven')
    .replace(FRIDGE_PT, 'o forno por dentro')
    .replace(FIRST_VISIT_EN, 'on your first regular cleaning')
    .replace(/\bna primeira (?:visita|limpeza)(?! regular)\b/gi, 'na primeira limpeza regular');
}

/** Aplica as duas regras, linha por linha (mantém as quebras de linha da mensagem). */
/**
 * Treinamento da Lorena (16/12): nunca oferecer ligação ou videochamada em inglês.
 * Frase que oferece ligar ("I can give you a call", "hop on a quick call",
 * "video call", "FaceTime") sai da mensagem. "Text me" continua.
 */
const CALL_OFFER = /\b(?:video ?call|facetime|zoom call|(?:give you|hop on|jump on|set up|schedule|have) a (?:quick |short )?(?:phone )?call|(?:I|we)(?: can| could| will|'ll|’ll) call you|call you (?:back|today|tomorrow|now|later)|quick call|phone call)\b/i;

export function offersCall(sentence: string): boolean {
  return CALL_OFFER.test(sentence);
}

/**
 * Wagner (18/12): não falar de equipe treinada, de levar produtos/equipamentos nem de
 * quantas casas a Dany já limpou. A frase sai (a resposta curta "we bring everything" fica).
 */
const TEAM_CLAIM =
  /\b(?:trained by (?:me|dany|her|us)|treinad[ao]s? (?:por mim|pela dany|por ela)|(?:brings?|bringing|will bring|leva|levamos|traz|trazemos)\s+(?:all\s+|todos os\s+|the\s+|our own\s+|their own\s+|os\s+)?(?:(?:cleaning\s+)?supplies|equipment|produtos|equipamentos))/i;
const CLEANED_COUNT =
  /\b(?:cleaned|limpou|limpamos|j[aá] limpou)\b[^.!?]*\b(?:\d{3,}|\d{1,3}(?:[.,]\d{3})+|(?:one|two|three|four|five|ten|hundreds|thousands)\s+(?:thousand|of))\b|\b(?:one|two|three|four|five|ten)\s+thousand\s+(?:[a-z'’-]+\s+){0,2}(?:homes|houses|cleanings|clients)\b/i;

export function hasTeamOrCountClaim(sentence: string): boolean {
  return TEAM_CLAIM.test(sentence || '') || CLEANED_COUNT.test(sentence || '');
}

export function cleanOutgoingText(text: string): string {
  if (!text) return text;
  return text
    .split('\n')
    .map((line) =>
      splitSentences(line)
        .filter((s) => !hasInventedNumber(s) && !offersCall(s) && !hasTeamOrCountClaim(s))
        .map(fixSentence)
        .join(' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trimEnd()
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
