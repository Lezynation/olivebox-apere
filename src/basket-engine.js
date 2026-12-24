'use strict';

const DEFAULT_RULES = Object.freeze({
  staples: 25,
  vegetables: 20,
  fruits: 10,
  protein: 25,
  essentials: 15,
  other: 5
});

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function roundQty(value, step) {
  const safeStep = Number(step) > 0 ? Number(step) : 1;
  const decimals = Math.min(6, Math.max(0, (String(safeStep).split('.')[1] || '').length));
  const factor = 10 ** decimals;
  // Rounded so that steps such as 0.1 never surface as 0.30000000000000004.
  return Number((Math.floor((Number(value) * factor + 1e-7) / (safeStep * factor)) * safeStep).toFixed(decimals));
}

function normaliseRules(rules = DEFAULT_RULES) {
  const entries = Object.entries(rules)
    .map(([category, weight]) => [String(category).toLowerCase(), Number(weight)])
    .filter(([, weight]) => Number.isFinite(weight) && weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (!total) return Object.entries(DEFAULT_RULES).map(([category, weight]) => ({ category, weight: weight / 100 }));
  return entries.map(([category, weight]) => ({ category, weight: weight / total }));
}

/**
 * Budget allocation engine.
 * - The input budget is the food subtotal budget and excludes delivery.
 * - Products must be active, available and basket-eligible.
 * - Category shares are configurable by operations and normalised to 100%.
 * - Every selected product obeys its configured maximum quantity and quantity step.
 * - No item is selected more than once; category variety is preferred before quantity top-ups.
 * - The engine never exceeds the budget and returns its working for customer transparency.
 * - This is a shopping-spend balancing tool, not nutrition or medical advice.
 */
function buildBalancedBasket({ budget, products, allocationRules = DEFAULT_RULES, minimumCategories = 3, maxProductsPerCategory = 3, categoryOveragePercent = 12, householdSize = 2, excludedCategories = [], preferredProductIds = [], allowReducedCoverage = false }) {
  const amount = roundMoney(Number(budget));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a budget greater than zero.');
  if (!Array.isArray(products)) throw new Error('Product catalogue is unavailable.');

  const excluded = new Set(excludedCategories.map(x => String(x).toLowerCase()));
  const preferred = new Set(preferredProductIds.map(String));
  const eligible = products.filter(p =>
    p && p.active !== false && p.basketEligible !== false &&
    String(p.availabilityStatus || p.stock || '').toLowerCase() !== 'unavailable' &&
    Number(p.availableQuantity ?? p.available_quantity ?? 0) > 0 &&
    Number(p.price ?? p.sellingPrice) > 0 && !excluded.has(String(p.categorySlug || p.category || '').toLowerCase())
  ).map(p => ({
    ...p,
    id: String(p.id),
    categoryKey: String(p.categorySlug || p.category || 'other').toLowerCase(),
    price: roundMoney(Number(p.price ?? p.sellingPrice)),
    available: Number(p.availableQuantity ?? p.available_quantity ?? 0),
    minQty: Number(p.minimumQuantity ?? p.minimum_quantity ?? 1),
    step: Number(p.quantityStep ?? p.quantity_step ?? 1),
    baseBasketMaxQty: Number(p.basketMaxQuantity ?? p.basket_max_quantity ?? p.maximumQuantity ?? 2),
    maxQty: Math.min(Number(p.maximumQuantity ?? p.maximum_quantity ?? 20), Number(p.availableQuantity ?? p.available_quantity ?? 0)),
    priority: Number(p.basketPriority ?? p.basket_priority ?? 3)
  })).filter(p => p.price > 0 && p.available >= p.minQty && p.step > 0 && p.maxQty >= p.minQty);

  const grouped = new Map();
  for (const p of eligible) {
    if (!grouped.has(p.categoryKey)) grouped.set(p.categoryKey, []);
    grouped.get(p.categoryKey).push(p);
  }
  const wantedRules = normaliseRules(allocationRules).filter(r => !excluded.has(r.category));
  const rules = wantedRules.filter(r => grouped.has(r.category));
  // Categories the customer should be told we could not fill; their share is spread across the others.
  const unfilledCategories = wantedRules.filter(r => !grouped.has(r.category)).map(r => r.category);
  if (!rules.length) throw new Error('There are no eligible products for the selected basket preferences.');
  const weightTotal = rules.reduce((sum, r) => sum + r.weight, 0);
  rules.forEach(r => { r.weight = r.weight / weightTotal; });
  // Leaving categories out on purpose lowers the target; running out of supply does not.
  const minCats = Math.min(Math.max(1, Number(minimumCategories) || 1), Math.max(1, wantedRules.length));

  const householdFactor = Math.min(2.25, Math.max(0.65, Math.sqrt(Math.max(1, Number(householdSize) || 1) / 2)));
  eligible.forEach(p => { p.maxQty = Math.min(p.maxQty, p.baseBasketMaxQty * householdFactor); });
  const maxPerCat = Math.max(1, Math.min(6, Number(maxProductsPerCategory) || 3));
  const tolerance = Math.max(0, Math.min(40, Number(categoryOveragePercent) || 0)) / 100;
  const allocations = rules.map(r => ({
    category: r.category,
    weight: r.weight,
    target: roundMoney(amount * r.weight),
    cap: roundMoney(amount * r.weight * (1 + tolerance)),
    spend: 0,
    // Products that cannot fit the category's share are set aside, so one expensive item cannot crowd out affordable ones.
    products: (grouped.get(r.category) || []).filter(p => roundMoney(p.minQty * p.price) <= roundMoney(amount * r.weight * (1 + tolerance))).sort((a, b) => {
      const prefA = preferred.has(a.id) ? 1 : 0;
      const prefB = preferred.has(b.id) ? 1 : 0;
      return prefB - prefA || b.priority - a.priority || a.price - b.price || a.id.localeCompare(b.id);
    }).slice(0, maxPerCat),
    items: []
  }));

  const chosen = new Map();
  let spent = 0;
  const remaining = () => roundMoney(amount - spent);

  // Pass 1: seek category coverage by adding one base quantity to distinct products.
  const candidateRounds = Math.max(...allocations.map(a => a.products.length), 0);
  for (let round = 0; round < candidateRounds; round++) {
    for (const allocation of allocations) {
      const product = allocation.products[round];
      if (!product) continue;
      const qty = roundQty(Math.min(product.minQty, product.maxQty, product.available), product.step);
      if (qty < product.minQty) continue;
      const lineTotal = roundMoney(qty * product.price);
      if (lineTotal > remaining() || roundMoney(allocation.spend + lineTotal) > allocation.cap) continue;
      chosen.set(product.id, { product, quantity: qty, subtotal: lineTotal });
      allocation.spend = roundMoney(allocation.spend + lineTotal);
      allocation.items.push(product.id);
      spent = roundMoney(spent + lineTotal);
    }
  }

  // Pass 2: top up selected categories towards their target, with one pass per category per round.
  let changed = true;
  let guard = 0;
  while (changed && remaining() > 0 && guard++ < 500) {
    changed = false;
    for (const allocation of allocations) {
      if (remaining() <= 0) break;
      const selected = allocation.items.map(id => chosen.get(id)).filter(Boolean);
      if (!selected.length) continue;
      const underTarget = allocation.spend < allocation.target;
      const underCap = allocation.spend < allocation.cap;
      if (!underTarget && !underCap) continue;
      const sorted = selected.slice().sort((a, b) => {
        const prefA = preferred.has(a.product.id) ? 1 : 0;
        const prefB = preferred.has(b.product.id) ? 1 : 0;
        return prefB - prefA || (a.quantity / Math.max(1, a.product.maxQty)) - (b.quantity / Math.max(1, b.product.maxQty)) || a.product.price - b.product.price;
      });
      for (const line of sorted) {
        const { product } = line;
        const nextQty = roundQty(line.quantity + product.step, product.step);
        if (nextQty > product.maxQty || nextQty > product.available) continue;
        const deltaQty = roundQty(nextQty - line.quantity, product.step);
        const deltaCost = roundMoney(deltaQty * product.price);
        const categoryRoom = roundMoney(allocation.cap - allocation.spend);
        if (deltaCost > remaining() || deltaCost > categoryRoom) continue;
        line.quantity = nextQty;
        line.subtotal = roundMoney(line.quantity * product.price);
        allocation.spend = roundMoney(allocation.spend + deltaCost);
        spent = roundMoney(spent + deltaCost);
        changed = true;
        break;
      }
    }
  }

  const items = [...chosen.values()].map(({ product, quantity, subtotal }) => ({
    productId: product.id,
    name: product.name,
    category: product.categoryName || product.category || product.categoryKey,
    categoryKey: product.categoryKey,
    imageUrl: product.imageUrl || product.image_url || '',
    unit: product.unitLabel || product.unit_label || product.unit || '',
    quantity,
    unitPrice: product.price,
    subtotal
  }));
  const usedCategories = allocations.filter(a => a.spend > 0);
  if (!usedCategories.length) throw Object.assign(new Error('This budget is too small for any product available today. Try a higher amount.'), { code: 'BUDGET_TOO_SMALL' });
  const reducedCoverage = usedCategories.length < minCats;
  if (reducedCoverage && !allowReducedCoverage) throw Object.assign(new Error('The budget is too small to include enough different categories. Increase the budget or review the available products.'), { code: 'REDUCED_COVERAGE', available: usedCategories.map(a => a.category), needed: minCats });
  const subtotal = roundMoney(items.reduce((sum, item) => sum + item.subtotal, 0));
  return {
    budget: amount,
    subtotal,
    remaining: roundMoney(amount - subtotal),
    householdSize: Math.max(1, Number(householdSize) || 1),
    items,
    reducedCoverage,
    unfilledCategories,
    allocations: allocations.map(a => ({
      category: a.category,
      target: a.target,
      spent: a.spend,
      remaining: roundMoney(Math.max(0, a.target - a.spend)),
      actualShare: subtotal ? roundMoney(a.spend / subtotal * 100) : 0,
      targetShare: roundMoney(a.weight * 100),
      included: a.spend > 0
    })),
    explanation: [
      'We share your budget across food categories first, so it never all goes on one item.',
      'Then we add quantities, up to a sensible limit for your household size.',
      'Money left over stays with you. We never add food just to use up the budget.',
      'This is a shopping guide, not nutrition advice. Delivery is added at checkout.'
    ]
  };
}

module.exports = { DEFAULT_RULES, buildBalancedBasket, normaliseRules, roundMoney, roundQty };
