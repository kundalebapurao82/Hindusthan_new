import { INTEGRATION_DB } from './env';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Role } from '@prisma/client';
import { cookieFor, createParty, createUser, prisma, resetDatabase, startServer } from './helpers';
import { buildInvoiceDiscountRows, type InvoiceSnapshot } from '../../src/services/invoicePdfService';

/**
 * End-to-end checks of the enhancement modules against a real PostgreSQL database
 * (migrations applied). Skipped unless INTEGRATION_DATABASE_URL is set.
 */
describe('Enhancements (real database)', { skip: !INTEGRATION_DB && 'INTEGRATION_DATABASE_URL not set' }, () => {
  let srv: Awaited<ReturnType<typeof startServer>>;
  let sa: { id: string; role: Role };
  let admin: { id: string; role: Role };
  let worker: { id: string; role: Role };
  let partyMh: { id: string };
  let partyGoa: { id: string };
  let companyId = '';
  let categoryId = '';

  before(async () => {
    await resetDatabase();
    sa = await createUser('owner', Role.SUPER_ADMIN);
    admin = await createUser('manager', Role.ADMIN);
    worker = await createUser('godown', Role.WORKER);
    partyMh = await createParty('Varsha Garments', 'Maharashtra');
    partyGoa = await createParty('Panaji Fashions', 'Goa');
    const company = await prisma.company.create({ data: { name: 'NEXON' } });
    const category = await prisma.category.create({ data: { name: 'Ladies', sizes: ['32', '34', '36'] } });
    companyId = company.id;
    categoryId = category.id;
    srv = await startServer();
  });

  after(async () => {
    await srv.close();
    await prisma.$disconnect();
  });

  const productBody = (name: string, pricing: Record<string, unknown>) => ({
    company_id: companyId,
    category_id: categoryId,
    name,
    pieces_per_pack: 6,
    hsn_code: '62121000',
    selected_sizes: ['32', '34'],
    colors: ['WHITE'],
    ...pricing,
  });

  // ---------------- Module 2: product pricing ----------------
  it('accepts products with no pricing, MRP only, Mark Down only, both (auto rate) and manual rate', async () => {
    const c = cookieFor(admin);
    const none = await srv.call('POST', '/api/admin/products', c, productBody('P-NONE', {}));
    assert.equal(none.status, 201, JSON.stringify(none.data));
    assert.equal(none.data.product.mrp, null);
    assert.equal(none.data.product.rate, null);

    const mrpOnly = await srv.call('POST', '/api/admin/products', c, productBody('P-MRP', { mrp: 500 }));
    assert.equal(mrpOnly.data.product.mrp, 500);
    assert.equal(mrpOnly.data.product.rate, null);

    const mdOnly = await srv.call('POST', '/api/admin/products', c, productBody('P-MD', { markdown_pct: 20 }));
    assert.equal(mdOnly.data.product.markdown_pct, 20);
    assert.equal(mdOnly.data.product.rate, null);

    const both = await srv.call(
      'POST',
      '/api/admin/products',
      c,
      productBody('P-BOTH', { mrp: 1000, markdown_pct: 20, rate: 999 })
    );
    assert.equal(both.data.product.rate, 800, 'Rate = MRP - Mark Down% overrides a typed rate');
    assert.equal(both.data.product.rate_is_manual, false);

    const manual = await srv.call('POST', '/api/admin/products', c, productBody('P-MAN', { rate: 123.45 }));
    assert.equal(manual.data.product.rate, 123.45);
    assert.equal(manual.data.product.rate_is_manual, true);

    // Changing MRP recalculates; clearing Mark Down keeps a typed manual rate
    const upd = await srv.call('PATCH', `/api/admin/products/${both.data.product.id}`, c, { mrp: 1500 });
    assert.equal(upd.data.product.rate, 1200);
    const upd2 = await srv.call('PATCH', `/api/admin/products/${both.data.product.id}`, c, {
      markdown_pct: null,
      rate: 1100,
    });
    assert.equal(upd2.data.product.rate, 1100);
    assert.equal(upd2.data.product.rate_is_manual, true);

    const neg = await srv.call('POST', '/api/admin/products', c, productBody('P-NEG', { mrp: -5 }));
    assert.equal(neg.status, 400);
    const badMd = await srv.call('POST', '/api/admin/products', c, productBody('P-BADMD', { markdown_pct: 120 }));
    assert.equal(badMd.status, 400);

    // Staff catalog (order creation) lists products without any price as well
    const cat = await srv.call('GET', '/api/catalog-products', cookieFor(worker));
    assert.equal(cat.status, 200, JSON.stringify(cat.data));
    const pNone = cat.data.products.find((p: { name: string }) => p.name === 'P-NONE');
    assert.ok(pNone, 'product with no pricing is orderable');
    assert.equal(pNone.mrp, null);
  });

  /** Creates a TO_BILL order for a party (stock is only deducted when the bill is finalized). */
  async function makeOrder(partyId: string, productName: string, packs: number, stock = 50) {
    const product = await prisma.product.findFirstOrThrow({
      where: { name: productName },
      include: { variants: { orderBy: { size: 'asc' } } },
    });
    for (const v of product.variants) {
      await prisma.productVariant.update({ where: { id: v.id }, data: { stock_packs: stock } });
    }
    const created = await srv.call('POST', '/api/orders', cookieFor(worker), {
      party_id: partyId,
      order_type: 'FRESH',
      items: product.variants.map((v) => ({ variant_id: v.id, ordered_packs: packs })),
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.order.status, 'TO_BILL');
    return { orderId: created.data.order.id as string, product };
  }

  const withPacks = (line: Record<string, unknown>, packs: number, extra: Record<string, unknown> = {}) => ({
    ...line,
    packs,
    qty_pcs: packs * Number(line.pieces_per_pack),
    ...extra,
  });

  // ---------------- Modules 3-7: billing ----------------
  it('edits a bill: quantities, rates, line discounts, multiple discounts, charges, mandatory summary', async () => {
    // P-BOTH rate 1100 (manual), 2 variants x 5 packs x 6 pcs = 60 pcs
    const { orderId, product } = await makeOrder(partyMh.id, 'P-BOTH', 5);
    const c = cookieFor(worker);

    const ws = await srv.call('GET', `/api/orders/${orderId}/bill-workspace`, c);
    assert.equal(ws.status, 200, JSON.stringify(ws.data));
    assert.equal(ws.data.evaluation.tax_type, 'CGST_SGST');
    assert.equal(ws.data.evaluation.place_of_supply, '27-Maharashtra');
    assert.equal(ws.data.evaluation.summary.gross_subtotal, 66000);
    assert.equal(ws.data.gst_slab.threshold, 2500);

    const [l1, l2] = ws.data.draft.lines;
    const draft = {
      ...ws.data.draft,
      lines: [
        withPacks(l1, 5, { rate: 100 }), // 30 pcs x 100 = 3000
        withPacks(l2, 3, { rate: 100, discount_type: 'PERCENT', discount_value: 10 }), // 18 x 100 = 1800 - 180
      ],
      discounts: [
        { name: 'Festival Discount', type: 'PERCENT', value: 10 },
        { name: 'Special Discount', type: 'AMOUNT', value: 500 },
      ],
      charges: [{ name: 'Freight', amount: 100 }],
      payment: { amount_received: 1000, mode: 'UPI', reference: 'UTR123' },
    };
    const prev = await srv.call('POST', `/api/orders/${orderId}/bill/preview`, c, { draft });
    assert.equal(prev.status, 200, JSON.stringify(prev.data));
    const s = prev.data.evaluation.summary;
    // gross 4800, item disc 180 -> 4620; 10% = 462 -> 4158; -500 -> 3658; + freight 100 = 3758 taxable
    assert.equal(s.gross_subtotal, 4800);
    assert.equal(s.item_discount_total, 180);
    assert.equal(s.bill_discount_total, 962);
    assert.equal(s.total_discount, 1142);
    assert.equal(s.taxable_amount, 3758);
    assert.equal(s.cgst_amount, 93.95);
    assert.equal(s.sgst_amount, 93.95);
    assert.equal(s.igst_amount, 0);
    assert.equal(s.grand_total, 3946);
    assert.deepEqual(
      prev.data.evaluation.discounts.map((d: { amount: number }) => d.amount),
      [462, 500]
    );

    // Saved drafts survive reloads
    const saved = await srv.call('PUT', `/api/orders/${orderId}/bill/draft`, c, { draft });
    assert.equal(saved.status, 200);
    const ws2 = await srv.call('GET', `/api/orders/${orderId}/bill-workspace`, c);
    assert.equal(ws2.data.has_saved_draft, true);
    assert.equal(ws2.data.evaluation.summary.grand_total, 3946);

    // Cannot bill more packs than are in stock (50)
    const tooMany = await srv.call('POST', `/api/orders/${orderId}/bill/preview`, c, {
      draft: { ...draft, lines: [withPacks(l1, 51), draft.lines[1]] },
    });
    assert.equal(tooMany.data.evaluation.is_valid, false);
    assert.ok(tooMany.data.evaluation.errors[0].startsWith('Insufficient stock'));

    // Mandatory summary: finalize without the reviewed summary is refused
    const noSummary = await srv.call('POST', `/api/orders/${orderId}/bill`, c, { draft });
    assert.equal(noSummary.status, 400);
    assert.equal(noSummary.data.code, 'SUMMARY_REQUIRED');
    // Summary that does not match the server's recalculation is refused
    const mismatch = await srv.call('POST', `/api/orders/${orderId}/bill`, c, {
      draft,
      confirmed_summary: { ...s, grand_total: s.grand_total - 1 },
    });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.data.code, 'SUMMARY_MISMATCH');

    const stockBefore = await prisma.productVariant.findMany({ where: { product_id: product.id } });
    const fin = await srv.call('POST', `/api/orders/${orderId}/bill`, c, { draft, confirmed_summary: s });
    assert.equal(fin.status, 200, JSON.stringify(fin.data));
    assert.equal(fin.data.sales_invoice.grand_total, 3946);

    // Stock is deducted on billing (5 and 3 packs); the 2 packs short on line 2 go to Pending
    for (const [idx, billed] of [[0, 5], [1, 3]] as const) {
      const v = stockBefore.find((x) => x.id === draft.lines[idx].variant_id)!;
      const vAfter = await prisma.productVariant.findUniqueOrThrow({ where: { id: v.id } });
      assert.equal(vAfter.stock_packs, v.stock_packs - billed);
    }
    const pending = await prisma.pendingOrderItem.findMany({ where: { order_id: orderId } });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].unfulfilled_packs, 2);
    assert.equal(pending[0].party_id, partyMh.id);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
    assert.equal(order.status, 'BILLED');
    assert.equal(order.bill_draft_json, null);
    assert.deepEqual(order.items.map((i) => i.billed_packs).sort(), [3, 5]);

    const inv = await prisma.salesInvoice.findUniqueOrThrow({
      where: { id: fin.data.sales_invoice.id },
      include: { items: true, payments: true },
    });
    assert.equal(inv.calc_version, 2);
    assert.equal(Number(inv.total_discount), 1142);
    assert.equal(Number(inv.taxable_amount), 3758);
    assert.equal(inv.items.length, 2);
    assert.equal(inv.payments.length, 1);
    assert.equal(Number(inv.payments[0].amount), 1000);
    const snap = inv.snapshot_json as unknown as InvoiceSnapshot;
    assert.equal(snap.place_of_supply, '27-Maharashtra');
    assert.deepEqual(
      buildInvoiceDiscountRows(snap).map((r) => r.label),
      ['Item Discounts', 'Festival Discount (10%)', 'Special Discount']
    );

    // Duplicate finalization is impossible
    const again = await srv.call('POST', `/api/orders/${orderId}/bill`, c, { draft, confirmed_summary: s });
    assert.equal(again.status, 409);

    // Invoice PDF renders
    const pdf = await srv.call('GET', `/api/invoices/${inv.id}/pdf`, cookieFor(admin));
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(pdf.data).subarray(0, 4).toString(), '%PDF');

    // Outstanding = 3946 - 1000; overpayment refused; payment recording needs permission
    const workerPay = await srv.call('POST', `/api/invoices/${inv.id}/payments`, c, { amount: 10, mode: 'CASH' });
    assert.equal(workerPay.status, 403);
    const over = await srv.call('POST', `/api/invoices/${inv.id}/payments`, cookieFor(admin), {
      amount: 3000,
      mode: 'CASH',
    });
    assert.equal(over.status, 400);
    const pay = await srv.call('POST', `/api/invoices/${inv.id}/payments`, cookieFor(admin), {
      amount: 946,
      mode: 'CASH',
    });
    assert.equal(pay.status, 201);
    assert.equal(pay.data.balance.balance, 2000);
  });

  it('applies IGST for another state, CGST+SGST for the same state, never both; customer edits need permission', async () => {
    const { orderId } = await makeOrder(partyGoa.id, 'P-MAN', 2); // rate 123.45 manual
    const ws = await srv.call('GET', `/api/orders/${orderId}/bill-workspace`, cookieFor(worker));
    const ev = ws.data.evaluation;
    assert.equal(ev.tax_type, 'IGST');
    assert.equal(ev.place_of_supply, '30-Goa');
    assert.equal(ev.summary.cgst_amount, 0);
    assert.equal(ev.summary.sgst_amount, 0);
    assert.ok(ev.summary.igst_amount > 0);
    // 24 pcs x 123.45 = 2962.80, 5% IGST = 148.14
    assert.equal(ev.summary.taxable_amount, 2962.8);
    assert.equal(ev.summary.igst_amount, 148.14);

    const changed = { ...ws.data.draft, place_of_supply_state: 'Maharashtra' };
    const prev = await srv.call('POST', `/api/orders/${orderId}/bill/preview`, cookieFor(worker), { draft: changed });
    assert.equal(prev.data.evaluation.tax_type, 'CGST_SGST');
    assert.equal(prev.data.evaluation.summary.igst_amount, 0);
    assert.equal(prev.data.evaluation.summary.cgst_amount, 74.07);

    // Worker lacks billing.edit_customer: cannot finalize with a changed place of supply
    const denied = await srv.call('POST', `/api/orders/${orderId}/bill`, cookieFor(worker), {
      draft: changed,
      confirmed_summary: prev.data.evaluation.summary,
    });
    assert.equal(denied.status, 403);

    // Bill as Goa (IGST) as the worker
    const fin = await srv.call('POST', `/api/orders/${orderId}/bill`, cookieFor(worker), {
      draft: ws.data.draft,
      confirmed_summary: ev.summary,
    });
    assert.equal(fin.status, 200, JSON.stringify(fin.data));
    assert.equal(fin.data.sales_invoice.tax_type, 'IGST');

    // No-discount invoice: discount section hidden
    const inv = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: fin.data.sales_invoice.id } });
    assert.deepEqual(buildInvoiceDiscountRows(inv.snapshot_json as unknown as InvoiceSnapshot), []);
  });

  it('refuses to finalize lines without a rate (product with no price)', async () => {
    const { orderId } = await makeOrder(partyMh.id, 'P-NONE', 1);
    const ws = await srv.call('GET', `/api/orders/${orderId}/bill-workspace`, cookieFor(worker));
    assert.equal(ws.data.evaluation.is_valid, false);
    const legacy = await srv.call('POST', `/api/orders/${orderId}/bill`, cookieFor(worker), { discountPct: 0 });
    assert.equal(legacy.status, 400);
    const fixed = {
      ...ws.data.draft,
      lines: ws.data.draft.lines.map((l: Record<string, unknown>) => ({ ...l, rate: 50 })),
    };
    const prev = await srv.call('POST', `/api/orders/${orderId}/bill/preview`, cookieFor(worker), { draft: fixed });
    assert.equal(prev.data.evaluation.is_valid, true);
    const fin = await srv.call('POST', `/api/orders/${orderId}/bill`, cookieFor(worker), {
      draft: fixed,
      confirmed_summary: prev.data.evaluation.summary,
    });
    assert.equal(fin.status, 200);
  });

  // ---------------- Module 9: RBAC ----------------
  it('enforces role permissions on the server and lets Super Admin change them', async () => {
    const w = cookieFor(worker);
    const a = cookieFor(admin);
    const s = cookieFor(sa);

    assert.equal((await srv.call('GET', '/api/admin/stock/products', w)).status, 403);
    assert.equal((await srv.call('POST', '/api/admin/products', w, productBody('X', {}))).status, 403);
    // Workers keep the sales reports they had before; graphs are Admin-only by default
    assert.equal((await srv.call('GET', '/api/reports/sales?preset=today', w)).status, 200);
    assert.equal((await srv.call('GET', '/api/reports/sales-register', w)).status, 200);
    assert.equal((await srv.call('GET', '/api/reports/charts?preset=today', w)).status, 403);
    assert.equal((await srv.call('GET', '/api/credit-notes', w)).status, 403);
    assert.equal((await srv.call('POST', '/api/admin/parties', w, {})).status, 403);
    assert.equal((await srv.call('GET', '/api/admin/backup/status', w)).status, 403);
    assert.equal((await srv.call('GET', '/api/admin/backup/status', a)).status, 200);
    assert.equal((await srv.call('GET', '/api/reports/sales?preset=today', a)).status, 200);
    assert.equal((await srv.call('PUT', '/api/admin/settings/gst', a, {})).status, 403);

    // Admin cannot create Admin / Super Admin accounts (no escalation); Super Admin can
    const mkAdmin = { username: 'admin2', password: 'Secret123', role: 'ADMIN' };
    assert.equal((await srv.call('POST', '/api/admin/users', a, mkAdmin)).status, 403);
    assert.equal((await srv.call('POST', '/api/admin/users', a, { ...mkAdmin, role: 'SUPER_ADMIN' })).status, 403);
    const created = await srv.call('POST', '/api/admin/users', s, mkAdmin);
    assert.equal(created.status, 201);
    // Admin cannot change roles; Super Admin can, and the user's sessions are revoked
    assert.equal(
      (await srv.call('PATCH', `/api/admin/users/${created.data.user.id}/role`, a, { role: 'SUPER_ADMIN' })).status,
      403
    );
    const promoted = await srv.call('PATCH', `/api/admin/users/${worker.id}/role`, s, { role: 'WORKER' });
    assert.equal(promoted.status, 200);
    // Super Admin cannot demote themselves
    assert.equal((await srv.call('PATCH', `/api/admin/users/${sa.id}/role`, s, { role: 'ADMIN' })).status, 403);
    // Admin's user list never shows admins
    const adminList = await srv.call('GET', '/api/admin/users', a);
    assert.ok(adminList.data.users.every((u: { role: string }) => u.role === 'WORKER'));
    // Super Admin still signs in after the role migration
    const login = await fetch(`${srv.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'Passw0rd!' }),
    });
    assert.equal(login.status, 200);
  });

  // ---------------- Module 12: credit notes ----------------
  it('creates partial and full credit notes, blocks over-crediting, reverses GST, restocks and cancels', async () => {
    const inv = await prisma.salesInvoice.findFirstOrThrow({
      where: { tax_type: 'IGST' },
      include: { items: true },
    });
    const a = cookieFor(admin);
    const cre = await srv.call('GET', `/api/credit-notes/invoice/${inv.id}/creditable`, a);
    assert.equal(cre.status, 200);
    const [it1, it2] = cre.data.items;
    assert.equal(it1.remaining_packs, 2);

    const variant = await prisma.productVariant.findUniqueOrThrow({ where: { id: inv.items[0].variant_id! } });
    const partial = await srv.call('POST', '/api/credit-notes', a, {
      invoice_id: inv.id,
      reason: 'PRODUCT_RETURN',
      restock: true,
      items: [{ invoice_item_id: it1.id, packs: 1 }],
    });
    assert.equal(partial.status, 201, JSON.stringify(partial.data));
    const cn1 = partial.data.credit_note;
    assert.equal(cn1.credit_note_no, 'CN/1/26-27');
    assert.equal(cn1.tax_type, 'IGST');
    // 6 pcs x 123.45 = 740.70 taxable, 5% IGST = 37.04
    assert.equal(cn1.taxable_amount, 740.7);
    assert.equal(cn1.igst_amount, 37.04);
    assert.equal(cn1.cgst_amount, 0);
    const vAfter = await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    assert.equal(vAfter.stock_packs, variant.stock_packs + 1);

    // Same returned quantity cannot be credited twice
    const dup = await srv.call('POST', '/api/credit-notes', a, {
      invoice_id: inv.id,
      reason: 'PRODUCT_RETURN',
      items: [{ invoice_item_id: it1.id, packs: 2 }],
    });
    assert.equal(dup.status, 400);

    // Value credit (rate adjustment) cannot exceed what is left on the line
    const tooMuch = await srv.call('POST', '/api/credit-notes', a, {
      invoice_id: inv.id,
      reason: 'RATE_ADJUSTMENT',
      items: [{ invoice_item_id: it2.id, amount: it2.taxable_amount + 1 }],
    });
    assert.equal(tooMuch.status, 400);

    // Full credit of what remains
    const full = await srv.call('POST', '/api/credit-notes', a, {
      invoice_id: inv.id,
      reason: 'ORDER_CANCELLATION',
      items: [
        { invoice_item_id: it1.id, packs: 1 },
        { invoice_item_id: it2.id, packs: 2 },
      ],
    });
    assert.equal(full.status, 201, JSON.stringify(full.data));
    const bal = await srv.call('GET', `/api/invoices/${inv.id}/payments`, a);
    assert.equal(bal.data.balance.balance, 0);
    assert.equal(bal.data.balance.status, 'CREDITED');
    const nothingLeft = await srv.call('POST', '/api/credit-notes', a, {
      invoice_id: inv.id,
      reason: 'OTHER',
      items: [{ invoice_item_id: it2.id, amount: 1 }],
    });
    assert.equal(nothingLeft.status, 400);

    // Admin cannot cancel by default; Super Admin can (restock reversed)
    assert.equal((await srv.call('POST', `/api/credit-notes/${cn1.id}/cancel`, a, { reason: 'wrong' })).status, 403);
    const cancelled = await srv.call('POST', `/api/credit-notes/${cn1.id}/cancel`, cookieFor(sa), {
      reason: 'Entered twice',
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.credit_note.status, 'CANCELLED');
    const vBack = await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    assert.equal(vBack.stock_packs, variant.stock_packs);
    // The original invoice is untouched
    const invAfter = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    assert.equal(Number(invAfter.grand_total), Number(inv.grand_total));

    const pdf = await srv.call('GET', `/api/credit-notes/${cn1.id}/pdf`, a);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(pdf.data).subarray(0, 4).toString(), '%PDF');

    // Credit notes are linked to the party and can be filtered by it
    const goaNotes = await srv.call('GET', `/api/credit-notes?partyId=${partyGoa.id}`, a);
    assert.equal(goaNotes.status, 200);
    assert.equal(goaNotes.data.credit_notes.length, 2);
    assert.ok(goaNotes.data.credit_notes.every((n: { party_id: string }) => n.party_id === partyGoa.id));
    const mhNotes = await srv.call('GET', `/api/credit-notes?partyId=${partyMh.id}`, a);
    assert.equal(mhNotes.data.credit_notes.length, 0);
    // Workers cannot create credit notes by default
    assert.equal(
      (await srv.call('POST', '/api/credit-notes', cookieFor(worker), { invoice_id: inv.id })).status,
      403
    );
  });

  // ---------------- Modules 10-11: reports ----------------
  it('reports sales net of credit notes with filters, exports and chart data', async () => {
    const a = cookieFor(admin);
    const rep = await srv.call('GET', '/api/reports/sales?preset=today', a);
    assert.equal(rep.status, 200, JSON.stringify(rep.data));
    const invoices = await prisma.salesInvoice.findMany();
    const credits = await prisma.creditNote.findMany({ where: { status: 'ACTIVE' } });
    const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x * 100, 0)) / 100;
    assert.equal(rep.data.kpis.total_bills, invoices.length);
    assert.equal(rep.data.kpis.total_sales, sum(invoices.map((i) => Number(i.grand_total))));
    assert.equal(rep.data.kpis.credit_notes_total, sum(credits.map((c) => Number(c.total_amount))));
    assert.equal(
      rep.data.kpis.net_sales,
      Math.round(
        (sum(invoices.map((i) => Number(i.taxable_amount))) - sum(credits.map((c) => Number(c.taxable_amount)))) * 100
      ) / 100
    );
    assert.equal(rep.data.kpis.amount_received, 1946);
    assert.ok(rep.data.by_party.length >= 2);
    assert.ok(rep.data.by_product.length >= 1);
    assert.equal(rep.data.by_date.length, 1);

    // Party filter
    const goaOnly = await srv.call('GET', `/api/reports/sales?preset=today&partyId=${partyGoa.id}`, a);
    assert.equal(goaOnly.data.kpis.total_bills, 1);
    // The ₹778 partial credit note was cancelled, so only the ₹2,333 one still reduces sales
    assert.equal(goaOnly.data.kpis.total_sales, 3111);
    assert.equal(goaOnly.data.kpis.credit_notes_total, 2333);
    assert.equal(goaOnly.data.kpis.net_sales_incl_gst, 778, 'cancelled credit notes are not netted');

    // Yesterday has no data
    const y = await srv.call('GET', '/api/reports/sales?preset=yesterday', a);
    assert.equal(y.data.kpis.total_bills, 0);
    // Custom range validation
    assert.equal((await srv.call('GET', '/api/reports/sales?preset=custom&from=2026-12-10', a)).status, 400);

    const csv = await srv.call('GET', '/api/reports/sales/export?preset=today&format=csv', a);
    assert.equal(csv.status, 200);
    const text = Buffer.from(csv.data).toString('utf8');
    assert.ok(text.includes('Sales by Product'));
    const pdf = await srv.call('GET', '/api/reports/sales/export?preset=today&format=pdf', a);
    assert.equal(Buffer.from(pdf.data).subarray(0, 4).toString(), '%PDF');

    const charts = await srv.call('GET', '/api/reports/charts?preset=this_month', a);
    assert.equal(charts.status, 200);
    assert.equal(charts.data.monthly.length, 12);
    assert.ok(charts.data.daily.length >= 1);

    // The existing Reports tabs still work next to the new ones
    const reg = await srv.call('GET', '/api/reports/sales-register', a);
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
  });

  it('keeps the original bill flow working with the legacy { discountPct } payload', async () => {
    const { orderId } = await makeOrder(partyMh.id, 'P-MRP', 1); // MRP 500, no mark down -> rate 500
    const res = await srv.call('POST', `/api/orders/${orderId}/bill`, cookieFor(worker), { discountPct: 10 });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    // 12 pcs x 500 = 6000 - 10% = 5400 + 5% GST = 5670
    assert.equal(res.data.sales_invoice.grand_total, 5670);
  });

  it('adds a product that was not on the order while billing, and blocks billing beyond stock under lock', async () => {
    const { orderId } = await makeOrder(partyMh.id, 'P-MRP', 1, 3); // stock 3 packs per size
    const extra = await prisma.product.findFirstOrThrow({ where: { name: 'P-MAN' }, include: { variants: true } });
    const extraVariant = extra.variants[0];
    await prisma.productVariant.update({ where: { id: extraVariant.id }, data: { stock_packs: 4 } });
    const c = cookieFor(worker);

    const info = await srv.call('GET', `/api/orders/${orderId}/bill/variants/${extraVariant.id}`, c);
    assert.equal(info.status, 200, JSON.stringify(info.data));
    assert.equal(info.data.item.in_order, false);
    assert.equal(info.data.item.available_packs, 4);
    assert.equal(info.data.item.default_rate, 123.45);

    const ws = await srv.call('GET', `/api/orders/${orderId}/bill-workspace`, c);
    const draft = {
      ...ws.data.draft,
      lines: [
        ...ws.data.draft.lines,
        {
          variant_id: extraVariant.id,
          packs: 2,
          pieces_per_pack: 6,
          qty_pcs: 12,
          rate: 123.45,
          mrp: null,
          markdown_pct: null,
        },
      ],
    };
    const prev = await srv.call('POST', `/api/orders/${orderId}/bill/preview`, c, { draft });
    assert.equal(prev.data.evaluation.is_valid, true, JSON.stringify(prev.data.evaluation.errors));
    assert.equal(prev.data.evaluation.lines.length, 3);

    // Someone else takes the stock before this bill is finalized -> 409, nothing changes
    await prisma.productVariant.update({ where: { id: extraVariant.id }, data: { stock_packs: 1 } });
    const blocked = await srv.call('POST', `/api/orders/${orderId}/bill`, c, {
      draft,
      confirmed_summary: prev.data.evaluation.summary,
    });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status, 'TO_BILL');

    await prisma.productVariant.update({ where: { id: extraVariant.id }, data: { stock_packs: 4 } });
    const fin = await srv.call('POST', `/api/orders/${orderId}/bill`, c, {
      draft,
      confirmed_summary: prev.data.evaluation.summary,
    });
    assert.equal(fin.status, 200, JSON.stringify(fin.data));
    const items = await prisma.salesInvoiceItem.findMany({ where: { invoice_id: fin.data.sales_invoice.id } });
    assert.equal(items.length, 3);
    const after = await prisma.productVariant.findUniqueOrThrow({ where: { id: extraVariant.id } });
    assert.equal(after.stock_packs, 2);
    // An added row is not a shortfall: nothing goes to Pending for it
    const pend = await prisma.pendingOrderItem.findMany({ where: { order_id: orderId } });
    assert.equal(pend.length, 0);
  });

  it('dispatches a billed order (3rd step) and keeps the invoice unchanged', async () => {
    const billed = await prisma.order.findFirstOrThrow({ where: { status: 'BILLED' }, include: { sales_invoice: true } });
    const res = await srv.call('POST', `/api/fulfillment/orders/${billed.id}/dispatch`, cookieFor(worker), {
      shipping_date: '2026-12-16',
      no_of_parcels: 2,
      transport_name: 'VRL',
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const inv = await prisma.salesInvoice.findUniqueOrThrow({ where: { order_id: billed.id } });
    assert.equal(Number(inv.grand_total), Number(billed.sales_invoice!.grand_total));
  });
});
