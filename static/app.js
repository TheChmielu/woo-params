'use strict';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  view: 'setup',
  isDryRun: true,
  categories: [],
  schemas: [],
  currentCategory: null,
  currentSchemaSlug: null,
  products: [],         // full list (audited)
  currentProduct: null,
  page: 0,
  PAGE_SIZE: 25,
  pendingEdits: {},     // {product_id: {param: value}} — spreadsheet edits
  searchQuery: '',      // active filter in products view
  newProductCounts: {}, // {catId: number} — scanned once per session
};

// ---------------------------------------------------------------------------
// Pending edits persistence (localStorage)
// ---------------------------------------------------------------------------
function editsKey(catId, slug) {
  return `wooparams_edits_${catId}_${slug || ''}`;
}
function saveEdits() {
  const { currentCategory, currentSchemaSlug, pendingEdits } = state;
  if (!currentCategory) return;
  const key = editsKey(currentCategory.id, currentSchemaSlug);
  if (Object.keys(pendingEdits).length) {
    localStorage.setItem(key, JSON.stringify(pendingEdits));
  } else {
    localStorage.removeItem(key);
  }
}
function loadEdits(catId, slug) {
  try {
    const raw = localStorage.getItem(editsKey(catId, slug));
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}
function clearEdits(catId, slug) {
  localStorage.removeItem(editsKey(catId, slug));
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------
async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// View routing
// ---------------------------------------------------------------------------
function showView(name) {
  document.querySelectorAll('section[id^="view-"]').forEach(s => s.classList.remove('active'));
  document.getElementById(`view-${name}`).classList.add('active');
  state.view = name;
  updateBreadcrumb();
}

function updateBreadcrumb() {
  const bc = document.getElementById('breadcrumb');
  const parts = [];

  parts.push({ label: 'Kategorie', view: 'categories', nav: () => navigateToCategories() });

  if (state.view === 'products' && state.currentCategory) {
    parts.push({ label: state.currentCategory.name, view: 'products', nav: null, active: true });
  }

  if (state.view === 'audit' && state.currentProduct) {
    parts.push({ label: state.currentCategory?.name || '', view: 'products', nav: () => showView('products') });
    parts.push({ label: state.currentProduct.name, view: 'audit', nav: null, active: true });
  }

  bc.innerHTML = parts.map((p, i) => {
    const isLast = i === parts.length - 1;
    const cls = isLast ? 'crumb active' : 'crumb';
    const el = `<span class="${cls}">${escHtml(p.label)}</span>`;
    const sep = isLast ? '' : '<span class="sep">›</span>';
    return el + sep;
  }).join('');

  // Wire up clicks
  bc.querySelectorAll('.crumb:not(.active)').forEach((el, i) => {
    if (parts[i]?.nav) el.addEventListener('click', parts[i].nav);
  });
}

// ---------------------------------------------------------------------------
// Utils
// ---------------------------------------------------------------------------
function escHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showAlert(containerId, type, message) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `<div class="alert alert-${type}">${escHtml(message)}</div>`;
}

function clearAlert(containerId) {
  const el = document.getElementById(containerId);
  if (el) el.innerHTML = '';
}

function setLoading(btnEl, loading, label) {
  if (loading) {
    btnEl.disabled = true;
    btnEl._origText = btnEl.innerHTML;
    btnEl.innerHTML = `<span class="spinner"></span> ${label || '...'}`;
  } else {
    btnEl.disabled = false;
    btnEl.innerHTML = btnEl._origText || label || '';
  }
}

// ---------------------------------------------------------------------------
// Dry run toggle
// ---------------------------------------------------------------------------
function initDryRunToggle() {
  const toggle = document.getElementById('prod-toggle');
  const badge = document.getElementById('mode-badge');
  const banner = document.getElementById('dry-run-banner');

  toggle.addEventListener('change', () => {
    state.isDryRun = !toggle.checked;
    if (state.isDryRun) {
      badge.textContent = 'TRYB TESTOWY';
      badge.className = 'mode-badge test';
      banner.classList.remove('hidden');
    } else {
      badge.textContent = 'TRYB PRODUKCYJNY';
      badge.className = 'mode-badge prod';
      banner.classList.add('hidden');
    }
  });
}

// ---------------------------------------------------------------------------
// Init — load config
// ---------------------------------------------------------------------------
async function init() {
  initDryRunToggle();
  bindHeaderButtons();
  bindModalButtons();

  try {
    const cfg = await apiFetch('/api/config');
    if (cfg.configured) {
      setConnected(cfg.url);
      await navigateToCategories({ replace: true });
    } else {
      history.replaceState({ view: 'setup' }, '');
      showView('setup');
    }
  } catch {
    history.replaceState({ view: 'setup' }, '');
    showView('setup');
  }
}

window.addEventListener('popstate', async (e) => {
  const s = e.state;
  if (!s || s.view === 'setup' || s.view === 'categories') {
    await navigateToCategories({ skipHistory: true });
    return;
  }
  if (s.view === 'products') {
    const cat = state.categories.find(c => c.id === s.catId);
    if (!cat) { await navigateToCategories({ skipHistory: true }); return; }
    // Same category already loaded — just switch view, preserve pendingEdits
    if (state.currentCategory?.id === s.catId && state.currentSchemaSlug === s.schemaSlug && state.products.length) {
      showView('products');
      renderProductsPage();
      return;
    }
    await navigateToProducts(cat, s.schemaSlug, { skipHistory: true });
    return;
  }
  if (s.view === 'audit') {
    const product = state.products.find(p => p.id === s.productId);
    if (product) {
      navigateToAudit(product, { skipHistory: true });
    } else {
      showView('products');
    }
  }
});

function setConnected(url) {
  const dot = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  dot.className = 'conn-dot connected';
  const host = url ? new URL(url.startsWith('http') ? url : 'https://' + url).hostname : url;
  label.textContent = host;
}

function setDisconnected() {
  document.getElementById('conn-dot').className = 'conn-dot error';
  document.getElementById('conn-label').textContent = 'Brak połączenia';
}

// ---------------------------------------------------------------------------
// Setup view
// ---------------------------------------------------------------------------
function bindSetupForm() {
  document.getElementById('btn-save-config').addEventListener('click', async () => {
    const btn = document.getElementById('btn-save-config');
    const url = document.getElementById('cfg-url').value.trim();
    const ck = document.getElementById('cfg-ck').value.trim();
    const cs = document.getElementById('cfg-cs').value.trim();
    const ssl = document.getElementById('cfg-ssl').checked;

    clearAlert('setup-alert');
    setLoading(btn, true, 'Łączenie...');

    try {
      const res = await apiFetch('/api/config', {
        method: 'POST',
        body: JSON.stringify({ url, consumer_key: ck, consumer_secret: cs, verify_ssl: ssl }),
      });
      setConnected(url);
      showAlert('setup-alert', 'success',
        `Połączono! WordPress ${res.info.wp_version}, WooCommerce ${res.info.wc_version}`);
      setTimeout(() => navigateToCategories(), 800);
    } catch (e) {
      showAlert('setup-alert', 'error', e.message);
      setDisconnected();
    } finally {
      setLoading(btn, false, 'Połącz ze sklepem');
    }
  });
}

// ---------------------------------------------------------------------------
// Header buttons
// ---------------------------------------------------------------------------
function bindHeaderButtons() {
  document.getElementById('btn-reload-categories').addEventListener('click', () => {
    navigateToCategories({ skipHistory: true });
  });
  document.getElementById('products-search').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    state.page = 0;
    renderProductsPage();
  });
  document.getElementById('btn-back-to-products').addEventListener('click', () => {
    history.back();
  });
  document.getElementById('btn-reconfigure').addEventListener('click', () => {
    document.getElementById('btn-skip-setup').style.display = '';
    showView('setup');
  });
  document.getElementById('btn-skip-setup').addEventListener('click', () => {
    document.getElementById('btn-skip-setup').style.display = 'none';
    showView('categories');
  });
}

