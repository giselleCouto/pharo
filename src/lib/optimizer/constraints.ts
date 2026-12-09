import type { ClasseIMO, Demanda, Navio, Porto, Premissas, PrevisaoMarePorto, RestricaoAutoridade } from '../types';
import { resolverCaladoMaximoPorto, type CaladoEfetivoPorto } from '../mare';
import {
  preverMareHarmonico, validarChegadaPorto, calcularJanelasNavegacao, garantirPortoMare,
  dataLocalBrasilia, resolverAcessoNaData, temAcessoRestrito, type AcessoPorto,
} from '../tideEngine';

/** Matriz simplificada: produtos incompatíveis não podem compartilhar a mesma viagem. */
const INCOMPATIVEL: Record<string, string[]> = {
  'Diesel S10': ['Gasolina C', 'GLP'],
  'Gasolina C': ['Diesel S10', 'GLP'],
  GLP: ['Diesel S10', 'Gasolina C'],
};

/**
 * Segregação simplificada de classes IMDG/IMO que NÃO podem dividir o mesmo
 * navio sem segregação dedicada. Inspirado na tabela de segregação IMDG.
 * Pares listados (em qualquer ordem) são considerados incompatíveis.
 */
const IMO_INCOMPATIVEL: Record<string, string[]> = {
  '1': ['2', '3', '4', '5', '6', '7', '8', '9'], // explosivos: longe de tudo
  '7': ['1', '3', '4', '5'],                       // radioativos
  '3': ['1', '5', '7'],                            // líquidos inflamáveis x oxidantes
  '4': ['1', '5', '7'],                            // sólidos inflamáveis x oxidantes
  '5': ['1', '3', '4', '7'],                       // oxidantes
  '8': ['1'],                                      // corrosivos
};

function imoCompativel(a: ClasseIMO, b: ClasseIMO): boolean {
  if (a === 'NAO_PERIGOSA' || b === 'NAO_PERIGOSA') return true;
  if (a === b) return true; // mesma classe pode dividir (estiva por classe)
  return !(IMO_INCOMPATIVEL[a]?.includes(b) || IMO_INCOMPATIVEL[b]?.includes(a));
}

export function produtosCompativeis(demandas: Demanda[]): boolean {
  const nomes = new Set<string>();
  const classes = new Set<ClasseIMO>();
  for (const d of demandas) {
    const lista =
      d.produtos?.length > 0 ? d.produtos.map((p) => p.nome) : d.produto ? [d.produto] : [];
    for (const nome of lista) {
      for (const existente of nomes) {
        if (INCOMPATIVEL[nome]?.includes(existente) || INCOMPATIVEL[existente]?.includes(nome)) {
          return false;
        }
      }
      nomes.add(nome);
    }
    // Segregação de carga perigosa (IMDG/IMO)
    for (const prod of d.produtos ?? []) {
      const classe = prod.classe_imo ?? 'NAO_PERIGOSA';
      if (classe === 'NAO_PERIGOSA') continue;
      for (const existente of classes) {
        if (!imoCompativel(classe, existente)) return false;
      }
      classes.add(classe);
    }
  }
  return true;
}

// Cache do calado de planejamento: a mesma consulta (porto, navio, instante,
// margens) se repete muitas vezes entre cenários e entre iterações da heurística.
const cacheCalado = new Map<string, CaladoEfetivoPorto>();
const CACHE_CALADO_MAX = 20_000;

/** Trechos do porto e regras da autoridade que valem para ele. */
function acessoDoPorto(porto: Porto, restricoes?: RestricaoAutoridade[]): AcessoPorto | undefined {
  const doPorto = restricoes?.filter((r) => r.porto_id === porto.id);
  if (!porto.trechos?.length && !doPorto?.length) return undefined;
  return { trechos: porto.trechos, restricoes: doPorto };
}

/** Converte a data de referência (AAAA-MM-DD ou AAAA-MM-DDTHH:mm, UTC) em Date. */
function instanteRef(dataRefIso: string): Date {
  return new Date(dataRefIso.length === 10 ? dataRefIso + 'T12:00:00Z' : dataRefIso);
}

/**
 * Parte da chave do cache que depende da autoridade: a data local da consulta e,
 * por trecho, profundidade e folga vigente nessa data (e o filtro de enchente).
 * Vazia quando o porto não tem trechos nem regra — a chave fica como antes.
 */
function chaveAcesso(porto: Porto, acesso: AcessoPorto | undefined, dataRefIso: string, premissas: Premissas): string {
  if (!acesso || !temAcessoRestrito(porto.id, acesso)) return '';
  const data = dataLocalBrasilia(instanteRef(dataRefIso).getTime());
  const a = resolverAcessoNaData(
    porto.id, data, acesso,
    premissas.margem_seguranca_mare_m ?? 0.5, premissas.margem_meteorologica_m ?? 0.5,
  );
  // Data da regra e folga de cada trecho: muda a chave quando a regra entra ou sai de vigência.
  return [data, a.so_mare_enchente ? 'E' : '', ...a.parcelas.map((p) => `${p.trecho_id}:${p.profundidade_m}:${p.folga_m}`)].join('|');
}

