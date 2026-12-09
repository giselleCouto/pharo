/**
 * TideCalendar — visualizador de janelas de maré por porto/dia
 * Exibe: curva de maré SVG · janelas de navegação · calado disponível · alertas
 */

import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Waves, AlertTriangle, CheckCircle, Clock, ChevronLeft, ChevronRight, Anchor, ShieldAlert, PackagePlus } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  preverMareHarmonico, calcularJanelasNavegacao, calcularCaladoDisponivel,
  PORTOS_MARE, temAcessoRestrito, resolverAcessoNaData, restricoesVigentes,
  type AcessoPorto,
} from '@/lib/tideEngine';
import { cargaRecuperavelPorJanela, formatarCarga, type FatorCarga, type JanelaComCarga } from '@/lib/cargaRecuperavel';
import type { PontoMare, JanelaMare } from '@/lib/types';

interface TideCalendarProps {
  portoId: string;
  caladoNavio: number;
  dataInicio: Date;
  dias?: number;
  margemSeg?: number;
  margemMet?: number;
  /** Trechos do acesso e regras da autoridade marítima (folga sob a quilha, vigência). */
  acesso?: AcessoPorto;
  /** Carga por cm de calado do navio: liga a camada "carga recuperável". */
  fatorCarga?: FatorCarga;
  /** Calado máximo do porto (catálogo): limita o calado usado na carga recuperável. */
  caladoMaxPorto?: number;
  className?: string;
}

// ─── Paleta por status ───────────────────────────────────────────────────────
const STATUS_COR = {
  ok:       { bg: 'bg-success/15', border: 'border-success/30', text: 'text-success', dot: '#22c55e' },
  restrito: { bg: 'bg-warning/15', border: 'border-warning/30', text: 'text-warning', dot: '#f59e0b' },
  bloq:     { bg: 'bg-destructive/10', border: 'border-destructive/30', text: 'text-destructive', dot: '#ef4444' },
};

// ─── Hora de Brasília ────────────────────────────────────────────────────────
// Todos os portos do catálogo estão em UTC−3 (sem horário de verão), o mesmo
// fuso das Tábuas de Marés da DHN. Dias, eixo e janelas usam essa hora local.
const FUSO = 'America/Sao_Paulo';
const DIA_MS = 86_400_000;

/** Instante (ms) da meia-noite local do dia AAAA-MM-DD. */
function inicioDiaLocal(data: string): number {
  return Date.parse(`${data}T00:00:00-03:00`);
}

/** Data local AAAA-MM-DD de um instante. */
function dataLocal(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: FUSO });
}

function horaLocal(ms: number): string {
  return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: FUSO });
}

/** Trecho de uma janela de navegação dentro de um dia local. */
interface TrechoJanela {
  janela: JanelaMare;
  inicioMs: number;
  fimMs: number;
  horas: number;
}

function trechosDoDia(janelas: JanelaMare[], data: string): TrechoJanela[] {
  const t0 = inicioDiaLocal(data);
  const t1 = t0 + DIA_MS;
  const out: TrechoJanela[] = [];
  for (const j of janelas) {
    const a = Math.max(Date.parse(j.inicio), t0);
    const b = Math.min(Date.parse(j.fim), t1);
    if (b > a) out.push({ janela: j, inicioMs: a, fimMs: b, horas: (b - a) / 3_600_000 });
  }
  return out;
}