// ---------------------------------------------------------------------------
// Categories view
// ---------------------------------------------------------------------------
async function navigateToCategories(opts = {}) {
  if (!opts.skipHistory) {
    const fn = opts.replace ? history.replaceState : history.pushState;
    fn.call(history, { view: 'categories' }, '');
  }
  showView('categories');
  document.getElementById('categories-loading').style.display = 'flex';
  document.getElementById('category-grid').innerHTML = '';

  try {
    const data = await apiFetch('/api/categories');
    state.categories = data.categories;
    state.schemas = data.schemas;
    renderCategories(data.categories, data.schemas);
    scanNewProducts(data.categories);
  } catch (e) {
    document.getElementById('category-grid').innerHTML =
      `<div class="alert alert-error">${escHtml(e.message)}</div>`;
  } finally {
    document.getElementById('categories-loading').style.display = 'none';
  }
}

async function scanNewProducts(categories) {
  // Find categories with a schema that haven't been scanned yet this session
  const toScan = categories.filter(c => c.linked_schema && !(c.id in state.newProductCounts) && c.count > 0);
  if (!toScan.length) return;

  // Promise pool — max 3 concurrent requests
  const CONCURRENCY = 3;
  let idx = 0;

  async function runOne(cat) {
    try {
      const params = new URLSearchParams({ category_id: cat.id, schema_slug: cat.linked_schema });
      const data = await apiFetch(`/api/products?${params}`);
      // "new" = product has no values for any schema parameter (never parametrized)
      const newCount = data.products.filter(p => {
        const issues = p.issues || [];
        return issues.length > 0 && issues.every(i => !i.current_options || i.current_options.length === 0);
      }).length;
      state.newProductCounts[cat.id] = newCount;
      updateCatCardBadge(cat.id, newCount);
    } catch {
      // Silently skip — don't break UI if one category fails
    }
  }

  async function worker() {
    while (idx < toScan.length) {
      const cat = toScan[idx++];
      await runOne(cat);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

function updateCatCardBadge(catId, count) {
  const card = document.querySelector(`.category-card[data-cat-id="${catId}"]`);
  if (!card) return;
  let badge = card.querySelector('.new-products-badge');
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'new-products-badge';
    card.querySelector('.category-card-meta').before(badge);
  }
  badge.textContent = count > 0 ? `+${count} nowych do sparametryzowania` : '';
  badge.style.display = count > 0 ? '' : 'none';
}

function renderCategories(categories, schemas) {
  const grid = document.getElementById('category-grid');

  // Build tree: group by parent
  const rootCats = categories.filter(c => c.parent === 0 && c.count > 0);
  const childCats = categories.filter(c => c.parent !== 0 && c.count > 0);

  if (rootCats.length === 0 && childCats.length === 0) {
    grid.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📦</div>Brak kategorii z produktami.</div>';
    return;
  }

  const schemaOptions = ['<option value="">— brak schematu —</option>',
    ...schemas.map(s => `<option value="${escHtml(s)}">${escHtml(s)}</option>`)
  ].join('');

  function catCard(cat) {
    const linked = cat.linked_schema || '';
    const suggested = cat.suggested_schema || '';
    const selected = linked || suggested;

    return `
      <div class="category-card" data-cat-id="${cat.id}">
        <div class="category-card-name">${escHtml(cat.name)}</div>
        <div class="category-card-meta">
          <span>${cat.count} produktów</span>
          <select class="schema-select" data-cat-id="${cat.id}">
            ${schemas.map(s =>
              `<option value="${escHtml(s)}" ${s === selected ? 'selected' : ''}>${escHtml(s)}</option>`
            ).join('')}
            <option value="" ${!selected ? 'selected' : ''}>— brak schematu —</option>
          </select>
        </div>
      </div>`;
  }

  grid.innerHTML = [...rootCats, ...childCats].map(catCard).join('');

  // Click on card → go to products
  grid.querySelectorAll('.category-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.tagName === 'SELECT') return; // don't navigate when changing schema
      const catId = parseInt(card.dataset.catId);
      const cat = state.categories.find(c => c.id === catId);
      const schemaSlug = card.querySelector('.schema-select').value;
      navigateToProducts(cat, schemaSlug);
    });
  });

  // Schema select change → save link (remove from old schema, add to new)
  grid.querySelectorAll('.schema-select').forEach(sel => {
    sel.addEventListener('change', async (e) => {
      e.stopPropagation();
      const catId = parseInt(sel.dataset.catId);
      const newSlug = sel.value;
      const oldSlug = state.categories.find(c => c.id === catId)?.linked_schema || '';

      try {
        const updates = [];

        // Remove catId from old schema
        if (oldSlug && oldSlug !== newSlug) {
          const oldIds = state.categories
            .filter(c => c.linked_schema === oldSlug && c.id !== catId)
            .map(c => c.id);
          updates.push(apiFetch(`/api/schema/${oldSlug}/link`, {
            method: 'POST',
            body: JSON.stringify({ category_ids: oldIds }),
          }));
        }

        // Add catId to new schema (if a schema was selected)
        if (newSlug) {
          const newIds = [...new Set([
            ...state.categories.filter(c => c.linked_schema === newSlug && c.id !== catId).map(c => c.id),
            catId,
          ])];
          updates.push(apiFetch(`/api/schema/${newSlug}/link`, {
            method: 'POST',
            body: JSON.stringify({ category_ids: newIds }),
          }));
        }

        await Promise.all(updates);

        // Update local state
        state.categories = state.categories.map(c =>
          c.id === catId ? { ...c, linked_schema: newSlug || null } : c
        );
      } catch (err) {
        console.error('Nie udało się zapisać powiązania:', err.message);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Products view
// ---------------------------------------------------------------------------
async function navigateToProducts(cat, schemaSlug, opts = {}) {
  if (!opts.skipHistory) {
    history.pushState({ view: 'products', catId: cat.id, schemaSlug }, '');
  }
  state.currentCategory = cat;
  state.currentSchemaSlug = schemaSlug;
  state.page = 0;
  state.searchQuery = '';
  state.pendingEdits = loadEdits(cat.id, schemaSlug);
  const searchEl = document.getElementById('products-search');
  if (searchEl) searchEl.value = '';
  showView('products');

  document.getElementById('products-title').textContent = cat.name;
  document.getElementById('products-subtitle').textContent = schemaSlug
    ? `Schemat: ${schemaSlug}`
    : 'Brak przypisanego schematu — audyt niedostępny';
  document.getElementById('products-loading').style.display = 'flex';
  document.getElementById('products-card').style.display = 'none';
  document.getElementById('products-stats').style.display = 'none';

  try {
    const params = new URLSearchParams({ category_id: cat.id });
    if (schemaSlug) params.append('schema_slug', schemaSlug);
    const data = await apiFetch(`/api/products?${params}`);
    state.products = data.products;
    renderProductStats(data.products);
    renderProductsPage();
    toggleExportDimsButton();
  } catch (e) {
    document.getElementById('products-tbody').innerHTML =
      `<tr><td colspan="5"><div class="alert alert-error">${escHtml(e.message)}</div></td></tr>`;
  } finally {
    document.getElementById('products-loading').style.display = 'none';
    document.getElementById('products-card').style.display = '';
  }
}

function toggleExportDimsButton() {
  const btn = document.getElementById('btn-export-dims');
  if (!btn) return;
  const hasWymiary = state.currentSchemaSlug &&
    state.products.some(p => (p.issues || []).some(i => i.param === 'Wymiary'));
  btn.style.display = hasWymiary ? '' : 'none';
}

function renderProductStats(products) {
  const stats = document.getElementById('products-stats');
  const total = products.length;
  const errors = products.filter(p => p.status === 'error').length;
  const taxonomyIssues = products.filter(p => p.status === 'taxonomy').length;
  const warnings = products.filter(p => p.status === 'warning').length;
  const ok = products.filter(p => p.status === 'ok').length;

  stats.innerHTML = `
    <div class="stat-box"><div class="stat-value">${total}</div><div class="stat-label">Produktów</div></div>
    <div class="stat-box err"><div class="stat-value">${errors}</div><div class="stat-label">Braki wymagane</div></div>
    <div class="stat-box" style="background:var(--taxonomy-bg);border-color:var(--taxonomy);"><div class="stat-value" style="color:var(--taxonomy);">${taxonomyIssues}</div><div class="stat-label">Brak w taksonomii</div></div>
    <div class="stat-box warn"><div class="stat-value">${warnings}</div><div class="stat-label">Błędy formatu</div></div>
    <div class="stat-box ok"><div class="stat-value">${ok}</div><div class="stat-label">OK</div></div>
  `;
  stats.style.display = 'flex';
}

function getFilteredProducts() {
  const { products, searchQuery } = state;
  const q = searchQuery.trim().toLowerCase();
  return q
    ? products.filter(p =>
        p.name?.toLowerCase().includes(q) ||
        p.sku?.toLowerCase().includes(q)
      )
    : products;
}

function renderProductsPage() {
  const { page, PAGE_SIZE, currentSchemaSlug, searchQuery } = state;
  const filtered = getFilteredProducts();
  const slice = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const tbody = document.getElementById('products-tbody');
  const thead = document.querySelector('#products-table thead');
  const colCount = currentSchemaSlug ? 2 : 5;

  if (state.products.length === 0) {
    thead.innerHTML = '<tr><th>Produkt</th><th>SKU</th><th>Status</th><th>Problemy</th><th>Akcje</th></tr>';
    tbody.innerHTML = `<tr><td colspan="${colCount}"><div class="empty-state">Brak produktów w tej kategorii.</div></td></tr>`;
    document.getElementById('products-pagination').innerHTML = '';
    return;
  }

  if (filtered.length === 0) {
    thead.innerHTML = '<tr><th>Produkt</th><th>SKU</th><th>Status</th><th>Problemy</th><th>Akcje</th></tr>';
    tbody.innerHTML = `<tr><td colspan="${colCount}"><div class="empty-state">Brak wyników dla „${escHtml(searchQuery)}".</div></td></tr>`;
    document.getElementById('products-pagination').innerHTML = '';
    return;
  }

  // --- SPREADSHEET MODE (schema active) ---
  if (currentSchemaSlug) {
    const firstWithIssues = state.products.find(p => p.issues?.length > 0);
    if (!firstWithIssues) { renderSimpleProductsPage(slice, thead, tbody); return; }

    const schemaParams = firstWithIssues.issues.map(i => ({ param: i.param, hint: i.hint, multiple: i.multiple }));

    // Collect taxonomy options and multiple flags across all products
    const taxonomyOptions = {};
    const multipleParams = new Set();
    for (const product of state.products) {
      for (const issue of (product.issues || [])) {
        if (issue.taxonomy_options?.length > 0 && !taxonomyOptions[issue.param]) {
          taxonomyOptions[issue.param] = issue.taxonomy_options;
        }
        if (issue.multiple) multipleParams.add(issue.param);
      }
    }

    // Dynamic header
    document.getElementById('products-table').classList.add('spreadsheet');
    const colWidths = { 'Typ obsługiwanych LED': '80px', 'Wymiary': '160px' };
    const paramHeaders = schemaParams.map(({ param }) => {
      const w = colWidths[param] || '100px';
      return `<th style="min-width:${w};font-size:11px;line-height:1.3;">${escHtml(param)}</th>`;
    }).join('');
    thead.innerHTML = `<tr><th style="min-width:180px;">Produkt</th>${paramHeaders}<th></th></tr>`;

    // Rows
    tbody.innerHTML = slice.map((p, rowIdx) => {
      const issueByParam = {};
      for (const issue of (p.issues || [])) issueByParam[issue.param] = issue;

      const cells = schemaParams.map(({ param, hint }) => {
        const issue = issueByParam[param];
        const terms = taxonomyOptions[param];
        const isMultiple = multipleParams.has(param);
        const pendingVal = state.pendingEdits[p.id]?.[param];
        const currentVals = pendingVal !== undefined
          ? (Array.isArray(pendingVal) ? pendingVal : [pendingVal])
          : (issue?.current_options || []);
        const isMissing = !issue?.current_options?.length && pendingVal === undefined;
        const borderStyle = isMissing ? 'border-color:var(--error);' : '';

        let input;
        if (terms?.length > 0 && isMultiple) {
          const label = currentVals.length > 0 ? currentVals.join(', ') : '— wybierz —';
          const checkboxes = terms.map(t =>
            `<label><input type="checkbox" class="ss-multi-cb" data-pid="${p.id}" data-param="${escHtml(param)}" value="${escHtml(t)}" ${currentVals.includes(t) ? 'checked' : ''}> ${escHtml(t)}</label>`
          ).join('');
          input = `<div class="multi-check-wrap">
            <button type="button" class="inline-input multi-check-trigger" data-pid="${p.id}" data-param="${escHtml(param)}" style="${borderStyle}">${escHtml(label)}</button>
            <div class="multi-check-dropdown">${checkboxes}</div>
          </div>`;
        } else if (terms?.length > 0) {
          const currentVal = currentVals[0] || '';
          const listId = `dl-ss-${p.id}-${escHtml(param).replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '')}`;
          const opts = terms.map(t => `<option value="${escHtml(t)}">`).join('');
          input = `<input class="inline-input ss-cell" type="text" data-pid="${p.id}" data-param="${escHtml(param)}"
            value="${escHtml(currentVal)}" placeholder="— wybierz lub wpisz —"
            list="${listId}" autocomplete="off"
            style="${borderStyle}width:100%;box-sizing:border-box;">
          <datalist id="${listId}">${opts}</datalist>`;
        } else {
          const currentVal = currentVals[0] || '';
          input = `<input class="inline-input ss-cell" type="text" data-pid="${p.id}" data-param="${escHtml(param)}"
            value="${escHtml(currentVal)}" placeholder="${escHtml(hint || '—')}"
            style="${borderStyle}width:100%;box-sizing:border-box;">`;
        }
        return `<td class="ss-data-cell" data-param="${escHtml(param)}" data-row-index="${rowIdx}">${input}<div class="fill-handle" title="Przeciągnij aby skopiować"></div></td>`;
      }).join('');

      return `<tr data-row-index="${rowIdx}">
        <td class="product-name-cell">
          ${escHtml(p.name)}
          ${p.sku ? `<div class="product-sku">SKU: ${escHtml(p.sku)}</div>` : ''}
        </td>
        ${cells}
        <td><button class="btn btn-ghost btn-sm" data-product-id="${p.id}">Audytuj</button></td>
      </tr>`;
    }).join('');

    // Wire single-value cell changes → pendingEdits
    tbody.querySelectorAll('.ss-cell').forEach(el => {
      const handler = () => {
        const pid = parseInt(el.dataset.pid);
        const param = el.dataset.param;
        const val = el.value.trim();
        if (!state.pendingEdits[pid]) state.pendingEdits[pid] = {};
        if (val) {
          state.pendingEdits[pid][param] = val;
          el.style.borderColor = 'var(--success)';
        } else {
          delete state.pendingEdits[pid][param];
          if (!Object.keys(state.pendingEdits[pid]).length) delete state.pendingEdits[pid];
          el.style.borderColor = 'var(--error)';
        }
        saveEdits();
        updateSaveButton();
      };
      el.addEventListener('change', handler);
      el.addEventListener('input', handler);
    });

    // Wire multi-checkbox dropdowns → pendingEdits
    tbody.querySelectorAll('.multi-check-trigger').forEach(trigger => {
      const wrap = trigger.closest('.multi-check-wrap');
      const dropdown = wrap.querySelector('.multi-check-dropdown');

      dropdown.addEventListener('click', (e) => e.stopPropagation());

      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = dropdown.classList.contains('open');
        document.querySelectorAll('.multi-check-dropdown.open').forEach(d => d.classList.remove('open'));
        if (!isOpen) {
          // Move to body to escape table/overflow-x context which breaks position:fixed coords
          document.body.appendChild(dropdown);
          const rect = trigger.getBoundingClientRect();
          const dropdownHeight = 264; // max-height 260 + border
          const spaceBelow = window.innerHeight - rect.bottom;
          if (spaceBelow < dropdownHeight && rect.top > spaceBelow) {
            dropdown.style.top = 'auto';
            dropdown.style.bottom = (window.innerHeight - rect.top + 4) + 'px';
          } else {
            dropdown.style.top = (rect.bottom + 4) + 'px';
            dropdown.style.bottom = 'auto';
          }
          dropdown.style.left = rect.left + 'px';
          dropdown.style.width = Math.max(rect.width, 180) + 'px';
          dropdown.classList.add('open');
        }
      });

      dropdown.querySelectorAll('.ss-multi-cb').forEach(cb => {
        cb.addEventListener('change', () => {
          const pid = parseInt(cb.dataset.pid);
          const param = cb.dataset.param;
          const checked = Array.from(dropdown.querySelectorAll('.ss-multi-cb:checked')).map(c => c.value);
          trigger.textContent = checked.length > 0 ? checked.join(', ') : '— wybierz —';
          if (!state.pendingEdits[pid]) state.pendingEdits[pid] = {};
          if (checked.length) {
            state.pendingEdits[pid][param] = checked;
            trigger.style.borderColor = 'var(--success)';
          } else {
            delete state.pendingEdits[pid][param];
            if (!Object.keys(state.pendingEdits[pid]).length) delete state.pendingEdits[pid];
            trigger.style.borderColor = 'var(--error)';
          }
          saveEdits();
          updateSaveButton();
        });
      });
    });

    // Fill handle — drag to copy value down (Excel-style)
    let fillDrag = { active: false };

    function getFillTd(rowIndex, param) {
      return Array.from(tbody.querySelectorAll('tr')[rowIndex]?.querySelectorAll('td.ss-data-cell') || [])
        .find(td => td.dataset.param === param) || null;
    }

    function applyFillValue(rowIndex, param, value, isMultiple) {
      const product = slice[rowIndex];
      if (!product) return;
      const pid = product.id;
      if (!state.pendingEdits[pid]) state.pendingEdits[pid] = {};
      const td = getFillTd(rowIndex, param);

      if (isMultiple) {
        if (value.length) {
          state.pendingEdits[pid][param] = [...value];
        } else {
          delete state.pendingEdits[pid][param];
        }
        if (td) {
          td.querySelectorAll('.ss-multi-cb').forEach(cb => { cb.checked = value.includes(cb.value); });
          const trigger = td.querySelector('.multi-check-trigger');
          if (trigger) {
            trigger.textContent = value.length ? value.join(', ') : '— wybierz —';
            trigger.style.borderColor = value.length ? 'var(--success)' : 'var(--error)';
          }
        }
      } else {
        if (value) {
          state.pendingEdits[pid][param] = value;
        } else {
          delete state.pendingEdits[pid][param];
        }
        if (td) {
          const input = td.querySelector('.ss-cell');
          if (input) {
            input.value = value;
            input.style.borderColor = value ? 'var(--success)' : 'var(--error)';
          }
        }
      }
      if (!Object.keys(state.pendingEdits[pid]).length) delete state.pendingEdits[pid];
    }

    function updateFillHighlights() {
      tbody.querySelectorAll('td.ss-data-cell.fill-highlight').forEach(el => el.classList.remove('fill-highlight'));
      if (!fillDrag.active) return;
      const { param, startRowIndex, endRowIndex } = fillDrag;
      const from = Math.min(startRowIndex, endRowIndex);
      const to = Math.max(startRowIndex, endRowIndex);
      for (let i = from; i <= to; i++) {
        getFillTd(i, param)?.classList.add('fill-highlight');
      }
    }

    tbody.addEventListener('mousedown', e => {
      if (!e.target.classList.contains('fill-handle')) return;
      e.preventDefault();
      const td = e.target.closest('td.ss-data-cell');
      const param = td.dataset.param;
      const rowIndex = parseInt(td.dataset.rowIndex);
      const isMultiple = multipleParams.has(param);
      const product = slice[rowIndex];
      const pending = state.pendingEdits[product.id]?.[param];
      const issue = (product.issues || []).find(i => i.param === param);
      const value = pending !== undefined
        ? pending
        : isMultiple ? (issue?.current_options || []) : (issue?.current_options?.[0] || '');

      fillDrag = { active: true, param, isMultiple, startRowIndex: rowIndex, endRowIndex: rowIndex, value };
      document.body.classList.add('filling-active');
      updateFillHighlights();
    });

    const onFillMouseMove = e => {
      if (!fillDrag.active) return;
      const td = e.target.closest('td.ss-data-cell');
      if (!td || td.dataset.param !== fillDrag.param) return;
      const rowIndex = parseInt(td.dataset.rowIndex);
      if (rowIndex === fillDrag.endRowIndex) return;
      fillDrag.endRowIndex = rowIndex;
      updateFillHighlights();
    };

    const onFillMouseUp = () => {
      if (!fillDrag.active) return;
      const { param, isMultiple, startRowIndex, endRowIndex, value } = fillDrag;
      fillDrag = { active: false };
      document.body.classList.remove('filling-active');
      updateFillHighlights();

      const from = Math.min(startRowIndex, endRowIndex);
      const to = Math.max(startRowIndex, endRowIndex);
      for (let i = from; i <= to; i++) {
        if (i === startRowIndex) continue;
        applyFillValue(i, param, value, isMultiple);
      }
      saveEdits();
      updateSaveButton();
    };

    document.addEventListener('mousemove', onFillMouseMove);
    document.addEventListener('mouseup', onFillMouseUp);

    // Clean up listeners when products re-render (avoids stacking)
    const tableEl = document.getElementById('products-table');
    const prevCleanup = tableEl._fillCleanup;
    if (prevCleanup) prevCleanup();
    tableEl._fillCleanup = () => {
      document.removeEventListener('mousemove', onFillMouseMove);
      document.removeEventListener('mouseup', onFillMouseUp);
    };

    // Audit buttons
    tbody.querySelectorAll('[data-product-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const product = state.products.find(p => p.id === parseInt(btn.dataset.productId));
        if (product) navigateToAudit(product);
      });
    });

    updateSaveButton();
    renderPagination();
    return;
  }

  // --- SIMPLE MODE (no schema) ---
  renderSimpleProductsPage(slice, thead, tbody);
  renderPagination();
}

