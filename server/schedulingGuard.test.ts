// Rodar: node --test server/schedulingGuard.test.ts
// Caso real da Debbie (2026-12-15): o agente perguntou 5 vezes dia e hora que ela já tinha dado.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeScheduling,
  applySchedulingGuard,
  extractSlots,
  frustrationQuote,
  asksDayOrTime,
} from './schedulingGuard.ts';

const ASK = 'What day and time do you prefer so I can confirm availability?';

// Conversa da Debbie como o Wagner contou (textos dela em variações, para não depender da grafia).
const DEBBIE_CLIENT = ['Thursday at 10', 'Friday at 10am would work too', 'Another day doesnt work for me', "If you cant do it those 2 days, Im all set."];
const DEBBIE_OUT = [
  `Hi Debbie, your first cleaning is $220. ${ASK}`,
  `Thanks Debbie! ${ASK}`,
  `Got it. ${ASK}`,
  `Thanks for letting me know. ${ASK}`,
  `Sounds good Debbie. ${ASK}`,
];

test('acha dia e hora nas mensagens dela', () => {
  assert.deepEqual(extractSlots('Thursday at 10'), [{ day: 'Thursday', time: '10am' }]);
  assert.deepEqual(extractSlots('Thurs 10am'), [{ day: 'Thursday', time: '10am' }]);
  assert.deepEqual(extractSlots('friday at 10:30'), [{ day: 'Friday', time: '10:30am' }]);
  assert.deepEqual(extractSlots('Thursday or Friday at 10'), [
    { day: 'Thursday', time: '10am' },
    { day: 'Friday', time: '10am' },
  ]);
  assert.deepEqual(extractSlots('Monday doesnt work, Tuesday at 2pm'), [{ day: 'Tuesday', time: '2pm' }]);
  assert.deepEqual(extractSlots('12/18 in the morning'), [{ day: '12/18', time: 'in the morning' }]);
  assert.deepEqual(extractSlots('I sat down and I have 3 bedrooms'), []);
  assert.deepEqual(extractSlots('Do you bring supplies?'), []);
});

test('reconhece irritação e ultimato', () => {
  assert.ok(frustrationQuote("If you cant do it those 2 days, Im all set."));
  assert.ok(frustrationQuote('I already told you Thursday'));
  assert.ok(frustrationQuote('Another day doesnt work for me'));
  assert.ok(frustrationQuote('hello??'));
  assert.equal(frustrationQuote('Do you bring your own supplies?'), '');
  assert.equal(frustrationQuote('Thursday at 10 works'), '');
});

test('reconhece a pergunta de dia e hora', () => {
  assert.ok(asksDayOrTime(ASK));
  assert.ok(asksDayOrTime('Which day works best for you?'));
  assert.ok(!asksDayOrTime('Dany will text you the confirmation shortly.'));
});

test('DEBBIE: a cada mensagem dela, o agente nunca repete a pergunta e confirma direto', () => {
  // Simula o pior caso: a IA devolve SEMPRE a pergunta repetida (o que aconteceu).
  const badReplyEn = `Thanks Debbie! ${ASK}`;
  const badReplyPt = 'Obrigado Debbie! Qual dia e horário você prefere para eu confirmar a disponibilidade?';
  for (let i = 0; i < DEBBIE_CLIENT.length; i += 1) {
    const clientSoFar = DEBBIE_CLIENT.slice(0, i + 1);
    const outSoFar = DEBBIE_OUT.slice(0, i + 1);
    const ctx = analyzeScheduling(clientSoFar, outSoFar);
    const r = applySchedulingGuard(badReplyEn, badReplyPt, ctx, outSoFar, 'Debbie');
    assert.equal(r.needsDany, false, `msg ${i + 1}`);
    assert.ok(!/\?/.test(r.en), `msg ${i + 1} ainda tem pergunta: ${r.en}`);
    assert.ok(!/prefer/i.test(r.en), `msg ${i + 1}: ${r.en}`);
    assert.match(r.en, /Thursday at 10am/, `msg ${i + 1}: ${r.en}`);
    assert.ok(r.urgentPt, 'a Dany recebe aviso urgente para fechar a agenda');
  }
  // Última mensagem (ultimato): confirma as duas opções dela e avisa a Dany com a frase dela.
  const ctx = analyzeScheduling(DEBBIE_CLIENT, DEBBIE_OUT);
  assert.equal(ctx.choiceLabel, 'Thursday at 10am or Friday at 10am');
  assert.ok(ctx.frustrated);
  assert.equal(ctx.timesAsked, 5);
  const r = applySchedulingGuard(`Thanks Debbie! ${ASK}`, '', ctx, DEBBIE_OUT, 'Debbie');
  assert.equal(
    r.en,
    'Perfect, Debbie. I have you down for Thursday at 10am, with Friday at 10am as a backup. Dany will text you the confirmation shortly.'
  );
  assert.match(r.urgentPt, /Thursday at 10am or Friday at 10am/);
  assert.match(r.urgentPt, /impaciente/);
});

test('resposta boa da IA (confirma o dia dela, sem pergunta) passa como está', () => {
  const ctx = analyzeScheduling(['Thursday at 10'], [`Hi Debbie, $220. ${ASK}`]);
  const good = 'Perfect Debbie, Thursday at 10am it is. Dany will text you to confirm shortly.';
  const r = applySchedulingGuard(good, 'Perfeito', ctx, [`Hi Debbie, $220. ${ASK}`], 'Debbie');
  assert.equal(r.en, good);
});

test('irritada sem ter escolhido dia: vai para a Dany na hora (sem pergunta repetida)', () => {
  const out = [`Hi Ann, $200. ${ASK}`, `Thanks Ann. ${ASK}`];
  const ctx = analyzeScheduling(['ok', 'I already told you, how many times??'], out);
  const r = applySchedulingGuard(`Sorry Ann! ${ASK}`, '', ctx, out, 'Ann');
  assert.equal(r.needsDany, true);
  assert.equal(r.en, '');
  assert.match(r.danyReasonPt, /irritada/);
});

test('pergunta já feita não sai de novo; resposta normal continua', () => {
  const out = [`Hi Ann, your first cleaning is $200. ${ASK}`];
  const ctx = analyzeScheduling(['Do you bring your own supplies?'], out);
  const r = applySchedulingGuard(`Yes Ann, we bring all supplies. ${ASK}`, 'Sim', ctx, out, 'Ann');
  assert.equal(r.en, 'Yes Ann, we bring all supplies.');
  assert.equal(r.needsDany, false);
});

test('marcou semana passada e agora pergunta outra coisa: responde a pergunta, sem forçar confirmação', () => {
  const out = [`Hi Ann. ${ASK}`, 'Perfect, Ann. I have you down for Thursday at 10am. Dany will text you the confirmation shortly.'];
  const ctx = analyzeScheduling(['Thursday at 10', 'Do I need to be home?'], out);
  assert.equal(ctx.active, false);
  const r = applySchedulingGuard('No, Ann, you do not need to be home as long as we can get in.', '', ctx, out, 'Ann');
  assert.equal(r.en, 'No, Ann, you do not need to be home as long as we can get in.');
  assert.equal(r.urgentPt, '');
});
