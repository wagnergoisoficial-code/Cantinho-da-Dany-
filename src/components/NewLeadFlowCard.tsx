import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  CalendarX,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  DollarSign,
  Eraser,
  Inbox,
  Loader2,
  MessagesSquare,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { HouseCondition, LeadInputState, LeadOrigin } from '../types/pricing';
import { LEAD_ORIGIN_OPTIONS } from '../data/defaultPricing';
import {
  validateNegotiationCompliance,
  validatePortugueseCompliance,
} from '../utils/negotiationEngine';
import { countWords } from '../utils/messageBuilder';
import { formatOfficialCityName } from '../utils/cityFormatter';
import { copyTextToClipboard } from '../hooks/useQuoteMessage';
import type { LeadSlotsResult } from '../utils/leadFlow';

export type NewLeadPhase = 'idle' | 'reading' | 'composing' | 'ready' | 'error';

export interface NewLeadResult {
  english: string;
  portuguese: string;
  source: 'claude' | 'padrao';
  /** Por que caiu na mensagem padrão (IA fora do ar, valor errado etc.). */
  fallbackReasonPt: string | null;
  strategyPt: string;
  askPhotos: boolean;
  photoReasonsPt: string[];
  dirtLevel: HouseCondition | 'desconhecido';
  dirtReasonPt: string;
  chosenSlotIds: string[];
  slots: LeadSlotsResult;
  priceLinePt: string;
  serviceLinePt: string;
}

interface NewLeadFlowCardProps {
  text: string;
  onChangeText: (value: string) => void;
  phase: NewLeadPhase;
  errorPt: string | null;
  readSummaryPt: string | null;
  result: NewLeadResult | null;
  input: LeadInputState;
  onChangeInput: (updater: (prev: LeadInputState) => LeadInputState) => void;
  onRun: () => void;
  onRegenerate: () => void;
  onClear: () => void;
  onChangeEnglish: (value: string) => void;
  onApplyDirtLevel: (level: HouseCondition) => void;
  onSendViaChat: (english: string) => void;
  chatBlockedReason: string | null;
  calendarConnected: boolean;
  onConnectCalendar: () => void;
}

const fieldClass =
  'w-full h-11 px-3 rounded-lg border border-red-300 bg-white text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B6273]/25 focus:border-[#0B6273]';

const DIRT_PT: Record<HouseCondition, string> = {
  padrao: 'padrão',
  moderado: 'moderado',
  pesado: 'pesado',
};

const StepRow: React.FC<{
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  tone?: 'ok' | 'warn';
}> = ({ icon, title, children, tone = 'ok' }) => (
  <div className="flex items-start gap-3 py-2.5 border-b border-slate-100 last:border-b-0">
    <div
      className={`mt-0.5 shrink-0 w-7 h-7 rounded-full flex items-center justify-center ${
        tone === 'ok' ? 'bg-[#EAF4F6] text-[#0B6273]' : 'bg-amber-50 text-amber-700'
      }`}
    >
      {icon}
    </div>
    <div className="min-w-0 flex-1">
      <p className="text-xs font-semibold text-slate-500">{title}</p>
      <div className="text-sm text-slate-900">{children}</div>
    </div>
  </div>
);

