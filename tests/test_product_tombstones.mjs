import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../site/app.js', import.meta.url), 'utf8');

function runSeed({ products, entries, deletedNames = [] }) {
  let storedProducts = structuredClone(products);
  let storedDeletedNames = [...deletedNames];
  let dirty = [];
  let syncCalls = 0;
  const context = {
    localStorage: {
      getItem(key) {
        if (key === 'sn_products') return JSON.stringify(storedProducts);
        if (key === 'sn_deleted_product_names') return JSON.stringify(storedDeletedNames);
        return null;
      },
      setItem(key, value) {
        if (key === 'sn_products') storedProducts = JSON.parse(value);
        if (key === 'sn_deleted_product_names') storedDeletedNames = JSON.parse(value);
        if (key === 'sn_dirty_products') dirty = JSON.parse(value);
      },
    },
    loadEntries: () => entries,
    loadProducts: () => structuredClone(storedProducts),
    saveProducts: list => { storedProducts = structuredClone(list); },
    markDirtyProduct: id => { if (!dirty.includes(id)) dirty.push(id); },
    syncSoon: () => { syncCalls++; },
    nowIso: () => '2026-12-25T00:00:00.000Z',
    uid: () => 'new-product-id',
    String, Number, Set, Object, Array,
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function seedProductsFromEntries()'), source.indexOf('\n/* writable note')), context);
  context.seedProductsFromEntries();
  return { products: storedProducts, deletedNames: storedDeletedNames, dirty, syncCalls };
}

test('deleted catalog item is not recreated from old sales entries', () => {
  const result = runSeed({
    products: [{ id: 'p1', name: 'Kopi', price: 12000, created_at: '2026-01-01', updated_at: '2026-12-24', deleted: 1 }],
    entries: [{ item: 'Kopi', price: 12000, deleted: 0 }],
  });
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].deleted, 1);
  assert.deepEqual(result.dirty, []);
  assert.equal(result.syncCalls, 0);
});

test('duplicate case-insensitive deleted product names do not recreate a catalog item', () => {
  const result = runSeed({
    products: [{ id: 'p1', name: 'KOPI', price: 12000, created_at: '2026-01-01', updated_at: '2026-12-24', deleted: 1 }],
    entries: [{ item: 'Kopi', price: 12000, deleted: 0 }],
  });
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].deleted, 1);
});

test('permanently deleted name is not recreated from old sales entries', () => {
  const result = runSeed({
    products: [],
    entries: [{ item: 'Kopi', price: 12000, deleted: 0 }],
    deletedNames: ['kopi'],
  });
  assert.equal(result.products.length, 0);
  assert.equal(result.syncCalls, 0);
});

test('missing catalog item is seeded from an old sale entry', () => {
  const result = runSeed({
    products: [],
    entries: [{ item: 'Teh', price: 5000, deleted: 0 }],
  });
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].name, 'Teh');
  assert.equal(result.products[0].deleted, 0);
  assert.deepEqual(result.dirty, ['new-product-id']);
  assert.equal(result.syncCalls, 1);
});
