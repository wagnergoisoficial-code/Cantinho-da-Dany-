// Modo teste do Wagner (17/12, 21:02 ET): o formulário de teste chegou fora do horário
// e o número dele estava "Agente pausado" por testes antigos. Só o número de teste
// passa por cima do horário; ao ligar/renovar o modo teste, ele começa limpo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAutopilotTick, type AutopilotDeps } from './autopilot.ts';
import { createAutopilotStore, resetTestPhoneState, testPhoneE164, emptyState, type AutopilotItem } from './autopilotStore.ts';

const NIGHT = '2026-12-17T02:05:00Z'; // 21:05 em CT, fora das 9h-20h
const TEST_PHONE = '+12038020319';
const OTHER_PHONE = '+12035550142';

function firstItem(phone: string, id: string, createdAt: string): AutopilotItem {
  return {
    id,
    phone,
    kind: 'first',
    status: 'draft',
    reasons: ['lead novo: 1ª mensagem com o preço da calculadora'],
    clientText: '',
    clientTextPt: '',
    basedOnSid: '',
    followUpStep: null,
    draftEn: `Hi Sarah, this is Dany from Dany Clean Pro. Test ${id}.`,
    draftPt: 'Oi',
    leadName: 'Sarah Brown',
    email: '',
    leadCreatedAt: createdAt,
    leadSource: 'formulário',
    sendAfter: null,
    autoBlockedReason: '',
    sentBy: '',
    sentSid: '',
    error: '',
    createdAt,
    updatedAt: createdAt,
  } as AutopilotItem;
}

function setup(at: string) {
  const store = createAutopilotStore(() => null);
  const sent: { to: string; text: string }[] = [];
  const deps: AutopilotDeps = {
    store,
    loadThreads: async () => [],
    leadNameFor: async () => 'Sarah Brown',
    draftReply: async () => ({ replyEn: 'ok', replyPt: 'ok', clientTextPt: '', needsDany: false, danyReason: '' }),
    draftFollowUp: async () => ({ replyEn: 'ok', replyPt: 'ok', clientTextPt: '', needsDany: false, danyReason: '' }),
    sendSms: async (to, text) => {
      sent.push({ to, text });
      return { sid: `SMsent${sent.length}` };
    },
    alertOwners: async () => {},
    now: () => new Date(at),
    dayOf: (d) => d.toISOString().slice(0, 10),
  };
  return { deps, store, sent };
}

test('número de teste em +1, só enquanto o teste vale', () => {
  const now = Date.parse(NIGHT);
  const until = new Date(now + 30 * 60_000).toISOString();
  assert.equal(testPhoneE164({ testClientPhone: '(203) 802-0319'.replace(/[^\d+]/g, ''), testClientUntil: until }, now), TEST_PHONE);
  assert.equal(testPhoneE164({ testClientPhone: '+12038020319', testClientUntil: until }, now), TEST_PHONE);
  assert.equal(testPhoneE164({ testClientPhone: '2038020319', testClientUntil: new Date(now - 1000).toISOString() }, now), '');
});

test('modo teste: 1ª mensagem sai à noite SÓ no número de teste', async () => {
  const { deps, store, sent } = setup(NIGHT);
  const day = NIGHT.slice(0, 10);
  await store.update(day, (s) => {
    s.settings.smsMode = 'auto_delay';
    s.settings.autoFirstSms = true;
    s.settings.autoFirstEmail = false;
    s.settings.testClientPhone = '2038020319';
    s.settings.testClientUntil = new Date(Date.parse(NIGHT) + 56 * 60_000).toISOString();
    s.autoFirstSince = '2026-12-16T00:00:00Z';
    s.items['first-test'] = firstItem(TEST_PHONE, 'first-test', '2026-12-17T02:02:00Z');
    s.items['first-real'] = firstItem(OTHER_PHONE, 'first-real', '2026-12-17T02:02:00Z');
  });
  await runAutopilotTick(deps);
  assert.deepEqual(sent.map((m) => m.to), [TEST_PHONE], 'cliente de verdade espera as 9h; o teste sai na hora');
  const s = await store.read(day);
  assert.equal(s.items['first-test'].status, 'sent');
  assert.equal(s.items['first-real'].status, 'draft');
  assert.ok(Date.parse(s.items['first-real'].sendAfter || '') > Date.parse(NIGHT), 'a real fica para a próxima janela');
});

test('modo teste acabou: o número volta a respeitar o horário', async () => {
  const { deps, store, sent } = setup(NIGHT);
  const day = NIGHT.slice(0, 10);
  await store.update(day, (s) => {
    s.settings.smsMode = 'auto_delay';
    s.settings.autoFirstSms = true;
    s.settings.autoFirstEmail = false;
    s.settings.testClientPhone = '2038020319';
    s.settings.testClientUntil = new Date(Date.parse(NIGHT) - 60_000).toISOString();
    s.autoFirstSince = '2026-12-16T00:00:00Z';
    s.items['first-test'] = firstItem(TEST_PHONE, 'first-test', '2026-12-17T02:02:00Z');
  });
  await runAutopilotTick(deps);
  assert.equal(sent.length, 0);
});

test('ligar/renovar o modo teste tira "Agente pausado" e restos de testes antigos; STOP fica', () => {
  const s = emptyState('2026-12-17');
  const nowIso = NIGHT;
  s.takeover[TEST_PHONE] = '2027-01-16T00:00:00Z';
  s.takeover[OTHER_PHONE] = '2027-01-16T00:00:00Z';
  s.agreed[TEST_PHONE] = 'sábado 9h';
  s.lastAck[TEST_PHONE] = '2026-12-17T00:40:00Z';
  s.stopped[TEST_PHONE] = '2026-12-10T00:00:00Z';
  s.items['old'] = { ...firstItem(TEST_PHONE, 'old', '2026-12-17T00:31:00Z'), kind: 'reply', status: 'needs_dany' } as AutopilotItem;
  s.items['now'] = firstItem(TEST_PHONE, 'now', '2026-12-17T02:02:00Z');
  const n = resetTestPhoneState(s, TEST_PHONE, nowIso);
  assert.ok(n >= 4);
  assert.equal(s.takeover[TEST_PHONE], undefined);
  assert.equal(s.agreed[TEST_PHONE], undefined);
  assert.equal(s.lastAck[TEST_PHONE], undefined);
  assert.equal(s.takeover[OTHER_PHONE], '2027-01-16T00:00:00Z', 'outra cliente não muda');
  assert.ok(s.stopped[TEST_PHONE], 'STOP continua');
  assert.equal(s.items['old'].status, 'superseded');
  assert.equal(s.items['now'].status, 'draft', 'formulário de agora (menos de 15 min) fica');
});
