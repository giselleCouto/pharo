"""Testes do leitor e da deduplicação da coleta de line-ups.

Rodar:  python -m unittest scripts/fila/test_ler_lineups.py -v
(precisa do PyMuPDF: pip install pymupdf)
"""

from __future__ import annotations

import csv
import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))

import coletar_lineups as coleta  # noqa: E402
import ler_lineups as leitor  # noqa: E402

FIXTURES = AQUI / "fixtures"


def por_situacao(navios: list[dict], situacao: str) -> list[dict]:
    return [n for n in navios if n["situacao"] == situacao]


def toneladas(navios: list[dict]) -> float:
    return sum(float(n["toneladas"] or 0) for n in navios)


class LineUpSaoFranciscoDoSul(unittest.TestCase):
    """Line-up de 07/12/2026, atualizado às 17h30."""

    @classmethod
    def setUpClass(cls):
        cls.leitura = leitor.ler_sfs(FIXTURES / "sfs_2026-12-07_1730.pdf")
        cls.navios = cls.leitura.navios

    def test_data_de_atualizacao(self):
        self.assertEqual(self.leitura.data_lineup, "2026-12-07T17:30")

    def test_nove_navios_na_barra_com_392_mil_t(self):
        barra = por_situacao(self.navios, "fundeado_barra")
        self.assertEqual(len(barra), 9)
        self.assertAlmostEqual(toneladas(barra), 392_402.28, places=2)
        self.assertEqual(
            {n["nome"] for n in barra},
            {"FEDERAL TYNE", "STAR PISCES", "NIKOS", "AEOLIA", "ANNE", "PETREL ARROW",
             "MYTIKAS", "AMIS WEALTH", "PANOPI"},
        )

    def test_norsul_10_no_fundeio_interno(self):
        interno = {n["nome"]: n for n in por_situacao(self.navios, "fundeado_interno")}
        self.assertIn("NORSUL 10", interno)
        norsul = interno["NORSUL 10"]
        self.assertEqual(norsul["viagem"], "VG 26007")
        self.assertEqual(norsul["toneladas"], "8636.93")
        self.assertEqual(norsul["terminal_berco"], "F4(P1)")
        self.assertEqual(norsul["chegada_barra"], "2026-11-26T14:20")
        self.assertEqual(norsul["fundeio"], "2026-11-28T16:31")
        self.assertEqual(norsul["movimentacao"], "DESCARGA")

    def test_contagem_por_secao(self):
        contagem = {s: len(por_situacao(self.navios, s)) for s in
                    ("atracado", "fundeado_interno", "fundeado_barra", "esperado", "desatracado")}
        self.assertEqual(contagem, {"atracado": 5, "fundeado_interno": 2, "fundeado_barra": 9,
                                    "esperado": 21, "desatracado": 9})

    def test_subtotais_impressos_batem(self):
        self.assertEqual(self.leitura.avisos, [])

    def test_campos_de_um_navio_atracado(self):
        libra = next(n for n in self.navios if n["nome"] == "LIBRA CONFIDENCE")
        self.assertEqual(libra["situacao"], "atracado")
        self.assertEqual(libra["carga"], "MILHO")
        self.assertEqual(libra["toneladas"], "57750")
        self.assertEqual(libra["terminal_berco"], "101")
        self.assertEqual(libra["chegada_barra"], "2026-11-25T10:00")
        self.assertEqual(libra["atracacao"], "2026-12-07T14:30")
        self.assertEqual(libra["ets"], "2026-12-09T11:00")
        self.assertEqual(libra["loa"], "199.99")

    def test_desatracado_tem_as_tres_datas(self):
        drina = next(n for n in self.navios if n["nome"] == "DRINA S")
        self.assertEqual(drina["situacao"], "desatracado")
        self.assertEqual(
            (drina["chegada_barra"], drina["atracacao"], drina["desatracacao"]),
            ("2026-11-19T16:00", "2026-12-03T20:50", "2026-12-07T06:15"),
        )

    def test_esperado_sem_confirmacao_fica_vazio(self):
        cape = next(n for n in self.navios if n["nome"] == "CAPE AGULHAS")
        self.assertEqual(cape["situacao"], "esperado")
        self.assertEqual(cape["calado"], "")  # "A/C" no PDF
        self.assertEqual(cape["eta"], "2026-12-10T11:00")


