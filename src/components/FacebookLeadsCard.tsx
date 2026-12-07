import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarCheck,
  CalendarX,
  Camera,
  Clock,
  DollarSign,
  Facebook,
  FlaskConical,
  Loader2,
  MessagesSquare,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { askNotificationPermission, notificationsSupported } from '../utils/newLeadAlert';
import { FacebookLeadsState } from '../hooks/useFacebookLeads';
import { LeadProposalsState } from '../hooks/useLeadProposals';
import { cityFromZip, FacebookLead, formatLeadAge } from '../utils/facebookLeads';
import { LeadProposal } from '../utils/leadProposal';
import { isTestLead } from '../utils/testLead';
import {
  buildFirstSmsDraft,
  formatUsPhone,
  normalizeUsPhone,
  SmsThread,
} from '../utils/smsInbox';
import { smsWindowNow, SmsWindowState } from '../utils/smsWindow';
import {
  validateNegotiationCompliance,
  validatePortugueseCompliance,
} from '../utils/negotiationEngine';
import { countWords } from '../utils/messageBuilder';

interface FacebookLeadsCardProps {
  state: FacebookLeadsState;
  proposals: LeadProposalsState;
  /** Conversas do Twilio (para saber se o lead já recebeu mensagem ou pediu STOP). */
  threads: SmsThread[];
  smsReady: boolean;
  calendarConnected: boolean;
  onConnectCalendar: () => void;
  /** Envia a primeira mensagem (o botão já passou pela confirmação). */
  onSend: (lead: FacebookLead, proposal: LeadProposal, body: string) => Promise<void>;
  /** Abre o lead na calculadora (cartão Novo lead) para ajustar. */
  onAdjust: (lead: FacebookLead) => void;
  onOpenConversation: (phone: string) => void;
}

const MAX_VISIBLE = 10;

/** Cria um lead fictício só neste aparelho, para treinar o fluxo. */
const CreateTestLeadButton: React.FC<{ onCreate: () => void }> = ({ onCreate }) => (
  <button
    type="button"
    onClick={onCreate}
    title="Cria o lead fictício 'Teste Cliente' só neste aparelho. Nenhum SMS é enviado para ele."
    className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline"
  >
    <FlaskConical className="w-3.5 h-3.5" />
    Lead de teste
  </button>
);

/** Botão para o navegador deixar mostrar "Lead novo" na tela (só aparece se ainda não pediu). */
const EnableNotificationsButton: React.FC = () => {
  const [permission, setPermission] = useState(() =>
    notificationsSupported() ? Notification.permission : 'unsupported'
  );
  if (permission !== 'default') return null;
  return (
    <button
      type="button"
      onClick={async () => setPermission(await askNotificationPermission())}
      title="Mostra um aviso na tela quando chegar lead novo (com o app aberto)"
      className="inline-flex items-center gap-1 font-medium text-[#0B6273] hover:underline"
    >
      <Bell className="w-3.5 h-3.5" />
      Ativar aviso
    </button>
  );
};

