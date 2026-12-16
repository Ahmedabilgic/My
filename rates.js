/**
 * Birikim Kasası — Live Market Rate Engine
 * Free, zero-API-key, CORS-enabled providers with automatic fallback:
 *   1. Truncgil Finans API (Live Turkish Gold & FX — Alış / Satış / % Değişim)
 *   2. Open ER-API + Gold-API.com (Global Spot FX + XAU/XAG fallback)
 *   3. Local cached rates / baseline fallback + manual user overrides
 */

const RateEngine = (() => {
  const CACHE_KEY = "birikim_kasasi_rates_cache_v1";
  const TROY_OUNCE_GRAMS = 31.1034768;

  const ASSETS = [
    { id: "GRA", name: "Gram Altın", short: "Gram Altın", unit: "gr", category: "Altın", color: "#E0B83C", ticker: true },
    { id: "CEYREKALTIN", name: "Çeyrek Altın", short: "Çeyrek", unit: "adet", category: "Altın", color: "#C87D32", ticker: true },
    { id: "YARIMALTIN", name: "Yarım Altın", short: "Yarım", unit: "adet", category: "Altın", color: "#C87D32", ticker: false },
    { id: "TAMALTIN", name: "Tam Altın", short: "Tam", unit: "adet", category: "Altın", color: "#C87D32", ticker: false },
    { id: "CUMHURIYETALTINI", name: "Cumhuriyet / Ata Altın", short: "Cumhuriyet", unit: "adet", category: "Altın", color: "#C87D32", ticker: false },
    { id: "BILEZIK22", name: "22 Ayar Bilezik", short: "22 Ayar", unit: "gr", category: "Altın", color: "#C87D32", ticker: false },
    { id: "USD", name: "Amerikan Doları", short: "USD", unit: "$", category: "Döviz", color: "#34B383", ticker: true },
    { id: "EUR", name: "Euro", short: "EUR", unit: "€", category: "Döviz", color: "#4E86D9", ticker: true },
    { id: "GBP", name: "İngiliz Sterlini", short: "GBP", unit: "£", category: "Döviz", color: "#7B73C9", ticker: false },
    { id: "CHF", name: "İsviçre Frangı", short: "CHF", unit: "CHF", category: "Döviz", color: "#CF7A5C", ticker: false },
    { id: "GUMUS", name: "Gram Gümüş", short: "Gümüş", unit: "gr", category: "Emtia", color: "#96A3B3", ticker: true },
    { id: "BTC", name: "Bitcoin (BTC)", short: "BTC", unit: "BTC", category: "Kripto", color: "#F7931A", ticker: false },
    { id: "ETH", name: "Ethereum (ETH)", short: "ETH", unit: "ETH", category: "Kripto", color: "#627EEA", ticker: false },
    { id: "USDT", name: "Tether (USDT)", short: "USDT", unit: "USDT", category: "Kripto", color: "#26A17B", ticker: false },
    { id: "VADELI", name: "Vadeli / PPF", short: "Vadeli", unit: "₺", category: "Faiz / Fon", color: "#2EA6A6", ticker: false },
    { id: "TRY", name: "Türk Lirası", short: "TRY", unit: "₺", category: "Nakit", color: "#6B7686", ticker: false },
  ];

  const ASSET_MAP = Object.fromEntries(ASSETS.map((a) => [a.id, a]));
  const CRYPTO_CACHE_KEY = "birikim_kasasi_crypto_cache_v1";
  const CRYPTO_CACHE_TTL_MS = 90_000;

  // Realistic baseline rates (used only if all live APIs fail and no cache exists)
  const BASELINE_RATES = {
    USD: { buying: 51.25, selling: 51.26, change: 0.05 },
    EUR: { buying: 55.09, selling: 55.11, change: 0.03 },
    GBP: { buying: 65.87, selling: 65.89, change: 0.03 },
    CHF: { buying: 59.03, selling: 59.06, change: -0.12 },
    ONS: { buying: 3617.45, selling: 3617.92, change: -2.31 },
    GRA: { buying: 6107.44, selling: 6108.43, change: 1.26 },
    CEYREKALTIN: { buying: 9920.0, selling: 10040.0, change: 0.73 },
    YARIMALTIN: { buying: 19840.0, selling: 20080.0, change: 0.73 },
    TAMALTIN: { buying: 39680.0, selling: 40160.0, change: 0.73 },
    CUMHURIYETALTINI: { buying: 40780.0, selling: 41260.0, change: 0.75 },
    BILEZIK22: { buying: 5580.0, selling: 5690.0, change: 1.1 },
    GUMUS: { buying: 70.6, selling: 70.68, change: 2.44 },
    BTC: { buying: 2190000.0, selling: 2195000.0, change: 0 },
    ETH: { buying: 67200.0, selling: 67400.0, change: 0 },
    USDT: { buying: 51.25, selling: 51.3, change: 0 },
    VADELI: { buying: 1, selling: 1, change: 0 },
    TRY: { buying: 1, selling: 1, change: 0 },
  };

  function parseNumber(val) {
    if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
    if (typeof val !== "string") return NaN;
    let s = val.trim().replace(/[₺$€%\s]/g, "");
    if (!s) return NaN;
    // Handle Turkish formatting like "6.107,44" vs standard "6107.44"
    if (s.includes(",") && s.includes(".")) {
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
        s = s.replace(/\./g, "").replace(",", ".");
      } else {
        s = s.replace(/,/g, "");
      }
    } else if (s.includes(",")) {
      s = s.replace(",", ".");
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  function fillDerivedGold(rates) {
    const gra = rates.GRA;
    if (!gra || !gra.buying) return rates;

    const derive = (id, buyMult, sellMult) => {
      if (!rates[id] || !rates[id].buying) {
        rates[id] = {
          buying: Number((gra.buying * buyMult).toFixed(2)),
          selling: Number((gra.selling * sellMult).toFixed(2)),
          change: gra.change || 0,
        };
      }
    };

    derive("CEYREKALTIN", 1.624, 1.644);
    derive("YARIMALTIN", 3.248, 3.288);
    derive("TAMALTIN", 6.496, 6.576);
    derive("CUMHURIYETALTINI", 6.678, 6.755);
    derive("BILEZIK22", 0.913, 0.932);

    // Derive USD Ons Altın if live API returned 0 or omitted ONS
    if ((!rates.ONS || !(rates.ONS.buying > 0)) && rates.USD && rates.USD.buying > 0) {
      const prevChange = rates.ONS && Number.isFinite(rates.ONS.change) ? rates.ONS.change : gra.change || 0;
      const onsBuy = Number(((gra.buying * TROY_OUNCE_GRAMS) / rates.USD.buying).toFixed(2));
      const onsSell = Number((((gra.selling || gra.buying) * TROY_OUNCE_GRAMS) / (rates.USD.selling || rates.USD.buying)).toFixed(2));
      rates.ONS = {
        buying: onsBuy,
        selling: onsSell,
        change: prevChange,
        derived: true,
      };
    }

    // Ensure USDT defaults to USD/TRY if crypto provider hasn't populated it yet
    if ((!rates.USDT || !(rates.USDT.buying > 0)) && rates.USD && rates.USD.buying > 0) {
      rates.USDT = {
        buying: Number(rates.USD.buying.toFixed(4)),
        selling: Number((rates.USD.selling || rates.USD.buying).toFixed(4)),
        change: rates.USD.change || 0,
      };
    }

    if (!rates.BTC || !(rates.BTC.buying > 0)) rates.BTC = { ...BASELINE_RATES.BTC };
    if (!rates.ETH || !(rates.ETH.buying > 0)) rates.ETH = { ...BASELINE_RATES.ETH };
    rates.VADELI = { buying: 1, selling: 1, change: 0 };
    rates.TRY = { buying: 1, selling: 1, change: 0 };
    return rates;
  }

  async function fetchWithTimeout(url, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchCryptoRates(usdTry) {
    // Check fresh local cache first to stay well within free CoinGecko limits
    try {
      const cachedRaw = localStorage.getItem(CRYPTO_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && cached.ts && Date.now() - cached.ts < CRYPTO_CACHE_TTL_MS && cached.rates) {
          return cached.rates;
        }
      }
    } catch {
      // ignore
    }

    // Primary: CoinGecko free public API (CORS: *)
    try {
      const data = await fetchWithTimeout(
        "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,tether&vs_currencies=try,usd&include_24hr_change=true",
        5000
      );
      if (data && data.bitcoin && data.bitcoin.try > 0) {
        const btcTry = Number(data.bitcoin.try);
        const ethTry = Number(data.ethereum && data.ethereum.try) || BASELINE_RATES.ETH.buying;
        const usdtTry = Number(data.tether && data.tether.try) || usdTry || BASELINE_RATES.USDT.buying;
        const out = {
          BTC: {
            buying: Number(btcTry.toFixed(2)),
            selling: Number((btcTry * 1.0015).toFixed(2)),
            change: Number((data.bitcoin.try_24h_change || 0).toFixed(2)),
          },
          ETH: {
            buying: Number(ethTry.toFixed(2)),
            selling: Number((ethTry * 1.0015).toFixed(2)),
            change: Number(((data.ethereum && data.ethereum.try_24h_change) || 0).toFixed(2)),
          },
          USDT: {
            buying: Number(usdtTry.toFixed(4)),
            selling: Number((usdtTry * 1.001).toFixed(4)),
            change: Number(((data.tether && data.tether.try_24h_change) || 0).toFixed(2)),
          },
        };
        try {
          localStorage.setItem(CRYPTO_CACHE_KEY, JSON.stringify({ ts: Date.now(), rates: out }));
        } catch {
          // ignore
        }
        return out;
      }
    } catch {
      // fall through to Coinbase
    }

    // Secondary: Coinbase public exchange-rates (CORS: *, no key)
    try {
      const [btcRes, ethRes] = await Promise.all([
        fetchWithTimeout("https://api.coinbase.com/v2/exchange-rates?currency=BTC", 5000),
        fetchWithTimeout("https://api.coinbase.com/v2/exchange-rates?currency=ETH", 5000),
      ]);
      const btcTry = Number(btcRes?.data?.rates?.TRY) || (Number(btcRes?.data?.rates?.USD) * (usdTry || 51.25));
      const ethTry = Number(ethRes?.data?.rates?.TRY) || (Number(ethRes?.data?.rates?.USD) * (usdTry || 51.25));
      if (btcTry > 0 && ethTry > 0) {
        const out = {
          BTC: { buying: Number(btcTry.toFixed(2)), selling: Number((btcTry * 1.0015).toFixed(2)), change: 0 },
          ETH: { buying: Number(ethTry.toFixed(2)), selling: Number((ethTry * 1.0015).toFixed(2)), change: 0 },
          USDT: {
            buying: Number((usdTry || BASELINE_RATES.USDT.buying).toFixed(4)),
            selling: Number(((usdTry || BASELINE_RATES.USDT.buying) * 1.001).toFixed(4)),
            change: 0,
          },
        };
        try {
          localStorage.setItem(CRYPTO_CACHE_KEY, JSON.stringify({ ts: Date.now(), rates: out }));
        } catch {
          // ignore
        }
        return out;
      }
    } catch {
      // ignore
    }

    return null;
  }

  function parseTruncgilResponse(data) {
    const rates = {};
    const sourceMap = data && data.Rates ? data.Rates : data;
    if (!sourceMap || typeof sourceMap !== "object") return null;

    const aliasTable = {
      USD: ["USD"],
      EUR: ["EUR"],
      GBP: ["GBP"],
      CHF: ["CHF"],
      ONS: ["ONS", "ons", "ons-altin", "XAU"],
      GRA: ["GRA", "gram-altin", "GRAMALTIN", "HASALTIN"],
      CEYREKALTIN: ["CEYREKALTIN", "ceyrek-altin"],
      YARIMALTIN: ["YARIMALTIN", "yarim-altin"],
      TAMALTIN: ["TAMALTIN", "tam-altin"],
      CUMHURIYETALTINI: ["CUMHURIYETALTINI", "cumhuriyet-altini", "ATAALTIN", "ata-altin"],
      BILEZIK22: ["22-ayar-bilezik", "YIA", "BILEZIK22", "22AYAR"],
      GUMUS: ["GUMUS", "gumus"],
    };

    for (const [assetId, keys] of Object.entries(aliasTable)) {
      for (const k of keys) {
        const entry = sourceMap[k];
        if (!entry || typeof entry !== "object") continue;
        const buying = parseNumber(entry.Buying ?? entry["Alış"] ?? entry.buying);
        const selling = parseNumber(entry.Selling ?? entry["Satış"] ?? entry.selling ?? buying);
        const change = parseNumber(entry.Change ?? entry["Değişim"] ?? entry.change ?? 0);
        if (buying > 0) {
          rates[assetId] = {
            buying,
            selling: selling > 0 ? selling : buying,
            change: Number.isFinite(change) ? change : 0,
          };
          break;
        } else if (assetId === "ONS" && Number.isFinite(change)) {
          // Truncgil v4 reports Buying: 0 for ONS but still provides live % Change
          rates.ONS = { buying: 0, selling: 0, change };
        }
      }
    }

    if (!rates.USD || !rates.EUR || !rates.GRA) {
      return null;
    }

    return {
      rates: fillDerivedGold(rates),
      updatedAt:
        (data.Meta_Data && data.Meta_Data.Update_Date) ||
        data.Update_Date ||
        new Date().toLocaleTimeString("tr-TR"),
      source: "Trunçgil Canlı Piyasa",
      status: "live",
    };
  }

  async function fetchTruncgil() {
    const endpoints = [
      "https://finance.truncgil.com/api/today.json",
      "https://finans.truncgil.com/v4/today.json",
      "https://finans.truncgil.com/today.json",
    ];

    for (const url of endpoints) {
      try {
        const data = await fetchWithTimeout(url, 7000);
        const parsed = parseTruncgilResponse(data);
        if (parsed) {
          const usdTry = parsed.rates.USD && parsed.rates.USD.buying;
          const [xauData, cryptoMap] = await Promise.all([
            parsed.rates.ONS && parsed.rates.ONS.derived
              ? fetchWithTimeout("https://api.gold-api.com/price/XAU", 4000).catch(() => null)
              : Promise.resolve(null),
            fetchCryptoRates(usdTry).catch(() => null),
          ]);
          const xauUsd = xauData && Number(xauData.price);
          if (xauUsd > 0) {
            parsed.rates.ONS = {
              buying: Number(xauUsd.toFixed(2)),
              selling: Number(xauUsd.toFixed(2)),
              change: parsed.rates.ONS.change || 0,
            };
          }
          if (cryptoMap) {
            Object.assign(parsed.rates, cryptoMap);
          }
          return parsed;
        }
      } catch {
        // try next endpoint
      }
    }
    return null;
  }

  async function fetchGlobalFallback() {
    try {
      const [fxData, xauData, xagData] = await Promise.all([
        fetchWithTimeout("https://open.er-api.com/v6/latest/USD", 7000),
        fetchWithTimeout("https://api.gold-api.com/price/XAU", 7000),
        fetchWithTimeout("https://api.gold-api.com/price/XAG", 7000).catch(() => null),
      ]);

      const usdTry = fxData && fxData.rates && Number(fxData.rates.TRY);
      const xauUsd = xauData && Number(xauData.price);
      if (!usdTry || !xauUsd) return null;

      const eurPerUsd = Number(fxData.rates.EUR) || 0.92;
      const gbpPerUsd = Number(fxData.rates.GBP) || 0.78;
      const chfPerUsd = Number(fxData.rates.CHF) || 0.87;

      const makeQuote = (spot, spread = 0.002) => ({
        buying: Number((spot * (1 - spread)).toFixed(4)),
        selling: Number((spot * (1 + spread)).toFixed(4)),
        change: 0,
      });

      const graSpot = (xauUsd / TROY_OUNCE_GRAMS) * usdTry;
      const xagUsd = xagData && Number(xagData.price);
      const gumusSpot = xagUsd ? (xagUsd / TROY_OUNCE_GRAMS) * usdTry : graSpot / 85;

      const rates = {
        USD: makeQuote(usdTry, 0.001),
        EUR: makeQuote(usdTry / eurPerUsd, 0.001),
        GBP: makeQuote(usdTry / gbpPerUsd, 0.0015),
        CHF: makeQuote(usdTry / chfPerUsd, 0.0015),
        ONS: { buying: Number(xauUsd.toFixed(2)), selling: Number(xauUsd.toFixed(2)), change: 0 },
        GRA: makeQuote(graSpot, 0.003),
        GUMUS: makeQuote(gumusSpot, 0.006),
      };

      const cryptoMap = await fetchCryptoRates(usdTry).catch(() => null);
      if (cryptoMap) Object.assign(rates, cryptoMap);

      return {
        rates: fillDerivedGold(rates),
        updatedAt: new Date().toLocaleTimeString("tr-TR"),
        source: "Global Spot (ER-API + Gold-API)",
        status: "live",
      };
    } catch {
      return null;
    }
  }

  function loadCached() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.rates && parsed.rates.USD && parsed.rates.GRA) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  }

  function saveCached(bundle) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(bundle));
    } catch {
      // ignore storage quota errors
    }
  }

  async function fetchLiveRates() {
    const primary = await fetchTruncgil();
    if (primary) {
      saveCached(primary);
      return primary;
    }

    const secondary = await fetchGlobalFallback();
    if (secondary) {
      saveCached(secondary);
      return secondary;
    }

    const cached = loadCached();
    if (cached) {
      return {
        ...cached,
        status: "fallback",
        source: `Önbellek (${cached.updatedAt || "son kayıt"})`,
      };
    }

    return {
      rates: fillDerivedGold(structuredClone(BASELINE_RATES)),
      updatedAt: "Çevrimdışı Referans",
      source: "Referans Kurlar (Çevrimdışı)",
      status: "offline",
    };
  }

  function getUnitPrice(assetId, ratesMap, mode = "buying", manualOverrides = {}) {
    if (assetId === "TRY" || assetId === "VADELI") return 1;
    if (manualOverrides && manualOverrides[assetId] > 0) {
      return Number(manualOverrides[assetId]);
    }
    const q = ratesMap && ratesMap[assetId];
    if (!q) return 0;
    if (mode === "selling") return q.selling || q.buying || 0;
    if (mode === "mid") return ((q.buying || 0) + (q.selling || q.buying || 0)) / 2;
    return q.buying || q.selling || 0;
  }

  return {
    ASSETS,
    ASSET_MAP,
    BASELINE_RATES,
    fetchLiveRates,
    getUnitPrice,
  };
})();
