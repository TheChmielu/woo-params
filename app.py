import json
import os
from datetime import datetime

import yaml
from flask import Flask, jsonify, render_template, request

from core.dimensions_parser import format_cm, parse_dimensions
from core.normalizer import audit_product, build_bulk_summary, get_other_attributes
from core.schema_loader import (get_schema_for_category, list_schemas,
                                load_schema, save_schema,
                                suggest_schema_for_category)
from core.woo_client import WooApiError, WooClient

app = Flask(__name__)

BASE_DIR = os.path.dirname(__file__)
CONFIG_PATH = os.path.join(BASE_DIR, 'config.yaml')
BACKUPS_DIR = os.path.join(BASE_DIR, 'backups')

os.makedirs(BACKUPS_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# Config helpers
# ---------------------------------------------------------------------------

def load_config():
    if os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH, 'r', encoding='utf-8') as f:
            return yaml.safe_load(f) or {}
    return {}


def save_config(data):
    with open(CONFIG_PATH, 'w', encoding='utf-8') as f:
        yaml.dump(data, f, allow_unicode=True, default_flow_style=False)


def get_client():
    cfg = load_config().get('woocommerce', {})
    if not all([cfg.get('url'), cfg.get('consumer_key'), cfg.get('consumer_secret')]):
        return None
    return WooClient(
        cfg['url'],
        cfg['consumer_key'],
        cfg['consumer_secret'],
        verify_ssl=cfg.get('verify_ssl', True)
    )


def require_client():
    client = get_client()
    if not client:
        raise ValueError("Brak konfiguracji WooCommerce. Skonfiguruj połączenie najpierw.")
    return client


# ---------------------------------------------------------------------------
# Backup helpers
# ---------------------------------------------------------------------------

def save_backup(product_id, product_data):
    ts = datetime.now().strftime('%Y%m%d_%H%M%S')
    path = os.path.join(BACKUPS_DIR, f"product_{product_id}_{ts}.json")
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(product_data, f, ensure_ascii=False, indent=2)
    return path


def list_backups_for_product(product_id):
    backups = []
    prefix = f"product_{product_id}_"
    for fname in sorted(os.listdir(BACKUPS_DIR), reverse=True):
        if fname.startswith(prefix) and fname.endswith('.json'):
            ts_str = fname.replace(prefix, '').replace('.json', '')
            try:
                dt = datetime.strptime(ts_str, '%Y%m%d_%H%M%S')
                display = dt.strftime('%Y-%m-%d %H:%M:%S')
            except ValueError:
                display = ts_str
            backups.append({
                'filename': fname,
                'timestamp': display,
                'path': os.path.join(BACKUPS_DIR, fname),
            })
    return backups


# ---------------------------------------------------------------------------
# Validation helpers
# ---------------------------------------------------------------------------

def validate_attributes(attributes):
    errors = []
    seen_names = set()
    for attr in attributes:
        name = attr.get('name', '').strip()
        options = attr.get('options', [])

        if not name:
            errors.append("Atrybut nie może mieć pustej nazwy")
        if len(name) > 200:
            errors.append(f"Nazwa atrybutu '{name[:30]}...' przekracza 200 znaków")
        if name.lower() in seen_names:
            errors.append(f"Duplikat atrybutu: '{name}'")
        seen_names.add(name.lower())

        non_empty = [v for v in options if v and v.strip()]
        if not non_empty:
            errors.append(f"Atrybut '{name}' ma pustą wartość — zostanie pominięty")

    return errors


# ---------------------------------------------------------------------------
# Routes — main
# ---------------------------------------------------------------------------

@app.route('/')
def index():
    return render_template('index.html')


# ---------------------------------------------------------------------------
# Routes — config
# ---------------------------------------------------------------------------

@app.route('/api/config', methods=['GET'])
def get_config():
    cfg = load_config().get('woocommerce', {})
    return jsonify({
        'configured': bool(cfg.get('url') and cfg.get('consumer_key')),
        'url': cfg.get('url', ''),
        'consumer_key_hint': (cfg.get('consumer_key', '')[:8] + '...') if cfg.get('consumer_key') else '',
        'verify_ssl': cfg.get('verify_ssl', True),
    })


