import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, shouldWriteState, stateFingerprint, TICK_HEARTBEAT_MS } from './autopilotStore.ts';

// Banco grátis: cota diária de gravação. A rodada de 1 em 1 min não pode gravar
// o documento inteiro toda vez só para mudar "Última verificação".

const T = Date.parse('2026-12-14T02:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

test('rodada sem novidade não grava (só a batida mudou)', () => {
  const s = emptyState('2026-12-13');
  s.lastTickAt = iso(T);
  const before = stateFingerprint(s);
  s.lastTickAt = iso(T + 60_000);
  s.lastTickSummary = '0 rascunho(s)';
  assert.equal(shouldWriteState(before, iso(T), s), false);
});

test('batida velha (15 min) grava para a tela mostrar a última verificação', () => {
  const s = emptyState('2026-12-13');
  const before = stateFingerprint(s);
  s.lastTickAt = iso(T + TICK_HEARTBEAT_MS);
  assert.equal(shouldWriteState(before, iso(T), s), true);
});

test('mudança de verdade sempre grava', () => {
  const s = emptyState('2026-12-13');
  const before = stateFingerprint(s);
  s.stopped['+12035550101'] = iso(T);
  assert.equal(shouldWriteState(before, null, s), true);
});

test('documento que ainda não existe grava', () => {
  assert.equal(shouldWriteState('', null, emptyState('2026-12-13')), true);
});