function renderSimpleProductsPage(slice, thead, tbody) {
  document.getElementById('products-table').classList.remove('spreadsheet');
  thead.innerHTML = '<tr><th>Produkt</th><th>SKU</th><th>Status</th><th>Problemy</th><th>Akcje</th></tr>';
  tbody.innerHTML = slice.map(p => {
    const statusBadge = {
      ok: '<span class="badge badge-ok">OK</span>',
      warning: '<span class="badge badge-warning">Błędy formatu</span>',
      error: '<span class="badge badge-error">Braki</span>',
      taxonomy: '<span class="badge badge-taxonomy">Brak w taksonomii</span>',
      no_schema: '<span class="badge badge-muted">Brak schematu</span>',
    }[p.status] || '';
    const issueBadgeClass = p.status === 'error' ? 'error' : p.status === 'taxonomy' ? 'taxonomy' : 'warning';
    const issues = p.issue_count > 0
      ? `<span class="badge badge-${issueBadgeClass}">${p.issue_count}</span>`
      : '—';
    return `
      <tr>
        <td class="product-name-cell">
          ${escHtml(p.name)}
          ${p.sku ? `<div class="product-sku">SKU: ${escHtml(p.sku)}</div>` : ''}
        </td>
        <td class="text-muted">${escHtml(p.sku || '—')}</td>
        <td>${statusBadge}</td>
        <td>${issues}</td>
        <td><button class="btn btn-ghost btn-sm" data-product-id="${p.id}">Audytuj</button></td>
      </tr>`;
  }).join('');
  tbody.querySelectorAll('[data-product-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const product = state.products.find(p => p.id === parseInt(btn.dataset.productId));
      if (product) navigateToAudit(product);
    });
  });
}

