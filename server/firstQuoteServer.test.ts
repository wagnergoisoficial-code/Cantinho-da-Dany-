// Rodar: node --test server/firstQuoteServer.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareServerFirstMessages, pickFreshLeads, type ServerOffer } from './firstQuoteServer.ts';
import { buildServerFirstOffers } from './generated/firstQuote.js';
import { DEFAULT_PROMOTIONS } from './promotionRules.ts';
import type { FacebookLeadDto } from './facebookLeads.ts';

const root = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-10T08:00:00Z'); // 3h da manhã em CT

function lead(over: Partial<FacebookLeadDto> = {}): FacebookLeadDto {
  return {
    id: 'L1',
    createdAt: '2026-12-10T07:40:00Z',
    formId: 'f',
    formName: 'Quote form',
    adName: 'C1 - Deep',
    campaignName: 'x',
    isOrganic: false,
    name: 'Jane Doe',
    phone: '(203) 555-1234',
    email: 'jane@example.com',
    city: 'Waterbury',
    zip: '06708',
    street: '10 Main St',
    state: 'CT',
    origin: 'facebook',
    answers: [
      { question: 'How many bedrooms?', answer: '3' },
      { question: 'How many bathrooms?', answer: '2' },
    ],
    ...over,
  } as FacebookLeadDto;
}

// Configurações padrão da calculadora (mesmo arquivo que o app usa).
function defaultConfig(): unknown {
  const out = path.join(os.tmpdir(), `defcfg-${process.pid}.mjs`);
  execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [
    path.join(root, 'src/data/defaultPricing.ts'), '--bundle', '--platform=node', '--format=esm', `--outfile=${out}`, '--log-level=error',
  ]);
  return import(out).then((m) => m.DEFAULT_PRICING_CONFIG);
}

test('pacote gerado está em dia com src/ (rode npm run build:first-quote)', () => {
  const tmp = path.join(os.tmpdir(), `firstQuote-${process.pid}.js`);
  execFileSync(process.execPath, [path.join(root, 'scripts/build-first-quote.mjs'), tmp]);
  const fresh = fs.readFileSync(tmp, 'utf8');
  const committed = fs.readFileSync(path.join(root, 'server/generated/firstQuote.js'), 'utf8');
  assert.equal(committed, fresh);
});

test('servidor monta a mesma 1ª mensagem com preço, brinde, origem e STOP', async () => {
  const config = await defaultConfig();
  const r = buildServerFirstOffers({ leads: [lead()], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW });
  assert.equal(r.problem, '');
  assert.equal(r.offers.length, 1);
  const o = r.offers[0];
  assert.match(o.textEn, /Facebook ad/);
  assert.match(o.textEn, /3-bedroom/);
  assert.match(o.textEn, /\$\d+/);
  assert.match(o.textEn, /first regular cleaning starts at \$\d+, and I include the inside of the oven as a gift/);
  assert.doesNotMatch(o.textEn, /trained by me|supplies|equipment/, 'Wagner 18/12: sem equipe/equipamentos');
  assert.equal((o.textEn.match(/\?/g) || []).length, 1, 'uma pergunta só');
  assert.doesNotMatch(o.textEn, /fridge/);
  assert.match(o.textEn, /Reply STOP to opt out\.$/);
  assert.equal(o.noPrice, false);
  assert.equal(o.warning, '');
});

test('sem quartos/banheiros: preço "a partir de" da menor casa (Configurações), pergunta o tamanho e avisa', async () => {
  const config = await defaultConfig();
  const r = buildServerFirstOffers({ leads: [lead({ answers: [] })], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW });
  const o = r.offers[0];
  assert.equal(o.noPrice, true);
  const start = (o.context as Record<string, unknown>).startingPriceFrom1Bedroom as number;
  assert.ok(start > 0, 'tem preço inicial');
  assert.match(o.textEn, new RegExp(`starts at \\$${start} for a 1-bedroom home`));
  assert.equal(new Set(o.textEn.match(/\$\d+/g)).size, 1, 'um valor só');
  assert.match(o.textPt, new RegExp(`a partir de \\$${start} para uma casa de 1 quarto`));
  assert.match(o.textEn, /how many bedrooms and bathrooms/);
  assert.match(o.textEn, /Facebook ad/);
  assert.match(o.textEn, /Reply STOP to opt out\.$/);
  assert.match(o.warning, /SEM PREÇO/);
});

test('sem Configurações no servidor: não inventa nada', () => {
  const r = buildServerFirstOffers({ leads: [lead()], config: null, promotions: [], calendarEvents: null, now: NOW });
  assert.equal(r.offers.length, 0);
  assert.match(r.problem, /configurações/);
});

test('só lead recente, sem resposta, que não é teste', () => {
  const leads = [
    lead({ id: 'ok' }),
    lead({ id: 'velho', createdAt: '2026-12-09T15:00:00Z' }), // 17 h antes
    lead({ id: 'da-noite', createdAt: '2026-12-09T20:00:00Z' }), // 12 h antes: ainda ganha
    lead({ id: 'respondido' }),
    lead({ id: 'teste-1' }),
    lead({ id: 'sem-contato', phone: '', email: '' }),
  ];
  const fresh = pickFreshLeads(leads, new Set(['respondido']), NOW, (l) => l.id.startsWith('teste-'));
  assert.deepEqual(fresh.map((l) => l.id), ['ok', 'da-noite']);
});

test('cria o item e avisa a Dany só quando foi sem preço', async () => {
  const alerts: string[] = [];
  const applied: ServerOffer[][] = [];
  const offers: ServerOffer[] = [
    { leadId: 'A', phone: '+12035551234', email: '', leadName: 'Ana Silva', createdAt: '2026-12-10T07:40:00Z', textEn: 'x', textPt: 'x', warning: '', source: 'Facebook' },
    { leadId: 'B', phone: '+12035551235', email: '', leadName: 'Bia', createdAt: '2026-12-10T07:40:00Z', textEn: 'y', textPt: 'y', warning: 'SEM PREÇO', source: 'Facebook', noPrice: true },
    { leadId: 'C', phone: '+12035551236', email: '', leadName: 'Cris', createdAt: '2026-12-10T07:40:00Z', textEn: 'z', textPt: 'z', warning: 'SEM PREÇO', source: 'Facebook', noPrice: true },
  ];
  const r = await prepareServerFirstMessages([lead({ id: 'A' }), lead({ id: 'B' }), lead({ id: 'C' })], {
    buildOffers: async () => ({ offers, problem: '' }),
    respondedLeadIds: async () => new Set(),
    applyOffers: async (o) => {
      applied.push(o);
      return { createdLeadIds: ['A', 'B'], skipped: '' }; // C já existia: sem aviso repetido
    },
    alertOwners: async (t) => {
      alerts.push(t);
    },
    isTestLead: () => false,
    now: () => NOW,
  });
  assert.equal(applied.length, 1);
  assert.equal(r.created, 2);
  assert.equal(r.noPrice, 1);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Bia/);
  assert.match(alerts[0], /SEM/);
});
