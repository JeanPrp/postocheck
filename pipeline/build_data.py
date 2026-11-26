#!/usr/bin/env python3
"""Junta os dados da ANP e gera os arquivos que o app lê.

Entrada (pasta de dados):  lpc-*.csv ou *-gasolina-etanol.csv / *-diesel-gnv.csv,
                           PMQC_*.csv, cadastro.csv, fisc.xlsx
Entrada (opcional):        geocache.json  (de geocode.py)
Saída (pasta de saída):    index.json, t/<lat>_<lng>.json (um arquivo por quadrado de 1°),
                           pending.json  (postos sem localização, para o geocode.py)

Uso:  python build_data.py <pasta_dados> <pasta_saida> [geocache.json]
"""
import csv
import glob
import json
import math
import os
import re
import statistics
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta

TODAY = date.today()
FISC_JANELA = timedelta(days=730)   # fiscalização: últimos 24 meses
PMQC_JANELA = timedelta(days=400)   # qualidade: últimos ~12 meses publicados

PRODUTOS = {
    "GASOLINA": "gas", "GASOLINA ADITIVADA": "gasad", "ETANOL": "eta",
    "DIESEL S10": "s10", "DIESEL": "s500", "GNV": "gnv",
}
# Pesos da Nota PostoCheck (os que não têm dado são redistribuídos)
PESOS = {"q": 0.30, "f": 0.20, "b": 0.15, "u": 0.20, "r": 0.15}

BANDEIRAS = {
    "VIBRA": "Petrobras", "BR": "Petrobras", "PETROBRAS DISTRIBUIDORA S.A.": "Petrobras",
    "RAIZEN": "Shell", "RAÍZEN": "Shell", "SHELL": "Shell",
    "IPIRANGA": "Ipiranga", "ALE": "Ale", "ALESAT": "Ale",
    "BRANCA": "Bandeira branca", "BANDEIRA BRANCA": "Bandeira branca",
}

SUFIXOS = re.compile(r"\b(LTDA|EIRELI|ME|EPP|S/?A|S\.A\.?|EM RECUPERACAO JUDICIAL|SOCIEDADE EMPRESARIA LIMITADA)\b\.?", re.I)
MINUSC = {"de", "da", "do", "das", "dos", "e"}


def cnpj_digits(s):
    d = re.sub(r"\D", "", s or "")
    return d.zfill(14) if d else ""


def titulo(s):
    s = SUFIXOS.sub("", s or "").strip(" -.,")
    s = re.sub(r"\s+", " ", s)
    out = []
    for i, w in enumerate(s.lower().split(" ")):
        out.append(w if (i and w in MINUSC) else w[:1].upper() + w[1:])
    return " ".join(out)


def bandeira(raw):
    raw = (raw or "").strip().upper()
    if not raw:
        return "Bandeira branca"
    if raw.startswith(("RAIZEN", "RAÍZEN")):
        return "Shell"
    return BANDEIRAS.get(raw, raw.title())


def num(s):
    try:
        return float(str(s).replace(",", "."))
    except ValueError:
        return None


def dbr(s):  # 01/10/2026
    try:
        return datetime.strptime(s.strip(), "%d/%m/%Y").date()
    except Exception:
        return None


def open_csv(path):
    f = open(path, encoding="utf-8-sig", newline="")
    head = f.readline()
    f.seek(0)
    if "�" in head:
        f.close()
        f = open(path, encoding="latin-1", newline="")
    return csv.DictReader(f, delimiter=";")


# ---------------------------------------------------------------- leitura

def ler_cadastro(pasta):
    cad = {}
    for r in open_csv(os.path.join(pasta, "cadastro.csv")):
        c = cnpj_digits(r.get("CNPJ"))
        if not c:
            continue
        end = re.sub(r"\s+", " ", (r.get("ENDERECO") or "").replace(",  ", ", ")).strip()
        cad[c] = {
            "nome": titulo(r.get("RAZAOSOCIAL")),
            "end": end.title(),
            "bairro": (r.get("BAIRRO") or "").title(),
            "cidade": (r.get("MUNICIPIO") or "").title(),
            "uf": r.get("UF"),
            "cep": re.sub(r"\D", "", r.get("CEP") or ""),
            "band": bandeira(r.get("BANDEIRA")),
        }
    return cad


