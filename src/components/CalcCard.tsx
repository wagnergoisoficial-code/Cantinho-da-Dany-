import type { ComponentType, ReactNode } from 'react';
import CartaoRecolhivel from './CartaoRecolhivel';

/**
 * Moldura colorida de um cartão da aba Calcular.
 * Só muda a aparência: cada cartão ganha uma faixa de cor no topo e um
 * fundo levemente colorido, para ficar fácil separar um do outro.
 * O estilo fica em index.css (.calc-card / .calc-easy).
 */
export type CalcCardTone =
  | 'laranja'
  | 'rosa'
  | 'roxo'
  | 'azul'
  | 'verde'
  | 'amarelo'
  | 'petroleo'
  | 'indigo';

export interface CalcCardRecolher {
  id: string;
  titulo: string;
  resumo?: ReactNode;
  icone?: ComponentType<{ className?: string }>;
  abertoPorPadrao?: boolean;
  alerta?: boolean;
}

/**
 * Com `recolher`, o cartão ganha o botão Abrir/Fechar (ver CartaoRecolhivel).
 */
export default function CalcCard({
  tone,
  recolher,
  className = '',
  children,
}: {
  tone: CalcCardTone;
  recolher?: CalcCardRecolher;
  /** Classes extras da caixa (ex.: ordem no celular). */
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`calc-card ${className}`.trim()} data-tone={tone}>
      {recolher ? (
        <CartaoRecolhivel {...recolher} dentroDeCalcCard>
          {children}
        </CartaoRecolhivel>
      ) : (
        children
      )}
    </div>
  );
}