@app.route('/api/config', methods=['POST'])
def post_config():
    data = request.get_json(silent=True) or {}
    url = data.get('url', '').strip().rstrip('/')
    ck = data.get('consumer_key', '').strip()
    cs = data.get('consumer_secret', '').strip()
    verify_ssl = data.get('verify_ssl', True)

    if not url or not ck or not cs:
        return jsonify({'error': 'Wypełnij wszystkie pola'}), 400

    client = WooClient(url, ck, cs, verify_ssl=verify_ssl)
    try:
        info = client.test_connection()
    except WooApiError as e:
        return jsonify({'error': str(e)}), 400

    save_config({'woocommerce': {
        'url': url,
        'consumer_key': ck,
        'consumer_secret': cs,
        'verify_ssl': verify_ssl,
    }})

    return jsonify({'success': True, 'info': info})


# ---------------------------------------------------------------------------
# Routes — categories
# ---------------------------------------------------------------------------

@app.route('/api/categories')
def get_categories():
    try:
        client = require_client()
        cats = client.get_categories()
    except (ValueError, WooApiError) as e:
        return jsonify({'error': str(e)}), 400

    schemas = list_schemas()
    result = []
    for cat in cats:
        slug, _ = get_schema_for_category(cat['id'])
        suggestion = slug or suggest_schema_for_category(cat['name'])
        result.append({
            'id': cat['id'],
            'name': cat['name'],
            'slug': cat['slug'],
            'count': cat['count'],
            'parent': cat['parent'],
            'linked_schema': slug,
            'suggested_schema': suggestion,
        })
    return jsonify({'categories': result, 'schemas': schemas})


# ---------------------------------------------------------------------------
# Routes — schema linking
# ---------------------------------------------------------------------------

@app.route('/api/schema/<slug>/link', methods=['POST'])
def link_schema(slug):
    data = request.get_json(silent=True) or {}
    category_ids = data.get('category_ids', [])
    try:
        schema = load_schema(slug)
    except FileNotFoundError as e:
        return jsonify({'error': str(e)}), 404

    schema['woo_category_ids'] = list(set(category_ids))
    save_schema(slug, schema)
    return jsonify({'success': True})


# ---------------------------------------------------------------------------
# Routes — products + audit
# ---------------------------------------------------------------------------

@app.route('/api/products')
def get_products():
    category_id = request.args.get('category_id', type=int)
    schema_slug = request.args.get('schema_slug')

    if not category_id:
        return jsonify({'error': 'Brak category_id'}), 400

    try:
        client = require_client()
        products = client.get_all_products(category_id)
    except (ValueError, WooApiError) as e:
        return jsonify({'error': str(e)}), 400

    schema = None
    taxonomy_terms = None
    if schema_slug:
        try:
            schema = load_schema(schema_slug)
        except FileNotFoundError:
            pass

    if schema:
        try:
            global_attrs = client.get_global_attributes()
            taxonomy_terms = client.get_all_attribute_terms(global_attrs)
        except WooApiError:
            taxonomy_terms = None

    result = []
    for p in products:
        issues = audit_product(p, schema, taxonomy_terms) if schema else []
        other_attrs = get_other_attributes(p, schema) if schema else []
        error_count = sum(1 for i in issues if i['status'] == 'error')
        warning_count = sum(1 for i in issues if i['status'] == 'warning')
        taxonomy_count = sum(1 for i in issues if i['status'] == 'taxonomy')
        issue_count = error_count + warning_count + taxonomy_count

        if error_count > 0:
            status = 'error'
        elif taxonomy_count > 0:
            status = 'taxonomy'
        elif warning_count > 0:
            status = 'warning'
        elif issues:
            status = 'ok'
        else:
            status = 'no_schema'

        result.append({
            'id': p['id'],
            'name': p['name'],
            'sku': p.get('sku', ''),
            'permalink': p.get('permalink', ''),
            'issues': issues,
            'other_attrs': other_attrs,
            'issue_count': issue_count,
            'error_count': error_count,
            'warning_count': warning_count,
            'taxonomy_count': taxonomy_count,
            'status': status,
        })

    return jsonify({
        'products': result,
        'total': len(result),
        'schema_slug': schema_slug,
    })


