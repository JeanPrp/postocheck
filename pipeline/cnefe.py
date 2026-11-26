"""Localiza postos no mapa usando o CNEFE do IBGE (Censo 2022).

Também corrige os postos que o Nominatim só achou pelo meio da rua.
O CNEFE traz a coordenada de praticamente todos os endereços do Brasil. Este script
cruza o endereço de cada posto do cadastro da ANP (rua + número, ou CEP) com o CNEFE
do município e grava o resultado no geocache.json, no mesmo formato do geocode.py.
Não tem limite de 1 por segundo: um estado inteiro sai em minutos.

Uso:  python cnefe.py <pasta_dados_anp> <geocache.json> [UF ...]      (padrão: SP)
      Variável CNEFE_CACHE: pasta para guardar os zips baixados (opcional).
"""
import csv, io, json, os, re, statistics, sys, time, unicodedata, urllib.parse, urllib.request, zipfile
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_data import ler_cadastro, ler_pmqc  # noqa: E402

BASE = ("https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/"
        "Censo_Demografico_2022/Arquivos_CNEFE/CSV/Municipio/")
UF_COD = {"RO": 11, "AC": 12, "AM": 13, "RR": 14, "PA": 15, "AP": 16, "TO": 17, "MA": 21, "PI": 22,
          "CE": 23, "RN": 24, "PB": 25, "PE": 26, "AL": 27, "SE": 28, "BA": 29, "MG": 31, "ES": 32,
          "RJ": 33, "SP": 35, "PR": 41, "SC": 42, "RS": 43, "MS": 50, "MT": 51, "GO": 52, "DF": 53}
TIPOS = {"RUA", "R", "AVENIDA", "AV", "AVE", "ESTRADA", "EST", "ESTR", "RODOVIA", "ROD", "ALAMEDA", "AL",
         "PRACA", "PCA", "PC", "TRAVESSA", "TV", "TRAV", "VIA", "LARGO", "LGO", "VIELA", "VL", "MARGINAL",
         "VIADUTO", "PARQUE", "TREVO", "ACESSO", "CONTORNO", "VICINAL"}
STOP = {"DE", "DA", "DO", "DAS", "DOS", "E", "D"}
# nomes que mudaram ou são escritos diferente no IBGE
ALIAS = {"EMBUDASARTES": "EMBU", "MOGIMIRIM": "MOJIMIRIM", "SANTABARBARADOESTE": "SANTABARBARADOESTE"}
UA = {"User-Agent": "PostoCheck/1.0 (dados abertos)"}


def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().upper()
    return re.sub(r"[^A-Z0-9 ]+", " ", s).split()


def chave_rua(tokens):
    t = list(tokens)
    while t and t[0] in TIPOS:
        t = t[1:]
    return [x for x in t if x not in STOP]


def chave_mun(nome):
    return "".join(norm(nome))


def numero(s):
    m = re.search(r"\d+", re.sub(r"(?<=\d)\.(?=\d{3})", "", s or ""))
    return int(m.group()) if m else None


def get(url, tentativas=3):
    for i in range(tentativas):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            if i == tentativas - 1:
                raise
            print("  tentando de novo:", e)
            time.sleep(5 * (i + 1))


def arquivos_uf(uf):
    pasta = f"{UF_COD[uf]}_{uf}/"
    html = get(BASE + pasta).decode("latin1")
    out = {}
    for f in set(re.findall(r'href="(\d{7}_[^"]+\.zip)"', html)):
        out[chave_mun(urllib.parse.unquote(f[8:-4]).replace("_", " "))] = BASE + pasta + f
    return out


def baixar(url):
    cache = os.environ.get("CNEFE_CACHE")
    if cache:
        os.makedirs(cache, exist_ok=True)
        p = os.path.join(cache, urllib.parse.unquote(url.rsplit("/", 1)[1]))
        if not os.path.exists(p):
            open(p, "wb").write(get(url))
        return open(p, "rb").read()
    return get(url)


