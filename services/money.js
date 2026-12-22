const UNITS_PER_COIN = 10000;

function coinsToUnits(coins) {
  const num = Number(coins);
  if (!Number.isFinite(num)) {
    throw new Error('Invalid coin amount');
  }
  return Math.round(num * UNITS_PER_COIN);
}

function unitsToCoins(units) {
  const num = Number(units || 0);
  return Number((num / UNITS_PER_COIN).toFixed(4));
}

function formatCoins(units) {
  const val = unitsToCoins(units);
  if (Number.isInteger(val)) {
    return String(val);
  }
  return val.toFixed(4).replace(/\.?0+$/, '');
}

function unitsToPaise(units, coinsPerRupee = 100) {
  const rate = Number(coinsPerRupee) || 100;
  const coins = Number(units || 0) / UNITS_PER_COIN;
  return Math.round((coins / rate) * 100);
}

function paiseToRupeesStr(paise) {
  return (Number(paise || 0) / 100).toFixed(2);
}

function unitsToRupeesStr(units, coinsPerRupee = 100) {
  return paiseToRupeesStr(unitsToPaise(units, coinsPerRupee));
}

function buildConversionTable(coinsPerRupee = 100) {
  const rate = Number(coinsPerRupee) || 100;
  const tiers = [rate, rate * 5, rate * 10, rate * 50];
  return tiers
    .map((c) => `• ${c} coins = ₹${(c / rate).toFixed(0)}`)
    .join('\n');
}

function maskUpi(upi) {
  if (!upi || typeof upi !== 'string') return 'Not set';
  const atIndex = upi.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = upi.slice(0, atIndex);
  const domain = upi.slice(atIndex);
  if (local.length <= 2) {
    return `${local[0]}***${domain}`;
  }
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(4, local.length - 2))}${domain}`;
}

function isValidUpi(upi) {
  if (typeof upi !== 'string') return false;
  return /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/.test(upi.trim());
}

module.exports = {
  UNITS_PER_COIN,
  coinsToUnits,
  unitsToCoins,
  formatCoins,
  unitsToPaise,
  paiseToRupeesStr,
  unitsToRupeesStr,
  buildConversionTable,
  maskUpi,
  isValidUpi
};
