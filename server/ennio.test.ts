// Rodar: node --test server/ennio.test.ts
// Conversa REAL do Ennio Dinino Sr. (Newtown 06470), 16/12/2026, lida na calculadora pelo Wagner.
// Erros do dia: geladeira de brinde, pergunta repetida depois do "Yes", "over 2,000 cleanings",
// "call me please not AI" virou ligação de IA, Agenda 08:30 em vez das 9h combinadas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConversation, applySchedulingGuard } from './schedulingGuard.ts';
import { cleanOutgoingText } from './outgoingGuard.ts';
import { decideForThread, WANTS_HUMAN_REASON } from './autopilotRules.ts';
import { runAutopilotTick, type AutopilotDeps } from './autopilot.ts';
import { createAutopilotStore } from './autopilotStore.ts';
import { findAgendaMismatch } from './agendaCheck.ts';
import { DEFAULT_PROMOTIONS, promotionSentence, sanitizePromotions } from './promotionRules.ts';

const FIRST_0748 =
  "Hi Ennio, this is Dany from Dany Clean Pro. I saw your Facebook ad request for a cleaning before Christmas in Newtown. For your 2-bed, 3-bath home, your first cleaning is $190 and after that $130 every other week. As a new-client gift, I'll clean inside your fridge for free on the first visit. I have an opening Saturday, Dec 19 at 9am. Would you like me to reserve it for you?";
const FOLLOW_0900 = "Hi Ennio, good morning! What did you think of the price? I can still fit you in before Christmas if you'd like.";
const ACK_0908 = 'Hi, got your message! Dany will get back to you shortly.';
const ASK_0936 = 'When would you like the cleaning? Which day would be better for you?';
const BAD_0938 = "Got it, Ennio, Saturday for your Newtown home. We've completed over 2,000 cleanings in Connecticut, so you're in good hands. Would Saturday at 9am work for you?";

type Line = ['in' | 'out', string, string];
/** A conversa inteira, na ordem (hora de CT). */
const ENNIO: Line[] = [
  ['out', FIRST_0748, '07:48'],
  ['out', FOLLOW_0900, '09:00'],
  ['in', 'Yes', '09:07'],
  ['out', ACK_0908, '09:08'],
  ['out', ASK_0936, '09:36'],
  ['in', 'Sat is good', '09:37'],
  ['out', BAD_0938, '09:38'],
  ['in', 'You said 9 am call me please not AI', '09:39'],
  ['out', "Sorry for the misunderstanding, I'm the one who's talking, I have it for Saturday at 9 am but would this day be good for you? Sorry, I don't speak English very well", '09:42'],
  ['in', "Yes it's good sat down you have my address", '09:43'],
  ['out', "Perfect, Ennio. You're scheduled for Saturday at 9am. Can you send me your address, please?", '09:44'],
  ['out', "I don't have it, can you send it to me please?", '09:45'],
  ['in', '123 Huntingtown rd Newtown conn', '09:48'],
  ['out', 'Okay, thank you very much and see you on Saturday at 9 am', '09:54'],
];

const iso = (hhmm: string) => `2026-12-16T${String(Number(hhmm.slice(0, 2)) + 5).padStart(2, '0')}:${hhmm.slice(3)}:00Z`;
function upTo(n: number) {
  const lines = ENNIO.slice(0, n);
  return {
    client: lines.filter((l) => l[0] === 'in').map((l) => l[1]),
    outbound: lines.filter((l) => l[0] === 'out').map((l) => l[1]),
    transcript: lines.map((l) => ({ dir: l[0], text: l[1] })),
  };
}
/** No motor, o nome vira "Enzo": o Ennio de verdade já está travado (só a Dany) e o robô nem olharia. */
function thread(n: number, phone = '+12035550147') {
  return {
    phone,
    optedOut: false,
    messages: ENNIO.slice(0, n).map((l, i) => ({
      sid: `SE${i}`,
      direction: l[0],
      body: l[1].replace(/Ennio/g, 'Enzo'),
      at: iso(l[2]),
      status: l[0] === 'in' ? 'received' : 'delivered',
      errorCode: null,
    })),
  };
}

