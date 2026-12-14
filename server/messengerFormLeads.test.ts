// Rodar: node --test server/messengerFormLeads.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { messengerFormLeads, parseFormPairs, extractUsPhone, looksLikeMessengerForm, phoneFromMessengerThread } from './messengerFormLeads.ts';

const DEBBIE =
  'Hello! I filled out your form and would like to know more about your business. Full name: Debbie Carlson When would you like your first cleaning?: This week How often would you like cleaning?: Monthly How many bathrooms?: 1 Post code: 06786 Phone number: (203) 527-2817 How many bedrooms?: 1 Email: debcarlson0810@gmail.com i have a combined kitchen/living room with wood floors.';

test('formulário numa linha só (caso Debbie): acha nome, telefone, e-mail, CEP e respostas', () => {
  assert.equal(looksLikeMessengerForm(DEBBIE), true);
  const pairs = parseFormPairs(DEBBIE);
  const get = (q: RegExp) => pairs.find((p) => q.test(p.question))?.answer;
  assert.equal(get(/full name/i), 'Debbie Carlson');
  assert.equal(get(/bedrooms/i), '1');
  assert.equal(get(/bathrooms/i), '1');
  assert.equal(get(/how often/i), 'Monthly');
  const [lead] = messengerFormLeads(
    [{ psid: '1234567890', name: 'Debbie C.', messages: [{ id: 'm1', at: '2026-12-14T08:26:00Z', direction: 'in', text: DEBBIE }] }],
    Date.parse('2026-12-14T08:27:00Z'),
    16 * 60 * 60_000
  );
  assert.equal(lead.id, 'fbm-1234567890');
  assert.equal(lead.phone, '+12035272817');
  assert.equal(lead.email, 'debcarlson0810@gmail.com');
  assert.equal(lead.zip, '06786');
  assert.equal(lead.name, 'Debbie Carlson');
  assert.equal(lead.originLabel, 'Messenger');
  assert.ok(lead.answers.some((a) => /bedrooms/i.test(a.question) && a.answer === '1'));
});

test('formulário em várias linhas e telefone sem parênteses', () => {
  const text = 'Full name: Ann Lee\nPhone number: +1 860-555-0142\nHow many bedrooms?: 3\nHow many bathrooms?: 2\nZip code: 06708';
  const [lead] = messengerFormLeads([{ psid: '99999', name: '', messages: [{ id: 'a', at: '2026-12-14T02:00:00Z', direction: 'in', text }] }], Date.parse('2026-12-14T02:01:00Z'), 16 * 3600_000);
  assert.equal(lead.phone, '+18605550142');
  assert.equal(lead.zip, '06708');
});

test('sem telefone, velho, conversa comum ou a Dany já respondeu por lá: não vira lead', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const form = 'Full name: X Y\nHow many bedrooms?: 2\nHow many bathrooms?: 1\nEmail: x@y.com';
  assert.equal(messengerFormLeads([{ psid: '11111', name: '', messages: [{ id: '1', at: '2026-12-14T11:00:00Z', direction: 'in', text: form }] }], now, 16 * 3600_000).length, 0);
  assert.equal(messengerFormLeads([{ psid: '22222', name: '', messages: [{ id: '1', at: '2026-12-12T11:00:00Z', direction: 'in', text: DEBBIE }] }], now, 16 * 3600_000).length, 0);
  assert.equal(messengerFormLeads([{ psid: '33333', name: '', messages: [{ id: '1', at: '2026-12-14T11:00:00Z', direction: 'in', text: 'Hi, how much is it? call 203 527 2817' }] }], now, 16 * 3600_000).length, 0);
  const answered = [
    { id: '1', at: '2026-12-14T11:00:00Z', direction: 'in' as const, text: DEBBIE },
    { id: '2', at: '2026-12-14T11:05:00Z', direction: 'out' as const, text: 'Hi Debbie! $150.' },
  ];
  assert.equal(messengerFormLeads([{ psid: '44444', name: '', messages: answered }], now, 16 * 3600_000).length, 0);
  // Resposta automática da Página (sem texto) não conta.
  const auto = [answered[0], { id: '3', at: '2026-12-14T11:00:05Z', direction: 'out' as const, text: '', auto: true }];
  assert.equal(messengerFormLeads([{ psid: '55555', name: '', messages: auto }], now, 16 * 3600_000).length, 1);
});

test('telefone: formatos e números inválidos', () => {
  assert.equal(extractUsPhone('(203) 527-2817'), '+12035272817');
  assert.equal(extractUsPhone('2035272817'), '+12035272817');
  assert.equal(extractUsPhone('+1 (203) 527 2817'), '+12035272817');
  assert.equal(extractUsPhone('0000000000'), '');
  assert.equal(extractUsPhone('call me'), '');
});

test('telefone da conversa do Messenger: formulário primeiro, depois "my number is"', () => {
  const form = { id: 'm1', at: '2026-12-14T18:00:00Z', direction: 'in' as const, text: DEBBIE };
  const later = { id: 'm2', at: '2026-12-14T18:05:00Z', direction: 'in' as const, text: 'Can you come Friday?' };
  assert.equal(phoneFromMessengerThread([form, later]), '+12035272817');
  const typed = { id: 'm3', at: '2026-12-14T18:06:00Z', direction: 'in' as const, text: 'my number is 860-555-0142' };
  assert.equal(phoneFromMessengerThread([typed]), '+18605550142');
  const ours = { id: 'm4', at: '2026-12-14T18:07:00Z', direction: 'out' as const, text: 'Call us at (475) 341-3699' };
  assert.equal(phoneFromMessengerThread([ours, later]), '');
});
