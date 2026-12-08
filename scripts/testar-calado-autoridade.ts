/**
 * Testes do calado com restrição da autoridade marítima (Parte A — Itajaí).
 *
 * 1. Regressão da nota técnica de Itajaí (08/12/2026): com as constantes DHN de Itajaí,
 *    de 08/12/2026 a 31/03/2027, maior altura da maré astronômica em cada dia (hora de
 *    Brasília, passo de 30 min), semanas de segunda a domingo completas no período:
 *      - maior diferença semanal entre o melhor e o pior dia = 36 cm;
 *      - média semanal = 26 cm.
 *    Com a folga de 1,30 m constante no período, o calado possível tem a mesma variação.
 * 2. Sem trechos nem regra cadastrada, as janelas e a validação são idênticas à conta antiga
 *    (profundidade única − margem de segurança − margem met.).
 * 3. A regra: calado = min sobre os trechos de profundidade + maré − folga vigente na data.
 *    Antes de 02/12/2026 vale a margem global; depois, 1,30 m no canal interno e nas bacias.
 * 4. Filtro "só na enchente": as janelas só têm pontos de maré subindo.
 * 5. Cache do calado de planejamento: a chave muda com a regra e com a data de vigência.
 * 6. Carga recuperável: o pior dia da semana recupera 0 cm; carga = cm × fator.
 *
 * Uso:
 *   npx esbuild scripts/testar-calado-autoridade.ts --bundle --platform=node --outfile=testar-calado.cjs
 *   node testar-calado.cjs
 * Sai com código 1 se algum teste falhar.
 */
import {
  preverMareHarmonico, calcularJanelasNavegacao, calcularCaladoDisponivel, validarChegadaPorto,
  caladoPossivelSerie, PORTOS_MARE,
} from '../src/lib/tideEngine';
import { resolverCaladoPlanejamento, navioElegivelParaPorto } from '../src/lib/optimizer/constraints';
import { caladoMaximoDiario, variacaoSemanal, cargaRecuperavelPorJanela } from '../src/lib/cargaRecuperavel';
import { PORTO_ITAJAI, RESTRICAO_ITAJAI_2026, TRECHOS_ITAJAI } from '../src/data/exemploItajai';
import { PREMISSAS_DEFAULT } from '../src/data';
import type { Navio, PontoMare, RestricaoAutoridade } from '../src/lib/types';

let falhas = 0;
function ok(cond: boolean, msg: string) {
  console.log(`${cond ? '  ok ' : '  FALHA'}  ${msg}`);
  if (!cond) falhas++;
}
const quase = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

const ITJ = 'ITAJAÍ';
const acessoItj = { trechos: TRECHOS_ITAJAI, restricoes: [RESTRICAO_ITAJAI_2026] };

// ── 1. Regressão da nota técnica ───────────────────────────────────────────────
console.log('1. Itajaí, 08/12/2026 a 31/03/2027 (semanas seg–dom completas)');
{
  const diarios = caladoMaximoDiario(ITJ, '2026-12-08', '2027-03-31', acessoItj, 0.5, 0);
  ok(diarios.length === 114, `114 dias no período (${diarios.length})`);
  const semanas = variacaoSemanal(diarios, 'altura_max_m').filter((s) => s.completa);
  ok(semanas.length === 15, `15 semanas completas (${semanas.length}): ${semanas[0]?.segunda} a ${semanas.at(-1)?.domingo}`);
  const maior = Math.max(...semanas.map((s) => s.diferenca_cm));
  const media = semanas.reduce((s, x) => s + x.diferenca_cm, 0) / semanas.length;
  const pior = semanas.find((s) => s.diferenca_cm === maior)!;
  ok(Math.round(maior) === 36, `maior diferença semanal da preamar = 36 cm (${maior.toFixed(1)} cm, semana de ${pior.segunda})`);
  ok(Math.round(media) === 26, `média semanal = 26 cm (${media.toFixed(1)} cm)`);

  const semCalado = variacaoSemanal(diarios, 'calado_max_m').filter((s) => s.completa);
  const maiorC = Math.max(...semCalado.map((s) => s.diferenca_cm));
  const mediaC = semCalado.reduce((s, x) => s + x.diferenca_cm, 0) / semCalado.length;
  ok(Math.round(maiorC) === 36 && Math.round(mediaC) === 26,
    `calado possível com folga 1,30 m varia igual: ${maiorC.toFixed(1)} / ${mediaC.toFixed(1)} cm`);
  const d = diarios.find((x) => x.data === '2026-12-08')!;
  ok(quase(d.calado_max_m, +(12.8 + d.altura_max_m - 1.3).toFixed(3), 0.006),
    `08/12: calado máx = bacia 1 (12,80) + preamar (${d.altura_max_m.toFixed(2)}) − 1,30 = ${d.calado_max_m.toFixed(2)} m`);
}

