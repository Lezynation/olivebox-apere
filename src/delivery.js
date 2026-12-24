'use strict';
// Delivery calendar: which dates and windows a zone can still take. All dates are Lagos calendar dates.
const { pool, httpError, parseJson, text } = require('./core');

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DEFAULT_DAYS = WEEKDAYS.slice(0, 6);
const DEFAULT_WINDOWS = [{ label: 'Morning', start: '09:00', end: '13:00' }, { label: 'Afternoon', start: '13:00', end: '18:00' }];

const lagosToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const lagosTime = (now = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
const noon = iso => new Date(`${iso}T12:00:00.000Z`);
const addDays = (iso, n) => { const d = noon(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = iso => noon(iso).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const daysBetween = (a, b) => Math.round((noon(b) - noon(a)) / 86400000);
const validDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(noon(v).getTime()) && noon(v).toISOString().slice(0, 10) === v;

const zoneDays = zone => (Array.isArray(zone.delivery_days) && zone.delivery_days.length ? zone.delivery_days : DEFAULT_DAYS).map(d => String(d).toLowerCase());
function zoneWindows(zone) { const w = parseJson(zone.delivery_windows, null); return Array.isArray(w) && w.length ? w : DEFAULT_WINDOWS; }
const firstOffset = zone => (zone.order_cutoff && lagosTime() >= String(zone.order_cutoff).slice(0, 5) ? 2 : 1);

async function bookedCounts(zoneId, from, to, db, exceptOrderId = null) {
  const { rows } = await db.query(`SELECT preferred_delivery_date d,lower(delivery_window) w,COUNT(*)::int n FROM ob_orders
    WHERE delivery_zone_id=$1::uuid AND preferred_delivery_date BETWEEN $2::date AND $3::date AND status<>'cancelled' AND ($4::uuid IS NULL OR id<>$4::uuid) GROUP BY 1,2`, [zoneId, from, to, exceptOrderId]);
  return new Map(rows.map(r => [`${r.d}|${r.w}`, r.n]));
}
async function availableSlots(zone, { days = 21, db = pool } = {}) {
  const today = lagosToday(), allowed = zoneDays(zone), windows = zoneWindows(zone);
  const booked = await bookedCounts(zone.id, today, addDays(today, days), db);
  const out = [];
  for (let i = firstOffset(zone); i <= days; i++) {
    const date = addDays(today, i);
    if (!allowed.includes(weekday(date).toLowerCase())) continue;
    out.push({ date, weekday: weekday(date), windows: windows.map(w => ({ label: String(w.label), start: w.start || '', end: w.end || '', full: Number(w.capacity) > 0 && (booked.get(`${date}|${String(w.label).toLowerCase()}`) || 0) >= Number(w.capacity) })) });
  }
  return out;
}
/** Validates a requested date/window. Call inside the ordering transaction: it locks the slot so two customers cannot both take the last place. */
async function claimSlot(zone, date, windowLabel, db) {
  if (!validDate(date)) throw httpError(400, 'Choose a delivery date.');
  const offset = daysBetween(lagosToday(), date);
  if (offset < 1 || offset > 60) throw httpError(400, 'Choose a delivery date from tomorrow up to 60 days ahead.');
  if (offset < firstOffset(zone)) throw httpError(409, 'Orders for that day have closed. Choose the next available delivery date.', 'SLOT_CLOSED');
  if (!zoneDays(zone).includes(weekday(date).toLowerCase())) throw httpError(400, `We don't deliver to this area on ${weekday(date)}s. Choose another day.`, 'SLOT_CLOSED');
  const wanted = text(windowLabel, 80).toLowerCase(), windows = zoneWindows(zone);
  const slot = wanted && wanted !== 'any available' ? windows.find(w => String(w.label).toLowerCase() === wanted) : windows[0];
  if (!slot) throw httpError(400, 'Choose one of the delivery times for your area.', 'SLOT_CLOSED');
  if (Number(slot.capacity) > 0) {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1::text))', [`slot|${zone.id}|${date}|${String(slot.label).toLowerCase()}`]);
    const booked = await bookedCounts(zone.id, date, date, db);
    if ((booked.get(`${date}|${String(slot.label).toLowerCase()}`) || 0) >= Number(slot.capacity)) throw httpError(409, 'That delivery time has just filled up. Choose another one.', 'SLOT_FULL');
  }
  return { date, window: String(slot.label) };
}
function nextCycleDate(frequency, from) {
  if (frequency === 'weekly') return addDays(from, 7);
  if (frequency === 'fortnightly') return addDays(from, 14);
  const d = noon(from), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}
function validateZoneSchedule(body) {
  const given = Array.isArray(body.deliveryDays) ? body.deliveryDays : DEFAULT_DAYS;
  const days = given.map(d => WEEKDAYS.find(w => w.toLowerCase() === text(d, 20).toLowerCase()));
  if (!days.length || days.includes(undefined)) throw httpError(400, 'Choose at least one delivery day, using full weekday names.');
  const list = Array.isArray(body.deliveryWindows) && body.deliveryWindows.length ? body.deliveryWindows : DEFAULT_WINDOWS;
  if (list.length > 8) throw httpError(400, 'Use up to 8 delivery times.');
  const time = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const windows = list.map(w => {
    const label = text(w?.label, 40), start = text(w?.start, 5), end = text(w?.end, 5), capacity = Number(w?.capacity || 0);
    if (!label || !time(start) || !time(end) || start >= end) throw httpError(400, 'Each delivery time needs a name, a start time and a later end time.');
    if (!Number.isInteger(capacity) || capacity < 0 || capacity > 10000) throw httpError(400, 'Delivery capacity must be a whole number. Use 0 for no limit.');
    return capacity ? { label, start, end, capacity } : { label, start, end };
  });
  if (new Set(windows.map(w => w.label.toLowerCase())).size !== windows.length) throw httpError(400, 'Give each delivery time a different name.');
  const cutoff = text(body.orderCutoff, 5);
  if (cutoff && !time(cutoff)) throw httpError(400, 'Enter the order cut-off as a time, such as 18:00.');
  return { days: [...new Set(days)], windows, cutoff: cutoff || null };
}
module.exports = { WEEKDAYS, lagosToday, addDays, weekday, daysBetween, zoneWindows, zoneDays, availableSlots, claimSlot, nextCycleDate, validateZoneSchedule, firstOffset };
