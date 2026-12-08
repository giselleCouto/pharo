import {
  Porto,
  Navio,
  MatrizDistancia,
  Demanda,
  Premissas,
  ConfiguracaoOtimizacao,
} from '@/lib/types';

// ═══════════════════════════════════════════════════════════════
// DADOS DE EXEMPLO — PHAROS v3.3
// Distribuição de combustíveis por cabotagem a partir do Porto do Itaqui (MA).
// Todos os portos do exemplo têm maré ajustada às Tábuas de Marés da DHN
// (src/lib/mareHarmonicas.ts). Distâncias: rota de planejamento do próprio
// Pharos entre os pontos de aproximação (scripts/testar-plano-viagem.ts).
// Navios, volumes, custos e calados são ILUSTRATIVOS.
// As datas são deslocadas para o presente quando o exemplo é carregado
// (ver deslocarDatasExemplo em src/lib/trialConfig.ts).
// ═══════════════════════════════════════════════════════════════

/** Versão do exemplo: ao mudar, a conta demo recarrega a configuração padrão. */
export const VERSAO_EXEMPLO = '2026-12-itaqui-v1';

export const PORTOS_DEFAULT: Porto[] = [
  {
    id: 'ITAQUI',
    nome: 'Porto do Itaqui',
    codigo: 'ITAQUI',
    latitude: -2.57,
    longitude: -44.36,
    calado_max_metros: 18.0,
    dias_operacao: 2.0,
    despesas_portuarias_usd: 18000,
    profundidade_canal_m: 19.0,
    amplitude_media_m: 5.2,
    restricao_noturna: false,
    referencial_datum: 'ZH',
    offset_mare_m: 0,
  },
  {
    id: 'VILA_DO_CONDE',
    nome: 'Terminal de Vila do Conde',
    codigo: 'VDC',
    latitude: -1.53,
    longitude: -48.78,
    calado_max_metros: 14.5,
    dias_operacao: 1.5,
    despesas_portuarias_usd: 14000,
    profundidade_canal_m: 16.5,
    amplitude_media_m: 4.0,
    restricao_noturna: false,
    referencial_datum: 'ZH',
    offset_mare_m: 0,
  },
  {
    id: 'PECÉM',
    nome: 'Terminal Portuário do Pecém',
    codigo: 'PECÉM',
    latitude: -3.54,
    longitude: -38.80,
    calado_max_metros: 15.0,
    dias_operacao: 2.0,
    despesas_portuarias_usd: 14000,
    profundidade_canal_m: 14.5,
    amplitude_media_m: 2.5,
    restricao_noturna: true,
    referencial_datum: 'ZH',
    offset_mare_m: 0,
  },
  {
    id: 'MUCURIPE',
    nome: 'Porto de Mucuripe (Fortaleza)',
    codigo: 'MUCURIPE',
    latitude: -3.72,
    longitude: -38.48,
    calado_max_metros: 10.5,
    dias_operacao: 1.5,
    despesas_portuarias_usd: 11000,
    profundidade_canal_m: 11.0,
    amplitude_media_m: 2.6,
    restricao_noturna: true,
    referencial_datum: 'ZH',
    offset_mare_m: 0,
  },
  {
    id: 'SUAPE',
    nome: 'Porto de Suape',
    codigo: 'SUAPE',
    latitude: -8.40,
    longitude: -34.98,
    calado_max_metros: 15.5,
    dias_operacao: 2.0,
    despesas_portuarias_usd: 15000,
    profundidade_canal_m: 15.5,
    amplitude_media_m: 2.1,
    restricao_noturna: false,
    referencial_datum: 'ZH',
    offset_mare_m: 0,
  },
];

// Dias de trânsito a ~12 nós (288 NM/dia).
const rota = (a: string, b: string, nm: number): MatrizDistancia => ({
  porto_origem_id: a,
  porto_destino_id: b,
  distancia_nm: nm,
  dias_transito: Math.round((nm / 288) * 10) / 10,
});

export const MATRIZ_DISTANCIAS_DEFAULT: MatrizDistancia[] = [
  rota('ITAQUI', 'VILA_DO_CONDE', 267),
  rota('ITAQUI', 'PECÉM', 348),
  rota('ITAQUI', 'MUCURIPE', 369),
  rota('ITAQUI', 'SUAPE', 790),
  rota('VILA_DO_CONDE', 'PECÉM', 583),
  rota('VILA_DO_CONDE', 'MUCURIPE', 604),
  rota('VILA_DO_CONDE', 'SUAPE', 1025),
  rota('PECÉM', 'MUCURIPE', 22),
  rota('PECÉM', 'SUAPE', 446),
  rota('MUCURIPE', 'SUAPE', 427),
];