export function resolverCaladoPlanejamento(
  porto: Porto,
  caladoNavioM: number,
  dataRefIso: string,
  premissas: Premissas,
  previsoes?: PrevisaoMarePorto[],
  restricoes?: RestricaoAutoridade[]
): CaladoEfetivoPorto {
  const acesso = acessoDoPorto(porto, restricoes);
  if (!premissas.usar_previsao_mare) {
    return calcularCaladoPlanejamento(porto, caladoNavioM, dataRefIso, premissas, previsoes, acesso);
  }
  const chave = [
    porto.id, porto.calado_max_metros, porto.profundidade_canal_m, porto.amplitude_media_m,
    caladoNavioM, dataRefIso, premissas.margem_seguranca_mare_m, premissas.margem_meteorologica_m,
    chaveAcesso(porto, acesso, dataRefIso, premissas),
  ].join('|');
  const emCache = cacheCalado.get(chave);
  if (emCache) return emCache;
  const r = calcularCaladoPlanejamento(porto, caladoNavioM, dataRefIso, premissas, previsoes, acesso);
  if (cacheCalado.size >= CACHE_CALADO_MAX) cacheCalado.clear();
  cacheCalado.set(chave, r);
  return r;
}

/**
 * Calado efetivo do porto num instante.
 * Com maré: o calado possível é o menor, entre os trechos do acesso, de
 * profundidade + maré − folga vigente na data − margem meteorológica. Sem trechos
 * nem regra da autoridade, é a conta de sempre com a margem de segurança global.
 */
function calcularCaladoPlanejamento(
  porto: Porto,
  caladoNavioM: number,
  dataRefIso: string,
  premissas: Premissas,
  previsoes?: PrevisaoMarePorto[],
  acesso?: AcessoPorto
): CaladoEfetivoPorto {
  const margemTotal =
    (premissas.margem_seguranca_mare_m ?? 0.5) + (premissas.margem_meteorologica_m ?? 0.5);

  if (premissas.usar_previsao_mare) {
    // Garante cobertura: portos sem harmônicas completas recebem síntese aproximada
    const fonteHarmonica = garantirPortoMare(porto);
    const dt = instanteRef(dataRefIso);
    const pontos = preverMareHarmonico(porto.id, dt, 3, 30);
    const janelas = calcularJanelasNavegacao(
      porto.id,
      caladoNavioM,
      pontos,
      premissas.margem_seguranca_mare_m ?? 0.5,
      premissas.margem_meteorologica_m ?? 0.5,
      acesso
    );
    const val = validarChegadaPorto(
      porto.id,
      dt,
      caladoNavioM,
      pontos,
      premissas.margem_seguranca_mare_m ?? 0.5,
      premissas.margem_meteorologica_m ?? 0.5,
      janelas,
      acesso
    );
    const caladoHarm = val.calado_disponivel_m;
    const efetivo = Math.max(0, Math.min(porto.calado_max_metros, caladoHarm));
    return {
      calado_efetivo_m: efetivo,
      fonte: fonteHarmonica,
      calado_mare_min_na_janela_m: caladoHarm,
    };
  }

  const r = resolverCaladoMaximoPorto(
    porto.calado_max_metros,
    porto.id,
    dataRefIso,
    previsoes,
    margemTotal
  );
  // Sem previsão de maré, com trechos ou regra cadastrados: o calado não passa do
  // trecho mais raso com maré zero (zero hidrográfico) menos a folga vigente e a
  // margem met. Porto sem trechos = um trecho único com a profundidade do canal.
  if (acesso && temAcessoRestrito(porto.id, acesso)) {
    const margemSeg = premissas.margem_seguranca_mare_m ?? 0.5;
    const margemMet = premissas.margem_meteorologica_m ?? 0.5;
    const data = dataLocalBrasilia(instanteRef(dataRefIso).getTime());
    let limite: number;
    if (porto.trechos?.length || porto.profundidade_canal_m != null) {
      const trechos = porto.trechos?.length
        ? porto.trechos
        : [{ id: 'porto', nome: 'Acesso', profundidade_m: porto.profundidade_canal_m! }];
      const a = resolverAcessoNaData(porto.id, data, { ...acesso, trechos }, margemSeg, margemMet);
      limite = Math.min(...a.parcelas.map((p) => p.base_m));
    } else {
      // Sem profundidade conhecida: o calado de catálogo perde a folga que passar da margem.
      const a = resolverAcessoNaData(porto.id, data, acesso, margemSeg, margemMet);
      const extra = Math.max(0, ...a.parcelas.map((p) => p.folga_m - margemSeg));
      limite = r.calado_efetivo_m - extra;
    }
    if (limite < r.calado_efetivo_m) return { ...r, calado_efetivo_m: Math.max(0, +limite.toFixed(2)) };
  }
  return r;
}

export function navioElegivelParaPorto(
  navio: Navio,
  porto: Porto,
  dataRef: string,
  premissas: Premissas,
  previsoes?: PrevisaoMarePorto[],
  restricoes?: RestricaoAutoridade[]
): boolean {
  const calado = resolverCaladoPlanejamento(
    porto,
    navio.calado_carregado_metros,
    dataRef,
    premissas,
    previsoes,
    restricoes
  );
  return navio.calado_carregado_metros <= calado.calado_efetivo_m;
}
