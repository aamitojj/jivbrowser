'use strict';

const UNITS = new Map();
function define(kind, factor, name, aliases) {
  const unit = { kind, factor, name };
  for (const alias of aliases.split('|')) UNITS.set(alias, unit);
}
define('length', 0.001, 'mm', 'mm|millimeter|millimeters|millimetre|millimetres');
define('length', 0.01, 'cm', 'cm|centimeter|centimeters|centimetre|centimetres');
define('length', 1, 'm', 'm|meter|meters|metre|metres');
define('length', 1000, 'km', 'km|kilometer|kilometers|kilometre|kilometres');
define('length', 0.0254, 'in', 'in|inch|inches');
define('length', 0.3048, 'ft', 'ft|foot|feet');
define('length', 0.9144, 'yd', 'yd|yard|yards');
define('length', 1609.344, 'mi', 'mi|mile|miles');
define('mass', 0.001, 'g', 'g|gram|grams');
define('mass', 1, 'kg', 'kg|kilogram|kilograms');
define('mass', 0.028349523125, 'oz', 'oz|ounce|ounces');
define('mass', 0.45359237, 'lb', 'lb|lbs|pound|pounds');
define('area', 1, 'm²', 'm2|m²|sq m|square meter|square meters|square metre|square metres');
define('area', 0.09290304, 'ft²', 'ft2|ft²|sq ft|square feet|square foot');
define('area', 0.83612736, 'yd²', 'yd2|yd²|sq yd|square yard|square yards');
define('area', 10000, 'ha', 'ha|hectare|hectares');
define('area', 4046.8564224, 'acres', 'acre|acres');
define('time', 1, 's', 's|sec|secs|second|seconds');
define('time', 60, 'min', 'min|mins|minute|minutes');
define('time', 3600, 'h', 'h|hr|hrs|hour|hours');
define('time', 86400, 'days', 'day|days');

function searchQuickAnswer(query) {
  const match = /^(?:convert\s+)?([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-z²0-9]+(?:\s+[a-z²0-9]+){0,2})\s+(?:to|in)\s+([a-z²0-9]+(?:\s+[a-z²0-9]+){0,2})\s*\??$/i.exec(query.trim());
  if (!match) return null;
  const key = (value) => value.toLowerCase().replace(/\s+/g, ' ');
  const from = UNITS.get(key(match[2]));
  const to = UNITS.get(key(match[3]));
  const quantity = Number(match[1]);
  if (!from || !to || from.kind !== to.kind || !Number.isFinite(quantity)) return null;
  const result = quantity * (from.factor / to.factor);
  if (!Number.isFinite(result)) return null;
  const display = new Intl.NumberFormat('en', { maximumSignificantDigits: 10 });
  return { text: `${display.format(quantity)} ${from.name} = ${display.format(result)} ${to.name}` };
}

module.exports = { searchQuickAnswer };
