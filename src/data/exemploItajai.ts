import type { Porto, RestricaoAutoridade, TrechoAcesso } from '@/lib/types';

// ═══════════════════════════════════════════════════════════════
// EXEMPLO — ITAJAÍ/NAVEGANTES: folga sob a quilha de 1,30 m (dez/2026)
//
// ⚠ CONFERIR NA NPCP. A fonte destes números é notícia, não a norma:
//   - profundidades: levantamento batimétrico de setembro de 2026,
//     citado pelo Diarinho em 03/12/2026;
//   - folga de 1,30 m (antes 0,80 m) desde 02/12/2026 no canal interno e nas
//     bacias de evolução 1 e 2, por ofício da Capitania dos Portos de Santa
//     Catarina (Agência iNFRA, 03/12/2026), "até a dragagem";
//   - em outubro de 2026 a Marinha orientou planejar as manobras para a maré
//     enchente (Prensa Mercosur, 21/10/2026) — por isso o filtro fica DESLIGADO
//     no exemplo: é orientação, não regra confirmada.
// Antes de usar com cliente, trocar pelo texto da NPCP ou do ofício.
// ═══════════════════════════════════════════════════════════════

export const TRECHOS_ITAJAI: TrechoAcesso[] = [
  { id: 'canal_externo', nome: 'Canal externo', profundidade_m: 13.4, data_levantamento: '2026-09' },
  { id: 'canal_interno', nome: 'Canal interno', profundidade_m: 13.1, data_levantamento: '2026-09' },
  { id: 'bacia_1', nome: 'Bacia de evolução 1', profundidade_m: 12.8, data_levantamento: '2026-09' },
  { id: 'bacia_2', nome: 'Bacia de evolução 2', profundidade_m: 13.5, data_levantamento: '2026-09' },
];

export const RESTRICAO_ITAJAI_2026: RestricaoAutoridade = {
  id: 'itajai-folga-130-2026-12-02',
  porto_id: 'ITAJAÍ',
  trechos: ['canal_interno', 'bacia_1', 'bacia_2'],
  folga_quilha_m: 1.3,
  vigencia_inicio: '2026-12-02',
  so_mare_enchente: false,
  fonte: 'Ofício da Capitania dos Portos de SC, 02/12/2026 (Agência iNFRA e Diarinho, 03/12/2026) — conferir na NPCP',
  conferir_na_npcp: true,
};

/** Porto de Itajaí com os trechos do exemplo (para cadastrar se ainda não existir). */
export const PORTO_ITAJAI: Porto = {
  id: 'ITAJAÍ',
  nome: 'Porto de Itajaí/Navegantes',
  codigo: 'ITAJAÍ',
  latitude: -26.91,
  longitude: -48.65,
  calado_max_metros: 13.5,
  dias_operacao: 1.5,
  despesas_portuarias_usd: 15000,
  profundidade_canal_m: 12.8,
  amplitude_media_m: 1.0,
  restricao_noturna: false,
  referencial_datum: 'ZH',
  offset_mare_m: 0,
  trechos: TRECHOS_ITAJAI,
};

/**
 * Fator de carga citado pelo Centronave: ~4 contêineres refrigerados por cm (ilustrativo).
 * São contêineres (unidades), não TEU: um reefer costuma ser de 40 pés = 2 TEU.
 */
export const CONTEINERES_REEFER_POR_CM_ITAJAI = 4;
