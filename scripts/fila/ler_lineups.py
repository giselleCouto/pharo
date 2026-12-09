"""Leitor dos line-ups guardados por ``coletar_lineups.py``.

Transforma cada arquivo do dia num CSV com uma linha por navio, no mesmo
formato para todos os portos:

    porto, fonte, data_lineup, secao, situacao, nome, viagem, imo, duv,
    programacao, carga, movimentacao, toneladas, movimentos, terminal_berco,
    operador, agencia, loa, calado, anuncio, eta, chegada_barra, fundeio,
    etb, atracacao, ets, desatracacao, consignacao

``eta`` e ``etb`` são previsões (chegada e atracação); ``atracacao`` e
``desatracacao`` são o que aconteceu.

Datas e horas saem em ISO (``2026-12-07T14:30``). Campo vazio quer dizer que a
fonte não traz a informação ou traz "A/C" (a confirmar).

``situacao`` é normalizada:

* São Francisco do Sul: ``atracado``, ``fundeado_interno``, ``fundeado_barra``,
  ``esperado``, ``desatracado``.
* Paranaguá (APPA): ``atracado``, ``programado``, ``ao_largo_reatracacao``,
  ``ao_largo``, ``esperado``, ``apoio``, ``despachado``.
* Paranaguá (ata do Corredor de Exportação): ``atracado``, ``programado``,
  ``line_up``.

O leitor também confere a soma de toneladas de cada seção contra o subtotal
impresso no PDF e avisa quando não bate.

Usa PyMuPDF (``import fitz``). Por isso NÃO roda com ``python -I``: o pacote
fica no site-packages do usuário. Ele só lê os arquivos da pasta de dados,
que são passados como argumento; nunca roda nada de dentro dela.

Uso:
    python scripts/fila/ler_lineups.py ARQUIVO [ARQUIVO ...]
    python scripts/fila/ler_lineups.py --pendentes [--destino PASTA]
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import re
import sys
import unicodedata
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path

DESTINO_PADRAO = Path.home() / "Documents" / "Nokahi" / "Dados" / "lineups"

CAMPOS = [
    "porto", "fonte", "data_lineup", "secao", "situacao", "nome", "viagem", "imo", "duv",
    "programacao", "carga", "movimentacao", "toneladas", "movimentos", "terminal_berco",
    "operador", "agencia", "loa", "calado", "anuncio", "eta", "chegada_barra", "fundeio",
    "etb", "atracacao", "ets", "desatracacao", "consignacao",
]


@dataclass
class Leitura:
    navios: list[dict] = field(default_factory=list)
    avisos: list[str] = field(default_factory=list)
    data_lineup: str = ""


# ---------------------------------------------------------------- utilidades

def sem_acento(texto: str) -> str:
    texto = unicodedata.normalize("NFKD", texto or "")
    return "".join(c for c in texto if not unicodedata.combining(c)).lower().strip()


def limpar(texto: str | None) -> str:
    texto = " ".join((texto or "").split())
    return "" if texto.upper() in {"A/C", "-", "'", ":", "."} else texto


def numero_br(texto: str | None) -> float | None:
    """'57.750,000' -> 57750.0 ; '21.200,000 Tons.' -> 21200.0"""
    m = re.search(r"-?[\d.]+(?:,\d+)?", texto or "")
    if not m:
        return None
    try:
        return float(m.group(0).replace(".", "").replace(",", "."))
    except ValueError:
        return None


def fmt_num(valor: float | None) -> str:
    if valor is None:
        return ""
    return f"{valor:.3f}".rstrip("0").rstrip(".")


def data_hora(texto: str | None, ano_ref: int | None = None, mes_ref: int | None = None) -> str:
    """Aceita 'dd/mm/aaaa hh:mm', 'dd/mm/aa hh:mm', 'dd/mm/aaaa' e 'dd/mm' (+ ano_ref)."""
    texto = limpar(texto)
    m = re.search(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?(?:\s+(\d{1,2}):(\d{2}))?", texto)
    if not m:
        return ""
    dia, mes, ano, hh, mi = m.groups()
    dia, mes = int(dia), int(mes)
    if ano:
        ano = int(ano)
        ano = ano + 2000 if ano < 100 else ano
    elif ano_ref:
        # Sem ano: um mês depois do mês da ata é do ano anterior (ex.: ata de janeiro, chegada em dezembro).
        ano = ano_ref - 1 if mes_ref and mes > mes_ref + 1 else ano_ref
    else:
        return ""
    try:
        if hh is None:
            return dt.date(ano, mes, dia).isoformat()
        return dt.datetime(ano, mes, dia, int(hh), int(mi)).isoformat(timespec="minutes")
    except ValueError:
        return ""


def separar_viagem(nome: str) -> tuple[str, str]:
    """'NORSUL 10  - VG 26007' -> ('NORSUL 10', 'VG 26007')"""
    nome = limpar(nome)
    m = re.match(r"^(.*?)\s*-\s*(VG\s*\S+)$", nome)
    return (m.group(1).strip(), m.group(2)) if m else (nome, "")


def decimais(navio: dict) -> None:
    """LOA e calado com ponto decimal, como as toneladas."""
    for campo in ("loa", "calado"):
        navio[campo] = fmt_num(numero_br(navio[campo])) if navio[campo] else ""


def novo_navio(**valores) -> dict:
    navio = dict.fromkeys(CAMPOS, "")
    navio.update({k: v for k, v in valores.items() if v is not None})
    return navio


# ------------------------------------------------------- São Francisco do Sul

SECOES_SFS = [  # "desatracados" antes de "atracados", porque um contém o outro
    ("desatracados", "desatracado"),
    ("atracados", "atracado"),
    ("fundeados internamente", "fundeado_interno"),
    ("fundeados na barra", "fundeado_barra"),
    ("anunciados", "esperado"),
]

COLUNAS_SFS = {
    "pasta": "programacao", "navios": "nome", "navios na barra": "nome",
    "navios esperados": "nome", "navios desatracados": "nome", "imo": "imo", "duv": "duv",
    "loa": "loa", "calado": "calado", "berco": "terminal_berco", "fundeadouro": "terminal_berco",
    "agencia": "agencia", "chegada na barra": "chegada_barra", "atracacao": "atracacao",
    "fundeio": "fundeio", "ets": "ets", "desatracacao": "desatracacao", "operador": "operador",
    "movimentacao": "movimentacao", "produto": "carga", "previsao (t.)": "toneladas",
    "anuncio": "anuncio", "eta": "eta",
}


def ler_sfs(caminho: Path) -> Leitura:
    import fitz  # PyMuPDF

    leitura = Leitura()
    secao = situacao = ""
    cabecalho: list[str] = []
    soma = 0.0
    documento = fitz.open(caminho)
    linhas: list[list[str]] = []
    for pagina in documento:
        for tabela in pagina.find_tables().tables:
            linhas.extend([[c or "" for c in r] for r in tabela.extract()])

    def fechar_secao(total_impresso: float | None) -> None:
        if secao and total_impresso is not None and abs(total_impresso - soma) > 0.5:
            leitura.avisos.append(
                f"seção '{secao}': soma {soma:,.3f} t difere do subtotal impresso {total_impresso:,.3f} t"
            )

    for bruta in linhas:
        celulas = [" ".join(c.split()) for c in bruta]
        preenchidas = [c for c in celulas if c]
        if not preenchidas:
            continue
        texto = " ".join(preenchidas)
        m = re.search(r"Atualizado dia\s*(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{4})\s*-\s*(\d{1,2}):(\d{2})", texto)
        if m:
            d, mo, a, h, mi = map(int, m.groups())
            leitura.data_lineup = dt.datetime(a, mo, d, h, mi).isoformat(timespec="minutes")
            continue
        chave = sem_acento(texto)
        # Título de seção: só uma célula preenchida e começa com "Navios".
        if len(preenchidas) == 1 and chave.startswith("navios"):
            secao = preenchidas[0]
            situacao = next((s for k, s in SECOES_SFS if k in chave), "outro")
            cabecalho, soma = [], 0.0
            continue
        if len(celulas) > 1 and sem_acento(celulas[1]) == "pasta":
            cabecalho = [sem_acento(c) for c in celulas]
            continue
        if not cabecalho:
            if secao:
                leitura.avisos.append(f"linha sem cabeçalho ignorada: {texto[:80]}")
            continue
        valores = dict(zip(cabecalho, celulas))
        nome_bruto = next((valores.get(k, "") for k in ("navios", "navios na barra", "navios esperados", "navios desatracados") if valores.get(k)), "")
        if not nome_bruto:
            # Linha de subtotal: só um número no fim.
            total = numero_br(preenchidas[-1]) if re.fullmatch(r"[\d.]+,\d+", preenchidas[-1]) else None
            fechar_secao(total)
            continue
        navio = novo_navio(porto="sao_francisco_do_sul", fonte="pdf", secao=secao, situacao=situacao)
        for coluna, valor in valores.items():
            campo = COLUNAS_SFS.get(coluna)
            if not coluna and sem_acento(valor).startswith(("carga", "descarga")):
                campo = "movimentacao"  # nos fundeados a movimentação fica sob uma coluna sem título
            if not campo or campo == "nome":
                continue
            navio[campo] = navio[campo] or limpar(valor)
        navio["nome"], navio["viagem"] = separar_viagem(nome_bruto)
        toneladas = numero_br(valores.get("previsao (t.)"))
        navio["toneladas"] = fmt_num(toneladas)
        soma += toneladas or 0.0
        for campo in ("chegada_barra", "atracacao", "fundeio", "ets", "desatracacao", "anuncio", "eta"):
            navio[campo] = data_hora(navio[campo])
        decimais(navio)
        leitura.navios.append(navio)
    for navio in leitura.navios:
        navio["data_lineup"] = leitura.data_lineup
    return leitura


# ------------------------------------------- Paranaguá, ata do Corredor (PDF)

def ler_paranagua_ata(caminho: Path, data_ata: dt.date | None = None) -> Leitura:
    """Lê o quadro-resumo da 1ª página da ata do Corredor de Exportação.

    As atas mudam de layout (o Corredor Oeste tem uma coluna a mais à
    esquerda, os produtos variam), então as colunas são achadas pelo nome no
    cabeçalho "SEQ ... BERÇO" de cada seção.
    """
    import fitz  # PyMuPDF

    leitura = Leitura()
    if data_ata is None:
        data_ata = data_do_nome(caminho)
    if data_ata is None:
        raise ValueError(f"não sei a data da ata {caminho}; passe data_ata")
    leitura.data_lineup = data_ata.isoformat()
    pagina = fitz.open(caminho)[0]
    linhas: list[list[str]] = []
    for tabela in pagina.find_tables().tables:
        linhas.extend([[" ".join((c or "").split()) for c in r] for r in tabela.extract()])

    corredor = ""
    situacao, secao = "atracado", "Navios Atracados"
    col: dict[str, int] = {}
    produtos: list[int] = []
    vistos: set[tuple[str, str]] = set()
    for celulas in linhas:
        preenchidas = [c for c in celulas if c]
        if not preenchidas:
            continue
        chave = sem_acento(preenchidas[0])
        if chave.startswith("corredor de exportacao"):
            corredor = re.sub(r"\s*\d{1,2}/\d{1,2}/\d{2,4}.*$", "", preenchidas[0]).strip(" |")
            continue
        if len(preenchidas) == 1 and chave in ("navios atracados", "navios programados"):
            situacao = "atracado" if "atracados" in chave else "programado"
            secao = preenchidas[0]
            continue
        if len(preenchidas) == 1 and chave.startswith("line up do corredor"):
            situacao, secao = "line_up", preenchidas[0]
            continue
        normal = [sem_acento(c) for c in celulas]
        if "seq" in normal and "navio" in normal:
            col = {"seq": normal.index("seq")}
            col["data"] = col["seq"] + 1
            for i, nome in enumerate(normal):
                if nome == "navio":
                    col["navio"] = i
                elif nome.startswith("agencia"):
                    col["agencia"] = i
                elif "prog" in nome:
                    col["prog"] = i
                elif "hegada" in nome or nome == "chegad":
                    col["chegada"] = i
                elif nome == "produto":
                    col["produto"] = i
                elif nome == "loa":
                    col["loa"] = i
                elif nome.startswith("consignacao"):
                    col["consignacao"] = i
                elif nome.startswith("berco"):
                    col["berco"] = i
            faltando = [c for c in ("navio", "prog", "chegada", "produto", "loa") if c not in col]
            if faltando:
                leitura.avisos.append(f"{secao}: cabeçalho sem as colunas {', '.join(faltando)}")
            produtos = list(range(col.get("produto", 0) + 1, col.get("loa", 0)))
            continue
        if not col or len(celulas) <= max(col.values()):
            continue

        def cel(nome: str) -> str:
            return limpar(celulas[col[nome]]) if nome in col else ""

        if not cel("seq").isdigit() or not cel("navio"):
            continue  # subtotal, observação ou linha numerada vazia
        programacao = cel("prog").replace(".", "")
        if (situacao, programacao or cel("navio")) in vistos:
            leitura.avisos.append(f"{secao}: {cel('navio')} ({programacao}) repetido na ata; contado uma vez")
            continue
        vistos.add((situacao, programacao or cel("navio")))
        toneladas = sum(numero_br(celulas[i]) or 0.0 for i in produtos if limpar(celulas[i]))
        hora = celulas[col["chegada"] + 1] if "chegada" in col else ""
        chegada = data_hora(f"{cel('chegada')} {hora}", data_ata.year, data_ata.month)
        navio = novo_navio(
            porto="paranagua", fonte="ata_corredor_pdf", data_lineup=leitura.data_lineup,
            secao=f"{corredor} - {secao}" if corredor else secao, situacao=situacao,
            nome=cel("navio"), programacao=programacao, agencia=cel("agencia"),
            carga=cel("produto"), toneladas=fmt_num(toneladas or None), loa=cel("loa"),
            consignacao=cel("consignacao"),
            terminal_berco=cel("berco") or (cel("seq") if situacao == "atracado" else ""),
            chegada_barra=chegada, movimentacao="CARGA",
        )
        # Na seção de atracados a coluna DATA/ATRAC é a data (sem hora) da atracação.
        if situacao == "atracado":
            navio["atracacao"] = data_hora(cel("data"), data_ata.year, data_ata.month)
        decimais(navio)
        leitura.navios.append(navio)
    return leitura


# ---------------------------------------------- Paranaguá, line-up APPA (HTML)

SECOES_APPA = [
    ("ao largo para reatracacao", "ao_largo_reatracacao"),
    ("ao largo", "ao_largo"),
    ("atracados", "atracado"),
    ("programados", "programado"),
    ("esperados", "esperado"),
    ("apoio portuario", "apoio"),
    ("despachados", "despachado"),
]

COLUNAS_APPA = {
    "programacao": "programacao", "duv": "duv", "berco": "terminal_berco", "embarcacao": "nome",
    "imo": "imo", "loa": "loa", "sentido": "movimentacao", "agencia": "agencia",
    "operador": "operador", "mercadoria": "carga", "atracacao": "atracacao",
    "chegada": "chegada_barra", "eta": "eta", "etb": "etb",
    "desatracacao": "desatracacao", "cal. cheg.": "calado",
}
SENTIDOS = {"imp", "exp", "imp/exp"}
# Mesmo vocabulário de São Francisco do Sul.
MOVIMENTACAO_APPA = {"imp": "DESCARGA", "exp": "CARGA", "imp/exp": "DESCARGA / CARGA"}


class _Tabelas(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.linhas: list[list[str]] = []
        self._linha: list[str] | None = None
        self._celula: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self._linha = []
        elif tag in ("td", "th"):
            self._celula = []

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self._celula is not None and self._linha is not None:
            self._linha.append(" ".join("".join(self._celula).split()))
            self._celula = None
        elif tag == "tr" and self._linha is not None:
            if any(self._linha):
                self.linhas.append(self._linha)
            self._linha = None

    def handle_data(self, data):
        if self._celula is not None:
            self._celula.append(data)


def ler_paranagua_appaweb(caminho: Path) -> Leitura:
    leitura = Leitura()
    bruto = Path(caminho).read_bytes()
    try:
        html = bruto.decode("utf-8")
    except UnicodeDecodeError:
        html = bruto.decode("cp1252", errors="replace")
    parser = _Tabelas()
    parser.feed(html)

    m = re.search(r"Per[ií]odo selecionado:\s*(\d{2}/\d{2}/\d{4}\s+\d{2}:\d{2})", html)
    leitura.data_lineup = data_hora(m.group(1)) if m else ""
    secao = situacao = ""
    cabecalho: list[str] = []
    anterior: dict | None = None
    for celulas in parser.linhas:
        chave = sem_acento(celulas[0])
        if len(celulas) == 1:
            achada = next((s for k, s in SECOES_APPA if chave.startswith(k)), None)
            if achada:
                secao, situacao, cabecalho, anterior = celulas[0], achada, [], None
            continue
        if not celulas[0] and len(celulas) > 1 and sem_acento(celulas[1]) == "programacao":
            cabecalho = [sem_acento(c) for c in celulas]
            continue
        if not cabecalho or not secao:
            continue
        if celulas[0].isdigit() and len(celulas) == len(cabecalho):
            valores = dict(zip(cabecalho, celulas))
            navio = novo_navio(
                porto="paranagua", fonte="appaweb", data_lineup=leitura.data_lineup,
                secao=secao, situacao=situacao,
            )
            for coluna, valor in valores.items():
                campo = COLUNAS_APPA.get(coluna)
                if campo and campo in navio:
                    navio[campo] = limpar(valor)
            navio["nome"], navio["viagem"] = separar_viagem(navio["nome"])
            navio["movimentacao"] = MOVIMENTACAO_APPA.get(sem_acento(navio["movimentacao"]), navio["movimentacao"])
            _quantidade(navio, valores.get("previsto", ""))
            for campo in ("atracacao", "chegada_barra", "eta", "etb", "desatracacao"):
                navio[campo] = data_hora(navio[campo])
            decimais(navio)
            leitura.navios.append(navio)
            anterior = navio
        elif anterior is not None and 5 <= len(celulas) < len(cabecalho):
            # Continuação: mesmo navio, outro operador/terminal. Alinha pela coluna Bordo ou Sentido.
            inicio = "sentido" if sem_acento(celulas[0]) in SENTIDOS else "bordo"
            if inicio not in cabecalho:
                continue
            valores = dict(zip(cabecalho[cabecalho.index(inicio):], celulas))
            operador = limpar(valores.get("operador", ""))
            if operador and operador not in anterior["operador"]:
                anterior["operador"] = f"{anterior['operador']} / {operador}"
            _quantidade(anterior, valores.get("previsto", ""), somar=True)
    return leitura


def _quantidade(navio: dict, texto: str, somar: bool = False) -> None:
    valor = numero_br(texto)
    if valor is None:
        return
    campo = "movimentos" if "mov" in texto.lower() else "toneladas"
    if somar and navio[campo]:
        valor += float(navio[campo])
    navio[campo] = fmt_num(valor)


# ------------------------------------------------------------------ comandos

def data_do_nome(caminho: Path) -> dt.date | None:
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", Path(caminho).name)
    if m:
        return dt.date(*map(int, m.groups()))
    m = re.search(r"LINEUP(\d{2})(\d{2})(\d{4})", Path(caminho).name)
    if m:
        d, mo, a = map(int, m.groups())
        return dt.date(a, mo, d)
    return None


def ler_arquivo(caminho: Path) -> Leitura:
    caminho = Path(caminho)
    porto = caminho.parent.name
    if porto == "paranagua_appaweb" or caminho.suffix.lower() in {".html", ".htm"}:
        return ler_paranagua_appaweb(caminho)
    if porto == "paranagua" or caminho.name.upper().startswith("LINEUP"):
        return ler_paranagua_ata(caminho)
    return ler_sfs(caminho)


def gravar_csv(leitura: Leitura, destino: Path) -> None:
    temporario = destino.with_suffix(".csv.parcial")
    with temporario.open("w", newline="", encoding="utf-8") as f:
        escritor = csv.DictWriter(f, fieldnames=CAMPOS, extrasaction="ignore")
        escritor.writeheader()
        escritor.writerows(leitura.navios)
    temporario.replace(destino)


def pendentes(raiz: Path) -> list[Path]:
    arquivos = []
    for pasta in sorted(p for p in raiz.iterdir() if p.is_dir()):
        for arq in sorted(pasta.iterdir()):
            if arq.suffix.lower() in {".pdf", ".html"} and not arq.with_suffix(".csv").exists():
                arquivos.append(arq)
    return arquivos


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("arquivos", nargs="*", type=Path)
    parser.add_argument("--pendentes", action="store_true", help="lê todo arquivo da pasta de dados que ainda não tem CSV")
    parser.add_argument("--destino", type=Path, default=DESTINO_PADRAO)
    args = parser.parse_args(argv)

    arquivos = list(args.arquivos)
    if args.pendentes:
        arquivos += pendentes(args.destino)
    falhas = 0
    for arq in arquivos:
        try:
            leitura = ler_arquivo(arq)
        except Exception as erro:  # um arquivo ruim não pode parar os outros
            falhas += 1
            print(f"{arq}: FALHOU: {erro}")
            continue
        if not leitura.navios:
            # Sem CSV de propósito: o arquivo continua "pendente" e é relido quando o leitor for corrigido.
            falhas += 1
            print(f"{arq}: FALHOU: nenhum navio lido; o layout pode ter mudado")
            for aviso in leitura.avisos:
                print(f"  aviso: {aviso}")
            continue
        saida = arq.with_suffix(".csv")
        gravar_csv(leitura, saida)
        por_situacao: dict[str, int] = {}
        for n in leitura.navios:
            por_situacao[n["situacao"]] = por_situacao.get(n["situacao"], 0) + 1
        resumo = ", ".join(f"{k} {v}" for k, v in por_situacao.items())
        print(f"{saida.name}: {len(leitura.navios)} navios ({resumo})")
        for aviso in leitura.avisos:
            print(f"  aviso: {aviso}")
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())
