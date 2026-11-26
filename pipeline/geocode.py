"""Geocodifica endereços de postos sem coordenada usando o Nominatim (OpenStreetMap).

Respeita a política de uso do Nominatim: no máximo 1 requisição por segundo e
User-Agent identificando o app. Guarda tudo em cache (geocache.json) para nunca
repetir a mesma consulta.

Uso: python geocode.py pendentes.json
Variáveis: GEOCODER_UA (identificação do app com um e-mail de contato), GEOCACHE.
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

UA = os.environ.get("GEOCODER_UA", "PostoCheck/0.1 (configure GEOCODER_UA com seu e-mail)")
CACHE = os.environ.get("GEOCACHE", "geocache.json")


def load_cache():
    try:
        with open(CACHE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_cache(cache):
    tmp = CACHE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False)
    os.replace(tmp, CACHE)


def query(params):
    qs = urllib.parse.urlencode({**params, "format": "jsonv2", "limit": 1, "countrycodes": "br"})
    req = urllib.request.Request(
        "https://nominatim.openstreetmap.org/search?" + qs,
        headers={"User-Agent": UA, "Accept-Language": "pt-BR"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        res = json.load(r)
    return res[0] if res else None


def clean_street(s):
    s = re.sub(r"\s+", " ", s or "").strip()
    s = re.sub(r"^(AV\.?|AVENIDA)\s", "Avenida ", s, flags=re.I)
    s = re.sub(r"^(R\.?|RUA)\s", "Rua ", s, flags=re.I)
    s = re.sub(r"^(ROD\.?|RODOVIA)\s", "Rodovia ", s, flags=re.I)
    s = re.sub(r"^(EST\.?|ESTRADA)\s", "Estrada ", s, flags=re.I)
    return s


def geocode(item):
    """Tenta do mais preciso (rua e número) ao menos preciso (CEP)."""
    rua = clean_street(item.get("rua", ""))
    num = (item.get("numero") or "").strip()
    street = f"{num} {rua}".strip() if num and num.upper() not in ("S/N", "SN", "0") else rua
    attempts = [
        ({"street": street, "city": item["cidade"], "state": item["uf"]}, "endereco"),
        ({"postalcode": item.get("cep", ""), "city": item["cidade"], "state": item["uf"]}, "cep"),
    ]
    for params, precision in attempts:
        if not street and precision == "endereco":
            continue
        if not item.get("cep") and precision == "cep":
            continue
        try:
            hit = query(params)
        except Exception:  # rede instável: espera e segue para a próxima tentativa
            time.sleep(5)
            hit = None
        time.sleep(1.1)
        if hit:
            return {"lat": round(float(hit["lat"]), 6), "lng": round(float(hit["lon"]), 6), "precisao": precision}
    return {"lat": None, "lng": None, "precisao": "nao_encontrado"}


def main(pending_file):
    cache = load_cache()
    with open(pending_file, encoding="utf-8") as f:
        items = json.load(f)
    todo = [i for i in items if i["cnpj"] not in cache]
    print(f"{len(todo)} endereços a geocodificar ({len(items) - len(todo)} já no cache)", flush=True)
    limite = time.time() + float(os.environ.get("GEOCODE_MAX_SECONDS", "inf"))
    for n, item in enumerate(todo, 1):
        if time.time() > limite:  # roda em partes (ex.: GitHub Actions tem limite de 6 h)
            print("tempo esgotado; continua na próxima execução", flush=True)
            break
        cache[item["cnpj"]] = geocode(item)
        if n % 25 == 0:
            save_cache(cache)
            print(f"{n}/{len(todo)}", flush=True)
    save_cache(cache)
    print("fim", flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