// ── 2. Sem restrição: comportamento idêntico ──────────────────────────────────
console.log('2. Sem trechos nem regra: idêntico à conta antiga');
{
  for (const porto of ['ITAJAÍ', 'SANTOS', 'ITAQUI', 'PARANAGUÁ']) {
    const prof = PORTOS_MARE[porto].profundidade_m;
    const pts = preverMareHarmonico(porto, new Date('2026-12-08T03:00:00Z'), 14, 30);
    const calado = prof - 0.5 - 0.5 + 0.6;
    // Conta antiga, reescrita aqui de forma independente
    const antigas: { inicio: string; fim: string; c: number }[] = [];
    let atual: PontoMare[] = [];
    const fechar = () => {
      if (atual.length >= 2) antigas.push({
        inicio: atual[0].dt, fim: atual.at(-1)!.dt,
        c: calcularCaladoDisponivel(Math.max(...atual.map((p) => p.altura_m)), prof, 0.5, 0.5),
      });
      atual = [];
    };
    const noturna = PORTOS_MARE[porto].restricao_noturna;
    for (const p of pts) {
      const h = new Date(p.dt).getUTCHours();
      const bloq = noturna && (h < 6 || h >= 18) && calado > 13;
      if (calcularCaladoDisponivel(p.altura_m, prof, 0.5, 0.5) >= calado && !bloq) atual.push(p); else fechar();
    }
    fechar();
    const outraRegra: RestricaoAutoridade[] = [{ ...RESTRICAO_ITAJAI_2026, porto_id: 'OUTRO_PORTO' }];
    for (const [rotulo, acesso] of [['sem acesso', undefined], ['acesso vazio', {}], ['regra de outro porto', { restricoes: outraRegra }]] as const) {
      const novas = calcularJanelasNavegacao(porto, calado, pts, 0.5, 0.5, acesso);
      const iguais = novas.length === antigas.length && novas.every((j, i) =>
        j.inicio === antigas[i].inicio && j.fim === antigas[i].fim && j.calado_max_disponivel_m === antigas[i].c &&
        j.trecho_limitante === undefined && j.folga_aplicada_m === undefined);
      ok(iguais, `${porto}, ${rotulo}: ${novas.length} janelas iguais às antigas`);
    }
    const chegada = new Date('2026-12-10T15:00:00Z');
    const v0 = validarChegadaPorto(porto, chegada, calado, pts, 0.5, 0.5, []);
    const v1 = validarChegadaPorto(porto, chegada, calado, pts, 0.5, 0.5, [], { restricoes: outraRegra });
    ok(v0.calado_disponivel_m === v1.calado_disponivel_m && v0.mensagem === v1.mensagem, `${porto}: validação de chegada igual`);
  }
  // Planejamento sem regra = planejamento com regra de outro porto
  const navio = { calado_carregado_metros: 11.0 };
  const a = resolverCaladoPlanejamento(PORTO_ITAJAI_SEM_TRECHOS(), navio.calado_carregado_metros, '2026-12-10T15:00', PREMISSAS_DEFAULT);
  const b = resolverCaladoPlanejamento(PORTO_ITAJAI_SEM_TRECHOS(), navio.calado_carregado_metros, '2026-12-10T15:00', PREMISSAS_DEFAULT, undefined,
    [{ ...RESTRICAO_ITAJAI_2026, porto_id: 'OUTRO_PORTO' }]);
  ok(a.calado_efetivo_m === b.calado_efetivo_m, `calado de planejamento sem regra inalterado (${a.calado_efetivo_m} m)`);
}
function PORTO_ITAJAI_SEM_TRECHOS() {
  return { ...PORTO_ITAJAI, trechos: undefined };
}

