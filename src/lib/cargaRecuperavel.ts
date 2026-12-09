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

import type { JanelaMare, Navio, PontoMare } from './types';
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

export interface OpcoesCargaRecuperavel {
  acesso?: AcessoPorto;
  margemSeg?: number;
  margemMet?: number;
  fator?: FatorCarga;
  /** Calado máximo do porto (catálogo): limita o calado da janela e o do pior dia. */
  caladoMaxPorto?: number;
}

/** Uma janela recortada num dia local (hora de Brasília), com a carga recuperável. */
export interface JanelaComCarga {
  janela: JanelaMare;
  data: string;                // dia local deste pedaço da janela
  inicio: string;              // ISO — início do pedaço (recortado ao dia)
  fim: string;                 // ISO — fim do pedaço (recortado ao dia)
  calado_max_m: number;        // maior calado no pedaço, limitado ao calado do porto
  semana: string;              // segunda-feira da semana
  pior_calado_semana_m: number;
  pior_dia_semana: string;
  cm_a_mais: number;           // calado do pedaço − pior dia da semana (cm, ≥ 0)
  carga_a_mais?: number;       // cm_a_mais × fator (t, TEU ou contêineres)
}

export interface ResultadoCargaRecuperavel {
  linhas: JanelaComCarga[];
  /** O navio cabe em todas as horas da série: não há carga a recuperar escolhendo a janela. */
  sempre_cabe: boolean;
}

/**
 * Carga recuperável por janela, um pedaço por dia local: quantos centímetros o
 * pedaço da janela dá a mais que o pior dia da semana (seg–dom) e quanto de carga
 * isso representa. Calados limitados ao calado máximo do porto. As semanas são
 * calculadas inteiras, mesmo que as janelas cubram só parte delas.
 *
 * `pontos` é a mesma série de maré que gerou as janelas. Se o navio cabe em todas
 * as horas da série, `sempre_cabe` = true e não há linhas: a maré não muda a carga.
 */
export function cargaRecuperavelPorJanela(
  portoId: string,
  janelas: JanelaMare[],
  pontos: PontoMare[],
  opcoes: OpcoesCargaRecuperavel = {},
): ResultadoCargaRecuperavel {
  const { acesso, margemSeg = 0.50, margemMet = 0.50, fator, caladoMaxPorto } = opcoes;
  if (!janelas.length || !pontos.length) return { linhas: [], sempre_cabe: false };

  const tempos = pontos.map(p => Date.parse(p.dt));
  const intervalos = janelas.map(j => [Date.parse(j.inicio), Date.parse(j.fim)] as const);
  const dentro = (t: number) => intervalos.some(([a, b]) => t >= a && t <= b);
  if (tempos.every(dentro)) return { linhas: [], sempre_cabe: true };

  const limitar = (c: number) => (caladoMaxPorto != null ? Math.min(c, caladoMaxPorto) : c);
  const serie = caladoPossivelSerie(portoId, pontos, acesso, margemSeg, margemMet);

  const datas = janelas.map(j => dataLocalBrasilia(Date.parse(j.inicio)))
    .concat(janelas.map(j => dataLocalBrasilia(Date.parse(j.fim)))).sort();
  const ini = segundaDaSemana(datas[0]);
  const fim = somarDias(segundaDaSemana(datas[datas.length - 1]), 6);
  const diarios = caladoMaximoDiario(portoId, ini, fim, acesso, margemSeg, margemMet)
    .map(d => ({ ...d, calado_max_m: limitar(d.calado_max_m) }));
  const semanas = new Map(variacaoSemanal(diarios).map(s => [s.segunda, s]));

  const linhas: JanelaComCarga[] = [];
  janelas.forEach((j, k) => {
    const [a, b] = intervalos[k];
    // Recorta a janela em dias locais
    let dia = dataLocalBrasilia(a);
    while (inicioDia(dia) <= b) {
      const t0 = Math.max(a, inicioDia(dia));
      const t1 = Math.min(b, inicioDia(dia) + DIA_MS - 1);
      let melhor = -Infinity, iIni = -1, iFim = -1;
      for (let i = 0; i < pontos.length; i++) {
        if (tempos[i] < t0 || tempos[i] > t1) continue;
        if (iIni < 0) iIni = i;
        iFim = i;
        melhor = Math.max(melhor, serie[i].calado_m);
      }
      if (iIni >= 0) {
        const calado = limitar(melhor);
        const semana = segundaDaSemana(dia);
        const s = semanas.get(semana);
        const pior = s?.calado_min_m ?? calado;
        const cm = Math.max(0, Math.round((calado - pior) * 100));
        linhas.push({
          janela: j,
          data: dia,
          inicio: pontos[iIni].dt,
          fim: pontos[iFim].dt,
          calado_max_m: +calado.toFixed(2),
          semana,
          pior_calado_semana_m: +pior.toFixed(2),
          pior_dia_semana: s?.pior_dia ?? '',
          cm_a_mais: cm,
          carga_a_mais: fator ? cm * fator.valor : undefined,
        });
      }
      dia = somarDias(dia, 1);
    }
  });
  return { linhas, sempre_cabe: false };
}
