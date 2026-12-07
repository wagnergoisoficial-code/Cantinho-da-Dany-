import { useCallback, useEffect, useRef, useState } from 'react';
import { PricingConfig } from '../types/pricing';
import { CalendarWorkspaceBridge } from '../utils/googleCalendarApi';
import { apiFetch } from '../utils/apiClient';
import { FacebookLead } from '../utils/facebookLeads';
import {
  LeadProposal,
  LeadReplyPayload,
  buildLeadProposalFacts,
  buildLeadReplyRequestBody,
  finishLeadProposal,
  offeredSlotIds,
} from '../utils/leadProposal';

const STORAGE_KEY = 'dcp_lead_proposals_v1';
const MAX_AGE_MS = 3 * 24 * 3_600_000;
/** Vaga oferecida a um lead fica segura por algumas horas (não vai para outro). */
export const SLOT_HOLD_MS = 6 * 3_600_000;
/** Quantos leads (os mais novos) ganham proposta sozinhos. */
export const AUTO_PROPOSALS = 5;
/** Quantas propostas o Claude monta ao mesmo tempo. */
const CONCURRENCY = 3;
/** Se a agenda não terminar de carregar, monta assim mesmo depois disso. */
const CALENDAR_WAIT_MS = 20_000;

type Bridge = Pick<
  CalendarWorkspaceBridge,
  'connected' | 'syncSucceeded' | 'isLoading' | 'error' | 'events'
>;

function loadProposals(): Record<string, LeadProposal> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, LeadProposal>) : {};
    const now = Date.now();
    return Object.fromEntries(
      Object.entries(parsed || {}).filter(
        ([, p]) => p && typeof p.english === 'string' && now - Date.parse(p.generatedAt) < MAX_AGE_MS
      )
    );
  } catch {
    return {};
  }
}

function saveProposals(map: Record<string, LeadProposal>) {
  try {
    const entries = Object.entries(map)
      .sort((a, b) => b[1].generatedAt.localeCompare(a[1].generatedAt))
      .slice(0, 60);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // aparelho sem espaço: segue sem guardar
  }
}

export interface LeadProposalsState {
  proposals: Record<string, LeadProposal>;
  generating: Set<string>;
  generate: (lead: FacebookLead, force?: boolean) => void;
  updateEnglish: (leadId: string, english: string) => void;
  calendarReady: boolean;
}

/**
 * Monta a proposta pronta (preço, vaga, fotos, mensagem do Claude) para os
 * leads mais novos, 3 de cada vez, e guarda no aparelho para não pagar de novo.
 * Cada vaga só é oferecida a um lead por vez.
 */
export function useLeadProposals(params: {
  enabled: boolean;
  leads: FacebookLead[];
  /** Leads que não precisam de proposta (já responderam por outro aparelho). */
  skipIds: Set<string>;
  config: PricingConfig;
  bridge: Bridge;
  /** Recados para o Claude: períodos com "Não pode" não viram vaga. */
  slotAllowed?: (dateKey: string, startTime: string) => boolean;
}): LeadProposalsState {
  const { enabled, leads, skipIds, config, bridge } = params;
  const slotAllowedRef = useRef(params.slotAllowed);
  slotAllowedRef.current = params.slotAllowed;
  const [proposals, setProposals] = useState<Record<string, LeadProposal>>(() => loadProposals());
  const [generating, setGenerating] = useState<Set<string>>(new Set());
  const [waitedLong, setWaitedLong] = useState(false);
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  const inFlight = useRef(new Map<string, string[]>());
  const configRef = useRef(config);
  configRef.current = config;
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;

  useEffect(() => {
    if (!enabled) return;
    const t = window.setTimeout(() => setWaitedLong(true), CALENDAR_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [enabled]);

  const calendarReady =
    !bridge.connected ||
    Boolean(bridge.error) ||
    (Boolean(bridge.syncSucceeded) && !bridge.isLoading) ||
    waitedLong;

  const reservedFor = (leadId: string) => {
    const now = Date.now();
    const reserved = new Set<string>();
    for (const p of Object.values(proposalsRef.current)) {
      if (p.leadId === leadId) continue;
      if (now - Date.parse(p.generatedAt) > SLOT_HOLD_MS) continue;
      for (const id of offeredSlotIds(p)) reserved.add(id);
    }
    for (const [id, slots] of inFlight.current) {
      if (id === leadId) continue;
      for (const s of slots) reserved.add(s);
    }
    return reserved;
  };

  const generate = useCallback((lead: FacebookLead, force = false) => {
    if (inFlight.current.has(lead.id)) return;
    if (!force && proposalsRef.current[lead.id]) return;
    const facts = buildLeadProposalFacts({
      lead,
      config: configRef.current,
      bridge: bridgeRef.current,
      reservedSlotIds: reservedFor(lead.id),
      slotAllowed: slotAllowedRef.current,
    });
    inFlight.current.set(
      lead.id,
      facts.slots.slots.map((s) => s.id)
    );
    setGenerating((prev) => new Set(prev).add(lead.id));
    void (async () => {
      let reply: LeadReplyPayload | null = null;
      let failurePt: string | null = null;
      try {
        const resp = await apiFetch('/api/lead-reply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildLeadReplyRequestBody(facts, configRef.current)),
        });
        const payload = (await resp.json().catch(() => ({}))) as LeadReplyPayload;
        if (!resp.ok) failurePt = payload.error || 'O Claude não respondeu agora.';
        else reply = payload;
      } catch (err) {
        failurePt = err instanceof Error && err.message ? `${err.message}.` : 'Falha de conexão com o Claude.';
      }
      const proposal = finishLeadProposal({
        leadId: lead.id,
        facts,
        config: configRef.current,
        reply,
        failurePt,
      });
      inFlight.current.delete(lead.id);
      setProposals((prev) => {
        const next = { ...prev, [lead.id]: proposal };
        saveProposals(next);
        return next;
      });
      setGenerating((prev) => {
        const next = new Set(prev);
        next.delete(lead.id);
        return next;
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Monta sozinho para os mais novos (3 de cada vez).
  useEffect(() => {
    if (!enabled || !calendarReady) return;
    const candidates = leads
      .filter((l) => !skipIds.has(l.id))
      .slice(0, AUTO_PROPOSALS)
      .filter((l) => !proposals[l.id] && !inFlight.current.has(l.id));
    const room = CONCURRENCY - inFlight.current.size;
    for (const lead of candidates.slice(0, Math.max(0, room))) generate(lead);
  }, [enabled, calendarReady, leads, skipIds, proposals, generating, generate]);

  const updateEnglish = useCallback((leadId: string, english: string) => {
    setProposals((prev) => {
      const current = prev[leadId];
      if (!current) return prev;
      const next = { ...prev, [leadId]: { ...current, english, edited: true } };
      saveProposals(next);
      return next;
    });
  }, []);

  return { proposals, generating, generate, updateEnglish, calendarReady };
}
