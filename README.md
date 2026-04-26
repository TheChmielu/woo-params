# WooParams

> Lokalne narzędzie webowe do **bulk-edycji atrybutów produktów WooCommerce**. Pokazuje całą kategorię jako arkusz kalkulacyjny, narzuca standard atrybutów ze schematów YAML i jednym kliknięciem zapisuje zmiany przez WooCommerce REST API. Dla sklepów z setkami / tysiącami produktów, gdzie atrybuty pisane przez różne osoby zamieniły się w bałagan typu `12V` / `12 V` / `12 Volt`.

![Python](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-3.0-000000?logo=flask&logoColor=white)
![WooCommerce](https://img.shields.io/badge/WooCommerce-REST%20API-96588A?logo=woocommerce&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

🇬🇧 [English version](README.en.md)

---

![WooParams](docs/screenshots/woo-params.png)

## Problem

Sklep WooCommerce z setkami produktów. Atrybuty wpisywane przez różnych ludzi w różnym czasie:

```
"12V"  /  "12 V"  /  "12 Volt"  /  "12v"  /  "12 wolt"
```

WooCommerce traktuje każdą z tych wartości jako osobną. Filtry na stronie się sypią, klient szukający `12 V` nie znajduje produktu opisanego jako `12v`, porównywarki cenowe wariują na feedzie. Ręczne poprawianie 2000 produktów = tygodnie klikania w admin panelu.

## Rozwiązanie

Lokalna aplikacja Flask, która łączy się ze sklepem przez WooCommerce REST API i pokazuje całą kategorię jako spreadsheet (wiersze = produkty, kolumny = atrybuty). Wartości wybierasz z dropdownów (tylko te, które już istnieją w taksonomii Woo), więc literówki są niemożliwe. Schematy YAML definiują "jak ma wyglądać kategoria" — narzucasz je jednym kliknięciem na wszystkie produkty.

---

## Dla kogo

Sklepy WooCommerce z dużym katalogiem produktów (>100), gdzie spójność atrybutów ma znaczenie dla:
- działania filtrów na stronie sklepu
- jakości feedu produktowego do porównywarek (Ceneo, Skąpiec, Google Shopping)
- importu / synchronizacji z systemami zewnętrznymi (BaseLinker, ERP)

## Co daje

- **Widok spreadsheet całej kategorii** — wiersze produktów × kolumny atrybutów, edycja inline jak w Excelu
- **Drag-to-fill** — wpisz wartość w jednej komórce, przeciągnij w dół, kopiuje na zaznaczone produkty
- **Schematy kategorii (YAML)** — definiujesz raz "kategoria taśm LED ma atrybuty: napięcie, moc/m, IP, barwa, CRI, długość roli", potem narzucasz na wszystkie produkty kategorii
- **Tylko wartości z taksonomii Woo** — dropdown'y pokazują wyłącznie istniejące termy, brak ryzyka tworzenia duplikatów typu `12V` vs `12 V`
- **Backup przed każdym zapisem** — JSON snapshot każdego produktu przed edycją, do `backups/` (rollback gdyby coś poszło nie tak)
- **Eksport wymiarów do CSV pod BaseLinker** — wymiary z atrybutów Woo → format CSV gotowy do importu w BaseLinker
- **Wyszukiwanie po nazwie / SKU**, badge z liczbą nowych produktów na kafelkach kategorii
- **Lokalnie, bez chmury** — twoje API keys i dane produktów nigdy nie opuszczają komputera

---

## Stack

| Warstwa | Technologia |
|---------|-------------|
| Backend | Python 3.10+, Flask 3 |
| WooCommerce API | `requests` z REST API v3 |
| Konfiguracja | YAML (PyYAML) |
| Frontend | Vanilla JS + CSS (zero zależności frontend) |
| Templating | Jinja2 |

## Architektura

```
woo-params-tool/
├── app.py                    # Flask app, routes, logika UI
├── core/
│   ├── woo_client.py         # WooCommerce REST API client
│   ├── normalizer.py         # ujednolicanie wartości atrybutów
│   ├── schema_loader.py      # ładowanie / parsowanie YAML
│   └── dimensions_parser.py  # eksport wymiarów do CSV
├── schemas/                  # YAML schematy kategorii
│   ├── tasmy_led.yaml
│   ├── zasilacze.yaml
│   ├── profile_led.yaml
│   └── ... (10 kategorii)
├── templates/index.html      # UI (Jinja2)
├── static/
│   ├── app.js                # logika spreadsheet
│   └── style.css             # styl
└── config.yaml               # API keys (gitignored!)
```

**Wzorzec danych:**
1. Użytkownik wybiera kategorię → app.py wywołuje WooCommerce API → pobiera produkty + ich atrybuty
2. Schemat YAML kategorii określa kolumny i typy pól (multi-select, dropdown, text, taksonomia Woo)
3. UI renderuje spreadsheet → użytkownik edytuje → zmiany w localStorage (auto-save)
4. "Zapisz zmiany" → dla każdego edytowanego produktu: snapshot do `backups/` + PUT do WooCommerce API

## Schematy YAML — przykład

```yaml
# schemas/tasmy_led.yaml
category: "Taśmy LED"
attributes:
  - slug: pa_napiecie
    label: "Napięcie"
    type: select
    taxonomy: true        # wartości z taksonomii Woo
    required: true

  - slug: pa_moc-m
    label: "Moc/m (W)"
    type: select
    taxonomy: true

  - slug: pa_ip
    label: "Klasa szczelności"
    type: select
    taxonomy: true
    options: ["IP20", "IP44", "IP65", "IP67", "IP68"]
```

## Autor

**Orbisnet Tomasz Chmielewski**

## Licencja

[MIT](LICENSE) © 2026 Orbisnet Tomasz Chmielewski
