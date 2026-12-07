import { ZIP_COORDS_RAW } from '../data/zipCoordinates';

/**
 * Leads do formulário instantâneo do Facebook (Lead Ads).
 * Os leads ficam na Meta (fonte da verdade); o servidor busca e o aparelho só
 * guarda o que já foi aberto ou dispensado.
 */

export interface FacebookLeadAnswer {
  key: string;
  question: string;
  answer: string;
}

export interface FacebookLead {
  id: string;
  createdAt: string;
  formId: string;
  formName: string;
  adName: string;
  campaignName: string;
  isOrganic: boolean;
  name: string;
  phone: string;
  email: string;
  city: string;
  zip: string;
  street: string;
  state: string;
  answers: FacebookLeadAnswer[];
  /** Caixa de consentimento para SMS no formulário (servidor antigo não manda). */
  consent?: { asked: boolean; accepted: boolean | null };
  /** De onde veio: Facebook (padrão) ou o site danycleanpro.com. */
  origin?: 'facebook' | 'site';
  /** Nome curto da origem para o cartão (ex.: "Ligação", "SMS"). */
  originLabel?: string;
}

export type FacebookLeadMark = 'aberto' | 'dispensado' | 'enviado';

const MARKS_KEY = 'dcp_facebook_leads_marks_v1';
const MAX_MARKS = 500;

export function loadLeadMarks(): Record<string, { mark: FacebookLeadMark; at: string }> {
  try {
    const raw = localStorage.getItem(MARKS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, { mark: FacebookLeadMark; at: string }>) : {};
  } catch {
    return {};
  }
}

export function saveLeadMarks(marks: Record<string, { mark: FacebookLeadMark; at: string }>): void {
  try {
    const entries = Object.entries(marks)
      .sort((a, b) => b[1].at.localeCompare(a[1].at))
      .slice(0, MAX_MARKS);
    localStorage.setItem(MARKS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // aparelho sem espaço: segue sem guardar
  }
}

// Perguntas que o leitor local entende bem no formato "Pergunta: resposta".
// Pergunta aberta ("Anything I should know... bedrooms, bathrooms, pets") vai
// como linha solta, senão as palavras do exemplo viram quartos/banheiros.
const SIMPLE_QUESTION_RES: RegExp[] = [
  /\bhow\s+often\b|\bfrequen/i,
  /\bwhen\b/i,
  /\bzip\b|\bpostal\b/i,
  /\bcity\b|\btown\b/i,
  /\bdeep\s*clean|\bmove[-\s]*(in|out)\b|\btype\s+of\s+(cleaning|service)\b/i,
];

function isSimpleQuestion(question: string): boolean {
  const q = question.toLowerCase();
  const mentionsBed = /\bbedroom|\bbeds?\b|\bquarto/.test(q);
  const mentionsBath = /\bbathroom|\bbaths?\b|\bbanheiro/.test(q);
  if (mentionsBed !== mentionsBath) return true; // "How many bedrooms?" sozinho
  if (mentionsBed && mentionsBath) return false; // pergunta aberta com exemplos
  return SIMPLE_QUESTION_RES.some((re) => re.test(q));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// Links (ex.: facebook.com/... de conversas no Messenger) não ajudam o orçamento.
const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[\w.-]+\.(?:com|net|org)\/\S*/gi;

export function stripLinks(text: string): string {
  return oneLine(text.replace(URL_RE, ' ')).replace(/^[\s·,;|-]+|[\s·,;|-]+$/g, '');
}

let zipCityCache: Map<string, string> | null = null;

/** Cidade pelo ZIP usando a tabela completa de CT/NY (o formulário só pede ZIP). */
export function cityFromZip(zipRaw: string): string {
  const zip = (zipRaw || '').replace(/\D/g, '').slice(0, 5);
  if (zip.length < 5) return '';
  if (!zipCityCache) {
    zipCityCache = new Map();
    for (const line of ZIP_COORDS_RAW.split('\n')) {
      const parts = line.trim().split('|');
      if (parts.length >= 4 && parts[0]) zipCityCache.set(parts[0], parts[3]);
    }
  }
  return zipCityCache.get(zip) || '';
}

/** Monta o texto no formato que o leitor de lead da calculadora já entende. */
export function buildLeadTextForParser(lead: FacebookLead): string {
  const lines: string[] = [];
  if (lead.name) lines.push(`Full name: ${oneLine(lead.name)}`);
  if (lead.phone) lines.push(`Phone: ${oneLine(lead.phone)}`);
  if (lead.email) lines.push(`Email: ${oneLine(lead.email)}`);
  const city = oneLine(lead.city) || cityFromZip(lead.zip);
  if (city) lines.push(`City: ${city}`);
  if (lead.zip) lines.push(`ZIP code: ${oneLine(lead.zip)}`);
  for (const { question, answer } of lead.answers) {
    const a = stripLinks(answer);
    if (!a) continue;
    if (isSimpleQuestion(question)) {
      lines.push(`${oneLine(question).replace(/:/g, ' ')}: ${a}`);
    } else {
      // Linha solta: sem ":" para não virar pergunta/resposta.
      lines.push(a.replace(/:/g, ' -'));
    }
  }
  return lines.join('\n');
}

/** Código do anúncio para o campo "Código do anúncio" (ex.: "AD-05A"). */
export function extractAdCode(adName: string): string {
  const first = (adName || '').split('|')[0].trim();
  return first.length <= 24 ? first : first.slice(0, 24);
}

/** Endereço completo para o mapa/agenda quando o formulário pede rua. */
export function buildStreetAddress(lead: FacebookLead): string {
  return oneLine(lead.street || '');
}

export function formatLeadAge(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'há 1 dia' : `há ${d} dias`;
}