// ── 3. A regra por trecho e por data ──────────────────────────────────────────
console.log('3. Menor trecho, folga vigente na data');
{
  const pts = preverMareHarmonico(ITJ, new Date('2026-11-28T03:00:00Z'), 10, 30);
  const serie = caladoPossivelSerie(ITJ, pts, acessoItj, 0.5, 0.5);
  let todos = true;
  pts.forEach((p, i) => {
    const data = new Date(Date.parse(p.dt) - 3 * 3_600_000).toISOString().slice(0, 10);
    const vigente = data >= '2026-12-02';
    const esperado = Math.min(
      13.4 + p.altura_m - 0.5 - 0.5,                     // canal externo: sem regra, margem global
      13.1 + p.altura_m - (vigente ? 1.3 : 0.5) - 0.5,
      12.8 + p.altura_m - (vigente ? 1.3 : 0.5) - 0.5,
      13.5 + p.altura_m - (vigente ? 1.3 : 0.5) - 0.5,
    );
    if (!quase(serie[i].calado_m, +esperado.toFixed(2), 0.006)) todos = false;
  });
  ok(todos, `calado = min(prof + maré − folga − met) em ${pts.length} pontos de 28/11 a 07/12`);
  const antes = serie.find((_, i) => pts[i].dt.startsWith('2026-11-30T15'))!;
  const depois = serie.find((_, i) => pts[i].dt.startsWith('2026-12-03T15'))!;
  ok(antes.limitante.trecho_id === 'bacia_1' && antes.limitante.folga_m === 0.5, `30/11: bacia 1 limita com folga global 0,50 m`);
  ok(depois.limitante.trecho_id === 'bacia_1' && depois.limitante.folga_m === 1.3, `03/12: bacia 1 limita com folga 1,30 m`);

  // Vigência com fim (inclusive)
  const comFim = { trechos: TRECHOS_ITAJAI, restricoes: [{ ...RESTRICAO_ITAJAI_2026, vigencia_fim: '2026-12-04' }] };
  const s2 = caladoPossivelSerie(ITJ, pts, comFim, 0.5, 0.5);
  const folgaEm = (prefixo: string) => s2[pts.findIndex((p) => p.dt.startsWith(prefixo))].limitante.folga_m;
  ok(folgaEm('2026-12-04T20') === 1.3 && folgaEm('2026-12-05T15') === 0.5, 'vigência termina no fim do dia 04/12 (hora de Brasília)');

  // Janelas: Itajaí com navio de 11,5 m passa a ter menos horas com a regra
  const j0 = calcularJanelasNavegacao(ITJ, 11.5, preverMareHarmonico(ITJ, new Date('2026-12-08T03:00:00Z'), 7), 0.5, 0.5, { trechos: TRECHOS_ITAJAI });
  const j1 = calcularJanelasNavegacao(ITJ, 11.5, preverMareHarmonico(ITJ, new Date('2026-12-08T03:00:00Z'), 7), 0.5, 0.5, acessoItj);
  const horas = (js: typeof j0) => js.reduce((s, j) => s + j.duracao_horas, 0);
  ok(horas(j1) < horas(j0), `navio de 11,5 m: ${horas(j0).toFixed(1)} h de janela sem a regra, ${horas(j1).toFixed(1)} h com ela`);
  ok(j1.every((j) => j.folga_aplicada_m === 1.3 && j.trecho_limitante === 'Bacia de evolução 1'), 'janelas indicam trecho limitante e folga');
}

// ── 4. Só na maré enchente ─────────────────────────────────────────────────────
console.log('4. Filtro "só na enchente"');
{
  const pts = preverMareHarmonico(ITJ, new Date('2026-12-08T03:00:00Z'), 7, 30);
  const enchente = { trechos: TRECHOS_ITAJAI, restricoes: [{ ...RESTRICAO_ITAJAI_2026, so_mare_enchente: true }] };
  const js = calcularJanelasNavegacao(ITJ, 10.5, pts, 0.5, 0.5, enchente);
  const t = pts.map((p) => Date.parse(p.dt));
  let soSubindo = true;
  for (const j of js) {
    const i0 = t.indexOf(Date.parse(j.inicio)), i1 = t.indexOf(Date.parse(j.fim));
    for (let i = i0; i <= i1; i++) {
      const a = pts[Math.max(0, i - 1)].altura_m, b = pts[Math.min(pts.length - 1, i + 1)].altura_m;
      if (!(b > a)) soSubindo = false;
    }
  }
  const semFiltro = calcularJanelasNavegacao(ITJ, 10.5, pts, 0.5, 0.5, acessoItj);
  ok(js.length > 0 && soSubindo, `${js.length} janelas, todas com a maré subindo`);
  ok(js.every((j) => j.so_mare_enchente), 'janelas marcadas como "só na enchente"');
  ok(js.reduce((s, j) => s + j.duracao_horas, 0) < semFiltro.reduce((s, j) => s + j.duracao_horas, 0), 'menos horas que sem o filtro');
  // Chegada na vazante: reprovada
  const iVaz = pts.findIndex((p, i) => i > 0 && i < pts.length - 1 && pts[i + 1].altura_m < pts[i - 1].altura_m);
  const v = validarChegadaPorto(ITJ, new Date(pts[iVaz].dt), 9.0, pts, 0.5, 0.5, js, enchente);
  ok(!v.aprovado && v.mensagem.includes('enchente'), 'chegada na vazante reprovada pela regra de enchente');
}

