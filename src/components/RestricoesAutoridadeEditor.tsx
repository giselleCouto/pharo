/**
 * Restrições da autoridade — cadastro de trechos do acesso (profundidade por trecho)
 * e das regras da Capitania/NPCP (folga sob a quilha, vigência, só na enchente, fonte).
 *
 * O calado possível numa hora passa a ser o menor, entre os trechos, de
 * profundidade + maré − folga vigente − margem meteorológica. Sem nada cadastrado,
 * vale a margem de segurança global das Premissas.
 */
import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Plus, Trash2, ShieldAlert, Download } from 'lucide-react';
import type { Porto, RestricaoAutoridade, TrechoAcesso } from '@/lib/types';
import { PORTO_ITAJAI, RESTRICAO_ITAJAI_2026, TRECHOS_ITAJAI } from '@/data/exemploItajai';

interface Props {
  portos: Porto[];
  restricoes: RestricaoAutoridade[];
  onChangePortos: (portos: Porto[]) => void;
  onChangeRestricoes: (restricoes: RestricaoAutoridade[]) => void;
}

const num = (v: string, padrao = 0) => {
  const n = parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) ? n : padrao;
};

const hoje = () => new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);

export function RestricoesAutoridadeEditor({ portos, restricoes, onChangePortos, onChangeRestricoes }: Props) {
  const comTrechos = portos.filter((p) => p.trechos?.length);
  const [portoNovoTrecho, setPortoNovoTrecho] = useState<string>(portos[0]?.id ?? '');

  // ── Trechos ────────────────────────────────────────────────────
  const setTrechos = (portoId: string, trechos: TrechoAcesso[]) =>
    onChangePortos(portos.map((p) => (p.id === portoId ? { ...p, trechos } : p)));

  const addTrecho = (portoId: string) => {
    const p = portos.find((x) => x.id === portoId);
    if (!p) return;
    // ID único no porto: depois de apagar um trecho, a contagem repetiria um ID existente
    const usados = new Set((p.trechos ?? []).map((t) => t.id));
    let n = (p.trechos?.length ?? 0) + 1;
    while (usados.has(`trecho_${n}`)) n++;
    setTrechos(portoId, [
      ...(p.trechos ?? []),
      { id: `trecho_${n}`, nome: `Trecho ${n}`, profundidade_m: p.profundidade_canal_m ?? p.calado_max_metros },
    ]);
  };

  /** Troca o ID de um trecho e leva a troca para as regras do porto que o citam. */
  const renomearTrecho = (portoId: string, i: number, novoId: string) => {
    const p = portos.find((x) => x.id === portoId);
    if (!p?.trechos) return;
    const antigo = p.trechos[i].id;
    setTrechos(portoId, p.trechos.map((x, j) => (j === i ? { ...x, id: novoId } : x)));
    // Outro trecho com o mesmo ID antigo continua citado: só troca se o ID era único
    const outroComMesmoId = p.trechos.some((x, j) => j !== i && x.id === antigo);
    if (outroComMesmoId || !restricoes.some((r) => r.porto_id === portoId && r.trechos.includes(antigo))) return;
    onChangeRestricoes(restricoes.map((r) => (r.porto_id === portoId
      ? { ...r, trechos: Array.from(new Set(r.trechos.map((id) => (id === antigo ? novoId : id)))) }
      : r)));
  };

  /** Apaga um trecho e tira o ID dele das regras do porto. */
  const apagarTrecho = (portoId: string, i: number) => {
    const p = portos.find((x) => x.id === portoId);
    if (!p?.trechos) return;
    const id = p.trechos[i].id;
    setTrechos(portoId, p.trechos.filter((_, j) => j !== i));
    if (p.trechos.some((x, j) => j !== i && x.id === id)) return;
    if (!restricoes.some((r) => r.porto_id === portoId && r.trechos.includes(id))) return;
    onChangeRestricoes(restricoes.map((r) => (r.porto_id === portoId
      ? { ...r, trechos: r.trechos.filter((x) => x !== id) }
      : r)));
  };

  // ── Regras ─────────────────────────────────────────────────────
  const setRegra = (i: number, r: RestricaoAutoridade) =>
    onChangeRestricoes(restricoes.map((x, j) => (j === i ? r : x)));

  const addRegra = () => {
    const porto = comTrechos[0] ?? portos[0];
    if (!porto) return;
    onChangeRestricoes([
      ...restricoes,
      {
        id: `regra_${Date.now()}`,
        porto_id: porto.id,
        trechos: porto.trechos?.map((t) => t.id) ?? [],
        folga_quilha_m: 1.0,
        vigencia_inicio: hoje(),
        so_mare_enchente: false,
        fonte: '',
        conferir_na_npcp: true,
      },
    ]);
  };

  // ── Exemplo de Itajaí ──────────────────────────────────────────
  const carregarItajai = () => {
    const existe = portos.find((p) => p.id === PORTO_ITAJAI.id);
    const aviso = existe
      ? `Substituir os trechos de ${existe.nome} pelos do exemplo (levantamento de set/2026) e acrescentar a regra de folga de 1,30 m desde 02/12/2026?`
      : `O porto de Itajaí não está no seu cadastro. Acrescentar o porto, os trechos e a regra de folga de 1,30 m desde 02/12/2026?`;
    if (!window.confirm(`${aviso}

Os números são de notícias: confira na NPCP. Nada é gravado até você clicar em Salvar.`)) return;
    onChangePortos(
      existe
        ? portos.map((p) => (p.id === PORTO_ITAJAI.id ? { ...p, trechos: TRECHOS_ITAJAI.map((t) => ({ ...t })) } : p))
        : [...portos, { ...PORTO_ITAJAI, trechos: TRECHOS_ITAJAI.map((t) => ({ ...t })) }],
    );
    onChangeRestricoes([
      ...restricoes.filter((r) => r.id !== RESTRICAO_ITAJAI_2026.id),
      { ...RESTRICAO_ITAJAI_2026, trechos: [...RESTRICAO_ITAJAI_2026.trechos] },
    ]);
  };

  return (
    <Card className="border-border bg-card">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-500" />
              Restrições da autoridade
            </CardTitle>
            <CardDescription className="mt-1">
              Profundidade por trecho do acesso e folga sob a quilha exigida pela Capitania (NPCP, ofícios), com vigência.
              O calado possível numa hora é o <strong>menor</strong>, entre os trechos, de profundidade + maré − folga − margem
              meteorológica. Trecho sem regra em vigor usa a margem de segurança das Premissas. A folga usada é a maior
              entre a regra e essa margem: a regra só aperta, nunca afrouxa.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={carregarItajai} className="gap-1.5 shrink-0">
            <Download className="w-3.5 h-3.5" />
            Exemplo de Itajaí
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {/* ── Trechos por porto ─────────────────────────────── */}
        <div className="space-y-3">
          <div className="flex items-end gap-2">
            <div className="text-xs font-mono text-muted-foreground flex-1">TRECHOS DO ACESSO</div>
            <select
              value={portoNovoTrecho}
              onChange={(e) => setPortoNovoTrecho(e.target.value)}
              className="h-8 text-xs rounded-md border border-input bg-background px-2"
            >
              {portos.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
            </select>
            <Button size="sm" variant="ghost" className="h-8 gap-1 text-xs" onClick={() => addTrecho(portoNovoTrecho)}>
              <Plus className="w-3 h-3" /> Trecho
            </Button>
          </div>
          {comTrechos.length === 0 && (
            <div className="text-xs text-muted-foreground">
              Nenhum trecho cadastrado: cada porto usa a profundidade única do catálogo de maré.
            </div>
          )}
          {comTrechos.map((p) => (
            <div key={p.id} className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
              <div className="text-sm font-medium">{p.nome}</div>
              <div className="grid grid-cols-[1fr_1.6fr_0.8fr_0.8fr_auto] gap-2 text-[10px] text-muted-foreground font-mono">
                <span>ID</span><span>NOME</span><span>PROF. (m, ZH)</span><span>LEVANTAMENTO</span><span />
              </div>
              {p.trechos!.map((t, i) => {
                const set = (nt: TrechoAcesso) => setTrechos(p.id, p.trechos!.map((x, j) => (j === i ? nt : x)));
                return (
                  <div key={i} className="grid grid-cols-[1fr_1.6fr_0.8fr_0.8fr_auto] gap-2 items-center">
                    <Input value={t.id} onChange={(e) => renomearTrecho(p.id, i, e.target.value)} className="h-8 text-xs font-mono" />
                    <Input value={t.nome} onChange={(e) => set({ ...t, nome: e.target.value })} className="h-8 text-xs" />
                    <Input type="number" step="0.1" value={t.profundidade_m}
                      onChange={(e) => set({ ...t, profundidade_m: num(e.target.value, t.profundidade_m) })}
                      className="h-8 text-xs font-mono" />
                    <Input value={t.data_levantamento ?? ''} placeholder="AAAA-MM"
                      onChange={(e) => set({ ...t, data_levantamento: e.target.value || undefined })}
                      className="h-8 text-xs font-mono" />
                    <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive hover:bg-destructive/10"
                      onClick={() => apagarTrecho(p.id, i)}>
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        {/* ── Regras ─────────────────────────────────────────── */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-mono text-muted-foreground">REGRAS DA AUTORIDADE</div>
            <Button size="sm" variant="ghost" className="h-8 gap-1 text-xs" onClick={addRegra} disabled={!portos.length}>
              <Plus className="w-3 h-3" /> Regra
            </Button>
          </div>
          {restricoes.length === 0 && (
            <div className="text-xs text-muted-foreground">
              Nenhuma regra cadastrada: vale a margem de segurança global ({'Premissas → Maré'}) em todos os portos.
            </div>
          )}
          {restricoes.map((r, i) => {
            const porto = portos.find((p) => p.id === r.porto_id);
            const trechosPorto = porto?.trechos ?? [];
            return (
              <div key={r.id ?? i} className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={r.porto_id}
                    onChange={(e) => setRegra(i, { ...r, porto_id: e.target.value, trechos: [] })}
                    className="h-8 text-xs rounded-md border border-input bg-background px-2"
                  >
                    {portos.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
                    {!porto && <option value={r.porto_id}>{r.porto_id} (não cadastrado)</option>}
                  </select>
                  {r.conferir_na_npcp && (
                    <Badge variant="outline" className="text-[10px] border-destructive/40 text-destructive">conferir na NPCP</Badge>
                  )}
                  <div className="ml-auto">
                    <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive hover:bg-destructive/10"
                      onClick={() => onChangeRestricoes(restricoes.filter((_, j) => j !== i))}>
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-3">
                  <div>
                    <Label className="text-xs text-muted-foreground">Folga sob a quilha (m)</Label>
                    <Input type="number" step="0.05" min="0" value={r.folga_quilha_m}
                      onChange={(e) => setRegra(i, { ...r, folga_quilha_m: num(e.target.value, r.folga_quilha_m) })}
                      className="h-8 text-sm mt-1 font-mono" />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Vigência — início</Label>
                    <Input type="date" value={r.vigencia_inicio}
                      onChange={(e) => setRegra(i, { ...r, vigencia_inicio: e.target.value })}
                      className="h-8 text-sm mt-1 font-mono" />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Vigência — fim (vazio = até nova ordem)</Label>
                    <Input type="date" value={r.vigencia_fim ?? ''}
                      onChange={(e) => setRegra(i, { ...r, vigencia_fim: e.target.value || undefined })}
                      className="h-8 text-sm mt-1 font-mono" />
                  </div>
                  <div className="flex flex-col justify-end gap-1.5 pb-1">
                    <label className="flex items-center gap-2 text-xs">
                      <input type="checkbox" checked={!!r.so_mare_enchente}
                        onChange={(e) => setRegra(i, { ...r, so_mare_enchente: e.target.checked })} className="w-4 h-4" />
                      Manobra só na maré enchente
                    </label>
                    <label className="flex items-center gap-2 text-xs">
                      <input type="checkbox" checked={!!r.conferir_na_npcp}
                        onChange={(e) => setRegra(i, { ...r, conferir_na_npcp: e.target.checked })} className="w-4 h-4" />
                      Ainda não conferida na norma
                    </label>
                  </div>
                </div>

                <div>
                  <Label className="text-xs text-muted-foreground">Trechos a que se aplica</Label>
                  <div className="flex flex-wrap gap-3 mt-1.5">
                    {trechosPorto.length === 0 ? (
                      <span className="text-xs text-muted-foreground">
                        Porto sem trechos: a regra vale para o acesso todo (profundidade do catálogo de maré).
                      </span>
                    ) : trechosPorto.map((t) => (
                      <label key={t.id} className="flex items-center gap-1.5 text-xs">
                        <input
                          type="checkbox"
                          className="w-4 h-4"
                          checked={r.trechos.includes(t.id)}
                          onChange={(e) => setRegra(i, {
                            ...r,
                            trechos: e.target.checked ? [...r.trechos, t.id] : r.trechos.filter((x) => x !== t.id),
                          })}
                        />
                        {t.nome} <span className="font-mono text-muted-foreground">({t.profundidade_m.toFixed(2)} m)</span>
                      </label>
                    ))}
                  </div>
                  {trechosPorto.length > 0 && r.trechos.length === 0 && (
                    <div className="text-[11px] text-amber-500 mt-1">Nenhum trecho marcado: a regra vale para todos os trechos.</div>
                  )}
                </div>

                <div>
                  <Label className="text-xs text-muted-foreground">Fonte (norma, ofício ou documento)</Label>
                  <Input value={r.fonte} placeholder="Ex.: NPCP-SC, item X; Ofício nº … da CPSC"
                    onChange={(e) => setRegra(i, { ...r, fonte: e.target.value })}
                    className="h-8 text-xs mt-1" />
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