export const NewLeadFlowCard: React.FC<NewLeadFlowCardProps> = ({
  text,
  onChangeText,
  phase,
  errorPt,
  readSummaryPt,
  result,
  input,
  onChangeInput,
  onRun,
  onRegenerate,
  onClear,
  onChangeEnglish,
  onApplyDirtLevel,
  onSendViaChat,
  chatBlockedReason,
  calendarConnected,
  onConnectCalendar,
}) => {
  const [copied, setCopied] = useState(false);
  const busy = phase === 'reading' || phase === 'composing';

  const missingName = !input.clientName.trim();
  const missingCity = !formatOfficialCityName(input.city);
  const missingOrigin = !input.origin;

  const violations = useMemo(() => {
    if (!result) return [];
    const calendarVerified = result.chosenSlotIds.length > 0;
    const en = validateNegotiationCompliance(result.english, { calendarVerified });
    const pt = validatePortugueseCompliance(result.portuguese, { calendarVerified });
    return Array.from(new Set([...en.violations, ...pt]));
  }, [result]);

  const sendBlocked =
    !result ||
    busy ||
    !result.english.trim() ||
    missingName ||
    missingCity ||
    missingOrigin ||
    violations.length > 0;

  const handleCopy = async () => {
    if (!result || sendBlocked) return;
    await copyTextToClipboard(result.english);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2200);
  };

  const chosenSlots = result
    ? result.slots.slots.filter((s) => result.chosenSlotIds.includes(s.id))
    : [];
  const otherSlots = result
    ? result.slots.slots.filter((s) => !result.chosenSlotIds.includes(s.id))
    : [];

  return (
    <section className="bg-white border-2 border-[#0B6273] rounded-xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Inbox className="w-4 h-4 text-[#0B6273]" />
          <span className="text-xs font-semibold text-[#0B6273]">
            Novo lead: da mensagem à resposta
          </span>
        </div>
        {(text.trim() || result) && (
          <button
            type="button"
            onClick={onClear}
            disabled={busy}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 disabled:opacity-50 py-1"
          >
            <Eraser className="w-3.5 h-3.5" />
            <span>Começar outro lead</span>
          </button>
        )}
      </div>

      <textarea
        aria-label="Mensagem do lead"
        rows={3}
        value={text}
        onChange={(e) => onChangeText(e.target.value)}
        placeholder="Cole aqui a mensagem do lead (nome, telefone, e-mail, quartos, cidade...)"
        className="w-full p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0B6273]/20 focus:border-[#0B6273] resize-y"
      />

      <button
        type="button"
        onClick={onRun}
        disabled={!text.trim() || busy}
        className="w-full inline-flex items-center justify-center gap-2 h-12 px-4 rounded-lg bg-[#0B6273] text-white text-sm font-semibold hover:bg-[#084E5C] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {busy ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>
              {phase === 'reading'
                ? 'Lendo a mensagem…'
                : 'Conferindo preço, agenda e escrevendo…'}
            </span>
          </>
        ) : (
          <>
            <Sparkles className="w-5 h-5" />
            <span>{result ? 'Ler de novo e montar a resposta' : 'Montar a resposta'}</span>
          </>
        )}
      </button>

      {errorPt && (
        <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-xs font-medium text-red-800">
          {errorPt}
        </div>
      )}

      {result && (
        <>
          {/* O que o sistema conferiu */}
          <div className="rounded-lg border border-slate-200 px-3.5">
            <StepRow icon={<CheckCircle2 className="w-4 h-4" />} title="1. Dados do lead">
              {readSummaryPt || 'Campos preenchidos.'}
            </StepRow>
            <StepRow icon={<DollarSign className="w-4 h-4" />} title="2. Preço pela tabela de Ajustes">
              <span className="font-semibold">{result.priceLinePt}</span>
              <span className="block text-xs text-slate-500">{result.serviceLinePt}</span>
            </StepRow>
            <StepRow
              icon={
                result.slots.status === 'ok' ? (
                  <CalendarCheck className="w-4 h-4" />
                ) : (
                  <CalendarX className="w-4 h-4" />
                )
              }
              title={`3. Agenda da Dani (precisa de ${result.slots.durationHours}h livres)`}
              tone={result.slots.status === 'ok' ? 'ok' : 'warn'}
            >
              {result.slots.status === 'ok' ? (
                <div className="space-y-1">
                  {chosenSlots.map((s) => (
                    <p key={s.id}>
                      <span className="font-semibold">{s.pt}</span>{' '}
                      <span className="text-xs text-slate-500">· {s.whyPt}</span>
                    </p>
                  ))}
                  {chosenSlots.length === 0 && (
                    <p className="text-amber-800">A mensagem não oferece dia. Confira o texto.</p>
                  )}
                  {otherSlots.length > 0 && (
                    <p className="text-xs text-slate-500">
                      Outras vagas livres: {otherSlots.map((s) => s.pt).join(' · ')}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p>{result.slots.statusPt}</p>
                  {!calendarConnected && (
                    <button
                      type="button"
                      onClick={onConnectCalendar}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#0B6273] text-[#0B6273] text-xs font-semibold hover:bg-[#EAF4F6]"
                    >
                      <CalendarCheck className="w-4 h-4" />
                      <span>Conectar a agenda</span>
                    </button>
                  )}
                </div>
              )}
            </StepRow>
            <StepRow
              icon={<Camera className="w-4 h-4" />}
              title="4. Fotos e nível de sujeira"
              tone={result.askPhotos ? 'warn' : 'ok'}
            >
              <p>
                {result.askPhotos
                  ? `A mensagem pede fotos${
                      result.photoReasonsPt.length
                        ? ` (${result.photoReasonsPt.join(', ')})`
                        : ''
                    }.`
                  : 'Não precisa pedir fotos.'}
              </p>
              {result.dirtLevel !== 'desconhecido' && (
                <p className="text-xs text-slate-600 mt-0.5">
                  O Claude acha a sujeira <strong>{DIRT_PT[result.dirtLevel]}</strong>
                  {result.dirtReasonPt ? `: ${result.dirtReasonPt}` : '.'}
                  {result.dirtLevel !== input.houseCondition && (
                    <button
                      type="button"
                      onClick={() => onApplyDirtLevel(result.dirtLevel as HouseCondition)}
                      disabled={busy}
                      className="ml-2 font-semibold text-[#0B6273] hover:underline disabled:opacity-50"
                    >
                      Usar {DIRT_PT[result.dirtLevel]} no preço
                    </button>
                  )}
                </p>
              )}
            </StepRow>
          </div>

          {/* Campos que faltam */}
          {(missingName || missingCity || missingOrigin) && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 space-y-2.5">
              <p className="flex items-center gap-2 text-xs font-semibold text-red-700">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Falta isso para liberar o envio (depois toque em Refazer a mensagem):
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {missingName && (
                  <input
                    type="text"
                    aria-label="Nome do cliente"
                    placeholder="Nome do cliente"
                    className={fieldClass}
                    onBlur={(e) => {
                      const value = e.target.value.trim();
                      if (value) onChangeInput((prev) => ({ ...prev, clientName: value }));
                    }}
                  />
                )}
                {missingCity && (
                  <input
                    type="text"
                    aria-label="Cidade"
                    placeholder="Cidade"
                    className={fieldClass}
                    onBlur={(e) => {
                      const value = e.target.value.trim();
                      if (value) onChangeInput((prev) => ({ ...prev, city: value }));
                    }}
                  />
                )}
                {missingOrigin && (
                  <select
                    aria-label="Origem do lead"
                    value=""
                    className={fieldClass}
                    onChange={(e) =>
                      onChangeInput((prev) => ({
                        ...prev,
                        origin: e.target.value as LeadOrigin,
                      }))
                    }
                  >
                    <option value="">Origem do lead...</option>
                    {LEAD_ORIGIN_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}

          {/* Mensagem */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#0B6273]">
                5. Mensagem para a cliente (inglês, pode editar)
              </h3>
              <span className="text-xs text-slate-500">
                {result.source === 'claude' ? 'Escrita pelo Claude' : 'Mensagem padrão'} ·{' '}
                {countWords(result.english)} palavras
              </span>
            </div>
            {result.fallbackReasonPt && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {result.fallbackReasonPt}
              </p>
            )}
            <textarea
              aria-label="Mensagem em inglês"
              rows={8}
              value={result.english}
              onChange={(e) => onChangeEnglish(e.target.value)}
              className="w-full p-3.5 rounded-lg border border-slate-200 bg-slate-50/60 text-sm text-slate-900 leading-relaxed focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0B6273]/20 focus:border-[#0B6273] resize-y"
            />
            <div className="rounded-lg bg-white border border-dashed border-slate-300 p-3">
              <p className="text-xs font-semibold text-slate-500 mb-1">Tradução (só para você)</p>
              <p className="text-sm text-slate-700 whitespace-pre-wrap">{result.portuguese}</p>
            </div>
            {result.strategyPt && (
              <p className="text-xs text-slate-500">Por que assim: {result.strategyPt}</p>
            )}
          </div>

          {violations.length > 0 && (
            <div className="p-2.5 rounded-lg bg-red-50 border border-red-300 text-xs font-semibold text-red-700 space-y-1">
              {violations.map((v) => (
                <div key={v} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{v}</span>
                </div>
              ))}
            </div>
          )}

          {/* Ações */}
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => onSendViaChat(result.english)}
              disabled={sendBlocked || Boolean(chatBlockedReason)}
              className="w-full inline-flex items-center justify-center gap-2 h-12 px-4 rounded-lg bg-[#0C232B] text-white text-sm font-semibold hover:bg-[#123844] disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed transition-colors"
            >
              <MessagesSquare className="w-5 h-5" />
              <span>Enviar pelo chat (número da empresa)</span>
            </button>
            <p className="text-xs text-slate-500">
              {chatBlockedReason && !sendBlocked
                ? chatBlockedReason
                : 'Salva o lead no histórico e abre a conversa com o texto pronto. Nada sai sem você clicar em Enviar SMS e Confirmar.'}
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onRegenerate}
              disabled={busy}
              className="inline-flex items-center justify-center gap-2 h-11 px-4 rounded-lg border border-[#0B6273] text-[#0B6273] bg-white text-sm font-semibold hover:bg-[#EAF4F6] disabled:opacity-50"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Refazer a mensagem</span>
            </button>
            <button
              type="button"
              onClick={handleCopy}
              disabled={sendBlocked}
              className="inline-flex items-center justify-center gap-2 h-11 px-4 rounded-lg border border-slate-300 text-slate-700 bg-white text-sm font-semibold hover:bg-slate-50 disabled:text-slate-400 disabled:cursor-not-allowed"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Copiado' : 'Copiar mensagem'}</span>
            </button>
          </div>
        </>
      )}
    </section>
  );
};