function updateSaveButton() {
  const btn = document.getElementById('btn-bulk-apply');
  const n = Object.keys(state.pendingEdits).length;
  btn.textContent = n > 0 ? `Zapisz zmiany (${n})` : 'Zapisz zmiany';
}


function renderPagination() {
  const { page, PAGE_SIZE } = state;
  const filtered = getFilteredProducts();
  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pg = document.getElementById('products-pagination');

  if (totalPages <= 1) { pg.innerHTML = ''; return; }

  let html = `<button class="page-btn" ${page === 0 ? 'disabled' : ''} data-page="${page - 1}">‹</button>`;
  for (let i = 0; i < totalPages; i++) {
    html += `<button class="page-btn ${i === page ? 'active' : ''}" data-page="${i}">${i + 1}</button>`;
  }
  html += `<button class="page-btn" ${page >= totalPages - 1 ? 'disabled' : ''} data-page="${page + 1}">›</button>`;

  pg.innerHTML = html;
  pg.querySelectorAll('[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.page = parseInt(btn.dataset.page);
      renderProductsPage();
    });
  });
}

// Bulk apply / save button
document.getElementById('btn-bulk-apply').addEventListener('click', () => {
  if (state.currentSchemaSlug) {
    // Spreadsheet mode — save pending edits
    const toSave = buildBatchUpdates();
    if (toSave.length === 0) {
      alert('Brak zmian do zapisania — edytuj wartości w tabeli.');
      return;
    }
    openBulkModal(null, toSave);
  } else {
    // Simple mode — apply format suggestions
    const toFix = state.products.filter(p => p.issue_count > 0);
    if (toFix.length === 0) {
      alert('Brak produktów wymagających poprawek.');
      return;
    }
    openBulkModal(toFix);
  }
});

