import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDaySummary,
  businessDayKey,
  buildNoReplyText,
  buildMorningText,
  selectMorningDue,
  createMemoryResponseStore,
  registerArrivals,
  resetNoReplyState,
  runNoReplyCheck,
  selectNoReplyDue,
} from './leadResponses.ts';
import type { LeadResponseMap } from './leadResponses.ts';

const T0 = Date.parse('2026-12-10T15:00:00Z'); // 10h da manhã em CT
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

test('registra só leads novos das últimas 24 h', () => {
  const map: LeadResponseMap = { a: { arrivedAt: iso(T0), firstSeenAt: iso(T0) } };
  const added = registerArrivals(
    map,
    [
      { id: 'a', createdAt: iso(T0) },
      { id: 'b', createdAt: iso(T0 - MIN) },
      { id: 'velho', createdAt: iso(T0 - 25 * 60 * MIN) },
      { id: 'bad id!', createdAt: iso(T0) },
    ],
    T0
  );
  assert.deepEqual(Object.keys(added), ['b']);
});

test('2º aviso só depois de 3 minutos do 1º aviso e só sem Respondido', () => {
  const map: LeadResponseMap = {
    novo: { arrivedAt: iso(T0), firstSeenAt: iso(T0), alertedAt: iso(T0 + MIN) },
    respondido: { arrivedAt: iso(T0), firstSeenAt: iso(T0), respondedAt: iso(T0 + MIN) },
    jaAvisado: { arrivedAt: iso(T0), firstSeenAt: iso(T0), noReplyAt: iso(T0 + 3 * MIN) },
    velho: { arrivedAt: iso(T0 - 40 * MIN), firstSeenAt: iso(T0 - 40 * MIN) },
  };
  assert.deepEqual(selectNoReplyDue(map, T0 + 3.5 * MIN).due, []);
  const r = selectNoReplyDue(map, T0 + 4 * MIN);
  assert.deepEqual(r.due, ['novo']);
  assert.deepEqual(r.tooLate, ['velho']);
});

test('rodada manda o 2º aviso uma vez só por lead', async () => {
  resetNoReplyState();
  const store = createMemoryResponseStore();
  await store.merge({ x: { arrivedAt: iso(T0), firstSeenAt: iso(T0), alertedAt: iso(T0) } });
  const sent: string[] = [];
  const deps = {
    store,
    phones: ['+12035550101'],
    sendSms: async (_to: string, body: string) => {
      sent.push(body);
    },
    nameFor: () => 'Maria',
    now: () => T0 + 3 * MIN + 1,
  };
  await runNoReplyCheck(deps);
  await runNoReplyCheck(deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Lead sem resposta há 3 minutos/);
  assert.match(sent[0], /Maria/);
});

test('Respondido grava só a primeira vez', async () => {
  const store = createMemoryResponseStore();
  const first = await store.markResponded('y', iso(T0), iso(T0 + MIN), false);
  const second = await store.markResponded('y', iso(T0), iso(T0 + 5 * MIN), false);
  assert.equal(first, iso(T0 + MIN));
  assert.equal(second, iso(T0 + MIN));
});

test('resumo do dia: só números, mediana e sem teste', () => {
  const map: LeadResponseMap = {
    a: { arrivedAt: iso(T0), firstSeenAt: iso(T0), respondedAt: iso(T0 + 2 * MIN) },
    b: { arrivedAt: iso(T0), firstSeenAt: iso(T0), respondedAt: iso(T0 + 10 * MIN) },
    c: { arrivedAt: iso(T0), firstSeenAt: iso(T0) },
    ontem: { arrivedAt: iso(T0 - 24 * 60 * MIN), firstSeenAt: iso(T0) },
    teste: { arrivedAt: iso(T0), firstSeenAt: iso(T0), test: true },
  };
  const s = buildDaySummary(map, T0 + 60 * MIN);
  assert.deepEqual(s, {
    day: '2026-12-10',
    arrived: 3,
    answeredWithin3Min: 1,
    medianSecondsToFirstReply: 360,
    stillUnanswered: 1,
  });
  assert.equal(JSON.stringify(s).includes('Maria'), false);
});

test('dia conta no horário de Connecticut', () => {
  // 03:00 UTC do dia 11 ainda é dia 10 em CT.
  assert.equal(businessDayKey(Date.parse('2026-12-11T03:00:00Z')), '2026-12-10');
});

test('texto do 2º aviso', () => {
  assert.match(buildNoReplyText('', true), /^Dany Clean Pro: TESTE - Lead sem resposta há 3 minutos\./);
});

// Lead de domingo 21h17 (CT) = 02:17 UTC de segunda.
const NIGHT = Date.parse('2026-12-14T02:17:00Z');
const at = (h: string) => Date.parse(`2026-12-14T${h}:00Z`);

test('aviso da manhã: lead da noite sem resposta, só das 7h às 12h', () => {
  const map: LeadResponseMap = {
    marlene: { arrivedAt: iso(NIGHT), firstSeenAt: iso(NIGHT), alertedAt: iso(NIGHT), noReplyAt: iso(NIGHT + 3 * MIN) },
    respondida: { arrivedAt: iso(NIGHT), firstSeenAt: iso(NIGHT), respondedAt: iso(NIGHT + MIN) },
    teste: { arrivedAt: iso(NIGHT), firstSeenAt: iso(NIGHT), test: true },
    jaAvisada: { arrivedAt: iso(NIGHT), firstSeenAt: iso(NIGHT), morningAt: iso(at('12:00')) },
    velha: { arrivedAt: iso(NIGHT - 30 * 60 * MIN), firstSeenAt: iso(NIGHT - 30 * 60 * MIN) },
    deManha: { arrivedAt: iso(at('13:00')), firstSeenAt: iso(at('13:00')) }, // 8h CT
  };
  assert.deepEqual(selectMorningDue(map, at('11:59')), []); // 6h59 CT
  assert.deepEqual(selectMorningDue(map, at('12:01')), ['marlene']); // 7h01 CT
  assert.deepEqual(selectMorningDue(map, at('14:00')), ['marlene']); // 9h CT: deManha chegou depois das 7h
  assert.deepEqual(selectMorningDue(map, at('17:00')), []); // 12h CT
});

test('aviso da manhã sai 1 vez só, com o nome', async () => {
  resetNoReplyState();
  const store = createMemoryResponseStore();
  await store.merge({ marlene: { arrivedAt: iso(NIGHT), firstSeenAt: iso(NIGHT), alertedAt: iso(NIGHT), noReplyAt: iso(NIGHT + 3 * MIN) } });
  const sent: string[] = [];
  const deps = {
    store,
    phones: ['+12035550101', '+14755550102'],
    sendSms: async (_to: string, body: string) => {
      sent.push(body);
    },
    nameFor: () => 'Marlene Souza',
    now: () => at('12:05'),
  };
  await runNoReplyCheck(deps);
  await runNoReplyCheck(deps);
  assert.equal(sent.length, 2); // 1 SMS para cada número, 1 vez
  assert.match(sent[0], /Bom dia/);
  assert.match(sent[0], /Marlene Souza/);
  assert.ok((await store.load()).marlene.morningAt);
});

test('texto do aviso da manhã com vários leads', () => {
  assert.match(buildMorningText(['Ana', 'Bia']), /2 leads da noite AINDA sem resposta: Ana, Bia/);
  assert.match(buildMorningText(['']), /^Dany Clean Pro: Bom dia! Lead da noite AINDA sem resposta\./);
});
