'use strict';
// Availability, reservations and stock movements for stocked and source-to-order products.
const { config, pool, httpError } = require('./core');

const LIVE_OFFER = `sp.status='active' AND s.active=TRUE AND s.verification_status='verified'`;
const FRESH = `sp.availability_confirmed_at>NOW()-make_interval(hours=>${Math.round(config.SUPPLIER_TTL_HOURS)})`;
const STATUS_FROM_STOCK = q => `CASE WHEN NOT active OR ${q}<=0 THEN 'unavailable' WHEN low_stock_threshold>0 AND ${q}<=low_stock_threshold THEN 'limited' ELSE 'available' END`;

async function movement(db, productId, type, quantity, refType, refId, note, actorId) {
  await db.query('INSERT INTO ob_inventory_movements(product_id,movement_type,quantity,reference_type,reference_id,note,actor_id) VALUES($1::uuid,$2,$3::numeric,$4,$5,$6,$7::uuid)', [productId, type, quantity, refType, String(refId || ''), note, actorId || null]);
}
async function refreshSourceAvailability(productId, db = pool) {
  const { rows } = await db.query(`SELECT sp.available_quantity,sp.minimum_order_quantity FROM ob_supplier_products sp JOIN ob_suppliers s ON s.id=sp.supplier_id
    WHERE sp.product_id=$1 AND ${LIVE_OFFER} AND ${FRESH} AND sp.available_quantity>=sp.minimum_order_quantity ORDER BY sp.cost_price,sp.lead_time_days,s.name LIMIT 1`, [productId]);
  await db.query(`UPDATE ob_products SET available_quantity=$1::numeric,source_minimum_quantity=$2::numeric,reserved_quantity=0,availability_status=${STATUS_FROM_STOCK('$1::numeric')},updated_at=NOW()
    WHERE id=$3::uuid AND availability_mode='source_to_order'`, [Number(rows[0]?.available_quantity || 0), Number(rows[0]?.minimum_order_quantity || 0), productId]);
}
async function reserveLine(item, product, qty, orderId, actorId, db) {
  if (product.availability_mode === 'stocked') {
    const free = Number(product.available_quantity) - Number(product.reserved_quantity);
    if (free < qty) throw httpError(409, `${product.name}: only ${Math.max(0, free)} ${product.unit_label} left in stock.`, 'SUPPLY_SHORT');
    await db.query('UPDATE ob_products SET reserved_quantity=reserved_quantity+$1::numeric,updated_at=NOW() WHERE id=$2', [qty, product.id]);
    await db.query("UPDATE ob_order_items SET source_supplier_id=NULL,source_supplier_name='Olive Box stock',source_unit_cost=$1::numeric,fulfilment_status='supplier_confirmed' WHERE id=$2", [product.internal_cost_price, item.id]);
    return movement(db, product.id, 'reserved', qty, 'order', orderId, 'Stock reserved for an accepted quote.', actorId);
  }
  const { rows } = await db.query(`SELECT sp.id,sp.supplier_id,sp.cost_price,s.name FROM ob_supplier_products sp JOIN ob_suppliers s ON s.id=sp.supplier_id
    WHERE sp.product_id=$1::uuid AND ${LIVE_OFFER} AND ${FRESH} AND sp.available_quantity>=$2::numeric AND sp.minimum_order_quantity<=$2::numeric ORDER BY sp.cost_price,sp.lead_time_days,s.name FOR UPDATE OF sp`, [product.id, qty]);
  const offer = rows[0];
  if (!offer) throw httpError(409, `${product.name}: no verified supplier has a confirmed ${qty} ${product.unit_label}. Re-confirm the supplier offer or reduce the quantity.`, 'SUPPLY_SHORT');
  await db.query('UPDATE ob_supplier_products SET available_quantity=available_quantity-$1::numeric,updated_at=NOW() WHERE id=$2', [qty, offer.id]);
  await db.query("UPDATE ob_order_items SET source_supplier_id=$1,source_supplier_name=$2,source_unit_cost=$3::numeric,fulfilment_status='supplier_confirmed' WHERE id=$4", [offer.supplier_id, offer.name, offer.cost_price, item.id]);
  await movement(db, product.id, 'reserved', qty, 'order', orderId, `Quantity committed with ${offer.name}.`, actorId);
  await refreshSourceAvailability(product.id, db);
}
async function reserveOrder(orderId, actorId, db) {
  // Products are locked in id order so two orders sharing products cannot deadlock.
  const { rows } = await db.query('SELECT * FROM ob_order_items WHERE order_id=$1 ORDER BY product_id,id FOR UPDATE', [orderId]);
  for (const item of rows) {
    const qty = Number(item.confirmed_quantity ?? item.requested_quantity);
    if (qty <= 0 || item.fulfilment_status === 'supplier_confirmed') continue;
    const found = item.product_id ? await db.query('SELECT * FROM ob_products WHERE id=$1 FOR UPDATE', [item.product_id]) : { rows: [] };
    if (!found.rows.length || !found.rows[0].active) throw httpError(409, `${item.product_name} is no longer available.`, 'SUPPLY_SHORT');
    await reserveLine(item, found.rows[0], qty, orderId, actorId, db);
  }
}
/** Checks (without reserving) that a quantity can be supplied right now. Used while preparing a quote. */
async function assertCanSupply(product, qty, db) {
  if (!product || !product.active) throw httpError(409, `${product ? product.name : 'This product'} is no longer in the catalogue. Set it to zero or offer a substitute.`);
  if (product.availability_mode === 'stocked') {
    const free = Number(product.available_quantity) - Number(product.reserved_quantity);
    if (free < qty) throw httpError(409, `${product.name}: only ${Math.max(0, free)} ${product.unit_label} left in stock.`);
    return;
  }
  const { rowCount } = await db.query(`SELECT 1 FROM ob_supplier_products sp JOIN ob_suppliers s ON s.id=sp.supplier_id WHERE sp.product_id=$1::uuid AND ${LIVE_OFFER} AND ${FRESH} AND sp.available_quantity>=$2::numeric AND sp.minimum_order_quantity<=$2::numeric LIMIT 1`, [product.id, qty]);
  if (!rowCount) throw httpError(409, `${product.name}: no verified supplier has a confirmed ${qty} ${product.unit_label}. Re-confirm the supplier offer in Sourcing, or reduce the quantity.`);
}
/** Returns reserved goods to stock when an order ends. Supplier quantities only go back if sourcing never started. */
async function releaseOrder(order, actorId, reason, db) {
  let from = order.status;
  if (from === 'cancellation_requested') {
    const { rows } = await db.query("SELECT from_status FROM ob_order_events WHERE order_id=$1 AND to_status='cancellation_requested' ORDER BY created_at DESC LIMIT 1", [order.id]);
    from = rows[0]?.from_status || 'sourcing';
  }
  const beforeSourcing = ['awaiting_payment', 'confirmed'].includes(from);
  const { rows: items } = await db.query("SELECT * FROM ob_order_items WHERE order_id=$1 AND fulfilment_status='supplier_confirmed' AND product_id IS NOT NULL ORDER BY product_id,id FOR UPDATE", [order.id]);
  for (const item of items) {
    const qty = Number(item.confirmed_quantity || 0);
    if (qty <= 0) continue;
    if (!item.source_supplier_id) {
      await db.query(`UPDATE ob_products SET reserved_quantity=GREATEST(0,reserved_quantity-$1::numeric),availability_status=CASE WHEN availability_mode='stocked' THEN ${STATUS_FROM_STOCK('(available_quantity-GREATEST(0,reserved_quantity-$1::numeric))')} ELSE availability_status END,updated_at=NOW() WHERE id=$2`, [qty, item.product_id]);
    } else if (beforeSourcing) {
      await db.query('UPDATE ob_supplier_products SET available_quantity=available_quantity+$1::numeric,updated_at=NOW() WHERE supplier_id=$2 AND product_id=$3', [qty, item.source_supplier_id, item.product_id]);
      await refreshSourceAvailability(item.product_id, db);
    } else continue;
    await movement(db, item.product_id, 'released', qty, 'order', order.id, reason, actorId);
    await db.query("UPDATE ob_order_items SET fulfilment_status='unavailable' WHERE id=$1", [item.id]);
  }
}
/** Turns reservations into sales. Runs once, on delivery. */
async function settleDelivered(orderId, actorId, db) {
  const { rows } = await db.query('SELECT * FROM ob_order_items WHERE order_id=$1 ORDER BY product_id,id FOR UPDATE', [orderId]);
  for (const item of rows) {
    const qty = Number(item.confirmed_quantity ?? item.requested_quantity);
    if (qty <= 0 || !item.product_id) continue;
    if (item.fulfilment_status === 'supplier_confirmed' && !item.source_supplier_id) await db.query(`UPDATE ob_products SET available_quantity=GREATEST(0,available_quantity-$1::numeric),reserved_quantity=GREATEST(0,reserved_quantity-$1::numeric),updated_at=NOW() WHERE id=$2 AND availability_mode='stocked'`, [qty, item.product_id]);
    await movement(db, item.product_id, 'sold', qty, 'order', orderId, 'Order delivered.', actorId);
    await db.query("UPDATE ob_order_items SET fulfilment_status='packed' WHERE id=$1", [item.id]);
  }
}
module.exports = { movement, refreshSourceAvailability, reserveOrder, assertCanSupply, releaseOrder, settleDelivered, STATUS_FROM_STOCK, FRESH, LIVE_OFFER };