function useSmsWindow(): SmsWindowState {
  const [state, setState] = useState(() => smsWindowNow());
  useEffect(() => {
    const t = window.setInterval(() => setState(smsWindowNow()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return state;
}

function minutesAgo(iso: string | null): string {
  if (!iso) return '';
  return formatLeadAge(iso) || '';
}

/**
 * Leads novos do formulário instantâneo do Facebook, cada um com a proposta
 * pronta. Nada sai sem Enviar + Confirmar; o servidor confere de novo
 * horário, STOP e duplicado no Twilio antes de mandar.
 */
export const FacebookLeadsCard: React.FC<FacebookLeadsCardProps> = (props) => {
  const { state, proposals, threads } = props;
  const [showAll, setShowAll] = useState(false);
  const { configured, pending, loading, error, refresh, lastFetchedAt } = state;
  const smsWindow = useSmsWindow();
  const threadByPhone = useMemo(() => new Map(threads.map((t) => [t.phone, t])), [threads]);

  // Ainda não ligado no servidor: não ocupa espaço na tela da Dani.
  if (configured !== true && !pending.some(isTestLead)) return null;

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="calc-card-title flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Facebook className="w-5 h-5 text-[#1877F2]" />
        Leads novos
        {pending.length > 0 && (
          <span className="min-w-6 h-6 px-2 inline-flex items-center justify-center rounded-full bg-[#1877F2] text-white text-xs font-bold">
            {pending.length}
          </span>
        )}
      </p>
      <span className="flex items-center gap-3 text-xs text-slate-500">
        {lastFetchedAt && <span>Última busca: {minutesAgo(lastFetchedAt)}</span>}
        <CreateTestLeadButton onCreate={state.createTestLead} />
        <EnableNotificationsButton />
        <button
          type="button"
          onClick={() => void refresh(true)}
          disabled={loading}
          className="inline-flex items-center gap-1 font-medium text-[#0B6273] hover:underline disabled:opacity-50"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Atualizar
        </button>
      </span>
    </div>
  );

  const errorBox = error && (
    <p role="alert" className="text-xs font-semibold text-red-700 bg-red-50 border border-red-300 rounded-lg px-3 py-2">
      Não consegui ler todos os leads: {error}
    </p>
  );

  if (pending.length === 0) {
    return (
      <section className="space-y-2 px-4 py-3 rounded-xl border border-slate-200 bg-white">
        {header}
        {errorBox || <p className="text-xs text-slate-500">Nenhum agora (Facebook e site). A lista confere a cada 2 minutos.</p>}
      </section>
    );
  }

  const visible = showAll ? pending : pending.slice(0, MAX_VISIBLE);

  return (
    <section
      aria-label="Leads novos do Facebook e do site"
      className="bg-white border-2 border-[#1877F2]/70 rounded-xl p-3 sm:p-5 space-y-3"
    >
      {header}
      {errorBox}
      {!smsWindow.allowed && (
        <p className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <Clock className="w-4 h-4 shrink-0 mt-0.5" />
          {smsWindow.reasonPt} Dá para conferir e editar agora e enviar depois.
        </p>
      )}
      <ul className="space-y-3">
        {visible.map((lead) => {
          const phone = normalizeUsPhone(lead.phone);
          return (
            <LeadRow
              key={lead.id}
              lead={lead}
              phone={phone}
              thread={phone ? threadByPhone.get(phone) ?? null : null}
              proposal={proposals.proposals[lead.id] ?? null}
              generating={proposals.generating.has(lead.id)}
              smsWindow={smsWindow}
              parent={props}
            />
          );
        })}
      </ul>
      {pending.length > MAX_VISIBLE && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="text-xs font-medium text-[#0B6273] hover:underline"
        >
          {showAll ? 'Mostrar menos' : `Ver mais (${pending.length - MAX_VISIBLE})`}
        </button>
      )}
    </section>
  );
};

const Row: React.FC<{
  icon: React.ReactNode;
  title: string;
  tone?: 'ok' | 'warn';
  children: React.ReactNode;
}> = ({ icon, title, tone = 'ok', children }) => (
  <div className="flex items-start gap-2.5 py-2 border-b border-slate-100 last:border-b-0">
    <span
      className={`mt-0.5 shrink-0 w-6 h-6 rounded-full flex items-center justify-center ${
        tone === 'ok' ? 'bg-[#EAF4F6] text-[#0B6273]' : 'bg-amber-50 text-amber-700'
      }`}
    >
      {icon}
    </span>
    <div className="min-w-0 flex-1">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      <div className="text-sm text-slate-900">{children}</div>
    </div>
  </div>
);

const LeadRow: React.FC<{
  lead: FacebookLead;
  phone: string;
  thread: SmsThread | null;
  proposal: LeadProposal | null;
  generating: boolean;
  smsWindow: SmsWindowState;
  parent: FacebookLeadsCardProps;
}> = ({ lead, phone, thread, proposal, generating, smsWindow, parent }) => {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const place = [lead.city || cityFromZip(lead.zip), lead.zip].filter(Boolean).join(' ');
  const lastOut = thread
    ? [...thread.messages].reverse().find((m) => m.direction === 'out') ?? null
    : null;
  const alreadyMessaged = Boolean(lastOut);
  const consent = lead.consent;
  const isTest = isTestLead(lead);

  const violations = useMemo(() => {
    if (!proposal) return [];
    const calendarVerified = proposal.chosenSlotIds.length > 0;
    const en = validateNegotiationCompliance(proposal.english, { calendarVerified });
    const pt = proposal.edited ? [] : validatePortugueseCompliance(proposal.portuguese, { calendarVerified });
    return Array.from(new Set([...en.violations, ...pt]));
  }, [proposal]);

  const blockedReason: string | null = isTest
    ? 'Lead de teste: o envio de SMS fica bloqueado (nenhuma mensagem sai).'
    : !parent.smsReady
    ? 'O chat SMS ainda não está ligado no servidor (Twilio).'
    : !phone
    ? 'Telefone inválido. Ajuste na calculadora.'
    : thread?.optedOut
    ? 'Esta pessoa pediu para não receber SMS (STOP). Envio bloqueado.'
    : !proposal || generating
    ? 'Montando a proposta…'
    : !proposal.english.trim()
    ? 'A mensagem está vazia.'
    : violations.length > 0
    ? 'Corrija os avisos em vermelho antes de enviar.'
    : !smsWindow.allowed
    ? smsWindow.reasonPt
    : null;

  const finalBody = proposal ? buildFirstSmsDraft(proposal.english, true) : '';

  const handleSend = async () => {
    if (!proposal || blockedReason) return;
    setSending(true);
    setSendError(null);
    try {
      await parent.onSend(lead, proposal, finalBody);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'O SMS não foi enviado.');
      setConfirming(false);
    } finally {
      setSending(false);
    }
  };

  const dismiss = isTest ? (
    <button
      type="button"
      onClick={parent.state.removeTestLead}
      aria-label="Apagar lead de teste"
      title="Apagar lead de teste"
      className="shrink-0 p-1.5 rounded-md text-amber-700 hover:text-red-700 hover:bg-amber-100"
    >
      <Trash2 className="w-4 h-4" />
    </button>
  ) : (
    <button
      type="button"
      onClick={() => parent.state.mark(lead.id, 'dispensado')}
      aria-label={`Dispensar lead ${lead.name || ''}`.trim()}
      title="Dispensar (some da lista neste aparelho)"
      className="shrink-0 p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
    >
      <X className="w-4 h-4" />
    </button>
  );

  const who = (
    <div className="min-w-0">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-900 min-w-0">
        <span className="truncate">{lead.name || lead.phone || 'Sem nome'}</span>
        {isTest ? (
          <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-200 text-amber-900">
            TESTE
          </span>
        ) : (
          <span
            className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
              lead.origin === 'site' ? 'bg-emerald-50 text-emerald-800' : 'bg-[#1877F2]/10 text-[#1877F2]'
            }`}
          >
            {lead.origin === 'site' ? `Site · ${lead.originLabel || 'Formulário'}` : 'Facebook'}
          </span>
        )}
      </p>
      <p className="text-xs text-slate-600">
        {[phone ? formatUsPhone(phone) : 'telefone inválido', place || 'cidade não informada', formatLeadAge(lead.createdAt)]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {isTest && (
        <p className="text-[11px] font-medium text-amber-800">
          Lead fictício, só neste aparelho. Nenhum SMS é enviado para ele.
        </p>
      )}
      {!isTest && (lead.adName || lead.formName) && (
        <p className="text-[11px] text-slate-400 truncate">Anúncio: {lead.adName || lead.formName}</p>
      )}
    </div>
  );

  // Já respondido (por outro aparelho ou antes de existir a lista).
  if (alreadyMessaged && lastOut) {
    return (
      <li className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
        <div className="flex items-start justify-between gap-2">
          {who}
          {dismiss}
        </div>
        <p className="mt-1.5 text-xs text-emerald-800">
          Já recebeu SMS {formatLeadAge(lastOut.at)}. Para não mandar duas vezes, continue pela conversa.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => parent.onOpenConversation(phone)}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-[#0B6273] text-white text-xs font-semibold"
          >
            <MessagesSquare className="w-4 h-4" /> Ver conversa
          </button>
          <button
            type="button"
            onClick={() => parent.state.mark(lead.id, 'enviado')}
            className="h-9 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 bg-white"
          >
            Tirar da lista
          </button>
        </div>
      </li>
    );
  }

  const chosen = proposal ? proposal.slots.slots.filter((s) => proposal.chosenSlotIds.includes(s.id)) : [];

  return (
    <li
      className={`rounded-xl border p-3 sm:p-4 space-y-2 ${
        isTest ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        {who}
        {dismiss}
      </div>

      {consent?.asked && consent.accepted === false && (
        <p className="flex items-start gap-2 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          Esta pessoa NÃO marcou a caixa de consentimento do formulário. Prefira ligar.
        </p>
      )}

      {!proposal ? (
        <div className="flex flex-wrap items-center gap-2">
          {generating ? (
            <span className="inline-flex items-center gap-2 text-xs text-slate-600">
              <Loader2 className="w-4 h-4 animate-spin" /> Conferindo preço, agenda e escrevendo…
            </span>
          ) : (
            <button
              type="button"
              onClick={() => parent.proposals.generate(lead)}
              className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#0B6273] text-white text-sm font-semibold"
            >
              <Sparkles className="w-4 h-4" /> Montar proposta
            </button>
          )}
          <button
            type="button"
            onClick={() => parent.onAdjust(lead)}
            className="inline-flex items-center gap-1.5 h-10 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
          >
            <SlidersHorizontal className="w-4 h-4" /> Abrir na calculadora
          </button>
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-slate-200 px-3">
            <Row
              icon={<Sparkles className="w-3.5 h-3.5" />}
              title="O que pediu"
              tone={proposal.priceKnown ? 'ok' : 'warn'}
            >
              <div className="flex flex-wrap gap-1.5">
                {proposal.askedPt.map((item) => (
                  <span
                    key={item.labelPt}
                    className={`text-xs px-2 py-0.5 rounded-full border ${
                      item.valuePt
                        ? 'border-slate-200 bg-slate-50 text-slate-700'
                        : 'border-amber-300 bg-amber-50 text-amber-800'
                    }`}
                  >
                    {item.labelPt}: {item.valuePt ?? 'não informado'}
                  </span>
                ))}
              </div>
            </Row>
            <Row
              icon={<DollarSign className="w-3.5 h-3.5" />}
              title="Preço (tabela de Ajustes)"
              tone={proposal.priceKnown ? 'ok' : 'warn'}
            >
              {proposal.priceKnown ? (
                <>
                  <span className="font-semibold">{proposal.priceLinePt}</span>
                  <span className="block text-xs text-slate-500">{proposal.serviceLinePt}</span>
                </>
              ) : (
                <span className="text-amber-800">
                  Sem preço: a cliente não informou {proposal.missingPt.join(' e ')}. A mensagem pergunta isso.
                </span>
              )}
            </Row>
            <Row
              icon={chosen.length > 0 ? <CalendarCheck className="w-3.5 h-3.5" /> : <CalendarX className="w-3.5 h-3.5" />}
              title="Vaga na agenda"
              tone={chosen.length > 0 ? 'ok' : 'warn'}
            >
              {chosen.length > 0 ? (
                chosen.map((s) => (
                  <p key={s.id}>
                    <span className="font-semibold">{s.pt}</span>{' '}
                    <span className="text-xs text-slate-500">· {s.whyPt}</span>
                  </p>
                ))
              ) : (
                <div className="space-y-1">
                  <p>
                    {proposal.priceKnown && proposal.slots.status === 'disconnected'
                      ? 'Agenda não conferida. A mensagem pergunta o melhor dia, sem prometer.'
                      : proposal.slots.statusPt}
                  </p>
                  {proposal.priceKnown && !parent.calendarConnected && (
                    <button
                      type="button"
                      onClick={parent.onConnectCalendar}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#0B6273] text-[#0B6273] text-xs font-semibold"
                    >
                      <CalendarCheck className="w-3.5 h-3.5" /> Conectar a agenda
                    </button>
                  )}
                </div>
              )}
            </Row>
            <Row
              icon={<Camera className="w-3.5 h-3.5" />}
              title="Fotos"
              tone={proposal.askPhotos ? 'warn' : 'ok'}
            >
              {proposal.askPhotos
                ? `Pede fotos${proposal.photoReasonsPt.length ? ` (${proposal.photoReasonsPt.join(', ')})` : ''}.`
                : proposal.priceKnown
                ? 'Não precisa pedir fotos.'
                : 'Decidir depois de saber o tamanho da casa.'}
            </Row>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#0B6273]">Mensagem (inglês, pode editar)</p>
              <span className="text-[11px] text-slate-500">
                {proposal.source === 'claude' ? 'Claude' : 'Mensagem padrão'} · {countWords(proposal.english)} palavras ·
                montada {formatLeadAge(proposal.generatedAt)}
              </span>
            </div>
            {proposal.fallbackReasonPt && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                {proposal.fallbackReasonPt}
              </p>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
              <textarea
                aria-label={`Mensagem em inglês para ${lead.name || 'o lead'}`}
                rows={5}
                value={proposal.english}
                onChange={(e) => {
                  parent.proposals.updateEnglish(lead.id, e.target.value);
                  setConfirming(false);
                }}
                className="w-full p-3 rounded-lg border border-slate-200 bg-slate-50/60 text-sm text-slate-900 leading-relaxed focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0B6273]/20 focus:border-[#0B6273] resize-y"
              />
              <div className="rounded-lg border border-dashed border-slate-300 p-3">
                <p className="text-[11px] font-semibold text-slate-500 mb-1">
                  Tradução (só para você){proposal.edited ? ' · texto editado, a tradução é da versão original' : ''}
                </p>
                <p className="text-sm text-slate-700 whitespace-pre-wrap">{proposal.portuguese}</p>
              </div>
            </div>
          </div>

          {violations.length > 0 && (
            <ul className="text-xs font-semibold text-red-700 bg-red-50 border border-red-300 rounded-lg p-2.5 space-y-0.5">
              {violations.map((v) => (
                <li key={v} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {v}
                </li>
              ))}
            </ul>
          )}
          {sendError && (
            <p role="alert" className="text-xs font-semibold text-red-700 bg-red-50 border border-red-300 rounded-lg p-2.5">
              {sendError}
            </p>
          )}

          {confirming && !blockedReason ? (
            <div className="rounded-lg border-2 border-emerald-500 bg-emerald-50/60 p-3 space-y-2">
              <p className="text-xs font-semibold text-emerald-900">
                Vai sair assim, pelo número da empresa, para {formatUsPhone(phone)}:
              </p>
              <p className="text-sm text-slate-800 whitespace-pre-wrap bg-white rounded-md border border-emerald-200 p-2.5">
                {finalBody}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleSend()}
                  disabled={sending}
                  className="inline-flex items-center gap-2 h-11 px-5 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-60"
                >
                  {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  {sending ? 'Enviando…' : 'Confirmar envio'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  disabled={sending}
                  className="h-11 px-4 rounded-lg text-sm text-slate-600 hover:bg-slate-100"
                >
                  Voltar
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSendError(null);
                    setConfirming(true);
                  }}
                  disabled={Boolean(blockedReason)}
                  className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 h-11 px-4 rounded-lg bg-[#0C232B] text-white text-sm font-semibold hover:bg-[#123844] disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
                >
                  <Send className="w-4 h-4" /> Enviar
                </button>
                <button
                  type="button"
                  onClick={() => parent.proposals.generate(lead, true)}
                  disabled={generating}
                  className="inline-flex items-center justify-center gap-1.5 h-11 px-3 rounded-lg border border-[#0B6273] text-[#0B6273] text-xs font-semibold disabled:opacity-50"
                >
                  {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                  Refazer
                </button>
                <button
                  type="button"
                  onClick={() => parent.onAdjust(lead)}
                  className="inline-flex items-center justify-center gap-1.5 h-11 px-3 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold"
                >
                  <SlidersHorizontal className="w-4 h-4" /> Ajustar
                </button>
                <button
                  type="button"
                  onClick={() => parent.state.mark(lead.id, 'dispensado')}
                  className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 h-11 px-3 rounded-lg border border-slate-200 text-slate-500 text-xs font-semibold"
                >
                  <X className="w-4 h-4" /> Dispensar
                </button>
              </div>
              {blockedReason && !generating && (
                <p className="text-xs text-slate-600">{blockedReason}</p>
              )}
            </div>
          )}
        </>
      )}
    </li>
  );
};