# ---------------------------------------------------------------------------
# Routes — schema CRUD
# ---------------------------------------------------------------------------

@app.route('/api/schema/<slug>', methods=['GET'])
def get_schema(slug):
    try:
        schema = load_schema(slug)
    except FileNotFoundError as e:
        return jsonify({'error': str(e)}), 404

    with open(os.path.join(BASE_DIR, 'schemas', f'{slug}.yaml'), 'r', encoding='utf-8') as f:
        raw_yaml = f.read()

    return jsonify({'schema': schema, 'yaml': raw_yaml})


@app.route('/api/schema/<slug>', methods=['POST'])
def post_schema(slug):
    data = request.get_json(silent=True) or {}
    raw_yaml = data.get('yaml', '')
    try:
        parsed = yaml.safe_load(raw_yaml)
    except yaml.YAMLError as e:
        return jsonify({'error': f'Błąd składni YAML: {e}'}), 400

    if not parsed or not isinstance(parsed.get('parameters'), dict):
        return jsonify({'error': "Schemat musi zawierać klucz 'parameters' jako słownik (mapping)"}), 400

    save_schema(slug, parsed)
    return jsonify({'success': True})


@app.route('/api/schemas')
def get_schemas():
    result = []
    for slug in list_schemas():
        try:
            schema = load_schema(slug)
            result.append({'slug': slug, 'name': schema.get('name', slug)})
        except Exception:
            pass
    return jsonify({'schemas': result})


# ---------------------------------------------------------------------------
# Routes — save (single product)
# ---------------------------------------------------------------------------

@app.route('/api/save', methods=['POST'])
def save_product():
    data = request.get_json(silent=True) or {}
    product_id = data.get('product_id')
    updates = data.get('updates', {})   # {param_name: [value, ...]}
    schema_slug = data.get('schema_slug')
    dry_run = data.get('dry_run', False)

    if not product_id:
        return jsonify({'error': 'Brak product_id'}), 400

    try:
        client = require_client()
    except ValueError as e:
        return jsonify({'error': str(e)}), 400

    # Fetch current product
    try:
        product = client.get_product(product_id)
    except WooApiError as e:
        return jsonify({'error': f'Nie można pobrać produktu: {e}'}), 400

    # Fetch global attributes for ID resolution
    try:
        global_attrs = client.get_global_attributes()
    except WooApiError:
        global_attrs = {}

    # Build payload
    schema_order = None
    strict = False
    alias_map = {}
    if schema_slug:
        try:
            schema = load_schema(schema_slug)
            schema_order = list(schema.get('parameters', {}).keys())
            strict = bool(schema.get('strict_attributes', False))
            for i, (param_name, param_def) in enumerate(schema.get('parameters', {}).items()):
                for alias in (param_def or {}).get('aliases', []):
                    alias_map[alias.strip().lower()] = i
        except Exception:
            pass
    payload = client.build_attribute_payload(
        product.get('attributes', []),
        updates,
        global_attrs,
        schema_order=schema_order,
        strict=strict,
        alias_map=alias_map,
    )

    # Validate
    warnings = validate_attributes(payload)

    if dry_run:
        return jsonify({
            'dry_run': True,
            'product_id': product_id,
            'product_name': product.get('name', ''),
            'payload': payload,
            'warnings': warnings,
        })

    # Save backup
    backup_path = save_backup(product_id, product)

    # Execute update
    try:
        updated = client.update_product_attributes(product_id, payload)
    except WooApiError as e:
        return jsonify({'error': str(e), 'backup': backup_path}), 400

    return jsonify({
        'success': True,
        'product_id': updated.get('id'),
        'product_name': updated.get('name', ''),
        'backup': backup_path,
        'warnings': warnings,
    })


# ---------------------------------------------------------------------------
# Routes — bulk save
# ---------------------------------------------------------------------------

