/**
 * ══════════════════════════════════════════════════════════════════════════
 *  MOTOR DE MARÉ — PHAROS (TypeScript / browser)
 *  Espelho do tide_engine.py — roda 100% client-side sem API key
 * ══════════════════════════════════════════════════════════════════════════
 *
 *  Fontes suportadas:
 *    1. WorldTides API  (se api_key fornecida)
 *    2. Síntese Harmônica Local — sempre disponível, precisão ±10-20 cm
 *
 *  PLANEJAMENTO 2 MESES À FRENTE:
 *    A maré astronômica é determinística. A incerteza é meteorológica
 *    (surge ±0,3 m). Use margem_meteorologica_m ≥ 0.5 m para planejo antecipado.
 */

import type { JanelaMare, ValidacaoCalado, RestricoesMare, PontoMare, Porto, FonteCaladoMare, TrechoAcesso, RestricaoAutoridade } from './types';
import { FREQ_RAD_H, HARMONICAS_DHN, NIVEL_MEDIO_M, type Harmonica } from './mareHarmonicas';

// ─────────────────────────────────────────────────────────────────────────────
// CONFIGURAÇÕES DOS PORTOS BRASILEIROS
// ─────────────────────────────────────────────────────────────────────────────
export const PORTOS_MARE: Record<string, {
  nome: string; lat: number; lon: number;
  profundidade_m: number; amplitude_media_m: number;
  restricao_noturna: boolean;
}> = {
  TEMADRE:      { nome: 'Terminal de Madre de Deus',   lat: -12.75, lon: -38.62, profundidade_m: 14.0, amplitude_media_m: 2.3, restricao_noturna: false },
  SUAPE:        { nome: 'Porto de Suape',              lat: -8.40,  lon: -34.98, profundidade_m: 15.5, amplitude_media_m: 2.1, restricao_noturna: false },
  PECÉM:        { nome: 'Terminal Portuário do Pecém', lat: -3.54,  lon: -38.80, profundidade_m: 14.5, amplitude_media_m: 2.5, restricao_noturna: true  },
  MUCURIPE:     { nome: 'Porto de Mucuripe',           lat: -3.72,  lon: -38.48, profundidade_m: 11.0, amplitude_media_m: 2.6, restricao_noturna: true  },
  ITAQUI:       { nome: 'Porto do Itaqui',             lat: -2.57,  lon: -44.36, profundidade_m: 19.0, amplitude_media_m: 5.2, restricao_noturna: false },
  VILA_DO_CONDE:{ nome: 'Terminal Vila do Conde',      lat: -1.53,  lon: -48.78, profundidade_m: 16.5, amplitude_media_m: 4.0, restricao_noturna: false },
  SANTOS:       { nome: 'Porto de Santos',             lat: -23.96, lon: -46.32, profundidade_m: 15.0, amplitude_media_m: 1.0, restricao_noturna: false },
  PARANAGUÁ:    { nome: 'Porto de Paranaguá',          lat: -25.50, lon: -48.52, profundidade_m: 12.5, amplitude_media_m: 1.5, restricao_noturna: true  },
  ITAJAÍ:       { nome: 'Porto de Itajaí',             lat: -26.91, lon: -48.65, profundidade_m: 11.0, amplitude_media_m: 1.0, restricao_noturna: false },
  RIO_GRANDE:   { nome: 'Porto do Rio Grande',         lat: -32.04, lon: -52.10, profundidade_m: 14.0, amplitude_media_m: 0.4, restricao_noturna: false },
};

// ─────────────────────────────────────────────────────────────────────────────
// HARMÔNICAS — convenção deste motor:
//   eta(t) = nível médio + Σ A·cos(freq·tJ − fase),  tJ = horas desde J2000 (UTC)
//
// Os dez portos do catálogo têm 53 componentes ajustadas à Tábua de Marés DHN 2025
// de cada porto (src/lib/mareHarmonicas.ts — arquivo gerado; FONTE_DHN indica a
// estação). Validação contra os extremos oficiais: scripts/validar-mare-dhn.ts.
// Sem correção nodal: reajustar a cada ano com a tábua DHN do ano.
// ─────────────────────────────────────────────────────────────────────────────