def ler_precos(pasta):
    """Último preço de cada produto em cada posto."""
    precos = defaultdict(dict)
    info = {}
    arquivos = [p for p in glob.glob(os.path.join(pasta, "*.csv"))
                if re.search(r"(gasolina-etanol|diesel-gnv)", os.path.basename(p))]
    for p in arquivos:
        for r in open_csv(p):
            c = cnpj_digits(r.get("CNPJ da Revenda"))
            k = PRODUTOS.get((r.get("Produto") or "").strip().upper())
            v = num(r.get("Valor de Venda"))
            d = dbr(r.get("Data da Coleta") or "")
            if not (c and k and v and d):
                continue
            old = precos[c].get(k)
            if not old or d.isoformat() > old[1]:
                precos[c][k] = (round(v, 2), d.isoformat())
            if c not in info:
                info[c] = {
                    "nome": titulo(r.get("Revenda")),
                    "end": f"{(r.get('Nome da Rua') or '').strip().title()}, {(r.get('Numero Rua') or '').strip()}".strip(", "),
                    "bairro": (r.get("Bairro") or "").title(),
                    "cidade": (r.get("Municipio") or "").title(),
                    "uf": r.get("Estado - Sigla"),
                    "cep": re.sub(r"\D", "", r.get("Cep") or ""),
                    "band": bandeira(r.get("Bandeira")),
                }
    return precos, info


def ler_pmqc(pasta):
    """Coordenadas + resultado de cada amostra (uma amostra = IdNumeric)."""
    coords = defaultdict(list)
    amostras = {}  # id -> dict
    limite = TODAY - PMQC_JANELA
    for p in sorted(glob.glob(os.path.join(pasta, "PMQC_*.csv"))):
        for r in open_csv(p):
            c = cnpj_digits(r.get("CnpjPosto"))
            if not c:
                continue
            lat, lng = num(r.get("Latitude")), num(r.get("Longitude"))
            if lat and lng and -34 < lat < 6 and -74 < lng < -34:
                coords[c].append((lat, lng))
            try:
                d = date.fromisoformat((r.get("DataColeta") or "")[:10])
            except ValueError:
                continue
            if d < limite:
                continue
            sid = r.get("IdNumeric")
            a = amostras.setdefault(sid, {"cnpj": c, "data": d, "prod": re.sub(r"\s+C\s+", " ", (r.get("Produto") or "").lower()),
                                          "ok": True, "falhas": set(),
                                          "band": r.get("Distribuidora"), "nome": r.get("RazaoSocialPosto")})
            if (r.get("Conforme") or "").strip().lower().startswith("n"):
                a["ok"] = False
                a["falhas"].add((r.get("Ensaio") or "").strip())
    pos = {c: (round(statistics.median(x[0] for x in v), 6), round(statistics.median(x[1] for x in v), 6))
           for c, v in coords.items()}
    por_posto = defaultdict(list)
    for a in amostras.values():
        por_posto[a["cnpj"]].append(a)
    return pos, por_posto


def categoria_fisc(proc, res):
    proc, res = (proc or "").lower(), (res or "").lower()
    if "desinterdi" in res:
        return "desinterdicao"
    if "interdi" in proc or "interdi" in res:
        return "interdicao"
    if "reprovad" in res:
        return "qualidade"
    if "aferi" in res or "medida-padr" in res or "medida padr" in res or "bomba medidora" in res:
        return "bomba"
    if "painel de pre" in res:
        return "painel"
    if "sem registro de ocorr" in res:
        return "ok"
    if "auto de infra" in proc:
        return "infracao"
    return "leve"  # notificação, MRC, termo de coleta etc.


def ler_fisc(pasta):
    import openpyxl
    wb = openpyxl.load_workbook(os.path.join(pasta, "fisc.xlsx"), read_only=True)
    ws = wb["v_dados_abertos_dfs"] if "v_dados_abertos_dfs" in wb.sheetnames else wb.worksheets[0]
    limite = TODAY - FISC_JANELA
    out = defaultdict(list)
    rows = ws.iter_rows(values_only=True)
    head = [str(h).strip() for h in next(rows)]
    ix = {h: i for i, h in enumerate(head)}
    for r in rows:
        seg = r[ix["Segmento Fiscalizado"]] or ""
        if "Revenda de Combust" not in seg:
            continue
        d = r[ix["DATA DO DF"]]
        if not isinstance(d, datetime) or d.date() < limite:
            continue
        c = cnpj_digits(str(r[ix["CNPJ/CPF"]] or ""))
        if len(c) != 14:
            continue
        out[c].append({
            "data": d.date(),
            "doc": r[ix["Número do Documento"]],
            "proc": r[ix["Procedimento de Fiscalização"]],
            "res": r[ix["Resultado"]],
            "cat": categoria_fisc(r[ix["Procedimento de Fiscalização"]], r[ix["Resultado"]]),
        })
    return out