@app.route('/api/bulk_save', methods=['POST'])
def bulk_save():
    data = request.get_json(silent=True) or {}
    products = data.get('products', [])   # [{product_id, updates}]
    schema_slug = data.get('schema_slug')
    dry_run = data.get('dry_run', False)

    if not products:
        return jsonify({'error': 'Brak produktów do zapisu'}), 400

    try:
        client = require_client()
    except ValueError as e:
        return jsonify({'error': str(e)}), 400

    schema_order = None
    strict = False
    alias_map = {}
    if schema_slug:
        try:
            schema = load_schema(schema_slug)
            schema_order = list(schema.get('parameters', {}).keys())
            strict = bool(schema.get('strict_attributes', False))
            for i, (param_name, param_def) in enumerate(schema.get('parameters', {}).items()):
                for alias in (param_def or {}).get('aliases', []):
                    alias_map[alias.strip().lower()] = i
        except Exception:
            pass

    try:
        global_attrs = client.get_global_attributes()
    except WooApiError:
        global_attrs = {}

    results = []
    for item in products:
        product_id = item.get('product_id')
        updates = item.get('updates', {})

        try:
            product = client.get_product(product_id)
            payload = client.build_attribute_payload(
                product.get('attributes', []),
                updates,
                global_attrs,
                schema_order=schema_order,
                strict=strict,
                alias_map=alias_map,
            )

            warnings = validate_attributes(payload)

            if dry_run:
                results.append({
                    'product_id': product_id,
                    'product_name': product.get('name', ''),
                    'success': True,
                    'dry_run': True,
                    'payload': payload,
                    'warnings': warnings,
                })
                continue

            save_backup(product_id, product)
            updated = client.update_product_attributes(product_id, payload)
            results.append({
                'product_id': product_id,
                'product_name': updated.get('name', ''),
                'success': True,
                'warnings': warnings,
            })
        except (WooApiError, Exception) as e:
            results.append({
                'product_id': product_id,
                'success': False,
                'error': str(e),
            })

    succeeded = sum(1 for r in results if r['success'])
    failed = len(results) - succeeded

    return jsonify({
        'results': results,
        'succeeded': succeeded,
        'failed': failed,
    })


# ---------------------------------------------------------------------------
# Routes — reorder all products in category
# ---------------------------------------------------------------------------

@app.route('/api/reorder_all', methods=['POST'])
def reorder_all():
    """Re-save all products in a category with no value changes — just fixes attribute order."""
    data = request.get_json(silent=True) or {}
    category_id = data.get('category_id')
    schema_slug = data.get('schema_slug')
    dry_run = data.get('dry_run', False)

    if not category_id or not schema_slug:
        return jsonify({'error': 'Wymagane: category_id i schema_slug'}), 400

    try:
        client = require_client()
    except ValueError as e:
        return jsonify({'error': str(e)}), 400

    try:
        schema = load_schema(schema_slug)
    except FileNotFoundError:
        return jsonify({'error': f'Nie znaleziono schematu: {schema_slug}'}), 404

    schema_order = list(schema.get('parameters', {}).keys())
    strict = bool(schema.get('strict_attributes', False))
    alias_map = {}
    for i, (param_name, param_def) in enumerate(schema.get('parameters', {}).items()):
        for alias in (param_def or {}).get('aliases', []):
            alias_map[alias.strip().lower()] = i

    try:
        products = client.get_all_products(category_id)
        global_attrs = client.get_global_attributes()
    except WooApiError as e:
        return jsonify({'error': str(e)}), 502

    results = []
    for product in products:
        product_id = product['id']
        try:
            payload = client.build_attribute_payload(
                product.get('attributes', []),
                {},
                global_attrs,
                schema_order=schema_order,
                strict=strict,
                alias_map=alias_map,
            )
            if dry_run:
                results.append({'product_id': product_id, 'product_name': product.get('name', ''), 'success': True, 'dry_run': True})
                continue
            save_backup(product_id, product)
            client.update_product_attributes(product_id, payload)
            results.append({'product_id': product_id, 'product_name': product.get('name', ''), 'success': True})
        except Exception as e:
            results.append({'product_id': product_id, 'product_name': product.get('name', ''), 'success': False, 'error': str(e)})

    succeeded = sum(1 for r in results if r['success'])
    failed = len(results) - succeeded
    return jsonify({'results': results, 'succeeded': succeeded, 'failed': failed, 'total': len(results)})


# ---------------------------------------------------------------------------
# Routes — export dimensions (for BL CSV import)
# ---------------------------------------------------------------------------

