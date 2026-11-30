/**
 * Contract tests for continentept-mcp (no Continente login needed, safe for CI).
 *
 * - upstream-tools.json is the reviewed snapshot of tools/list (names, input and output schemas) of the
 *   latest continentept-mcp version Cesto supports; upstream-tools-<version>.json keeps older versions an
 *   add-on may still pin. The Continente MCP add-on runs the live check against the installed package
 *   (Cesto no longer installs it); pinned.test.ts checks Cesto against the version that add-on pins.
 * - fixtures/ holds recorded, anonymised results; each must validate against its tool's output schema,
 *   and each adapter in src/mcp/upstream.ts is checked against them.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWED_TOOLS, FORBIDDEN_TOOL, MUTATING_TOOLS, READ_TOOLS, isForbidden } from '../../src/mcp/tools.js';
import { ContinenteMcp, MutationBlockedError, TestModeGuard, CartWriter } from '../../src/mcp/continente.js';
import * as up from '../../src/mcp/upstream.js';
import { quantityInCart } from '../../src/basket.js';
import { diff, normalise } from './snapshot.mjs';
import { FIXTURES, Replay, SNAPSHOTS, cestoCalls, fixturesFor, fx, raw, snapshot, validator as validatorIn } from './support.js';

const validator = (name: string, kind: 'inputSchema' | 'outputSchema') => validatorIn(snapshot, name, kind);

describe('upstream tool snapshot', () => {
  it('allowlists 11 read and 4 cart tools; every other upstream tool is forbidden', () => {
    expect(READ_TOOLS).toHaveLength(11);
    expect(MUTATING_TOOLS).toHaveLength(4);
    for (const snap of SNAPSHOTS) {
      const names = snap.tools.map(t => t.name);
      for (const name of ALLOWED_TOOLS) expect(names, `${name} in ${snap.version}`).toContain(name);
      for (const name of names.filter(n => !ALLOWED_TOOLS.includes(n))) expect(isForbidden(name), `${name} in ${snap.version}`).toBe(true);
    }
  });
  it('1.0.0 has the tools and input schemas of 0.16.1; output schemas differ only by the product_unavailable error code', () => {
    expect(snapshot.version).toBe('1.0.0');
    expect(SNAPSHOTS.map(s => s.version)).toEqual(['1.0.0', '0.13.0', '0.15.0', '0.16.1']);
    const v0161 = SNAPSHOTS.find(s => s.version === '0.16.1')!;
    const d = diff(v0161.tools, snapshot.tools);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
    expect(d.changed.every(c => c.parts.join() === 'outputSchema')).toBe(true);
    const without = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (Array.isArray(x) ? x.filter(y => y !== 'product_unavailable') : x)));
    expect(without(snapshot.tools)).toEqual(without(v0161.tools));
    expect(JSON.stringify(v0161.tools)).not.toContain('product_unavailable');
  });
  it('0.16.1 has exactly the tools and schemas of 0.15.0 (only descriptions changed)', () => {
    const v0161 = SNAPSHOTS.find(s => s.version === '0.16.1')!;
    expect(diff(SNAPSHOTS.find(s => s.version === '0.15.0')!.tools, v0161.tools)).toEqual({ added: [], removed: [], changed: [] });
  });
  it('0.15.0 adds and removes no tool compared with 0.13.0; the coupon tools stay forbidden', () => {
    const d = diff(SNAPSHOTS.find(s => s.version === '0.13.0')!.tools, SNAPSHOTS.find(s => s.version === '0.15.0')!.tools);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
    for (const name of ['list_coupons', 'set_cart_coupons']) { expect(FORBIDDEN_TOOL.test(name), name).toBe(true); expect(ALLOWED_TOOLS).not.toContain(name); }
  });
  it('has an input and an output schema for every tool', () => {
    for (const t of SNAPSHOTS.flatMap(x => x.tools)) {
      expect(t.inputSchema, t.name).toBeTypeOf('object');
      expect(t.outputSchema, t.name).toBeTypeOf('object');
    }
  });
  it('a new upstream tool is reported and stays forbidden until reviewed', () => {
    const live = [...snapshot.tools, { name: 'create_order', inputSchema: {}, outputSchema: {} }, { name: 'list_stores', inputSchema: {}, outputSchema: {} }];
    const d = diff(snapshot.tools, normalise(live));
    expect(d.added).toEqual(['create_order', 'list_stores']);
    expect(FORBIDDEN_TOOL.test('create_order')).toBe(true);
    expect(isForbidden('create_order')).toBe(true);
    expect(isForbidden('list_stores')).toBe(true);
  });
  it('a removed tool or a changed schema is reported', () => {
    const live = snapshot.tools.filter(t => t.name !== 'get_order').map(t => t.name === 'get_cart' ? { ...t, outputSchema: { type: 'object' } } : t);
    const d = diff(snapshot.tools, normalise(live));
    expect(d.removed).toEqual(['get_order']);
    expect(d.changed).toEqual([{ name: 'get_cart', parts: ['outputSchema'] }]);
    expect(diff(snapshot.tools, normalise(snapshot.tools))).toEqual({ added: [], removed: [], changed: [] });
  });
  it('ignores description text changes', () => {
    const live = snapshot.tools.map(t => ({ ...t, description: 'reworded', inputSchema: { ...t.inputSchema, description: 'reworded' } }));
    expect(diff(snapshot.tools, normalise(live))).toEqual({ added: [], removed: [], changed: [] });
  });
});

describe('recorded fixtures', () => {
  it('cover every allowlisted tool with at least one success fixture', () => {
    for (const name of ALLOWED_TOOLS) expect(FIXTURES.some(f => f.startsWith(`${name}.`) && fx(f).status !== 'error'), name).toBe(true);
  });
  it.each(SNAPSHOTS.flatMap(s => fixturesFor(s.version).map(f => [s.version, f] as const)))('%s: %s validates against the upstream output schema', (version, file) => {
    const [name] = file.split('.');
    expect(ALLOWED_TOOLS, file).toContain(name);
    const validate = validatorIn(SNAPSHOTS.find(s => s.version === version)!, name, 'outputSchema');
    const ok = validate(JSON.parse(raw(file)));
    expect(ok, JSON.stringify(validate.errors?.slice(0, 3))).toBe(true);
  });
  it('the 0.15.0-only fixtures really are new (0.13.0 rejects them); each ~0.13.0 fixture is the old shape (0.15.0 rejects it)', () => {
    const v013 = SNAPSHOTS.find(s => s.version === '0.13.0')!;
    for (const f of ['search_products.dose', 'get_product.take_pay']) expect(validatorIn(v013, f.split('.')[0]!, 'outputSchema')(JSON.parse(raw(f))), f).toBe(false);
    const old = FIXTURES.filter(f => f.endsWith('~0.13.0'));
    expect(old.length).toBeGreaterThanOrEqual(10);
    for (const f of old) {
      expect(FIXTURES, f).toContain(f.replace(/~0\.13\.0$/, ''));
      expect(validatorIn(snapshot, f.split('.')[0]!, 'outputSchema')(JSON.parse(raw(f))), f).toBe(false);
    }
  });
  it('the 1.0.0-only fixtures really are new (0.16.1 rejects product_unavailable)', () => {
    const v0161 = SNAPSHOTS.find(s => s.version === '0.16.1')!;
    for (const f of ['add_cart_item.product_unavailable', 'set_cart_item_quantity.product_unavailable']) {
      expect(validatorIn(v0161, f.split('.')[0]!, 'outputSchema')(JSON.parse(raw(f))), f).toBe(false);
      expect(validatorIn(snapshot, f.split('.')[0]!, 'outputSchema')(JSON.parse(raw(f))), f).toBe(true);
    }
  });
  it('the adapters read the 0.13.0 and the 0.15.0 shape of each case alike', () => {
    for (const f of FIXTURES.filter(x => x.endsWith('~0.13.0'))) {
      const [a, b] = [fx(f), fx(f.replace(/~0\.13\.0$/, ''))];
      const strip = (ps: unknown[]) => JSON.parse(JSON.stringify(ps, (k, v) => (k === 'takePay' ? undefined : v)));
      expect(strip(up.productsOf(a)), f).toEqual(strip(up.productsOf(b)));
      expect(up.isNotAuthenticated(a), f).toBe(up.isNotAuthenticated(b));
      expect(up.productOf(a)?.productId, f).toBe(up.productOf(b)?.productId);
    }
  });
  it("the Continente MCP add-on's own sign-in error (1.0.4) reads as signed out", () => {
    expect(up.isNotAuthenticated(fx('get_cart.not_authenticated_ha'))).toBe(true);
  });
  it('are anonymised: no e-mail, phone, IP, personal host, token or real order data', () => {
    for (const file of FIXTURES) {
      const text = raw(file);
      expect(text, file).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(text, file).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
      expect(text, file).not.toMatch(/\b9\d{8}\b|\+351/);
      expect(text, file).not.toMatch(/token|csrf|dwsid|"password"\s*:/i);
      expect(text, file).not.toMatch(/"[A-Za-z0-9+/_=-]{32,}"/);
      for (const host of text.match(/https?:\/\/[^/"]+/g) ?? []) expect(['https://www.continente.pt', 'https://github.com'], `${file}: ${host}`).toContain(host);
      for (const id of text.match(/"productId": "(\d+)"/g) ?? []) expect(id, file).toMatch(/"20000\d\d"/);
    }
  });
});

describe('adapters (src/mcp/upstream.ts) on recorded shapes', () => {
  it('search_products → products', () => {
    const products = up.productsOf(fx('search_products.success'));
    expect(products.map(p => p.productId)).toEqual(['2000001', '2000002', '2000003']);
    expect(products[0]).toMatchObject({ name: 'Leite UHT Meio-Gordo', price: { amount: { currency: 'EUR', minorUnits: 103 }, per: 'item' }, favorite: true, availability: 'available' });
    expect(products[2].promotions?.[0]).toMatchObject({ kind: 'multi_buy', bundle: { quantity: 3 } });
    expect(up.productsOf(fx('search_products.empty'))).toEqual([]);
  });
  it('get_product → product with sale rules, null on an error', () => {
    expect(up.productOf(fx('get_product.success'))).toMatchObject({ productId: '2000001', saleRules: { status: 'available', rules: { saleUnit: 'un' } } });
    expect(up.productOf(fx('get_product.kg'))?.saleRules?.rules?.saleUnit).toBe('kg');
    expect(up.productOf(fx('get_product.not_found'))).toBeNull();
  });
  it('list_favorites and list_frequently_bought_products', () => {
    expect(up.favoritesOf(fx('list_favorites.success')).map(p => p.productId)).toEqual(['2000001']);
    expect(up.frequentOf(fx('list_frequently_bought_products.success'))).toMatchObject([{ productId: '2000001', orders: 4 }, { productId: '2000002', orders: 3 }]);
    expect(up.favoritesOf(fx('list_favorites.not_authenticated'))).toEqual([]);
  });
  it('get_cart → product lines with numeric quantities; bags left out; unreadable quantity is null', () => {
    const items = up.cartItems(fx('get_cart.success'));
    expect(items).toEqual([{ productId: '2000001', quantity: 6 }, { productId: '2000002', quantity: 1.2 }, { productId: '2000004', quantity: null }]);
    expect(quantityInCart(items, '2000001')).toBe(6);
    expect(quantityInCart(items, '2000004')).toBeNull();
    expect(quantityInCart(items, '2000009')).toBe(0);
    expect(up.cartItems(fx('get_cart.empty'))).toEqual([]);
  });
  it('preview_cart_changes → problems list (unavailable and refused lines) and estimated cost', () => {
    const r = fx('preview_cart_changes.success');
    expect(up.previewProblems(r)).toEqual([
      { product_id: '2000003', name: 'Atum em Óleo Vegetal', availability: 'unavailable', error_key: null },
      { product_id: '2000005', name: null, availability: null, error_key: 'error.sale_rules_unknown' },
    ]);
    expect(up.previewProblems(r)).toHaveLength((r.data as { problems: number }).problems);
    expect(up.estimatedCostOf(r)).toEqual({ currency: 'EUR', minorUnits: 824 });
    expect(up.previewProblems(fx('preview_cart_changes.not_authenticated'))).toEqual([]);
  });
  it('cart mutations → outcome', () => {
    expect(up.mutationOutcome(fx('add_cart_item.success'))).toBe('confirmed');
    expect(up.mutationOutcome(fx('set_cart_item_quantity.success'))).toBe('confirmed');
    expect(up.mutationOutcome(fx('remove_cart_item.success'))).toBe('confirmed');
    expect(up.mutationOutcome(fx('clear_cart.success'))).toBe('confirmed');
    expect(up.mutationOutcome(fx('set_cart_item_quantity.unknown'))).toBe('unknown');
    // 0.13.0: recovery may point at list_coupons; the outcome is still unknown and Cesto only reads the cart.
    expect(up.mutationOutcome(fx('set_cart_item_quantity.unknown_coupons'))).toBe('unknown');
    expect(up.mutationOutcome(fx('set_cart_item_quantity.not_applied'))).toBe('not_applied');
    // 1.0.0: an unavailable product is refused before anything is sent; a refusal carries the website's reason.
    expect(up.mutationOutcome(fx('add_cart_item.product_unavailable'))).toBe('not_applied');
    expect(up.mutationOutcome(fx('set_cart_item_quantity.product_unavailable'))).toBe('not_applied');
    expect(up.mutationOutcome(fx('set_cart_item_quantity.rejected'))).toBe('not_applied');
    expect(up.isNotAuthenticated(fx('set_cart_item_quantity.product_unavailable'))).toBe(false);
    expect(up.mutationOutcome({ status: 'success', data: {} })).toBe('unknown');
    expect(up.mutationOutcome({ status: 'success', simulated: true })).toBe('simulated');
  });
  it('login/session states', () => {
    expect(up.sessionStateOf(fx('get_session_status.authenticated'))).toBe('authenticated');
    expect(up.sessionStateOf(fx('get_session_status.unauthenticated'))).toBe('unauthenticated');
    for (const f of ['get_cart', 'list_favorites', 'preview_cart_changes', 'list_frequently_bought_products', 'set_cart_item_quantity']) {
      expect(up.isNotAuthenticated(fx(`${f}.not_authenticated`)), f).toBe(true);
      expect(up.sessionStateOf(fx(`${f}.not_authenticated`)), f).toBe('unauthenticated');
    }
    expect(up.isNotAuthenticated(fx('get_cart.success'))).toBe(false);
  });
});

describe('our calls match the upstream input schemas', () => {
  it.each(SNAPSHOTS.map(s => s.version))('every ContinenteMcp and CartWriter call sends arguments continentept-mcp %s accepts', async version => {
    const calls = await cestoCalls();
    expect([...new Set(calls.map(c => c.name))].sort()).toEqual([...ALLOWED_TOOLS].sort());
    for (const c of calls) {
      const validate = validatorIn(SNAPSHOTS.find(s => s.version === version)!, c.name, 'inputSchema');
      expect(validate(c.args), `${c.name}: ${JSON.stringify(validate.errors?.slice(0, 2))}`).toBe(true);
    }
  });
});

describe('session tracking and test mode on recorded results', () => {
  it('ContinenteMcp flags the session invalid on not_authenticated and valid again on success', async () => {
    const replay = new Replay({ get_cart: 'get_cart.not_authenticated' });
    const mcp = new ContinenteMcp(replay);
    const seen: boolean[] = [];
    mcp.on('session', v => seen.push(v));
    await mcp.getCart();
    expect(mcp.sessionValid).toBe(false);
    await mcp.searchProducts({ query: 'leite' });
    expect(seen).toEqual([false, true]);
  });
  it('an upstream error that is not about the session keeps the session state', async () => {
    const mcp = new ContinenteMcp(new Replay({ get_product: 'get_product.not_found' }));
    await mcp.getCart();
    await mcp.getProduct('2000099');
    expect(mcp.sessionValid).toBe(true);
  });
  it('test mode never reaches the real cart tools', async () => {
    const replay = new Replay({});
    const guard = new TestModeGuard(replay, () => true);
    for (const t of MUTATING_TOOLS) await expect(guard.callTool(t, {})).rejects.toBeInstanceOf(MutationBlockedError);
    const cart = new CartWriter(new ContinenteMcp(guard), () => true);
    expect(up.mutationOutcome(await cart.setQuantity('2000001', 2))).toBe('simulated');
    expect(replay.calls).toEqual([]);
  });
});