// ── 5. Cache do calado de planejamento ─────────────────────────────────────────
console.log('5. Cache do calado de planejamento');
{
  const p = PREMISSAS_DEFAULT;
  const ref = '2026-12-10T15:00';
  const semRegra = resolverCaladoPlanejamento(PORTO_ITAJAI, 11.0, ref, p);
  const comRegra = resolverCaladoPlanejamento(PORTO_ITAJAI, 11.0, ref, p, undefined, [RESTRICAO_ITAJAI_2026]);
  const semRegraDeNovo = resolverCaladoPlanejamento(PORTO_ITAJAI, 11.0, ref, p);
  ok(quase(semRegra.calado_efetivo_m - comRegra.calado_efetivo_m, 0.8, 0.011),
    `regra de 1,30 m tira 0,80 m do calado (${semRegra.calado_efetivo_m} → ${comRegra.calado_efetivo_m} m)`);
  ok(semRegraDeNovo.calado_efetivo_m === semRegra.calado_efetivo_m, 'o cache não devolve o valor com regra para a consulta sem regra');
  const outraFolga = resolverCaladoPlanejamento(PORTO_ITAJAI, 11.0, ref, p, undefined, [{ ...RESTRICAO_ITAJAI_2026, folga_quilha_m: 1.0 }]);
  ok(quase(outraFolga.calado_efetivo_m - comRegra.calado_efetivo_m, 0.3, 0.011), 'folga diferente, chave diferente (+0,30 m com folga de 1,00 m)');
  const futura = resolverCaladoPlanejamento(PORTO_ITAJAI, 11.0, ref, p, undefined, [{ ...RESTRICAO_ITAJAI_2026, vigencia_inicio: '2026-12-11' }]);
  ok(futura.calado_efetivo_m === semRegra.calado_efetivo_m, 'regra que começa depois da data não se aplica');
  // Navio com calado entre os dois valores: entra sem a regra, não entra com ela
  const meio = +((semRegra.calado_efetivo_m + comRegra.calado_efetivo_m) / 2).toFixed(2);
  const navio = { calado_carregado_metros: meio } as Navio;
  const el0 = navioElegivelParaPorto(navio, PORTO_ITAJAI, ref, p);
  const el1 = navioElegivelParaPorto(navio, PORTO_ITAJAI, ref, p, undefined, [RESTRICAO_ITAJAI_2026]);
  ok(el0 && !el1, `navio de ${meio} m: elegível sem a regra (${el0}), inelegível com ela (${el1})`);
}

// ── 6. Carga recuperável ───────────────────────────────────────────────────────
console.log('6. Carga recuperável por janela');
{
  const semana = variacaoSemanal(caladoMaximoDiario(ITJ, '2026-12-14', '2026-12-20', acessoItj, 0.5, 0.5))[0];
  // Calado um pouco abaixo do pior dia: há janela em toda preamar da semana
  const calado = +(semana.calado_min_m - 0.05).toFixed(2);
  const pts = preverMareHarmonico(ITJ, new Date('2026-12-14T03:00:00Z'), 7, 30); // seg 14/12 a dom 20/12
  const js = calcularJanelasNavegacao(ITJ, calado, pts, 0.5, 0.5, acessoItj);
  const r = cargaRecuperavelPorJanela(ITJ, js, acessoItj, 0.5, 0.5, { valor: 4, unidade: 'conteiner' });
  ok(r.length >= 7 && r.length === js.length && r.every((x) => x.cm_a_mais >= 0), `navio de ${calado} m: ${r.length} janelas, todas com cm ≥ 0`);
  ok(r.some((x) => x.cm_a_mais <= 1), 'a janela do pior dia recupera ~0 cm');
  ok(r.every((x) => x.carga_a_mais === x.cm_a_mais * 4), 'carga = cm × 4 contêineres refrigerados/cm (unidades, não TEU)');
  ok(Math.max(...r.map((x) => x.cm_a_mais)) === Math.round(semana.diferenca_cm),
    `melhor janela = diferença da semana (${semana.diferenca_cm} cm)`);
}

console.log(falhas ? `\n${falhas} teste(s) falharam` : '\nTodos os testes passaram');
process.exit(falhas ? 1 : 0);
