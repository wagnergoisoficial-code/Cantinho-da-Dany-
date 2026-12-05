// Horário em que o app deixa mandar SMS para cliente: 9h às 20h no fuso de
// Nova York (lei de Connecticut, mais rígida que a federal 8h–21h).
// O servidor confere de novo antes de enviar (server/smsGuards.ts).
export const SMS_WINDOW_START_HOUR = 9;
export const SMS_WINDOW_END_HOUR = 20;
const SMS_TIME_ZONE = 'America/New_York';

export interface SmsWindowState {
  allowed: boolean;
  localTime: string;
  reasonPt: string;
}

export function smsWindowNow(now: Date = new Date()): SmsWindowState {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SMS_TIME_ZONE,
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const localTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const allowed = hour >= SMS_WINDOW_START_HOUR && hour < SMS_WINDOW_END_HOUR;
  return {
    allowed,
    localTime,
    reasonPt: allowed
      ? ''
      : `Agora são ${localTime} em Connecticut. SMS só das ${SMS_WINDOW_START_HOUR}h às ${SMS_WINDOW_END_HOUR}h. Libera às ${SMS_WINDOW_START_HOUR}h.`,
  };
}
