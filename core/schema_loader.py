import os
import yaml

SCHEMAS_DIR = os.path.join(os.path.dirname(__file__), '..', 'schemas')


def list_schemas():
    if not os.path.isdir(SCHEMAS_DIR):
        return []
    return [
        f.replace('.yaml', '')
        for f in sorted(os.listdir(SCHEMAS_DIR))
        if f.endswith('.yaml')
    ]


def load_schema(slug):
    path = os.path.join(SCHEMAS_DIR, f"{slug}.yaml")
    if not os.path.exists(path):
        raise FileNotFoundError(f"Schemat '{slug}' nie istnieje")
    with open(path, 'r', encoding='utf-8') as f:
        return yaml.safe_load(f)


def save_schema(slug, data):
    path = os.path.join(SCHEMAS_DIR, f"{slug}.yaml")
    with open(path, 'w', encoding='utf-8') as f:
        yaml.dump(data, f, allow_unicode=True, default_flow_style=False,
                  sort_keys=False)


def get_schema_for_category(category_id):
    """
    Find which schema (if any) is linked to the given WooCommerce category ID.
    Returns (slug, schema) or (None, None).
    """
    for slug in list_schemas():
        schema = load_schema(slug)
        if category_id in schema.get('woo_category_ids', []):
            return slug, schema
    return None, None


def suggest_schema_for_category(category_name):
    """
    Suggest a schema based on keyword matching with category name.
    Returns slug or None.
    """
    name_lower = category_name.lower()
    best = None
    best_score = 0
    for slug in list_schemas():
        schema = load_schema(slug)
        schema_name = schema.get('name', '').lower()
        # Count matching words
        keywords = [w for w in schema_name.split() if len(w) > 3]
        score = sum(1 for kw in keywords if kw in name_lower)
        if score > best_score:
            best_score = score
            best = slug
    return best if best_score > 0 else None
