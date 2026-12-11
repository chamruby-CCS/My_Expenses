const FALLBACK_RATES_TO_HKD = {
  HKD: 1,
  JPY: 0.052,
  TWD: 0.245,
  SGD: 5.8,
  USD: 7.78
};

let cachedRates = { ...FALLBACK_RATES_TO_HKD };
let lastFetchedAt = 0;

/**
 * Fetch live exchange rates relative to HKD (how many HKD per 1 unit of foreign currency).
 */
export async function getRateToHKD(currency) {
  if (!currency || currency === 'HKD') return 1;

  const now = Date.now();
  if (now - lastFetchedAt > 1000 * 60 * 60 * 6) {
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/HKD');
      if (res.ok) {
        const data = await res.json();
        if (data?.rates) {
          for (const [code, perHkd] of Object.entries(data.rates)) {
            if (perHkd > 0) {
              cachedRates[code] = Number((1 / perHkd).toFixed(5));
            }
          }
          cachedRates.HKD = 1;
          lastFetchedAt = now;
        }
      }
    } catch {
      // Offline or blocked; use cached/fallback rates silently.
    }
  }

  return cachedRates[currency] ?? FALLBACK_RATES_TO_HKD[currency] ?? 1;
}

export function calcHKD(amount, rate) {
  const num = Number(amount) || 0;
  const r = Number(rate) || 1;
  return Math.round(num * r * 10) / 10;
}
