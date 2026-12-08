import type { ConfiguracaoOtimizacao } from '@/lib/types';
import { CONFIGURACAO_DEFAULT } from '@/data/index';
import { tenantKey } from '@/lib/tenant';

function somarDias(dataIso: string, dias: number): string {
  const d = new Date(dataIso.slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Data no fuso local, AAAA-MM-DD. */
export function dataLocalIso(data: Date = new Date()): string {
  const y = data.getFullYear();
  const m = String(data.getMonth() + 1).padStart(2, '0');
  const d = String(data.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Desloca o período e as datas de necessidade do exemplo para começar em
 * `novoInicio`, preservando os intervalos entre as datas.
 */
export function deslocarDatasExemplo(
  config: ConfiguracaoOtimizacao,
  novoInicio: string
): ConfiguracaoOtimizacao {
  const base = new Date(config.premissas.inicio_periodo + 'T12:00:00Z').getTime();
  const alvo = new Date(novoInicio + 'T12:00:00Z').getTime();
  const delta = Math.round((alvo - base) / 86_400_000);
  if (!Number.isFinite(delta) || delta === 0) return config;
  return {
    ...config,
    premissas: {
      ...config.premissas,
      inicio_periodo: somarDias(config.premissas.inicio_periodo, delta),
      fim_periodo: somarDias(config.premissas.fim_periodo, delta),
    },
    demandas: config.demandas.map((d) => ({
      ...d,
      data_necessidade: somarDias(d.data_necessidade, delta),
    })),
  };
}

/** Configuração inicial: o exemplo do Itaqui, com o período começando amanhã. */
export function criarConfiguracaoTrial(agora: Date = new Date()): ConfiguracaoOtimizacao {
  const amanha = new Date(agora);
  amanha.setDate(amanha.getDate() + 1);
  const config: ConfiguracaoOtimizacao = {
    ...CONFIGURACAO_DEFAULT,
    premissas: {
      ...CONFIGURACAO_DEFAULT.premissas,
      usar_previsao_mare: true,
    },
  };
  return deslocarDatasExemplo(config, dataLocalIso(amanha));
}

export function salvarConfiguracaoInicialTenant(tenantId: string): void {
  if (typeof window === 'undefined') return;
  const config = criarConfiguracaoTrial();
  localStorage.setItem(tenantKey(tenantId, 'config'), JSON.stringify(config));
}
