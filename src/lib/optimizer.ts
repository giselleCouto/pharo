import {
  ConfiguracaoOtimizacao,
  CenarioOtimizacao,
  Viagem,
  ParadaViagem,
  DetalhesCustoViagem,
  MetricasCenario,
  TipoCenario,
  ResultadoOtimizacao,
  MatrizDistancia,
  ProdutoEntrega,
  Demanda,
  Navio,
} from './types';
import {
  ordenarDemandasEstrategicas,
  otimizarSequenciaPortos,
  respeitaJanelaRessuprimento,
  prioridadeFaixaTemporal,
} from './optimizer/ordering';
import {
  calcularCustoBunker,
  calcularCustoNavio,
  calcularDemurrageSpot,
  calcularCustoReefer,
} from './optimizer/costs';
import {
  navioElegivelParaPorto,
  produtosCompativeis,
  resolverCaladoPlanejamento,
} from './optimizer/constraints';
import {
  unidadeNavio,
  unidadeDemanda,
  capacidadeNavio,
  quantidadeDemanda,
  unidadeCompativel,
  pesoDemanda,
  teuReeferDemanda,
  fracionarDemanda,
} from './optimizer/cargo';

// ═══════════════════════════════════════════════════════════════
// FUNÇÕES AUXILIARES
// ═══════════════════════════════════════════════════════════════

const DIA_MS = 86_400_000;

/*
 * Datas e horas do plano são horário local do porto (Brasília), sem fuso na string:
 * "2026-12-09T08:00" é 08:00 em Brasília. As contas usam UTC como relógio neutro
 * para não depender do fuso da máquina (antes, a chegada saía 3 h deslocada).
 */