document.getElementById('btn-reload-products').addEventListener('click', () => {
  if (state.currentCategory) {
    navigateToProducts(state.currentCategory, state.currentSchemaSlug);
  }
});

let lastExportDimsCsv = null;

document.getElementById('btn-export-dims').addEventListener('click', async () => {
  if (!state.currentCategory || !state.currentSchemaSlug) return;
  const btn = document.getElementById('btn-export-dims');
  setLoading(btn, true, 'Generuję...');
  try {
    const res = await apiFetch('/api/export_dimensions', {
      method: 'POST',
      body: JSON.stringify({
        category_id: state.currentCategory.id,
        schema_slug: state.currentSchemaSlug,
      }),
    });
    lastExportDimsCsv = res.csv;
    renderExportDimsModal(res);
    document.getElementById('modal-export-dims').classList.remove('hidden');
  } catch (e) {
    alert(`Błąd: ${e.message}`);
  } finally {
    setLoading(btn, false, 'Eksport wymiarów do BL');
  }
});

function renderExportDimsModal(res) {
  const body = document.getElementById('modal-export-dims-body');
  const { parsed, unparseable, missing, total_products } = res;

  const reasons = {
    empty: 'atrybut pusty',
    no_unit: 'brak jednostki (mm/cm/m)',
    too_few_numbers: 'mniej niż 2 liczby',
    too_many_numbers: 'więcej niż 3 liczby',
    invalid_number: 'nieprawidłowa liczba',
  };

  const parsedWith2d = parsed.filter(p => p.warning === '2d_only');

  const listItem = (p, extra = '') =>
    `<li><code>${escHtml(p.sku || '—')}</code> · ${escHtml(p.name || '')}${extra}</li>`;

  body.innerHTML = `
    <div class="alert alert-warning mb-16">
      <strong>Zanim zaimportujesz do Baselinkera:</strong> zrób kopię magazynu w BL
      (<em>Produkty → Import/Eksport → Eksport</em>). Jednostka w pliku: <strong>cm</strong>.
      Separator: <strong>średnik</strong>. Kodowanie: <strong>UTF-8</strong>.
    </div>

    <div class="stats-row" style="margin-bottom:16px;">
      <div class="stat-box"><div class="stat-value">${total_products}</div><div class="stat-label">Produktów</div></div>
      <div class="stat-box ok"><div class="stat-value">${parsed.length}</div><div class="stat-label">Do eksportu</div></div>
      <div class="stat-box warn"><div class="stat-value">${unparseable.length}</div><div class="stat-label">Nieparsowalne</div></div>
      <div class="stat-box err"><div class="stat-value">${missing.length}</div><div class="stat-label">Bez atrybutu</div></div>
    </div>

    ${parsedWith2d.length ? `
      <details style="margin-bottom:12px;">
        <summary><strong>${parsedWith2d.length}</strong> produktów z tylko 2 wymiarami (wysokość pusta) — zweryfikuj w BL po imporcie</summary>
        <ul class="report-list">${parsedWith2d.map(p => listItem(p, ` — <code>${escHtml(p.raw)}</code>`)).join('')}</ul>
      </details>
    ` : ''}

    ${unparseable.length ? `
      <details open style="margin-bottom:12px;">
        <summary><strong>${unparseable.length}</strong> nieparsowalnych — wymagają ręcznej obróbki (nie trafią do CSV)</summary>
        <ul class="report-list">${unparseable.map(p => listItem(p, ` — <code>${escHtml(p.raw)}</code> (${reasons[p.reason] || p.reason})`)).join('')}</ul>
      </details>
    ` : ''}

    ${missing.length ? `
      <details style="margin-bottom:12px;">
        <summary><strong>${missing.length}</strong> produktów bez atrybutu „Wymiary" — uzupełnij w BL ręcznie</summary>
        <ul class="report-list">${missing.map(p => listItem(p)).join('')}</ul>
      </details>
    ` : ''}
  `;

  const dlBtn = document.getElementById('btn-export-dims-download');
  dlBtn.disabled = parsed.length === 0;
}