// ─── Mini curva de maré SVG (24h, hora de Brasília) ──────────────────────────
function CurvaMare({
  pontos, trechos, caladoNavio, alturaMinNavio, data,
}: {
  pontos: PontoMare[]; trechos: TrechoJanela[];
  caladoNavio: number; alturaMinNavio: number; data: string;
}) {
  const W = 320, H = 80;
  const t0 = inicioDiaLocal(data);

  const pts24 = pontos
    .map(p => ({ t: Date.parse(p.dt), h: p.altura_m }))
    .filter(p => p.t >= t0 && p.t <= t0 + DIA_MS);
  if (pts24.length < 2) return <div className="h-20 flex items-center justify-center text-xs text-muted-foreground">Sem dados</div>;

  const alturas = pts24.map(p => p.h);
  const minH = Math.min(...alturas);
  const maxH = Math.max(...alturas);
  const rng = maxH - minH || 1;

  // Escala: x proporcional ao horário local do dia
  const xOfT = (t: number) => ((t - t0) / DIA_MS) * W;
  const yOf = (h: number) => H - 4 - ((h - minH) / rng) * (H - 16);

  const path = pts24
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOfT(p.t).toFixed(1)},${yOf(p.h).toFixed(1)}`)
    .join(' ');

  // Altura de maré mínima para o navio passar, como linha horizontal
  const yCalado = Math.min(H, Math.max(0, yOf(alturaMinNavio)));

  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="overflow-visible">
      {/* Janelas viáveis (fundo verde) */}
      {trechos.map((tr, i) => {
        const x1 = xOfT(tr.inicioMs);
        const x2 = xOfT(tr.fimMs);
        return <rect key={i} x={x1} y={0} width={Math.max(0, x2 - x1)} height={H}
          fill="#22c55e14" stroke="#22c55e30" strokeWidth={0.5} rx={2} />;
      })}

      {/* Área sob a curva */}
      <path
        d={`${path} L${xOfT(pts24[pts24.length - 1].t).toFixed(1)},${H} L${xOfT(pts24[0].t).toFixed(1)},${H} Z`}
        fill="url(#tideGrad)" opacity={0.25}
      />
      <defs>
        <linearGradient id="tideGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b82f6" />
          <stop offset="100%" stopColor="#3b82f600" />
        </linearGradient>
      </defs>

      {/* Linha de calado mínimo */}
      <line x1={0} y1={yCalado} x2={W} y2={yCalado}
        stroke="#ef4444" strokeWidth={1} strokeDasharray="4,3" opacity={0.7} />
      <text x={W - 2} y={yCalado - 2} fontSize={7} fill="#ef4444" textAnchor="end">
        calado {caladoNavio}m
      </text>

      {/* Curva principal */}
      <path d={path} fill="none" stroke="#3b82f6" strokeWidth={2} strokeLinejoin="round" />

      {/* Marcadores preamar/baixamar */}
      {pts24.map((p, i) => {
        if (i === 0 || i === pts24.length - 1) return null;
        const prev = pts24[i - 1].h;
        const next = pts24[i + 1].h;
        const isPeak = p.h > prev && p.h >= next;
        const isVal  = p.h < prev && p.h <= next;
        if (!isPeak && !isVal) return null;
        return (
          <g key={i}>
            <circle cx={xOfT(p.t)} cy={yOf(p.h)} r={3}
              fill={isPeak ? '#22c55e' : '#f59e0b'} />
            <text x={xOfT(p.t)} y={yOf(p.h) + (isPeak ? -5 : 10)}
              fontSize={7} fill={isPeak ? '#22c55e' : '#f59e0b'} textAnchor="middle">
              {p.h.toFixed(1)}m {horaLocal(p.t)}
            </text>
          </g>
        );
      })}

      {/* Escala de horas (Brasília) */}
      {[0, 6, 12, 18, 24].map(h => (
        <g key={h}>
          <line x1={(h / 24) * W} y1={H - 4} x2={(h / 24) * W} y2={H}
            stroke="#ffffff30" strokeWidth={0.5} />
          {h < 24 && (
            <text x={(h / 24) * W + 2} y={H - 1} fontSize={7} fill="#ffffff50">
              {String(h).padStart(2, '0')}h
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

// ─── Componente principal ────────────────────────────────────────────────────
export function TideCalendar({
  portoId, caladoNavio, dataInicio, dias = 7,
  margemSeg = 0.50, margemMet = 0.50, acesso, fatorCarga, caladoMaxPorto, className,
}: TideCalendarProps) {
  const [pontos, setPontos] = useState<PontoMare[]>([]);
  const [janelas, setJanelas] = useState<JanelaMare[]>([]);
  const [diaAtivo, setDiaAtivo] = useState(0);
  const [carregando, setCarregando] = useState(true);

  const porto = PORTOS_MARE[portoId];
  const prof = porto?.profundidade_m ?? 12.0;

  // Dias locais (Brasília) a partir da data de início
  const primeiroDia = dataLocal(dataInicio);
  const diasArray = useMemo(() =>
    Array.from({ length: dias }, (_, i) => dataLocal(new Date(inicioDiaLocal(primeiroDia) + i * DIA_MS + 12 * 3_600_000))),
    [primeiroDia, dias]
  );

  useEffect(() => {
    setCarregando(true);
    // Geração síncrona — harmônico local, da meia-noite local do primeiro dia
    const pts = preverMareHarmonico(portoId, new Date(inicioDiaLocal(primeiroDia)), dias + 1);
    const jans = calcularJanelasNavegacao(portoId, caladoNavio, pts, margemSeg, margemMet, acesso);
    setPontos(pts);
    setJanelas(jans);
    setCarregando(false);
  }, [portoId, caladoNavio, primeiroDia, dias, margemSeg, margemMet, acesso]);

  const dataAtiva = diasArray[diaAtivo];

  const trechosAtivos = useMemo(() => trechosDoDia(janelas, dataAtiva), [janelas, dataAtiva]);

  // ── Restrição da autoridade no dia ativo ────────────────────────────────
  const restrito = temAcessoRestrito(portoId, acesso);
  const acessoDia = useMemo(
    () => restrito ? resolverAcessoNaData(portoId, dataAtiva, acesso, margemSeg, margemMet) : null,
    [restrito, portoId, dataAtiva, acesso, margemSeg, margemMet],
  );
  const regrasDia = useMemo(
    () => restrito ? restricoesVigentes(portoId, acesso?.restricoes, dataAtiva) : [],
    [restrito, portoId, acesso, dataAtiva],
  );
  const limitanteDia = acessoDia
    ? acessoDia.parcelas.reduce((a, b) => (b.base_m < a.base_m ? b : a))
    : null;
  // Altura de maré mínima para o navio passar (no trecho mais exigente)
  const alturaMinNavio = limitanteDia
    ? caladoNavio - limitanteDia.base_m
    : caladoNavio + margemSeg + margemMet - prof;
  const caladoComMare = (altura: number) => limitanteDia
    ? +(limitanteDia.base_m + altura).toFixed(2)
    : calcularCaladoDisponivel(altura, prof, margemSeg, margemMet);

  // ── Carga recuperável: cm a mais que o pior dia da semana (seg–dom) ──────
  // Só com acesso restrito (trechos ou regra da autoridade); por pedaço de janela
  // em cada dia local; nada se o navio cabe em todas as horas do período.
  const cargaPorJanela = useMemo(() => {
    const m = new Map<string, JanelaComCarga>();
    if (!fatorCarga || !restrito || !janelas.length) return m;
    const r = cargaRecuperavelPorJanela(portoId, janelas, pontos, { acesso, margemSeg, margemMet, fator: fatorCarga, caladoMaxPorto });
    for (const c of r.linhas) m.set(`${c.janela.inicio}|${c.data}`, c);
    return m;
  }, [fatorCarga, restrito, janelas, pontos, portoId, acesso, margemSeg, margemMet, caladoMaxPorto]);

  const maiorCalado = trechosAtivos.length
    ? Math.max(...trechosAtivos.map(t => t.janela.calado_max_disponivel_m))
    : caladoComMare(1.0);

  const horasViaveis = (data: string) => trechosDoDia(janelas, data).reduce((s, t) => s + t.horas, 0);

  const statusDia = (data: string): 'ok' | 'restrito' | 'bloq' => {
    const h = horasViaveis(data);
    if (h <= 0) return 'bloq';
    return h >= 4 ? 'ok' : 'restrito';
  };

  const alturasDoDia = (data: string) => {
    const t0 = inicioDiaLocal(data);
    return pontos
      .filter(p => { const t = Date.parse(p.dt); return t >= t0 && t <= t0 + DIA_MS; })
      .map(p => p.altura_m);
  };

  if (!porto) return (
    <Card className={className}>
      <CardContent className="p-4 text-sm text-muted-foreground">
        Porto {portoId} não encontrado na base de dados de maré.
      </CardContent>
    </Card>
  );

  return (
    <Card className={cn('border-border bg-card', className)}>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Waves className="w-4 h-4 text-blue-400" />
          Previsão de Marés — {porto.nome}
          <Badge variant="outline" className="text-[10px] border-blue-500/30 text-blue-400 ml-1">
            {porto.amplitude_media_m}m amplitude
          </Badge>
          {porto.restricao_noturna && (
            <Badge variant="outline" className="text-[10px] border-warning/30 text-warning ml-1">
              🌙 Restrição noturna
            </Badge>
          )}
        </CardTitle>
        <div className="text-xs text-muted-foreground mt-0.5">
          Calado do navio: <strong>{caladoNavio}m</strong> ·
          {limitanteDia ? (
            <> Trecho limitante: <strong>{limitanteDia.trecho_nome} {limitanteDia.profundidade_m.toFixed(2)}m</strong> ·
              Folga sob a quilha: <strong>{limitanteDia.folga_m.toFixed(2)}m</strong> ·</>
          ) : (
            <> Profundidade canal: <strong>{prof}m</strong> ·
              Margem segurança: <strong>{margemSeg}m</strong> ·</>
          )}
          {' '}Margem meteorológica: <strong>{margemMet}m</strong>
          <span className="ml-2 text-blue-400">(planejamento 2 meses à frente)</span>
        </div>
        {acessoDia && (
          <div className="mt-2 p-2.5 rounded-lg border border-amber-500/25 bg-amber-500/5 text-[11px] space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-amber-500">
              <ShieldAlert className="w-3.5 h-3.5" />
              Restrição da autoridade em {new Date(dataAtiva + 'T12:00:00-03:00').toLocaleDateString('pt-BR', { timeZone: FUSO })}
              {regrasDia.some(r => r.so_mare_enchente) && (
                <Badge variant="outline" className="text-[9px] border-amber-500/30 text-amber-500 px-1.5 py-0 ml-1">só na enchente</Badge>
              )}
              {regrasDia.some(r => r.conferir_na_npcp) && (
                <Badge variant="outline" className="text-[9px] border-destructive/40 text-destructive px-1.5 py-0 ml-1">conferir na NPCP</Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-muted-foreground">
              {acessoDia.parcelas.map(p => (
                <span key={p.trecho_id} className={p === limitanteDia ? 'text-foreground font-bold' : ''}>
                  {p.trecho_nome}: {p.profundidade_m.toFixed(2)} − {p.folga_m.toFixed(2)}
                </span>
              ))}
            </div>
            {regrasDia.length > 0 ? (
              <div className="text-muted-foreground">Fonte: {regrasDia.map(r => r.fonte).join(' · ')}</div>
            ) : (
              <div className="text-muted-foreground">Nenhuma regra em vigor neste dia: vale a margem de segurança global.</div>
            )}
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-4">
        {carregando ? (
          <div className="h-32 flex items-center justify-center text-sm text-muted-foreground">
            <div className="w-5 h-5 border-2 border-blue-400/40 border-t-blue-400 rounded-full animate-spin mr-2" />
            Calculando previsão harmônica...
          </div>
        ) : (
          <>
            {/* ── Calendário de dias ──────────────────────────────── */}
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0"
                onClick={() => setDiaAtivo(d => Math.max(0, d - 1))}
                disabled={diaAtivo === 0}>
                <ChevronLeft className="w-3.5 h-3.5" />
              </Button>
              <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.min(dias, 7)}, 1fr)` }}>
                {diasArray.slice(0, 7).map((data, i) => {
                  const st = statusDia(data);
                  const cor = STATUS_COR[st];
                  const ativo = i === diaAtivo;
                  return (
                    <button key={data} onClick={() => setDiaAtivo(i)}
                      className={cn(
                        'flex flex-col items-center p-1.5 rounded-lg text-[10px] border transition-all',
                        ativo ? `${cor.bg} ${cor.border} font-bold` : 'border-border hover:border-primary/30 hover:bg-muted/30'
                      )}>
                      <span className="text-muted-foreground">
                        {new Date(data + 'T12:00:00-03:00').toLocaleDateString('pt-BR', { weekday: 'short', timeZone: FUSO }).toUpperCase()}
                      </span>
                      <span className={cn('font-mono font-bold', ativo ? cor.text : 'text-foreground')}>
                        {data.slice(8)}
                      </span>
                      <div className="w-2 h-2 rounded-full mt-0.5" style={{ background: cor.dot }} />
                    </button>
                  );
                })}
              </div>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0"
                onClick={() => setDiaAtivo(d => Math.min(dias - 1, d + 1))}
                disabled={diaAtivo === dias - 1}>
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>

            {/* ── Curva de maré do dia ────────────────────────────── */}
            <div className="rounded-xl border border-border bg-muted/10 p-3">
              <div className="text-xs text-muted-foreground mb-2 font-mono">
                {new Date(dataAtiva + 'T12:00:00-03:00').toLocaleDateString('pt-BR', {
                  weekday: 'long', day: '2-digit', month: 'long', timeZone: FUSO,
                })}
                <span className="ml-2 opacity-70">· hora de Brasília</span>
              </div>
              <CurvaMare
                pontos={pontos} trechos={trechosAtivos} caladoNavio={caladoNavio}
                alturaMinNavio={alturaMinNavio} data={dataAtiva}
              />
              <div className="flex items-center gap-3 mt-2 text-[10px]">
                <span className="flex items-center gap-1">
                  <span className="w-3 h-1.5 rounded-full bg-blue-400 inline-block" /> Altura maré
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-3 h-0 border-t border-dashed border-red-400 inline-block" /> Calado mínimo navio
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-3 h-3 rounded-sm bg-success/20 border border-success/30 inline-block" /> Janela viável
                </span>
              </div>
            </div>

            {/* ── Janelas do dia ──────────────────────────────────── */}
            {trechosAtivos.length === 0 ? (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-destructive/5 border border-destructive/20 text-sm text-destructive">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Nenhuma janela de navegação viável neste dia para calado {caladoNavio}m.
                  Profundidade disponível máxima:{' '}
                  <strong>{caladoComMare(Math.max(...alturasDoDia(dataAtiva), 0)).toFixed(2)}m</strong>
                </span>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="text-xs text-muted-foreground font-mono">
                  {trechosAtivos.length} janela(s) — calado máx disponível:{' '}
                  <strong className="text-success">{maiorCalado.toFixed(2)}m</strong>
                </div>
                {trechosAtivos.map(({ janela: j, inicioMs, fimMs, horas }, i) => (
                  <div key={i} className="flex items-center gap-3 p-2.5 rounded-lg border border-success/20 bg-success/5">
                    <CheckCircle className="w-4 h-4 text-success shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-sm font-mono">
                        <span className="text-success font-bold">
                          {horaLocal(inicioMs)}
                          {' – '}
                          {fimMs >= inicioDiaLocal(dataAtiva) + DIA_MS ? '24:00' : horaLocal(fimMs)}
                        </span>
                        <Badge variant="outline" className="text-[10px] border-success/30 text-success px-1.5 py-0">
                          {horas.toFixed(1).replace('.0', '').replace('.', ',')}h
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Maré: {j.altura_mare_min_m.toFixed(2)}m – {j.altura_mare_max_m.toFixed(2)}m ·
                        Calado máx: <strong>{j.calado_max_disponivel_m.toFixed(2)}m</strong>
                        {j.trecho_limitante && (
                          <> · {j.trecho_limitante}, folga {j.folga_aplicada_m?.toFixed(2)}m</>
                        )}
                      </div>
                      {fatorCarga && (cargaPorJanela.get(`${j.inicio}|${dataAtiva}`)?.cm_a_mais ?? 0) > 0 && (() => {
                        const c = cargaPorJanela.get(`${j.inicio}|${dataAtiva}`)!;
                        return (
                          <div className="flex items-center gap-1.5 text-xs mt-1 text-blue-400">
                            <PackagePlus className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              <strong>+{c.cm_a_mais} cm</strong> sobre o pior dia da semana
                              ({new Date(c.pior_dia_semana + 'T12:00:00-03:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })},{' '}
                              {c.pior_calado_semana_m.toFixed(2)}m)
                              {' → '}<strong>≈ {formatarCarga(c.carga_a_mais ?? 0, fatorCarga)}</strong> a mais
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                    <Anchor className="w-3.5 h-3.5 text-success/50" />
                  </div>
                ))}
              </div>
            )}

            {/* ── Resumo 7 dias ──────────────────────────────────── */}
            <div className="pt-2 border-t border-border">
              <div className="text-xs text-muted-foreground mb-2">Resumo {dias} dias:</div>
              <div className="flex gap-3 flex-wrap">
                {['ok', 'restrito', 'bloq'].map(st => {
                  const count = diasArray.filter(d => statusDia(d) === st).length;
                  const cor = STATUS_COR[st as keyof typeof STATUS_COR];
                  const label = { ok: 'Viável', restrito: 'Restrito', bloq: 'Bloqueado' }[st];
                  return (
                    <div key={st} className={cn('flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] border', cor.bg, cor.border, cor.text)}>
                      <div className="w-1.5 h-1.5 rounded-full" style={{ background: cor.dot }} />
                      {count} {label}
                    </div>
                  );
                })}
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] border border-blue-500/20 bg-blue-500/5 text-blue-400">
                  <Clock className="w-3 h-3" />
                  {diasArray.reduce((s, d) => s + horasViaveis(d), 0).toFixed(0)}h viáveis de {dias * 24}h
                </div>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