def localizar_municipio(url, postos):
    """postos: lista de dicts com cnpj, rua (tokens), num, cep. Devolve {cnpj: geo}."""
    ruas_quero = defaultdict(list)    # chave da rua -> postos
    ceps_quero = defaultdict(list)
    for p in postos:
        k = chave_rua(p["rua"])
        for i in range(len(k)):       # aceita título antes do nome (CAPITAO JOSE... -> JOSE...)
            suf = " ".join(k[i:])
            if len(k[i:]) >= 2 or (len(k[i:]) == 1 and len(k[i]) >= 4):
                ruas_quero[suf].append(p)
        if p["cep"] and not p["cep"].endswith("000"):
            ceps_quero[p["cep"]].append(p)

    por_rua = defaultdict(list)       # suf -> [(num, lat, lng)]
    por_cep = defaultdict(list)
    z = zipfile.ZipFile(io.BytesIO(baixar(url)))
    nome = [n for n in z.namelist() if n.lower().endswith(".csv")][0]
    with z.open(nome) as fh:
        for r in csv.DictReader(io.TextIOWrapper(fh, encoding="utf-8-sig", errors="replace"), delimiter=";"):
            try:
                if int(r["NV_GEO_COORD"] or 9) > 3:
                    continue
                lat, lng = float(r["LATITUDE"]), float(r["LONGITUDE"])
            except ValueError:
                continue
            n = numero(r["NUM_ENDERECO"])
            k = " ".join(chave_rua(norm(r["NOM_SEGLOGR"])))
            if k in ruas_quero:
                por_rua[k].append((n, lat, lng, r["CEP"]))
            # o nome completo com título também vale (ex.: "DOUTOR ...")
            kt = " ".join(chave_rua(norm(r["NOM_TITULO_SEGLOGR"] + " " + r["NOM_SEGLOGR"])))
            if kt != k and kt in ruas_quero:
                por_rua[kt].append((n, lat, lng, r["CEP"]))
            if r["CEP"] in ceps_quero:
                por_cep[r["CEP"]].append((n, lat, lng, r["CEP"]))

    def espalhado(sel):
        la, ln = [x[1] for x in sel], [x[2] for x in sel]
        return (max(la) - min(la)) > 0.005 or (max(ln) - min(ln)) > 0.005

    def melhor(pts, num, fraco=False, cep=""):
        if not pts:
            return None
        # mesma rua em bairros diferentes: fica com o trecho do CEP do posto (5 primeiros dígitos)
        exato = bool(cep) and not cep.endswith("000") and any(x[3] == cep for x in pts)
        if cep and not cep.endswith("000"):
            mesmo = [x for x in pts if x[3] == cep] or [x for x in pts if x[3][:5] == cep[:5]]
            if mesmo:
                pts = mesmo
        if fraco and not exato:
            return None
        # descarta se o número aparece em lugares muito distantes (rua homônima sem CEP para desempatar)
        if fraco:   # nome abreviado (ex.: "PRES KENNEDY"): só aceita o número quase exato
            com_n = [x for x in pts if x[0] is not None and num is not None and abs(x[0] - num) <= 10]
            if not com_n:
                return None
            d = min(abs(x[0] - num) for x in com_n)
            sel = [x for x in com_n if abs(x[0] - num) == d]
            return None if espalhado(sel) else (statistics.median(x[1] for x in sel), statistics.median(x[2] for x in sel), "endereco")
        if num is not None:
            com_n = [x for x in pts if x[0] is not None]
            if com_n:
                d = min(abs(x[0] - num) for x in com_n)
                if d <= 60:
                    sel = [x for x in com_n if abs(x[0] - num) == d]
                    if espalhado(sel):
                        return None
                    return (statistics.median(x[1] for x in sel), statistics.median(x[2] for x in sel), "endereco")
        if not exato:
            return None
        pts = [x for x in pts if x[3] == cep]
        lats, lngs = [x[1] for x in pts], [x[2] for x in pts]
        if (max(lats) - min(lats)) < 0.008 and (max(lngs) - min(lngs)) < 0.008:   # trecho curto (~800 m)
            return (statistics.median(lats), statistics.median(lngs), "rua")
        return None

    out = {}
    for p in postos:
        k = chave_rua(p["rua"])
        res = None
        for i in range(len(k)):
            suf = " ".join(k[i:])
            if suf in por_rua:
                fraco = len(k) - i == 1 and i > 0
                res = melhor(por_rua[suf], p["num"], fraco, p["cep"])
                if res:
                    break
        if res:
            out[p["cnpj"]] = {"lat": round(res[0], 6), "lng": round(res[1], 6), "precisao": res[2], "fonte": "cnefe"}
    return out


def main(pasta, geocache_path, ufs):
    geo = json.load(open(geocache_path)) if os.path.exists(geocache_path) else {}
    cad = ler_cadastro(pasta)
    pos_pmqc, _ = ler_pmqc(pasta)
    total_ok = 0
    for uf in ufs:
        faltam = defaultdict(list)
        for c, b in cad.items():
            if b["uf"] != uf or c in pos_pmqc or (geo.get(c) or {}).get("fonte") == "cnefe":
                continue
            m = re.match(r"(.*?),\s*(\S+)$", b["end"])
            faltam[chave_mun(b["cidade"])].append({
                "cnpj": c, "rua": norm(m.group(1) if m else b["end"]),
                "num": numero(m.group(2)) if m else None, "cep": b["cep"].zfill(8) if b["cep"] else ""})
        n = sum(map(len, faltam.values()))
        print(f"{uf}: {n} postos sem localização em {len(faltam)} cidades")
        arqs = arquivos_uf(uf)
        ok = 0
        for i, (mun, postos) in enumerate(sorted(faltam.items(), key=lambda x: -len(x[1])), 1):
            url = (arqs.get(mun) or arqs.get(ALIAS.get(mun, "")) or arqs.get(mun.replace("Z", "S"))
                   or arqs.get(mun.replace("S", "Z")))
            if not url:
                print("  cidade não encontrada no IBGE:", mun)
                continue
            try:
                res = localizar_municipio(url, postos)
            except Exception as e:  # noqa: BLE001
                print("  erro em", mun, e)
                continue
            geo.update(res)
            ok += len(res)
            print(f"  [{i}/{len(faltam)}] {mun}: {len(res)}/{len(postos)}", flush=True)
            if i % 20 == 0:
                json.dump(geo, open(geocache_path, "w"), ensure_ascii=False, separators=(",", ":"))
        json.dump(geo, open(geocache_path, "w"), ensure_ascii=False, separators=(",", ":"))
        print(f"{uf}: {ok} de {n} localizados pelo CNEFE")
        total_ok += ok
    return total_ok


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], [u.upper() for u in sys.argv[3:]] or ["SP"])