document.getElementById('btn-export-dims-download').addEventListener('click', () => {
  if (!lastExportDimsCsv) return;
  const slug = state.currentSchemaSlug || 'kategoria';
  const date = new Date().toISOString().slice(0, 10);
  const filename = `wymiary_${slug}_${date}.csv`;
  const blob = new Blob([lastExportDimsCsv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
});

document.getElementById('btn-export-dims-close').addEventListener('click', () => {
  document.getElementById('modal-export-dims').classList.add('hidden');
});

document.getElementById('btn-reorder-all').addEventListener('click', async () => {
  if (!state.currentCategory || !state.currentSchemaSlug) return;
  if (!confirm(`Naprawić kolejność atrybutów dla wszystkich produktów w kategorii "${state.currentCategory.name}"?\n\nOperacja re-zapisze każdy produkt (bez zmiany wartości). Backupy zostaną zapisane.`)) return;
  const btn = document.getElementById('btn-reorder-all');
  setLoading(btn, true, 'Naprawiam...');
  try {
    const res = await apiFetch('/api/reorder_all', {
      method: 'POST',
      body: JSON.stringify({
        category_id: state.currentCategory.id,
        schema_slug: state.currentSchemaSlug,
        dry_run: state.isDryRun,
      }),
    });
    const msg = state.isDryRun
      ? `[DRY RUN] Sprawdzono ${res.total} produktów.`
      : `Naprawiono kolejność w ${res.succeeded} produktach${res.failed ? `, błędy: ${res.failed}` : ''}.`;
    alert(msg);
  } catch (e) {
    alert(`Błąd: ${e.message}`);
  } finally {
    setLoading(btn, false, 'Napraw kolejność');
  }
});

// ---------------------------------------------------------------------------
// Audit view
// ---------------------------------------------------------------------------
function navigateToAudit(product, opts = {}) {
  if (!opts.skipHistory) {
    history.pushState({ view: 'audit', productId: product.id }, '');
  }
  state.currentProduct = product;
  showView('audit');

  document.getElementById('audit-title').textContent = product.name;
  document.getElementById('audit-subtitle').textContent = product.sku ? `SKU: ${product.sku}` : '';

  const wooBtn = document.getElementById('btn-open-woo');
  if (product.permalink) {
    wooBtn.style.display = '';
    const siteOrigin = new URL(product.permalink).origin;
    wooBtn.onclick = () => window.open(
      `${siteOrigin}/wp-admin/post.php?post=${product.id}&action=edit`, '_blank'
    );
  } else {
    wooBtn.style.display = 'none';
  }

  renderAuditTable(product.issues);
  renderOtherAttrs(product.other_attrs || []);
  loadBackups(product.id);
}

function renderAuditTable(issues) {
  const tbody = document.getElementById('audit-tbody');

  if (!issues || issues.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-muted" style="text-align:center;padding:24px;">Brak schematu lub brak parametrów do audytu.</td></tr>';
    return;
  }

  tbody.innerHTML = issues.map(issue => {
    const icons = { ok: '✓', warning: '⚠', error: '✗', taxonomy: '⊘', muted: '—', optional: '○' };
    const iconClass = { ok: 'status-ok', warning: 'status-warning', error: 'status-error', taxonomy: 'status-taxonomy', muted: 'status-muted', optional: 'status-muted' };
    const st = issue.status;
    const icon = icons[st] || '—';
    const cls = iconClass[st] || 'status-muted';

    const currentHtml = renderCurrentValue(issue);
    const suggestedHtml = renderSuggestedInput(issue);
    const actionHtml = renderActionCell(issue);

    return `
      <tr data-param="${escHtml(issue.param)}" data-status="${st}">
        <td><span class="status-icon ${cls}">${icon}</span></td>
        <td>
          <strong>${escHtml(issue.param)}</strong>
          ${issue.matched_alias ? `<div class="text-small text-muted">alias: ${escHtml(issue.matched_alias)}</div>` : ''}
          ${issue.hint ? `<div class="text-small text-muted">${escHtml(issue.hint)}</div>` : ''}
        </td>
        <td>${currentHtml}</td>
        <td>${suggestedHtml}</td>
        <td>${actionHtml}</td>
      </tr>`;
  }).join('');

  // Wire up "Apply suggestion" buttons
  tbody.querySelectorAll('.btn-apply-suggestion').forEach(btn => {
    btn.addEventListener('click', () => {
      const row = btn.closest('tr');
      applySuggestionInRow(row);
    });
  });

  // Wire up remove buttons for existing multi-value rows
  tbody.querySelectorAll('.btn-remove-value').forEach(btn => {
    btn.addEventListener('click', () => btn.closest('.multi-value-row').remove());
  });

  // Wire up "Add value" buttons for multi-value
  tbody.querySelectorAll('.btn-add-value').forEach(btn => {
    btn.addEventListener('click', () => {
      const list = btn.closest('.multi-value-list');
      const row = list.closest('tr');
      const param = row?.dataset.param;
      const issue = param ? (state.currentProduct?.issues || []).find(i => i.param === param) : null;
      addValueInput(list, issue?.taxonomy_options || null);
    });
  });
}

function renderCurrentValue(issue) {
  if (issue.type === 'missing') return '<span class="text-muted">—</span>';
  if (issue.current_options.length === 1) return escHtml(issue.current_options[0]);
  return issue.current_options.map(v => `<div>${escHtml(v)}</div>`).join('');
}

function renderTaxonomySelect(param, selectedValue, terms) {
  const listId = `dl-${escHtml(param).replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '')}`;
  const opts = terms.map(t => `<option value="${escHtml(t)}">`).join('');
  return `<input class="inline-input" type="text" data-param="${escHtml(param)}"
    value="${escHtml(selectedValue)}" placeholder="— wybierz lub wpisz —"
    list="${listId}" autocomplete="off">
  <datalist id="${listId}">${opts}</datalist>`;
}

function renderSuggestedInput(issue) {
  const terms = issue.taxonomy_options;

  if (issue.type === 'taxonomy_missing') {
    // Show taxonomy dropdown — current value isn't a valid term, let user pick a correct one
    if (terms && terms.length > 0) {
      return `<div>
        ${renderTaxonomySelect(issue.param, '', terms)}
        <div class="text-small" style="color:var(--taxonomy);margin-top:4px;">
          Obecna wartość („${escHtml(issue.current_options[0] || '')}") nie istnieje w taksonomii
        </div>
      </div>`;
    }
    return `<span class="text-muted text-small">Brak termów w WooCommerce</span>`;
  }

  if (issue.type === 'missing') {
    if (terms && terms.length > 0) {
      return renderTaxonomySelect(issue.param, '', terms);
    }
    return `<input class="inline-input" type="text"
      data-param="${escHtml(issue.param)}"
      placeholder="${escHtml(issue.hint || 'Wpisz wartość...')}"
      value="">`;
  }

  // ok or format
  if (terms && terms.length > 0) {
    // For multi-value: one select per current value
    const displayOptions = issue.type === 'format' ? issue.suggested_options : issue.current_options;
    if (displayOptions.length === 1) {
      return renderTaxonomySelect(issue.param, displayOptions[0], terms);
    }
    // Multi-value with taxonomy: one select per value
    const rows = displayOptions.map((v, i) =>
      `<div class="multi-value-row">
        ${renderTaxonomySelect(issue.param, v, terms).replace('data-param=', `data-idx="${i}" data-param=`)}
        <button class="btn-icon btn-remove-value" title="Usuń">×</button>
      </div>`
    ).join('');
    return `<div class="multi-value-list" data-param="${escHtml(issue.param)}">
      ${rows}
      <button class="btn btn-ghost btn-sm btn-add-value" style="margin-top:4px;">+ Dodaj</button>
    </div>`;
  }

  if (issue.current_options.length === 1) {
    const val = issue.type === 'format' ? issue.suggested_options[0] : issue.current_options[0];
    return `<input class="inline-input" type="text"
      data-param="${escHtml(issue.param)}"
      value="${escHtml(val)}">`;
  }

  // Multi-value, no taxonomy
  const options = issue.type === 'format' ? issue.suggested_options : issue.current_options;
  const inputs = options.map((v, i) =>
    `<div class="multi-value-row">
      <input class="inline-input" type="text" data-param="${escHtml(issue.param)}" data-idx="${i}" value="${escHtml(v)}">
      <button class="btn-icon btn-remove-value" title="Usuń">×</button>
    </div>`
  ).join('');

  return `<div class="multi-value-list" data-param="${escHtml(issue.param)}">
    ${inputs}
    <button class="btn btn-ghost btn-sm btn-add-value" style="margin-top:4px;">+ Dodaj</button>
  </div>`;
}

function renderActionCell(issue) {
  if (issue.type === 'ok') return '<span class="text-muted text-small">—</span>';

  return `<button class="btn btn-primary btn-sm btn-apply-suggestion">
    ${issue.status === 'error' || issue.status === 'optional' ? 'Dodaj' : 'Zastosuj'}
  </button>`;
}

function addValueInput(listEl, terms) {
  const param = listEl.dataset.param;
  const row = document.createElement('div');
  row.className = 'multi-value-row';
  if (terms && terms.length > 0) {
    const opts = terms.map(t => `<option value="${escHtml(t)}">${escHtml(t)}</option>`).join('');
    row.innerHTML = `<select class="inline-input" data-param="${escHtml(param)}">
      <option value="">— wybierz —</option>${opts}
    </select>
    <button class="btn-icon btn-remove-value" title="Usuń">×</button>`;
  } else {
    row.innerHTML = `<input class="inline-input" type="text" data-param="${escHtml(param)}" value="">
      <button class="btn-icon btn-remove-value" title="Usuń">×</button>`;
  }
  // Insert before the "Add" button
  listEl.insertBefore(row, listEl.lastElementChild);
  row.querySelector('.btn-remove-value').addEventListener('click', () => row.remove());
}

function applySuggestionInRow(row) {
  // Just visually mark as "applied" (actual save happens on "Save" button)
  row.style.background = 'var(--success-bg)';
  const statusIcon = row.querySelector('.status-icon');
  if (statusIcon) {
    statusIcon.textContent = '✓';
    statusIcon.className = 'status-icon status-ok';
  }
}

// "Apply all suggestions" in audit view
document.getElementById('btn-apply-all-suggestions').addEventListener('click', () => {
  const tbody = document.getElementById('audit-tbody');
  tbody.querySelectorAll('tr[data-status="warning"], tr[data-status="error"]').forEach(row => {
    applySuggestionInRow(row);
  });
});

// Collect current edits from the audit table
function collectAuditUpdates() {
  const updates = {};
  const tbody = document.getElementById('audit-tbody');

  tbody.querySelectorAll('tr').forEach(row => {
    const param = row.dataset.param;
    if (!param) return;

    const multiList = row.querySelector('.multi-value-list');
    if (multiList) {
      const vals = [...multiList.querySelectorAll('input.inline-input, select.inline-input')]
        .map(el => el.value.trim())
        .filter(v => v);
      if (vals.length > 0) updates[param] = vals;
    } else {
      const el = row.querySelector('input.inline-input, select.inline-input');
      if (el && el.value.trim()) {
        updates[param] = [el.value.trim()];
      }
    }
  });

  return updates;
}

// Save product button
document.getElementById('btn-save-product').addEventListener('click', async () => {
  const product = state.currentProduct;
  if (!product) return;

  const updates = collectAuditUpdates();
  if (Object.keys(updates).length === 0) {
    showAlert('audit-alert', 'warning', 'Brak zmian do zapisania.');
    return;
  }

  const btn = document.getElementById('btn-save-product');
  setLoading(btn, true, 'Zapisywanie...');
  clearAlert('audit-alert');

  try {
    const res = await apiFetch('/api/save', {
      method: 'POST',
      body: JSON.stringify({
        product_id: product.id,
        updates,
        schema_slug: state.currentSchemaSlug,
        dry_run: state.isDryRun,
      }),
    });

    if (res.dry_run) {
      document.getElementById('dryrun-payload').textContent =
        JSON.stringify(res.payload, null, 2);
      document.getElementById('modal-dryrun').classList.remove('hidden');
    } else {
      showAlert('audit-alert', 'success',
        `Zapisano produkt "${res.product_name}".${res.warnings?.length ? ' Ostrzeżenia: ' + res.warnings.join('; ') : ''}`);
      loadBackups(product.id);
      // Refresh product in list and re-render audit table with fresh data
      await refreshSingleProduct(product.id);
      const updated = state.products.find(p => p.id === product.id);
      if (updated) {
        state.currentProduct = updated;
        renderAuditTable(updated.issues);
        renderOtherAttrs(updated.other_attrs || []);
      }
    }
  } catch (e) {
    showAlert('audit-alert', 'error', `Błąd: ${e.message}`);
  } finally {
    setLoading(btn, false, 'Zapisz zmiany');
  }
});

async function refreshSingleProduct(productId) {
  if (!state.currentSchemaSlug) return;
  try {
    const params = new URLSearchParams({ category_id: state.currentCategory.id, schema_slug: state.currentSchemaSlug });
    const data = await apiFetch(`/api/products?${params}`);
    state.products = data.products;
  } catch { /* non-critical */ }
}

// ---------------------------------------------------------------------------
// Other attributes section
// ---------------------------------------------------------------------------
function renderOtherAttrs(otherAttrs) {
  const section = document.getElementById('other-attrs-section');
  if (!otherAttrs || otherAttrs.length === 0) {
    section.innerHTML = '';
    return;
  }

  const rows = otherAttrs.map(a =>
    `<div class="other-attr-row">
      <span class="other-attr-name">${escHtml(a.name)}</span>
      <span>${escHtml(a.options.join(', '))}</span>
    </div>`
  ).join('');

  section.innerHTML = `
    <button class="other-attrs-toggle" id="toggle-other-attrs">
      Pokaż pozostałe atrybuty (${otherAttrs.length})
    </button>
    <div class="other-attrs-table" id="other-attrs-content" style="display:none;">${rows}</div>`;

  document.getElementById('toggle-other-attrs').addEventListener('click', function () {
    const content = document.getElementById('other-attrs-content');
    const visible = content.style.display !== 'none';
    content.style.display = visible ? 'none' : '';
    this.textContent = visible
      ? `Pokaż pozostałe atrybuty (${otherAttrs.length})`
      : `Ukryj pozostałe atrybuty (${otherAttrs.length})`;
  });
}

// ---------------------------------------------------------------------------
// Backups / rollback
// ---------------------------------------------------------------------------
async function loadBackups(productId) {
  const card = document.getElementById('backups-card');
  const list = document.getElementById('backups-list');

  try {
    const data = await apiFetch(`/api/backups?product_id=${productId}`);
    if (data.backups.length === 0) {
      card.style.display = 'none';
      return;
    }
    card.style.display = '';
    list.innerHTML = data.backups.map(b =>
      `<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border-light);">
        <span class="text-muted text-small">${escHtml(b.timestamp)}</span>
        <button class="btn btn-ghost btn-sm" data-filename="${escHtml(b.filename)}" data-pid="${productId}">
          Przywróć
        </button>
      </div>`
    ).join('');

    list.querySelectorAll('[data-filename]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(`Przywrócić stan produktu z ${btn.closest('div').querySelector('.text-muted').textContent}?`)) return;
        try {
          const res = await apiFetch('/api/rollback', {
            method: 'POST',
            body: JSON.stringify({ product_id: parseInt(btn.dataset.pid), filename: btn.dataset.filename }),
          });
          showAlert('audit-alert', 'success', `Przywrócono stan z backupu dla: ${res.product_name}`);
          loadBackups(productId);
          // Re-fetch audit data and re-render table to reflect restored state
          await refreshSingleProduct(productId);
          const restored = state.products.find(p => p.id === productId);
          if (restored) {
            state.currentProduct = restored;
            renderAuditTable(restored.issues);
            renderOtherAttrs(restored.other_attrs || []);
          }
        } catch (e) {
          showAlert('audit-alert', 'error', `Błąd rollback: ${e.message}`);
        }
      });
    });
  } catch {
    card.style.display = 'none';
  }
}

