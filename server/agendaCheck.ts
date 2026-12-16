// Hora da Agenda igual à hora combinada com a cliente (caso Ennio, 2026-12-16: combinou
// sábado 19/12 às 9h e a Agenda ficou 08:30). Puro: o servidor busca a Agenda e avisa o dono.

export interface AgreedSlot {
  day: string; // "Saturday"
  date: string; // "Dec 19" ou "12/19" ou ''
  time: string; // "9am", "9:30am"
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Saturday|Dec 19|9am" <-> objeto (é assim que fica guardado). */
export function encodeSlot(s: AgreedSlot): string {
  return [s.day, s.date || '', s.time].join('|');
}
export function decodeSlot(raw: string): AgreedSlot | null {
  const [day, date, time] = (raw || '').split('|');
  if (!day || !time) return null;
  return { day, date: date || '', time };
}

function nyParts(d: Date): { y: number; m: number; day: number; wd: number; hh: number; mm: number } {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => f.find((p) => p.type === t)?.value || '';
  return {
    y: Number(get('year')),
    m: Number(get('month')),
    day: Number(get('day')),
    wd: WEEKDAYS.indexOf(get('weekday')),
    hh: Number(get('hour')),
    mm: Number(get('minute')),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Dia (AAAA-MM-DD, Connecticut) do horário combinado, contado a partir de quando confirmamos. */
export function agreedDateKey(slot: AgreedSlot, confirmedAt: Date): string {
  const base = nyParts(confirmedAt);
  let month = 0;
  let dayNum = 0;
  const named = slot.date.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})$/);
  const numeric = slot.date.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (named) {
    month = MONTHS.indexOf(named[1].toLowerCase()) + 1;
    dayNum = Number(named[2]);
  } else if (numeric) {
    month = Number(numeric[1]);
    dayNum = Number(numeric[2]);
  }
  if (month >= 1 && dayNum >= 1) {
    const year = month < base.m ? base.y + 1 : base.y;
    return `${year}-${pad(month)}-${pad(dayNum)}`;
  }
  const target = WEEKDAYS.indexOf(slot.day);
  if (target < 0) return '';
  const add = (target - base.wd + 7) % 7;
  const d = new Date(Date.UTC(base.y, base.m - 1, base.day + add, 12));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** "9am" -> "09:00"; "1:30pm" -> "13:30"; "in the morning" -> '' (sem hora exata). */
export function slotTimeToHHMM(time: string): string {
  const m = (time || '').match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/i);
  if (!m) return '';
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'pm') h += 12;
  return `${pad(h)}:${m[2] || '00'}`;
}

export interface CalendarEventLike {
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
}

export interface AgendaMismatch {
  dateKey: string;
  agreed: string; // "09:00"
  calendar: string; // "08:30"
  summary: string;
}

/**
 * Evento da cliente (nome no título, descrição ou local) no dia combinado com hora diferente.
 * null = sem evento dela nesse dia, ou a hora bate.
 */
export function findAgendaMismatch(
  events: CalendarEventLike[],
  clientName: string,
  slot: AgreedSlot,
  confirmedAt: Date,
  phoneLast4 = ''
): AgendaMismatch | null {
  const first = (clientName || '').trim().split(/\s+/)[0] || '';
  const agreed = slotTimeToHHMM(slot.time);
  const dateKey = agreedDateKey(slot, confirmedAt);
  if ((!first && !phoneLast4) || !agreed || !dateKey) return null;
  const nameRx = first.length >= 3 ? new RegExp(`\\b${first.replace(/[^A-Za-zÀ-ú'-]/g, '')}\\b`, 'i') : null;
  const hers = events.filter((e) => {
    const iso = e.start?.dateTime;
    if (!iso) return false;
    const p = nyParts(new Date(iso));
    if (`${p.y}-${pad(p.m)}-${pad(p.day)}` !== dateKey) return false;
    const text = `${e.summary || ''}\n${e.description || ''}\n${e.location || ''}`;
    return Boolean((nameRx && nameRx.test(text)) || (phoneLast4 && text.replace(/\D/g, '').includes(phoneLast4)));
  });
  if (hers.length === 0) return null;
  const times = hers.map((e) => {
    const p = nyParts(new Date(e.start!.dateTime!));
    return `${pad(p.hh)}:${pad(p.mm)}`;
  });
  if (times.includes(agreed)) return null;
  return { dateKey, agreed, calendar: times[0], summary: hers[0].summary || '' };
}
