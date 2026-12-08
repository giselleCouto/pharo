/**
 * ══════════════════════════════════════════════════════════════════════════
 *  CARGA RECUPERÁVEL POR JANELA — PHAROS
 * ══════════════════════════════════════════════════════════════════════════
 *
 *  Com a folga sob a quilha fixa, o que muda de uma escala para outra é a maré.
 *  Para cada dia local (hora de Brasília), o calado máximo possível é o da
 *  melhor hora do dia: o menor, entre os trechos do acesso, de
 *  profundidade + maré − folga vigente − margem meteorológica.
 *
 *  Semana = segunda a domingo (hora de Brasília). Numa janela, os centímetros
 *  recuperáveis são quanto o calado da janela passa do calado do PIOR dia da
 *  mesma semana; multiplicados pelo fator do navio (TPC em t/cm, TEU/cm ou
 *  contêineres/cm — unidades, não TEU)
 *  dão a carga a mais que a janela permite embarcar.
 *
 *  Só maré astronômica: sem vento, sem lama fluida, sem decisão da praticagem.
 * ══════════════════════════════════════════════════════════════════════════
 */

import type { JanelaMare, Navio } from './types';
import { preverMareHarmonico, caladoPossivelSerie, dataLocalBrasilia, type AcessoPorto } from './tideEngine';

const DIA_MS = 86_400_000;

/** Meia-noite local (Brasília, UTC−3) do dia AAAA-MM-DD, em ms. */
function inicioDia(data: string): number {
  return Date.parse(`${data}T00:00:00-03:00`);
}