test('Ennio regra 1: brinde é o forno por dentro na primeira limpeza regular, nunca geladeira', () => {
  const fixed = cleanOutgoingText(FIRST_0748);
  assert.doesNotMatch(fixed, /fridge/i);
  assert.match(fixed, /the inside of your oven/);
  assert.match(fixed, /first regular cleaning/);
  // Padrão e promoção salva de geladeira: os dois viram forno.
  assert.match(promotionSentence(DEFAULT_PROMOTIONS[0], { finalPrimary: 190, singleVisit: false }).en, /first regular cleaning includes the inside of your oven/);
  const saved = sanitizePromotions([{ id: 'g', name: 'Geladeira', active: true, type: 'brinde', giftEn: 'the inside of your fridge', giftPt: 'a geladeira por dentro' }]);
  assert.equal(saved[0].giftEn, 'the inside of your oven');
});

test('Ennio regra 2: "Yes" às 09:07 = aceitou sábado 19/12 às 9h (proposta das 07:48); confirma e pede endereço', () => {
  const c = upTo(3);
  const st = analyzeConversation(c.client, c.outbound, { transcript: c.transcript });
  assert.equal(st.choiceLabel, 'Saturday, Dec 19 at 9am');
  assert.ok(st.hasDayAndTime && st.active);
  // Pior caso: a IA quer perguntar o dia de novo.
  const g = applySchedulingGuard(ASK_0936, 'Qual dia?', st, c.outbound, 'Ennio', 'Yes');
  assert.equal(g.needsDany, false);
  assert.equal(g.en, 'Perfect, Ennio, thank you so much! Scheduled Saturday, Dec 19 at 9am. Can you send me your address, please?');
  assert.match(g.urgentPt, /Ennio escolheu Saturday, Dec 19 at 9am/);
});

test('Ennio regra 2: depois de confirmar, nenhuma pergunta de dia sai de novo (09:36, 09:38 e o seguimento)', () => {
  // A confirmação já saiu (no lugar do aviso das 09:08).
  const lines: Line[] = [...ENNIO.slice(0, 3), ['out', 'Perfect, Ennio. Scheduled Saturday, Dec 19 at 9am. Can you send me your address, please?', '09:08'], ['in', 'Sat is good', '09:37']];
  const client = lines.filter((l) => l[0] === 'in').map((l) => l[1]);
  const outbound = lines.filter((l) => l[0] === 'out').map((l) => l[1]);
  const st = analyzeConversation(client, outbound, { transcript: lines.map((l) => ({ dir: l[0], text: l[1] })) });
  assert.match(st.choiceLabel, /^Saturday, Dec 19 at 9am/);
  const g = applySchedulingGuard(BAD_0938, 'x', st, outbound, 'Ennio', 'Sat is good');
  assert.equal(g.needsDany, true, 'já confirmado: a Dany assume, sem pergunta');
  assert.match(g.danyReasonPt, /agenda já confirmada/);
});

test('Ennio: "Sat is good" sozinho já vale sábado às 9h (a hora que nós propusemos)', () => {
  const st = analyzeConversation(['Sat is good'], [FIRST_0748, ASK_0936]);
  assert.equal(st.choiceLabel, 'Saturday, Dec 19 at 9am');
});

test('Ennio regra 2: dia, hora e endereço = agenda fechada, robô para de perguntar', () => {
  const c = upTo(13);
  const st = analyzeConversation(c.client, c.outbound, { transcript: c.transcript });
  assert.ok(st.address.startsWith('123 Huntingtown rd'));
  const g = applySchedulingGuard('Is Saturday at 9am still good for you?', 'x', st, c.outbound, 'Ennio', '123 Huntingtown rd Newtown conn');
  assert.equal(g.needsDany, true);
  assert.equal(g.en, '');
});

test('Ennio regra 5: "over 2,000 cleanings" (ou qualquer número inventado) nunca sai', () => {
  const fixed = cleanOutgoingText(BAD_0938);
  assert.doesNotMatch(fixed, /2,000|cleanings in Connecticut/);
  assert.equal(fixed, 'Got it, Ennio, Saturday for your Newtown home. Would Saturday at 9am work for you?');
  assert.doesNotMatch(cleanOutgoingText('We have 500+ happy clients. See you!'), /500/);
  assert.match(cleanOutgoingText('Your first cleaning is $1,250.'), /\$1,250/, 'preço continua');
});

