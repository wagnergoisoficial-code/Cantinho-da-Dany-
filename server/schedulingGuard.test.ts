// Rodar: node --test server/schedulingGuard.test.ts
// Caso real da Debbie (2026-12-15): o agente perguntou 5 vezes (9 com variações) o dia e a hora
// que ela já tinha dado, repetiu preço e "2,000 cleanings" e chegou a chamá-la de "Maddy".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeConversation,
  applySchedulingGuard,
  extractSlots,
  frustrationQuote,
  asksDayOrTime,
  wrongNameIn,
  keepOneQuestion,
  removeRepeatedContent,
} from './schedulingGuard.ts';

const ASK = 'What day and time do you prefer so I can confirm availability?';

// A conversa inteira da Debbie, como aconteceu (reconstruída do relato do Wagner),
// em ordem: [quem, texto]. "out" = o que o agente ANTIGO mandou.
const DEBBIE: ['in' | 'out', string][] = [
  ['out', `Hi Debbie, thanks for reaching out to Dany Clean Pro. Your first cleaning is $220 and we've done over 2,000 cleanings in Connecticut. ${ASK}`],
  ['in', 'Thursday at 10'],
  ['out', `Thanks Debbie! ${ASK}`],
  ['in', 'Thursday or Friday at 10am'],
  ['out', `Got it. Your first cleaning is $220. ${ASK}`],
  ['in', 'Thursday 10am'],
  ['in', 'Friday 10'],
  ['out', `Hi Maddy! ${ASK}`],
  ['in', 'Thursday or Friday at 10'],
  ['out', `We've done over 2,000 cleanings in Connecticut. Which day works best for you?`],
  ['in', 'Another day doesnt work for me'],
  ['out', `Thanks for letting me know. ${ASK}`],
  ['out', `Sounds good Debbie. ${ASK}`],
  ['in', "If you cant do those 2 days Im all set"],
  ['out', 'I can do Friday at 9:30am. Does that work?'],
  ['in', 'Yes'],
];

/** IA no pior caso: repete a pergunta, o preço e o "2,000" (o que aconteceu). */
const BAD_AI_EN = `Hi Debbie! Your first cleaning is $220 and we've done over 2,000 cleanings in Connecticut. ${ASK}`;
const BAD_AI_PT = 'Oi Debbie! Qual dia e horário você prefere para eu confirmar a disponibilidade?';

function stateAt(i: number) {
  const before = DEBBIE.slice(0, i + 1);
  const clientMsgs = before.filter(([w]) => w === 'in').map(([, t]) => t);
  const outbound = before.filter(([w]) => w === 'out').map(([, t]) => t);
  return { st: analyzeConversation(clientMsgs, outbound, { houseLabel: '3 bed 2 bath' }), outbound, clientMsg: before[i][1] };
}

test('acha dia e hora nas mensagens dela', () => {
  assert.deepEqual(extractSlots('Thursday at 10'), [{ day: 'Thursday', time: '10am' }]);
  assert.deepEqual(extractSlots('Thurs 10am'), [{ day: 'Thursday', time: '10am' }]);
  assert.deepEqual(extractSlots('friday at 9:30'), [{ day: 'Friday', time: '9:30am' }]);
  assert.deepEqual(extractSlots('Thursday or Friday at 10'), [
    { day: 'Thursday', time: '10am' },
    { day: 'Friday', time: '10am' },
  ]);
  assert.deepEqual(extractSlots('Monday doesnt work, Tuesday at 2pm'), [{ day: 'Tuesday', time: '2pm' }]);
  assert.deepEqual(extractSlots('I sat down and I have 3 bedrooms'), []);
});

test('reconhece irritação e ultimato', () => {
  assert.ok(frustrationQuote("If you cant do those 2 days Im all set"));
  assert.ok(frustrationQuote('I already told you Thursday'));
  assert.ok(frustrationQuote('Another day doesnt work for me'));
  assert.ok(frustrationQuote('hello??'));
  assert.equal(frustrationQuote('Do you bring your own supplies?'), '');
});

test('reconhece a pergunta de dia e hora', () => {
  assert.ok(asksDayOrTime(ASK));
  assert.ok(asksDayOrTime('Which day works best for you?'));
  assert.ok(!asksDayOrTime('Can you send me your address, please?'));
});

