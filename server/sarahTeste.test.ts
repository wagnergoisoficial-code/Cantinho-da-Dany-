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

// ---- Treinamento da Lorena (16/12) ----
import { decideForThread, CANCEL_REASON } from './autopilotRules.ts';
import { cleanOutgoingText } from './outgoingGuard.ts';
import { SALES_PLAYBOOK_PROMPT } from './salesPlaybook.ts';

test('Lorena: 1ª mensagem com preço "starts at", forno de presente, equipe e UMA pergunta', async () => {
  const config = await defaultConfig();
  const o = buildServerFirstOffers({ leads: [sarah], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW }).offers[0];
  assert.match(o.textEn, /^Hi Sarah, this is Dany from Dany Clean Pro \u{1F49B} Thank you so much for reaching out on our website!/u);
  assert.match(o.textEn, /your first regular cleaning starts at \$190, and I include the inside of the oven as a gift\./);
  assert.match(o.textEn, /My team, trained by me, brings all supplies and equipment, so you don't need to worry about anything\./);
  assert.match(o.textEn, /or is another day better\?/);
  assert.equal((o.textEn.match(/\?/g) || []).length, 1);
  assert.doesNotMatch(o.textEn, /fridge|2,000|deep clean|call/i);
});

test('Lorena: sem quartos/banheiros, ainda fala do presente e da equipe, e pergunta só o tamanho', async () => {
  const config = await defaultConfig();
  const o = buildServerFirstOffers({ leads: [{ ...sarah, answers: [] } as FacebookLeadDto], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW }).offers[0];
  assert.equal(o.noPrice, true);
  assert.doesNotMatch(o.textEn, /\$/);
  assert.match(o.textEn, /inside of the oven as a gift/);
  assert.match(o.textEn, /My team, trained by me/);
  assert.equal((o.textEn.match(/\?/g) || []).length, 1);
});

test('Lorena: cancelou = resposta carinhosa e o robô para; seguimento só dia 1 e 3', () => {
  const T = Date.parse('2026-12-17T00:34:00Z');
  const th = (msgs: [string, string, number][]) => ({
    phone: '+12038020319',
    optedOut: false,
    messages: msgs.map(([d, b, h], i) => ({ sid: `m${i}`, direction: d as 'in' | 'out', body: b, at: new Date(T + h * 3600_000).toISOString(), status: 'delivered', errorCode: null })),
  });
  const c = decideForThread(th([['out', 'Hi Sarah', 0], ['in', 'I want to cancel, my husband does not want it', 1]]), new Date(T + 1.1 * 3600_000), null);
  assert.ok(c.reasons.includes(CANCEL_REASON));
  assert.equal(decideForThread(th([['out', 'a', 0]]), new Date(T + 25 * 3600_000), null).kind, 'followup');
  assert.equal(decideForThread(th([['out', 'a', 0], ['out', 'b', 25]]), new Date(T + 73 * 3600_000), null).kind, 'followup');
  assert.equal(decideForThread(th([['out', 'a', 0], ['out', 'b', 25], ['out', 'c', 73]]), new Date(T + 170 * 3600_000), null).kind, 'none');
});

test('Lorena: nunca oferecer ligação ou videochamada; manual com objeções no prompt', () => {
  assert.equal(cleanOutgoingText('Thank you, Sarah! I can hop on a quick call if that helps. Would Saturday work?'), 'Thank you, Sarah! Would Saturday work?');
  assert.equal(cleanOutgoingText("I'll call you tomorrow. Does 9am work?"), 'Does 9am work?');
  assert.equal(cleanOutgoingText('We can do a video call too. Saturday?'), 'Saturday?');
  assert.equal(cleanOutgoingText('Text me anytime. Saturday?'), 'Text me anytime. Saturday?');
  const p = SALES_PLAYBOOK_PROMPT.join('\n');
  for (const must of [/treinamento da Lorena/, /sem contrato|não tem contrato/, /segurar uma vaga/, /marido ou a esposa/, /sem julgamento/, /fotos ou por uma visita rápida/, /Cancelou/, /dia 1 e no dia 3/, /NUNCA ofereça ligação/]) {
    assert.match(p, must);
  }
});