test('Ennio regra 4: "call me please not AI" = só a Dany, sem ligação de IA, sem aviso, sem seguimento', async () => {
  const t = thread(8);
  const d = decideForThread(t, new Date(iso('09:40')), null);
  assert.equal(d.kind, 'handoff');
  assert.deepEqual(d.reasons, [WANTS_HUMAN_REASON]);

  const store = createAutopilotStore(() => null);
  const sent: string[] = [];
  const alerts: string[] = [];
  let calls = 0;
  let clock = new Date(iso('09:40'));
  const deps: AutopilotDeps = {
    store,
    loadThreads: async () => [t],
    leadNameFor: async () => '',
    draftReply: async () => ({ replyEn: BAD_0938, replyPt: 'x', clientTextPt: '', needsDany: false, danyReason: '' }),
    draftFollowUp: async () => ({ replyEn: ASK_0936, replyPt: 'x', clientTextPt: '', needsDany: false, danyReason: '' }),
    sendSms: async (_to, text) => {
      sent.push(text);
      return { sid: `S${sent.length}` };
    },
    alertOwners: async (text) => {
      alerts.push(text);
    },
    placeCall: async () => {
      calls += 1;
      return { callId: 'c' };
    },
    now: () => clock,
    dayOf: (x) => x.toISOString().slice(0, 10),
  };
  await store.update('2026-12-16', (s) => {
    s.settings.smsMode = 'auto_delay';
    s.settings.autoSendDelayMinutes = 0;
    s.settings.autoAck = true;
    s.settings.autoFollowUps = true;
    s.settings.autoCallOnRequest = true;
    s.settings.ownerAlerts = true;
  });
  await runAutopilotTick(deps);
  clock = new Date('2026-12-17T15:00:00Z');
  await runAutopilotTick(deps);
  clock = new Date('2026-12-19T15:00:00Z');
  await runAutopilotTick(deps);
  assert.equal(sent.length, 0, 'nenhum SMS do robô');
  assert.equal(calls, 0, 'nenhuma ligação de IA');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Enzo .*não quer IA/);
  const s = await store.read('2026-12-16');
  assert.ok(Date.parse(s.takeover['+12035550147']) > Date.parse('2027-01-10T00:00:00Z'), 'robô fora da conversa por 30 dias');
});

test('Ennio regra 3: Agenda 08:30 com 9h combinado = aviso ao dono; 9:00 = nada', async () => {
  const at = new Date(iso('09:44'));
  const slot = { day: 'Saturday', date: 'Dec 19', time: '9am' };
  const wrong = findAgendaMismatch([{ summary: 'Ennio Dinino Sr. - Newtown', start: { dateTime: '2026-12-19T08:30:00-05:00' } }], 'Ennio', slot, at);
  assert.deepEqual(wrong && { agreed: wrong.agreed, calendar: wrong.calendar, dateKey: wrong.dateKey }, { agreed: '09:00', calendar: '08:30', dateKey: '2026-12-19' });
  assert.equal(findAgendaMismatch([{ summary: 'Ennio', start: { dateTime: '2026-12-19T09:00:00-05:00' } }], 'Ennio', slot, at), null);

  // No motor: confirmação enviada guarda o combinado; a rodada compara com a Agenda e avisa 1 vez.
  const store = createAutopilotStore(() => null);
  const alerts: string[] = [];
  await store.update('2026-12-16', (s) => {
    s.settings.smsMode = 'auto_delay';
    s.agreed['+12035550147'] = JSON.stringify({ slot: 'Saturday|Dec 19|9am', name: 'Ennio', at: at.toISOString() });
  });
  const deps: AutopilotDeps = {
    store,
    loadThreads: async () => [],
    leadNameFor: async () => '',
    draftReply: async () => null as never,
    draftFollowUp: async () => null,
    sendSms: async () => ({ sid: 'x' }),
    alertOwners: async (text) => {
      alerts.push(text);
    },
    loadCalendarEvents: async () => [{ summary: 'Limpeza Ennio', start: { dateTime: '2026-12-19T08:30:00-05:00' } }],
    now: () => new Date(iso('10:30')),
    dayOf: (x) => x.toISOString().slice(0, 10),
  };
  await runAutopilotTick(deps);
  await runAutopilotTick(deps);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /AGENDA DIFERENTE\. Ennio combinou 19\/12 às 09:00, mas a Agenda está às 08:30/);
});
