import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

/**
 * Cartão com botão Abrir/Fechar (o mesmo jeito do botão "Remark").
 *
 * Fechado: aparece só uma faixa com o título, um resumo curto (contagem) e
 * "Abrir". Aberto: aparece o cartão de sempre, com um botão "Fechar" em cima.
 *
 * O app lembra, neste aparelho, se cada cartão ficou aberto ou fechado
 * (localStorage). Só muda a aparência: o conteúdo do cartão é o mesmo.
 */

const STORAGE_KEY = 'dany_cartoes_abertos_v1';
const EVENTO_ABRIR = 'dany-cartao-abrir';

function lerEstados(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function gravarEstado(id: string, aberto: boolean) {
  try {
    const atual = lerEstados();
    atual[id] = aberto;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(atual));
  } catch {
    // Sem localStorage (modo privado): só não lembra.
  }
}

/** Abre cartões pelo código (ex.: ao abrir um lead, abre o Lead avulso e a Proposta). */
export function abrirCartoes(ids: string[]) {
  ids.forEach((id) => gravarEstado(id, true));
  window.dispatchEvent(new CustomEvent(EVENTO_ABRIR, { detail: ids }));
}

/** Estado aberto/fechado de um cartão, lembrado no aparelho. */
export function useCartaoAberto(id: string, abertoPorPadrao: boolean) {
  const [aberto, setAberto] = useState<boolean>(() => {
    const salvo = lerEstados()[id];
    return typeof salvo === 'boolean' ? salvo : abertoPorPadrao;
  });

  useEffect(() => {
    const onAbrir = (e: Event) => {
      const ids = (e as CustomEvent<string[]>).detail;
      if (Array.isArray(ids) && ids.includes(id)) setAberto(true);
    };
    window.addEventListener(EVENTO_ABRIR, onAbrir);
    return () => window.removeEventListener(EVENTO_ABRIR, onAbrir);
  }, [id]);

  const alternar = useCallback(() => {
    setAberto((v) => {
      gravarEstado(id, !v);
      return !v;
    });
  }, [id]);

  return [aberto, alternar] as const;
}

export interface RecolhivelProps {
  /** Nome único do cartão (para lembrar aberto/fechado). */
  id: string;
  titulo: string;
  /** Resumo curto que aparece no botão (ex.: "3 para mandar"). */
  resumo?: ReactNode;
  icone?: ComponentType<{ className?: string }>;
  abertoPorPadrao?: boolean;
  /** Destaque laranja no botão fechado (ex.: tem coisa nova). */
  alerta?: boolean;
  /** Dentro da aba Calcular a moldura colorida já vem do CalcCard. */
  dentroDeCalcCard?: boolean;
  /** Classes da caixa externa (ex.: lg:col-span-2 numa grade). */
  className?: string;
  children: ReactNode;
}

export default function CartaoRecolhivel({
  id,
  titulo,
  resumo,
  icone: Icone,
  abertoPorPadrao = false,
  alerta = false,
  dentroDeCalcCard = false,
  className = '',
  children,
}: RecolhivelProps) {
  const [aberto, alternar] = useCartaoAberto(id, abertoPorPadrao);

  // O conteúdo continua montado mesmo fechado (só fica escondido). Assim nada
  // que o cartão faz sozinho (buscar dados, rodadas automáticas) para.
  const conteudo = (
    <>
      {aberto ? (
        <div className="recolhivel-topo flex justify-end">
          <button
            type="button"
            onClick={alternar}
            aria-expanded
            aria-label={`Fechar ${titulo}`}
            data-cartao={id}
            className="inline-flex items-center gap-1 h-9 px-3 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:border-[#0B6273] hover:text-[#0B6273]"
          >
            Fechar <span className="recolhivel-topo-titulo hidden sm:inline">{titulo}</span>
            <ChevronUp className="w-5 h-5" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={alternar}
          aria-expanded={false}
          data-cartao={id}
          className={`recolhivel-fechado w-full flex items-center justify-between gap-3 text-left p-4 sm:p-5 ${
            dentroDeCalcCard
              ? ''
              : 'bg-white border border-slate-200/90 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-[#0B6273]/50'
          } ${alerta ? 'recolhivel-alerta' : ''}`}
        >
          <span className="min-w-0">
            <span className="calc-card-title text-lg font-semibold text-slate-900 flex items-center gap-2">
              {Icone && <Icone className="w-5 h-5 text-[#0B6273]" />}
              <span className="min-w-0">{titulo}</span>
            </span>
            {resumo !== undefined && resumo !== null && resumo !== '' && (
              <span
                className={`block text-sm sm:text-base mt-0.5 ${
                  alerta ? 'font-semibold text-orange-800' : 'text-slate-600'
                }`}
              >
                {resumo}
              </span>
            )}
          </span>
          <span className="shrink-0 inline-flex items-center gap-1 h-10 px-3 rounded-xl bg-[#0B6273] text-white text-sm font-semibold">
            Abrir
            <ChevronDown className="w-5 h-5" />
          </span>
        </button>
      )}
      <div className="recolhivel-corpo" hidden={!aberto}>
        {children}
      </div>
    </>
  );

  if (dentroDeCalcCard) return conteudo;
  return <div className={`space-y-2 min-w-0 ${className}`}>{conteudo}</div>;
}