// Cópia mutável: garantirPortoMare() acrescenta portos com síntese aproximada.
const HARMONICAS: Record<string, Harmonica> = { ...HARMONICAS_DHN };

// Nível médio usado por portos fora do catálogo (síntese aproximada).
const NIVEL_MEDIO_PADRAO_M = 1.0;

// ─────────────────────────────────────────────────────────────────────────────
// COBERTURA DATA-DRIVEN DE PORTOS
//   Portos sem harmônicas catalogadas recebem uma SÍNTESE APROXIMADA, derivada
//   da amplitude média informada no cadastro. A fonte é marcada como
//   'aproximada' para que a UI e o relatório não apresentem como alta precisão.
// ─────────────────────────────────────────────────────────────────────────────
const PORTOS_APROXIMADOS = new Set<string>();

/** Amplitude média de referência (porto-base das harmônicas completas). */
const AMPLITUDE_REFERENCIA_M = 2.3; // TEMADRE

/** Deriva um conjunto harmônico aproximado escalando o porto de referência. */
function derivarHarmonicaAproximada(amplitudeMediaM: number): Harmonica {
  const base = HARMONICAS['TEMADRE'];
  const escala =
    amplitudeMediaM > 0 ? amplitudeMediaM / AMPLITUDE_REFERENCIA_M : 1;
  const out: Harmonica = {};
  for (const [comp, [amp, fase]] of Object.entries(base)) {
    out[comp] = [+(amp * escala).toFixed(3), fase];
  }
  return out;
}

/** Indica se as harmônicas de um porto são completas ('mare') ou aproximadas. */
export function fonteHarmonicaPorto(portoId: string): FonteCaladoMare {
  if (PORTOS_APROXIMADOS.has(portoId)) return 'aproximada';
  if (HARMONICAS[portoId]) return 'mare';
  return 'aproximada';
}

/**
 * Garante que um porto tenha dados de maré utilizáveis. Se já houver harmônicas
 * completas, retorna 'mare'. Caso contrário, registra uma síntese aproximada a
 * partir da amplitude média do cadastro e retorna 'aproximada'.
 */
export function garantirPortoMare(porto: Porto): FonteCaladoMare {
  if (HARMONICAS[porto.id] && !PORTOS_APROXIMADOS.has(porto.id)) {
    return 'mare';
  }
  if (HARMONICAS[porto.id] && PORTOS_APROXIMADOS.has(porto.id)) {
    return 'aproximada';
  }
  const amplitude = porto.amplitude_media_m ?? AMPLITUDE_REFERENCIA_M;
  const profundidade =
    porto.profundidade_canal_m ?? porto.calado_max_metros ?? 12.0;
  PORTOS_MARE[porto.id] = {
    nome: porto.nome,
    lat: porto.latitude,
    lon: porto.longitude,
    profundidade_m: profundidade,
    amplitude_media_m: amplitude,
    restricao_noturna: porto.restricao_noturna ?? false,
  };
  HARMONICAS[porto.id] = derivarHarmonicaAproximada(amplitude);
  PORTOS_APROXIMADOS.add(porto.id);
  return 'aproximada';
}

// ─────────────────────────────────────────────────────────────────────────────
// HORAS DESDE J2000 (01/01/2000 12:00 UTC) — âncora das harmônicas
// ─────────────────────────────────────────────────────────────────────────────
function t0Horas(dt: Date): number {
  const J2000 = Date.UTC(2000, 0, 1, 12, 0, 0);
  return (dt.getTime() - J2000) / 3_600_000;
}

// ─────────────────────────────────────────────────────────────────────────────
// SÍNTESE HARMÔNICA
// ─────────────────────────────────────────────────────────────────────────────
export function preverMareHarmonico(
  portoId: string,
  inicio: Date,
  dias = 7,
  intervaloMin = 30,
): PontoMare[] {
  const harmonicas = HARMONICAS[portoId] ?? HARMONICAS['TEMADRE'];
  const nivelMedio = NIVEL_MEDIO_M[portoId] ?? NIVEL_MEDIO_PADRAO_M;
  const t0 = t0Horas(inicio);
  const nPts = Math.ceil((dias * 24 * 60) / intervaloMin);
  const pontos: PontoMare[] = [];

  for (let i = 0; i < nPts; i++) {
    const tH = t0 + (i * intervaloMin) / 60;
    let eta = 0;
    for (const [comp, [amp, faseDeg]] of Object.entries(harmonicas)) {
      const freq = FREQ_RAD_H[comp] ?? 0;
      const fase = (faseDeg * Math.PI) / 180;
      eta += amp * Math.cos(freq * tH - fase);
    }
    const dt = new Date(inicio.getTime() + i * intervaloMin * 60_000);
    pontos.push({ dt: dt.toISOString(), altura_m: +(eta + nivelMedio).toFixed(3), tipo: 'height' });
  }
  return pontos;
}

