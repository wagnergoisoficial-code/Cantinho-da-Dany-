// Wagner (18/12, lead Daniel): sem "equipe treinada por mim", sem "levamos produtos e
// equipamentos", sem "já limpamos mais de 2.000 casas em Connecticut", e a 1ª mensagem
// sempre com valor das Configurações (sem tamanho da casa: "a partir de" da menor casa).
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanOutgoingText, hasTeamOrCountClaim } from './outgoingGuard.ts';
import { SALES_PLAYBOOK_PROMPT } from './salesPlaybook.ts';

test('saída nunca leva equipe treinada, equipamentos ou número de casas limpas', () => {
  const ai =
    "Hi Daniel, thanks for reaching out! My team, trained by me, brings all supplies and equipment. Dany has cleaned more than 2000 homes in Connecticut. We've cleaned over two thousand homes. Would Friday morning work for you?";
  const out = cleanOutgoingText(ai);
  assert.equal(out, 'Hi Daniel, thanks for reaching out! Would Friday morning work for you?');
  assert.equal(hasTeamOrCountClaim('Minha equipe, treinada por mim, leva todos os produtos e equipamentos.'), true);
  assert.equal(hasTeamOrCountClaim('Yes, we bring everything.'), false, 'resposta curta quando ela pergunta fica');
  assert.equal(hasTeamOrCountClaim('Your first regular cleaning starts at $150.'), false);
  assert.equal(hasTeamOrCountClaim('We cleaned the oven for free.'), false);
});

test('manual de vendas manda usar os valores das Configurações e proíbe as frases', () => {
  const text = SALES_PLAYBOOK_PROMPT.join('\n');
  assert.match(text, /startingPriceFrom1Bedroom/);
  assert.match(text, /valores vêm SEMPRE das Configurações/);
  assert.doesNotMatch(text, /escreva "my team, trained by me"/i);
  assert.doesNotMatch(text, /leva todos os produtos e equipamentos\./);
});
