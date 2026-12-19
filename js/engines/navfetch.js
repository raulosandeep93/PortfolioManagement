/**
 * navfetch.js — Live NAV fetching via api.mfapi.in
 * Also resolves AMFI codes for demat CAS (which lacks them) via name search.
 */
(function (global) {
  'use strict';

  const navCache    = Object.create(null);  // amfiCode → { nav, date, schemeName }
  const searchCache = Object.create(null);  // key → amfiCode
  const TIMEOUT     = 12000;

  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, r) => setTimeout(() => r(new Error('timeout')), ms))]);
  }

  /* ── Fetch NAV by AMFI code ─────────────────────────────────── */
  async function fetchOne(amfiCode) {
    if (!amfiCode) return null;
    const key = String(amfiCode).trim();
    if (!key || key==='0') return null;
    if (navCache[key]) return navCache[key];
    try {
      const res  = await withTimeout(fetch(`https://api.mfapi.in/mf/${key}/latest`), TIMEOUT);
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.data?.[0]) return null;
      const entry = { nav:parseFloat(json.data[0].nav), date:json.data[0].date, schemeName:json?.meta?.scheme_name||'' };
      navCache[key] = entry;
      return entry;
    } catch (_) { return null; }
  }

  /* ── Search AMFI code by scheme name (for demat CAS) ───────── */
  async function queryMfApi(q) {
    if (!q || q.length < 3) return [];
    try {
      const res = await withTimeout(fetch(`https://api.mfapi.in/mf/search?q=${encodeURIComponent(q)}`), TIMEOUT);
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    } catch (_) { return []; }
  }

  async function searchAmfiCode(schemeName, isin) {
    // try ISIN first (in case API supports it)
    if (isin) {
      const key = 'isin:' + isin;
      if (searchCache[key]) return searchCache[key];
      const data = await queryMfApi(isin);
      if (data.length > 0) { searchCache[key] = String(data[0].schemeCode); return searchCache[key]; }
    }

    if (!schemeName) return null;
    const raw = schemeName.trim();
    const key = 'name:' + raw.toLowerCase();
    if (searchCache[key]) return searchCache[key];

    // Strip plan/option suffixes (with or without hyphens) for cleaner search
    const cleaned = raw
      .replace(/\(?\s*(?:De|Non-De)?mat\s*\)?/gi, ' ')
      .replace(/[-–]?\s*(?:Direct|Regular)\s*(?:Plan)?/gi, ' ')
      .replace(/[-–]?\s*(?:Growth|IDCW|Dividend)\s*(?:Option|Plan)?/gi, ' ')
      .replace(/\(\s*G\s*\)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const candidates = [cleaned.slice(0, 50)];
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length > 4) candidates.push(words.slice(0, 4).join(' '));
    if (words.length > 3) candidates.push(words.slice(0, 3).join(' '));

    // Handle SEBI/AMC fund renames (e.g. Mirae Asset)
    if (/Mirae\s+Asset/i.test(cleaned)) {
      if (/Emerging\s+Bluechip/i.test(cleaned)) candidates.push('Mirae Asset Large & Midcap');
      if (/Tax\s+Saver/i.test(cleaned)) candidates.push('Mirae Asset ELSS Tax Saver');
    }

    let data = [];
    for (const q of [...new Set(candidates)]) {
      data = await queryMfApi(q);
      if (data.length > 0) break;
    }
    if (data.length === 0) return null;

    const upperOrig = raw.toUpperCase();
    const wantDirect = upperOrig.includes('DIRECT');
    const wantRegular = upperOrig.includes('REGULAR');
    const wantIDCW = /IDCW|DIVIDEND/.test(upperOrig);

    const sorted = [...data].sort((a, b) => {
      const score = (s) => {
        let sc = 0;
        if (wantDirect) sc += (s.includes('DIRECT') ? 4 : -2);
        else if (wantRegular) sc += (s.includes('REGULAR') ? 4 : -2);
        else sc += (s.includes('DIRECT') ? 2 : 0);

        if (wantIDCW) sc += (/IDCW|DIVIDEND/.test(s) ? 3 : -2);
        else sc += (s.includes('GROWTH') ? 3 : -1);
        return sc;
      };
      const sA = score(a.schemeName.toUpperCase());
      const sB = score(b.schemeName.toUpperCase());
      if (sA === sB) {
        return Math.abs(a.schemeName.length - raw.length) - Math.abs(b.schemeName.length - raw.length);
      }
      return sB - sA;
    });

    searchCache[key] = String(sorted[0].schemeCode);
    return searchCache[key];
  }

  /* ── Fetch all NAVs (with AMFI code resolution for demat) ───── */
  async function fetchAll(schemes, onProgress) {
    // schemes: array of { amfiCode, name, isin }
    const CONCURRENCY = 5;
    const results     = {};
    let done          = 0;

    // Resolve missing AMFI codes first (batch)
    const needsSearch = schemes.filter(s => !s.amfiCode && (s.name || s.isin));
    for (let i = 0; i < needsSearch.length; i += CONCURRENCY) {
      const batch = needsSearch.slice(i, i + CONCURRENCY);
      await Promise.allSettled(batch.map(async s => {
        const code = await searchAmfiCode(s.name, s.isin);
        if (code) s.amfiCode = code;
      }));
    }

    // Now fetch NAVs
    const withCode = schemes.filter(s => s.amfiCode);
    const unique   = [...new Map(withCode.map(s => [s.amfiCode, s])).values()];

    for (let i = 0; i < unique.length; i += CONCURRENCY) {
      const batch = unique.slice(i, i + CONCURRENCY);
      await Promise.allSettled(batch.map(async s => {
        const entry = await fetchOne(s.amfiCode);
        if (entry) results[s.amfiCode] = entry;
        done++;
      }));
      if (onProgress) onProgress(done + needsSearch.length, unique.length + needsSearch.length);
    }

    return results;
  }

  /* ── Fetch 1Y and 3Y returns for a fund ─────────────────────── */
  async function fetchReturns(amfiCode) {
    if (!amfiCode) return null;
    const HISTORY_TIMEOUT = 25000; // History can be large
    try {
      const res = await withTimeout(fetch(`https://api.mfapi.in/mf/${amfiCode}`), HISTORY_TIMEOUT);
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.data || json.data.length < 5) return null;

      const data = json.data;
      const latestPrice = parseFloat(data[0].nav);
      const [d1, m1, y1] = data[0].date.split('-');
      const latestDate = new Date(+y1, +m1 - 1, +d1);
      
      const getCAGR = (days) => {
        const target = new Date(latestDate);
        target.setDate(target.getDate() - days);
        
        let entry = data.find(d => {
          const [day, mo, yr] = d.date.split('-');
          const dDate = new Date(+yr, +mo - 1, +day);
          return dDate <= target;
        });

        if (!entry) entry = data[data.length - 1]; // Use oldest available

        const oldPrice = parseFloat(entry.nav);
        if (!oldPrice || oldPrice <= 0) return null;

        const [d2, m2, y2] = entry.date.split('-');
        const oldDate = new Date(+y2, +m2 - 1, +d2);
        
        const yearsDiff = (latestDate - oldDate) / (1000 * 3600 * 24 * 365.25);
        if (yearsDiff < 0.1) return null; // Too little data for CAGR

        return (Math.pow(latestPrice / oldPrice, 1 / yearsDiff) - 1) * 100;
      };

      return {
        oneYear: getCAGR(365),
        threeYear: getCAGR(1095),
        schemeName: json.meta?.scheme_name
      };
    } catch (err) {
      console.warn(`[NavFetch] Error fetching history for ${amfiCode}:`, err);
      return null;
    }
  }

  /* ── Live GBP -> INR FX Rate ──────────────────────────────── */
  async function fetchGbpInrRate() {
    try {
      const res = await withTimeout(fetch('https://open.er-api.com/v6/latest/GBP'), TIMEOUT);
      if (res.ok) {
        const json = await res.json();
        const rate = parseFloat(json?.rates?.INR);
        if (rate > 10) return { rate, date: json.time_last_update_utc || '', source: 'open.er-api.com' };
      }
    } catch (_) {}

    try {
      const res = await withTimeout(fetch('https://api.frankfurter.dev/v1/latest?base=GBP&symbols=INR'), TIMEOUT);
      if (res.ok) {
        const json = await res.json();
        const rate = parseFloat(json?.rates?.INR);
        if (rate > 10) return { rate, date: json.date || '', source: 'frankfurter.dev' };
      }
    } catch (_) {}

    return null;
  }

  /* ── Live Barclays PLC (BARC.L) Quote in GBP ──────────────── */
  async function fetchBarclaysQuote() {
    try {
      const url = 'https://r.jina.ai/https://www.hl.co.uk/shares/shares-search-results/b/barclays-plc-ordinary-25p-3134865';
      const res = await withTimeout(fetch(url), TIMEOUT);
      if (!res.ok) return null;
      const text = await res.text();
      // HL quotes UK shares in pence, e.g. "Sell 401.75p" / "Buy 401.85p" / "Previous close 397.20p"
      const sellM = text.match(/Sell\s+([\d,]+(?:\.\d+)?)p/i);
      const buyM = text.match(/Buy\s+([\d,]+(?:\.\d+)?)p/i);
      const prevM = text.match(/Previous\s+close\s+([\d,]+(?:\.\d+)?)p/i);
      const rawPence = sellM?.[1] || buyM?.[1] || prevM?.[1];
      if (!rawPence) return null;
      const pence = parseFloat(rawPence.replace(/,/g, ''));
      if (!pence || isNaN(pence)) return null;
      return { priceGBP: pence / 100, pence, source: 'HL/LSE' };
    } catch (_) {
      return null;
    }
  }

  /* ── Live Indian Stocks (NSE) via Moneycontrol ────────────── */
  const SCID_STORAGE_KEY = 'folio_stock_scid_map';
  const stockPriceCache = Object.create(null);

  function loadScIdCache() {
    try {
      if (typeof localStorage === 'undefined') return {};
      return JSON.parse(localStorage.getItem(SCID_STORAGE_KEY) || '{}') || {};
    } catch (_) { return {}; }
  }

  function saveScIdCache(map) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(SCID_STORAGE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  async function resolveMoneycontrolId(symbol, scIdCache) {
    const cleanSym = String(symbol || '').trim().toUpperCase().replace(/-(?:EQ|BE|BZ|SM|ST)$/i, '').replace(/#$/, '');
    if (!cleanSym) return null;
    if (scIdCache[cleanSym]) return scIdCache[cleanSym];

    try {
      const url = `https://www.moneycontrol.com/mccode/common/autosuggestion_solr.php?classic=true&query=${encodeURIComponent(cleanSym)}&type=1&format=json`;
      const res = await withTimeout(fetch(url), TIMEOUT);
      if (!res.ok) return null;
      const list = await res.json();
      if (!Array.isArray(list) || list.length === 0) return null;

      // Prefer exact NSE symbol match inside pdt_dis_nm (e.g. "<span>INE..., JSWSTEEL, 500228</span>")
      const exactRe = new RegExp(`(?:^|[,\\s>])${cleanSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[,\\s<]|$)`, 'i');
      const match = list.find(item => item.sc_id && exactRe.test(item.pdt_dis_nm || '')) || list.find(item => item.sc_id);
      if (!match?.sc_id) return null;

      scIdCache[cleanSym] = match.sc_id;
      return match.sc_id;
    } catch (_) {
      return null;
    }
  }

  async function fetchIndianStockPrice(symbol, scIdCache) {
    const cleanSym = String(symbol || '').trim().toUpperCase().replace(/-(?:EQ|BE|BZ|SM|ST)$/i, '').replace(/#$/, '');
    if (!cleanSym) return null;
    if (stockPriceCache[cleanSym]) return stockPriceCache[cleanSym];

    const cache = scIdCache || loadScIdCache();
    const scId = await resolveMoneycontrolId(cleanSym, cache);
    if (!scId) return null;

    try {
      const res = await withTimeout(fetch(`https://priceapi.moneycontrol.com/pricefeed/nse/equitycash/${encodeURIComponent(scId)}`), TIMEOUT);
      if (!res.ok) return null;
      const json = await res.json();
      const price = parseFloat(json?.data?.pricecurrent);
      if (!price || isNaN(price)) return null;
      const prevClose = parseFloat(json?.data?.priceprevclose) || 0;
      const entry = { price, prevClose, lastupd: json?.data?.lastupd || '', scId };
      stockPriceCache[cleanSym] = entry;
      return entry;
    } catch (_) {
      return null;
    }
  }

  async function fetchAllIndianStocks(symbols, onProgress) {
    const unique = [...new Set((symbols || []).map(s => String(s || '').trim()).filter(Boolean))];
    const results = {};
    if (unique.length === 0) return results;

    const scIdCache = loadScIdCache();
    const CONCURRENCY = 5;
    let done = 0;

    for (let i = 0; i < unique.length; i += CONCURRENCY) {
      const batch = unique.slice(i, i + CONCURRENCY);
      await Promise.allSettled(batch.map(async sym => {
        const quote = await fetchIndianStockPrice(sym, scIdCache);
        if (quote) results[sym] = quote;
        done++;
        if (onProgress) onProgress(done, unique.length);
      }));
    }

    saveScIdCache(scIdCache);
    return results;
  }

  global.NavFetch = {
    fetchOne,
    fetchAll,
    searchAmfiCode,
    fetchReturns,
    fetchGbpInrRate,
    fetchBarclaysQuote,
    fetchIndianStockPrice,
    fetchAllIndianStocks
  };
})(window);