# ---------------------------------------------------------------- nota

def peso_tempo(d):
    """Ocorrências recentes pesam mais: 1,0 no último ano, 0,5 no ano anterior."""
    return 1.0 if (TODAY - d).days <= 365 else 0.5


def mes(d):
    return ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][d.month - 1] + f"/{d.year}"


def avaliar(amostras, fisc):
    comp, alertas, hist = {}, [], []
    evid = 0
    interd = None

    # Qualidade (PMQC + amostras reprovadas na fiscalização)
    reprov = [a for a in amostras if not a["ok"]]
    reprov_f = [f for f in fisc if f["cat"] == "qualidade"]
    n_q = len(amostras) + len({f["doc"] for f in reprov_f})
    if n_q:
        pen = sum(3.5 * peso_tempo(a["data"]) for a in reprov)
        pen += sum(3.5 * peso_tempo(f["data"]) for f in {f["doc"]: f for f in reprov_f}.values())
        comp["q"] = max(0.0, 10 - pen)
        evid += n_q
    for a in sorted(reprov, key=lambda a: a["data"], reverse=True)[:2]:
        alertas.append(f"Amostra de {a['prod']} fora do padrão no teste da ANP ({mes(a['data'])})")
    recentes = [f for f in reprov_f if (TODAY - f["data"]).days <= 365]
    if recentes and not reprov:
        ult = max(f["data"] for f in recentes)
        alertas.append(f"Combustível reprovado em fiscalização da ANP ({mes(ult)})")

    # Fiscalização por documento
    docs = defaultdict(list)
    for f in fisc:
        docs[f["doc"]].append(f)
    if docs:
        pen = 0.0
        PEN = {"interdicao": 3.0, "qualidade": 2.0, "bomba": 1.5, "infracao": 1.5, "painel": 0.8, "leve": 0.4}
        for itens in docs.values():
            d = itens[0]["data"]
            cats = {i["cat"] for i in itens} - {"ok", "desinterdicao"}
            pen += max([PEN[c] for c in cats], default=0) * peso_tempo(d)
            hist.append({"d": d.isoformat(), "t": itens[0]["proc"],
                         "r": "; ".join(sorted({str(i["res"]) for i in itens}))[:160]})
        comp["f"] = max(0.0, 10 - pen)
        evid += len(docs)

    # Bombas (aferição) — só quando o posto foi fiscalizado
    if docs:
        bomba = [f for f in fisc if f["cat"] == "bomba"]
        comp["b"] = max(0.0, 10 - sum(3.0 * peso_tempo(f["data"]) for f in {f["doc"]: f for f in bomba}.values()))
        if bomba and (TODAY - max(f["data"] for f in bomba)).days <= 365:
            ult = max(f["data"] for f in bomba)
            alertas.append(f"Problema em bomba medidora apontado pela ANP ({mes(ult)})")

    # Interdição sem desinterdição posterior, nos últimos 12 meses
    ints = [f["data"] for f in fisc if f["cat"] == "interdicao"]
    des = [f["data"] for f in fisc if f["cat"] == "desinterdicao"]
    if ints:
        ult = max(ints)
        if (TODAY - ult).days <= 365 and not any(x >= ult for x in des):
            interd = ult.isoformat()
            alertas.insert(0, f"Interdição registrada pela ANP em {ult.strftime('%d/%m/%Y')}")

    if not comp:
        return None, comp, alertas, hist, interd, evid
    tot = sum(PESOS[k] for k in comp)
    bruta = sum(comp[k] * PESOS[k] for k in comp) / tot
    # Pouca informação puxa a nota para o meio (7,0); muita informação mantém a nota real
    conf = evid / (evid + 2)
    nota = 7.0 + (bruta - 7.0) * conf
    if interd:
        nota = min(nota, 4.9)
    return round(nota, 1), {k: round(v, 1) for k, v in comp.items()}, alertas, hist, interd, evid