// ---------------------------------------------------------------------------
// Batch edit panel (quick category-wide edit)
// ---------------------------------------------------------------------------
function renderBatchEditPanel() {
  const panel = document.getElementById('batch-edit-panel');
  if (!state.currentSchemaSlug || state.products.length === 0) {
    panel.style.display = 'none';
    return;
  }

  // Get schema param list from first product that has issues (they're in schema order)
  const firstWithIssues = state.products.find(p => p.issues && p.issues.length > 0);
  if (!firstWithIssues) { panel.style.display = 'none'; return; }

  // Collect taxonomy options across all products (a param may have terms on some products)
  const taxonomyOptions = {};
  for (const product of state.products) {
    for (const issue of (product.issues || [])) {
      if (issue.taxonomy_options?.length > 0 && !taxonomyOptions[issue.param]) {
        taxonomyOptions[issue.param] = issue.taxonomy_options;
      }
    }
  }

  const rows = firstWithIssues.issues.map(({ param, hint }) => {
    const terms = taxonomyOptions[param];
    let input;
    if (terms && terms.length > 0) {
      const opts = terms.map(t => `<option value="${escHtml(t)}">${escHtml(t)}</option>`).join('');
      input = `<select class="batch-input form-control" data-param="${escHtml(param)}" style="flex:1;min-width:0;">
        <option value="">— wybierz —</option>
        ${opts}
      </select>`;
    } else {
      input = `<input class="batch-input form-control" type="text" data-param="${escHtml(param)}"
        placeholder="${escHtml(hint || 'Wpisz wartość...')}" style="flex:1;min-width:0;">`;
    }

    return `
      <div style="display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:1px solid var(--border);">
        <div style="width:180px;font-weight:500;flex-shrink:0;font-size:14px;">${escHtml(param)}</div>
        ${input}
        <label style="display:flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;font-size:13px;flex-shrink:0;">
          <input type="checkbox" class="batch-only-missing" data-param="${escHtml(param)}" checked>
          tylko braki
        </label>
      </div>`;
  }).join('');

  panel.innerHTML = `
    <div class="card mt-16" style="padding:20px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
        <span style="font-weight:600;font-size:15px;">Szybka edycja kategorii</span>
        <button class="btn btn-primary btn-sm" id="btn-batch-apply">Zastosuj do <span id="batch-count">0</span> produktów</button>
      </div>
      <p class="text-small text-muted" style="margin-bottom:12px;">Wypełnij pola które chcesz ustawić dla całej kategorii. „Tylko braki" — pomija produkty które już mają daną wartość.</p>
      <div>${rows}</div>
    </div>`;

  panel.style.display = 'block';

  panel.querySelectorAll('.batch-input, .batch-only-missing').forEach(el => {
    el.addEventListener('change', updateBatchCount);
    el.addEventListener('input', updateBatchCount);
  });

  document.getElementById('btn-batch-apply').addEventListener('click', () => {
    const toSave = buildBatchUpdatesFromPanel();
    if (toSave.length === 0) {
      alert('Brak wartości do zastosowania — wypełnij co najmniej jedno pole.');
      return;
    }
    openBulkModal(null, toSave);
  });

  updateBatchCount();
}