// ─────────────────────────────────────────────────────────────────────────────
// WORLDTIDES API (cliente browser)
// ─────────────────────────────────────────────────────────────────────────────
export async function buscarMareWorldTides(
  lat: number, lon: number,
  dataInicio: string,          // YYYY-MM-DD
  dias = 7,
  apiKey: string,
): Promise<PontoMare[] | null> {
  try {
    const params = new URLSearchParams({
      heights: '', extremes: '',
      lat: String(lat), lon: String(lon),
      date: dataInicio, days: String(dias),
      datum: 'CD', step: '1800', key: apiKey,
    });
    const resp = await fetch(`https://www.worldtides.info/api/v3?${params}`);
    const json = await resp.json();
    if (json.status !== 200) return null;

    const pontos: PontoMare[] = json.heights?.map((h: { date: string; height: number }) => ({
      dt: h.date, altura_m: +h.height.toFixed(3), tipo: 'height' as const,
    })) ?? [];

    // Sobrescreve extremos com labels High/Low
    for (const e of (json.extremes ?? [])) {
      pontos.push({ dt: e.date, altura_m: +e.height.toFixed(3), tipo: e.type as 'High' | 'Low' });
    }
    pontos.sort((a, b) => a.dt.localeCompare(b.dt));
    return pontos;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ORQUESTRADOR DE FONTES
// ─────────────────────────────────────────────────────────────────────────────
export async function obterPrevisaoMare(
  portoId: string,
  inicio: Date,
  dias = 7,
  apiKey = '',
): Promise<PontoMare[]> {
  const porto = PORTOS_MARE[portoId];
  if (porto && apiKey) {
    const pts = await buscarMareWorldTides(
      porto.lat, porto.lon,
      inicio.toISOString().slice(0, 10), dias, apiKey,
    );
    if (pts) return pts;
  }
  return preverMareHarmonico(portoId, inicio, dias);
}

// ─────────────────────────────────────────────────────────────────────────────
// CALADO DISPONÍVEL (UKC) — COM SUPORTE A DATUM E OFFSET
// ─────────────────────────────────────────────────────────────────────────────
export function calcularCaladoDisponivel(
  alturaMare: number,
  profNominal: number,
  margemSeg = 0.50,
  margemMet = 0.30,
  offsetLocal = 0,
): number {
  // alturaMare já deve estar no datum do Zero Hidrográfico local
  const profEfetiva = profNominal + alturaMare + offsetLocal;
  return +(profEfetiva - margemSeg - margemMet).toFixed(2);
}

// ─────────────────────────────────────────────────────────────────────────────
// RESTRIÇÕES DA AUTORIDADE MARÍTIMA — profundidade por trecho e folga com vigência
//
//   calado possível(h) = min sobre os trechos de [ profundidade + maré(h) + offset
//                                                  − folga vigente(trecho, data)
//                                                  − margem meteorológica ]
//   folga vigente = a maior folga das regras em vigor naquela data (hora de Brasília)
//                   que cobrem o trecho, nunca menor que a margem de segurança global
//                   (uma regra mais branda não afrouxa a margem); sem regra, a margem.
//
//   Sem trechos e sem regra para o porto, a conta é exatamente a de sempre
//   (profundidade única do catálogo + maré − margem de segurança − margem met.).
// ─────────────────────────────────────────────────────────────────────────────

/** Trechos e regras da autoridade para um porto (tudo opcional). */
export interface AcessoPorto {
  trechos?: TrechoAcesso[];
  restricoes?: RestricaoAutoridade[];
}

const TRES_HORAS_MS = 3 * 3_600_000;

/** Data local (Brasília, UTC−3, sem horário de verão) AAAA-MM-DD de um instante. */
export function dataLocalBrasilia(ms: number): string {
  return new Date(ms - TRES_HORAS_MS).toISOString().slice(0, 10);
}

/** Regras do porto em vigor na data local AAAA-MM-DD. */
export function restricoesVigentes(
  portoId: string,
  restricoes: RestricaoAutoridade[] | undefined,
  data: string,
): RestricaoAutoridade[] {
  if (!restricoes?.length) return [];
  return restricoes.filter(r =>
    r.porto_id === portoId &&
    r.vigencia_inicio <= data &&
    (!r.vigencia_fim || data <= r.vigencia_fim),
  );
}

/** Indica se há algo cadastrado (trechos ou regra) que mude a conta do porto. */
export function temAcessoRestrito(portoId: string, acesso?: AcessoPorto): boolean {
  if (!acesso) return false;
  if (acesso.trechos?.length) return true;
  return !!acesso.restricoes?.some(r => r.porto_id === portoId);
}

export interface ParcelaTrecho {
  trecho_id: string;
  trecho_nome: string;
  profundidade_m: number;
  folga_m: number;
  /** Profundidade − folga − margem met. + offset: soma-se à maré para dar o calado. */
  base_m: number;
}

export interface AcessoNaData {
  parcelas: ParcelaTrecho[];
  so_mare_enchente: boolean;
}

/**
 * Resolve, para uma data local, a profundidade e a folga de cada trecho do porto.
 * Sem trechos cadastrados, o porto é um trecho único com a profundidade do catálogo.
 */
export function resolverAcessoNaData(
  portoId: string,
  data: string,
  acesso: AcessoPorto | undefined,
  margemSeg: number,
  margemMet: number,
  offsetLocal = 0,
): AcessoNaData {
  const profCatalogo = PORTOS_MARE[portoId]?.profundidade_m ?? 12.0;
  const trechos: TrechoAcesso[] = acesso?.trechos?.length
    ? acesso.trechos
    : [{ id: 'porto', nome: 'Acesso', profundidade_m: profCatalogo }];
  const vigentes = restricoesVigentes(portoId, acesso?.restricoes, data);
  const parcelas = trechos.map(t => {
    const cobrem = vigentes.filter(r => !r.trechos?.length || r.trechos.includes(t.id) || t.id === 'porto');
    // A regra só aperta: folga menor que a margem de segurança das premissas não a afrouxa.
    const folga = cobrem.length ? Math.max(margemSeg, ...cobrem.map(r => r.folga_quilha_m)) : margemSeg;
    return {
      trecho_id: t.id,
      trecho_nome: t.nome,
      profundidade_m: t.profundidade_m,
      folga_m: folga,
      base_m: t.profundidade_m + offsetLocal - folga - margemMet,
    };
  });
  return { parcelas, so_mare_enchente: vigentes.some(r => r.so_mare_enchente) };
}

/** Calado possível com a maré dada: o menor entre os trechos, e o trecho que limita. */
export function caladoPossivelTrechos(
  alturaMare: number,
  acessoNaData: AcessoNaData,
): { calado_m: number; limitante: ParcelaTrecho } {
  let limitante = acessoNaData.parcelas[0];
  for (const p of acessoNaData.parcelas) if (p.base_m < limitante.base_m) limitante = p;
  return { calado_m: +(limitante.base_m + alturaMare).toFixed(2), limitante };
}

/** Maré subindo no ponto i (diferença central; nas pontas, lateral). */
function mareEnchendo(pontos: PontoMare[], i: number): boolean {
  const a = pontos[Math.max(0, i - 1)].altura_m;
  const b = pontos[Math.min(pontos.length - 1, i + 1)].altura_m;
  return b > a;
}

/**
 * Calado possível em cada ponto da série, já com trechos, folga vigente na data
 * de cada ponto e o filtro de enchente. Pontos de vazante sob regra "só na
 * enchente" ficam com `bloqueado_enchente = true`.
 */
export function caladoPossivelSerie(
  portoId: string,
  pontos: PontoMare[],
  acesso: AcessoPorto | undefined,
  margemSeg = 0.50,
  margemMet = 0.30,
  offsetLocal = 0,
): { calado_m: number; limitante: ParcelaTrecho; so_mare_enchente: boolean; bloqueado_enchente: boolean }[] {
  const porData = new Map<string, AcessoNaData>();
  return pontos.map((pt, i) => {
    const data = dataLocalBrasilia(Date.parse(pt.dt));
    let a = porData.get(data);
    if (!a) {
      a = resolverAcessoNaData(portoId, data, acesso, margemSeg, margemMet, offsetLocal);
      porData.set(data, a);
    }
    const { calado_m, limitante } = caladoPossivelTrechos(pt.altura_m, a);
    return {
      calado_m,
      limitante,
      so_mare_enchente: a.so_mare_enchente,
      bloqueado_enchente: a.so_mare_enchente && !mareEnchendo(pontos, i),
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// JANELAS DE NAVEGAÇÃO
// ─────────────────────────────────────────────────────────────────────────────
export function calcularJanelasNavegacao(
  portoId: string,
  caladonavio: number,
  pontos: PontoMare[],
  margemSeg = 0.50,
  margemMet = 0.30,
  acesso?: AcessoPorto,
): JanelaMare[] {
  const porto = PORTOS_MARE[portoId];
  const prof = porto?.profundidade_m ?? 12.0;
  const restricaoNoturna = porto?.restricao_noturna ?? false;
  const janelas: JanelaMare[] = [];
  let janelaAtual: number[] = [];

  // Com trechos ou regra da autoridade: calado por trecho, folga na data e enchente.
  const serie = temAcessoRestrito(portoId, acesso)
    ? caladoPossivelSerie(portoId, pontos, acesso, margemSeg, margemMet)
    : null;
  const caladoEm = (i: number) =>
    serie ? serie[i].calado_m : calcularCaladoDisponivel(pontos[i].altura_m, prof, margemSeg, margemMet);

  const fechar = (idx: number[]) => {
    if (idx.length < 2) return;
    const pts = idx.map(i => pontos[i]);
    const alturas = pts.map(p => p.altura_m);
    const dur = (new Date(pts[pts.length-1].dt).getTime() - new Date(pts[0].dt).getTime()) / 3_600_000;
    // Ponto de maior calado da janela (a preamar, ou o fim da enchente)
    let iMax = idx[0];
    for (const i of idx) if (caladoEm(i) > caladoEm(iMax)) iMax = i;
    const janela: JanelaMare = {
      porto_id: portoId,
      data: pts[0].dt.slice(0, 10),
      inicio: pts[0].dt,
      fim: pts[pts.length - 1].dt,
      calado_max_disponivel_m: serie
        ? caladoEm(iMax)
        : calcularCaladoDisponivel(Math.max(...alturas), prof, margemSeg, margemMet),
      altura_mare_min_m: +Math.min(...alturas).toFixed(2),
      altura_mare_max_m: +Math.max(...alturas).toFixed(2),
      duracao_horas: +dur.toFixed(1),
      viavel: true,
      restricao_noturna_bloqueada: false,
    };
    if (serie) {
      janela.trecho_limitante = serie[iMax].limitante.trecho_nome;
      janela.folga_aplicada_m = serie[iMax].limitante.folga_m;
      if (serie[iMax].so_mare_enchente) janela.so_mare_enchente = true;
    }
    janelas.push(janela);
  };

  for (let i = 0; i < pontos.length; i++) {
    const pt = pontos[i];
    const cDisp = caladoEm(i);
    const hora = new Date(pt.dt).getUTCHours();
    const noturno = hora < 6 || hora >= 18;
    const bloqueioNoturno = restricaoNoturna && noturno && caladonavio > 13.0;
    const bloqueioEnchente = serie ? serie[i].bloqueado_enchente : false;
    const ok = cDisp >= caladonavio && !bloqueioNoturno && !bloqueioEnchente;

    if (ok) {
      janelaAtual.push(i);
    } else {
      fechar(janelaAtual);
      janelaAtual = [];
    }
  }
  fechar(janelaAtual);
  return janelas;
}

// ─────────────────────────────────────────────────────────────────────────────
// VALIDAÇÃO DE CHEGADA
// ─────────────────────────────────────────────────────────────────────────────
export function validarChegadaPorto(
  portoId: string,
  dataChegada: Date,
  caladoNavio: number,
  pontos: PontoMare[],
  margemSeg = 0.50,
  margemMet = 0.30,
  janelas: JanelaMare[] = [],
  acesso?: AcessoPorto,
): ValidacaoCalado {
  const porto = PORTOS_MARE[portoId];
  const prof = porto?.profundidade_m ?? 12.0;

  // Ponto mais próximo da chegada
  const chegadaMs = dataChegada.getTime();
  let iChegada = 0;
  for (let i = 1; i < pontos.length; i++) {
    if (Math.abs(new Date(pontos[i].dt).getTime() - chegadaMs) <
        Math.abs(new Date(pontos[iChegada].dt).getTime() - chegadaMs)) iChegada = i;
  }
  const ptChegada = pontos[iChegada];

  let cDisp: number;
  let bloqueioEnchente = false;
  if (temAcessoRestrito(portoId, acesso)) {
    // Calado por trecho com a folga vigente. Sob a regra "só na enchente", quem chega
    // na vazante só manobra quando a maré volta a subir: vale o calado do primeiro
    // ponto de enchente seguinte (perto da baixa-mar — conservador; sem espera modelada).
    const serie = caladoPossivelSerie(portoId, pontos, acesso, margemSeg, margemMet);
    let iUso = iChegada;
    if (serie[iChegada].bloqueado_enchente) {
      bloqueioEnchente = true;
      while (iUso < serie.length - 1 && serie[iUso].bloqueado_enchente) iUso++;
    }
    cDisp = serie[iUso].calado_m;
  } else {
    cDisp = calcularCaladoDisponivel(ptChegada.altura_m, prof, margemSeg, margemMet);
  }
  const aprovado = cDisp >= caladoNavio && !bloqueioEnchente;
  const margem = +(cDisp - caladoNavio).toFixed(2);

  const proximaJanela = janelas.find(j => new Date(j.inicio) > dataChegada);
  const msg = bloqueioEnchente
    ? `❌ Vazante: manobra só na maré enchente | Calado na próxima enchente: ${cDisp.toFixed(2)}m${
        proximaJanela ? ` | Próx janela: ${new Date(proximaJanela.inicio).toLocaleString('pt-BR')}` : ''
      }`
    : aprovado
    ? `✅ Aprovado | Disp: ${cDisp.toFixed(2)}m | Navio: ${caladoNavio}m | Margem: +${margem}m`
    : `❌ Reprovado | Disp: ${cDisp.toFixed(2)}m < Navio: ${caladoNavio}m | Deficit: ${margem}m${
        proximaJanela ? ` | Próx janela: ${new Date(proximaJanela.inicio).toLocaleString('pt-BR')}` : ''
      }`;

  return {
    porto_id: portoId,
    data_prevista_chegada: dataChegada.toISOString(),
    calado_navio_m: caladoNavio,
    calado_disponivel_m: cDisp,
    altura_mare_m: +ptChegada.altura_m.toFixed(2),
    margem_seguranca_m: margemSeg,
    aprovado,
    mensagem: msg,
    proxima_janela: proximaJanela,
    janelas_7dias: janelas,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// AJUSTE AUTOMÁTICO DE HORÁRIO DE CHEGADA
// ─────────────────────────────────────────────────────────────────────────────
export function ajustarHorarioChegada(
  dataIdeal: Date,
  janelas: JanelaMare[],
  maxEsperaHoras = 24,
): { novoHorario: Date | null; esperaHoras: number; motivo: string } {
  // Verifica se já está dentro de uma janela
  const emJanela = janelas.find(j =>
    new Date(j.inicio) <= dataIdeal && new Date(j.fim) >= dataIdeal
  );
  if (emJanela) return { novoHorario: dataIdeal, esperaHoras: 0, motivo: 'Horário ideal viável' };

  // Busca próxima janela dentro do limite de espera
  const candidatas = janelas
    .filter(j => new Date(j.inicio) > dataIdeal)
    .filter(j => (new Date(j.inicio).getTime() - dataIdeal.getTime()) / 3_600_000 <= maxEsperaHoras)
    .sort((a, b) => a.inicio.localeCompare(b.inicio));

  if (!candidatas.length) {
    return { novoHorario: null, esperaHoras: maxEsperaHoras, motivo: `Sem janela nas próximas ${maxEsperaHoras}h` };
  }

  const melhor = candidatas[0];
  const espera = +(( new Date(melhor.inicio).getTime() - dataIdeal.getTime()) / 3_600_000).toFixed(1);
  return {
    novoHorario: new Date(melhor.inicio),
    esperaHoras: espera,
    motivo: `Aguardar maré — espera de ${espera}h fundeado`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// GERAÇÃO DE RESTRIÇÕES DE MARÉ PARA O PAYLOAD (client-side)
// ─────────────────────────────────────────────────────────────────────────────
export async function gerarRestricoesMarePayload(
  portoIds: string[],
  periodoInicio: Date,
  periodoFim: Date,
  caladoReferencia: number,
  margemSeg = 0.50,
  margemMet = 0.50,   // conservador para 2 meses de antecedência
  apiKey = '',
): Promise<RestricoesMare> {
  const dias = Math.ceil((periodoFim.getTime() - periodoInicio.getTime()) / 86_400_000) + 14;
  const restricoes: RestricoesMare = {};

  for (const portoId of portoIds) {
    const porto = PORTOS_MARE[portoId];
    if (!porto) continue;

    const pontos = await obterPrevisaoMare(portoId, periodoInicio, dias, apiKey);
    const janelas = calcularJanelasNavegacao(portoId, caladoReferencia, pontos, margemSeg, margemMet);

    // Mapa horário de calado disponível (a cada 30 min)
    const caladoHorario: Record<string, number> = {};
    for (const pt of pontos) {
      const dt = new Date(pt.dt);
      if (dt.getUTCMinutes() === 0 || dt.getUTCMinutes() === 30) {
        const key = dt.toISOString().slice(0, 16);
        caladoHorario[key] = calcularCaladoDisponivel(pt.altura_m, porto.profundidade_m, margemSeg, margemMet);
      }
    }

    // Dias sem janela
    const datasComJanela = new Set(janelas.map(j => j.data));
    const diasSemJanela: string[] = [];
    for (let d = 0; d < dias; d++) {
      const data = new Date(periodoInicio.getTime() + d * 86_400_000).toISOString().slice(0, 10);
      if (!datasComJanela.has(data)) diasSemJanela.push(data);
    }

    restricoes[portoId] = {
      porto_nome: porto.nome,
      profundidade_m: porto.profundidade_m,
      calado_referencia_m: caladoReferencia,
      amplitude_media_m: porto.amplitude_media_m,
      restricao_noturna: porto.restricao_noturna,
      janelas_navegacao: janelas,
      calado_max_horario: caladoHorario,
      dias_sem_janela: diasSemJanela,
      total_janelas: janelas.length,
      total_horas_viaveis: +janelas.reduce((s, j) => s + j.duracao_horas, 0).toFixed(1),
    };
  }

  return restricoes;
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: resumo de maré para exibição
// ─────────────────────────────────────────────────────────────────────────────
export function resumoMarePorto(
  portoId: string,
  restricoes: RestricoesMare,
): { status: 'ok' | 'restrito' | 'bloqueado'; texto: string; cor: string } {
  const r = restricoes[portoId];
  if (!r) return { status: 'ok', texto: 'Sem dados de maré', cor: 'text-muted-foreground' };

  const pctViavel = r.total_horas_viaveis / (r.total_janelas * 24 || 1) * 100;
  const diasBloq = r.dias_sem_janela.length;

  if (diasBloq > r.total_janelas * 3) {
    return { status: 'bloqueado', texto: `${diasBloq} dias sem janela de maré viável`, cor: 'text-destructive' };
  }
  if (pctViavel < 50) {
    return { status: 'restrito', texto: `${r.total_janelas} janelas · ${r.total_horas_viaveis}h viáveis`, cor: 'text-warning' };
  }
  return { status: 'ok', texto: `${r.total_janelas} janelas · ${r.total_horas_viaveis}h viáveis`, cor: 'text-success' };
}
