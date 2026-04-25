import requests
from requests.exceptions import ConnectionError, Timeout, SSLError


class WooApiError(Exception):
    pass


class WooClient:
    def __init__(self, url, consumer_key, consumer_secret, verify_ssl=True):
        self.base = url.rstrip('/') + '/wp-json/wc/v3'
        self.verify_ssl = verify_ssl
        self.session = requests.Session()
        self.session.auth = (consumer_key, consumer_secret)

    def _get(self, path, params=None):
        try:
            resp = self.session.get(
                f"{self.base}{path}",
                params=params,
                timeout=30,
                verify=self.verify_ssl
            )
            resp.raise_for_status()
            return resp
        except SSLError as e:
            raise WooApiError(f"Błąd SSL: {e}. Spróbuj włączyć opcję verify_ssl: false w config.yaml")
        except Timeout:
            raise WooApiError("Przekroczono czas oczekiwania na odpowiedź sklepu (30s)")
        except ConnectionError as e:
            raise WooApiError(f"Nie można połączyć się ze sklepem: {e}")

    def _put(self, path, json_data):
        try:
            resp = self.session.put(
                f"{self.base}{path}",
                json=json_data,
                timeout=30,
                verify=self.verify_ssl
            )
            resp.raise_for_status()
            return resp
        except SSLError as e:
            raise WooApiError(f"Błąd SSL: {e}")
        except Timeout:
            raise WooApiError("Przekroczono czas oczekiwania na odpowiedź sklepu (30s)")
        except ConnectionError as e:
            raise WooApiError(f"Błąd połączenia: {e}")

    def _post(self, path, json_data):
        try:
            resp = self.session.post(
                f"{self.base}{path}",
                json=json_data,
                timeout=30,
                verify=self.verify_ssl
            )
            resp.raise_for_status()
            return resp
        except SSLError as e:
            raise WooApiError(f"Błąd SSL: {e}")
        except Timeout:
            raise WooApiError("Przekroczono czas oczekiwania na odpowiedź sklepu (30s)")
        except ConnectionError as e:
            raise WooApiError(f"Błąd połączenia: {e}")

    def create_attribute_term(self, attr_id, name):
        """Create a new term for a global attribute. Returns created term dict."""
        resp = self._post(f'/products/attributes/{attr_id}/terms', {'name': name})
        return resp.json()

    def test_connection(self):
        resp = self._get('/system_status')
        data = resp.json()
        env = data.get('environment', {})
        return {
            'wp_version': env.get('wp_version', '?'),
            'wc_version': env.get('version', '?'),
            'site_url': env.get('site_url', '?'),
        }

    def get_categories(self):
        all_cats = []
        page = 1
        while True:
            resp = self._get('/products/categories', params={
                'per_page': 100,
                'page': page,
                'hide_empty': False
            })
            batch = resp.json()
            if not batch:
                break
            all_cats.extend(batch)
            total_pages = int(resp.headers.get('X-WP-TotalPages', 1))
            if page >= total_pages:
                break
            page += 1
        return all_cats

    def get_all_products(self, category_id):
        all_products = []
        page = 1
        while True:
            resp = self._get('/products', params={
                'category': category_id,
                'per_page': 100,
                'page': page,
                'status': 'any'
            })
            batch = resp.json()
            if not batch:
                break
            all_products.extend(batch)
            total_pages = int(resp.headers.get('X-WP-TotalPages', 1))
            if page >= total_pages:
                break
            page += 1

        # Deduplicate by ID (guard against pagination edge cases)
        seen = set()
        unique = []
        for p in all_products:
            if p['id'] not in seen:
                seen.add(p['id'])
                unique.append(p)
        return unique

    def get_product(self, product_id):
        resp = self._get(f'/products/{product_id}')
        return resp.json()

    def get_global_attributes(self):
        """Returns {name_lowercase: id} for all global WooCommerce attributes (paginated)."""
        attrs = {}
        page = 1
        while True:
            resp = self._get('/products/attributes', params={'per_page': 100, 'page': page})
            batch = resp.json()
            if not batch:
                break
            for a in batch:
                attrs[a['name'].strip().lower()] = a['id']
            if page >= int(resp.headers.get('X-WP-TotalPages', 1)):
                break
            page += 1
        return attrs

    def get_all_attribute_terms(self, global_attrs):
        """
        Returns {attr_name_lower: [term1, term2, ...]} for all global attributes.
        Fetches terms (allowed taxonomy values) for each attribute that has an ID > 0.
        global_attrs: {name_lower: id} dict from get_global_attributes()
        """
        terms = {}
        for name_lower, attr_id in global_attrs.items():
            if attr_id == 0:
                continue
            attr_terms = []
            page = 1
            while True:
                try:
                    resp = self._get(
                        f'/products/attributes/{attr_id}/terms',
                        params={'per_page': 100, 'page': page}
                    )
                    batch = resp.json()
                    if not batch:
                        break
                    attr_terms.extend(t['name'] for t in batch)
                    if page >= int(resp.headers.get('X-WP-TotalPages', 1)):
                        break
                    page += 1
                except WooApiError:
                    break
            terms[name_lower] = attr_terms
        return terms

    def update_product_attributes(self, product_id, attributes):
        resp = self._put(f'/products/{product_id}', {'attributes': attributes})
        return resp.json()

    def build_attribute_payload(self, existing_attrs, updates, global_attrs, schema_order=None, strict=False, alias_map=None):
        """
        Merge attribute updates into existing product attributes.
        - Preserves attributes NOT in the updates dict (no deletions) unless strict=True
        - strict=True: attributes not in schema_order are removed from the product
        - Resolves global vs local attribute IDs
        - Sets position based on schema_order (list of canonical param names)
        - updates: dict of {canonical_name: [value1, value2, ...]}
        - schema_order: list of canonical param names in desired display order
        """
        result = []
        existing_by_name_lower = {a['name'].strip().lower(): a for a in existing_attrs}
        updates_lower = {k.lower(): (k, v) for k, v in updates.items()}

        # Build position map from schema_order (lowercase keys)
        if schema_order:
            position_map = {name.strip().lower(): i for i, name in enumerate(schema_order)}
        else:
            position_map = {name_lower: i for i, name_lower in enumerate(updates_lower)}

        # Apply updates (or create new attributes)
        for name_lower, (canonical_name, values) in updates_lower.items():
            raw_options = values if isinstance(values, list) else [values]
            # Filter out empty/whitespace-only values — sending options:[''] to
            # WooCommerce silently clears the attribute or causes API errors.
            clean_options = [str(v).strip() for v in raw_options if v and str(v).strip()]
            if not clean_options:
                continue  # Skip attribute entirely rather than send empty options

            existing = existing_by_name_lower.get(name_lower)
            # global_attrs keys are lowercase (see get_global_attributes)
            global_id = global_attrs.get(canonical_name.strip().lower(), 0)

            # If global attr exists but product has it as local (id=0), fix it
            if global_id == 0 and existing:
                global_id = existing.get('id', 0)

            result.append({
                'id': global_id,
                'name': canonical_name,
                'position': position_map.get(name_lower, len(position_map)),
                'visible': existing.get('visible', True) if existing else True,
                'variation': existing.get('variation', False) if existing else False,
                'options': clean_options,
            })

        # Preserve existing attributes NOT being updated.
        # strict=True  → keep only schema attrs (drop non-schema ones)
        # strict=False → keep everything (schema + non-schema)
        # alias_map    → {alias_lower: canonical_position} — alias-named attrs are
        #                preserved at the canonical param's position (not dropped)
        preserved_position = len(position_map)
        for attr in existing_attrs:
            name_lower = attr['name'].strip().lower()
            if name_lower not in updates_lower:
                schema_pos = position_map.get(name_lower)
                if schema_pos is None and alias_map:
                    schema_pos = alias_map.get(name_lower)
                if schema_pos is not None:
                    # Attr is in schema (by canonical name or alias) — preserve
                    # Also resolve global ID in case the product stored it as local (id=0)
                    resolved_id = global_attrs.get(attr['name'].strip().lower(), attr.get('id', 0))
                    result.append({**attr, 'id': resolved_id, 'position': schema_pos})
                elif not strict:
                    # Non-schema attr — preserve only in non-strict mode
                    resolved_id = global_attrs.get(attr['name'].strip().lower(), attr.get('id', 0))
                    result.append({**attr, 'id': resolved_id, 'position': preserved_position})
                    preserved_position += 1
                # strict + not in schema → skip (remove from product)

        result.sort(key=lambda x: x['position'])
        return result
