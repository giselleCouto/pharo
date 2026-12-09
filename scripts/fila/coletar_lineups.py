"""Coleta diária dos line-ups públicos de São Francisco do Sul e Paranaguá.

Baixa o que cada porto publica e guarda uma cópia por dia, com o hash, para
montar o histórico que vai validar a previsão de espera do módulo Fila &
Atracação do PHAROS.

Fontes:

* ``sao_francisco_do_sul``: PDF em URL fixa, sobrescrito pelo porto ao longo do
  dia (a versão da tarde é a mais completa).
* ``paranagua``: ata do line-up do Corredor de Exportação, em
  ``.../documento/AAAA-MM/LINEUPDDMMAAAA.pdf``. Não sai todo dia: o script
  tenta a URL de hoje e também lê a página "Atas do Line" para pegar a ata
  mais recente, qualquer que seja a data dela.
* ``paranagua_appaweb``: line-up vivo do porto inteiro (atracados,
  programados, ao largo, esperados, despachados), em HTML, no sistema APPA.
  É a única fonte diária de Paranaguá.

O conteúdo baixado é dado não confiável. Este script só usa a biblioteca
padrão e deve rodar com ``python -I`` (modo isolado). Ele nunca executa nada
da pasta de dados: apenas grava bytes nela.

Cada pasta de porto tem um ``indice.csv`` com data, arquivo, sha256, tamanho,
URL e hora da coleta. O hash é do conteúdo (no HTML do APPA, sem a hora de
emissão da página). Se o arquivo baixado tiver o mesmo hash de um que já
está guardado, ele não é gravado de novo (fica só a linha ``inalterado`` no
índice).

Uso:
    python -I scripts/fila/coletar_lineups.py [--destino PASTA] [--data AAAA-MM-DD]
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DESTINO_PADRAO = Path.home() / "Documents" / "Nokahi" / "Dados" / "lineups"
FUSO_BRASILIA = dt.timezone(dt.timedelta(hours=-3))
LIMITE_BYTES = 40 * 1024 * 1024
AGENTE = "Mozilla/5.0 (compatible; coleta-lineup/1.0)"

URL_SFS = "https://www.portosaofrancisco.com.br/public/uploads/pdfs/lineup.pdf"
BASE_PARANAGUA = "https://www.portosdoparana.pr.gov.br"
URL_ATA_PARANAGUA = (
    BASE_PARANAGUA
    + "/sites/portos/arquivos_restritos/files/documento/{aaaa}-{mm}/LINEUP{dd}{mm}{aaaa}.pdf"
)
URL_PAGINA_ATAS = BASE_PARANAGUA + "/Operacional/Pagina/Atas-do-Line"
URL_APPAWEB = (
    "https://www.appaweb.appa.pr.gov.br/appaweb/pesquisa.aspx?WCI=relLineUpRetroativo"
)
# Só aceita links de ata no formato exato e no próprio site do porto.
RE_LINK_ATA = re.compile(
    r'href="((?:https://www\.portosdoparana\.pr\.gov\.br)?'
    r'/sites/portos/arquivos_restritos/files/documento/(\d{4})-(\d{2})/'
    r'LINEUP(\d{2})(\d{2})(\d{4})\.pdf)"'
)

CAMPOS_INDICE = ["data", "arquivo", "sha256", "bytes", "url", "coletado_em", "situacao"]


class ColetaFalhou(Exception):
    pass


def agora() -> dt.datetime:
    return dt.datetime.now(FUSO_BRASILIA)


def baixar(url: str, timeout: int = 60) -> bytes:
    pedido = urllib.request.Request(url, headers={"User-Agent": AGENTE})
    try:
        with urllib.request.urlopen(pedido, timeout=timeout) as resp:
            if resp.status != 200:
                raise ColetaFalhou(f"HTTP {resp.status} em {url}")
            dados = resp.read(LIMITE_BYTES + 1)
    except urllib.error.HTTPError as erro:
        raise ColetaFalhou(f"HTTP {erro.code} em {url}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as erro:
        raise ColetaFalhou(f"falha de rede em {url}: {erro}") from None
    if len(dados) > LIMITE_BYTES:
        raise ColetaFalhou(f"arquivo maior que {LIMITE_BYTES} bytes em {url}")
    return dados


def exigir_pdf(dados: bytes, url: str) -> None:
    # O site de Paranaguá responde 404 com uma página HTML; nunca gravar isso como PDF.
    if not dados.startswith(b"%PDF-"):
        raise ColetaFalhou(f"a resposta não é PDF em {url}")


def exigir_lineup_html(dados: bytes, url: str) -> None:
    if b"LINE UP" not in dados.upper() or b"ATRACADOS" not in dados.upper():
        raise ColetaFalhou(f"a resposta não parece o line-up do APPA em {url}")


def ler_indice(pasta: Path) -> list[dict]:
    indice = pasta / "indice.csv"
    if not indice.exists():
        return []
    with indice.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def anotar_indice(pasta: Path, linha: dict) -> None:
    indice = pasta / "indice.csv"
    novo = not indice.exists()
    with indice.open("a", newline="", encoding="utf-8") as f:
        escritor = csv.DictWriter(f, fieldnames=CAMPOS_INDICE)
        if novo:
            escritor.writeheader()
        escritor.writerow(linha)


# A página do APPA traz a hora em que foi gerada; ela muda a cada acesso e não
# pode entrar no hash, senão nenhuma cópia seria reconhecida como repetida.
RE_EMISSAO_APPA = re.compile(rb"Emiss(?:\xc3\xa3|\xe3|a)o:\s*[\d/]+\s+[\d:]+")


def hash_conteudo(dados: bytes) -> str:
    return hashlib.sha256(RE_EMISSAO_APPA.sub(b"", dados)).hexdigest()


def guardar(pasta: Path, data: dt.date, extensao: str, dados: bytes, url: str) -> str:
    """Grava ``dados`` como ``<data>.<extensao>`` se o conteúdo for novo.

    Devolve uma frase curta para o log.
    """
    pasta.mkdir(parents=True, exist_ok=True)
    sha = hash_conteudo(dados)
    momento = agora()
    linha = {
        "data": data.isoformat(),
        "sha256": sha,
        "bytes": len(dados),
        "url": url,
        "coletado_em": momento.isoformat(timespec="seconds"),
    }
    repetido = next((r for r in ler_indice(pasta) if r["sha256"] == sha and r["arquivo"]), None)
    if repetido:
        anotar_indice(pasta, {**linha, "arquivo": "", "situacao": f"inalterado ({repetido['arquivo']})"})
        return f"inalterado, igual a {repetido['arquivo']}"

    nome = f"{data.isoformat()}.{extensao}"
    if (pasta / nome).exists() and hash_conteudo((pasta / nome).read_bytes()) == sha:
        # O arquivo do dia já é este, mas o índice não sabia (índice apagado ou perdido).
        anotar_indice(pasta, {**linha, "arquivo": nome, "situacao": "reindexado"})
        return f"inalterado, {nome} já estava na pasta (índice atualizado)"
    if (pasta / nome).exists():
        # Mesmo dia, conteúdo diferente (o porto atualizou depois): guarda as duas versões.
        nome = f"{data.isoformat()}_{momento:%H%M}.{extensao}"
    temporario = pasta / (nome + ".parcial")
    temporario.write_bytes(dados)
    os.replace(temporario, pasta / nome)
    anotar_indice(pasta, {**linha, "arquivo": nome, "situacao": "novo"})
    return f"novo: {nome} ({len(dados)} bytes)"


def coletar_sfs(destino: Path, hoje: dt.date) -> list[str]:
    dados = baixar(URL_SFS)
    exigir_pdf(dados, URL_SFS)
    return [guardar(destino / "sao_francisco_do_sul", hoje, "pdf", dados, URL_SFS)]


def url_ata(data: dt.date) -> str:
    return URL_ATA_PARANAGUA.format(
        aaaa=f"{data.year:04d}", mm=f"{data.month:02d}", dd=f"{data.day:02d}"
    )


def atas_listadas() -> dict[dt.date, str]:
    """Lê a página "Atas do Line" e devolve {data da ata: URL}."""
    html = baixar(URL_PAGINA_ATAS).decode("utf-8", errors="replace")
    atas: dict[dt.date, str] = {}
    for href, aaaa, mm, dd, mm2, aaaa2 in RE_LINK_ATA.findall(html):
        try:
            data = dt.date(int(aaaa2), int(mm2), int(dd))
        except ValueError:
            continue
        atas[data] = urllib.parse.urljoin(BASE_PARANAGUA, href)
    return atas


def coletar_paranagua_ata(destino: Path, hoje: dt.date) -> list[str]:
    pasta = destino / "paranagua"
    ja_guardadas = {r["data"] for r in ler_indice(pasta) if r["arquivo"]}
    candidatas: dict[dt.date, str] = {hoje: url_ata(hoje)}
    mensagens: list[str] = []
    try:
        candidatas.update(atas_listadas())
    except ColetaFalhou as erro:
        mensagens.append(f"página de atas indisponível: {erro}")
    for data, url in sorted(candidatas.items()):
        if data.isoformat() in ja_guardadas:
            continue
        try:
            dados = baixar(url)
            exigir_pdf(dados, url)
        except ColetaFalhou as erro:
            if data == hoje:
                mensagens.append(f"ata de {data:%d/%m/%Y} ainda não publicada ({erro})")
            else:
                mensagens.append(f"ata de {data:%d/%m/%Y} falhou: {erro}")
            continue
        mensagens.append(guardar(pasta, data, "pdf", dados, url))
    if not mensagens:
        mensagens.append("nenhuma ata nova")
    return mensagens


def coletar_paranagua_appaweb(destino: Path, hoje: dt.date) -> list[str]:
    dados = baixar(URL_APPAWEB, timeout=120)
    exigir_lineup_html(dados, URL_APPAWEB)
    return [guardar(destino / "paranagua_appaweb", hoje, "html", dados, URL_APPAWEB)]


FONTES = {
    "sao_francisco_do_sul": coletar_sfs,
    "paranagua": coletar_paranagua_ata,
    "paranagua_appaweb": coletar_paranagua_appaweb,
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--destino", type=Path, default=DESTINO_PADRAO)
    parser.add_argument("--data", type=dt.date.fromisoformat, help="data a registrar (padrão: hoje)")
    parser.add_argument("--fonte", choices=sorted(FONTES), action="append")
    args = parser.parse_args(argv)
    # Com -I o Python ignora PYTHONIOENCODING; o log redirecionado sai em UTF-8 assim mesmo.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    hoje = args.data or agora().date()
    destino: Path = args.destino.resolve()
    destino.mkdir(parents=True, exist_ok=True)
    falhas = 0
    registro = [f"== coleta {agora():%Y-%m-%d %H:%M} (data {hoje.isoformat()})"]
    for nome in args.fonte or list(FONTES):
        try:
            for msg in FONTES[nome](destino, hoje):
                registro.append(f"{nome}: {msg}")
        except ColetaFalhou as erro:
            falhas += 1
            registro.append(f"{nome}: FALHOU: {erro}")
    texto = "\n".join(registro)
    print(texto)
    with (destino / "coleta.log").open("a", encoding="utf-8") as f:
        f.write(texto + "\n")
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())