test('DEBBIE, conversa inteira: em cada mensagem dela, o agente novo nunca repete pergunta já respondida', () => {
  const sentByNewAgent: string[] = [];
  for (let i = 0; i < DEBBIE.length; i += 1) {
    if (DEBBIE[i][0] !== 'in') continue;
    if (i + 1 < DEBBIE.length && DEBBIE[i + 1][0] === 'in') continue; // ela mandou 2 seguidas: responde depois da 2ª
    const { st, outbound, clientMsg } = stateAt(i);
    const r = applySchedulingGuard(BAD_AI_EN, BAD_AI_PT, st, outbound, 'Debbie', clientMsg);
    const where = `depois de "${clientMsg}"`;
    if (r.needsDany) continue;
    sentByNewAgent.push(r.en);
    assert.ok(!/prefer/i.test(r.en), `${where}: ${r.en}`);
    assert.ok(!asksDayOrTime(r.en.split(/(?<=[.!?])\s+/).pop() || ''), `${where} perguntou dia/hora: ${r.en}`);
    assert.ok(!/\$\d/.test(r.en), `${where} repetiu preço: ${r.en}`);
    assert.ok(!/2,000/.test(r.en), `${where} repetiu 2,000: ${r.en}`);
    assert.ok((r.en.match(/\?/g) || []).length <= 1, `${where}: mais de 1 pergunta`);
    assert.equal(wrongNameIn(r.en, 'Debbie'), '', `${where}: nome errado`);
    assert.match(r.en, /^(?:Perfect|Sorry for the back and forth), Debbie(?:, thank you so much!|\.) Scheduled /, `${where}: ${r.en}`);
    assert.ok(r.urgentPt, `${where}: a Dany é avisada na hora`);
  }
  assert.ok(sentByNewAgent.length >= 4, 'respondeu em todas as mensagens dela');
  // Primeira resposta: logo depois de "Thursday at 10".
  assert.equal(sentByNewAgent[0], 'Perfect, Debbie, thank you so much! Scheduled Thursday at 10am. Can you send me your address, please?');
  // Ultimato: desculpa uma vez, confirma as duas opções dela e pede o endereço.
  assert.equal(
    sentByNewAgent[sentByNewAgent.length - 2],
    'Sorry for the back and forth, Debbie. Scheduled Thursday at 10am (Friday at 10am as a backup). Can you send me your address, please?'
  );
  // "Yes" para a proposta de sexta 9:30: fechamento da regra 7.
  assert.equal(sentByNewAgent[sentByNewAgent.length - 1], 'Perfect, Debbie, thank you so much! Scheduled Friday at 9:30am (Thursday at 10am as a backup). Can you send me your address, please?');
});

test('DEBBIE, daqui para frente: depois de confirmar, o agente não manda a mesma confirmação de novo (a Dany assume)', () => {
  const outbound = [DEBBIE[0][1], 'Perfect, Debbie. Scheduled Thursday at 10am. Can you send me your address, please?'];
  const st = analyzeConversation(['Thursday at 10', 'Thursday 10am'], outbound);
  const r = applySchedulingGuard(BAD_AI_EN, '', st, outbound, 'Debbie', 'Thursday 10am');
  assert.equal(r.needsDany, true);
  assert.match(r.danyReasonPt, /já confirmada/);
});

test('regra 4: nome de outra cliente ("Maddy") bloqueia o envio', () => {
  assert.equal(wrongNameIn('Hi Maddy! What day works?', 'Debbie'), 'Maddy');
  assert.equal(wrongNameIn('Perfect, Maddy. Scheduled Friday.', 'Debbie'), 'Maddy');
  assert.equal(wrongNameIn('Hi Debbie! Yes, we bring supplies.', 'Debbie'), '');
  assert.equal(wrongNameIn('Thanks Debbie, Dany will text you.', 'Debbie'), '');
  const st = analyzeConversation(['Do you bring supplies?'], [DEBBIE[0][1]]);
  const r = applySchedulingGuard('Hi Maddy! Yes, we bring all supplies.', '', st, [DEBBIE[0][1]], 'Debbie', 'Do you bring supplies?');
  assert.equal(r.needsDany, true);
  assert.match(r.danyReasonPt, /Maddy/);
});

test('regra 1: memória (quartos, banheiros, endereço) nunca é perguntada de novo', () => {
  const out = ['Hi Ann, your first cleaning is $200.'];
  const st = analyzeConversation(['3 bed 2 bath, 12 Oak St Waterbury', 'Do you bring supplies?'], out);
  assert.equal(st.bedrooms, '3');
  assert.equal(st.bathrooms, '2');
  assert.match(st.address, /12 Oak St/);
  const r = applySchedulingGuard('Yes Ann, we bring all supplies. How many bedrooms and bathrooms do you have?', '', st, out, 'Ann', 'Do you bring supplies?');
  assert.equal(r.en, 'Yes Ann, we bring all supplies.');
});

test('regra 3: uma pergunta por mensagem; 2 seguidas sem avançar = Dany', () => {
  assert.equal(keepOneQuestion('Is it weekly? Do you have pets? Thanks.'), 'Do you have pets? Thanks.');
  const out = ['Hi Ann, $200. Is this a one time cleaning?', 'Do you have pets at home?'];
  const st = analyzeConversation(['hi', 'ok'], out);
  const r = applySchedulingGuard('Got it Ann. Would you like weekly or every other week?', '', st, out, 'Ann', 'ok');
  assert.equal(r.needsDany, true);
  assert.match(r.danyReasonPt, /2 perguntas seguidas/);
});