export const NAVIOS_DEFAULT: Navio[] = [
  {
    id: 'NAV001',
    nome: 'NT Atlântico',
    tipo: 'TC',
    capacidade_cbm: 45000,
    calado_carregado_metros: 12.2,
    calado_vazio_metros: 8.0,
    custo_tc_diario_usd: 21000,
    perfil_consumo: {
      velocidade_no: 12,
      consumo_carregado_mt_dia: 33,
      consumo_vazio_mt_dia: 27,
      consumo_descarga_mt_dia: 5,
    },
    velocidade_referencia: 'ECO',
    ativo: true,
  },
  {
    id: 'NAV002',
    nome: 'NT Boreal',
    tipo: 'TC',
    capacidade_cbm: 38000,
    calado_carregado_metros: 11.6,
    calado_vazio_metros: 7.6,
    custo_tc_diario_usd: 18500,
    perfil_consumo: {
      velocidade_no: 13,
      consumo_carregado_mt_dia: 30,
      consumo_vazio_mt_dia: 25,
      consumo_descarga_mt_dia: 4,
    },
    velocidade_referencia: 'ECO',
    ativo: true,
  },
  {
    id: 'NAV003',
    nome: 'NT Costeiro (spot)',
    tipo: 'SPOT',
    capacidade_cbm: 22000,
    calado_carregado_metros: 9.6,
    calado_vazio_metros: 6.0,
    custo_spot_fixo_usd: 75000,
    laytime_dias: 2,
    demurrage_usd_dia: 11000,
    perfil_consumo: {
      velocidade_no: 12,
      consumo_carregado_mt_dia: 22,
      consumo_vazio_mt_dia: 18,
      consumo_descarga_mt_dia: 3,
    },
    velocidade_referencia: 'MIN',
    ativo: true,
  },
];

const demanda = (
  id: string,
  porto: string,
  produto: string,
  volume: number,
  data: string,
  prioridade: Demanda['prioridade'],
  pid: string
): Demanda => ({
  id,
  porto_destino_id: porto,
  produto,
  volume_cbm: volume,
  produtos: [{ id: pid, nome: produto, volume_cbm: volume }],
  data_necessidade: data,
  prioridade,
});

export const DEMANDAS_DEFAULT: Demanda[] = [
  demanda('DEM001', 'VILA_DO_CONDE', 'Diesel S10', 30000, '2026-12-12', 'ALTA', 'P1'),
  demanda('DEM002', 'PECÉM', 'Gasolina C', 20000, '2026-12-13', 'ALTA', 'P2'),
  demanda('DEM003', 'MUCURIPE', 'Diesel S10', 18000, '2026-12-14', 'ALTA', 'P3'),
  demanda('DEM004', 'SUAPE', 'Diesel S10', 14000, '2026-12-16', 'MEDIA', 'P4'),
  demanda('DEM005', 'VILA_DO_CONDE', 'Gasolina C', 16000, '2026-12-21', 'MEDIA', 'P5'),
  demanda('DEM006', 'PECÉM', 'Diesel S10', 22000, '2026-12-24', 'MEDIA', 'P6'),
  demanda('DEM007', 'SUAPE', 'Gasolina C', 9000, '2026-12-27', 'MEDIA', 'P7'),
  demanda('DEM008', 'MUCURIPE', 'Gasolina C', 17000, '2026-12-31', 'BAIXA', 'P8'),
];

export const PREMISSAS_DEFAULT: Premissas = {
  porto_origem_id: 'ITAQUI',
  inicio_periodo: '2026-12-09',
  fim_periodo: '2027-01-13',
  ocupacao_minima_pct: 60,
  ocupacao_ideal_pct: 85,
  ocupacao_maxima_pct: 100,
  min_portos_por_viagem: 1,
  max_portos_por_viagem: 0,
  intervalo_minimo_dias: 2,
  viagens_mes_tc: 4,
  bunker_preco_usd_mt: 580,
  taxa_cambio_usd_brl: 5.15,
  percentil_performance: 50,
  origem_sempre_temadre: false,
  // ── Maré e Calado ─────────────────────────────────────────────
  usar_previsao_mare: true,
  margem_seguranca_mare_m: 0.50,
  margem_meteorologica_m: 0.50,
  worldtides_api_key: '',
  // ── Margens de Lucro ──────────────────────────────────────────
  margem_lucro_alvo_pct: 60,
  // ── Contêiner ─────────────────────────────────────────────────
  unidade_carga_padrao: 'CBM',
  custo_energia_reefer_usd_dia_teu: 8,
};

export const CONFIGURACAO_DEFAULT: ConfiguracaoOtimizacao = {
  portos: PORTOS_DEFAULT,
  matriz_distancias: MATRIZ_DISTANCIAS_DEFAULT,
  navios: NAVIOS_DEFAULT,
  demandas: DEMANDAS_DEFAULT,
  premissas: PREMISSAS_DEFAULT,
};
