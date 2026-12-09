# Coleta de line-ups (Fila & Atracação)

Guarda, todo dia, o line-up público de São Francisco do Sul e de Paranaguá.
Esse histórico é o que vai medir o erro da previsão de espera para atracar,
e ele só existe a partir do dia em que a coleta começa.

| Arquivo | O que faz |
|---|---|
| `coletar_lineups.py` | Baixa os arquivos do dia e guarda o hash. Só usa a biblioteca padrão; roda com `python -I`. |
| `ler_lineups.py` | Lê cada arquivo e grava um CSV por dia, uma linha por navio. Usa PyMuPDF (`import fitz`); roda sem `-I`. |
| `test_ler_lineups.py` | Testes do leitor (contra o line-up de São Francisco do Sul de 07/12/2026, às 17h30) e da deduplicação. |
| `instalar_tarefa.ps1` | Copia os scripts para `Documents\Nokahi\Automacoes\coleta_lineups` e registra a tarefa diária das 18h. |
| `fixtures/` | Arquivos públicos usados nos testes. |

## Fontes

| Pasta em `Dados/lineups/` | Fonte | Frequência |
|---|---|---|
| `sao_francisco_do_sul/` | PDF em URL fixa, sobrescrito ao longo do dia | diária; a versão da tarde é a mais completa |
| `paranagua/` | Ata do Corredor de Exportação (`LINEUPDDMMAAAA.pdf`) | **não é diária** (há atas de 27/11 e 07/12/2026); o script tenta a de hoje e lê a página "Atas do Line" |
| `paranagua_appaweb/` | Line-up vivo do APPA, em HTML (porto inteiro: atracados, programados, ao largo, esperados, despachados) | diária; é a fonte diária de Paranaguá |

A data no nome do arquivo é a da coleta. A hora do próprio line-up está na
coluna `data_lineup` do CSV (o "Atualizado dia" de São Francisco do Sul, o
"Período selecionado" do APPA, a data da ata). Use `data_lineup` no backtest:
se o computador estava desligado às 18h, a coleta roda depois e pode cair no
dia seguinte.

Cada pasta tem um `indice.csv` (data, arquivo, sha256, bytes, URL, hora da
coleta, situação). Um arquivo com o mesmo hash de um já guardado não é gravado
de novo. No HTML do APPA, a hora de emissão da página fica fora do hash.

## Rodar à mão

```powershell
python -I scripts\fila\coletar_lineups.py
python scripts\fila\ler_lineups.py --pendentes
python -m unittest scripts/fila/test_ler_lineups.py -v
```

## CSV

Colunas: `porto, fonte, data_lineup, secao, situacao, nome, viagem, imo, duv,
programacao, carga, movimentacao, toneladas, movimentos, terminal_berco,
operador, agencia, loa, calado, anuncio, eta, chegada_barra, fundeio, etb,
atracacao, ets, desatracacao, consignacao`.

`eta` e `etb` são previsões. `atracacao` e `desatracacao` são o que
aconteceu. Na ata de Paranaguá, a data de atracação vem sem hora.

O leitor confere a soma de toneladas de cada seção de São Francisco do Sul
contra o subtotal impresso e avisa quando não bate. Também avisa quando a ata
de Paranaguá repete um navio (a de 07/12 repete três) ou quando não lê navio
nenhum, sinal de que o layout mudou. Nesse caso o arquivo fica sem CSV e conta
como falha; ele volta a ser lido pelo `--pendentes` depois que o leitor for
corrigido.

Não apague `*.csv` nas pastas de dados: o `indice.csv` mora junto. Para
refazer os CSVs, apague só os `AAAA-MM-DD*.csv`.
