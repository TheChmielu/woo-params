"""
End-to-end + edge tests for /api/export_dimensions.
Mocks WooClient so nothing hits the network.
Run:  source .venv/bin/activate && python3 test_export_dimensions.py
"""
import io
import json
import sys
from unittest.mock import MagicMock, patch

import app as app_module


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------
def make_product(pid, sku, name, attrs):
    """attrs: list of (name, options_list) or (name, options_list, False=missing)"""
    return {
        'id': pid,
        'sku': sku,
        'name': name,
        'permalink': f'https://example.com/p/{pid}',
        'attributes': [
            {'id': 0, 'name': n, 'options': o, 'visible': True, 'variation': False}
            for (n, o) in attrs
        ],
    }


# A representative spread of edge cases.
# Schema = zasilacze (has 'Wymiary' with no aliases currently).
MOCK_PRODUCTS = [
    # 1. Happy path — normalized mm → cm
    make_product(101, 'ZAS-300', 'Zasilacz 300W', [
        ('Rodzaj', ['modułowy']),
        ('Wymiary', ['220 x 50 x 24 mm']),
    ]),
    # 2. Already in cm with Polish decimal
    make_product(102, 'ZAS-150', 'Zasilacz 150W', [
        ('Wymiary', ['22 × 5 × 2,4 cm']),
    ]),
    # 3. 2D only (height missing) — should parse with warning
    make_product(103, 'ZAS-2D', 'Zasilacz bez wysokości', [
        ('Wymiary', ['120 x 40 mm']),
    ]),
    # 4. Unparseable — "średnica" text, 1 number only
    make_product(104, 'ZAS-DIA', 'Zasilacz cylindryczny', [
        ('Wymiary', ['średnica 40 mm']),
    ]),
    # 5. No unit at all → unparseable
    make_product(105, 'ZAS-NOUNIT', 'Zasilacz bez jednostki', [
        ('Wymiary', ['220 x 50 x 24']),
    ]),
    # 6. Empty attribute options → treated as missing (no non-empty values)
    make_product(106, 'ZAS-EMPTY', 'Zasilacz z pustym atrybutem', [
        ('Wymiary', ['   ']),
    ]),
    # 7. Completely missing attribute
    make_product(107, 'ZAS-NOATTR', 'Zasilacz bez atrybutu wymiarów', [
        ('Rodzaj', ['wtyczkowy']),
    ]),
    # 8. Case-insensitive attribute name match
    make_product(108, 'ZAS-CASE', 'Zasilacz uppercase', [
        ('WYMIARY', ['300 x 100 x 50 mm']),
    ]),
    # 9. Multi-value options — first is taken
    make_product(109, 'ZAS-MULTI', 'Zasilacz z dwoma wartościami', [
        ('Wymiary', ['100 x 50 x 25 mm', 'szybki strzał']),
    ]),
    # 10. Semicolon + newline in product name — must be sanitized (CSV safety)
    make_product(110, 'ZAS-SEMI', 'Nazwa; z; średnikiem\ni nową linią', [
        ('Wymiary', ['180 x 40 x 20 mm']),
    ]),
    # 11. Too many numbers → unparseable
    make_product(111, 'ZAS-TOOMANY', 'Zasilacz za dużo liczb', [
        ('Wymiary', ['100 x 50 x 25 x 10 mm']),
    ]),
    # 12. Empty SKU — still exported (SKU column blank)
    make_product(112, '', 'Zasilacz bez SKU', [
        ('Wymiary', ['50 x 25 x 10 mm']),
    ]),
    # 13. Decimal with many places — format_cm trims trailing zeros
    make_product(113, 'ZAS-DEC', 'Zasilacz dziesiętny', [
        ('Wymiary', ['220,50 x 50,00 x 24,500 mm']),
    ]),
]


