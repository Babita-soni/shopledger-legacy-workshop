const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billOrder(items, coupon = '') {
  const db = { nextOrderId: 1, orders: [] };
  return orders.add(db, {
    ...pricing.computeTotals(items, coupon),
    date: '28/11/2026',
    items,
    coupon
  });
}

function billMixedGstOrder() {
  return billOrder([
    { id: 1, name: 'Rice', hsn: '1006', price: 500, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ], 'SAVE10');
}

test('invoice agrees with the billed total, discount, and GST breakdown on a mixed-rate order', () => {
  const order = billMixedGstOrder();
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(
    [figures.subtotal, figures.discount, figures.tax, figures.total],
    [2000, 150, 157.25, 2007.25]
  );
  assert.deepEqual([figures.cgst, figures.sgst], [78.63, 78.62]);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 46.25],
    [12, 111]
  ]);
});

test('billed totals use capped discounts and apply each HSN rate after discount', () => {
  const order = billMixedGstOrder();
  assert.deepEqual(
    { subtotal: order.subtotal, discount: order.discount, tax: order.tax, total: order.total },
    { subtotal: 2000, discount: 150, tax: 157.25, total: 2007.25 }
  );
  const billed = pricing.computeTotals(order.items, order.coupon);
  assert.deepEqual(billed.lines.map(({ gstPercent, discount, taxable, tax }) =>
    ({ gstPercent, discount, taxable, tax })), [
    { gstPercent: 5, discount: 75, taxable: 925, tax: 46.25 },
    { gstPercent: 12, discount: 75, taxable: 925, tax: 111 }
  ]);
  assert.deepEqual([billed.cgst, billed.sgst], [78.63, 78.62]);
});

test('invoice sums rounded line GST using the checkout rounding rules', () => {
  const order = billOrder([
    { id: 1, name: 'Item A', price: 0.03, qty: 1 },
    { id: 2, name: 'Item B', price: 0.03, qty: 1 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.deepEqual([order.tax, order.total], [0.02, 0.08]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.08]);
});

test('printable invoice shows billed GST, its split, and the billed total', () => {
  const html = invoice.render(billMixedGstOrder());
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">\u20b9157\.25/);
  assert.match(html, /CGST<\/td><td class="r">\u20b978\.63/);
  assert.match(html, /SGST<\/td><td class="r">\u20b978\.62/);
  assert.match(html, /Invoice Total<\/td><td class="r">\u20b92007\.25/);
});

test('invoice preserves historical billed figures when the line GST cannot be reconstructed', () => {
  const order = { ...billMixedGstOrder(), discount: 0, tax: 360, total: 2360 };
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.tax, figures.cgst, figures.sgst, figures.total],
    [0, 360, 180, 180, 2360]);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [null, null],
    [null, null]
  ]);
});

test('reconciliation reports the corrected invoice as matched and skips cancelled orders', () => {
  const order = billMixedGstOrder();
  const cancelled = { ...order, id: 2, status: 'cancelled' };
  assert.deepEqual(reports.getGstReconciliation({ orders: [order, cancelled] }), {
    totalChecked: 1,
    mismatchCount: 0,
    totalDelta: 0,
    rows: [{
      orderId: 1,
      date: '28/11/2026',
      customer: 'Walk-in',
      coupon: 'SAVE10',
      ledgerSubtotal: 2000,
      ledgerDiscount: 150,
      ledgerTax: 157.25,
      ledgerTotal: 2007.25,
      invoiceDiscount: 150,
      invoiceTax: 157.25,
      invoiceTotal: 2007.25,
      delta: 0,
      matched: true
    }]
  });
});
