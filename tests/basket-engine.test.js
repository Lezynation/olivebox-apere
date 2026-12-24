'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBalancedBasket, normaliseRules, DEFAULT_RULES } = require('../src/basket-engine');

const catalogue = [
  { id:'rice', name:'Rice', categorySlug:'staples', categoryName:'Staples', price:5000, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:4, basketPriority:4, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'kg' },
  { id:'garri', name:'Garri', categorySlug:'staples', categoryName:'Staples', price:1800, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:4, basketPriority:3, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'kg' },
  { id:'tomato', name:'Tomatoes', categorySlug:'vegetables', categoryName:'Vegetables', price:2500, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:4, basketPriority:4, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'basket' },
  { id:'spinach', name:'Spinach', categorySlug:'vegetables', categoryName:'Vegetables', price:1200, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:4, basketPriority:3, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'bunch' },
  { id:'banana', name:'Bananas', categorySlug:'fruits', categoryName:'Fruits', price:1800, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:4, basketPriority:3, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'bunch' },
  { id:'chicken', name:'Chicken', categorySlug:'protein', categoryName:'Protein', price:7000, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:3, basketPriority:5, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'kg' },
  { id:'eggs', name:'Eggs', categorySlug:'protein', categoryName:'Protein', price:4500, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:3, basketPriority:4, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'crate' },
  { id:'oil', name:'Vegetable oil', categorySlug:'essentials', categoryName:'Essentials', price:3500, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:3, basketPriority:3, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'litre' },
  { id:'soap', name:'Seasoning', categorySlug:'other', categoryName:'Other', price:900, availableQuantity:100, minimumQuantity:1, quantityStep:1, maximumQuantity:20, basketMaxQuantity:3, basketPriority:2, basketEligible:true, active:true, availabilityStatus:'available', unitLabel:'pack' }
];

test('default allocation rules normalise to 100 percent', () => {
  const result = normaliseRules(DEFAULT_RULES);
  assert.ok(Math.abs(result.reduce((s, x) => s + x.weight, 0) - 1) < 1e-10);
});

test('custom allocation rules normalise even when inputs do not sum to 100', () => {
  const result = normaliseRules({ staples: 2, protein: 2, vegetables: 1 });
  assert.deepEqual(result.map(x => Number((x.weight * 100).toFixed(2))), [40, 40, 20]);
});

test('suggestion remains within budget and includes multiple categories', () => {
  const result = buildBalancedBasket({ budget: 50000, products: catalogue, minimumCategories: 4, householdSize: 4 });
  assert.ok(result.subtotal <= 50000);
  assert.ok(result.items.length >= 4);
  assert.ok(new Set(result.items.map(x => x.categoryKey)).size >= 4);
  assert.equal(Number((result.subtotal + result.remaining).toFixed(2)), 50000);
});

test('unavailable, inactive and excluded products never appear', () => {
  const products = [...catalogue,
    { ...catalogue[0], id:'old-rice', active:false },
    { ...catalogue[0], id:'sold-out', availabilityStatus:'unavailable', availableQuantity:0 },
    { ...catalogue[0], id:'not-for-basket', basketEligible:false }
  ];
  const result = buildBalancedBasket({ budget: 50000, products, excludedCategories:['protein'] });
  const ids = result.items.map(x => x.productId);
  assert.ok(!ids.includes('old-rice'));
  assert.ok(!ids.includes('sold-out'));
  assert.ok(!ids.includes('not-for-basket'));
  assert.ok(!result.items.some(x => x.categoryKey === 'protein'));
});

test('preferred products rank ahead of other items in their category', () => {
  const result = buildBalancedBasket({ budget: 50000, products: catalogue, preferredProductIds:['garri'] });
  const stapleIds = result.items.filter(x => x.categoryKey === 'staples').map(x => x.productId);
  assert.ok(stapleIds.includes('garri'));
});

test('fractional quantity increments are respected', () => {
  const fractional = catalogue.map(p => p.id === 'spinach' ? { ...p, quantityStep:0.25, minimumQuantity:0.5, maximumQuantity:5, basketMaxQuantity:2 } : p);
  const result = buildBalancedBasket({ budget: 50000, products: fractional });
  const spinach = result.items.find(x => x.productId === 'spinach');
  if (spinach) assert.ok(Math.abs(spinach.quantity / 0.25 - Math.round(spinach.quantity / 0.25)) < 1e-8);
});

test('very small budgets fail clearly when category coverage cannot be met', () => {
  assert.throws(() => buildBalancedBasket({ budget: 1000, products: catalogue, minimumCategories:4 }), /budget is too small|eligible product categories/i);
});

test('empty or invalid inputs are rejected', () => {
  assert.throws(() => buildBalancedBasket({ budget:0, products:catalogue }), /budget greater than zero/i);
  assert.throws(() => buildBalancedBasket({ budget:10000, products:null }), /catalogue is unavailable/i);
});

test('maximum suggestion quantity is never above product maximum or availability', () => {
  const limited = catalogue.map(p => p.id === 'rice' ? { ...p, availableQuantity:1, maximumQuantity:1, basketMaxQuantity:9 } : p);
  const result = buildBalancedBasket({ budget:50000, products:limited, householdSize:10 });
  const rice = result.items.find(x => x.productId === 'rice');
  if (rice) assert.ok(rice.quantity <= 1);
});