# ---------------------------------------------------------------- saída

def main(pasta, saida, geocache_path=None):
    os.makedirs(os.path.join(saida, "t"), exist_ok=True)
    print("lendo cadastro…");      cad = ler_cadastro(pasta)
    print("lendo preços…");        precos, info_p = ler_precos(pasta)
    print("lendo PMQC…");          pos_pmqc, amostras = ler_pmqc(pasta)
    print("lendo fiscalização…");  fisc = ler_fisc(pasta)
    geo = {}
    if geocache_path and os.path.exists(geocache_path):
        geo = json.load(open(geocache_path))

    universo = set(cad) | set(precos) | set(pos_pmqc)
    tiles = defaultdict(list)
    pend, sem_pos = [], 0
    stats = defaultdict(int)
    for c in universo:
        base = cad.get(c) or info_p.get(c)
        if not base:
            a = (amostras.get(c) or [None])[0]
            if not a:
                continue
            base = {"nome": titulo(a["nome"]), "end": "", "bairro": "", "cidade": "", "uf": "", "cep": "",
                    "band": bandeira(a["band"])}
        if c in pos_pmqc:
            lat, lng = pos_pmqc[c]; prec = "anp"
        elif c in geo and geo[c].get("lat"):
            lat, lng = geo[c]["lat"], geo[c]["lng"]; prec = geo[c]["precisao"]
        else:
            sem_pos += 1
            if c not in geo:
                m = re.match(r"(.*?),\s*(\S+)$", base["end"])
                pend.append({"cnpj": c, "rua": m.group(1) if m else base["end"], "numero": m.group(2) if m else "",
                             "cidade": base["cidade"], "uf": base["uf"], "cep": base["cep"], "tem_preco": c in precos})
            continue
        nota, comp, alertas, hist, interd, evid = avaliar(amostras.get(c, []), fisc.get(c, []))
        p = {k: v[0] for k, v in precos.get(c, {}).items()}
        pd = max((v[1] for v in precos.get(c, {}).values()), default=None)
        st = {
            "id": c, "n": base["nome"], "b": base["band"],
            "e": ", ".join(x for x in [base["end"], base["bairro"]] if x),
            "c": base["cidade"], "uf": base["uf"],
            "lat": lat, "lng": lng, "gp": prec,
            "p": p, "pd": pd,
            "nota": nota, "comp": comp, "ev": evid,
            "al": alertas, "fh": sorted(hist, key=lambda h: h["d"], reverse=True)[:8],
            "int": interd,
            "rod": bool(re.search(r"\b(ROD|RODOVIA|BR[- ]?\d|SP[- ]?\d|KM)\b", (base["end"] or "").upper())),
        }
        st = {k: v for k, v in st.items() if v not in (None, {}, [], "", False)}
        tiles[(math.floor(lat), math.floor(lng))].append(st)
        stats["postos"] += 1
        stats["com_preco"] += bool(p)
        stats["com_nota"] += nota is not None
        stats["interditados"] += bool(interd)

    idx = []
    for (la, ln), arr in tiles.items():
        name = f"{la}_{ln}.json"
        with open(os.path.join(saida, "t", name), "w") as f:
            json.dump(arr, f, ensure_ascii=False, separators=(",", ":"))
        idx.append({"f": name, "lat": la, "lng": ln, "n": len(arr)})
    pend.sort(key=lambda x: (not x["tem_preco"], x["uf"] != "SP", x["cidade"]))
    with open(os.path.join(saida, "pending.json"), "w") as f:
        json.dump(pend, f, ensure_ascii=False)
    meta = {"gerado": TODAY.isoformat(), "tiles": sorted(idx, key=lambda t: (t["lat"], t["lng"])),
            "stats": dict(stats, sem_localizacao=sem_pos),
            "fontes": ["ANP - Levantamento de Preços de Combustíveis",
                       "ANP - Programa de Monitoramento da Qualidade dos Combustíveis (PMQC)",
                       "ANP - Ações de fiscalização do abastecimento",
                       "ANP - Cadastro de revendedores varejistas"]}
    with open(os.path.join(saida, "index.json"), "w") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(json.dumps(meta["stats"], ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
