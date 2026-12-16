// Rodar: node --test server/agendaRoute.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVisitAction,
  buildDayStops,
  computeRoute,
  fixedClientOccursOn,
  routePairs,
  sanitizeFixedClient,
  timeStatsFor,
  visitKey,
  type DayStop,
  type FixedClient,
  type VisitRecord,
} from './agendaRoute.ts';

const HOME = '10 Home St, Stamford, CT';
const A = '100 First Ave, Norwalk, CT';
const B = '200 Second Rd, Darien, CT';

function client(partial: Partial<FixedClient>): FixedClient {
  const c = sanitizeFixedClient({
    id: 'c1',
    name: 'Maria',
    address: A,
    weekday: 3,
    time: '09:00',
    frequency: 'semanal',
    startDate: '2026-12-16',
    price: 180,
    durationMinutes: 180,
    ...partial,
  });
  assert.ok(c);
  return c;
}

// Tabela fixa de tempos de carro (o teste não chama o Google).
const LEGS: Record<string, number> = {
  [`${HOME}|${A}`]: 20,
  [`${A}|${B}`]: 15,
  [`${HOME}|${B}`]: 30,
};
const legFor = (o: string, d: string) => {
  const m = LEGS[`${o}|${d}`];
  return m === undefined ? null : { ok: true, miles: m / 2, minutes: m };
};

// 2026-12-16 é quarta-feira. 14:00 UTC = 09:00 em Nova York (EST).
const at = (hhmm: string) => new Date(`2026-12-16T${hhmm}:00-05:00`);

test('semanal, quinzenal e mensal caem nos dias certos', () => {
  const s = client({ frequency: 'semanal' });
  const q = client({ frequency: 'quinzenal' });
  const m = client({ frequency: 'mensal' });
  assert.equal(fixedClientOccursOn(s, '2026-12-16'), true);
  assert.equal(fixedClientOccursOn(s, '2026-12-23'), true);
  assert.equal(fixedClientOccursOn(s, '2026-12-17'), false); // quinta
  assert.equal(fixedClientOccursOn(s, '2026-12-09'), false); // antes de começar
  assert.equal(fixedClientOccursOn(q, '2026-12-23'), false);
  assert.equal(fixedClientOccursOn(q, '2026-12-30'), true);
  assert.equal(fixedClientOccursOn(m, '2026-12-30'), false);
  assert.equal(fixedClientOccursOn(m, '2027-01-13'), true);
  assert.equal(fixedClientOccursOn(client({ active: false }), '2026-12-16'), false);
});

test('data de início em outro dia da semana vai para o próximo dia certo', () => {
  const c = client({ startDate: '2026-12-14' }); // segunda; cliente é de quarta
  assert.equal(c.startDate, '2026-12-16');
});

test('casas do dia juntam fixas e Google, sem repetir a mesma cliente', () => {
  const stops = buildDayStops(
    '2026-12-16',
    [client({})],
    [
      { id: 'e1', summary: 'Limpeza - Maria (Norwalk)', location: A, start: { dateTime: '2026-12-16T09:00:00-05:00' }, end: { dateTime: '2026-12-16T12:00:00-05:00' } },
      { id: 'e2', summary: 'Limpeza - Joana (Darien)', location: B, description: 'Preço $210', start: { dateTime: '2026-12-16T13:00:00-05:00' }, end: { dateTime: '2026-12-16T15:30:00-05:00' } },
      { id: 'e3', summary: 'Folga', start: { date: '2026-12-16' }, end: { date: '2026-12-17' } },
      { id: 'e4', summary: 'Limpeza - Outro dia', location: B, start: { dateTime: '2026-12-17T13:00:00-05:00' } },
    ]
  );
  assert.deepEqual(stops.map((s) => [s.name, s.time, s.source]), [
    ['Maria', '09:00', 'fixa'],
    ['Joana', '13:00', 'google'],
  ]);
  assert.equal(stops[1].durationMinutes, 150);
  assert.equal(stops[1].price, 210);
});

function twoHouseDay(): DayStop[] {
  return buildDayStops('2026-12-16', [
    client({ id: 'c1', name: 'Maria', address: A, time: '09:00', durationMinutes: 180 }),
    client({ id: 'c2', name: 'Joana', address: B, time: '13:00', durationMinutes: 150, price: 200 }),
  ], []);
}

