import re
import unicodedata


def clean_value(value):
    """Remove invisible Unicode characters that may come from copy-paste."""
    if not value:
        return value
    return ''.join(c for c in value if not unicodedata.category(c).startswith('C'))


def normalize_value(value, rules):
    """
    Apply regex rules sequentially to a single string value.
    Returns (normalized_value, was_changed: bool).
    """
    if not value:
        return value, False

    original = clean_value(value.strip())
    current = original

    for rule in rules:
        pattern = rule.get('pattern', '')
        replace = rule.get('replace', '')
        flags_str = rule.get('flags', '')
        flags = re.IGNORECASE if 'i' in flags_str else 0

        try:
            new_val = re.sub(pattern, replace, current, flags=flags)
            if new_val != current:
                current = new_val
        except re.error:
            # Invalid regex — skip this rule silently
            continue

    return current, current != original


def normalize_options(options, rules):
    """
    Apply normalization to a list of values (WooCommerce multi-value attribute).
    Returns (normalized_options, any_changed: bool).
    """
    normalized = []
    any_changed = False
    for val in options:
        n, changed = normalize_value(val, rules)
        normalized.append(n)
        if changed:
            any_changed = True
    return normalized, any_changed


def audit_product(product, schema, taxonomy_terms=None):
    """
    Audit a WooCommerce product against a schema.
    Returns list of issue dicts.

    Issue types:
      - 'ok':              value present and matches schema format
      - 'format':          value present but normalization would change it
      - 'missing':         required parameter not found on product
      - 'taxonomy_missing': normalized value not found in WooCommerce taxonomy terms

    taxonomy_terms: {attr_name_lower: [term1, term2, ...]} or None (skip taxonomy check)
    """
    issues = []
    parameters = schema.get('parameters', {})

    # Build case-insensitive attribute lookup from product
    attrs_by_name = {}
    for attr in product.get('attributes', []):
        key = attr['name'].strip().lower()
        attrs_by_name[key] = attr

    for param_name, param_def in parameters.items():
        # Try to find attribute: exact match (case-insensitive) then aliases
        attr_data = attrs_by_name.get(param_name.strip().lower())
        matched_alias = None

        if not attr_data:
            for alias in param_def.get('aliases', []):
                attr_data = attrs_by_name.get(alias.strip().lower())
                if attr_data:
                    matched_alias = alias
                    break

        options = attr_data.get('options', []) if attr_data else []
        # Filter out empty strings
        options = [v for v in options if v and v.strip()]

        # Resolve taxonomy terms for this parameter (if available).
        # Try: schema param name → actual attr name on product → aliases.
        # taxonomy_terms keys are WooCommerce global attribute names (lowercase).
        terms = None
        if taxonomy_terms is not None:
            candidates = [param_name.strip().lower()]
            if attr_data:
                candidates.append(attr_data['name'].strip().lower())
            for alias in param_def.get('aliases', []):
                candidates.append(alias.strip().lower())
            for candidate in candidates:
                found = taxonomy_terms.get(candidate)
                if found:
                    terms = found
                    break

        if not options:
            issues.append({
                'param': param_name,
                'type': 'missing',
                'current': None,
                'current_options': [],
                'suggested': None,
                'suggested_options': [],
                'status': 'error' if param_def.get('required') else 'optional',
                'attr_name_actual': None,
                'matched_alias': matched_alias,
                'hint': param_def.get('hint', ''),
                'taxonomy_options': terms,
                'multiple': bool(param_def.get('multiple')),
            })
            continue

        rules = param_def.get('normalize', [])
        normalized_options, any_changed = normalize_options(options, rules)

        # Taxonomy check: only for attributes that have terms defined in WooCommerce
        if terms:
            terms_lower = {t.lower() for t in terms}
            invalid = [v for v in normalized_options if v.lower() not in terms_lower]
            if invalid:
                issues.append({
                    'param': param_name,
                    'type': 'taxonomy_missing',
                    'current': options[0] if len(options) == 1 else None,
                    'current_options': options,
                    'suggested': normalized_options[0] if len(normalized_options) == 1 else None,
                    'suggested_options': normalized_options,
                    'status': 'taxonomy',
                    'invalid_values': invalid,
                    'attr_name_actual': attr_data['name'] if attr_data else param_name,
                    'matched_alias': matched_alias,
                    'hint': param_def.get('hint', ''),
                    'taxonomy_options': terms,
                })
                continue

        issues.append({
            'param': param_name,
            'type': 'format' if any_changed else 'ok',
            'current': options[0] if len(options) == 1 else None,
            'current_options': options,
            'suggested': normalized_options[0] if (any_changed and len(normalized_options) == 1) else None,
            'suggested_options': normalized_options if any_changed else options,
            'status': 'warning' if any_changed else 'ok',
            'attr_name_actual': attr_data['name'] if attr_data else param_name,
            'matched_alias': matched_alias,
            'hint': param_def.get('hint', ''),
            'taxonomy_options': terms,
            'multiple': bool(param_def.get('multiple')),
        })

    return issues


def get_other_attributes(product, schema):
    """
    Return attributes on the product that are NOT covered by the schema
    (not in parameters and not in any aliases).
    """
    parameters = schema.get('parameters', {})
    schema_names = set()
    for param_name, param_def in parameters.items():
        schema_names.add(param_name.strip().lower())
        for alias in param_def.get('aliases', []):
            schema_names.add(alias.strip().lower())

    other = []
    for attr in product.get('attributes', []):
        if attr['name'].strip().lower() not in schema_names:
            other.append({
                'name': attr['name'],
                'options': attr.get('options', []),
            })
    return other


def build_bulk_summary(products_with_issues):
    """
    Given a list of (product, issues) tuples, build a summary dict for the
    bulk save confirmation dialog.
    """
    total_products = 0
    total_changes = 0
    per_param = {}

    for product_data in products_with_issues:
        issues = product_data.get('issues', [])
        product_changes = [i for i in issues if i['type'] in ('format', 'missing')]
        if product_changes:
            total_products += 1
            total_changes += len(product_changes)
            for issue in product_changes:
                p = issue['param']
                per_param[p] = per_param.get(p, 0) + 1

    top_params = sorted(per_param.items(), key=lambda x: x[1], reverse=True)[:5]

    return {
        'total_products': total_products,
        'total_changes': total_changes,
        'top_params': [{'param': p, 'count': c} for p, c in top_params],
    }