function somarDias(data: string, n: number): string {
  return new Date(Date.parse(`${data}T12:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);
}

/** Segunda-feira da semana (seg–dom) que contém o dia AAAA-MM-DD. */
export function segundaDaSemana(data: string): string {
  const dow = new Date(`${data}T12:00:00Z`).getUTCDay(); // 0 = domingo
  return somarDias(data, -((dow + 6) % 7));
}

export interface DiaCalado {
  data: string;               // AAAA-MM-DD (Brasília)
  altura_max_m: number;       // maior altura da maré astronômica no dia (sobre o ZH)
  calado_max_m: number;       // maior calado possível no dia (trechos, folga, enchente)
}

/**
 * Maior altura de maré e maior calado possível de cada dia local, de `inicio` a
 * `fim` (inclusive). Passo padrão de 30 min, o mesmo do restante do PHAROS.
 */
export function caladoMaximoDiario(
  portoId: string,
  inicio: string,
  fim: string,
  acesso?: AcessoPorto,
  margemSeg = 0.50,
  margemMet = 0.50,
  passoMin = 30,
): DiaCalado[] {
  const t0 = inicioDia(inicio);
  const dias = Math.round((inicioDia(fim) - t0) / DIA_MS) + 1;
  if (dias <= 0) return [];
  const pontos = preverMareHarmonico(portoId, new Date(t0), dias, passoMin);
  const serie = caladoPossivelSerie(portoId, pontos, acesso, margemSeg, margemMet);
  const out: DiaCalado[] = [];
  const porData = new Map<string, DiaCalado>();
  pontos.forEach((p, i) => {
    const data = dataLocalBrasilia(Date.parse(p.dt));
    let d = porData.get(data);
    if (!d) {
      d = { data, altura_max_m: -Infinity, calado_max_m: -Infinity };
      porData.set(data, d);
      out.push(d);
    }
    d.altura_max_m = Math.max(d.altura_max_m, p.altura_m);
    if (!serie[i].bloqueado_enchente) d.calado_max_m = Math.max(d.calado_max_m, serie[i].calado_m);
  });
  for (const d of out) {
    d.altura_max_m = +d.altura_max_m.toFixed(3);
    d.calado_max_m = +d.calado_max_m.toFixed(3);
  }
  return out;
}

export interface SemanaCalado {
  segunda: string;            // AAAA-MM-DD
  domingo: string;
  dias: number;               // dias da semana dentro do período
  completa: boolean;          // os 7 dias estão no período
  melhor_dia: string;
  pior_dia: string;
  calado_max_m: number;       // calado do melhor dia
  calado_min_m: number;       // calado do pior dia
  diferenca_cm: number;       // melhor − pior dia
}

/** Agrupa os dias em semanas de segunda a domingo e mede a diferença melhor − pior dia. */
export function variacaoSemanal(diarios: DiaCalado[], campo: 'calado_max_m' | 'altura_max_m' = 'calado_max_m'): SemanaCalado[] {
  const grupos = new Map<string, DiaCalado[]>();
  for (const d of diarios) {
    const k = segundaDaSemana(d.data);
    (grupos.get(k) ?? grupos.set(k, []).get(k)!).push(d);
  }
  return [...grupos.entries()].map(([segunda, ds]) => {
    let melhor = ds[0], pior = ds[0];
    for (const d of ds) {
      if (d[campo] > melhor[campo]) melhor = d;
      if (d[campo] < pior[campo]) pior = d;
    }
    return {
      segunda,
      domingo: somarDias(segunda, 6),
      dias: ds.length,
      completa: ds.length === 7,
      melhor_dia: melhor.data,
      pior_dia: pior.data,
      calado_max_m: melhor[campo],
      calado_min_m: pior[campo],
      diferenca_cm: +((melhor[campo] - pior[campo]) * 100).toFixed(1),
    };
  });
}

/** Fator de carga do navio por centímetro de calado. */
export interface FatorCarga {
  valor: number;
  /** 't' = toneladas (TPC); 'TEU'; 'conteiner' = contêineres (unidades, ex.: reefers de 40 pés). */
  unidade: 't' | 'TEU' | 'conteiner';
}

export const ROTULO_FATOR: Record<FatorCarga['unidade'], string> = {
  t: 't/cm',
  TEU: 'TEU/cm',
  conteiner: 'contêineres/cm',
};

/** Contêineres/cm, TEU/cm (navio de contêiner) ou TPC (t/cm). Sem fator: undefined. */
export function fatorCargaNavio(navio?: Pick<Navio, 'tpc_t_cm' | 'teu_por_cm' | 'conteineres_por_cm' | 'unidade_carga'>): FatorCarga | undefined {
  if (!navio) return undefined;
  if (navio.conteineres_por_cm) return { valor: navio.conteineres_por_cm, unidade: 'conteiner' };
  if (navio.teu_por_cm && (navio.unidade_carga === 'TEU' || !navio.tpc_t_cm)) return { valor: navio.teu_por_cm, unidade: 'TEU' };
  if (navio.tpc_t_cm) return { valor: navio.tpc_t_cm, unidade: 't' };
  return undefined;
}

export function formatarCarga(qtd: number, fator: FatorCarga): string {
  const n = Math.round(qtd);
  const txt = n.toLocaleString('pt-BR');
  if (fator.unidade === 'TEU') return `${txt} TEU`;
  if (fator.unidade === 'conteiner') return `${txt} ${n === 1 ? 'contêiner' : 'contêineres'}`;
  return `${txt} t`;
}

export interface JanelaComCarga {
  janela: JanelaMare;
  semana: string;              // segunda-feira da semana da janela
  pior_calado_semana_m: number;
  pior_dia_semana: string;
  cm_a_mais: number;           // calado da janela − pior dia da semana (cm, ≥ 0)
  carga_a_mais?: number;       // cm_a_mais × fator (t, TEU ou contêineres)
}

/**
 * Para cada janela, quantos centímetros ela dá a mais que o pior dia da sua
 * semana (seg–dom) e quanto de carga isso representa. As semanas são calculadas
 * inteiras, mesmo que a lista de janelas cubra só parte delas.
 */
export function cargaRecuperavelPorJanela(
  portoId: string,
  janelas: JanelaMare[],
  acesso?: AcessoPorto,
  margemSeg = 0.50,
  margemMet = 0.50,
  fator?: FatorCarga,
): JanelaComCarga[] {
  if (!janelas.length) return [];
  const datas = janelas.map(j => dataLocalBrasilia(Date.parse(j.inicio))).sort();
  const ini = segundaDaSemana(datas[0]);
  const fim = somarDias(segundaDaSemana(datas[datas.length - 1]), 6);
  const semanas = new Map(
    variacaoSemanal(caladoMaximoDiario(portoId, ini, fim, acesso, margemSeg, margemMet)).map(s => [s.segunda, s]),
  );
  return janelas.map(j => {
    const semana = segundaDaSemana(dataLocalBrasilia(Date.parse(j.inicio)));
    const s = semanas.get(semana);
    const pior = s?.calado_min_m ?? j.calado_max_disponivel_m;
    const cm = Math.max(0, Math.round((j.calado_max_disponivel_m - pior) * 100));
    return {
      janela: j,
      semana,
      pior_calado_semana_m: +pior.toFixed(2),
      pior_dia_semana: s?.pior_dia ?? '',
      cm_a_mais: cm,
      carga_a_mais: fator ? cm * fator.valor : undefined,
    };
  });
}
