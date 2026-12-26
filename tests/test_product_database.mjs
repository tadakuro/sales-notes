import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const workerSource = await readFile(new URL('../worker/worker.js', import.meta.url), 'utf8');
const workerCode = workerSource.replace('export default', 'globalThis.worker =');

function mockDb(existingProducts = []) {
  const products = new Map(existingProducts.map(p => [p.id, { ...p }]));
  const db = {
    prepare(sql) {
      return {
        sql, params: [],
        bind(...params) { this.params = params; return this; },
        async run() {
          if (this.sql.includes('INSERT INTO products')) {
            const [id, name, price, created_at, updated_at, deleted] = this.params;
            const cur = products.get(id);
            if (!cur || updated_at > cur.updated_at) products.set(id, { id, name, price, created_at, updated_at, deleted });
          }
          if (this.sql.includes('DELETE FROM products')) products.delete(this.params[0]);
          return { success: true };
        },
        async all() {
          if (this.sql.includes('FROM products')) return { results: [...products.values()] };
          return { results: [] };
        },
      };
    },
    async batch(stmts) { for (const stmt of stmts) await stmt.run(); },
    products,
  };
  return db;
}

async function request(method, path, body, db) {
  const context = { URL, Response, JSON, String, Number, Math, Date, Array, Object };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(workerCode, context);
  const req = new Request('https://unit.test' + path, {
    method,
    headers: { Authorization: 'Bearer test-key', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return context.worker.fetch(req, { SITE_KEY: 'test-key', DB: db });
}

test('permanent deletion removes product row and it is absent from subsequent sync pulls', async () => {
  const db = mockDb([{ id: 'p1', name: 'Kopi', price: 12000, created_at: '2026-01-01', updated_at: '2026-01-01', deleted: 0 }]);
  const response = await request('POST', '/api/push', { delete_products: ['p1'] }, db);
  assert.equal(response.status, 200);
  assert.equal(db.products.has('p1'), false);
  const pulled = await request('GET', '/api/pull?since=1970-01-01T00:00:00Z', null, db);
  assert.equal(pulled.status, 200);
  assert.deepEqual((await pulled.json()).products, []);
});

test('normal product update remains synced normally', async () => {
  const db = mockDb();
  const response = await request('POST', '/api/push', {
    products: [{ id: 'p2', name: 'Teh', price: 5000, created_at: '2026-01-01', updated_at: '2026-12-25', deleted: 0 }],
  }, db);
  assert.equal(response.status, 200);
  assert.equal(db.products.has('p2'), true);
});