@app.route('/api/export_dimensions', methods=['POST'])
def export_dimensions():
    """
    Build a CSV of parsed dimensions for all products in a category.
    Schema must declare a parameter named "Wymiary" (or one of its aliases).
    Target unit: cm (Baselinker standard). Separator: semicolon. Encoding: UTF-8.

    Returns JSON:
      {
        csv: str,                # CSV text (with header row)
        parsed: [{sku, name, raw, length_cm, width_cm, height_cm, warning}],
        unparseable: [{sku, name, raw, reason}],
        missing: [{sku, name}],  # product has no "Wymiary" attribute at all
      }
    """
    data = request.get_json(silent=True) or {}
    category_id = data.get('category_id')
    schema_slug = data.get('schema_slug')

    if not category_id or not schema_slug:
        return jsonify({'error': 'Wymagane: category_id i schema_slug'}), 400

    try:
        client = require_client()
    except ValueError as e:
        return jsonify({'error': str(e)}), 400

    try:
        schema = load_schema(schema_slug)
    except FileNotFoundError:
        return jsonify({'error': f'Nie znaleziono schematu: {schema_slug}'}), 404

    parameters = schema.get('parameters', {}) or {}
    wymiary_def = parameters.get('Wymiary')
    if not wymiary_def:
        return jsonify({'error': "Schemat nie zawiera parametru 'Wymiary' — eksport nieaplikowalny"}), 400

    # Names to look for on each product (canonical + aliases), lowercased
    candidates = ['wymiary']
    for alias in (wymiary_def.get('aliases') or []):
        candidates.append(alias.strip().lower())

    try:
        products = client.get_all_products(category_id)
    except WooApiError as e:
        return jsonify({'error': str(e)}), 502

    parsed = []
    unparseable = []
    missing = []

    for product in products:
        sku = product.get('sku', '') or ''
        name = product.get('name', '') or ''

        attr_value = None
        for attr in product.get('attributes', []):
            if attr.get('name', '').strip().lower() in candidates:
                options = [v for v in (attr.get('options') or []) if v and str(v).strip()]
                if options:
                    attr_value = options[0]
                break

        if attr_value is None:
            missing.append({'sku': sku, 'name': name, 'product_id': product.get('id')})
            continue

        result = parse_dimensions(attr_value)
        if result['ok']:
            parsed.append({
                'sku': sku,
                'name': name,
                'product_id': product.get('id'),
                'raw': attr_value,
                'length_cm': result['length_cm'],
                'width_cm': result['width_cm'],
                'height_cm': result['height_cm'],
                'warning': result['warning'],
            })
        else:
            unparseable.append({
                'sku': sku,
                'name': name,
                'product_id': product.get('id'),
                'raw': attr_value,
                'reason': result['reason'],
            })

    # Build CSV — semicolon separator, UTF-8, Polish decimal dot (BL-compatible)
    header = 'SKU;Nazwa;Długość (cm);Szerokość (cm);Wysokość (cm)'
    lines = [header]
    for row in parsed:
        safe_name = (row['name'] or '').replace(';', ',').replace('\n', ' ').replace('\r', '')
        lines.append(
            f"{row['sku']};{safe_name};"
            f"{format_cm(row['length_cm'])};"
            f"{format_cm(row['width_cm'])};"
            f"{format_cm(row['height_cm'])}"
        )
    csv_text = '\n'.join(lines) + '\n'

    return jsonify({
        'csv': csv_text,
        'parsed': parsed,
        'unparseable': unparseable,
        'missing': missing,
        'total_products': len(products),
    })


# ---------------------------------------------------------------------------
# Routes — bulk summary (pre-save dialog)
# ---------------------------------------------------------------------------

@app.route('/api/bulk_summary', methods=['POST'])
def bulk_summary():
    data = request.get_json(silent=True) or {}
    products_data = data.get('products', [])
    summary = build_bulk_summary(products_data)
    return jsonify(summary)


# ---------------------------------------------------------------------------
# Routes — rollback
# ---------------------------------------------------------------------------

@app.route('/api/backups')
def get_backups():
    product_id = request.args.get('product_id', type=int)
    if not product_id:
        return jsonify({'error': 'Brak product_id'}), 400
    backups = list_backups_for_product(product_id)
    return jsonify({'backups': backups})