/** Adiciona dias a uma data (aceita YYYY-MM-DD ou YYYY-MM-DDTHH:mm; devolve YYYY-MM-DD) */
function addDias(dateStr: string, dias: number): string {
  const t = Date.parse(dateStr.slice(0, 10) + 'T12:00:00Z') + Math.round(dias) * DIA_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/** Adiciona horas a um horário local (YYYY-MM-DD → 08:00; devolve YYYY-MM-DDTHH:mm) */
function addHoras(dateStr: string, horas: number): string {
  const base = dateStr.length === 10 ? dateStr + 'T08:00' : dateStr.slice(0, 16);
  const t = Date.parse(base + ':00Z') + horas * 3_600_000;
  return new Date(t).toISOString().slice(0, 16);
}

/** Dias entre a data pedida e a chegada (0 se chegou até o dia pedido). */
function diasAtraso(chegada: string, dataNecessidade: string): number {
  if (!dataNecessidade) return 0;
  const dias = Math.round(
    (Date.parse(chegada.slice(0, 10) + 'T12:00:00Z') -
      Date.parse(dataNecessidade.slice(0, 10) + 'T12:00:00Z')) /
      DIA_MS
  );
  return Math.max(0, dias);
}

/** Calcula horas de trânsito a partir de dias (arredonda para múltiplo de 0.5h) */
function diasParaHoras(dias: number): number {
  return Math.round(dias * 24 * 2) / 2;
}

function obterDistancia(
  origem: string,
  destino: string,
  matriz: MatrizDistancia[]
): { distancia_nm: number; dias_transito: number } {
  if (origem === destino) return { distancia_nm: 0, dias_transito: 0 };
  const rota = matriz.find(
    (m) => m.porto_origem_id === origem && m.porto_destino_id === destino
  );
  if (rota) return { distancia_nm: rota.distancia_nm, dias_transito: rota.dias_transito };
  // Tenta inverso
  const rotaInv = matriz.find(
    (m) => m.porto_origem_id === destino && m.porto_destino_id === origem
  );
  if (rotaInv) return { distancia_nm: rotaInv.distancia_nm, dias_transito: rotaInv.dias_transito };
  return { distancia_nm: 500, dias_transito: 2 };
}

/** Retorna o limite de portos (0 = sem limite → usa 999) */
function limitePortos(max: number, cenarioMax: number): number {
  const raw = cenarioMax === 0 ? 999 : cenarioMax;
  return max === 0 ? raw : Math.min(max, raw);
}

// ═══════════════════════════════════════════════════════════════
// MOTOR DE OTIMIZAÇÃO PRINCIPAL
// ═══════════════════════════════════════════════════════════════

/** Parâmetros da heurística gulosa que diferenciam os cenários. */
export interface ParametrosCenario {
  ocMin: number;
  ocMax: number;
  maxPortosCenario: number;
  prioridadeTC: boolean;
  /** Semente para embaralhar a ordem das demandas e da frota (busca do custo mínimo). */
  semente?: number;
  /**
   * Planeja pela data de necessidade: cada viagem parte na data que entrega a carga
   * até o dia pedido e no máximo `antecedencia_maxima_dias` antes dele.
   */
  prazo?: boolean;
  /** Busca exata (enumeração com corte por limite) do plano mais barato no prazo. */
  exato?: boolean;
  /** Modo prazo: escolhe o navio pelo menor custo ('custo') ou pela ordem da frota ('fila'). */
  escolhaNavio?: 'custo' | 'fila';
  /** Modo prazo: junta uma carga só se compensar ('custo') ou sempre que couber no prazo ('sempre'). */
  insercao?: 'custo' | 'sempre';
  /** Nas partidas com semente, embaralha também a ordem da frota (padrão: sim). */
  variarFila?: boolean;
  /** Preferências do cenário, aplicadas ao critério de escolha do plano (não ao custo real). */
  politica?: PoliticaCenario;
}

/**
 * Preferências de um cenário. Entram como acréscimo ou desconto no critério de
 * escolha entre planos que cumprem os prazos; o custo exibido é sempre o real.
 */
export interface PoliticaCenario {
  /** Ocupação abaixo da qual a viagem é penalizada (%). */
  ocupacaoAlvo?: number;
  /** Acréscimo por ponto percentual abaixo da ocupação-alvo (fração do custo). */
  penalidadePorPontoOcupacao?: number;
  /** Acréscimo para viagens em navio TC (fração do custo): favorece o spot. */
  penalidadeTC?: number;
  /** Desconto por porto além do primeiro (fração do custo): favorece juntar portos. */
  bonusPorPortoExtra?: number;
  /** Ocupação acima da qual a viagem é penalizada (%): margem de segurança na carga. */
  ocupacaoTeto?: number;
  /** Acréscimo por ponto percentual acima do teto (fração do custo). */
  penalidadePorPontoAcimaTeto?: number;
}

/** Fator da política sobre o custo de uma viagem. */
function fatorPolitica(
  pol: PoliticaCenario | undefined,
  nPortos: number,
  ocupacaoPct: number,
  tipoNavio: string
): number {
  if (!pol) return 1;
  let f = 1;
  if (pol.ocupacaoAlvo != null && pol.penalidadePorPontoOcupacao) {
    f *= 1 + Math.max(0, pol.ocupacaoAlvo - ocupacaoPct) * pol.penalidadePorPontoOcupacao;
  }
  if (pol.ocupacaoTeto != null && pol.penalidadePorPontoAcimaTeto) {
    f *= 1 + Math.max(0, ocupacaoPct - pol.ocupacaoTeto) * pol.penalidadePorPontoAcimaTeto;
  }
  if (pol.penalidadeTC && tipoNavio === 'TC') f *= 1 + pol.penalidadeTC;
  if (pol.bonusPorPortoExtra) f *= Math.max(0.5, 1 - pol.bonusPorPortoExtra * Math.max(0, nPortos - 1));
  return f;
}

/** Custo do plano ponderado pela política do cenário. */
function objetivoPolitica(c: CenarioOtimizacao, pol?: PoliticaCenario): number {
  return c.viagens.reduce(
    (acc, v) =>
      acc + v.custos.custo_total_usd * fatorPolitica(pol, v.paradas.length, v.ocupacao_pct, v.tipo_navio),
    0
  );
}

/**
 * Política de cada cenário. Todos planejam no prazo; o que muda é como escolhem o
 * navio, quando juntam cargas, a ocupação e o número de portos por viagem.
 */
export function parametrosCenario(tipo: TipoCenario, premissas: ConfiguracaoOtimizacao['premissas']): ParametrosCenario {
  const maxPortosPremissa = premissas.max_portos_por_viagem || 0;
  switch (tipo) {
    case 'OTIMISTA':
      return {
        ocMin: 50,
        ocMax: 100,
        maxPortosCenario: 0,
        prioridadeTC: true,
        escolhaNavio: 'fila',
        insercao: 'sempre',
        politica: { bonusPorPortoExtra: 0.12, ocupacaoAlvo: 50, penalidadePorPontoOcupacao: 0.005 },
      };
    case 'BASE':
      return {
        ocMin: premissas.ocupacao_minima_pct,
        ocMax: premissas.ocupacao_maxima_pct,
        maxPortosCenario: maxPortosPremissa,
        prioridadeTC: true,
        escolhaNavio: 'fila',
        insercao: 'custo',
        politica: { ocupacaoAlvo: premissas.ocupacao_minima_pct, penalidadePorPontoOcupacao: 0.01 },
      };
    case 'CONSERVADOR':
      // 95% de carga é preferência forte, não proibição: com teto rígido pode não
      // existir plano que cumpra os prazos.
      return {
        ocMin: 70,
        ocMax: 100,
        maxPortosCenario: 2,
        prioridadeTC: false,
        escolhaNavio: 'fila',
        insercao: 'custo',
        politica: {
          ocupacaoAlvo: 70,
          penalidadePorPontoOcupacao: 0.01,
          penalidadeTC: 0.15,
          ocupacaoTeto: 95,
          penalidadePorPontoAcimaTeto: 0.03,
        },
      };
    case 'CUSTO_MINIMO':
    default:
      return { ocMin: 80, ocMax: 100, maxPortosCenario: 0, prioridadeTC: true };
  }
}

/** Partidas por cenário (Otimista, Base, Conservador) além da partida padrão. */
const PARTIDAS_CENARIO = 40;

/**
 * Otimista, Base e Conservador no prazo: roda a política do cenário com a ordem
 * padrão e com 40 variações da urgência e do critério de juntar cargas (sementes
 * fixas), e fica com o plano de maior atendimento, menor atraso e menor custo. O
 * planejamento antigo, pela disponibilidade do navio, entra como reserva quando o
 * prazo impede atender alguma carga.
 */
function buscarCenarioNoPrazo(
  config: ConfiguracaoOtimizacao,
  tipo: TipoCenario,
  onProgress?: (pct: number, msg: string) => void
): CenarioOtimizacao {
  const inicio = Date.now();
  const p0 = parametrosCenario(tipo, config.premissas);
  onProgress?.(10, 'Planejando as viagens no prazo...');
  let melhor = executarOtimizacao(config, tipo, undefined, { ...p0, prazo: false });
  const considerar = (c: CenarioOtimizacao) => {
    if (c.status !== 'CONCLUIDO' || c.metricas.total_viagens === 0) return;
    if (
      melhor.status !== 'CONCLUIDO' ||
      melhor.metricas.total_viagens === 0 ||
      compararPlanos(c, melhor, p0.politica) < 0
    ) {
      melhor = c;
    }
  };
  // Busca exata com as regras e preferências do cenário
  considerar(executarOtimizacao(config, tipo, undefined, { ...p0, prazo: true, exato: true }));
  const base = { OTIMISTA: 1000, BASE: 2000, CONSERVADOR: 3000, CUSTO_MINIMO: 4000 }[tipo];
  for (let k = 0; k <= PARTIDAS_CENARIO; k++) {
    considerar(
      executarOtimizacao(config, tipo, undefined, {
        ...p0,
        prazo: true,
        variarFila: false,
        semente: k === 0 ? undefined : base + k,
      })
    );
  }
  onProgress?.(100, 'Otimização concluída!');
  return { ...melhor, metricas: { ...melhor.metricas, tempo_execucao_ms: Date.now() - inicio } };
}

/** Antecedência máxima padrão de uma entrega em relação à data pedida (dias). */
export const ANTECEDENCIA_MAXIMA_PADRAO_DIAS = 7;

/** Variação aleatória (± dias) da urgência das demandas nas partidas da busca de custo. */
const RUIDO_URGENCIA_DIAS = 3;

/**
 * Ordena planos: maior atendimento (tolerância de 0,05 ponto), depois menor atraso
 * máximo, depois menor custo total.
 */
function compararPlanos(a: CenarioOtimizacao, b: CenarioOtimizacao, pol?: PoliticaCenario): number {
  const da = a.metricas.demanda_atendida_pct;
  const db = b.metricas.demanda_atendida_pct;
  if (Math.abs(da - db) > 0.05) return db - da;
  const aa = a.metricas.atraso_maximo_dias ?? 0;
  const ab = b.metricas.atraso_maximo_dias ?? 0;
  if (aa !== ab) return aa - ab;
  if (pol) return objetivoPolitica(a, pol) - objetivoPolitica(b, pol);
  return a.metricas.custo_total_usd - b.metricas.custo_total_usd;
}

/** Gerador pseudoaleatório determinístico (mulberry32): mesma semente, mesmo plano. */
function geradorAleatorio(semente: number): () => number {
  let a = semente >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function embaralhar<T>(lista: T[], aleatorio: () => number): T[] {
  const out = [...lista];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(aleatorio() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Partidas aleatórias da busca de custo mínimo, além da grade de 48 combinações. */
const PARTIDAS_ALEATORIAS_CUSTO = 400;

/**
 * Otimizador de Custo: menor custo total atendendo TODA a demanda, sem atrasar
 * entregas. Planeja pela data de necessidade (modo prazo) com as 48 combinações de
 * ocupação, portos por viagem e prioridade TC/spot e com 400 partidas que variam a
 * ordem das demandas e da frota (semente fixa: o resultado se repete). Fica com o
 * plano de maior atendimento; entre eles, o de menor atraso; entre eles, o mais barato.
 */
function buscarCustoMinimo(
  config: ConfiguracaoOtimizacao,
  onProgress?: (pct: number, msg: string) => void
): CenarioOtimizacao {
  const inicio = Date.now();
  const ocMins = [50, 60, 70, 80];
  const ocMaxs = [95, 100];
  const maxPortos = [0, 2, 3];
  const grade: ParametrosCenario[] = [];
  for (const ocMin of ocMins)
    for (const ocMax of ocMaxs)
      for (const maxPortosCenario of maxPortos)
        for (const prioridadeTC of [true, false])
          grade.push({ ocMin, ocMax, maxPortosCenario, prioridadeTC, prazo: true });
  const sorteio = geradorAleatorio(20261208);
  const escolher = <T,>(op: T[]): T => op[Math.floor(sorteio() * op.length)];
  for (let k = 1; k <= PARTIDAS_ALEATORIAS_CUSTO; k++) {
    grade.push({
      ocMin: escolher(ocMins),
      ocMax: escolher(ocMaxs),
      maxPortosCenario: escolher(maxPortos),
      prioridadeTC: sorteio() < 0.5,
      semente: k,
      prazo: true,
    });
  }

  // A busca exata vem primeiro; o plano Base entra como reserva, caso nenhum plano
  // no prazo atenda tudo.
  grade.unshift({ ocMin: 0, ocMax: 100, maxPortosCenario: 0, prioridadeTC: true, prazo: true, exato: true });
  let melhor: CenarioOtimizacao = executarOtimizacao(config, 'BASE');
  grade.forEach((params, i) => {
    if (i % 25 === 0) {
      onProgress?.(
        10 + Math.round((80 * i) / grade.length),
        `Buscando o menor custo com 100% da demanda no prazo (${i} de ${grade.length} planos)...`
      );
    }
    const c = executarOtimizacao(config, 'CUSTO_MINIMO', undefined, params);
    if (c.status !== 'CONCLUIDO' || c.metricas.total_viagens === 0) return;
    if (melhor.status !== 'CONCLUIDO' || melhor.metricas.total_viagens === 0 || compararPlanos(c, melhor) < 0) {
      melhor = c;
    }
  });
  const escolhido = melhor;
  onProgress?.(100, 'Otimização concluída!');
  return {
    ...escolhido,
    tipo: 'CUSTO_MINIMO',
    label: 'Otimizador de Custo',
    descricao: DESCRICAO_CUSTO_MINIMO,
    metricas: { ...escolhido.metricas, tempo_execucao_ms: Date.now() - inicio },
  };
}

const DESCRICAO_CUSTO_MINIMO =
  'Menor custo total atendendo 100% da demanda até a data pedida (no máximo 7 dias antes): busca entre 448 planos de ocupação, portos por viagem, prioridade TC/spot e ordem de atendimento';

export function executarOtimizacao(
  config: ConfiguracaoOtimizacao,
  tipo: TipoCenario,
  onProgress?: (pct: number, msg: string) => void,
  parametrosFixos?: ParametrosCenario
): CenarioOtimizacao {
  if (tipo === 'CUSTO_MINIMO' && !parametrosFixos) {
    return buscarCustoMinimo(config, onProgress);
  }
  if (!parametrosFixos) {
    return buscarCenarioNoPrazo(config, tipo, onProgress);
  }
  const inicio = Date.now();

  const labels: Record<TipoCenario, { label: string; descricao: string }> = {
    OTIMISTA: {
      label: 'Cenário Otimista',
      descricao: 'Maximiza a demanda atendida e junta o máximo de portos por viagem, com entregas até a data pedida',
    },
    BASE: {
      label: 'Cenário Base',
      descricao: 'Equilíbrio entre custo e cobertura com as premissas de ocupação e portos, com entregas até a data pedida',
    },
    CONSERVADOR: {
      label: 'Cenário Conservador',
      descricao: 'Minimiza riscos: prioriza navios spot, até 2 portos por viagem e carga de até 95% sempre que possível, com entregas até a data pedida',
    },
    CUSTO_MINIMO: {
      label: 'Otimizador de Custo',
      descricao: DESCRICAO_CUSTO_MINIMO,
    },
  };

  try {
    onProgress?.(10, 'Inicializando motor de otimização...');

    const { portos, matriz_distancias, navios, demandas, premissas, previsoes_mare, restricoes_autoridade } = config;
    const naviosAtivos = navios.filter((n) => n.ativo);
    const naviosTC = naviosAtivos.filter((n) => n.tipo === 'TC');
    const naviosSPOT = naviosAtivos.filter((n) => n.tipo === 'SPOT');

    // Parâmetros por cenário (maxPortos=0 → sem limite)
    const configMaxPortosPremissa = premissas.max_portos_por_viagem || 0;

    const p = parametrosFixos ?? parametrosCenario(tipo, premissas);
    const maxPortosEfetivo = limitePortos(configMaxPortosPremissa, p.maxPortosCenario);

    onProgress?.(25, 'Analisando demandas e portos...');

    const aleatorio = p.semente != null ? geradorAleatorio(p.semente) : null;
    const ordemPadrao = ordenarDemandasEstrategicas(demandas).sort((a, b) => {
      const faixaA = prioridadeFaixaTemporal(a, premissas.inicio_periodo, premissas);
      const faixaB = prioridadeFaixaTemporal(b, premissas.inicio_periodo, premissas);
      return faixaA - faixaB;
    });
    const demandasOrdenadas = aleatorio ? embaralhar(ordemPadrao, aleatorio) : ordemPadrao;
    const ultimaEntregaPorto: Record<string, string> = {};

    onProgress?.(40, 'Construindo plano de viagens...');

    const viagens: Viagem[] = [];
    const demandasAtendidas = new Set<string>();
    // Saldo ainda não embarcado de cada demanda: uma demanda embarcada só em parte
    // continua pendente pelo restante, em vez de ser dada como atendida.
    const qtdeRestante: Record<string, number> = {};
    for (const d of demandas) qtdeRestante[d.id] = quantidadeDemanda(d);

    const filaPadrao = p.prioridadeTC
      ? [...naviosTC, ...naviosSPOT]
      : [...naviosSPOT, ...naviosTC];
    const filaNavio = aleatorio && p.variarFila !== false ? embaralhar(filaPadrao, aleatorio) : filaPadrao;

    const disponibilidadeNavios: Record<string, string> = {};
    for (const nav of naviosAtivos) {
      disponibilidadeNavios[nav.id] = premissas.inicio_periodo;
    }

    let demandasRestantes = demandasOrdenadas.filter((d) => !demandasAtendidas.has(d.id));

    /**
     * Monta a viagem: horários de cada parada, calado na chegada, prazo e custos.
     * Devolve null quando o calado na chegada não comporta o navio carregado.
     */
    const montarViagem = (
      navio: Navio,
      dataPartida: string,
      portosViagem: string[],
      demandasViagem: Demanda[],
      volumeAcumulado: number,
      pesoAcumulado: number,
      teuReeferAcumulado: number
    ): { viagem: Viagem; dataRetorno: string } | null => {
      const unidade = unidadeNavio(navio);
      const capNavio = capacidadeNavio(navio);
      const ocupacaoPct = capNavio > 0 ? (volumeAcumulado / capNavio) * 100 : 0;

      // Constrói paradas com datas/horas detalhadas
      const paradas: ParadaViagem[] = [];
      // Hora de partida padrão: 08:00
      let datetimeAtual = dataPartida + 'T08:00';
      let distTotal = 0;
      let custoPortuarioTotal = 0;
      let custoBunkerTotal = 0;
      let custoDemurrageTotal = 0;
      const vel = navio.velocidade_referencia;
      let portoAnterior = premissas.porto_origem_id;

      for (let i = 0; i < portosViagem.length; i++) {
        const portoId = portosViagem[i];
        const portoInfo = portos.find((pt) => pt.id === portoId)!;
        const rota = obterDistancia(portoAnterior, portoId, matriz_distancias);

        distTotal += rota.distancia_nm;
        const horasTransito = diasParaHoras(rota.dias_transito);
        const dataChegada = addHoras(datetimeAtual, horasTransito);

        const caladoNaChegada = resolverCaladoPlanejamento(
          portoInfo,
          navio.calado_carregado_metros,
          dataChegada,
          premissas,
          previsoes_mare,
          restricoes_autoridade
        );

        const demandasPorto = demandasViagem.filter(
          (d) => d.porto_destino_id === portoId
        );
        // demandasPorto já estão fracionadas (volume/teu/peso escalados)
        const volPortoCbm = demandasPorto.reduce((s, d) => s + d.volume_cbm, 0);
        const volPortoTeu = unidade === 'TEU'
          ? demandasPorto.reduce((s, d) => s + quantidadeDemanda(d), 0)
          : 0;
        const pesoPorto = demandasPorto.reduce((s, d) => s + pesoDemanda(d), 0);
        const teuReeferPorto = demandasPorto.reduce((s, d) => s + teuReeferDemanda(d), 0);

        // Produtos detalhados (já escalados pelo fracionamento)
        const produtosDetalhados: ProdutoEntrega[] = [];
        const nomeProdutos: string[] = [];
        for (const dem of demandasPorto) {
          if (dem.produtos && dem.produtos.length > 0) {
            for (const prod of dem.produtos) {
              produtosDetalhados.push({ ...prod });
              if (!nomeProdutos.includes(prod.nome)) nomeProdutos.push(prod.nome);
            }
          } else {
            // fallback: produto legado
            if (!nomeProdutos.includes(dem.produto)) nomeProdutos.push(dem.produto);
          }
        }

        // Prazo: a data pedida mais cedo entre as cargas desta parada e o maior atraso
        const prazosPorto = demandasPorto.map((d) => d.data_necessidade).filter(Boolean).sort();
        const dataNecessidadePorto = prazosPorto[0];
        const atrasoPorto = demandasPorto.reduce(
          (m, d) => Math.max(m, diasAtraso(dataChegada, d.data_necessidade)),
          0
        );

        const diasOp = portoInfo.dias_operacao;
        const horasOp = diasOp * 24;
        const dataSaida = addHoras(dataChegada, horasOp);

        const perfil = navio.perfil_consumo;
        custoBunkerTotal += calcularCustoBunker(
          rota.dias_transito,
          perfil.consumo_carregado_mt_dia,
          premissas.bunker_preco_usd_mt,
          vel,
          'transito'
        );
        custoBunkerTotal += calcularCustoBunker(
          diasOp,
          perfil.consumo_descarga_mt_dia,
          premissas.bunker_preco_usd_mt,
          vel,
          'descarga'
        );
        custoDemurrageTotal += calcularDemurrageSpot(navio, diasOp);
        custoPortuarioTotal += portoInfo.despesas_portuarias_usd;

        paradas.push({
          porto_id: portoId,
          porto_nome: portoInfo.nome,
          ordem: i + 1,
          volume_entregue_cbm: volPortoCbm,
          produtos: nomeProdutos,
          produtos_detalhados: produtosDetalhados,
          dias_operacao: diasOp,
          data_chegada: dataChegada,
          data_saida: dataSaida,
          despesas_portuarias_usd: portoInfo.despesas_portuarias_usd,
          calado_limite_efetivo_m: caladoNaChegada.calado_efetivo_m,
          restricao_mare_aplicada: caladoNaChegada.fonte === 'mare' || caladoNaChegada.fonte === 'aproximada',
          fonte_calado: caladoNaChegada.fonte,
          volume_entregue_teu: unidade === 'TEU' ? volPortoTeu : undefined,
          peso_entregue_t: pesoPorto > 0 ? +pesoPorto.toFixed(2) : undefined,
          teu_reefer: teuReeferPorto > 0 ? +teuReeferPorto.toFixed(2) : undefined,
          data_necessidade: dataNecessidadePorto,
          atraso_dias: atrasoPorto,
        });

        datetimeAtual = dataSaida;
        portoAnterior = portoId;
      }

      // Retorno ao porto base
      const rotaRetorno = obterDistancia(
        portoAnterior, premissas.porto_origem_id, matriz_distancias
      );
      distTotal += rotaRetorno.distancia_nm;
      const horasRetorno = diasParaHoras(rotaRetorno.dias_transito);
      const dataRetorno = addHoras(datetimeAtual, horasRetorno);

      custoBunkerTotal += calcularCustoBunker(
        rotaRetorno.dias_transito,
        navio.perfil_consumo.consumo_vazio_mt_dia,
        premissas.bunker_preco_usd_mt,
        vel,
        'vazio'
      );

      const caladoIncompativel = paradas.some(
        (pa) =>
          pa.calado_limite_efetivo_m != null &&
          navio.calado_carregado_metros > pa.calado_limite_efetivo_m
      );
      if (caladoIncompativel) return null;

      const tsPartida = Date.parse(dataPartida + 'T08:00:00Z');
      const tsRetorno = Date.parse(dataRetorno + ':00Z');
      const duracaoDias = Math.max(
        1, Math.round((tsRetorno - tsPartida) / (1000 * 60 * 60 * 24))
      );

      const custoTCDiario = calcularCustoNavio(navio, duracaoDias);
      const custoReeferTotal = calcularCustoReefer(
        teuReeferAcumulado,
        duracaoDias,
        premissas.custo_energia_reefer_usd_dia_teu ?? 0,
        navio.consumo_reefer_mt_dia_por_teu ?? 0,
        premissas.bunker_preco_usd_mt
      );
      const custoTotal =
        custoTCDiario + custoBunkerTotal + custoPortuarioTotal + custoDemurrageTotal + custoReeferTotal;
      const custoPorUnidade = volumeAcumulado > 0 ? custoTotal / volumeAcumulado : 0;
      const volTotalCbm = demandasViagem.reduce((s, d) => s + d.volume_cbm, 0);

      const custos: DetalhesCustoViagem = {
        custo_tc_diario_usd: custoTCDiario,
        custo_bunker_usd: custoBunkerTotal,
        custo_demurrage_usd: custoDemurrageTotal,
        despesas_portuarias_usd: custoPortuarioTotal,
        custo_total_usd: custoTotal,
        custo_total_brl: custoTotal * premissas.taxa_cambio_usd_brl,
        custo_por_cbm_usd: custoPorUnidade,
        custo_reefer_usd: custoReeferTotal > 0 ? custoReeferTotal : undefined,
        custo_por_unidade_usd: custoPorUnidade,
      };

      const viagem: Viagem = {
        id: `V${String(viagens.length + 1).padStart(3, '0')}`,
        navio_id: navio.id,
        navio_nome: navio.nome,
        tipo_navio: navio.tipo,
        data_partida: dataPartida + 'T08:00',
        data_retorno: dataRetorno,
        duracao_dias: duracaoDias,
        paradas,
        volume_total_cbm: unidade === 'TEU' ? volTotalCbm : volumeAcumulado,
        capacidade_navio_cbm: navio.capacidade_cbm,
        ocupacao_pct: ocupacaoPct,
        distancia_total_nm: distTotal,
        custos,
        unidade_carga: unidade,
        volume_total_teu: unidade === 'TEU' ? volumeAcumulado : undefined,
        capacidade_navio_teu: unidade === 'TEU' ? capNavio : undefined,
        peso_total_t: pesoAcumulado > 0 ? +pesoAcumulado.toFixed(2) : undefined,
        teu_reefer_total: teuReeferAcumulado > 0 ? +teuReeferAcumulado.toFixed(2) : undefined,
      };

      return { viagem, dataRetorno };
    };

    /** Registra a viagem aceita: saldo das demandas, última entrega por porto e navio. */
    const registrarViagem = (
      r: { viagem: Viagem; dataRetorno: string },
      navio: Navio,
      demandasViagem: Demanda[]
    ) => {
      viagens.push(r.viagem);
      for (const pa of r.viagem.paradas) ultimaEntregaPorto[pa.porto_id] = pa.data_saida.slice(0, 10);
      for (const dem of demandasViagem) {
        const saldo = (qtdeRestante[dem.id] ?? 0) - quantidadeDemanda(dem);
        qtdeRestante[dem.id] = saldo;
        // tolerância de meia unidade (m³ ou TEU) para o arredondamento do fracionamento
        if (saldo < 0.5) demandasAtendidas.add(dem.id);
      }
      disponibilidadeNavios[navio.id] = addDias(r.dataRetorno, premissas.intervalo_minimo_dias);
      demandasRestantes = demandasOrdenadas.filter((d) => !demandasAtendidas.has(d.id));
    };

    /** Horas entre a partida (08:00) e a chegada em cada porto da sequência. */
    const horasAteChegada = (seq: string[]): Record<string, number> => {
      const off: Record<string, number> = {};
      let t = 0;
      let anterior = premissas.porto_origem_id;
      for (const pid of seq) {
        t += diasParaHoras(obterDistancia(anterior, pid, matriz_distancias).dias_transito);
        off[pid] = t;
        t += (portos.find((pt) => pt.id === pid)?.dias_operacao ?? 0) * 24;
        anterior = pid;
      }
      return off;
    };

    if (p.exato) {
      planejarExato();
    } else if (p.prazo) {
      planejarNoPrazo();
    } else {
      planejarPorDisponibilidade();
    }

    /**
     * Busca exata do plano mais barato com todas as entregas na janela
     * [data pedida − antecedência, data pedida]. Gera as viagens possíveis (navio,
     * conjunto de até 4 cargas compatíveis, até 3 portos, melhor ordem de portos) com
     * a janela de partida de cada uma, e escolhe por busca em profundidade com corte
     * por limite inferior o conjunto que cobre todas as cargas com o menor custo,
     * respeitando a agenda de cada navio. Cargas maiores que o maior navio são
     * divididas. Sem solução (ou instância grande demais), não gera viagens e o
     * Otimizador de Custo fica com a heurística.
     */
    function planejarExato() {
      if (demandas.some((d) => d.janela_min_dias != null || d.janela_max_dias != null)) return;
      const antecedencia = premissas.antecedencia_maxima_dias ?? ANTECEDENCIA_MAXIMA_PADRAO_DIAS;
      const diaDe = (iso: string) => Math.round(Date.parse(iso.slice(0, 10) + 'T00:00:00Z') / DIA_MS);
      const isoDe = (dia: number) => new Date(dia * DIA_MS).toISOString().slice(0, 10);
      const diaIni = diaDe(premissas.inicio_periodo);
      const diaFim = diaDe(premissas.fim_periodo);

      type Item = { dem: Demanda; qtde: number; porto: string; dl: number };
      const itens: Item[] = [];
      for (const d of demandas) {
        const total = quantidadeDemanda(d);
        if (total <= 0 || !d.data_necessidade) continue;
        const caps = naviosAtivos.filter((nv) => unidadeCompativel(nv, d)).map((nv) => capacidadeNavio(nv));
        const capMaior = caps.length > 0 ? Math.max(...caps) * (p.ocMax / 100) : 0;
        if (capMaior <= 0) return; // carga sem navio: não há plano completo
        let resto = total;
        while (resto > 1e-6) {
          const q = Math.min(resto, capMaior);
          itens.push({
            dem: q < total - 1e-9 ? fracionarDemanda(d, q) : d,
            qtde: q,
            porto: d.porto_destino_id,
            dl: diaDe(d.data_necessidade),
          });
          resto -= q;
        }
      }
      const n = itens.length;
      if (n === 0 || n > 60) return;
      const maxItensViagem = n <= 12 ? 4 : n <= 24 ? 3 : 2;
      const limPortos = Math.min(3, maxPortosEfetivo);
      const SPREAD_MAX = antecedencia + 12; // cargas com prazos muito distantes não dividem viagem

      type Cand = {
        navio: Navio;
        itens: number[];
        seq: string[];
        L: number;
        U: number;
        ocupa: number;
        custo: number;
        /** Custo ponderado pela política do cenário (critério da busca). */
        peso: number;
      };
      const cands: Cand[] = [];

      const permutacoes = (lista: string[]): string[][] => {
        if (lista.length <= 1) return [lista];
        const out: string[][] = [];
        lista.forEach((x, i) => {
          for (const resto of permutacoes([...lista.slice(0, i), ...lista.slice(i + 1)])) out.push([x, ...resto]);
        });
        return out;
      };

      const avaliar = (idxs: number[]) => {
        const dems = idxs.map((i) => itens[i].dem);
        if (!produtosCompativeis(dems)) return;
        const portosDistintos = [...new Set(idxs.map((i) => itens[i].porto))];
        if (portosDistintos.length > limPortos) return;
        const volume = idxs.reduce((acc, i) => acc + itens[i].qtde, 0);
        const peso = dems.reduce((acc, d) => acc + pesoDemanda(d), 0);
        const reefer = dems.reduce((acc, d) => acc + teuReeferDemanda(d), 0);
        for (const navio of naviosAtivos) {
          if (dems.some((d) => !unidadeCompativel(navio, d))) continue;
          if (volume > capacidadeNavio(navio) * (p.ocMax / 100) + 1e-6) continue;
          if (peso > (navio.capacidade_peso_t ?? Infinity) + 1e-6) continue;
          if (reefer > (navio.slots_reefer ?? Infinity) + 1e-6) continue;
          const elegivel = idxs.every((i) => {
            const pinfo = portos.find((pt) => pt.id === itens[i].porto);
            return !!pinfo && navioElegivelParaPorto(navio, pinfo, `${isoDe(itens[i].dl)}T12:00`, premissas, previsoes_mare, restricoes_autoridade);
          });
          if (!elegivel) continue;
          let melhor: Cand | null = null;
          for (const seq of permutacoes(portosDistintos)) {
            const off = horasAteChegada(seq);
            let L = diaIni;
            let U = diaFim;
            for (const i of idxs) {
              const fl = Math.floor((8 + off[itens[i].porto]) / 24);
              L = Math.max(L, itens[i].dl - antecedencia - fl);
              U = Math.min(U, itens[i].dl - fl);
            }
            if (L > U) continue;
            // custo e duração (o calado na chegada pode barrar uma data: tenta as seguintes)
            for (let P = L; P <= Math.min(U, L + 3); P++) {
              const r = montarViagem(navio, isoDe(P), seq, dems, volume, peso, reefer);
              if (!r) continue;
              const c: Cand = {
                navio,
                itens: idxs,
                seq,
                L: P,
                U,
                ocupa: diaDe(r.dataRetorno) - P + premissas.intervalo_minimo_dias,
                custo: r.viagem.custos.custo_total_usd,
                peso:
                  r.viagem.custos.custo_total_usd *
                  fatorPolitica(p.politica, seq.length, r.viagem.ocupacao_pct, navio.tipo),
              };
              if (!melhor || c.peso < melhor.peso - 1e-6 || (Math.abs(c.peso - melhor.peso) < 1e-6 && c.U - c.L > melhor.U - melhor.L)) {
                melhor = c;
              }
              break;
            }
          }
          if (melhor) cands.push(melhor);
        }
      };

      const ordemPrazo = itens.map((_, i) => i).sort((a, b) => itens[a].dl - itens[b].dl);
      const combinar = (inicio: number, atual: number[]) => {
        if (atual.length > 0) avaliar(atual);
        if (atual.length >= maxItensViagem) return;
        for (let k = inicio; k < ordemPrazo.length; k++) {
          const i = ordemPrazo[k];
          if (atual.length > 0 && itens[i].dl - itens[atual[0]].dl > SPREAD_MAX) break;
          combinar(k + 1, [...atual, i]);
        }
      };
      combinar(0, []);

      // Candidatos por carga, do menor custo por unidade ao maior; limite inferior por carga
      const porItem: number[][] = itens.map((): number[] => []);
      const minParte: number[] = itens.map(() => Infinity);
      cands.forEach((c, ci) => {
        const vol = c.itens.reduce((acc, i) => acc + itens[i].qtde, 0);
        for (const i of c.itens) {
          porItem[i].push(ci);
          minParte[i] = Math.min(minParte[i], (c.peso * itens[i].qtde) / vol);
        }
      });
      if (minParte.some((v) => !Number.isFinite(v))) return; // alguma carga não chega no prazo
      const custoUnit = cands.map((c) => c.peso / c.itens.reduce((acc, i) => acc + itens[i].qtde, 0));
      for (const lista of porItem) lista.sort((a, b) => custoUnit[a] - custoUnit[b]);

      // Agenda de um navio: tenta encaixar as viagens por início mais cedo e por prazo
      const programar = (lista: Cand[]): Map<Cand, number> | null => {
        const criterios = [
          (a: Cand, b: Cand) => a.L - b.L || a.U - b.U,
          (a: Cand, b: Cand) => a.U - b.U || a.L - b.L,
        ];
        for (const criterio of criterios) {
          const ordenadas = [...lista].sort(criterio);
          const partidas = new Map<Cand, number>();
          let livre = diaIni;
          let ok = true;
          for (const c of ordenadas) {
            const P = Math.max(c.L, livre);
            if (P > c.U) {
              ok = false;
              break;
            }
            partidas.set(c, P);
            livre = P + c.ocupa;
          }
          if (ok) return partidas;
        }
        return null;
      };

      const coberto = itens.map(() => false);
      const porNavio = new Map<string, Cand[]>();
      const escolhidos: Cand[] = [];
      let melhorCusto = Infinity;
      let melhorSol: { c: Cand; P: number }[] | null = null;
      let nos = 0;
      const LIMITE_NOS = 300_000;
      const t0 = Date.now();
      const LIMITE_MS = 2_500;
      let parar = false;

      const buscar = (custo: number, lbRestante: number) => {
        if (parar) return;
        if (++nos > LIMITE_NOS || (nos % 1000 === 0 && Date.now() - t0 > LIMITE_MS)) {
          parar = true;
          return;
        }
        const alvo = ordemPrazo.find((i) => !coberto[i]);
        if (alvo === undefined) {
          if (custo < melhorCusto - 1e-6) {
            const sol: { c: Cand; P: number }[] = [];
            for (const lista of porNavio.values()) {
              const ag = programar(lista);
              if (!ag) return;
              for (const [c, P] of ag) sol.push({ c, P });
            }
            melhorCusto = custo;
            melhorSol = sol;
          }
          return;
        }
        for (const ci of porItem[alvo]) {
          const c = cands[ci];
          if (c.itens.some((i) => coberto[i])) continue;
          const lb = lbRestante - c.itens.reduce((acc, i) => acc + minParte[i], 0);
          if (custo + c.peso + lb >= melhorCusto - 1e-6) continue;
          const anterior = porNavio.get(c.navio.id) ?? [];
          const lista = [...anterior, c];
          if (!programar(lista)) continue;
          for (const i of c.itens) coberto[i] = true;
          porNavio.set(c.navio.id, lista);
          escolhidos.push(c);
          buscar(custo + c.peso, lb);
          escolhidos.pop();
          porNavio.set(c.navio.id, anterior);
          for (const i of c.itens) coberto[i] = false;
          if (parar) return;
        }
      };
      buscar(0, minParte.reduce((acc, v) => acc + v, 0));

      const solucao = melhorSol as { c: Cand; P: number }[] | null;
      if (!solucao) return;
      // Materializa em ordem de partida; se o calado barrar alguma, descarta a solução
      solucao.sort((a, b) => a.P - b.P);
      const montadas: { r: { viagem: Viagem; dataRetorno: string }; navio: Navio; dems: Demanda[] }[] = [];
      for (const { c, P } of solucao) {
        const dems = c.itens.map((i) => itens[i].dem);
        const volume = c.itens.reduce((acc, i) => acc + itens[i].qtde, 0);
        const peso = dems.reduce((acc, d) => acc + pesoDemanda(d), 0);
        const reefer = dems.reduce((acc, d) => acc + teuReeferDemanda(d), 0);
        const r = montarViagem(c.navio, isoDe(P), c.seq, dems, volume, peso, reefer);
        if (!r) return;
        montadas.push({ r, navio: c.navio, dems });
      }
      for (const m of montadas) {
        m.r.viagem.id = `V${String(viagens.length + 1).padStart(3, '0')}`;
        registrarViagem(m.r, m.navio, m.dems);
      }
      onProgress?.(80, `Plano no prazo encontrado (${viagens.length} viagens)`);
    }

    /**
     * Heurística original: o navio livre mais cedo parte assim que fica disponível e
     * leva as demandas na ordem estratégica.
     */
    function planejarPorDisponibilidade() {
    let iteracoes = 0;
    const MAX_ITER = 200;

    while (demandasRestantes.length > 0 && iteracoes < MAX_ITER) {
      iteracoes++;
      // Seleciona navio disponível com menor data de disponibilidade
      const navioDisp = filaNavio
        .filter((nav) => disponibilidadeNavios[nav.id] <= premissas.fim_periodo)
        .sort((a, b) =>
          disponibilidadeNavios[a.id].localeCompare(disponibilidadeNavios[b.id])
        )[0];

      if (!navioDisp) break;

      const dataAtual = disponibilidadeNavios[navioDisp.id];
      if (dataAtual > premissas.fim_periodo) break;

      const unidade = unidadeNavio(navioDisp);
      const capNavio = capacidadeNavio(navioDisp);
      const portosViagemRaw: string[] = [];
      const demandasViagem: Demanda[] = [];
      let volumeAcumulado = 0;       // na unidade do navio (CBM ou TEU)
      let pesoAcumulado = 0;          // toneladas
      let teuReeferAcumulado = 0;     // TEU refrigerados
      const capMax = capNavio * (p.ocMax / 100);
      const capPeso = navioDisp.capacidade_peso_t ?? Infinity;
      const slotsReefer = navioDisp.slots_reefer ?? Infinity;

      const cabeNaCarga = (dem: Demanda, qtde: number): boolean => {
        const fr = qtde / Math.max(quantidadeDemanda(dem), 1e-9);
        const pesoExtra = pesoDemanda(dem) * fr;
        const reeferExtra = teuReeferDemanda(dem) * fr;
        if (pesoAcumulado + pesoExtra > capPeso + 1e-6) return false;
        if (teuReeferAcumulado + reeferExtra > slotsReefer + 1e-6) return false;
        return true;
      };

      const registrar = (dem: Demanda, qtde: number) => {
        const fr = qtde / Math.max(quantidadeDemanda(dem), 1e-9);
        const fracionada = fracionarDemanda(dem, qtde);
        demandasViagem.push(fracionada);
        volumeAcumulado += qtde;
        pesoAcumulado += pesoDemanda(dem) * fr;
        teuReeferAcumulado += teuReeferDemanda(dem) * fr;
      };

      for (const demOriginal of demandasRestantes) {
        if (demandasAtendidas.has(demOriginal.id)) continue;
        const saldo = qtdeRestante[demOriginal.id] ?? quantidadeDemanda(demOriginal);
        const dem =
          saldo < quantidadeDemanda(demOriginal) ? fracionarDemanda(demOriginal, saldo) : demOriginal;
        // Unidade de carga precisa casar (navio TEU ↔ demanda TEU)
        if (!unidadeCompativel(navioDisp, dem)) continue;
        const portoInfo = portos.find((pt) => pt.id === dem.porto_destino_id);
        if (!portoInfo) continue;

        const refMare = `${dem.data_necessidade}T12:00`;
        if (
          !navioElegivelParaPorto(navioDisp, portoInfo, refMare, premissas, previsoes_mare, restricoes_autoridade)
        ) {
          continue;
        }

        if (!respeitaJanelaRessuprimento(dem, dataAtual, ultimaEntregaPorto[dem.porto_destino_id])) {
          continue;
        }

        // A compatibilidade vale também para uma segunda demanda no mesmo porto
        if (!produtosCompativeis([...demandasViagem, dem])) continue;

        const qtdeDemanda = quantidadeDemanda(dem);

        if (portosViagemRaw.includes(dem.porto_destino_id)) {
          const qtdePossivel = Math.min(qtdeDemanda, capMax - volumeAcumulado);
          if (qtdePossivel > 0 && cabeNaCarga(dem, qtdePossivel)) {
            registrar(dem, qtdePossivel);
          }
          continue;
        }

        if (portosViagemRaw.length >= maxPortosEfetivo) break;

        const qtdePossivel = Math.min(qtdeDemanda, capMax - volumeAcumulado);
        if (qtdePossivel <= 0) break;
        if (!cabeNaCarga(dem, qtdePossivel)) continue;

        portosViagemRaw.push(dem.porto_destino_id);
        registrar(dem, qtdePossivel);
      }

      const portosViagem = otimizarSequenciaPortos(
        portosViagemRaw,
        premissas.porto_origem_id,
        matriz_distancias
      );

      if (portosViagem.length === 0) {
        disponibilidadeNavios[navioDisp.id] = addDias(dataAtual, 3);
        demandasRestantes = demandasOrdenadas.filter((d) => !demandasAtendidas.has(d.id));
        continue;
      }

      // Verifica ocupação mínima (na unidade do navio)
      const ocupacaoPct = capNavio > 0 ? (volumeAcumulado / capNavio) * 100 : 0;
      if (ocupacaoPct < p.ocMin && tipo !== 'OTIMISTA') {
        disponibilidadeNavios[navioDisp.id] = addDias(dataAtual, 1);
        demandasRestantes = demandasOrdenadas.filter((d) => !demandasAtendidas.has(d.id));
        continue;
      }

      const r = montarViagem(
        navioDisp,
        dataAtual,
        portosViagem,
        demandasViagem,
        volumeAcumulado,
        pesoAcumulado,
        teuReeferAcumulado
      );
      if (!r) {
        disponibilidadeNavios[navioDisp.id] = addDias(dataAtual, 1);
        demandasRestantes = demandasOrdenadas.filter((d) => !demandasAtendidas.has(d.id));
        continue;
      }
      registrarViagem(r, navioDisp, demandasViagem);

      onProgress?.(
        40 + Math.min(50, iteracoes),
        `Planejando viagens... (${viagens.length} viagens geradas)`
      );
    }
    }

    /**
     * Planejamento pela data de necessidade: atende primeiro a demanda mais urgente,
     * com o navio que a entrega com menor atraso, e só junta à viagem outras cargas
     * que cheguem até o dia pedido sem atrasar as que já estão a bordo. A partida é
     * marcada para que nenhuma carga chegue mais de `antecedencia` dias antes do pedido.
     */
    function planejarNoPrazo() {
      const antecedencia = premissas.antecedencia_maxima_dias ?? ANTECEDENCIA_MAXIMA_PADRAO_DIAS;
      const urgencia: Record<string, number> = {};
      for (const d of demandas) {
        urgencia[d.id] =
          Date.parse(d.data_necessidade + 'T12:00:00Z') / DIA_MS +
          (aleatorio ? (aleatorio() - 0.5) * 2 * RUIDO_URGENCIA_DIAS : 0);
      }
      const semNavio = new Set<string>();
      const pendentes = () =>
        demandas
          .filter((d) => !demandasAtendidas.has(d.id) && !semNavio.has(d.id))
          .sort((a, b) => urgencia[a.id] - urgencia[b.id]);
      const saldoDe = (d: Demanda): Demanda => {
        const saldo = qtdeRestante[d.id] ?? quantidadeDemanda(d);
        return saldo < quantidadeDemanda(d) ? fracionarDemanda(d, saldo) : d;
      };

      /** Partida mais cedo que respeita a antecedência máxima; atraso de cada carga. */
      const agendar = (navio: Navio, itens: Demanda[], seq: string[]) => {
        const off = horasAteChegada(seq);
        let diaPartida = Date.parse(disponibilidadeNavios[navio.id] + 'T00:00:00Z') / DIA_MS;
        for (const d of itens) {
          const inicioJanela = Date.parse(d.data_necessidade + 'T00:00:00Z') - antecedencia * DIA_MS;
          const minDia = Math.ceil(
            (inicioJanela - (off[d.porto_destino_id] + 8) * 3_600_000) / DIA_MS
          );
          diaPartida = Math.max(diaPartida, minDia);
        }
        const partida = new Date(diaPartida * DIA_MS).toISOString().slice(0, 10);
        const atrasos: Record<string, number> = {};
        for (const d of itens) {
          atrasos[d.id] = diasAtraso(
            addHoras(partida + 'T08:00', off[d.porto_destino_id]),
            d.data_necessidade
          );
        }
        return { partida, atrasos };
      };

      /** Custo da viagem com estas cargas, ou Infinity se o calado não permite. */
      const custoViagem = (navio: Navio, partida: string, seq: string[], itens: Demanda[]): number => {
        let vol = 0;
        let pes = 0;
        let ref = 0;
        for (const d of itens) {
          vol += quantidadeDemanda(d);
          pes += pesoDemanda(d);
          ref += teuReeferDemanda(d);
        }
        const r = montarViagem(navio, partida, seq, itens, vol, pes, ref);
        return r ? r.viagem.custos.custo_total_usd : Infinity;
      };

      /** Menor custo de levar só esta carga, no navio compatível mais barato. */
      const cacheIsolado = new Map<string, number>();
      const custoIsolado = (dem: Demanda): number => {
        const qtde = quantidadeDemanda(dem);
        const chave = `${dem.id}|${Math.round(qtde)}`;
        const salvo = cacheIsolado.get(chave);
        if (salvo !== undefined) return salvo;
        const pinfo = portos.find((pt) => pt.id === dem.porto_destino_id);
        let melhor = Infinity;
        for (const nav of naviosAtivos) {
          if (!pinfo || !unidadeCompativel(nav, dem)) continue;
          const cap = capacidadeNavio(nav);
          if (cap <= 0) continue;
          const q = Math.min(qtde, cap);
          const parte = q < qtde - 1e-9 ? fracionarDemanda(dem, q) : dem;
          const c = custoViagem(nav, dem.data_necessidade, [dem.porto_destino_id], [parte]);
          if (Number.isFinite(c)) melhor = Math.min(melhor, (c / q) * qtde);
        }
        cacheIsolado.set(chave, melhor);
        return melhor;
      };

      // Uma carga só entra numa viagem se o custo a mais for menor que levá-la sozinha.
      // Nas partidas aleatórias, o critério varia um pouco para explorar outros planos.
      const fatorInsercao = aleatorio ? 0.75 + 0.5 * aleatorio() : 1;

      let iteracoes = 0;
      const MAX_ITER_PRAZO = 800;
      while (iteracoes++ < MAX_ITER_PRAZO) {
        const pend = pendentes();
        if (pend.length === 0) break;
        const alvo = saldoDe(pend[0]);
        const portoAlvo = portos.find((pt) => pt.id === alvo.porto_destino_id);
        if (!portoAlvo) {
          semNavio.add(alvo.id);
          continue;
        }

        // Navio que entrega a demanda mais urgente com menor atraso; entre os de mesmo
        // atraso, o de menor custo por unidade levando só essa carga
        let escolhido: { navio: Navio; qtde: number; atraso: number; custoUnit: number } | null = null;
        for (const nav of filaNavio) {
          if (disponibilidadeNavios[nav.id] > premissas.fim_periodo) continue;
          if (!unidadeCompativel(nav, alvo)) continue;
          if (!navioElegivelParaPorto(nav, portoAlvo, `${alvo.data_necessidade}T12:00`, premissas, previsoes_mare, restricoes_autoridade)) continue;
          const qtde = Math.min(quantidadeDemanda(alvo), capacidadeNavio(nav) * (p.ocMax / 100));
          if (qtde <= 0) continue;
          const fr = qtde / Math.max(quantidadeDemanda(alvo), 1e-9);
          if (pesoDemanda(alvo) * fr > (nav.capacidade_peso_t ?? Infinity) + 1e-6) continue;
          if (teuReeferDemanda(alvo) * fr > (nav.slots_reefer ?? Infinity) + 1e-6) continue;
          const ag = agendar(nav, [alvo], [alvo.porto_destino_id]);
          if (ag.partida > premissas.fim_periodo) continue;
          const atraso = ag.atrasos[alvo.id];
          const parte = qtde < quantidadeDemanda(alvo) - 1e-9 ? fracionarDemanda(alvo, qtde) : alvo;
          const custo = custoViagem(nav, ag.partida, [alvo.porto_destino_id], [parte]);
          if (!Number.isFinite(custo)) continue;
          const custoUnit = (custo / qtde) * (aleatorio ? 1 + 0.3 * aleatorio() : 1);
          if (
            !escolhido ||
            atraso < escolhido.atraso ||
            (atraso === escolhido.atraso &&
              p.escolhaNavio !== 'fila' &&
              custoUnit < escolhido.custoUnit - 1e-9)
          ) {
            escolhido = { navio: nav, qtde, atraso, custoUnit };
          }
        }
        if (!escolhido) {
          semNavio.add(alvo.id);
          continue;
        }

        const navio = escolhido.navio;
        const capNavio = capacidadeNavio(navio);
        const capMax = capNavio * (p.ocMax / 100);
        const capPeso = navio.capacidade_peso_t ?? Infinity;
        const slotsReefer = navio.slots_reefer ?? Infinity;
        const itens: Demanda[] = [];
        let volume = 0;
        let peso = 0;
        let reefer = 0;
        const embarcar = (dem: Demanda, qtde: number) => {
          const fr = qtde / Math.max(quantidadeDemanda(dem), 1e-9);
          itens.push(fr < 1 - 1e-9 ? fracionarDemanda(dem, qtde) : dem);
          volume += qtde;
          peso += pesoDemanda(dem) * fr;
          reefer += teuReeferDemanda(dem) * fr;
        };
        embarcar(alvo, escolhido.qtde);
        let seq = [alvo.porto_destino_id];
        let ag = agendar(navio, itens, seq);
        let custoAtual = custoViagem(navio, ag.partida, seq, itens);

        for (const original of pend.slice(1)) {
          if (volume >= capMax - 1e-6) break;
          const e = saldoDe(original);
          if (!unidadeCompativel(navio, e)) continue;
          const pinfo = portos.find((pt) => pt.id === e.porto_destino_id);
          if (!pinfo) continue;
          if (!navioElegivelParaPorto(navio, pinfo, `${e.data_necessidade}T12:00`, premissas, previsoes_mare, restricoes_autoridade)) continue;
          if (!produtosCompativeis([...itens, e])) continue;
          const portoNovo = !seq.includes(e.porto_destino_id);
          if (portoNovo && seq.length >= maxPortosEfetivo) continue;
          const qtde = Math.min(quantidadeDemanda(e), capMax - volume);
          if (qtde <= 0) continue;
          // Carga que não cabe inteira fica para outra viagem: dividir aqui deixaria
          // o restante para depois e poderia atrasá-lo.
          if (qtde < quantidadeDemanda(e) - 1e-6) continue;
          const fr = qtde / Math.max(quantidadeDemanda(e), 1e-9);
          if (peso + pesoDemanda(e) * fr > capPeso + 1e-6) continue;
          if (reefer + teuReeferDemanda(e) * fr > slotsReefer + 1e-6) continue;
          const eq = fr < 1 - 1e-9 ? fracionarDemanda(e, qtde) : e;
          const novaSeq = portoNovo
            ? otimizarSequenciaPortos([...seq, e.porto_destino_id], premissas.porto_origem_id, matriz_distancias)
            : seq;
          const novo = agendar(navio, [...itens, eq], novaSeq);
          if (novo.partida > premissas.fim_periodo) continue;
          if (novo.atrasos[eq.id] > 0) continue;
          if (itens.some((it) => novo.atrasos[it.id] > ag.atrasos[it.id])) continue;
          if (!respeitaJanelaRessuprimento(e, novo.partida, ultimaEntregaPorto[e.porto_destino_id])) continue;
          const custoNovo = custoViagem(navio, novo.partida, novaSeq, [...itens, eq]);
          if (!Number.isFinite(custoNovo)) continue;
          if (p.insercao !== 'sempre' && custoNovo - custoAtual > fatorInsercao * custoIsolado(eq)) continue;
          embarcar(e, qtde);
          seq = novaSeq;
          ag = novo;
          custoAtual = custoNovo;
        }

        // Ocupação abaixo do mínimo: espera um dia se isso não atrasa nenhuma carga
        const ocupacaoPct = capNavio > 0 ? (volume / capNavio) * 100 : 0;
        if (ocupacaoPct < p.ocMin) {
          const dispAnterior = disponibilidadeNavios[navio.id];
          disponibilidadeNavios[navio.id] = addDias(ag.partida, 1);
          const adiado = agendar(navio, itens, seq);
          const semPiora =
            adiado.partida <= premissas.fim_periodo &&
            itens.every((it) => adiado.atrasos[it.id] <= ag.atrasos[it.id]);
          if (semPiora) continue;
          disponibilidadeNavios[navio.id] = dispAnterior;
        }

        const r = montarViagem(navio, ag.partida, seq, itens, volume, peso, reefer);
        if (!r) {
          disponibilidadeNavios[navio.id] = addDias(ag.partida, 1);
          continue;
        }
        registrarViagem(r, navio, itens);
        onProgress?.(
          40 + Math.min(50, viagens.length * 5),
          `Planejando viagens no prazo... (${viagens.length} viagens geradas)`
        );
      }
    }

    onProgress?.(90, 'Calculando métricas finais...');

    // Demanda e entrega segregadas por unidade (CBM / TEU)
    const demandadoCbm = demandas
      .filter((d) => unidadeDemanda(d) === 'CBM')
      .reduce((s, d) => s + d.volume_cbm, 0);
    const demandadoTeu = demandas
      .filter((d) => unidadeDemanda(d) === 'TEU')
      .reduce((s, d) => s + quantidadeDemanda(d), 0);
    const entregueCbm = viagens
      .filter((v) => (v.unidade_carga ?? 'CBM') === 'CBM')
      .reduce((s, v) => s + v.volume_total_cbm, 0);
    const entregueTeu = viagens
      .filter((v) => v.unidade_carga === 'TEU')
      .reduce((s, v) => s + (v.volume_total_teu ?? 0), 0);

    const unidadePrincipal = demandadoTeu > demandadoCbm ? 'TEU' : 'CBM';
    const reeferTotal = viagens.reduce((s, v) => s + (v.teu_reefer_total ?? 0), 0);

    // % de demanda atendida combinando as unidades presentes
    const pcts: number[] = [];
    if (demandadoCbm > 0) pcts.push((entregueCbm / demandadoCbm) * 100);
    if (demandadoTeu > 0) pcts.push((entregueTeu / demandadoTeu) * 100);
    const demandaAtendidaPct = pcts.length > 0 ? pcts.reduce((a, b) => a + b, 0) / pcts.length : 0;

    const custoTotalUsd = viagens.reduce((s, v) => s + v.custos.custo_total_usd, 0);
    let entregasAtrasadas = 0;
    let atrasoMaximo = 0;
    for (const v of viagens)
      for (const pa of v.paradas) {
        const a = pa.atraso_dias ?? 0;
        if (a > 0) entregasAtrasadas++;
        if (a > atrasoMaximo) atrasoMaximo = a;
      }
    const ocupacaoMedia =
      viagens.length > 0
        ? viagens.reduce((s, v) => s + v.ocupacao_pct, 0) / viagens.length
        : 0;
    const entregueUnidadePrincipal = unidadePrincipal === 'TEU' ? entregueTeu : entregueCbm;

    const metricas: MetricasCenario = {
      total_viagens: viagens.length,
      volume_total_entregue_cbm: entregueCbm,
      volume_total_demandado_cbm: demandadoCbm,
      demanda_atendida_pct: demandaAtendidaPct,
      custo_total_usd: custoTotalUsd,
      custo_total_brl: custoTotalUsd * premissas.taxa_cambio_usd_brl,
      custo_medio_por_cbm_usd:
        entregueUnidadePrincipal > 0 ? custoTotalUsd / entregueUnidadePrincipal : 0,
      ocupacao_media_pct: ocupacaoMedia,
      total_navios_tc_usados: new Set(
        viagens.filter((v) => v.tipo_navio === 'TC').map((v) => v.navio_id)
      ).size,
      total_navios_spot_usados: new Set(
        viagens.filter((v) => v.tipo_navio === 'SPOT').map((v) => v.navio_id)
      ).size,
      tempo_execucao_ms: Date.now() - inicio,
      unidade_carga: unidadePrincipal,
      volume_total_entregue_teu: entregueTeu,
      volume_total_demandado_teu: demandadoTeu,
      teu_reefer_total: reeferTotal > 0 ? +reeferTotal.toFixed(2) : undefined,
      entregas_atrasadas: entregasAtrasadas,
      atraso_maximo_dias: atrasoMaximo,
    };

    onProgress?.(100, 'Otimização concluída!');

    return {
      tipo,
      ...labels[tipo],
      viagens,
      metricas,
      status: 'CONCLUIDO',
    };
  } catch (err) {
    return {
      tipo,
      label: tipo,
      descricao: '',
      viagens: [],
      metricas: {
        total_viagens: 0,
        volume_total_entregue_cbm: 0,
        volume_total_demandado_cbm: 0,
        demanda_atendida_pct: 0,
        custo_total_usd: 0,
        custo_total_brl: 0,
        custo_medio_por_cbm_usd: 0,
        ocupacao_media_pct: 0,
        total_navios_tc_usados: 0,
        total_navios_spot_usados: 0,
        tempo_execucao_ms: Date.now() - inicio,
      },
      status: 'ERRO',
      erro: String(err),
    };
  }
}

// ═══════════════════════════════════════════════════════════════
// CENÁRIO RECOMENDADO
// ═══════════════════════════════════════════════════════════════

/**
 * Recomenda, entre os cenários que atendem a maior parcela da demanda (tolerância
 * de 0,5 ponto percentual), o de menor atraso máximo nas entregas e, depois, o de
 * menor custo total. Cenários sem viagem nunca são recomendados: custo zero com
 * demanda zero não é economia.
 */
export function escolherCenarioRecomendado(cenarios: CenarioOtimizacao[]): CenarioOtimizacao {
  const validos = cenarios.filter(
    (c) => c.status === 'CONCLUIDO' && c.metricas.total_viagens > 0
  );
  if (validos.length === 0) return cenarios[0];
  const maiorCobertura = Math.max(...validos.map((c) => c.metricas.demanda_atendida_pct));
  const candidatos = validos.filter(
    (c) => c.metricas.demanda_atendida_pct >= maiorCobertura - 0.5
  );
  // Entre os de maior cobertura: menor atraso máximo, depois menor custo
  return candidatos.reduce((melhor, c) => {
    const ac = c.metricas.atraso_maximo_dias ?? 0;
    const am = melhor.metricas.atraso_maximo_dias ?? 0;
    if (ac !== am) return ac < am ? c : melhor;
    const dc = c.metricas.custo_total_usd - melhor.metricas.custo_total_usd;
    if (Math.abs(dc) < 1) return c.tipo === 'CUSTO_MINIMO' ? c : melhor; // empate: o de custo
    return dc < 0 ? c : melhor;
  });
}

/** Menor custo por unidade entregue (m³ ou TEU) entre os cenários com viagens. */
export function cenarioMenorCustoUnitario(cenarios: CenarioOtimizacao[]): CenarioOtimizacao {
  const validos = cenarios.filter(
    (c) => c.status === 'CONCLUIDO' && c.metricas.total_viagens > 0
  );
  if (validos.length === 0) return cenarios[0];
  return validos.reduce((melhor, c) =>
    c.metricas.custo_medio_por_cbm_usd < melhor.metricas.custo_medio_por_cbm_usd ? c : melhor
  );
}

// ═══════════════════════════════════════════════════════════════
// ORQUESTRADOR: EXECUTA OS 4 CENÁRIOS
// ═══════════════════════════════════════════════════════════════

export async function executarTodosCenarios(
  config: ConfiguracaoOtimizacao,
  onProgress?: (cenario: TipoCenario, pct: number, msg: string) => void
): Promise<ResultadoOtimizacao> {
  const tipos: TipoCenario[] = ['OTIMISTA', 'BASE', 'CONSERVADOR', 'CUSTO_MINIMO'];
  const cenarios: CenarioOtimizacao[] = [];

  for (const tipo of tipos) {
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    const cenario = executarOtimizacao(config, tipo, (pct, msg) =>
      onProgress?.(tipo, pct, msg)
    );
    cenarios.push(cenario);
  }

  const recomendado = escolherCenarioRecomendado(cenarios);

  return {
    id: `OTM-${Date.now()}`,
    timestamp: new Date().toISOString(),
    configuracao: config,
    cenarios,
    cenario_recomendado: recomendado.tipo,
    status_geral: 'CONCLUIDO',
    comparativo: {
      melhor_custo: cenarioMenorCustoUnitario(cenarios).tipo,
      melhor_demanda: cenarios.reduce((p, c) => 
        c.metricas.demanda_atendida_pct > p.metricas.demanda_atendida_pct ? c : p
      ).tipo,
      custo_total_minimo_usd: recomendado.metricas.custo_total_usd,
    }
  };
}

export function gerarJsonSaida(resultado: ResultadoOtimizacao): string {
  const payload = {
    type: 4,
    metaheuristica: 'multi_porto_heuristica_v3.3',
    timestamp: resultado.timestamp,
    id_execucao: resultado.id,
    cenario_recomendado: resultado.cenario_recomendado,
    cenarios: resultado.cenarios.map((c) => ({
      tipo: c.tipo,
      label: c.label,
      status: c.status,
      metricas: c.metricas,
      viagens: c.viagens.map((v) => ({
        id: v.id,
        navio: { id: v.navio_id, nome: v.navio_nome, tipo: v.tipo_navio },
        periodo: { inicio: v.data_partida, fim: v.data_retorno, duracao_dias: v.duracao_dias },
        carga: {
          unidade: v.unidade_carga ?? 'CBM',
          volume_cbm: v.volume_total_cbm,
          capacidade_cbm: v.capacidade_navio_cbm,
          volume_teu: v.volume_total_teu,
          capacidade_teu: v.capacidade_navio_teu,
          peso_total_t: v.peso_total_t,
          teu_reefer: v.teu_reefer_total,
          ocupacao_pct: v.ocupacao_pct,
        },
        rota: {
          distancia_total_nm: v.distancia_total_nm,
          paradas: v.paradas,
        },
        custos: v.custos,
      })),
    })),
  };
  return JSON.stringify(payload, null, 2);
}