test('regra 5: irritada sem ter escolhido dia = Dany na hora', () => {
  const out = [`Hi Ann, $200. ${ASK}`, `Thanks Ann. ${ASK}`];
  const st = analyzeConversation(['ok', 'I already told you, how many times??'], out);
  const r = applySchedulingGuard(`Sorry Ann! ${ASK}`, '', st, out, 'Ann', 'I already told you, how many times??');
  assert.equal(r.needsDany, true);
  assert.match(r.danyReasonPt, /irritada/);
});

test('regra 6: preço, "2,000" e frase já enviada saem uma vez só (preço volta se ela perguntar)', () => {
  const out = ["Hi Ann, your first cleaning is $200 and we've done over 2,000 cleanings."];
  assert.equal(
    removeRepeatedContent("Yes, we bring supplies. The first cleaning is $200. We've done over 2,000 cleanings.", out, 'Do you bring supplies?'),
    'Yes, we bring supplies.'
  );
  assert.equal(removeRepeatedContent('It is $200 for the first cleaning.', out, 'How much was it again?'), 'It is $200 for the first cleaning.');
});

test('regra 7: com endereço já dado, confirma sem pedir endereço', () => {
  const out = [`Hi Ann. ${ASK}`];
  const st = analyzeConversation(['12 Oak St, Waterbury CT 06708', 'Friday at 9:30'], out);
  const r = applySchedulingGuard(`Hi Ann! ${ASK}`, '', st, out, 'Ann', 'Friday at 9:30');
  assert.equal(r.en, "Perfect, Ann, thank you so much! Scheduled Friday at 9:30am. You're all set, see you then!");
});

test('marcou antes e agora pergunta outra coisa: responde a pergunta, sem forçar confirmação', () => {
  const out = [`Hi Ann. ${ASK}`, 'Perfect, Ann. Scheduled Thursday at 10am. Can you send me your address, please?'];
  const st = analyzeConversation(['Thursday at 10', 'Do I need to be home?'], out);
  assert.equal(st.active, false);
  const r = applySchedulingGuard('No Ann, you do not need to be home as long as we can get in.', '', st, out, 'Ann', 'Do I need to be home?');
  assert.equal(r.en, 'No Ann, you do not need to be home as long as we can get in.');
  assert.equal(r.urgentPt, '');
});

test('DEBBIE 19:01: depois que ela mandou o endereço, nunca pergunta dia e hora de novo (fecha e passa para a Dany)', () => {
  // Trecho real (print do Wagner): ela aceitou sexta 9:30, mandou o endereço em Bristol,
  // e o robô antigo perguntou "Is that still the day and time you prefer so I can confirm availability?".
  const out = [
    'I can do Friday at 9:30am. Does that work?',
    'Perfect, Debbie. Scheduled Friday at 9:30am. Can you send me your address, please?',
  ];
  const client = ['Yes', '55 Main St Apt. 1-404 Bristol'];
  const st = analyzeConversation(client, out);
  assert.ok(st.address, "endereço guardado na memória");
  const OLD_ROBOT =
    'Thanks, Debbie, I got your address for Bristol, Apt. 1-404. Your regular cleaning covers dusting, floors, bathrooms, and kitchen surfaces. Friday at 9:30 AM is noted as your request. Is that still the day and time you prefer so I can confirm availability?';
  const r = applySchedulingGuard(OLD_ROBOT, '', st, out, 'Debbie', client[1]);
  assert.ok(!/prefer|day and time/i.test(r.en), r.en);
  // Já confirmamos sexta 9:30 antes: não repete, a conversa é da Dany.
  assert.equal(r.needsDany, true);

  // Mesmo se ainda não tivéssemos escrito "Scheduled": endereço chegou = confirma, sem perguntar.
  const out2 = ['I can do Friday at 9:30am. Does that work?', 'Great. Can you send me your address, please?'];
  const st2 = analyzeConversation(['Yes', 'Apt. 1-404 Bristol'], out2, {
    transcript: [
      { dir: 'out', text: out2[0] },
      { dir: 'in', text: 'Yes' },
      { dir: 'out', text: out2[1] },
      { dir: 'in', text: 'Apt. 1-404 Bristol' },
    ],
  });
  const r2 = applySchedulingGuard(OLD_ROBOT, '', st2, out2, 'Debbie', 'Apt. 1-404 Bristol');
  assert.equal(r2.en, "Perfect, Debbie, thank you so much! Scheduled Friday at 9:30am. You're all set, see you then!");
  assert.ok(r2.urgentPt);
});

test('resposta que cita dia e hora e ainda pergunta "is that still the day you prefer" perde a pergunta', () => {
  const st = analyzeConversation(['ok thanks'], ['Hi Ann.']);
  const r = applySchedulingGuard('Friday at 9:30 AM is noted as your request. Is that still the day and time you prefer so I can confirm availability?', '', st, ['Hi Ann.'], 'Ann', 'ok thanks');
  assert.ok(!/prefer/i.test(r.en), r.en);
});
