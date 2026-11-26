#!/usr/bin/env python3
"""Baixa os arquivos mais recentes de dados abertos da ANP.

Os nomes dos arquivos mudam de mês para mês, então o script lê as páginas
oficiais e escolhe os links mais novos em vez de montar URLs fixas.

Uso:  python fetch_anp.py <pasta_destino>
"""
import os
import re
import sys
import time
import zipfile
import urllib.request
from datetime import date

BASE = "https://www.gov.br/anp/pt-br/centrais-de-conteudo/dados-abertos/"
PAGES = {
    "precos": BASE + "serie-historica-de-precos-de-combustiveis",
    "pmqc": BASE + "pmqc-programa-de-monitoramento-da-qualidade-dos-combustiveis",
    "fisc": BASE + "acoes-de-fiscalizacao",
    "cadastro": BASE + "dados-cadastrais-dos-revendedores-varejistas-de-combustiveis-automotivos",
}
UA = os.environ.get("FETCH_UA", "PostoCheck-dados/1.0")


def get(url, dest=None, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=180) as r:
                data = r.read()
            if dest:
                tmp = dest + ".part"
                with open(tmp, "wb") as f:
                    f.write(data)
                os.replace(tmp, dest)
                return dest
            return data.decode("utf-8", "replace")
        except Exception as e:  # rede do gov.br oscila bastante
            print(f"  falhou ({e}); tentativa {i + 1}/{tries}")
            time.sleep(5 * (i + 1))
    raise RuntimeError(f"não consegui baixar {url}")


def links(html, pattern):
    return sorted(set(re.findall(r'href="([^"]*' + pattern + r'[^"]*)"', html)))


def month_of(url):
    """Extrai (ano, mês) de URLs como .../shpc/dsan/2026/10-diesel-gnv.csv."""
    m = re.search(r"/dsan/(\d{4})/(\d{2})-", url)
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


def main(out):
    os.makedirs(out, exist_ok=True)

    # 1) Preços semanais (LPC) — pega o mês mais recente das duas planilhas
    html = get(PAGES["precos"])
    lpc = [u for u in links(html, r"/shpc/dsan/\d{4}/") if u.endswith(".csv")]
    latest = max(month_of(u) for u in lpc)
    for u in lpc:
        if month_of(u) == latest:
            kind = "diesel-gnv" if "diesel" in u else "gasolina-etanol"
            print("preços:", u)
            get(u, os.path.join(out, f"lpc-{kind}.csv"))

    # 2) PMQC — últimos 12 meses publicados (zip com CSV dentro)
    html = get(PAGES["pmqc"])
    zips = links(html, r"/pmqc/pmqc_\d{4}_\d{2}\.zip")
    for u in sorted(zips)[-12:]:
        name = os.path.join(out, os.path.basename(u))
        if not os.path.exists(name):
            print("pmqc:", u)
            get(u, name)
        with zipfile.ZipFile(name) as z:
            for n in z.namelist():
                if n.lower().endswith(".csv"):
                    z.extract(n, out)

    # 3) Fiscalização (planilha desde 2019)
    html = get(PAGES["fisc"])
    fisc = [u for u in links(html, r"dados-fisc-a-partir") if u.endswith(".xlsx")]
    print("fiscalização:", fisc[0])
    get(fisc[0], os.path.join(out, "fisc.xlsx"))

    # 4) Cadastro de revendas
    html = get(PAGES["cadastro"])
    cad = [u for u in links(html, r"dados-cadastrais-revendedores") if u.endswith(".csv")]
    print("cadastro:", cad[0])
    get(cad[0], os.path.join(out, "cadastro.csv"))

    with open(os.path.join(out, "BAIXADO_EM.txt"), "w") as f:
        f.write(date.today().isoformat())
    print("ok")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "dados")
