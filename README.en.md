# WooParams

> Local-only web tool for **bulk-editing WooCommerce product attributes**. Shows an entire category as a spreadsheet, enforces attribute standards from YAML schemas, and saves changes through the WooCommerce REST API in one click. For shops with hundreds or thousands of products where attributes typed by different people over time turned into a mess like `12V` / `12 V` / `12 Volt`.

![Python](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-3.0-000000?logo=flask&logoColor=white)
![WooCommerce](https://img.shields.io/badge/WooCommerce-REST%20API-96588A?logo=woocommerce&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

🇵🇱 [Wersja polska](README.md)

---

![WooParams](docs/screenshots/woo-params.png)

## The problem

A WooCommerce shop with hundreds of products. Attributes typed by different people at different times:

```
"12V"  /  "12 V"  /  "12 Volt"  /  "12v"  /  "12 wolt"
```

WooCommerce treats every variant as a separate value. On-site filters fall apart, a customer searching for `12 V` doesn't find products tagged `12v`, product feeds to comparison engines go haywire. Manually fixing 2,000 products = weeks of clicking through admin.

## The solution

A local Flask app that connects to the shop via the WooCommerce REST API and shows an entire category as a spreadsheet (rows = products, columns = attributes). Values come from dropdowns populated only with terms that already exist in the Woo taxonomy, so typos are impossible. YAML schemas define what a category should look like — apply them to all products with one click.

---

## Who it's for

WooCommerce shops with large catalogs (>100 products) where attribute consistency drives:
- on-site filter behavior
- product feed quality for comparison engines (Google Shopping, Skroutz)
- import/sync with external systems (BaseLinker, ERPs)

## What it delivers

- **Whole-category spreadsheet view** — product rows × attribute columns, inline editing like in Excel
- **Drag-to-fill** — type a value in one cell, drag down, copies to all selected products
- **Category schemas (YAML)** — define once "an LED strip category has voltage, watts/m, IP, color temp, CRI, roll length", then enforce on every product
- **Only existing taxonomy values** — dropdowns surface only existing terms, no risk of creating `12V` vs `12 V` duplicates
- **Backup before every save** — JSON snapshot of each product before edit, into `backups/` (rollback if something breaks)
- **Dimension export to BaseLinker CSV** — pulls dimension attributes into a CSV format ready to import into BaseLinker
- **Search by name / SKU**, new-products badge on category tiles
- **Local-only** — your API keys and product data never leave the machine

---

## Stack

| Layer | Tech |
|-------|------|
| Backend | Python 3.10+, Flask 3 |
| WooCommerce API | `requests` against REST API v3 |
| Config | YAML (PyYAML) |
| Frontend | Vanilla JS + CSS (zero frontend deps) |
| Templating | Jinja2 |

## Architecture

```
woo-params-tool/
├── app.py                    # Flask app, routes, UI logic
├── core/
│   ├── woo_client.py         # WooCommerce REST API client
│   ├── normalizer.py         # attribute value normalization
│   ├── schema_loader.py      # YAML loading/parsing
│   └── dimensions_parser.py  # dimension export to CSV
├── schemas/                  # YAML category schemas
│   ├── tasmy_led.yaml
│   ├── zasilacze.yaml
│   ├── profile_led.yaml
│   └── ... (10 categories)
├── templates/index.html      # UI (Jinja2)
├── static/
│   ├── app.js                # spreadsheet logic
│   └── style.css             # styles
└── config.yaml               # API keys (gitignored!)
```

**Data flow:**
1. User picks a category → `app.py` calls WooCommerce API → fetches products + attributes
2. Category YAML schema defines columns and field types (multi-select, dropdown, text, Woo taxonomy)
3. UI renders the spreadsheet → user edits → changes auto-saved to localStorage
4. "Save changes" → for each edited product: snapshot to `backups/` + PUT to WooCommerce API

## YAML schema — example

```yaml
# schemas/tasmy_led.yaml
category: "LED strips"
attributes:
  - slug: pa_napiecie
    label: "Voltage"
    type: select
    taxonomy: true        # values from Woo taxonomy
    required: true

  - slug: pa_moc-m
    label: "Power/m (W)"
    type: select
    taxonomy: true

  - slug: pa_ip
    label: "IP rating"
    type: select
    taxonomy: true
    options: ["IP20", "IP44", "IP65", "IP67", "IP68"]
```

## Security

- `config.yaml` with API keys is in `.gitignore` ✅
- JSON backup of every product before PUT (rollback on error)
- WooCommerce REST API uses HTTPS + Basic Auth (`consumer_key:consumer_secret`)
- No storage outside local disk — no data goes to the cloud
- `verify_ssl: true` in production (false only for dev with self-signed certs)

## Quickstart

```bash
# 1. Clone the repo
git clone https://github.com/TheChmielu/woo-params-tool.git
cd woo-params-tool

# 2. Virtualenv + dependencies
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 3. Config
cp config.example.yaml config.yaml
# fill in shop URL, consumer_key, consumer_secret

# 4. Run
./run.sh
# or: python app.py
```

Generate WooCommerce REST API keys in **WP Admin → WooCommerce → Settings → Advanced → REST API**.

## Author

**Orbisnet Tomasz Chmielewski**

## License

[MIT](LICENSE) © 2026 Orbisnet Tomasz Chmielewski