test('1ª casa sai de casa; 2ª sai da 1ª (não de casa)', () => {
  const stops = twoHouseDay();
  const pairs = routePairs(stops, {}, '2026-12-16', HOME);
  assert.deepEqual(pairs, [
    { origin: HOME, destination: A },
    { origin: A, destination: B },
  ]);
  const rows = computeRoute({ dateKey: '2026-12-16', stops, visits: {}, homeAddress: HOME, legFor, now: at('08:00') });
  assert.equal(rows[0].originKind, 'casa');
  assert.equal(rows[0].leg?.minutes, 20);
  assert.equal(rows[0].leaveByMin, 8 * 60 + 40);
  assert.equal(rows[0].status, 'atual');
  assert.equal(rows[1].originKind, 'anterior');
  assert.equal(rows[1].originAddress, A);
  assert.equal(rows[1].leg?.minutes, 15);
  // 09:00 + 3 h + 15 min = 12:15
  assert.equal(rows[1].etaMin, 12 * 60 + 15);
  assert.equal(rows[1].lateMinutes, 0);
});

test('Comecei e Terminei na 1ª: guarda hora real, 2ª vira a atual e a chegada conta do fim real', () => {
  const stops = twoHouseDay();
  const visits: Record<string, VisitRecord> = {};
  const k = visitKey('2026-12-16', stops[0].id);
  visits[k] = applyVisitAction(null, stops[0], '2026-12-16', 'comecei', at('09:05').toISOString(), 'dany');
  visits[k] = applyVisitAction(visits[k], stops[0], '2026-12-16', 'terminei', at('12:50').toISOString(), 'dany');
  const rows = computeRoute({ dateKey: '2026-12-16', stops, visits, homeAddress: HOME, legFor, now: at('12:50') });
  assert.equal(rows[0].status, 'feita');
  assert.equal(rows[0].realMinutes, 225);
  assert.equal(rows[1].status, 'atual');
  assert.equal(rows[1].originAddress, A);
  assert.equal(rows[1].etaMin, 13 * 60 + 5); // 12:50 + 15 min
  assert.equal(rows[1].lateMinutes, 0); // 5 min de tolerância
  assert.equal(rows[1].leaveByMin, 12 * 60 + 45);
});

test('avisa atraso quando a chegada passa do horário marcado', () => {
  const stops = twoHouseDay();
  const k = visitKey('2026-12-16', stops[0].id);
  const visits = { [k]: applyVisitAction(null, stops[0], '2026-12-16', 'comecei', at('09:30').toISOString(), 'dany') };
  // 09:30 + 3 h = 12:30, + 15 min = 12:45: no horário
  let rows = computeRoute({ dateKey: '2026-12-16', stops, visits, homeAddress: HOME, legFor, now: at('11:00') });
  assert.equal(rows[0].status, 'em-andamento');
  assert.equal(rows[1].lateMinutes, 0);
  // às 13:10 ainda não terminou: chegada 13:25, atraso 25 min
  rows = computeRoute({ dateKey: '2026-12-16', stops, visits, homeAddress: HOME, legFor, now: at('13:10') });
  assert.equal(rows[1].etaMin, 13 * 60 + 25);
  assert.equal(rows[1].lateMinutes, 25);
});

test('desfazer Terminei volta a casa para em andamento', () => {
  const stops = twoHouseDay();
  let v = applyVisitAction(null, stops[0], '2026-12-16', 'comecei', at('09:00').toISOString(), 'dany');
  v = applyVisitAction(v, stops[0], '2026-12-16', 'terminei', at('12:00').toISOString(), 'dany');
  v = applyVisitAction(v, stops[0], '2026-12-16', 'desfazer-terminei', at('12:01').toISOString(), 'dany');
  assert.equal(v.finishedAt, null);
  assert.ok(v.startedAt);
  const rows = computeRoute({ dateKey: '2026-12-16', stops, visits: { [v.key]: v }, homeAddress: HOME, legFor, now: at('12:01') });
  assert.equal(rows[0].status, 'em-andamento');
  assert.equal(rows[1].status, 'proxima');
});

test('casa pulada sai da rota: a seguinte sai da anterior a ela', () => {
  const stops = twoHouseDay();
  const k = visitKey('2026-12-16', stops[0].id);
  const visits = { [k]: applyVisitAction(null, stops[0], '2026-12-16', 'pular', at('07:00').toISOString(), 'dany') };
  const rows = computeRoute({ dateKey: '2026-12-16', stops, visits, homeAddress: HOME, legFor, now: at('07:00') });
  assert.equal(rows[0].status, 'pulada');
  assert.equal(rows[1].originKind, 'casa');
  assert.equal(rows[1].leg?.minutes, 30);
});

test('tempo real médio e valor por hora', () => {
  const stops = twoHouseDay();
  let v = applyVisitAction(null, stops[1], '2026-12-16', 'comecei', at('13:00').toISOString(), 'dany');
  v = applyVisitAction(v, stops[1], '2026-12-16', 'terminei', at('15:00').toISOString(), 'dany');
  const stats = timeStatsFor({ [v.key]: v }, (x) => x.stopId === stops[1].id);
  assert.equal(stats.avgMinutes, 120);
  assert.equal(stats.avgPerHour, 100);
});