# ---------------------------------------------------------------------------
# Assertion helpers
# ---------------------------------------------------------------------------
PASS, FAIL = 0, 0
def check(label, cond, detail=''):
    global PASS, FAIL
    mark = '✓' if cond else '✗'
    if cond:
        PASS += 1
        print(f'  {mark} {label}')
    else:
        FAIL += 1
        print(f'  {mark} {label}  — {detail}')


# ---------------------------------------------------------------------------
# Test runner
# ---------------------------------------------------------------------------
def run_endpoint(client, body, mock_products=MOCK_PRODUCTS):
    fake_client = MagicMock()
    fake_client.get_all_products.return_value = mock_products
    with patch.object(app_module, 'require_client', return_value=fake_client):
        return client.post('/api/export_dimensions', json=body)


def main():
    app_module.app.config['TESTING'] = True
    client = app_module.app.test_client()

    # -------- Error cases --------
    print('\n[Error cases]')
    r = client.post('/api/export_dimensions', json={})
    check('missing params → 400', r.status_code == 400, f'got {r.status_code}')

    r = client.post('/api/export_dimensions',
                    json={'category_id': 1, 'schema_slug': 'does_not_exist'})
    check('unknown schema → 404', r.status_code == 404, f'got {r.status_code}')

    # sterowniki_led has Wymiary → should NOT 400 on this schema-level check
    # But we haven't configured client, so require_client will throw ValueError.
    # Instead test with zlaczki_wago which may not have Wymiary.
    import yaml, os
    zlaczki_path = os.path.join(os.path.dirname(app_module.__file__), 'schemas', 'zlaczki_wago.yaml')
    with open(zlaczki_path) as f:
        zlaczki = yaml.safe_load(f)
    has_wymiary_in_zlaczki = 'Wymiary' in (zlaczki.get('parameters') or {})
    if not has_wymiary_in_zlaczki:
        r = run_endpoint(client, {'category_id': 1, 'schema_slug': 'zlaczki_wago'})
        check('schema without Wymiary → 400',
              r.status_code == 400 and 'Wymiary' in (r.get_json() or {}).get('error', ''),
              f'got {r.status_code}, body={r.get_data(as_text=True)}')

    # -------- Happy end-to-end --------
    print('\n[End-to-end with 13 edge products]')
    r = run_endpoint(client, {'category_id': 1, 'schema_slug': 'zasilacze'})
    check('200 OK', r.status_code == 200, f'got {r.status_code}: {r.get_data(as_text=True)[:200]}')
    data = r.get_json()

    check('total_products = 13', data['total_products'] == 13, f"got {data['total_products']}")

    parsed_skus = {p['sku'] for p in data['parsed']}
    unparseable_skus = {p['sku'] for p in data['unparseable']}
    missing_skus = {p['sku'] for p in data['missing']}

    # Happy path
    check('ZAS-300 parsed',       'ZAS-300' in parsed_skus)
    check('ZAS-150 parsed (cm)',  'ZAS-150' in parsed_skus)
    check('ZAS-2D parsed (2d)',   'ZAS-2D' in parsed_skus)
    check('ZAS-CASE parsed (UPPERCASE attr name)', 'ZAS-CASE' in parsed_skus)
    check('ZAS-MULTI parsed (first value only)',    'ZAS-MULTI' in parsed_skus)
    check('ZAS-SEMI parsed (semicolon in name)',    'ZAS-SEMI' in parsed_skus)
    check('ZAS-DEC parsed (many decimals)',         'ZAS-DEC' in parsed_skus)
    check('empty SKU product parsed', '' in parsed_skus)

    # Unparseable
    check('ZAS-DIA unparseable',     'ZAS-DIA' in unparseable_skus)
    check('ZAS-NOUNIT unparseable',  'ZAS-NOUNIT' in unparseable_skus)
    check('ZAS-TOOMANY unparseable', 'ZAS-TOOMANY' in unparseable_skus)

    # Missing (no Wymiary attribute, OR empty value → treated as missing)
    check('ZAS-NOATTR missing', 'ZAS-NOATTR' in missing_skus)
    check('ZAS-EMPTY missing (whitespace-only options)', 'ZAS-EMPTY' in missing_skus)

    # Counts
    check(f'parsed count = 8 (got {len(data["parsed"])})',     len(data['parsed']) == 8)
    check(f'unparseable count = 3 (got {len(data["unparseable"])})', len(data['unparseable']) == 3)
    check(f'missing count = 2 (got {len(data["missing"])})',   len(data['missing']) == 2)

    # Check specific parsed values
    by_sku = {p['sku']: p for p in data['parsed']}
    check('ZAS-300: 22×5×2.4 cm',
          by_sku['ZAS-300']['length_cm'] == 22
          and by_sku['ZAS-300']['width_cm'] == 5
          and by_sku['ZAS-300']['height_cm'] == 2.4,
          f"got {by_sku['ZAS-300']}")

    check('ZAS-2D: warning=2d_only and height_cm=None',
          by_sku['ZAS-2D']['warning'] == '2d_only' and by_sku['ZAS-2D']['height_cm'] is None)

    check('ZAS-MULTI: took FIRST option',
          by_sku['ZAS-MULTI']['length_cm'] == 10)

    # Reasons
    by_sku_un = {p['sku']: p for p in data['unparseable']}
    check('ZAS-DIA reason=too_few_numbers',  by_sku_un['ZAS-DIA']['reason'] == 'too_few_numbers')
    check('ZAS-NOUNIT reason=no_unit',       by_sku_un['ZAS-NOUNIT']['reason'] == 'no_unit')
    check('ZAS-TOOMANY reason=too_many_numbers', by_sku_un['ZAS-TOOMANY']['reason'] == 'too_many_numbers')

    # -------- CSV content --------
    print('\n[CSV content checks]')
    csv = data['csv']
    lines = csv.rstrip('\n').split('\n')

    check('header exact',
          lines[0] == 'SKU;Nazwa;Długość (cm);Szerokość (cm);Wysokość (cm)',
          f'got: {lines[0]!r}')

    check('row count = parsed + 1 (header)', len(lines) == 1 + len(data['parsed']), f'got {len(lines)}')

    # Semicolon in name must have been sanitized to comma; newline must be gone
    semi_row = [l for l in lines if 'Nazwa,' in l or l.startswith(';')]
    check('semicolon in name → replaced', any(',' in l and ';' in l and 'Nazwa,' in l for l in lines),
          f'rows: {lines}')
    check('no literal newlines inside rows',
          all(l.count(';') == 4 for l in lines[1:]),
          f'rows with wrong separators: {[l for l in lines[1:] if l.count(";") != 4]}')

    # 2D row must have last column empty (height blank)
    zas_2d = [l for l in lines if l.startswith('ZAS-2D;')]
    check('ZAS-2D row ends with ";" (empty height)',
          len(zas_2d) == 1 and zas_2d[0].endswith(';'),
          f'row: {zas_2d}')

    # Decimals: 22.05 vs 22,05 — format_cm uses dot
    zas_dec = next((l for l in lines if l.startswith('ZAS-DEC;')), None)
    check('ZAS-DEC uses DOT decimal and trims trailing zeros',
          zas_dec is not None and '22.05' in zas_dec and ';5;' in zas_dec and '2.45' in zas_dec,
          f'row: {zas_dec}')

    # ZAS-300 row exact
    zas_300 = next((l for l in lines if l.startswith('ZAS-300;')), None)
    check('ZAS-300 full row exact',
          zas_300 == 'ZAS-300;Zasilacz 300W;22;5;2.4',
          f'row: {zas_300!r}')

    # Empty-SKU product: row starts with ;
    empty_sku_row = [l for l in lines if l.startswith(';Zasilacz bez SKU;')]
    check('empty SKU → row starts with ;', len(empty_sku_row) == 1, f'rows: {empty_sku_row}')

    # -------- Done --------
    print(f'\n{"=" * 50}')
    print(f'PASS: {PASS}   FAIL: {FAIL}')
    print('=' * 50)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
