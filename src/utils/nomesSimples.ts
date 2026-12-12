import type { NegotiationStage } from '../types/pricing';

/**
 * Nomes fáceis das etapas do lead, só para MOSTRAR na tela.
 * O valor guardado (lead.stage) continua o mesmo de sempre, então nada
 * muda nos dados, na nuvem, nos avisos nem nas regras de envio.
 */
export const NOME_ETAPA: Record<NegotiationStage, string> = {
  Novo: 'Novo',
  'Aguardando fotos': 'Esperando fotos',
  'Orçamento enviado': 'Preço enviado',
  Objeção: 'Tem dúvida',
  'Sem resposta': 'Não respondeu',
  Agendado: 'Marcado',
  'Cliente fixo': 'Cliente fixo',
  Perdido: 'Desistiu',
  Hibernar: 'Pausado',
};

export function nomeEtapa(stage: NegotiationStage): string {
  return NOME_ETAPA[stage] ?? stage;
}

/**
 * Troca "Dani" por "Dany" (o nome da dona é com Y). Não mexe em nomes
 * maiores (Daniel, Daniela) e não mexe se a própria cliente se chama Dani.
 */
export function corrigirNomeDany(texto: string, nomeCliente = ''): string {
  if (!texto) return texto;
  const primeiroNome = nomeCliente.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (primeiroNome === 'dani') return texto;
  return texto.replace(/\bDani\b/g, 'Dany');
}

/** "12 min", "3 h", "2 dias": tempo fácil de ler desde que o lead chegou. */
export function tempoFacil(minutos: number): string {
  if (minutos < 60) return `${minutos} min`;
  if (minutos < 60 * 24) return `${Math.floor(minutos / 60)} h`;
  const dias = Math.floor(minutos / (60 * 24));
  return dias === 1 ? '1 dia' : `${dias} dias`;
}
