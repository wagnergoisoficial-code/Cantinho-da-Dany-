// Horários que dá para oferecer a UM lead: agenda inteligente (dias com casa da
// Dany perto do endereço dela), Recados para o Claude (Manhã/Tarde) e vagas
// livres no Google Calendar. Mesma conta que a calculadora faz para o lead aberto,
// agora por lead, para o atendimento automático propor horários de verdade.
import { PricingConfig, ServiceType } from '../types/pricing';
import { buildSlotFilter, getDayControls, getOwnerDaySets } from './claudeOrders';
import {
  CalendarAvailabilityResult,
  CalendarWorkspaceBridge,
  evaluateCalendarSlotAvailability,
} from './googleCalendarApi';
import { buildFallbackDates, pickProposalDates } from './scheduleProposal';
import { deadlineFromDesiredDate, limitDatesToDeadline } from './dateOptions';
import { buildSmartScheduleSuggestions } from './smartSchedule';

export type AvailabilityBridge = Pick<CalendarWorkspaceBridge, 'connected' | 'syncSucceeded' | 'isLoading' | 'error' | 'events'>;

export interface LeadPlace {
  city?: string | null;
  zipCode?: string | null;
  streetAddress?: string | null;
  serviceType?: ServiceType | string | null;
  dayOption1?: string | null;
  dayOption2?: string | null;
  /** O que o formulário disse sobre a data ("Before Christmas"). */
  desiredDate?: string | null;
}

export function computeLeadAvailability(
  lead: LeadPlace,
  bridge: AvailabilityBridge | null | undefined,
  config: PricingConfig,
  now: Date = new Date()
): CalendarAvailabilityResult | null {
  if (!bridge?.connected) return null;
  try {
    const events = bridge.events || [];
    const controls = getDayControls(events);
    const owner = getOwnerDaySets(controls, events);
    const filter = buildSlotFilter(controls, events);
    const day1 = lead.dayOption1 || config.defaultDayOption1;
    const day2 = lead.dayOption2 || config.defaultDayOption2;
    const smart = buildSmartScheduleSuggestions({
      leadCity: lead.city || '',
      leadZip: lead.zipCode || '',
      leadStreetAddress: lead.streetAddress || '',
      events,
      cityFixedDays: config.cityFixedDays,
      defaultDay1: day1,
      defaultDay2: day2,
      referenceDate: now,
      ownerBlockedKeys: owner.blocked,
      ownerAllowedKeys: owner.allowed,
    });
    const fallback = buildFallbackDates(lead.city || '', config.cityFixedDays, day1, day2, now);
    // Prazo do formulário: só datas antes dele (caso Emily, "Before Christmas").
    const deadline = deadlineFromDesiredDate(lead.desiredDate, now);
    const proposed = pickProposalDates(smart, fallback, owner.blocked);
    const limited = limitDatesToDeadline(proposed, deadline, now).filter((d) => !owner.blocked.has(d.dateKey));
    const dates = limited.length > 0 ? limited : proposed;
    const hours = lead.serviceType === 'deep_clean' || lead.serviceType === 'move_in_out' ? 4 : 3;
    return evaluateCalendarSlotAvailability(bridge, dates, hours, now, 45, filter);
  } catch {
    return null;
  }
}
