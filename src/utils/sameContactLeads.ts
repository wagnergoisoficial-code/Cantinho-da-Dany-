// Caso Daniel (18/12): a mesma pessoa mandou o formulário do site (4 quartos / 1.5
// banheiros) e o do anúncio pelo Messenger (sem tamanho). Só uma 1ª mensagem sai por
// número, e saiu a do Messenger, SEM preço, perguntando o tamanho que ela já tinha dado.
// Aqui os leads do mesmo telefone/e-mail juntam as respostas que faltam (quartos,
// banheiros, quando precisa, frequência) e o lead com o tamanho da casa vem primeiro.
// Puro, sem rede. Usado no app e no servidor.

export interface AnswerLike {
  key: string;
  question: string;
  answer: string;
}

export interface LeadLike {
  id: string;
  phone: string;
  email: string;
  answers: AnswerLike[];
}

const TOPICS: RegExp[] = [
  /bedroom|\bbeds?\b|quarto/i,
  /bathroom|\bbaths?\b|banheiro/i,
  /when\b|preferred\s+date|data/i,
  /how\s+often|frequen/i,
];

function contactKeys(l: LeadLike): string[] {
  const keys: string[] = [];
  const digits = (l.phone || '').replace(/\D/g, '').slice(-10);
  if (digits.length === 10) keys.push(`p:${digits}`);
  const email = (l.email || '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email)) keys.push(`e:${email}`);
  return keys;
}

function hasTopic(answers: AnswerLike[], re: RegExp): boolean {
  return answers.some((a) => re.test(a.question) && String(a.answer || '').trim() !== '');
}

/** Tem quartos ou banheiros nas respostas (o preço sai exato). */
export function hasHouseSize(l: LeadLike): boolean {
  return hasTopic(l.answers || [], TOPICS[0]) || hasTopic(l.answers || [], TOPICS[1]);
}

/**
 * Devolve os leads (mesma ordem relativa) com as respostas que faltavam copiadas de
 * outro lead do mesmo telefone/e-mail; dentro de cada contato, quem tem tamanho vem antes.
 */
export function mergeSameContactLeads<T extends LeadLike>(leads: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const l of leads) {
    for (const k of contactKeys(l)) {
      const g = groups.get(k) || [];
      g.push(l);
      groups.set(k, g);
    }
  }
  const merged = leads.map((l) => {
    const siblings = new Set<T>();
    for (const k of contactKeys(l)) for (const s of groups.get(k) || []) if (s !== l) siblings.add(s);
    if (siblings.size === 0) return l;
    const answers = [...(l.answers || [])];
    for (const re of TOPICS) {
      if (hasTopic(answers, re)) continue;
      for (const s of siblings) {
        const found = (s.answers || []).find((a) => re.test(a.question) && String(a.answer || '').trim() !== '');
        if (found) {
          answers.push({ ...found });
          break;
        }
      }
    }
    return answers.length === (l.answers || []).length ? l : { ...l, answers };
  });
  // Quem tem o tamanho da casa vai na frente (a 1ª mensagem única sai com preço).
  return merged
    .map((l, i) => ({ l, i }))
    .sort((a, b) => Number(hasHouseSize(b.l)) - Number(hasHouseSize(a.l)) || a.i - b.i)
    .map((x) => x.l);
}
