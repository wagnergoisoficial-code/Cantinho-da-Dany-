// Caso "Sarah Miller" (16/12): teste do Wagner com o próprio celular em modo teste.
// 1) o aviso interno que caiu na mesma conversa fazia a 1ª mensagem pular ("já tem conversa");
// 2) sem o app aberto, a conversa virava "contato sem orçamento" e tudo ia para a Dany.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildServerFirstOffers } from './generated/firstQuote.js';
import { DEFAULT_PROMOTIONS } from './promotionRules.ts';
import { applyFirstOffers, sanitizeFirstOffers, sanitizeOfferContext } from './autopilotFirst.ts';
import { emptyState, normalizeState, sanitizeLeadCtx, MAX_LEAD_CTX } from './autopilotStore.ts';
import { isInternalAlertText } from './autopilotRules.ts';
import type { FacebookLeadDto } from './facebookLeads.ts';

const root = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-17T00:33:00Z'); // 19:33 em CT

function defaultConfig(): Promise<unknown> {
  const out = path.join(os.tmpdir(), `defcfg-sarah-${process.pid}.mjs`);
  execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [
    path.join(root, 'src/data/defaultPricing.ts'), '--bundle', '--platform=node', '--format=esm', `--outfile=${out}`, '--log-level=error',
  ]);
  return import(out).then((m) => m.DEFAULT_PRICING_CONFIG);
}

const sarah = {
  id: 'site-FM07-sarah',
  createdAt: '2026-12-17T00:31:00Z',
  formId: 'FM-07',
  formName: 'Site quote',
  adName: '',
  campaignName: '',
  isOrganic: true,
  name: 'Sarah Miller',
  phone: '(203) 802-0319',
  email: 'sarah@example.com',
  city: 'Newtown',
  zip: '06470',
  street: '',
  state: 'CT',
  origin: 'site',
  answers: [
    { question: 'How many bedrooms?', answer: '2' },
    { question: 'How many bathrooms?', answer: '2' },
    { question: 'When?', answer: 'Before Christmas' },
  ],
} as unknown as FacebookLeadDto;

test('aviso interno não conta como conversa com a cliente', () => {
  assert.equal(isInternalAlertText('Dany Clean Pro: LEAD NOVO Site. Sarah Miller, 06470...'), true);
  assert.equal(isInternalAlertText('Dany Clean Pro: TESTE - Lead sem resposta há 3 minutos.'), true);
  assert.equal(isInternalAlertText('Lead sem resposta há 3 minutos. Sarah Miller'), true);
  assert.equal(isInternalAlertText('URGENTE, FECHAR AGENDA: Sarah'), true);
  assert.equal(isInternalAlertText('Hi Sarah, this is Dany from Dany Clean Pro. Your cleaning is $180.'), false);
  assert.equal(isInternalAlertText('Hi, got your message! Dany will get back to you shortly.'), false);
});

test('1ª mensagem do servidor leva o orçamento e o motor guarda para a conversa', async () => {
  const config = await defaultConfig();
  const built = buildServerFirstOffers({ leads: [sarah], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW });
  assert.equal(built.offers.length, 1);
  const offer = built.offers[0];
  assert.equal(offer.noPrice, false);
  const ctx = offer.context as Record<string, unknown>;
  assert.equal(ctx.clientName, 'Sarah Miller');
  assert.ok(typeof ctx.finalPricePrimary === 'number' && (ctx.finalPricePrimary as number) > 0);
  assert.match(offer.textEn, new RegExp(`\\$${ctx.finalPricePrimary}\\b`));
  assert.equal(ctx.priceAlreadySent, true);
  assert.equal(ctx.leadEmail, 'sarah@example.com');

  // Passa pela validação do servidor (mesmo caminho do app e do relógio).
  const offers = sanitizeFirstOffers(built.offers, (v) => {
    const d = String(v).replace(/\D/g, '').slice(-10);
    return d.length === 10 ? `+1${d}` : '';
  }, () => false);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].context?.finalPricePrimary, ctx.finalPricePrimary);

  const state = emptyState('2026-12-16');
  const r = applyFirstOffers(state, offers, new Set(), new Date(NOW));
  assert.equal(r.created, 1);
  const entry = state.leadCtx['+12038020319'];
  assert.ok(entry, 'orçamento guardado pelo telefone');
  assert.equal(entry.leadName, 'Sarah Miller');
  assert.equal(entry.body.finalPricePrimary, ctx.finalPricePrimary);

  // Sobrevive à gravação/leitura do estado.
  const again = normalizeState(JSON.parse(JSON.stringify(state)), '2026-12-16');
  assert.equal(again.leadCtx['+12038020319']?.body.finalPricePrimary, ctx.finalPricePrimary);
});

test('orçamento do servidor: só os mais novos, até 7 dias, sem lixo', () => {
  const now = Date.parse('2026-12-17T00:00:00Z');
  const raw: Record<string, unknown> = {
    '+12030000001': { leadId: 'a', leadName: 'A', body: { finalPricePrimary: 100 }, updatedAt: '2026-12-01T00:00:00Z' },
    '+12030000002': { leadId: 'b', leadName: 'B', body: {}, updatedAt: '2026-12-16T00:00:00Z' },
  };
  for (let i = 0; i < MAX_LEAD_CTX + 5; i += 1) {
    raw[`+1203100${String(i).padStart(4, '0')}`] = { leadId: `x${i}`, leadName: 'X', body: { finalPricePrimary: 150 }, updatedAt: new Date(now - i * 60_000).toISOString() };
  }
  const out = sanitizeLeadCtx(raw, now);
  assert.equal(Object.keys(out).length, MAX_LEAD_CTX);
  assert.equal(out['+12030000001'], undefined);
  assert.equal(out['+12030000002'], undefined);
  assert.ok(out['+12031000000']);
  assert.deepEqual(sanitizeOfferContext({ a: 1, 'bad key': 2, nested: { x: 1 }, list: ['Mon 9am', 3] }), { a: 1, list: ['Mon 9am'] });
});