function buildBatchUpdatesFromPanel() {
  // Read values from batch panel inputs
  const batchValues = {};
  document.querySelectorAll('.batch-input').forEach(el => {
    const param = el.dataset.param;
    const val = el.value.trim();
    if (val) batchValues[param] = val;
  });

  if (Object.keys(batchValues).length === 0) return [];

  const onlyMissingFlags = {};
  document.querySelectorAll('.batch-only-missing').forEach(el => {
    onlyMissingFlags[el.dataset.param] = el.checked;
  });

  return state.products
    .map(p => {
      const updates = {};
      for (const [param, val] of Object.entries(batchValues)) {
        const onlyMissing = onlyMissingFlags[param] !== false;
        const issue = p.issues?.find(i => i.param === param);
        const hasValue = issue?.current_options?.length > 0;
        if (onlyMissing && hasValue) continue;
        updates[param] = [val];
      }
      if (Object.keys(updates).length === 0) return null;
      return { product_id: p.id, product_name: p.name, updates };
    })
    .filter(Boolean);
}

function updateBatchCount() {
  const countEl = document.getElementById('batch-count');
  if (countEl) countEl.textContent = buildBatchUpdatesFromPanel().length;
}

function buildBatchUpdates() {
  return Object.entries(state.pendingEdits)
    .map(([pid, edits]) => {
      const product = state.products.find(p => p.id === parseInt(pid));
      if (!product || !Object.keys(edits).length) return null;
      const updates = Object.fromEntries(
        Object.entries(edits).map(([param, val]) => [param, Array.isArray(val) ? val : [val]])
      );
      return { product_id: parseInt(pid), product_name: product.name, updates };
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Bulk save
// ---------------------------------------------------------------------------
function openBulkModal(products, prebuiltUpdates = null) {
  // If pre-built updates passed (from batch panel), use them directly
  let toSave, missingIssues, taxonomyIssues;
  if (prebuiltUpdates) {
    toSave = prebuiltUpdates;
    missingIssues = [];
    taxonomyIssues = [];
  } else {
    // Build updates for each product (use suggested values from format issues)
    toSave = products
      .filter(p => p.issue_count > 0)
      .map(p => {
        const updates = {};
        (p.issues || []).forEach(issue => {
          if (issue.type === 'format') {
            updates[issue.param] = issue.suggested_options;
          }
        });
        if (Object.keys(updates).length === 0) return null;
        return { product_id: p.id, product_name: p.name, updates, issues: p.issues };
      })
      .filter(Boolean);

    missingIssues = products.filter(p => p.issues?.some(i => i.type === 'missing'));
    taxonomyIssues = products.filter(p => p.issues?.some(i => i.type === 'taxonomy_missing'));
  }

  const body = document.getElementById('modal-bulk-body');
  body.innerHTML = `
    <div class="alert alert-warning mb-16">
      ${state.isDryRun
        ? 'Tryb testowy — zmiany NIE zostaną zapisane. Zobaczysz podgląd.'
        : 'Tryb produkcyjny — zmiany ZOSTANĄ zapisane do sklepu.'}
    </div>
    <p>Zamierzasz zaktualizować <strong>${toSave.length}</strong> produktów.</p>
    ${missingIssues.length > 0
      ? `<p class="text-small text-muted">Pominięto ${missingIssues.length} produktów z brakującymi wymaganymi parametrami — uzupełnij ręcznie.</p>`
      : ''}
    ${taxonomyIssues.length > 0
      ? `<p class="text-small" style="color:var(--taxonomy);">⊘ ${taxonomyIssues.length} produktów ma wartości spoza taksonomii WooCommerce — te atrybuty zostaną pominięte. Dodaj brakujące wartości w WooCommerce → Produkty → Atrybuty.</p>`
      : ''}
    <p class="text-small text-muted">Backup zostanie zapisany przed każdą zmianą.</p>
  `;

  // Store for confirm
  document.getElementById('modal-bulk').dataset.toSave = JSON.stringify(toSave);
  document.getElementById('modal-bulk').classList.remove('hidden');
}

function bindModalButtons() {
  document.getElementById('btn-bulk-cancel').addEventListener('click', () => {
    document.getElementById('modal-bulk').classList.add('hidden');
  });

  document.getElementById('btn-bulk-confirm').addEventListener('click', async () => {
    document.getElementById('modal-bulk').classList.add('hidden');
    const toSave = JSON.parse(document.getElementById('modal-bulk').dataset.toSave || '[]');
    await runBulkSave(toSave);
  });

  document.getElementById('btn-dryrun-close').addEventListener('click', () => {
    document.getElementById('modal-dryrun').classList.add('hidden');
  });

  document.getElementById('btn-progress-close').addEventListener('click', () => {
    document.getElementById('modal-progress').classList.add('hidden');
  });
}

async function runBulkSave(products) {
  const modal = document.getElementById('modal-progress');
  const title = document.getElementById('modal-progress-title');
  const fill = document.getElementById('bulk-progress-fill');
  const label = document.getElementById('bulk-progress-label');
  const results = document.getElementById('bulk-progress-results');
  const closeBtn = document.getElementById('btn-progress-close');

  modal.classList.remove('hidden');
  closeBtn.style.display = 'none';
  title.textContent = state.isDryRun ? 'Tryb testowy — podgląd zmian' : 'Zapisywanie produktów...';
  results.innerHTML = '';
  fill.style.width = '0%';
  label.textContent = `0 / ${products.length}`;

  let succeeded = 0;
  let failed = 0;

  try {
    label.textContent = 'Przetwarzanie...';
    fill.style.width = '30%';

    const res = await apiFetch('/api/bulk_save', {
      method: 'POST',
      body: JSON.stringify({
        products: products.map(p => ({ product_id: p.product_id, updates: p.updates })),
        schema_slug: state.currentSchemaSlug,
        dry_run: state.isDryRun,
      }),
    });

    fill.style.width = '100%';
    label.textContent = `${res.results.length} / ${res.results.length}`;

    for (const r of res.results) {
      if (r.success) {
        succeeded++;
        results.innerHTML += `<div style="color:var(--success);">✓ ${escHtml(r.product_name || String(r.product_id))}</div>`;
      } else {
        failed++;
        results.innerHTML += `<div style="color:var(--error);">✗ ${escHtml(r.product_name || String(r.product_id))}: ${escHtml(r.error || '')}</div>`;
      }
      results.scrollTop = results.scrollHeight;
    }
  } catch (e) {
    results.innerHTML += `<div style="color:var(--error);">Błąd: ${escHtml(e.message)}</div>`;
    fill.style.width = '100%';
  }

  title.textContent = state.isDryRun
    ? `Podgląd gotowy: ${succeeded} produktów`
    : `Zakończono: ${succeeded} zapisano, ${failed} błędów`;
  closeBtn.style.display = '';

  // Refresh products list
  if (!state.isDryRun && state.currentCategory) {
    clearEdits(state.currentCategory.id, state.currentSchemaSlug);
    state.pendingEdits = {};
    await refreshSingleProduct(0); // refresh all
    renderProductsPage();
  }
}

// ---------------------------------------------------------------------------
// Bind setup form on load
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  bindSetupForm();
  init();
});

document.addEventListener('click', () => {
  document.querySelectorAll('.multi-check-dropdown.open').forEach(d => d.classList.remove('open'));
});
