// Rodar: node --test server/danielBryant.test.ts
// Casos Daniel (18/12 00:52 ET) e Bryant (17/12 18:13 ET), pelos registros do servidor:
// formulário do Messenger -> 1ª msg por SMS SEM preço ("1 sem preço") e, segundos depois,
// o agente respondeu o PRÓPRIO formulário na conversa do Messenger (foi por SMS) = 2 mensagens.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { messengerFormLeads, houseSizeFromText, looksLikeMessengerForm } from './messengerFormLeads.ts';
import { SALES_PLAYBOOK_PROMPT } from './salesPlaybook.ts';

const root = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-18T05:52:30Z');
const lead = (text: string) =>
  messengerFormLeads([{ psid: '123456789', name: 'Daniel V', messages: [{ id: 'm', at: '2026-12-18T05:52:00Z', direction: 'in', text }] }], NOW, 3600e3)[0];
const size = (text: string) => {
  const a = lead(text).answers;
  return [a.find((x) => /bedroom/i.test(x.question))?.answer, a.find((x) => /bathroom/i.test(x.question))?.answer];
};

test('tamanho escrito de outros jeitos no formulário do Messenger vira quartos/banheiros', () => {
  assert.deepEqual(size('Full name: Daniel V Phone number: (203) 555-4135 Bedrooms: 4 Bathrooms: 1.5 Post code: 06489'), ['4', '1.5']);
  assert.deepEqual(size('Full name: Daniel V Phone number: (203) 555-4135 What is the size of your home?: 4 bedrooms / 1.5 baths Post code: 06489'), ['4', '1.5']);
  assert.deepEqual(size('Full name: Daniel V Phone number: (203) 555-4135 Home size: 4 bed 1.5 bath Zip code: 06489'), ['4', '1.5']);
  assert.deepEqual(size('Full name: B Phone number: (203) 555-5635 How many bedrooms?: 1 How many bathrooms?: 1 Zip code: 06489'), ['1', '1']);
});

test('o telefone e o ZIP não viram número de quartos', () => {
  assert.deepEqual(houseSizeFromText('Phone number: (203) 555-4135 Zip: 06489', []), []);
});

test('o formulário do Messenger não é conversa: o agente não responde em cima da 1ª mensagem', () => {
  assert.ok(looksLikeMessengerForm('Full name: Daniel V Phone number: (203) 555-4135 How many bedrooms?: 4 How many bathrooms?: 1.5'));
  const src = fs.readFileSync(path.join(root, 'server/autopilot.ts'), 'utf8');
  assert.match(src, /decision\.kind !== 'stop' && looksLikeMessengerForm\(lastIn\.body/);
});

test('sem tamanho, o contexto da IA não leva a casa padrão (Bryant 1/1 virou 2/2)', () => {
  const src = fs.readFileSync(path.join(root, 'src/utils/newLeadOffers.ts'), 'utf8');
  assert.match(src, /houseLabel: noPrice \? ''/);
  assert.match(src, /houseSizeUnknown: noPrice/);
});

test('playbook: tamanho só o que ela disse; emoji = responde na hora', () => {
  const all = SALES_PLAYBOOK_PROMPT.join('\n');
  assert.match(all, /TAMANHO DA CASA/);
  assert.match(all, /EMOJI OU CURTIDA/);
});

test('site com tamanho + Messenger sem tamanho, mesmo telefone: 1ª mensagem COM preço', async () => {
  const { buildServerFirstOffers } = await import('./generated/firstQuote.js');
  const { DEFAULT_PROMOTIONS } = await import('./promotionRules.ts');
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const out = path.join(os.tmpdir(), `defcfg-db-${process.pid}.mjs`);
  execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [path.join(root, 'src/data/defaultPricing.ts'), '--bundle', '--platform=node', '--format=esm', `--outfile=${out}`, '--log-level=error']);
  const config = (await import(out)).DEFAULT_PRICING_CONFIG;
  const fbm = lead('Full name: Daniel V Phone number: (203) 555-4135 Zip code: 06489 When would you like your first cleaning?: Before Christmas');
  const site = { ...fbm, id: 'site:abc', origin: 'site', formName: 'Site', answers: [{ key: 'bedrooms', question: 'Bedrooms', answer: '4' }, { key: 'bathrooms', question: 'Bathrooms', answer: '1.5' }] };
  const r = buildServerFirstOffers({ leads: [fbm, site], config, promotions: DEFAULT_PROMOTIONS, calendarEvents: null, now: NOW });
  assert.ok(r.offers.length >= 1);
  for (const o of r.offers) {
    assert.equal(o.noPrice, false, o.textEn);
    assert.match(o.textEn, /4-bedroom/);
    assert.match(o.textEn, /We take care of everything from start to finish, so you can just relax and enjoy your clean home\./);
    assert.doesNotMatch(o.textEn, /trained by me|equipment|2,000/i);
  }
});