@app.route('/api/create_terms', methods=['POST'])
def create_terms():
    data = request.get_json(silent=True) or {}
    terms = data.get('terms', [])   # [{attr_name, value}]
    dry_run = data.get('dry_run', False)

    if not terms:
        return jsonify({'error': 'Brak termów do utworzenia'}), 400

    try:
        client = require_client()
    except ValueError as e:
        return jsonify({'error': str(e)}), 400

    try:
        global_attrs = client.get_global_attributes()
    except WooApiError as e:
        return jsonify({'error': f'Nie można pobrać atrybutów: {e}'}), 400

    # Fetch current terms for all affected attributes (to avoid duplicates)
    attr_ids_needed = set()
    for t in terms:
        attr_id = global_attrs.get(t['attr_name'].strip().lower(), 0)
        if attr_id > 0:
            attr_ids_needed.add(attr_id)

    existing_terms = {}  # {attr_id: set of lowercase term names}
    for attr_id in attr_ids_needed:
        try:
            resp_terms = client.get_all_attribute_terms({f'__attr_{attr_id}': attr_id})
            existing_terms[attr_id] = {v.lower() for v in resp_terms.get(f'__attr_{attr_id}', [])}
        except WooApiError:
            existing_terms[attr_id] = set()

    created = []
    skipped = []
    errors = []

    for t in terms:
        attr_name = t.get('attr_name', '').strip()
        value = t.get('value', '').strip()
        if not attr_name or not value:
            continue

        attr_id = global_attrs.get(attr_name.lower(), 0)
        if attr_id == 0:
            skipped.append({'attr_name': attr_name, 'value': value, 'reason': 'Nie jest atrybutem globalnym'})
            continue

        if value.lower() in existing_terms.get(attr_id, set()):
            skipped.append({'attr_name': attr_name, 'value': value, 'reason': 'Już istnieje'})
            continue

        if dry_run:
            created.append({'attr_name': attr_name, 'value': value, 'dry_run': True})
            continue

        try:
            client.create_attribute_term(attr_id, value)
            created.append({'attr_name': attr_name, 'value': value})
            # Update local cache to avoid creating duplicate in same request
            existing_terms.setdefault(attr_id, set()).add(value.lower())
        except WooApiError as e:
            errors.append({'attr_name': attr_name, 'value': value, 'error': str(e)})

    return jsonify({'created': created, 'skipped': skipped, 'errors': errors})


@app.route('/api/rollback', methods=['POST'])
def rollback():
    data = request.get_json(silent=True) or {}
    product_id = data.get('product_id')
    filename = data.get('filename')

    if not product_id or not filename:
        return jsonify({'error': 'Brak product_id lub filename'}), 400

    # Reject filenames with path separators (directory traversal guard)
    if os.sep in filename or '/' in filename:
        return jsonify({'error': 'Nieprawidłowa nazwa pliku'}), 400

    # Ensure backup belongs to the declared product_id
    expected_prefix = f"product_{product_id}_"
    if not filename.startswith(expected_prefix):
        return jsonify({'error': 'Backup nie należy do wskazanego produktu'}), 400

    backup_path = os.path.join(BACKUPS_DIR, filename)
    real_backup = os.path.realpath(backup_path)
    real_dir = os.path.realpath(BACKUPS_DIR)
    if os.path.commonpath([real_backup, real_dir]) != real_dir:
        return jsonify({'error': 'Nieprawidłowa ścieżka pliku'}), 400

    if not os.path.exists(backup_path):
        return jsonify({'error': 'Plik backup nie istnieje'}), 404

    with open(backup_path, 'r', encoding='utf-8') as f:
        backup_data = json.load(f)

    original_attrs = backup_data.get('attributes', [])

    try:
        client = require_client()
        updated = client.update_product_attributes(product_id, original_attrs)
    except (ValueError, WooApiError) as e:
        return jsonify({'error': str(e)}), 400

    return jsonify({
        'success': True,
        'product_id': updated.get('id'),
        'product_name': updated.get('name', ''),
        'restored_from': filename,
    })


# ---------------------------------------------------------------------------

if __name__ == '__main__':
    app.run(debug=True, port=5001)
