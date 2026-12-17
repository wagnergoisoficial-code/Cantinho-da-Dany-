// Caso "Emily Johnson" (17/12, 12:44 ET): teste do Wagner em modo teste.
// 1) saíram DUAS primeiras mensagens com preços diferentes;
// 2) o formulário pedia "Before Christmas" e a mensagem ofereceu quinta 24/12;
// 3) "Lead sem resposta há 3 minutos" chegou depois da resposta;
// 4) a ficha do lead não foi criada.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildServerFirstOffers } from './generated/firstQuote.js';
import { DEFAULT_PROMOTIONS } from './promotionRules.ts';
import { applyFirstOffers, sanitizeFirstOffers } from './autopilotFirst.ts';
import { emptyState } from './autopilotStore.ts';
import { respondedFromSignals, signalsFromAutopilotItems } from './firstResponse.ts';
import type { FacebookLeadDto } from './facebookLeads.ts';

const root = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-17T17:44:30Z'); // quinta 12:44 em CT

function bundle(entry: string, name: string): Promise<Record<string, any>> {
  const out = path.join(os.tmpdir(), `${name}-${process.pid}.mjs`);
  execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [path.join(root, entry), '--bundle', '--platform=node', '--format=esm', `--outfile=${out}`, '--log-level=error', '--define:import.meta.env={}', "--banner:js=import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"]);
  return import(out);
}

