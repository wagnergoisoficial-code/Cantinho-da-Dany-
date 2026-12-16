import React, { useEffect, useState } from 'react';
import { Bot, PauseCircle, PlayCircle } from 'lucide-react';
import { apiFetch } from '../utils/apiClient';

/**
 * Botão "Pausar agente" direto na conversa (caso Ennio, 2026-12-16).
 * Pausado: o robô não responde, não faz seguimento, não manda aviso e a IA não liga
 * para este número até alguém clicar "Ligar agente". Funciona com ou sem ficha de lead.
 */
export function AgentPauseButton({ phone }: { phone: string }) {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setPaused(null);
    setError('');
    apiFetch(`/api/autopilot/contact-pause?phone=${encodeURIComponent(phone)}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) throw new Error(data.error || 'Não consegui ler o agente.');
        setPaused(Boolean(data.paused));
      })
      .catch((err) => alive && setError(err instanceof Error ? err.message : 'Erro.'));
    return () => {
      alive = false;
    };
  }, [phone]);

  const toggle = async () => {
    if (paused === null || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch('/api/autopilot/contact-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, paused: !paused }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Não consegui mudar o agente.');
      setPaused(Boolean(data.paused));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro.');
    } finally {
      setBusy(false);
    }
  };

  if (paused === null && !error) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-slate-400">
        <Bot className="w-3.5 h-3.5" /> agente…
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={toggle}
        disabled={busy || paused === null}
        className={
          paused
            ? 'inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-semibold hover:bg-emerald-100 disabled:opacity-50'
            : 'inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rose-300 bg-rose-50 text-rose-800 text-xs font-semibold hover:bg-rose-100 disabled:opacity-50'
        }
        title={
          paused
            ? 'Agente pausado: nenhuma mensagem automática, seguimento ou ligação de IA para esta conversa.'
            : 'Pausar o agente só nesta conversa: a Dany responde.'
        }
      >
        {paused ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
        {busy ? 'Salvando…' : paused ? 'Agente pausado · Ligar agente' : 'Pausar agente'}
      </button>
      {error && <span className="text-xs text-rose-700">{error}</span>}
    </span>
  );
}