class AtaParanagua(unittest.TestCase):
    """Quadro-resumo da ata do Corredor de Exportação de 07/12/2026."""

    @classmethod
    def setUpClass(cls):
        cls.leitura = leitor.ler_paranagua_ata(FIXTURES / "paranagua_ata_2026-12-07_p1.pdf")
        cls.navios = cls.leitura.navios

    def test_secoes(self):
        self.assertEqual(len(por_situacao(self.navios, "atracado")), 3)
        self.assertEqual(len(por_situacao(self.navios, "programado")), 5)
        # 15 linhas no PDF, mas 3 navios aparecem duas vezes.
        self.assertEqual(len(por_situacao(self.navios, "line_up")), 12)
        self.assertEqual(len(self.leitura.avisos), 3)

    def test_subtotal_dos_programados(self):
        # Subtotal impresso: soja 202.813 + farelo 66.000 + milho 71.000.
        self.assertAlmostEqual(toneladas(por_situacao(self.navios, "programado")), 339_813)

    def test_navio_programado(self):
        yasa = next(n for n in self.navios if n["nome"] == "YASA SAPPHIRE")
        self.assertEqual(yasa["chegada_barra"], "2026-10-27T16:12")
        self.assertEqual(yasa["terminal_berco"], "212")
        self.assertEqual(yasa["consignacao"], "2ª PREFERÊNCIA")
        self.assertEqual(yasa["toneladas"], "71263")


class AtaParanaguaCorredorOeste(unittest.TestCase):
    """Ata de 27/11/2026: layout do Corredor Oeste, com uma coluna a mais à esquerda."""

    def test_colunas_achadas_pelo_cabecalho(self):
        leitura = leitor.ler_paranagua_ata(FIXTURES / "paranagua_ata_2026-11-27_p1.pdf")
        nomes = {n["nome"]: n for n in leitura.navios}
        self.assertEqual(set(nomes), {"DANHIL", "WINNER", "DEFENDER", "VENATOR"})
        self.assertEqual(nomes["DANHIL"]["situacao"], "atracado")
        self.assertEqual(nomes["DANHIL"]["atracacao"], "2026-11-24")
        self.assertEqual(nomes["DEFENDER"]["chegada_barra"], "2026-11-26T14:00")
        self.assertEqual(nomes["VENATOR"]["toneladas"], "70140")
        self.assertTrue(nomes["WINNER"]["secao"].startswith("CORREDOR DE EXPORTAÇÃO OESTE - "))
        self.assertEqual(leitura.avisos, [])


class AppawebParanagua(unittest.TestCase):
    """Line-up do APPA tirado em 08/12/2026 às 17h43."""

    @classmethod
    def setUpClass(cls):
        cls.leitura = leitor.ler_paranagua_appaweb(FIXTURES / "paranagua_appaweb_2026-12-08.html")
        cls.navios = cls.leitura.navios

    def test_contagem(self):
        contagem = {}
        for n in self.navios:
            contagem[n["situacao"]] = contagem.get(n["situacao"], 0) + 1
        self.assertEqual(contagem, {"atracado": 19, "programado": 11, "ao_largo": 47,
                                    "esperado": 151, "apoio": 5, "despachado": 24})
        self.assertEqual(self.leitura.data_lineup, "2026-12-08T17:43")

    def test_navio_com_dois_operadores_soma_as_toneladas(self):
        seadance = next(n for n in self.navios if n["nome"] == "SEADANCE")
        self.assertEqual(seadance["toneladas"], "32550")
        self.assertIn("ROCHA TERMINAIS", seadance["operador"])
        self.assertEqual(seadance["atracacao"], "2026-12-07T21:05")
        self.assertEqual(seadance["chegada_barra"], "2026-11-28T06:00")

    def test_conteiner_vai_para_movimentos(self):
        ningbo = next(n for n in self.navios if n["nome"] == "GSL NINGBO")
        self.assertEqual((ningbo["movimentos"], ningbo["toneladas"]), ("600", ""))
        self.assertEqual(ningbo["movimentacao"], "DESCARGA / CARGA")


class NenhumaLinhaDescartada(unittest.TestCase):
    def test_toda_linha_numerada_do_appa_vira_navio(self):
        parser = leitor._Tabelas()
        parser.feed((FIXTURES / "paranagua_appaweb_2026-12-08.html").read_text(encoding="utf-8"))
        cabecalho, numeradas = None, 0
        for celulas in parser.linhas:
            if not celulas[0] and len(celulas) > 1 and leitor.sem_acento(celulas[1]) == "programacao":
                cabecalho = celulas
            elif cabecalho and celulas[0].isdigit():
                numeradas += 1
        lidos = leitor.ler_paranagua_appaweb(FIXTURES / "paranagua_appaweb_2026-12-08.html").navios
        self.assertEqual(len(lidos), numeradas)