const emily = {
  id: 'site:emily-1',
  createdAt: '2026-12-17T17:44:00Z',
  formId: 'FM-07',
  formName: 'Site quote',
  adName: '',
  campaignName: '',
  isOrganic: true,
  name: 'Emily Johnson',
  phone: '(203) 802-0319',
  email: 'emily@example.com',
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

const toPhone = (v: unknown) => {
  const d = String(v).replace(/\D/g, '').slice(-10);
  return d.length === 10 ? `+1${d}` : '';
};

test('prazo "Before Christmas": datas até 23/12, nunca 24/12', async () => {
  const d = await bundle('src/utils/dateOptions.ts', 'dateopts-emily');
  const now = new Date(2026, 11, 17, 12, 44);
  const deadline = d.deadlineFromDesiredDate('Before Christmas', now);
  assert.ok(deadline);
  assert.equal(d.deadlineFromDesiredDate('antes do Natal', now)?.getDate(), 24);
  assert.equal(d.deadlineFromDesiredDate('next month', now), null);
  assert.equal(d.deadlineFromDesiredDate('Before Christmas', new Date(2026, 11, 26)), null, 'depois do Natal não há prazo');
  // Newtown = quinta fixa: sem prazo seria quinta 24/12.
  const plain = d.resolveDateOptionsForCity('Newtown', [{ city: 'Newtown', weekday: 'Thursday' }], 'Tuesday', 'Thursday', now);
  assert.equal(plain.dates[0].dateKey, '2026-12-24');
  const limited = d.resolveDateOptionsWithDeadline('Newtown', [{ city: 'Newtown', weekday: 'Thursday' }], 'Tuesday', 'Thursday', now, 'Before Christmas');
  for (const x of limited.dates) assert.ok(x.dateKey < '2026-12-24', `${x.dateKey} passou do prazo`);
  assert.equal(limited.dates[0].dateKey, '2026-12-18', 'o mais cedo possível (amanhã)');
  // Sem prazo, nada muda.
  const same = d.resolveDateOptionsWithDeadline('Newtown', [{ city: 'Newtown', weekday: 'Thursday' }], 'Tuesday', 'Thursday', now, '');
  assert.deepEqual(same.dates.map((x: any) => x.dateKey), plain.dates.map((x: any) => x.dateKey));
});

test('1ª mensagem da Emily: um preço só e dia antes do Natal', async () => {
  const { DEFAULT_PRICING_CONFIG: config } = await bundle('src/data/defaultPricing.ts', 'defcfg-emily');
  const built = buildServerFirstOffers({ leads: [emily], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW });
  assert.equal(built.offers.length, 1);
  const text = built.offers[0].textEn;
  const prices = text.match(/\$\d+/g) || [];
  assert.equal(new Set(prices).size, 1, `um preço só: ${text}`);
  assert.doesNotMatch(text, /Dec 24|Dec 31/);
  assert.match(text, /Friday, Dec 18|Saturday, Dec 19|Monday, Dec 21|Tuesday, Dec 22|Wednesday, Dec 23/);
  const ctx = built.offers[0].context as Record<string, unknown>;
  assert.ok(String(ctx.dayOption1) < 'Thursday, Dec 24' || /Dec (18|19|21|22|23)/.test(String(ctx.dayOption1)));
});

test('mesmo formulário chegando como 2 leads: só UMA 1ª mensagem por número', async () => {
  const { DEFAULT_PRICING_CONFIG: config } = await bundle('src/data/defaultPricing.ts', 'defcfg-emily2');
  const twin = { ...emily, id: 'site:emily-2', createdAt: '2026-12-17T17:44:10Z' } as FacebookLeadDto;
  const built = buildServerFirstOffers({ leads: [emily, twin], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW });
  // Cada lead validado sozinho (como chegam em rodadas diferentes: app e servidor).
  const offers = built.offers.map((o: any) => sanitizeFirstOffers([o], toPhone, () => false)[0]);
  assert.equal(offers.length, 2);
  const state = emptyState('2026-12-17');
  const r1 = applyFirstOffers(state, [offers[0]], new Set(), new Date(NOW));
  assert.equal(r1.created, 1);
  // A 1ª já saiu (status sent) e a lista do Twilio ainda não mostra: antes passava.
  for (const it of Object.values(state.items)) it.status = 'sent';
  const r2 = applyFirstOffers(state, [offers[1]], new Set(), new Date(NOW + 60_000));
  assert.equal(r2.created, 0);
  assert.equal(r2.skipped['site:emily-2'], 'número já recebeu a 1ª mensagem');
  // As duas no mesmo lote: só uma.
  const s2 = emptyState('2026-12-17');
  const r3 = applyFirstOffers(s2, offers, new Set(), new Date(NOW));
  assert.equal(r3.created, 1);
});

test('número de teste: a 1ª mensagem de testes antigos não bloqueia o teste novo', () => {
  const state = emptyState('2026-12-17');
  state.settings.testClientPhone = '2038020319';
  state.settings.testClientUntil = new Date(NOW + 59 * 60_000).toISOString(); // ligado há 1 min
  state.items['first-old'] = {
    id: 'first-old', phone: '+12038020319', kind: 'first', status: 'sent', reasons: [], clientText: '', clientTextPt: '',
    basedOnSid: '', followUpStep: null, draftEn: 'x', draftPt: '', leadName: 'Sarah Brown', sendAfter: null,
    autoBlockedReason: '', sentBy: '', sentSid: '', error: '', createdAt: '2026-12-17T02:02:00Z', updatedAt: '2026-12-17T02:03:00Z',
  } as any;
  const offer = sanitizeFirstOffers(
    [{ leadId: 'site:emily-1', phone: '(203) 802-0319', email: '', leadName: 'Emily Johnson', createdAt: '2026-12-17T17:44:00Z', textEn: 'Hi Emily', textPt: 'Oi', warning: '', noPrice: false }],
    toPhone,
    () => false
  );
  const r = applyFirstOffers(state, offer, new Set(), new Date(NOW));
  assert.equal(r.created, 1);
});

test('o que o robô mandou conta como resposta (sem "Lead sem resposta há 3 minutos")', () => {
  const items = [
    { phone: '+12038020319', status: 'sent', updatedAt: '2026-12-17T17:45:05Z' },
    { phone: '+12035550000', status: 'draft', updatedAt: '2026-12-17T17:45:05Z' },
    { phone: '', email: 'x@example.com', status: 'sent', updatedAt: '2026-12-17T17:45:05Z', emailSentAt: '2026-12-17T17:45:01Z' },
  ];
  const signals = signalsFromAutopilotItems(items, NOW - 3 * 60 * 60_000);
  assert.equal(signals.length, 2);
  const patch = respondedFromSignals(
    [{ id: 'site:emily-1', createdAt: '2026-12-17T17:44:00Z', phone: '(203) 802-0319' }],
    signals,
    {},
    NOW + 5 * 60_000
  );
  assert.ok(patch['site:emily-1']?.respondedAt);
});

test('ficha do lead: criada uma vez para lead respondido, sem repetir telefone', async () => {
  const m = await bundle('src/utils/autoLeadRecord.ts', 'autolead-emily');
  const { DEFAULT_PRICING_CONFIG: config } = await bundle('src/data/defaultPricing.ts', 'defcfg-emily3');
  const lead = { ...emily, phone: '(203) 555-0144' } as any;
  const twin = { ...lead, id: 'site:emily-2' };
  const responded = { 'site:emily-1': '2026-12-17T17:45:05Z', 'site:emily-2': '2026-12-17T17:45:05Z' };
  const todo = m.leadsNeedingRecord([lead, twin], responded, [], new Set(), () => false, NOW);
  assert.equal(todo.length, 1, 'uma ficha por telefone');
  assert.equal(m.leadsNeedingRecord([lead], {}, [], new Set(), () => false, NOW).length, 0, 'sem resposta ainda: espera');
  assert.equal(m.leadsNeedingRecord([lead], responded, [{ phone: '+1 203-555-0144', email: '' }], new Set(), () => false, NOW).length, 0, 'já tem ficha');
  assert.equal(m.leadsNeedingRecord([lead], responded, [], new Set(['site:emily-1']), () => false, NOW).length, 0, 'já criada antes');
  const rec = m.buildRecordFromFormLead(lead, config, responded['site:emily-1'], '2026-12-17T17:46:00.000Z');
  assert.equal(rec.clientName, 'Emily Johnson');
  assert.equal(rec.city, 'Newtown');
  assert.equal(rec.desiredDate, 'Before Christmas');
  assert.equal(rec.stage, 'Novo');
  assert.ok(rec.finalPricePrimary > 0);
  assert.equal(rec.priceAlreadySent, true);
});