class LayoutDesconhecido(unittest.TestCase):
    def test_nenhum_navio_falha_e_nao_grava_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            pasta = Path(tmp) / "paranagua_appaweb"
            pasta.mkdir()
            html = pasta / "2026-12-09.html"
            html.write_text("<html><table><tr><td>LINE UP</td></tr></table></html>", encoding="utf-8")
            codigo = leitor.main(["--pendentes", "--destino", tmp])
            self.assertEqual(codigo, 1)
            self.assertFalse(html.with_suffix(".csv").exists())
            # Continua pendente para ser relido quando o leitor for corrigido.
            self.assertEqual(leitor.pendentes(Path(tmp)), [html])


class GravacaoDoCsv(unittest.TestCase):
    def test_csv_tem_todas_as_colunas_e_acentos(self):
        leitura = leitor.ler_sfs(FIXTURES / "sfs_2026-12-07_1730.pdf")
        with tempfile.TemporaryDirectory() as tmp:
            saida = Path(tmp) / "2026-12-07.csv"
            leitor.gravar_csv(leitura, saida)
            with saida.open(encoding="utf-8", newline="") as f:
                linhas = list(csv.DictReader(f))
        self.assertEqual(list(linhas[0]), leitor.CAMPOS)
        self.assertEqual(len(linhas), 46)
        self.assertIn("BOBINAS DE AÇO", {r["carga"] for r in linhas})


class DeduplicacaoDaColeta(unittest.TestCase):
    def test_mesmo_conteudo_nao_e_gravado_duas_vezes(self):
        pdf = (FIXTURES / "sfs_2026-12-07_1730.pdf").read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            pasta = Path(tmp) / "sao_francisco_do_sul"
            primeira = coleta.guardar(pasta, dt.date(2026, 12, 7), "pdf", pdf, "url")
            segunda = coleta.guardar(pasta, dt.date(2026, 12, 8), "pdf", pdf, "url")
            terceira = coleta.guardar(pasta, dt.date(2026, 12, 8), "pdf", pdf + b"\n", "url")
            self.assertTrue(primeira.startswith("novo"))
            self.assertTrue(segunda.startswith("inalterado"))
            self.assertTrue(terceira.startswith("novo"))
            self.assertEqual(sorted(p.name for p in pasta.glob("*.pdf")),
                             ["2026-12-07.pdf", "2026-12-08.pdf"])
            indice = coleta.ler_indice(pasta)
            self.assertEqual([r["situacao"].split()[0] for r in indice], ["novo", "inalterado", "novo"])

    def test_indice_perdido_nao_duplica_o_arquivo_do_dia(self):
        pdf = (FIXTURES / "sfs_2026-12-07_1730.pdf").read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            pasta = Path(tmp) / "paranagua"
            coleta.guardar(pasta, dt.date(2026, 12, 7), "pdf", pdf, "url")
            (pasta / "indice.csv").unlink()
            msg = coleta.guardar(pasta, dt.date(2026, 12, 7), "pdf", pdf, "url")
            self.assertTrue(msg.startswith("inalterado"))
            self.assertEqual([p.name for p in pasta.glob("*.pdf")], ["2026-12-07.pdf"])
            self.assertEqual(coleta.ler_indice(pasta)[0]["arquivo"], "2026-12-07.pdf")

    def test_todas_as_fontes_por_https(self):
        for url in (coleta.URL_SFS, coleta.URL_PAGINA_ATAS, coleta.URL_APPAWEB, coleta.url_ata(dt.date(2026, 12, 7))):
            self.assertTrue(url.startswith("https://"), url)

    def test_pagina_de_erro_nao_passa_como_pdf(self):
        with self.assertRaises(coleta.ColetaFalhou):
            coleta.exigir_pdf(b"<!DOCTYPE html><html>404</html>", "url")

    def test_link_de_ata_so_do_site_do_porto(self):
        html = (
            '<a href="/sites/portos/arquivos_restritos/files/documento/2026-12/LINEUP07122026.pdf">'
            '<a href="https://evil.example/sites/portos/arquivos_restritos/files/documento/2026-12/LINEUP08122026.pdf">'
        )
        achados = coleta.RE_LINK_ATA.findall(html)
        self.assertEqual(len(achados), 1)
        self.assertEqual(achados[0][3:], ("07", "12", "2026"))


if __name__ == "__main__":
    unittest.main()
