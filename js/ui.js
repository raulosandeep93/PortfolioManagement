/**
 * ui.js — Rendering layer for FolioSense
 * Exposes: window.UI
 */
(function (global) {
  'use strict';

  /* ══════════════════════════════════════════ FORMAT HELPERS */
  const fmt = (n) => typeof n === 'number' && isFinite(n)
    ? '₹' + Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })
    : '—';

  const fmtPct = (n) => typeof n === 'number' && isFinite(n)
    ? (n >= 0 ? '+' : '') + n.toFixed(2) + '%'
    : '—';

  const fmtXIRR = (n) => typeof n === 'number' && isFinite(n)
    ? (n * 100).toFixed(2) + '%'
    : '—';

  const fmtUnits = (n) => typeof n === 'number' && isFinite(n)
    ? n.toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
    : '—';

  const fmtNav = (n) => typeof n === 'number' && isFinite(n)
    ? '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
    : '—';

  const fmtDate = (d) => {
    if (!d) return '—';
    const dt = typeof d === 'string' ? new Date(d) : d;
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  /* ══════════════════════════════════════════ PERSON COLORS & ALL PERSONS */
  const PERSON_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ef4444', '#ec4899', '#14b8a6', '#06b6d4', '#eab308'];

  function personColor(idx) { return PERSON_COLORS[idx % PERSON_COLORS.length]; }

  function personColorByName(name) {
    if (!name) return '#64748b';
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash) + name.charCodeAt(i);
    return PERSON_COLORS[Math.abs(hash) % PERSON_COLORS.length];
  }

  function getAllPersonNames(state) {
    if (!state) return [];
    const names = new Set();
    // 1. MF — manual holder only
    (state.portfolios || []).forEach(p => {
      const n = (p.holder || '').trim();
      if (n) names.add(n);
    });
    // 2. NPS — manual holder only
    (state.npsPortfolios || []).forEach(p => {
      const n = (p.holder || '').trim();
      if (n) names.add(n);
    });
    // 3. Indian Stocks
    (state.stocksPortfolios || []).forEach(p => {
      const n = (p.holder || '').trim();
      if (n) names.add(n);
      (p.holdings || []).forEach(h => {
        if (h.holder && h.holder.trim()) names.add(h.holder.trim());
      });
    });
    // 4. Savings
    const savings = state.savings || {};
    ['accounts', 'fds', 'rds'].forEach(k => {
      (savings[k] || []).forEach(item => {
        if (item.holder && item.holder.trim()) names.add(item.holder.trim());
      });
    });
    // 5. Barclays Foreign
    const foreign = state.foreignEquities?.barclays;
    if (foreign) {
      if (foreign.holder && foreign.holder.trim()) names.add(foreign.holder.trim());
      (foreign.grants || []).forEach(g => {
        if (g.holder && g.holder.trim()) names.add(g.holder.trim());
      });
    }
    // 6. NSC
    (state.nsc || []).forEach(item => {
      if (item.holder && item.holder.trim()) names.add(item.holder.trim());
    });
    // 7. EPF
    (state.epf || []).forEach(item => {
      const n = (item.holder || item.name || '').trim();
      if (n) names.add(n);
    });
    // 8. Expenses
    (state.expenses?.transactions || []).forEach(tx => {
      if (tx.holder && tx.holder.trim()) names.add(tx.holder.trim());
    });
    // 9. Debts / Loans
    (state.debts || []).forEach(item => {
      if (item.holder && item.holder.trim()) names.add(item.holder.trim());
    });
    return Array.from(names);
  }

  /* ══════════════════════════════════════════ TOAST */
  function toast(type, title, msg, durationMs = 4000) {
    const icons = { success: '✅', error: '❌', info: 'ℹ️', warning: '⚠️' };
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${icons[type] || '🔔'}</span>
      <div class="toast-body"><div class="toast-title">${title}</div><div class="toast-msg">${msg}</div></div>`;
    document.getElementById('toast-container').prepend(el);
    setTimeout(() => el.remove(), durationMs);
  }

  /* ══════════════════════════════════════════ LOADING */
  function showLoading(title, sub, pct) {
    document.getElementById('loading-overlay').style.display = 'flex';
    setLoading(title, sub, pct);
  }
  function setLoading(title, sub, pct) {
    if (title) document.getElementById('loading-title').textContent = title;
    if (sub) document.getElementById('loading-sub').textContent = sub;
    if (pct != null) document.getElementById('loading-progress-fill').style.width = pct + '%';
  }
  function hideLoading() {
    document.getElementById('loading-overlay').style.display = 'none';
  }

  /* ══════════════════════════════════════════ GOALS STORAGE */
  const GOALS_STORAGE_KEY = 'foliosense_goals';
  let _storedGoals = null;

  function mergeGoalsMetadata(a = {}, b = {}) {
    const merged = {};
    const allKeys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const k of allKeys) {
      const mA = a ? a[k] : null;
      const mB = b ? b[k] : null;
      if (!mA) { merged[k] = mB; continue; }
      if (!mB) { merged[k] = mA; continue; }
      const aHasTarget = (mA.targetAmount && mA.targetAmount > 0);
      const bHasTarget = (mB.targetAmount && mB.targetAmount > 0);
      if (bHasTarget && !aHasTarget) {
        merged[k] = Object.assign({}, mA, mB);
      } else if (aHasTarget && !bHasTarget) {
        merged[k] = Object.assign({}, mB, mA);
      } else {
        merged[k] = Object.assign({}, mA, mB);
      }
    }
    return merged;
  }

  function getGoalsMap() {
    let localGoals = {};
    try {
      localGoals = JSON.parse(localStorage.getItem(GOALS_STORAGE_KEY)) || {};
    } catch {
      localGoals = {};
    }
    const appGoals = global.appState?.goals || _storedGoals || {};
    const merged = Object.assign({}, localGoals, appGoals);
    _storedGoals = merged;
    if (global.appState) global.appState.goals = merged;
    return merged;
  }

  function saveGoal(key, val) {
    const map = getGoalsMap();
    if (!val || !val.trim()) {
      delete map[key];
    } else {
      const gName = val.trim();
      map[key] = gName;
      // Auto-ensure goalsMetadata entry exists so details are never lost
      const meta = getGoalsMeta();
      if (!meta[gName]) {
        meta[gName] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
        saveGoalMeta(gName, meta[gName]);
      }
    }
    _storedGoals = map;
    if (global.appState) global.appState.goals = map;
    localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(map));
    // Keep the main state blob in sync so data survives reload
    if (global._FolioSense?.saveState) global._FolioSense.saveState();
  }

  function getGoal(key) {
    return getGoalsMap()[key] || '';
  }

  const GOALS_META_KEY = 'foliosense_goals_meta';
  let _goalsMeta = null;

  function getGoalsMeta() {
    let localMeta = {};
    try {
      localMeta = JSON.parse(localStorage.getItem(GOALS_META_KEY)) || {};
    } catch {
      localMeta = {};
    }
    const appMeta = global.appState?.goalsMetadata || _goalsMeta || {};
    const merged = mergeGoalsMetadata(localMeta, appMeta);
    _goalsMeta = merged;
    if (global.appState) global.appState.goalsMetadata = merged;
    return merged;
  }

  function saveGoalMeta(goalName, data) {
    const meta = getGoalsMeta();
    meta[goalName] = data;
    _goalsMeta = meta;
    if (global.appState) global.appState.goalsMetadata = meta;
    localStorage.setItem(GOALS_META_KEY, JSON.stringify(meta));
    // Keep the main state blob in sync so data survives reload
    if (global._FolioSense?.saveState) global._FolioSense.saveState();
  }

  function deleteGoal(goalName) {
    if (!goalName) return;
    const confirmed = confirm(`Are you sure you want to delete the goal "${goalName}"?\n\nThis will remove the goal and unlink all tagged investments.`);
    if (!confirmed) return;

    // 1. Remove from goalsMetadata
    const goalsMeta = getGoalsMeta();
    if (goalsMeta && goalsMeta[goalName]) {
      delete goalsMeta[goalName];
      _goalsMeta = goalsMeta;
      if (global.appState) global.appState.goalsMetadata = goalsMeta;
      localStorage.setItem(GOALS_META_KEY, JSON.stringify(goalsMeta));
    }

    // 2. Remove from goals map (MF schemes, global goals, etc.)
    const goalsMap = getGoalsMap();
    let mapChanged = false;
    Object.keys(goalsMap).forEach(key => {
      if (goalsMap[key] === goalName) {
        delete goalsMap[key];
        mapChanged = true;
      }
    });
    if (mapChanged) {
      _storedGoals = goalsMap;
      if (global.appState) global.appState.goals = goalsMap;
      localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(goalsMap));
    }

    // 3. Unlink cached in-memory rows
    if (Array.isArray(_allRows)) {
      _allRows.forEach(r => {
        if (r.goal === goalName) r.goal = '';
      });
    }

    // 4. Unlink Bank Savings
    const savings = global.appState?.savings;
    if (savings) {
      ['accounts', 'fds', 'rds'].forEach(cat => {
        (savings[cat] || []).forEach(item => {
          if (item.goal === goalName) item.goal = '';
        });
      });
      localStorage.setItem('folio_savings', JSON.stringify(savings));
    }

    // 5. Unlink Foreign Equities (Barclays)
    if (global.appState?.foreignEquities?.barclays?.goal === goalName) {
      global.appState.foreignEquities.barclays.goal = '';
      localStorage.setItem('folio_foreign', JSON.stringify(global.appState.foreignEquities));
    }

    // 6. Unlink NSC
    if (Array.isArray(global.appState?.nsc)) {
      global.appState.nsc.forEach(item => {
        if (item.goal === goalName) item.goal = '';
      });
      localStorage.setItem('folio_nsc', JSON.stringify(global.appState.nsc));
    }

    // 7. Unlink EPF
    if (Array.isArray(global.appState?.epf)) {
      global.appState.epf.forEach(item => {
        if (item.goal === goalName) item.goal = '';
      });
      localStorage.setItem('folio_epf', JSON.stringify(global.appState.epf));
    }

    // 8. Clear on-screen input elements if they hold this goal
    const stockGoalEl = document.getElementById('stocks-global-goal');
    if (stockGoalEl && stockGoalEl.value === goalName) stockGoalEl.value = '';
    const npsGoalEl = document.getElementById('nps-global-goal');
    if (npsGoalEl && npsGoalEl.value === goalName) npsGoalEl.value = '';
    const barcGoalEl = document.getElementById('barclays-goal-input');
    if (barcGoalEl && barcGoalEl.value === goalName) barcGoalEl.value = '';

    // 9. Update suggestion datalists across the app
    ['barclays-goals-list', 'nsc-goals-list', 'epf-goals-list'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        const goalNames = Object.keys(getGoalsMeta());
        el.innerHTML = goalNames.map(n => `<option value="${n}">`).join('');
      }
    });

    // 10. Mark dirty and save state
    if (global.appState) global.appState.isDirtySinceExport = true;
    if (global._FolioSense?.saveState) global._FolioSense.saveState();

    toast('info', 'Goal Deleted', `Goal "${goalName}" removed.`);

    // 11. Refresh dashboard views & goals screen
    if (global.refreshDashboard) {
      global.refreshDashboard();
    }
    renderGoalsDashboard(global.appState?.portfolios || [], global.appState?.npsPortfolios || []);
  }

  function buildExportAnalysis(currentState) {
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const ensurePerson = (map, rawName) => {
      const name = (rawName || '').trim() || 'Unassigned';
      if (!map[name]) {
        map[name] = {
          summary: {
            totalCurrentValue: 0,
            totalInvested: 0,
            byAssetClass: {
              mutualFunds: 0,
              indianStocks: 0,
              nps: 0,
              foreignEquities: 0,
              bankSavings: 0,
              nsc: 0,
              epf: 0
            }
          },
          mutualFunds: [],
          indianStocks: [],
          nps: [],
          foreignEquities: [],
          bankSavings: { accounts: [], fds: [], rds: [] },
          nsc: [],
          epf: [],
          debts: []
        };
      }
      return map[name];
    };

    const byPerson = {};
    const liveNavMap = currentState.liveNavMap || {};
    const goalsMap = getGoalsMap();
    const goalsMeta = getGoalsMeta();

    // 1. Mutual Funds
    (currentState.portfolios || []).forEach(portfolio => {
      const pEntry = ensurePerson(byPerson, portfolio.holder);
      const summary = Analytics.computePortfolioSummary([portfolio], liveNavMap);
      (summary.folios || portfolio.folios || []).forEach(folio => {
        (folio.schemes || []).forEach(scheme => {
          const units = parseFloat(scheme.closingUnits || 0);
          if (units <= 0.001) return;
          const a = scheme.analytics || Analytics.computeSchemeAnalytics(scheme, liveNavMap[scheme.amfiCode]);
          const goalKey = (folio.folio || 'NA') + '_' + (scheme.isin || scheme.amfiCode || scheme.name || 'NA');
          const cur = a.currentValue || 0;
          const inv = a.totalInvested || 0;
          const activeSIP = Analytics.computeActiveSIP ? Analytics.computeActiveSIP(scheme.transactions || []) : 0;

          pEntry.mutualFunds.push({
            schemeName: scheme.name || '—',
            amc: folio.amc || '',
            folio: folio.folio || '',
            category: a.category || 'EQUITY',
            isin: scheme.isin || '',
            units: r2(units),
            casNav: r2(a.casNav),
            liveNav: a.liveNav ? r2(a.liveNav) : null,
            invested: r2(inv),
            currentValue: r2(cur),
            gainLoss: r2(a.gainLoss),
            absoluteReturnPct: r2(a.absoluteReturn),
            xirrPct: a.xirr != null ? r2(a.xirr * 100) : null,
            activeMonthlySIP: r2(activeSIP),
            goal: goalsMap[goalKey] || ''
          });
          pEntry.summary.byAssetClass.mutualFunds += cur;
          pEntry.summary.totalCurrentValue += cur;
          pEntry.summary.totalInvested += inv;
        });
      });
    });

    // 2. Indian Stocks
    (currentState.stocksPortfolios || []).forEach(p => {
      const stmtHolder = p.holder || '';
      (p.holdings || []).forEach(h => {
        const pEntry = ensurePerson(byPerson, h.holder || stmtHolder);
        const cur = h.currentValue || 0;
        const inv = h.invested || 0;
        pEntry.indianStocks.push({
          instrument: h.instrument,
          qty: h.qty || 0,
          avgCost: r2(h.avgCost),
          ltp: r2(h.ltp),
          invested: r2(inv),
          currentValue: r2(cur),
          pnl: r2(h.pnl),
          netChangePct: r2(h.netChangePct),
          goal: goalsMap['STOCKS_GLOBAL_GOAL'] || ''
        });
        pEntry.summary.byAssetClass.indianStocks += cur;
        pEntry.summary.totalCurrentValue += cur;
        pEntry.summary.totalInvested += inv;
      });
    });

    // 3. NPS
    const globalNPSGoal = goalsMap['NPS_GLOBAL_GOAL'] || '';
    (currentState.npsPortfolios || []).forEach((portfolio, idx) => {
      const pEntry = ensurePerson(byPerson, portfolio.holder);
      (portfolio.tiers || []).forEach(tier => {
        (tier.schemes || []).forEach(scheme => {
          const a = scheme.analytics || {};
          const cur = a.currentValue || scheme.currentValue || 0;
          const inv = a.totalInvested || 0;
          const tierKey = (tier.tier || '').replace(/\s+/g, '');
          const goalKey = `NPS_${tierKey}_${scheme.assetClass}`;
          pEntry.nps.push({
            statement: portfolio._filename || `NPS Statement ${idx + 1}`,
            tier: tier.tier,
            schemeName: scheme.name,
            assetClass: scheme.assetClass,
            units: r2(scheme.units),
            nav: r2(scheme.nav),
            invested: r2(inv),
            currentValue: r2(cur),
            gainLoss: r2(a.gainLoss),
            xirrPct: a.xirr != null ? r2(a.xirr * 100) : null,
            goal: goalsMap[goalKey] || globalNPSGoal
          });
          pEntry.summary.byAssetClass.nps += cur;
          pEntry.summary.totalCurrentValue += cur;
          pEntry.summary.totalInvested += inv;
        });
      });
    });

    // 4. Foreign Equities (Barclays)
    const barc = currentState.foreignEquities?.barclays;
    if (barc && Array.isArray(barc.grants)) {
      const BARC_PRICE_GBP = parseFloat(barc.marketPriceGBP) || 2.52;
      const GBP_INR = parseFloat(barc.gbpInrRate) || 105.40;
      const bHolder = barc.holder || '';
      barc.grants.forEach(g => {
        const pEntry = ensurePerson(byPerson, g.holder || bHolder);
        const cur = (parseFloat(g.qty) || 0) * BARC_PRICE_GBP * GBP_INR;
        pEntry.foreignEquities.push({
          company: 'Barclays',
          grantDate: g.date || '',
          qty: parseFloat(g.qty) || 0,
          priceGBP: BARC_PRICE_GBP,
          gbpInrRate: GBP_INR,
          currentValueINR: r2(cur),
          goal: barc.goal || ''
        });
        pEntry.summary.byAssetClass.foreignEquities += cur;
        pEntry.summary.totalCurrentValue += cur;
      });
    }

    // 5. Bank Savings (Accounts, FDs, RDs)
    const savings = currentState.savings || { accounts: [], fds: [], rds: [] };
    (savings.accounts || []).forEach(a => {
      const pEntry = ensurePerson(byPerson, a.holder);
      const val = parseFloat(a.balance) || 0;
      pEntry.bankSavings.accounts.push({
        bank: a.bank,
        type: a.type || 'Savings',
        balance: r2(val),
        interestRatePct: parseFloat(a.rate) || 0,
        goal: a.goal || ''
      });
      pEntry.summary.byAssetClass.bankSavings += val;
      pEntry.summary.totalCurrentValue += val;
    });
    (savings.fds || []).forEach(f => {
      const pEntry = ensurePerson(byPerson, f.holder);
      const val = parseFloat(f.principal) || 0;
      pEntry.bankSavings.fds.push({
        bank: f.bank,
        principal: r2(val),
        maturityValue: r2(f.maturityVal || val),
        interestRatePct: parseFloat(f.rate) || 0,
        maturityDate: f.maturityDate || '',
        goal: f.goal || ''
      });
      pEntry.summary.byAssetClass.bankSavings += val;
      pEntry.summary.totalCurrentValue += val;
    });
    (savings.rds || []).forEach(r => {
      const pEntry = ensurePerson(byPerson, r.holder);
      const val = parseFloat(r.principal) || 0;
      pEntry.bankSavings.rds.push({
        bank: r.bank,
        depositedPrincipal: r2(val),
        maturityValue: r2(r.maturityVal || val),
        interestRatePct: parseFloat(r.rate) || 0,
        maturityDate: r.maturityDate || '',
        goal: r.goal || ''
      });
      pEntry.summary.byAssetClass.bankSavings += val;
      pEntry.summary.totalCurrentValue += val;
    });

    // 6. NSC
    (currentState.nsc || []).forEach(item => {
      const pEntry = ensurePerson(byPerson, item.holder);
      const principal = parseFloat(item.amount) || 0;
      const rate = (parseFloat(item.rate) || 7.7) / 100;
      const pDate = new Date(item.date);
      const yearsHeld = (new Date() - pDate) / (1000 * 60 * 60 * 24 * 365.25);
      const maturityDate = new Date(pDate);
      maturityDate.setFullYear(maturityDate.getFullYear() + 5);
      const cur = maturityDate > new Date()
        ? principal * Math.pow(1 + rate, Math.max(0, yearsHeld))
        : 0;
      pEntry.nsc.push({
        label: item.label || 'NSC',
        principal: r2(principal),
        currentValue: r2(cur),
        ratePct: parseFloat(item.rate) || 7.7,
        purchaseDate: item.date || '',
        maturityDate: !isNaN(maturityDate) ? maturityDate.toISOString().split('T')[0] : '',
        goal: item.goal || ''
      });
      pEntry.summary.byAssetClass.nsc += cur;
      pEntry.summary.totalCurrentValue += cur;
      pEntry.summary.totalInvested += principal;
    });

    // 7. EPF
    (currentState.epf || []).forEach(item => {
      const pEntry = ensurePerson(byPerson, item.holder || item.name);
      const emp = parseFloat(item.employeeShare) || 0;
      const empr = parseFloat(item.employerShare) || 0;
      const pen = parseFloat(item.pensionShare) || 0;
      const total = emp + empr; // Excludes non-withdrawable EPS pension share
      pEntry.epf.push({
        name: item.name || item.holder || 'EPF Account',
        uan: item.uan || '',
        memberId: item.memberId || '',
        employeeShare: r2(emp),
        employerShare: r2(empr),
        pensionShare: r2(pen),
        totalBalance: r2(total),
        goal: item.goal || ''
      });
      pEntry.summary.byAssetClass.epf += total;
      pEntry.summary.totalCurrentValue += total;
    });

    // 8. Debts / Loans
    let overallDebt = 0;
    (currentState.debts || []).forEach(item => {
      const pEntry = ensurePerson(byPerson, item.holder);
      const outstanding = parseFloat(item.outstanding) || 0;
      const emi = parseFloat(item.emi) || 0;
      const rate = parseFloat(item.rate) || 0;
      pEntry.debts.push({
        type: item.type || 'Home Loan',
        lender: item.lender || '',
        sanctionedAmount: r2(item.sanctionedAmount || 0),
        outstanding: r2(outstanding),
        ratePct: rate,
        emi: r2(emi),
        remainingMonths: parseInt(item.remainingMonths, 10) || 0
      });
      pEntry.summary.totalDebt = (pEntry.summary.totalDebt || 0) + outstanding;
      overallDebt += outstanding;
    });

    // Round person summaries & build overall summary
    const overallByAsset = {
      mutualFunds: 0,
      indianStocks: 0,
      nps: 0,
      foreignEquities: 0,
      bankSavings: 0,
      nsc: 0,
      epf: 0
    };
    let overallCurrent = 0;
    let overallInvested = 0;

    const selectedFY = parseInt(currentState.selectedTaxFY, 10) || (global.AdvanceTax ? global.AdvanceTax.getCurrentFYStartYear() : 2026);
    const fyProfiles = (currentState.taxProfiles && currentState.taxProfiles[String(selectedFY)]) || {};

    Object.entries(byPerson).forEach(([personName, pEntry]) => {
      overallCurrent += pEntry.summary.totalCurrentValue;
      overallInvested += pEntry.summary.totalInvested;
      pEntry.summary.totalCurrentValue = r2(pEntry.summary.totalCurrentValue);
      pEntry.summary.totalInvested = r2(pEntry.summary.totalInvested);
      pEntry.summary.totalDebt = r2(pEntry.summary.totalDebt || 0);
      pEntry.summary.netWorthAfterDebt = r2(pEntry.summary.totalCurrentValue - pEntry.summary.totalDebt);
      Object.keys(overallByAsset).forEach(k => {
        overallByAsset[k] += pEntry.summary.byAssetClass[k];
        pEntry.summary.byAssetClass[k] = r2(pEntry.summary.byAssetClass[k]);
      });
      if (global.AdvanceTax && personName !== 'Unassigned') {
        const t = global.AdvanceTax.computeTaxForPerson(currentState, personName, fyProfiles[personName] || {}, selectedFY);
        pEntry.advanceTax = {
          financialYear: global.AdvanceTax.getFYLabel(selectedFY),
          regime: t.regime,
          grossTotalIncome: r2(t.grossTotalIncome),
          taxableNormal: r2(t.taxableNormal),
          totalSTCG: r2(t.totalSTCG),
          totalLTCG: r2(t.totalLTCG),
          fnoPnL: r2(t.fnoPnL),
          totalTaxLiability: r2(t.totalTaxLiability),
          tdsDeducted: r2(t.tdsDeducted),
          netAdvanceTaxPayable: r2(t.netAdvanceTaxPayable),
          totalAdvancePaid: r2(t.totalAdvancePaid),
          remainingTax: r2(t.remainingTax),
          schedule: t.schedule.map(q => ({
            quarter: q.id,
            dueDate: q.label,
            cumPct: q.pct,
            cumTarget: r2(q.cumTarget),
            paidInQ: r2(q.paidInQ),
            dueNow: r2(q.dueNow)
          }))
        };
      }
    });

    Object.keys(overallByAsset).forEach(k => {
      overallByAsset[k] = r2(overallByAsset[k]);
    });

    // 8. Goals summary
    const goalValues = {};
    const goalSIPs = {};
    Object.values(byPerson).forEach(pEntry => {
      pEntry.mutualFunds.forEach(m => {
        if (!m.goal) return;
        goalValues[m.goal] = (goalValues[m.goal] || 0) + m.currentValue;
        goalSIPs[m.goal] = (goalSIPs[m.goal] || 0) + (m.activeMonthlySIP || 0);
      });
      pEntry.indianStocks.forEach(s => {
        if (s.goal) goalValues[s.goal] = (goalValues[s.goal] || 0) + s.currentValue;
      });
      pEntry.nps.forEach(n => {
        if (n.goal) goalValues[n.goal] = (goalValues[n.goal] || 0) + n.currentValue;
      });
      pEntry.foreignEquities.forEach(f => {
        if (f.goal) goalValues[f.goal] = (goalValues[f.goal] || 0) + f.currentValueINR;
      });
      [...pEntry.bankSavings.accounts, ...pEntry.bankSavings.fds, ...pEntry.bankSavings.rds].forEach(b => {
        if (b.goal) goalValues[b.goal] = (goalValues[b.goal] || 0) + (b.balance ?? b.principal ?? b.depositedPrincipal ?? 0);
      });
      pEntry.nsc.forEach(c => {
        if (c.goal) goalValues[c.goal] = (goalValues[c.goal] || 0) + c.currentValue;
      });
      pEntry.epf.forEach(e => {
        if (e.goal) goalValues[e.goal] = (goalValues[e.goal] || 0) + e.employeeShare + e.employerShare;
      });
    });

    const allGoalNames = Array.from(new Set([...Object.keys(goalsMeta), ...Object.keys(goalValues)]));
    const goals = allGoalNames.map(name => {
      const meta = goalsMeta[name] || { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
      const current = goalValues[name] || 0;
      const target = meta.targetAmount || 0;
      const years = meta.yearsToGoal || 10;
      const inflation = meta.inflation != null ? meta.inflation : 7;
      const adjustedTarget = target > 0 ? target * Math.pow(1 + inflation / 100, years) : 0;
      return {
        name,
        targetAmount: r2(target),
        yearsToGoal: years,
        expectedReturnPct: meta.expectedReturn || 12,
        inflationPct: inflation,
        adjustedTarget: r2(adjustedTarget),
        currentValue: r2(current),
        activeMonthlySIP: r2(goalSIPs[name] || 0),
        progressPct: adjustedTarget > 0 ? r2((current / adjustedTarget) * 100) : 0
      };
    });

    return {
      currency: 'INR',
      overallSummary: {
        totalCurrentValue: r2(overallCurrent),
        totalInvested: r2(overallInvested),
        totalDebt: r2(overallDebt),
        netWorthAfterDebt: r2(overallCurrent - overallDebt),
        byAssetClass: overallByAsset
      },
      byPerson,
      goals
    };
  }

  function exportFullBackup(appState) {
    const currentState = appState || global.appState || {};
    const personsList = getAllPersonNames(currentState);
    const data = {
      type: 'foliosense_full_backup',
      version: '1.2',
      timestamp: new Date().toISOString(),
      metadata: {
        persons: personsList,
        totalAssets: Object.keys(currentState).length
      },
      analysis: buildExportAnalysis(currentState),
      payload: {
        state: currentState,
        goals: getGoalsMap(),
        goalsMeta: getGoalsMeta()
      }
    };

    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(data, null, 2));
    const dlAnchorElem = document.createElement('a');
    dlAnchorElem.setAttribute("href", dataStr);
    dlAnchorElem.setAttribute("download", `foliosense_backup_${new Date().toISOString().split('T')[0]}.json`);
    document.body.appendChild(dlAnchorElem);
    dlAnchorElem.click();
    dlAnchorElem.remove();
    toast('success', 'Backup Exported', 'Full backup with all segregated holdings has been downloaded.');
  }

  function importFullData(jsonString, onComplete) {
    try {
      const parsed = JSON.parse(jsonString);
      if (!parsed || typeof parsed !== 'object') throw new Error("Invalid format");
      if (parsed.type === 'foliosense_full_backup' && parsed.payload) {
        const { state, goals, goalsMeta } = parsed.payload;
        if (state) localStorage.setItem('foliosense_state', JSON.stringify(state));
        if (goals) {
          _storedGoals = goals;
          localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(goals));
        }
        if (goalsMeta) {
          _goalsMeta = goalsMeta;
          localStorage.setItem(GOALS_META_KEY, JSON.stringify(goalsMeta));
        }
        toast('success', 'Backup Restored', 'All data and portfolios have been loaded.');
      } else {
        const map = getGoalsMap();
        Object.assign(map, parsed);
        _storedGoals = map;
        localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(map));
        toast('success', 'Goals Imported', 'Goal mappings have been merged into your current state.');
      }
      if (onComplete) onComplete();
    } catch (e) {
      console.error('Import error:', e);
      toast('error', 'Import Failed', 'The selected file is not a valid FolioSense data file.');
    }
  }

  /* ══════════════════════════════════════════ SUMMARY CARDS */
  function renderSummaryCards(summary) {
    if (!summary) return;
    const { totalInvested, totalCurrentValue, totalGainLoss, absoluteReturn, portfolioXIRR } = summary;

    document.getElementById('sc-invested-val').textContent = fmt(totalInvested);
    document.getElementById('sc-invested-sub').textContent = '';
    document.getElementById('sc-current-val').textContent = fmt(totalCurrentValue);

    const gainEl = document.getElementById('sc-gain');
    const gainValEl = document.getElementById('sc-gain-val');
    const gainPctEl = document.getElementById('sc-gain-pct');
    const glSign = totalGainLoss >= 0 ? '+' : '-';
    gainValEl.textContent = glSign + fmt(Math.abs(totalGainLoss));
    gainPctEl.textContent = fmtPct(absoluteReturn);
    gainPctEl.className = 'sc-sub ' + (absoluteReturn >= 0 ? 'positive' : 'negative');
    gainEl.classList.toggle('negative', totalGainLoss < 0);

    document.getElementById('sc-xirr-val').textContent =
      portfolioXIRR != null ? fmtXIRR(portfolioXIRR) : '—';
  }

  /* ══════════════════════════════════════════ PERSON TABS */
  function renderPersonTabs(stateOrPortfolios, activeName) {
    const container = document.getElementById('nav-person-tabs');
    const personBar = document.getElementById('person-bar');
    const filterSel = document.getElementById('table-filter-person');
    if (!container) return;

    container.innerHTML = '';
    if (filterSel) filterSel.innerHTML = '<option value="">All Persons</option>';

    // Determine all known persons across the entire state
    const state = (stateOrPortfolios && stateOrPortfolios.portfolios) ? stateOrPortfolios : global.appState;
    let names = [];
    if (state) {
      names = getAllPersonNames(state);
    } else if (Array.isArray(stateOrPortfolios)) {
      names = Array.from(new Set(stateOrPortfolios.map(p => p.holder || p._filename || 'Unknown')));
    }

    // Populate datalist for autocomplete in inputs & modals
    const datalist = document.getElementById('global-persons-list');
    if (datalist) {
      datalist.innerHTML = names.map(n => `<option value="${n}">`).join('');
    }

    // If no distinct persons at all, hide the person bar
    if (names.length === 0) {
      if (personBar) personBar.style.display = 'none';
      container.style.display = 'none';
      return;
    }

    if (personBar) personBar.style.display = 'block';
    container.style.display = 'flex';

    const allTab = document.createElement('button');
    allTab.className = 'person-tab' + (!activeName ? ' active' : '');
    allTab.textContent = '🔗 All Portfolios';
    allTab.dataset.person = '';
    container.appendChild(allTab);

    names.forEach((name, idx) => {
      const color = personColorByName(name);
      const tab = document.createElement('button');
      tab.className = 'person-tab' + (activeName === name ? ' active' : '');
      tab.innerHTML = `<span class="tab-dot" style="background:${color}"></span>${name}`;
      tab.dataset.person = name;
      container.appendChild(tab);

      if (filterSel) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        filterSel.appendChild(opt);
      }
    });
  }

  /* ══════════════════════════════════════════ CHARTS */
  let chartAMC = null, chartCat = null, chartTop = null;
  const CHART_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ef4444', '#ec4899', '#14b8a6', '#f97316', '#06b6d4', '#a3e635'];

  function destroyCharts() {
    [chartAMC, chartCat, chartTop].forEach(c => c?.destroy());
    chartAMC = chartCat = chartTop = null;
  }

  function renderCharts(rows) {
    destroyCharts();
    const amcMap = {};
    for (const r of rows) { amcMap[r.amc] = (amcMap[r.amc] || 0) + (r.analytics?.currentValue || 0); }
    const amcLabels = Object.keys(amcMap).sort((a, b) => amcMap[b] - amcMap[a]);
    const amcData = amcLabels.map(k => amcMap[k]);

    chartAMC = new Chart(document.getElementById('chart-amc'), {
      type: 'doughnut',
      data: {
        labels: amcLabels,
        datasets: [{ data: amcData, backgroundColor: CHART_COLORS, borderColor: 'transparent', hoverOffset: 6 }],
      },
      options: chartDoughnutOptions(),
    });

    const catMap = { EQUITY: 0, DEBT: 0, HYBRID: 0, OTHER: 0 };
    for (const r of rows) catMap[r.analytics?.category || 'EQUITY'] += (r.analytics?.currentValue || 0);
    const catColors = { EQUITY: '#3b82f6', DEBT: '#f59e0b', HYBRID: '#10b981', OTHER: '#8b5cf6' };
    const catEntries = Object.entries(catMap).filter(([, v]) => v > 0);

    chartCat = new Chart(document.getElementById('chart-cat'), {
      type: 'doughnut',
      data: {
        labels: catEntries.map(([k]) => k.charAt(0) + k.slice(1).toLowerCase()),
        datasets: [{ data: catEntries.map(([, v]) => v), backgroundColor: catEntries.map(([k]) => catColors[k]), borderColor: 'transparent', hoverOffset: 6 }],
      },
      options: chartDoughnutOptions(),
    });

    const sorted = [...rows].sort((a, b) => (b.analytics?.currentValue || 0) - (a.analytics?.currentValue || 0)).slice(0, 8);
    chartTop = new Chart(document.getElementById('chart-top'), {
      type: 'bar',
      data: {
        labels: sorted.map(r => r.name.length > 25 ? r.name.slice(0, 23) + '…' : r.name),
        datasets: [{ label: 'Current Value', data: sorted.map(r => r.analytics?.currentValue || 0), backgroundColor: sorted.map((_, i) => CHART_COLORS[i % CHART_COLORS.length] + 'cc'), borderRadius: 6 }],
      },
      options: {
        indexAxis: 'y',
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => fmt(ctx.raw) } } },
        scales: {
          x: { ticks: { color: '#475569', callback: v => '₹' + (v / 1e5).toFixed(0) + 'L' }, grid: { color: 'rgba(255,255,255,0.04)' }, border: { display: false } },
          y: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { display: false }, border: { display: false } },
        },
      },
    });
  }

  function chartDoughnutOptions() {
    return {
      responsive: true, maintainAspectRatio: false, cutout: '65%',
      plugins: {
        legend: { position: 'bottom', labels: { color: '#94a3b8', boxWidth: 12, padding: 12, font: { size: 11 } } },
        tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmt(ctx.raw)}` } },
      },
    };
  }

  /* ══════════════════════════════════════════ HOLDINGS TABLE */
  let _allRows = [];
  let _sortCol = 'name', _sortDir = 'asc';

  function buildRows(portfolios) {
    const rows = [];
    portfolios.forEach((portfolio, pIdx) => {
      const pName = portfolio.holder || portfolio._filename || `Portfolio ${pIdx + 1}`;
      const pColor = personColor(pIdx);
      for (const folio of (portfolio.folios || [])) {
        for (const scheme of (folio.schemes || [])) {
          // SKIP fully redeemed funds (zero units)
          const units = parseFloat(scheme.closingUnits || 0);
          if (units <= 0.001) continue;

          const goalKey = (folio.folio || 'NA') + '_' + (scheme.isin || scheme.amfiCode || scheme.name || 'NA');
          rows.push({
            ...scheme, amc: folio.amc || '', folio: folio.folio || '', personIdx: pIdx, personName: pName, personColor: pColor,
            name: scheme.name || '—', goalKey: goalKey, goal: getGoal(goalKey),
          });
        }
      }
    });
    return rows;
  }

  function filterRows(rows, searchTerm, catFilter, personFilter) {
    return rows.filter(r => {
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        if (!r.name.toLowerCase().includes(q) && !r.amc.toLowerCase().includes(q)) return false;
      }
      if (catFilter && r.analytics?.category !== catFilter) return false;
      if (personFilter !== '' && personFilter != null && r.personName !== personFilter) return false;
      return true;
    });
  }

  function sortRows(rows, col, dir) {
    const get = (r) => {
      switch (col) {
        case 'name': return r.name?.toLowerCase() || '';
        case 'person': return r.personName?.toLowerCase() || '';
        case 'goal': return r.goal?.toLowerCase() || '';
        case 'units': return r.analytics?.units || 0;
        case 'nav': return r.analytics?.casNav || 0;
        case 'liveNav': return r.analytics?.liveNav || r.analytics?.casNav || 0;
        case 'invested': return r.analytics?.totalInvested || 0;
        case 'current': return r.analytics?.currentValue || 0;
        case 'gain': return r.analytics?.gainLoss || 0;
        case 'xirr': return r.analytics?.xirr ?? -99;
        default: return 0;
      }
    };
    return [...rows].sort((a, b) => {
      const va = get(a), vb = get(b);
      if (typeof va === 'string') return dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      return dir === 'asc' ? va - vb : vb - va;
    });
  }

  function renderTable(portfolios, onRowClick) {
    _allRows = buildRows(portfolios);
    renderTableBody(portfolios, onRowClick);
    renderMFStatements(portfolios);
  }

  function renderMFStatements(portfolios) {
    const plist = Array.isArray(portfolios) ? portfolios : (portfolios?.portfolios || []);
    const section = document.getElementById('mf-statements-section');
    const tbody = document.getElementById('mf-statements-tbody');
    if (!section || !tbody) return;

    if (plist.length === 0) { section.style.display = 'none'; return; }
    section.style.display = '';

    // Use the full state portfolios for the statement list (unfiltered by person)
    const allPortfolios = global.appState?.portfolios || plist;

    tbody.innerHTML = allPortfolios.map((p, idx) => {
      const holderVal = p.holder || '';
      const schemes = (p.folios || []).reduce((n, f) => n + (f.schemes || []).filter(s => parseFloat(s.closingUnits || 0) > 0.001).length, 0);
      const summary = Analytics.computePortfolioSummary([p], global.appState?.liveNavMap || {});
      return `<tr>
        <td><div class="td-fund-name">${p._filename || 'CAS Statement'}</div></td>
        <td><input type="text" class="mf-stmt-holder-input holder-input" data-idx="${idx}" list="global-persons-list" value="${holderVal}" placeholder="Tag holder..." /></td>
        <td style="text-align:right">${schemes}</td>
        <td style="text-align:right">${fmt(summary.totalInvested || 0)}</td>
        <td style="text-align:right"><strong>${fmt(summary.totalCurrentValue || 0)}</strong></td>
        <td style="text-align:right">
          <button class="btn btn-ghost btn-delete-mf-portfolio" data-idx="${idx}" style="padding:4px" title="Delete">🗑️</button>
        </td>
      </tr>`;
    }).join('');
  }

  function renderTableBody(portfolios, onRowClick) {
    const search = (document.getElementById('table-search')?.value || '').trim();
    const catFilter = document.getElementById('table-filter-cat')?.value || '';
    const pFilter = document.getElementById('table-filter-person')?.value ?? '';

    const plist = Array.isArray(portfolios) ? portfolios : (portfolios?.portfolios || []);
    let rows = filterRows(_allRows, search, catFilter, pFilter);
    rows = sortRows(rows, _sortCol, _sortDir);

    const cardsGrid = document.getElementById('mf-cards-view');
    const emptyEl = document.getElementById('table-empty');

    if (!emptyEl || !cardsGrid) return;

    if (rows.length === 0) { 
      emptyEl.style.display = ''; 
      cardsGrid.style.display = 'none';
      return; 
    }
    
    emptyEl.style.display = 'none';
    cardsGrid.style.display = '';
    renderCardsContent(rows, portfolios, onRowClick);
  }


  function renderCardsContent(rows, portfolios, onRowClick) {
    const plist = Array.isArray(portfolios) ? portfolios : (portfolios?.portfolios || []);
    const cardsGrid = document.getElementById('mf-cards-view');
    cardsGrid.innerHTML = '';

    rows.forEach(r => {
      const a = r.analytics || {};
      const catClass = { 
        EQUITY: 'badge-equity', 
        EQUITY_LARGECAP: 'badge-equity', 
        EQUITY_MIDCAP: 'badge-equity', 
        EQUITY_SMALLCAP: 'badge-equity', 
        EQUITY_FLEXICAP: 'badge-equity', 
        EQUITY_ELSS: 'badge-equity', 
        DEBT: 'badge-debt', 
        HYBRID: 'badge-hybrid', 
        OTHER: 'badge-other' 
      }[a.category] || 'badge-other';

      const gainSign = (a.gainLoss || 0) >= 0 ? 'positive' : 'negative';
      const xirrSign = (a.xirr || 0) >= 0 ? 'positive' : 'negative';
      
      const xirrPct = a.xirr != null ? a.xirr * 100 : null;
      const fundData = global.appState?.fundReturnsMap?.[r.amfiCode];
      const comparisonMetric = (fundData?.threeYear || fundData?.oneYear || xirrPct);
      const benchmark = global.Analytics.getBenchmark(a.category);
      const benchReturn = benchmark.return;
      
      let adviceBadge = '';
      if (comparisonMetric != null) {
        const diff = comparisonMetric - benchReturn;
        if (diff > 5) adviceBadge = '<span class="advice-badge excellent">Excellent</span>';
        else if (diff > 0) adviceBadge = '<span class="advice-badge green">Good</span>';
        else if (diff > -3) adviceBadge = '<span class="advice-badge yellow">Review</span>';
        else adviceBadge = '<span class="advice-badge red">Redeem</span>';
      } else {
        adviceBadge = '<span class="advice-badge gray">Pending</span>';
      }

      const card = document.createElement('div');
      card.className = 'mf-card';
      card.innerHTML = `
        <div class="mf-card-header">
          <div class="mf-card-amc">${r.amc} · Folio: ${r.folio}</div>
          <div class="mf-card-title">${r.name}</div>
          <div class="mf-card-badges">
            <span class="td-cat-badge ${catClass}">${(a.category || 'EQUITY').split('_').map(w => w.charAt(0) + w.slice(1).toLowerCase()).join(' ')}</span>
            ${r.personName ? `<span class="td-person-badge" style="background:${r.personColor}22;color:${r.personColor}">👤 ${r.personName}</span>` : ''}
            <span class="pill" style="padding: 2px 8px; font-size: 10px">${fmtUnits(a.units)} units</span>
            ${a.isLiveNav ? '<span class="live-tag">LIVE</span>' : `<span class="cas-tag">CAS ${fmtNav(a.casNav)}</span>`}
          </div>
        </div>

        <div class="mf-card-stats">
          <div class="mf-card-stat">
            <div class="mf-card-stat-label">Current Value</div>
            <div class="mf-card-stat-value large">${fmt(a.currentValue)}</div>
          </div>
          <div class="mf-card-stat" style="text-align: right">
            <div class="mf-card-stat-label">Total Gain</div>
            <div class="mf-card-stat-value ${gainSign}">${(a.gainLoss || 0) >= 0 ? '+' : ''}${fmt(a.gainLoss)}</div>
            <div class="sc-sub ${gainSign}" style="margin-top: 0">${fmtPct(a.absoluteReturn)}</div>
          </div>
          <div class="mf-card-stat">
            <div class="mf-card-stat-label">Invested</div>
            <div class="mf-card-stat-value">${fmt(a.totalInvested)}</div>
            ${a.holdingYears > 0 ? `<div class="sc-sub" style="margin-top: 0">Held for ${a.holdingYears.toFixed(1)} yr</div>` : ''}
          </div>
          <div class="mf-card-stat" style="text-align: right">
            <div class="mf-card-stat-label">Returns (XIRR)</div>
            <div class="mf-card-stat-value ${xirrSign}">${a.xirr != null ? fmtXIRR(a.xirr) : '—'}</div>
            ${a.personalCagr != null && a.holdingYears > 0.04 ? `<div class="sc-sub ${xirrSign}" style="margin-top: 0">My CAGR: ${a.personalCagr.toFixed(1)}%</div>` : ''}
          </div>
        </div>

        <div class="mf-card-returns">
          <div class="mf-card-return-item">
            <div class="mf-card-return-label">1Y CAGR</div>
            <div class="mf-card-return-val">${fundData?.oneYear ? fundData.oneYear.toFixed(1) + '%' : '—'}</div>
          </div>
          <div class="mf-card-return-item">
            <div class="mf-card-return-label">3Y CAGR</div>
            <div class="mf-card-return-val">${fundData?.threeYear ? fundData.threeYear.toFixed(1) + '%' : '—'}</div>
          </div>
          <div class="mf-card-return-item">
            <div class="mf-card-return-label">Benchmark</div>
            <div class="mf-card-return-val">${benchReturn.toFixed(1)}%</div>
          </div>
        </div>

        <div class="mf-card-footer">
          <div class="mf-card-goal-wrap">
            <input type="text" class="goal-input" data-key="${r.goalKey}" value="${r.goal || ''}" placeholder="Linked goal..." />
          </div>
          <div class="mf-card-advice">
            ${adviceBadge}
          </div>
        </div>
      `;
      card.addEventListener('click', (e) => { if (!e.target.classList.contains('goal-input')) onRowClick && onRowClick(r); });
      cardsGrid.appendChild(card);
    });

    document.querySelectorAll('.goal-input').forEach(input => {
      input.addEventListener('blur', (e) => {
        const key = e.target.dataset.key;
        saveGoal(key, e.target.value);
        if (global._FolioSense) {
          global._FolioSense.isDirtySinceExport = true;
          const dot = document.getElementById('export-reminder-dot');
          if (dot) dot.style.display = 'block';
        }
        const rowData = _allRows.find(rw => rw.goalKey === key);
        if (rowData) rowData.goal = e.target.value.trim();
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    });
  }


  /* ═══════════════════════════════════════ TRANSACTION PANEL */
  function openTransactionPanel(row) {
    const a = row.analytics || {};
    const panel = document.getElementById('txn-panel');
    const overlay = document.getElementById('panel-overlay');
    if (!panel || !overlay) return;

    document.getElementById('txn-panel-title').textContent = row.name;
    document.getElementById('txn-panel-sub').textContent = `${row.amc} · AMFI: ${row.amfiCode || '—'}`;
    document.getElementById('txn-panel-stats').innerHTML = `
      <div class="panel-stat"><div class="panel-stat-label">Invested</div><div class="panel-stat-value">${fmt(a.totalInvested)}</div></div>
      <div class="panel-stat"><div class="panel-stat-label">Current Value</div><div class="panel-stat-value">${fmt(a.currentValue)}</div></div>
      <div class="panel-stat"><div class="panel-stat-label">XIRR</div><div class="panel-stat-value ${(a.xirr || 0) >= 0 ? 'positive' : 'negative'}">${a.xirr != null ? fmtXIRR(a.xirr) : '—'}</div></div>
    `;

    const txns = [...(row.transactions || [])].sort((a, b) => b.date - a.date);
    const typeClass = { PURCHASE: 'txn-purchase', PURCHASE_SIP: 'txn-sip', REDEMPTION: 'txn-redemption', SWITCH_IN: 'txn-switch', SWITCH_OUT: 'txn-switch', DIVIDEND: 'txn-dividend', DIVIDEND_REINVEST: 'txn-dividend', OTHER: 'txn-other' };
    document.getElementById('txn-tbody').innerHTML = txns.map(t => {
      const cls = typeClass[t.type] || 'txn-other';
      const label = t.type?.replace(/_/g, ' ') || 'OTHER';
      const amtCls = ['REDEMPTION', 'SWITCH_OUT'].includes(t.type) ? 'positive' : ['PURCHASE', 'PURCHASE_SIP', 'SWITCH_IN'].includes(t.type) ? 'negative' : '';
      return `<tr><td>${fmtDate(t.date)}</td><td><span class="txn-type-badge ${cls}">${label}</span></td><td style="text-align:right" class="${amtCls}">${t.rawAmount ? fmt(t.rawAmount) : '—'}</td><td style="text-align:right">${t.units ? fmtUnits(t.units) : '—'}</td><td style="text-align:right">${t.nav ? fmtNav(t.nav) : '—'}</td><td style="text-align:right">${t.balance ? fmtUnits(t.balance) : '—'}</td></tr>`;
    }).join('');

    panel.style.display = 'flex'; overlay.style.display = '';
  }

  function closeTransactionPanel() {
    document.getElementById('txn-panel').style.display = 'none';
    document.getElementById('panel-overlay').style.display = 'none';
  }

  const SCREEN_GUIDES = {
    overview: {
      badge: 'Auto-aggregated + JSON Backup',
      steps: 'This dashboard combines all uploaded tabs. Upload statements in Mutual Fund, Indian Stocks, Foreign Stocks, Bank Savings, NPS, NSC, EPF, or Debts — or click <strong>Import Backup</strong> (bottom-right) to restore a saved <code>.json</code> snapshot.'
    },
    goals: {
      badge: 'Tag holdings to Goals',
      steps: 'Tag funds/holdings with a Goal name in <strong>Mutual Fund</strong>, <strong>NPS</strong>, <strong>Bank Savings</strong>, or <strong>NSC</strong>, then click <strong>+ Add Goal</strong> (or edit Target / Years inline) to track progress and required monthly SIP.'
    },
    mf: {
      badge: 'CAMS / KFintech / MFCentral Detailed CAS PDF',
      steps: 'Download a <strong>Detailed CAS PDF</strong> (not Summary-only) from <strong>mfcentral.com</strong>, <strong>camsonline.com</strong>, or <strong>kfintech.com</strong> (PDF password is usually PAN in UPPERCASE). Upload via <strong>+ Add Statement</strong> or the drop zone, then tag the Holder name.'
    },
    'stocks-in': {
      badge: 'Zerodha Console Holdings CSV / XLSX',
      steps: 'Log into <strong>Zerodha Console</strong> (<code>console.zerodha.com</code>) → <strong>Portfolio → Holdings → Download CSV/XLSX</strong>, then upload here and tag the Holder name.'
    },
    'stocks-fn': {
      badge: 'Barclays Shareworks / EquatePlus XLSX',
      steps: 'Log into <strong>Barclays Shareworks / EquatePlus</strong> → <strong>Portfolio / Vesting Schedule → Export to Excel (<code>PortfolioDetails_*.xlsx</code>)</strong>, and upload here. Price &amp; GBP/INR FX are auto-read or editable.'
    },
    savings: {
      badge: 'Manual Savings / FD / RD entries',
      steps: 'Click <strong>+ Add Account / FD / RD</strong> to record your bank balances, fixed deposits, and recurring deposits with interest rates. Estimated annual interest is auto-pulled into <strong>Advance Tax</strong>.'
    },
    nps: {
      badge: 'CRA NSDL Transaction Statement PDF',
      steps: 'Log into <strong>CRA NSDL</strong> (<code>cra-nsdl.com</code>) → <strong>Transaction Statement → Download PDF</strong> (select full FY or inception-to-date for accurate invested amount &amp; XIRR), and upload here.'
    },
    nsc: {
      badge: 'Manual India Post / Bank NSC entries',
      steps: 'Add your <strong>NSC</strong> certificates manually with Purchase Date, Principal Amount, and Interest Rate (default 7.7%), and tag the Holder name. Accrued interest flows into <strong>Advance Tax</strong>.'
    },
    epf: {
      badge: 'EPFO Member Passbook PDF',
      steps: 'Log into <strong>EPFO Member Passbook</strong> (<code>passbook.epfindia.gov.in</code>) → <strong>Download Passbook PDF</strong>, and upload here. Pension share is automatically separated from withdrawable corpus.'
    },
    debts: {
      badge: 'Manual Loan + Property Cost & Payment Log',
      steps: 'Click <strong>+ Add Loan / Debt</strong> to enter Sanctioned Amount, Outstanding, Rate, and Tenure. Use <strong>Property Cost &amp; Payment Tracker</strong> below for Agreement Value, Stamp Duty, Registration, GST &amp; Legal, and the simulator to model extra EMIs.'
    },
    tax: {
      badge: 'Tax Forecast · Payslips · Zerodha / Dhan P&L',
      steps: 'Click <strong>+ Add Statement</strong> (top-right) or expand <strong>Tax Inputs &amp; Uploaded Docs</strong> below to upload: <strong>Organization Tax Forecast</strong> (PDF/XLSX/CSV), <strong>Monthly Salary Slips</strong> (PDF), <strong>Zerodha Tax P&amp;L</strong> (<code>Console → Reports → Tax P&amp;L</code>), or <strong>Dhan F&amp;O P&amp;L</strong> (XLSX/CSV).'
    },
    expenses: {
      badge: 'Bank & Credit Card CSV / Excel / PDF Statements',
      steps: 'Download monthly statements as <strong>CSV, Excel, or PDF</strong> from <strong>ICICI, IDFC First, DBS, SBI</strong> (Savings) or <strong>Amex, ICICI, Scapia, HDFC, IndusInd</strong> (Credit Cards). Click <strong>+ Upload Statement</strong>, pick the bank/card and Holder, and FolioSense auto-categorizes &amp; deduplicates entries.'
    }
  };

  function renderPageGuide(id) {
    const wrap = document.getElementById('page-guide-wrap');
    const summary = document.getElementById('page-guide-summary');
    const body = document.getElementById('page-guide-body');
    const details = document.getElementById('page-guide-details');
    if (!wrap || !summary || !body) return;
    const guide = SCREEN_GUIDES[id];
    if (!guide) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = '';
    if (details) details.open = false;
    summary.innerHTML = `<span>ℹ️ Where to get data for this section</span><span style="font-size:11px; font-weight:500; color:var(--text3)">${guide.badge} ▾</span>`;
    body.innerHTML = guide.steps;
  }

  function setScreen(id) {
    try {
      // 1. Hide all screens
      document.querySelectorAll('.screen').forEach(s => s.style.display = 'none');
      document.querySelectorAll('.screen-tab').forEach(t => t.classList.remove('active'));

      // 2. Show active screen
      const activeScreen = document.getElementById(`screen-${id}`);
      if (activeScreen) {
        activeScreen.style.display = 'flex';
        const activeTab = document.querySelector(`.screen-tab[data-screen="${id}"]`);
        if (activeTab) activeTab.classList.add('active');
      }

      // 3. Sync internal visibility
      const state = global.appState || {};
      const hasMF = (state.portfolios?.length > 0);
      const hasNPS = (state.npsPortfolios?.length > 0);
      const hasStocks = (state.stocksPortfolios?.length > 0);
      const hasSavings = (state.savings?.accounts?.length > 0 || state.savings?.fds?.length > 0 || state.savings?.rds?.length > 0);
      const hasData = hasMF || hasNPS || hasStocks || hasSavings;

      // Explicitly update MF view if switching to MF
      if (id === 'mf') updateMFViewState(hasMF);
      // Explicitly update Overview if switching to Overview
      if (id === 'overview') updateOverviewState(hasData);
      // Render Goals screen if switching to Goals
      if (id === 'goals') renderGoalsDashboard(state.portfolios || [], state.npsPortfolios || []);
      // Explicitly update NPS if switching to NPS
      if (id === 'nps') updateNPSViewState(hasNPS);
      // Explicitly update Stocks if switching to Stocks
      if (id === 'stocks-in') updateStocksViewState(hasStocks);
      // Explicitly update Savings if switching to Savings
      if (id === 'savings') renderSavingsDashboard(state.savings);
      // Render Debts screen if switching to Debts
      if (id === 'debts') renderDebtsDashboard(state.debts || [], state.activePerson || '');
      // Render Advance Tax screen if switching to Tax
      if (id === 'tax') renderTaxDashboard(state, state.activePerson || '');

      // 4. Update Global Nav Actions
      const addBtn = document.getElementById('nav-add-btn');
      const expBtn = document.getElementById('nav-export-btn');
      const impBtn = document.getElementById('nav-import-btn');
      const navTabs = document.getElementById('nav-person-tabs');

      const showAdd = (id === 'mf' && hasMF) || (id === 'nps' && hasNPS) || (id === 'stocks-in' && hasStocks) || id === 'tax';
      renderPageGuide(id);

      if (addBtn) addBtn.style.display = showAdd ? '' : 'none';
      if (navTabs) navTabs.style.display = (id === 'mf' && hasMF) ? 'flex' : 'none';

      // 5. Refresh data if necessary
      if (id === 'overview' && hasData) {
        setTimeout(() => renderLandingPage(state), 10);
      }
    } catch (err) {
      console.error('[UI] Navigation Error Detail:', err);
      toast('error', 'Navigation Error', 'Something went wrong while switching screens. Check browser console.');
    }
  }

  function initMutualFundUI(portfolios, onRowClick) {
    // Wire Search & Filters
    ['table-search', 'table-filter-cat', 'table-filter-person'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => renderTableBody(portfolios, onRowClick));
      }
    });
  }

  function updateMFViewState(hasData) {
    const emptyEl = document.getElementById('mf-empty');
    const dashEl  = document.getElementById('mf-dashboard');
    if (emptyEl) emptyEl.style.display = hasData ? 'none' : 'flex';
    if (dashEl)  dashEl.style.display  = hasData ? 'flex' : 'none';
  }

  function updateNPSViewState(hasData) {
    const emptyEl = document.getElementById('nps-empty');
    const dashEl  = document.getElementById('nps-dashboard');
    const addBtn  = document.getElementById('nps-add-btn');
    if (emptyEl) emptyEl.style.display = hasData ? 'none' : 'flex';
    if (dashEl)  dashEl.style.display  = hasData ? 'flex' : 'none';
    if (addBtn)  addBtn.style.display  = hasData ? 'flex' : 'none';
  }

  function updateOverviewState(hasData) {
    const emptyEl = document.getElementById('ov-empty');
    const contentEl = document.getElementById('ov-content');
    if (emptyEl)   emptyEl.style.display   = hasData ? 'none' : 'flex';
    if (contentEl) contentEl.style.display = hasData ? 'grid' : 'none';
  }

  function updateStocksViewState(hasData) {
    const emptyEl = document.getElementById('stocks-in-broker-selection');
    const dashEl  = document.getElementById('stocks-in-dashboard');
    const uploadEl = document.getElementById('stocks-in-zerodha-upload');
    if (dashEl) dashEl.style.display = hasData ? 'flex' : 'none';
    if (emptyEl) emptyEl.style.display = hasData ? 'none' : 'flex';
    if (uploadEl) uploadEl.style.display = 'none'; // always hide upload initially
  }

  function renderStocksDashboard(stocksPortfolios) {
    if (!stocksPortfolios || stocksPortfolios.length === 0) return;
    
    let totalInvested = 0, currentCorpus = 0, totalPnL = 0;
    const allHoldings = [];

    stocksPortfolios.forEach((p, pIdx) => {
      const pSummary = p._summary || {};
      totalInvested += pSummary.totalInvested || 0;
      currentCorpus += pSummary.totalCurrentValue || 0;
      totalPnL += pSummary.totalPnL || 0;
      const stmtHolder = p.holder || '';
      (p.holdings || []).forEach((h, hIdx) => {
        allHoldings.push({
          ...h,
          holder: h.holder || stmtHolder,
          pIdx: pIdx,
          hIdx: hIdx
        });
      });
    });

    // Handle Global Stocks Goal
    const stocksGoalInput = document.getElementById('stocks-global-goal');
    if (stocksGoalInput) {
      stocksGoalInput.value = getGoal('STOCKS_GLOBAL_GOAL');
      
      const newStocksGoalInput = stocksGoalInput.cloneNode(true);
      stocksGoalInput.parentNode.replaceChild(newStocksGoalInput, stocksGoalInput);
      
      newStocksGoalInput.addEventListener('blur', (e) => {
        saveGoal('STOCKS_GLOBAL_GOAL', e.target.value);
        if (global._FolioSense) {
          global._FolioSense.isDirtySinceExport = true;
          const dot = document.getElementById('export-reminder-dot');
          if (dot) dot.style.display = 'block';
        }
        // Force refresh of goals data
        if (global.appState) {
            renderGoalsDashboard(global.appState.portfolios || [], global.appState.npsPortfolios || []);
        }
      });
    }

    const gainPct = totalInvested > 0 ? (totalPnL / totalInvested) * 100 : 0;
    
    const invEl = document.getElementById('st-invested-val');
    if (invEl) invEl.textContent = fmt(totalInvested);
    
    const curEl = document.getElementById('st-current-val');
    if (curEl) curEl.textContent = fmt(currentCorpus);
    
    const gainValEl = document.getElementById('st-gain-val');
    const gainPctEl = document.getElementById('st-gain-pct');
    if (gainValEl) {
      gainValEl.textContent = (totalPnL >= 0 ? '+' : '') + fmt(totalPnL);
      gainValEl.parentElement.classList.toggle('negative', totalPnL < 0);
    }
    if (gainPctEl) {
      gainPctEl.textContent = fmtPct(gainPct);
      gainPctEl.className = 'sc-sub ' + (gainPct >= 0 ? 'positive' : 'negative');
    }

    const topPerfEl = document.getElementById('st-top-perf');
    if (topPerfEl && allHoldings.length > 0) {
      const best = [...allHoldings].sort((a,b) => b.netChangePct - a.netChangePct)[0];
      topPerfEl.textContent = best.instrument;
      const sub = document.getElementById('st-top-perf-sub');
      if (sub) {
        sub.textContent = fmtPct(best.netChangePct);
        sub.className = 'sc-sub positive';
      }
    }
    
    const tbody = document.getElementById('stocks-tbody');
    if (tbody) {
      tbody.innerHTML = allHoldings.map(h => {
        const pClass = (h.pnl || 0) >= 0 ? 'positive' : 'negative';
        const dClass = (h.dayChangePct || 0) >= 0 ? 'positive' : 'negative';
        const pSign = (h.pnl || 0) >= 0 ? '+' : '';
        const dSign = (h.dayChangePct || 0) >= 0 ? '+' : '';
        return `<tr>
          <td><div class="td-fund-name">${h.instrument}</div></td>
          <td><input type="text" class="stocks-holding-holder-input holder-input" data-pidx="${h.pIdx}" data-hidx="${h.hIdx}" list="global-persons-list" value="${h.holder || ''}" placeholder="Tag holder..." /></td>
          <td style="text-align:right">${h.qty}</td>
          <td style="text-align:right">${fmt(h.avgCost)}</td>
          <td style="text-align:right">${fmt(h.ltp)}</td>
          <td style="text-align:right">${fmt(h.invested)}</td>
          <td style="text-align:right"><strong>${fmt(h.currentValue)}</strong></td>
          <td style="text-align:right" class="${pClass}">${pSign}${fmt(h.pnl)}<br/><small>${fmtPct(h.netChangePct)}</small></td>
          <td style="text-align:right" class="${dClass}">${dSign}${fmtPct(h.dayChangePct)}</td>
        </tr>`;
      }).join('');
    }

    const stmtTbody = document.getElementById('stocks-statements-tbody');
    if (stmtTbody) {
      stmtTbody.innerHTML = stocksPortfolios.map((p, idx) => {
        const holderVal = p.holder || '';
        return `<tr>
          <td><div class="td-fund-name">${p._filename || 'unnamed.csv'}</div></td>
          <td>${p.broker || 'Zerodha'}</td>
          <td><input type="text" class="stocks-stmt-holder-input holder-input" data-idx="${idx}" list="global-persons-list" value="${holderVal}" placeholder="Tag holder..." /></td>
          <td style="text-align:right">${fmt(p._summary?.totalInvested || 0)}</td>
          <td style="text-align:right"><strong>${fmt(p._summary?.totalCurrentValue || 0)}</strong></td>
          <td style="text-align:right">
            <button class="btn btn-ghost btn-delete-stocks-portfolio" data-idx="${idx}" style="padding:4px" title="Delete">🗑️</button>
          </td>
        </tr>`;
      }).join('');
    }
  }

  /* ═══════════════════════════════════════════════ LANDING PAGE */
  let landingAllocChart = null;

  function renderLandingPage(state, activePerson) {
    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (state.activePerson || '');
    const portfolios = pFilter 
      ? (state.portfolios || []).filter(p => p.holder === pFilter)
      : (state.portfolios || []);

    const hasData = (state.portfolios && state.portfolios.length > 0)
      || (state.stocksPortfolios && state.stocksPortfolios.length > 0)
      || (state.npsPortfolios && state.npsPortfolios.length > 0)
      || (state.savings && (state.savings.accounts.length > 0 || state.savings.fds.length > 0 || state.savings.rds.length > 0))
      || (state.foreignEquities?.barclays?.grants?.length > 0)
      || (state.epf && state.epf.length > 0)
      || (state.nsc && state.nsc.length > 0)
      || (state.debts && state.debts.length > 0);
    updateOverviewState(hasData);
    if (!hasData) return;

    // ── Mutual Funds ─────────────────────────────────────────────────────
    const summary = portfolios.length > 0
      ? Analytics.computePortfolioSummary(portfolios, state.liveNavMap)
      : { totalCurrentValue: 0, absoluteReturn: 0 };
    const mfTotal = summary.totalCurrentValue || 0;

    // ── Indian Stocks ────────────────────────────────────────────────────
    let stocksTotal = 0;
    if (state.stocksPortfolios && state.stocksPortfolios.length > 0) {
      state.stocksPortfolios.forEach(p => {
        const stmtHolder = p.holder || '';
        (p.holdings || []).forEach(h => {
          const hHolder = h.holder || stmtHolder;
          if (!pFilter || hHolder === pFilter) {
            stocksTotal += h.currentValue || 0;
          }
        });
      });
    }

    // ── NPS ───────────────────────────────────────────────────────────────
    let npsTotal = 0;
    if (state.npsPortfolios && state.npsPortfolios.length > 0) {
      state.npsPortfolios.forEach(portfolio => {
        const npsHolder = portfolio.holder || '';
        if (pFilter && npsHolder !== pFilter) return;
        (portfolio.tiers || []).forEach(tier => {
          (tier.schemes || []).forEach(scheme => {
            npsTotal += scheme.analytics?.currentValue || scheme.currentValue || 0;
          });
        });
      });
    }

    // ── Foreign Equities (ESOPs) ──────────────────────────────────────────
    let foreignTotal = 0;
    if (state.foreignEquities?.barclays?.grants?.length > 0) {
      const BARC_PRICE_GBP = parseFloat(state.foreignEquities.barclays.marketPriceGBP) || 2.52; 
      const GBP_INR = parseFloat(state.foreignEquities.barclays.gbpInrRate) || 105.40;
      const bHolder = state.foreignEquities.barclays.holder || '';
      state.foreignEquities.barclays.grants.forEach(g => {
        const grantHolder = g.holder || bHolder;
        if (!pFilter || grantHolder === pFilter) {
          foreignTotal += (parseFloat(g.qty) || 0) * BARC_PRICE_GBP * GBP_INR;
        }
      });
    }

    // ── Bank Savings ──────────────────────────────────────────────────────
    let savingsTotal = 0;
    if (state.savings) {
      [...state.savings.accounts, ...state.savings.fds, ...state.savings.rds].forEach(item => {
        if (!pFilter || item.holder === pFilter) {
          savingsTotal += (parseFloat(item.balance) || parseFloat(item.principal) || 0);
        }
      });
    }

    // ── NSC ───────────────────────────────────────────────────────────────
    let nscTotal = 0;
    if (state.nsc) {
        state.nsc.forEach(item => {
            if (pFilter && item.holder && item.holder !== pFilter) return;
            const principal = parseFloat(item.amount) || 0;
            const rate = (parseFloat(item.rate) || 7.7) / 100;
            const pDate = new Date(item.date);
            const yearsHeld = (new Date() - pDate) / (1000 * 60 * 60 * 24 * 365.25);
            const maturityDate = new Date(pDate);
            maturityDate.setFullYear(maturityDate.getFullYear() + 5);

            if (maturityDate > new Date()) {
                nscTotal += principal * Math.pow(1 + rate, Math.max(0, yearsHeld));
            }
        });
    }

    // ── EPF ───────────────────────────────────────────────────────────────
    let epfTotal = 0;
    if (state.epf) {
        state.epf.forEach(item => {
            const epfHolder = item.holder || item.name || '';
            if (pFilter && epfHolder && epfHolder !== pFilter) return;
            epfTotal += (parseFloat(item.employeeShare) || 0) + 
                        (parseFloat(item.employerShare) || 0);
        });
    }

    const grandTotal = mfTotal + stocksTotal + npsTotal + savingsTotal + foreignTotal + nscTotal + epfTotal;
    let debtTotal = 0;
    if (state.debts && state.debts.length > 0) {
      state.debts.forEach(d => {
        if (pFilter && (d.holder || '') !== pFilter) return;
        debtTotal += parseFloat(d.outstanding) || 0;
      });
    }

    // ── Update Net Worth KPI ──────────────────────────────────────────────
    const netWorth = grandTotal - debtTotal;
    document.getElementById('landing-total-val').textContent = fmt(netWorth);
    const deltaEl = document.getElementById('landing-total-delta');
    if (debtTotal > 0) {
      deltaEl.textContent = `Assets ${fmt(grandTotal)} · Debt ${fmt(debtTotal)} · ${fmtPct(summary.absoluteReturn)} MF`;
    } else {
      deltaEl.textContent = `${fmtPct(summary.absoluteReturn)} MF overall return`;
    }
    deltaEl.className = 'sc-sub ' + (summary.absoluteReturn >= 0 ? 'positive' : 'negative');

    // ── Equity vs Debt / Cash Split KPI ───────────────────────────────────
    const equitySide = mfTotal + stocksTotal + foreignTotal + (npsTotal * 0.6); // NPS approx 60% equity
    const debtSide = Math.max(0, grandTotal - equitySide);
    const eqPct = grandTotal > 0 ? Math.round((equitySide / grandTotal) * 100) : 0;
    const debtPct = grandTotal > 0 ? (100 - eqPct) : 0;
    const splitEl = document.getElementById('ov-kpi-split');
    const splitSubEl = document.getElementById('ov-kpi-split-sub');
    if (splitEl) splitEl.textContent = grandTotal > 0 ? `${eqPct}% / ${debtPct}%` : '—';
    if (splitSubEl) splitSubEl.textContent = `Growth ${fmt(equitySide)} · Fixed ${fmt(debtSide)}`;

    // ── Latest Month Cashflow KPI (from Expenses) ─────────────────────────
    const cfEl = document.getElementById('ov-kpi-cashflow');
    const cfSubEl = document.getElementById('ov-kpi-cashflow-sub');
    if (cfEl && cfSubEl) {
      const expTxs = state.expenses?.transactions || [];
      const months = Array.from(new Set(expTxs.map(t => t.month).filter(Boolean))).sort().reverse();
      if (months.length > 0 && global.ExpenseEngine) {
        const latestM = months[0];
        const mSum = global.ExpenseEngine.computeMonthlySummary(expTxs, {
          month: latestM,
          holder: pFilter || null
        });
        cfEl.textContent = fmt(mSum.livingSpend);
        cfSubEl.textContent = `${formatMonthLabel(latestM)}: Income ${fmt(mSum.monthlyIncome)} · Inv ${fmt(mSum.investmentsDiverted)}`;
      } else {
        cfEl.textContent = '—';
        cfSubEl.textContent = 'Upload statements in Expenses';
      }
    }

    // ── Advance Tax Remaining KPI ─────────────────────────────────────────
    const taxEl = document.getElementById('ov-kpi-tax');
    const taxSubEl = document.getElementById('ov-kpi-tax-sub');
    if (taxEl && taxSubEl && global.AdvanceTax) {
      const fy = state.selectedTaxFY || global.AdvanceTax.getCurrentFYStartYear();
      const persons = pFilter ? [pFilter] : getAllPersonNames(state);
      let totalRem = 0;
      let totalLiab = 0;
      persons.forEach(p => {
        const prof = (state.taxProfiles?.[String(fy)]?.[p]) || {};
        const tRes = global.AdvanceTax.computeTaxForPerson(state, p, prof, fy);
        totalRem += Math.max(0, tRes.remainingTax || 0);
        totalLiab += tRes.totalTaxLiability || 0;
      });
      taxEl.textContent = fmt(totalRem);
      taxEl.style.color = totalRem >= 10000 ? 'var(--gold, #f59e0b)' : 'var(--green)';
      taxSubEl.textContent = `${global.AdvanceTax.getFYLabel(fy)} · Total Tax ${fmt(totalLiab)}`;
    }

    // ── Asset Allocation Sorted Bars ──────────────────────────────────────
    const assetBarsEl = document.getElementById('ov-asset-bars');
    if (assetBarsEl) {
      const assetItems = [
        { label: 'Mutual Funds', icon: '📈', val: mfTotal, target: 'mf', color: '#10b981' },
        { label: 'Bank Savings', icon: '💰', val: savingsTotal, target: 'savings', color: '#8b5cf6' },
        { label: 'EPF Corpus', icon: '🏗️', val: epfTotal, target: 'epf', color: '#6366f1' },
        { label: 'NPS Holdings', icon: '🏦', val: npsTotal, target: 'nps', color: '#f59e0b' },
        { label: 'Indian Stocks', icon: '🏢', val: stocksTotal, target: 'stocks-in', color: '#3b82f6' },
        { label: 'NSC Holdings', icon: '📜', val: nscTotal, target: 'nsc', color: '#f43f5e' },
        { label: 'Foreign Equities', icon: '🌎', val: foreignTotal, target: 'stocks-fn', color: '#ec4899' }
      ].sort((a, b) => b.val - a.val);

      assetBarsEl.innerHTML = assetItems.map(a => {
        const pct = grandTotal > 0 ? Math.round((a.val / grandTotal) * 1000) / 10 : 0;
        return `
          <div class="btn-tab-trigger" data-target="${a.target}" style="cursor:pointer; padding:4px 6px; border-radius:6px; transition:background 0.15s">
            <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; margin-bottom:4px">
              <span style="font-weight:600; color:var(--text)">${a.icon} ${a.label}</span>
              <span style="font-weight:700; color:var(--text)">${fmt(a.val)} <span style="font-weight:400; color:var(--text3)">(${pct}%)</span></span>
            </div>
            <div style="height:6px; background:var(--bg3, var(--surface2)); border-radius:4px; overflow:hidden">
              <div style="height:100%; width:${Math.min(100, pct)}%; background:${a.color}; border-radius:4px"></div>
            </div>
          </div>`;
      }).join('') + (debtTotal > 0 ? `
        <div class="btn-tab-trigger" data-target="debts" style="cursor:pointer; padding:6px; border-radius:6px; border-top:1px solid var(--border); margin-top:4px">
          <div style="display:flex; justify-content:space-between; font-size:12px">
            <span style="font-weight:600; color:var(--red)">💳 Total Debts / Loans</span>
            <span style="font-weight:700; color:var(--red)">-${fmt(debtTotal)}</span>
          </div>
        </div>` : '');
    }

    // ── Goals Progress Summary ────────────────────────────────────────────
    const goalsListEl = document.getElementById('ov-goals-list');
    if (goalsListEl) {
      const goalsMeta = getGoalsMeta();
      const rows = buildRows(portfolios);
      const goalVal = {};
      const goalSip = {};

      rows.forEach(r => {
        const g = r.goal?.trim();
        if (!g) return;
        goalVal[g] = (goalVal[g] || 0) + (r.analytics?.currentValue || 0);
        const sip = Analytics.computeActiveSIP(r.transactions || []);
        if (sip > 0) goalSip[g] = (goalSip[g] || 0) + sip;
      });

      const globalNPSGoal = getGoal('NPS_GLOBAL_GOAL')?.trim();
      (state.npsPortfolios || []).forEach(p => {
        if (pFilter && p.holder !== pFilter) return;
        (p.tiers || []).forEach(t => (t.schemes || []).forEach(s => {
          const k = `NPS_${t.tier.replace(/\s+/g, '')}_${s.assetClass}`;
          const g = getGoal(k)?.trim() || globalNPSGoal;
          if (g) goalVal[g] = (goalVal[g] || 0) + (s.analytics?.currentValue || s.currentValue || 0);
        }));
      });

      (state.stocksPortfolios || []).forEach(p => {
        (p.holdings || []).forEach(h => {
          if (pFilter && (h.holder || p.holder) !== pFilter) return;
          const g = (h.goal || getGoal('STOCKS_GLOBAL_GOAL'))?.trim();
          if (g) goalVal[g] = (goalVal[g] || 0) + (h.currentValue || 0);
        });
      });

      if (state.savings) {
        [...state.savings.accounts, ...state.savings.fds, ...state.savings.rds].forEach(item => {
          if (pFilter && item.holder !== pFilter) return;
          const g = item.goal?.trim();
          if (g) goalVal[g] = (goalVal[g] || 0) + (parseFloat(item.balance) || parseFloat(item.principal) || 0);
        });
      }

      if (state.nsc) {
        state.nsc.forEach(item => {
          if (pFilter && item.holder !== pFilter) return;
          const g = item.goal?.trim();
          if (!g) return;
          const pDate = new Date(item.date);
          const mDate = new Date(pDate);
          mDate.setFullYear(mDate.getFullYear() + 5);
          if (mDate > new Date()) {
            const yrs = Math.max(0, (new Date() - pDate) / (1000 * 60 * 60 * 24 * 365.25));
            goalVal[g] = (goalVal[g] || 0) + (parseFloat(item.amount) || 0) * Math.pow(1 + (parseFloat(item.rate) || 7.7) / 100, yrs);
          }
        });
      }

      if (state.epf) {
        state.epf.forEach(item => {
          if (pFilter && (item.holder || item.name) !== pFilter) return;
          const g = item.goal?.trim();
          if (g) goalVal[g] = (goalVal[g] || 0) + (parseFloat(item.employeeShare) || 0) + (parseFloat(item.employerShare) || 0);
        });
      }

      const allGoalNames = Array.from(new Set([...Object.keys(goalsMeta), ...Object.keys(goalVal)]))
        .filter(g => (goalVal[g] || 0) > 0 || (goalsMeta[g]?.targetAmount || 0) > 0);

      if (allGoalNames.length === 0) {
        goalsListEl.innerHTML = '<div style="font-size:13px; color:var(--text3); padding:12px 0">No goals configured yet. Click <strong>Manage Goals →</strong> to set targets.</div>';
      } else {
        const sortedGoals = allGoalNames.map(name => {
          const cur = goalVal[name] || 0;
          const target = parseFloat(goalsMeta[name]?.targetAmount) || 0;
          const pct = target > 0 ? Math.min(100, Math.round((cur / target) * 1000) / 10) : 0;
          return { name, cur, target, pct, sip: goalSip[name] || 0, yrs: goalsMeta[name]?.yearsToGoal || 10 };
        }).sort((a, b) => b.pct - a.pct || b.cur - a.cur);

        goalsListEl.innerHTML = sortedGoals.slice(0, 7).map(g => {
          const barColor = g.pct >= 75 ? 'var(--green)' : g.pct >= 30 ? 'var(--blue)' : 'var(--gold)';
          return `
            <div class="btn-tab-trigger" data-target="goals" style="cursor:pointer; padding:4px 6px; border-radius:6px">
              <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; margin-bottom:4px">
                <span style="font-weight:600; color:var(--text)">${escHtml(g.name)} <span style="color:var(--text3); font-weight:400">(${g.yrs}y)</span></span>
                <span style="font-weight:700; color:var(--text)">${fmt(g.cur)}${g.target > 0 ? ` <span style="font-weight:400; color:var(--text3)">/ ${fmt(g.target)} (${g.pct}%)</span>` : ''}</span>
              </div>
              <div style="height:6px; background:var(--bg3, var(--surface2)); border-radius:4px; overflow:hidden">
                <div style="height:100%; width:${g.target > 0 ? g.pct : 100}%; background:${g.target > 0 ? barColor : 'var(--border)'}; border-radius:4px"></div>
              </div>
              ${g.sip > 0 ? `<div style="font-size:11px; color:var(--green); margin-top:2px">Active SIP: ${fmt(g.sip)}/mo</div>` : ''}
            </div>`;
        }).join('');
      }
    }

    renderLandingGoals(summary, portfolios);
    renderLandingChart(mfTotal, stocksTotal, npsTotal, savingsTotal, foreignTotal, nscTotal, epfTotal);
  }

  function _buildGoalCards(portfolios, npsPortfolios, containerEl, onMetaChange) {
    containerEl.innerHTML = '';
    const goalsMeta = getGoalsMeta();
    const rows = buildRows(portfolios);
    const goalValues = {};
    const goalSIPs = {}; // goalName → total active SIP ₹/month from MF transactions

    // ── MF contributions to goals ─────────────────────────────────────
    rows.forEach(r => {
      const g = r.goal?.trim();
      if (!g) return;
      goalValues[g] = (goalValues[g] || 0) + (r.analytics?.currentValue || 0);
      const activeSIP = Analytics.computeActiveSIP(r.transactions || []);
      if (activeSIP > 0) goalSIPs[g] = (goalSIPs[g] || 0) + activeSIP;
    });

    // ── NPS contributions to goals ────────────────────────────────────
    const globalNPSGoal = getGoal('NPS_GLOBAL_GOAL')?.trim();
    (npsPortfolios || []).forEach(portfolio => {
      (portfolio.tiers || []).forEach(tier => {
        (tier.schemes || []).forEach(scheme => {
          const tierKey = tier.tier.replace(/\s+/g, '');
          const goalKey = `NPS_${tierKey}_${scheme.assetClass}`;
          // Prioritize specific goal if it exists, otherwise use global NPS goal
          const g = getGoal(goalKey)?.trim() || globalNPSGoal;
          if (!g) return;
          const val = scheme.analytics?.currentValue || scheme.currentValue || 0;
          goalValues[g] = (goalValues[g] || 0) + val;
        });
      });
    });

    // ── Indian Stocks contributions to goals ──────────────────────────
    const globalStocksGoal = getGoal('STOCKS_GLOBAL_GOAL')?.trim();
    if (globalStocksGoal) {
        let sTotal = 0;
        (global.appState?.stocksPortfolios || []).forEach(p => {
            sTotal += p._summary?.totalCurrentValue || 0;
        });
        goalValues[globalStocksGoal] = (goalValues[globalStocksGoal] || 0) + sTotal;
    }

    // ── Bank Savings contributions to goals ───────────────────────────
    const savings = global.appState?.savings || { accounts: [], fds: [], rds: [] };
    [...savings.accounts, ...savings.fds, ...savings.rds].forEach(item => {
      const g = item.goal?.trim();
      if (!g) return;
      const val = parseFloat(item.balance || item.principal || 0);
      goalValues[g] = (goalValues[g] || 0) + val;
    });

    // ── Foreign Equities contributions to goals ───────────────────────
    const foreign = global.appState?.foreignEquities || {};
    if (foreign.barclays && foreign.barclays.goal) {
        const g = foreign.barclays.goal;
        const BARC_PRICE_GBP = parseFloat(foreign.barclays.marketPriceGBP) || 2.52; 
        const GBP_INR = parseFloat(foreign.barclays.gbpInrRate) || 105.40;
        let bVal = 0;
        (foreign.barclays.grants || []).forEach(gr => {
            bVal += (parseFloat(gr.qty) || 0) * BARC_PRICE_GBP * GBP_INR;
        });
        goalValues[g] = (goalValues[g] || 0) + bVal;
    }

    // ── NSC contributions to goals ────────────────────────────────────
    const nsc = global.appState?.nsc || [];
    nsc.forEach(item => {
        const g = item.goal?.trim();
        if (!g) return;
        const principal = parseFloat(item.amount) || 0;
        const rate = (parseFloat(item.rate) || 7.7) / 100;
        const pDate = new Date(item.date);
        const yearsHeld = (new Date() - pDate) / (1000 * 60 * 60 * 24 * 365.25);
        const val = principal * Math.pow(1 + rate, Math.max(0, yearsHeld));
        goalValues[g] = (goalValues[g] || 0) + val;
    });

    // ── EPF contributions to goals ────────────────────────────────────
    const epf = global.appState?.epf || [];
    epf.forEach(item => {
        const g = item.goal?.trim();
        if (!g) return;
        const val = (parseFloat(item.employeeShare) || 0) + (parseFloat(item.employerShare) || 0);
        goalValues[g] = (goalValues[g] || 0) + val;
    });

    const allGoalNames = Array.from(new Set([...Object.keys(goalsMeta), ...Object.keys(goalValues)]));

    if (allGoalNames.length === 0) return false;

    const computeGoalStats = (name) => {
      const meta = getGoalsMeta()[name] || { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
      const current = goalValues[name] || 0;
      const target = meta.targetAmount || 0;
      const years = meta.yearsToGoal || 10;
      const expectedReturn = meta.expectedReturn || 12;
      const inflation = (meta.inflation != null ? meta.inflation : 7);
      const currentSIP = goalSIPs[name] || 0;

      const adjTarget = Analytics.computeFutureValue(target, inflation / 100, years);
      const totalSIPNeeded = Analytics.computeMonthlySIP(adjTarget, current, expectedReturn / 100, years);
      const additionalSIPNeeded = Math.max(0, totalSIPNeeded - currentSIP);
      const fvOfCurrent = Analytics.computeFutureValue(current, expectedReturn / 100, years);
      const isAhead = (fvOfCurrent >= adjTarget);
      const sipFullyCovered = currentSIP > 0 && currentSIP >= totalSIPNeeded;
      const progressPct = adjTarget > 0 ? Math.min(100, (current / adjTarget) * 100) : 0;

      return {
        current, target, years, expectedReturn, inflation, currentSIP,
        adjTarget, totalSIPNeeded, additionalSIPNeeded, isAhead, sipFullyCovered, progressPct
      };
    };

    const summaryBar = document.createElement('div');
    summaryBar.className = 'summary-row';
    summaryBar.style.marginBottom = '16px';
    summaryBar.innerHTML = `
      <div class="summary-card"><div class="sc-label">Total Allocated</div><div class="sc-value" id="goals-sum-allocated">₹0</div><div class="sc-sub" id="goals-sum-count">${allGoalNames.length} Goals</div></div>
      <div class="summary-card"><div class="sc-label">Inflation-Adj. Target</div><div class="sc-value" id="goals-sum-target">₹0</div><div class="sc-sub">Combined future target</div></div>
      <div class="summary-card"><div class="sc-label">Active MF SIPs</div><div class="sc-value" id="goals-sum-cursip">₹0</div><div class="sc-sub">Linked monthly SIP</div></div>
      <div class="summary-card gain"><div class="sc-label">Additional SIP Needed</div><div class="sc-value" id="goals-sum-addsip">₹0</div><div class="sc-sub">To stay on track</div></div>
    `;
    containerEl.appendChild(summaryBar);

    const tableSection = document.createElement('div');
    tableSection.className = 'table-section';
    tableSection.innerHTML = `
      <div class="table-wrap">
        <table class="txn-table goals-table">
          <thead>
            <tr>
              <th style="min-width:170px">Goal</th>
              <th style="text-align:right">Allocated</th>
              <th style="text-align:right">Target (Today)</th>
              <th style="text-align:right">Yrs</th>
              <th style="text-align:right">Exp %</th>
              <th style="text-align:right">Inf %</th>
              <th style="text-align:right">Adj. Target</th>
              <th style="text-align:right">Current SIP</th>
              <th style="text-align:right">SIP Needed / Gap</th>
              <th style="text-align:center">Status</th>
              <th style="text-align:right">Action</th>
            </tr>
          </thead>
          <tbody id="goals-table-tbody"></tbody>
          <tfoot>
            <tr style="border-top:2px solid var(--border); font-weight:700">
              <td>Total (${allGoalNames.length})</td>
              <td style="text-align:right" id="goals-foot-allocated">₹0</td>
              <td style="text-align:right" id="goals-foot-today">₹0</td>
              <td colspan="3"></td>
              <td style="text-align:right" id="goals-foot-adj">₹0</td>
              <td style="text-align:right" id="goals-foot-cursip">₹0</td>
              <td style="text-align:right" id="goals-foot-gap">₹0</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;
    containerEl.appendChild(tableSection);

    const tbody = tableSection.querySelector('#goals-table-tbody');

    const renderRowExtras = (tr, st) => {
      const pctEl = tr.querySelector('.goal-row-pct');
      if (pctEl) pctEl.textContent = st.progressPct.toFixed(1) + '%';
      const barEl = tr.querySelector('.og-bar-fill');
      if (barEl) barEl.style.width = st.progressPct + '%';

      const adjEl = tr.querySelector('.goal-row-adj');
      if (adjEl) adjEl.textContent = fmt(st.adjTarget);

      const sipGapEl = tr.querySelector('.goal-row-sipgap');
      if (sipGapEl) {
        if (st.isAhead || st.sipFullyCovered || st.totalSIPNeeded <= 0) {
          sipGapEl.innerHTML = `<span class="positive" style="font-size:12px">Sufficient</span>`;
        } else if (st.currentSIP > 0) {
          sipGapEl.innerHTML = `<div><strong>${fmt(st.totalSIPNeeded)}</strong>/mo</div><div class="negative" style="font-size:11px">+${fmt(st.additionalSIPNeeded)}/mo gap</div>`;
        } else {
          sipGapEl.innerHTML = `<div><strong>${fmt(st.totalSIPNeeded)}</strong>/mo</div><div style="font-size:11px; color:var(--text3)">Start SIP</div>`;
        }
      }

      const statusEl = tr.querySelector('.goal-row-status');
      if (statusEl) {
        statusEl.innerHTML = (st.isAhead || st.sipFullyCovered || st.totalSIPNeeded <= 0)
          ? '<span class="status-badge ahead">✅ On Track</span>'
          : '<span class="status-badge lagging">⚡ Lagging</span>';
      }
    };

    const refreshSummaryTotals = () => {
      let sumAlloc = 0, sumToday = 0, sumAdj = 0, sumCurSIP = 0, sumAddSIP = 0;
      allGoalNames.forEach(n => {
        const st = computeGoalStats(n);
        sumAlloc += st.current;
        sumToday += st.target;
        sumAdj += st.adjTarget;
        sumCurSIP += st.currentSIP;
        if (!st.isAhead && !st.sipFullyCovered) sumAddSIP += st.additionalSIPNeeded;
      });
      const setT = (id, v) => { const el = containerEl.querySelector('#' + id); if (el) el.textContent = v; };
      setT('goals-sum-allocated', fmt(sumAlloc));
      setT('goals-sum-target', fmt(sumAdj));
      setT('goals-sum-cursip', fmt(sumCurSIP) + '/mo');
      setT('goals-sum-addsip', fmt(sumAddSIP) + '/mo');
      setT('goals-foot-allocated', fmt(sumAlloc));
      setT('goals-foot-today', fmt(sumToday));
      setT('goals-foot-adj', fmt(sumAdj));
      setT('goals-foot-cursip', fmt(sumCurSIP) + '/mo');
      setT('goals-foot-gap', sumAddSIP > 0 ? `+${fmt(sumAddSIP)}/mo` : '—');
    };

    allGoalNames.forEach(name => {
      const st = computeGoalStats(name);
      const escName = name.replace(/"/g, '&quot;');
      const tr = document.createElement('tr');
      tr.dataset.goal = name;
      tr.innerHTML = `
        <td>
          <div style="font-weight:600; color:var(--text1); margin-bottom:4px">${name}</div>
          <div style="display:flex; align-items:center; gap:6px">
            <div class="og-bar-bg" style="flex:1; height:5px"><div class="og-bar-fill" style="width:${st.progressPct}%"></div></div>
            <span class="goal-row-pct" style="font-size:11px; color:var(--text3); min-width:36px; text-align:right">${st.progressPct.toFixed(1)}%</span>
          </div>
        </td>
        <td style="text-align:right"><strong>${fmt(st.current)}</strong></td>
        <td style="text-align:right">
          <input type="text" class="form-input goal-meta-input" data-goal="${escName}" data-field="targetAmount" value="${st.target}" style="width:105px; text-align:right; padding:3px 6px; font-size:12px" />
        </td>
        <td style="text-align:right">
          <input type="text" class="form-input goal-meta-input" data-goal="${escName}" data-field="yearsToGoal" value="${st.years}" style="width:48px; text-align:right; padding:3px 6px; font-size:12px" />
        </td>
        <td style="text-align:right">
          <input type="text" class="form-input goal-meta-input" data-goal="${escName}" data-field="expectedReturn" value="${st.expectedReturn}" style="width:52px; text-align:right; padding:3px 6px; font-size:12px" />
        </td>
        <td style="text-align:right">
          <input type="text" class="form-input goal-meta-input" data-goal="${escName}" data-field="inflation" value="${st.inflation}" style="width:48px; text-align:right; padding:3px 6px; font-size:12px" />
        </td>
        <td style="text-align:right"><strong class="goal-row-adj">${fmt(st.adjTarget)}</strong></td>
        <td style="text-align:right">${st.currentSIP > 0 ? `<span class="positive">${fmt(st.currentSIP)}/mo</span>` : '—'}</td>
        <td style="text-align:right" class="goal-row-sipgap"></td>
        <td style="text-align:center" class="goal-row-status"></td>
        <td style="text-align:right">
          <button class="btn-icon btn-delete-goal" title="Delete Goal" aria-label="Delete Goal" style="background:none; border:none; cursor:pointer; opacity:0.6">🗑️</button>
        </td>
      `;

      renderRowExtras(tr, st);

      const deleteBtn = tr.querySelector('.btn-delete-goal');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteGoal(name);
        });
      }

      tbody.appendChild(tr);
    });

    refreshSummaryTotals();

    containerEl.querySelectorAll('.goal-meta-input').forEach(input => {
      const handleInput = (e) => {
        const { goal, field } = e.target.dataset;
        if (!goal || !field) return;
        const val = parseFloat(e.target.value.replace(/,/g, '')) || 0;
        const meta = getGoalsMeta();
        const existing = meta[goal] || { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
        existing[field] = val;
        saveGoalMeta(goal, existing);
        const tr = e.target.closest('tr');
        if (tr) renderRowExtras(tr, computeGoalStats(goal));
        refreshSummaryTotals();
      };

      input.addEventListener('input', handleInput);
      input.addEventListener('change', handleInput);
      input.addEventListener('blur', (e) => {
        handleInput(e);
        if (global.appState) renderLandingPage(global.appState);
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    });

    return true; // has goals
  }

  function renderGoalsDashboard(portfolios, npsPortfolios) {
    const dashEl  = document.getElementById('goals-dashboard');
    const emptyEl = document.getElementById('goals-empty');
    const container = document.getElementById('goals-container');
    if (!dashEl || !emptyEl || !container) return;

    const hasGoals = _buildGoalCards(portfolios, npsPortfolios || [], container, () => renderGoalsDashboard(portfolios, npsPortfolios));

    if (hasGoals) {
      dashEl.style.display  = 'flex';
      emptyEl.style.display = 'none';
    } else {
      dashEl.style.display  = 'none';
      emptyEl.style.display = 'flex';
    }

    // Wire the dedicated "Add New Goal" button on this screen
    const addBtn = document.getElementById('btn-add-goal-dedicated');
    if (addBtn && !addBtn._wired) {
      addBtn._wired = true;
      addBtn.addEventListener('click', () => {
        openGoalManager(() => renderGoalsDashboard(portfolios, npsPortfolios));
      });
    }
  }

  function renderLandingGoals(summary, portfolios) {
    // This function is intentionally a no-op because the Overview page
    // no longer embeds a goals section — goals live on the dedicated Goals screen.
  }

  function renderNPSDashboard(npsPortfolios) {
    const tiersContainer = document.getElementById('nps-tiers-container');

    if (!npsPortfolios || npsPortfolios.length === 0) {
      if (tiersContainer) tiersContainer.innerHTML = '';
      return;
    }
    
    if (tiersContainer) tiersContainer.innerHTML = '';

    let totalInvested = 0, currentCorpus = 0, gainLoss = 0;
    const allCashflows = [];
    let pfmLabel = '';

    npsPortfolios.forEach((portfolio, portfolioIdx) => {
      if (portfolio.pfm) pfmLabel = portfolio.pfm;

      // Determine real index in full state.npsPortfolios (may differ if filtered)
      const allNpsPortfolios = global.appState?.npsPortfolios || npsPortfolios;
      const realIdx = allNpsPortfolios.indexOf(portfolio);
      const displayIdx = realIdx >= 0 ? realIdx : portfolioIdx;

      // ── Portfolio wrapper with holder input ────────────────────────
      const portfolioWrapper = document.createElement('div');
      portfolioWrapper.className = 'nps-portfolio-block';
      portfolioWrapper.style.cssText = 'border:1px solid var(--border); border-radius:12px; padding:16px 20px; margin-bottom:20px;';

      // Holder header row
      const holderRow = document.createElement('div');
      holderRow.className = 'table-header-row';
      holderRow.style.marginBottom = '8px';
      const stmtCount = portfolio._parsedFiles?.length || 1;
      const stmtLabel = (portfolio._filename || `NPS Statement ${portfolioIdx + 1}`) + (stmtCount > 1 ? ` (${stmtCount} statements)` : '');
      holderRow.innerHTML = `
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <h3 class="table-heading" style="margin:0">${stmtLabel}</h3>
          <input type="text" class="nps-stmt-holder-input holder-input" data-idx="${displayIdx}" list="global-persons-list" value="${portfolio.holder || ''}" placeholder="Tag holder..." style="width:200px" />
        </div>
        <button class="btn btn-ghost btn-delete-nps-portfolio" data-idx="${displayIdx}" style="padding:4px" title="Delete NPS Portfolio">🗑️</button>`;
      portfolioWrapper.appendChild(holderRow);

      if (tiersContainer) tiersContainer.appendChild(portfolioWrapper);

      // ── USE PDF SUMMARY VALUES as source of truth for cards ────
      const pSummary = portfolio._summary || {};
      const hasSummary = pSummary.totalValue > 0 || pSummary.totalInvested > 0;

      let schemesInvestedSum = 0;
      let schemesCurrentSum = 0;

      portfolio.tiers.forEach(tier => {
        const tierBlock = document.createElement('div');
        tierBlock.className = 'table-section';
        tierBlock.style.marginTop = '24px';
        
        let headerHTML = `<div class="table-header-row"><h3 class="table-heading">${tier.tier}</h3></div>`;
        let tableHTML = `<div class="table-wrap"><table class="txn-table">
          <thead>
            <tr>
              <th>Scheme Name</th>
              <th style="text-align:right">Units</th>
              <th style="text-align:right">NAV</th>
              <th style="text-align:right">Invested</th>
              <th style="text-align:right">Current</th>
              <th style="text-align:right">Gain</th>
              <th style="text-align:right">XIRR</th>
            </tr>
          </thead>
          <tbody>`;

        tier.schemes.forEach(scheme => {
          const a = scheme.analytics || {};
          schemesInvestedSum += a.totalInvested || 0;
          schemesCurrentSum += a.currentValue || 0;

          if (scheme.transactions) {
            scheme.transactions.forEach(txn => {
              const isContrib = ['CONTRIBUTION','EMPLOYEE_CONTRIBUTION','EMPLOYER_CONTRIBUTION','VOLUNTARY_CONTRIBUTION'].includes(txn.type);
              const isWithdraw = txn.type === 'WITHDRAWAL';
              const amt = Math.abs(txn.amount || txn.rawAmount || 0);
              if (isContrib && amt > 0) {
                allCashflows.push({ date: txn.date instanceof Date ? txn.date : new Date(txn.date), amount: -amt });
              } else if (isWithdraw && amt > 0) {
                allCashflows.push({ date: txn.date instanceof Date ? txn.date : new Date(txn.date), amount: amt });
              }
            });
          }

          const gSign = (a.gainLoss || 0) >= 0 ? '+' : '';
          const gClass = (a.gainLoss || 0) >= 0 ? 'positive' : 'negative';
          const xClass = (a.xirr || 0) >= 0 ? 'positive' : 'negative';

          tableHTML += `
            <tr>
              <td><div class="td-fund-name">${scheme.name}</div><div class="td-amc">Asset Class ${scheme.assetClass}</div></td>
              <td style="text-align:right">${fmtUnits(scheme.units)}</td>
              <td style="text-align:right">${fmtNav(scheme.nav)}</td>
              <td style="text-align:right">${fmt(a.totalInvested)}</td>
              <td style="text-align:right"><strong>${fmt(a.currentValue)}</strong></td>
              <td style="text-align:right" class="${gClass}">${gSign}${fmt(a.gainLoss)}<br/><small>${fmtPct(a.absoluteReturn)}</small></td>
              <td style="text-align:right" class="${xClass}"><strong>${a.xirr != null ? fmtXIRR(a.xirr) : '—'}</strong></td>
            </tr>
          `;
        });

        tableHTML += `</tbody></table></div>`;
        tierBlock.innerHTML = headerHTML + tableHTML;
        portfolioWrapper.appendChild(tierBlock);
      });

      // ── SUMMARY CARDS: prefer PDF summary values over computed ones ──
      if (hasSummary) {
        totalInvested += pSummary.totalInvested || 0;
        currentCorpus += pSummary.totalValue || 0;
      } else {
        totalInvested += schemesInvestedSum;
        currentCorpus += schemesCurrentSum;
      }
    });

    // Handle Global NPS Goal
    const globalGoalInput = document.getElementById('nps-global-goal');
    if (globalGoalInput) {
      globalGoalInput.value = getGoal('NPS_GLOBAL_GOAL');
      
      // Remove existing listener to avoid duplicates if possible (or just use one-time assignment if not already done)
      // Since renderNPSDashboard is called on every screen switch, we should be careful.
      // However, it's safer to just replace the element or clear listeners if we had a reference.
      // For now, we'll just add it once or ensure it's not multiplying.
      const newGlobalGoalInput = globalGoalInput.cloneNode(true);
      globalGoalInput.parentNode.replaceChild(newGlobalGoalInput, globalGoalInput);
      
      newGlobalGoalInput.addEventListener('blur', (e) => {
        saveGoal('NPS_GLOBAL_GOAL', e.target.value);
        if (global._FolioSense) {
          global._FolioSense.isDirtySinceExport = true;
          const dot = document.getElementById('export-reminder-dot');
          if (dot) dot.style.display = 'block';
        }
      });
      newGlobalGoalInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    }

    gainLoss = currentCorpus - totalInvested;
    const absReturn = totalInvested > 0 ? (gainLoss / totalInvested) * 100 : 0;
    
    let xirrVal = null;
    if (global.Analytics?.xirr && allCashflows.length >= 2) {
      xirrVal = global.Analytics.xirr([...allCashflows, { date: new Date(), amount: currentCorpus }].filter(f => Math.abs(f.amount) > 0.01));
    }

    const pfmEl = document.getElementById('nps-pfm-label');
    if (pfmEl) pfmEl.textContent = pfmLabel || 'Protean CRA';
    
    const invEl = document.getElementById('nps-sc-invested');
    if (invEl) invEl.textContent = fmt(totalInvested);
    
    const curEl = document.getElementById('nps-sc-current');
    if (curEl) curEl.textContent = fmt(currentCorpus);
    
    const gainValEl = document.getElementById('nps-sc-gain');
    const gainPctEl = document.getElementById('nps-sc-gain-pct');
    if (gainValEl) {
      gainValEl.textContent = (gainLoss >= 0 ? '+' : '-') + fmt(Math.abs(gainLoss));
      gainValEl.parentElement.classList.toggle('negative', gainLoss < 0);
    }
    if (gainPctEl) {
      gainPctEl.textContent = fmtPct(absReturn);
      gainPctEl.className = 'sc-sub ' + (absReturn >= 0 ? 'positive' : 'negative');
    }

    const xirrCardVal = document.getElementById('nps-sc-xirr');
    if (xirrCardVal) xirrCardVal.textContent = xirrVal != null ? fmtXIRR(xirrVal) : '—';

    // ── NPS Recent Transactions ─────────────────────────────────────────
    const allTxns = [];
    npsPortfolios.forEach(p => {
      p.tiers.forEach(t => {
        t.schemes.forEach(s => {
          if (s.transactions) {
            s.transactions.forEach(tx => {
              allTxns.push({ ...tx, assetClass: s.assetClass, tier: t.tier });
            });
          }
        });
      });
    });

    const txnSection = document.getElementById('nps-txns-section');
    const txnBody = document.getElementById('nps-txns-tbody');
    if (txnSection && txnBody) {
      if (allTxns.length > 0) {
        // Sort by date descending
        allTxns.sort((a,b) => (b.date instanceof Date ? b.date : new Date(b.date)) - (a.date instanceof Date ? a.date : new Date(a.date)));
        
        txnBody.innerHTML = allTxns.map(tx => {
          const isContrib = ['CONTRIBUTION','EMPLOYEE_CONTRIBUTION','EMPLOYER_CONTRIBUTION','VOLUNTARY_CONTRIBUTION'].includes(tx.type);
          const tColor = isContrib ? 'positive' : (tx.type === 'WITHDRAWAL' ? 'negative' : 'inherit');
          const tSign = isContrib ? '+' : (tx.type === 'WITHDRAWAL' ? '-' : '');
          const txAmt = tx.amount || tx.rawAmount || 0;
          return `
            <tr>
              <td>${fmtDate(tx.date)}</td>
              <td><div class="td-fund-name">${tx.description || tx.type}</div><div class="td-amc" style="font-size:10px">${tx.tier || 'Tier I'}</div></td>
              <td><span class="status-badge" style="background:rgba(255,255,255,0.05); color:var(--text2); font-size:10px">${tx.assetClass || '—'}</span></td>
              <td style="text-align:right">${fmtUnits(tx.units)}</td>
              <td style="text-align:right">${fmtNav(tx.nav)}</td>
              <td style="text-align:right" class="${tColor}"><strong>${tSign}${fmt(txAmt)}</strong></td>
            </tr>
          `;
        }).join('');
        txnSection.style.display = 'block';
      } else {
        txnSection.style.display = 'none';
      }
    }
    const pfmLabelEl = document.getElementById('nps-pfm-label');
    if (pfmLabelEl) pfmLabelEl.textContent = pfmLabel || 'Protean CRA';
  }

  /* ════════════════════════════════════════════════ FOREIGN EQUITIES DASHBOARD */
  function renderForeignEquitiesDashboard(fnData, activePerson) {
    if (!fnData || !fnData.barclays) return;
    const { grants: rawGrants = [], goal = '', holder: barcHolder = '' } = fnData.barclays;
    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (global.appState?.activePerson || '');

    const grants = pFilter
      ? rawGrants.filter(g => (g.holder || barcHolder) === pFilter)
      : rawGrants;

    const BARC_PRICE_GBP = parseFloat(fnData.barclays.marketPriceGBP) || 2.52; 
    const GBP_INR = parseFloat(fnData.barclays.gbpInrRate) || 105.40;

    let totalShares = 0;
    let totalValGBP = 0;
    let vestedShares = 0;
    let unvestedShares = 0;
    
    // For XIRR/CAGR calculation
    // We treat each grant as an inflow at Grant Price and today's valuation as a final outflow
    const cashflows = [];
    let initialDate = null;
    let totalInvestedGBP = 0;

    const tbody = document.getElementById('barclays-tbody');
    if (tbody) {
      if (grants.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:40px; color:var(--text3)">No grants added yet. Click "Add Grant" to begin.</td></tr>`;
      } else {
        tbody.innerHTML = grants.map((g, idx) => {
          const rawIdx = rawGrants.indexOf(g);
          const actualIdx = rawIdx !== -1 ? rawIdx : idx;
          const qty = (parseFloat(g.qty) || 0);
          const strike = (parseFloat(g.strike) || 0);
          const gDate = new Date(g.date);
          if (!initialDate || gDate < initialDate) initialDate = gDate;
          
          totalShares += qty;
          const valGBP = qty * BARC_PRICE_GBP;
          totalValGBP += valGBP;
          totalInvestedGBP += (qty * strike);

          if (g.status === 'Vested') vestedShares += qty;
          else unvestedShares += qty;
          
          // Cashflow for XIRR: -Cost at Grant Date
          // We use strike price as cost. If strike is 0 (award), cost is 0.
          cashflows.push({ date: gDate, amount: -(qty * strike) });

          const statusClass = g.status === 'Vested' ? 'positive' : 'warning';
          const gHolder = g.holder || barcHolder || '';
          
          return `<tr>
            <td><div class="td-fund-name">${fmtDate(g.date)}</div><div class="td-amc">${g.plan || 'ESOP'}</div></td>
            <td><input type="text" class="barclays-holder-input holder-input" data-idx="${actualIdx}" list="global-persons-list" value="${gHolder}" placeholder="Tag holder..." /></td>
            <td><span style="font-size:11px; font-weight:600; padding:2px 8px; border-radius:12px; background:rgba(var(--${statusClass}-rgb),0.1); color:var(--${statusClass})">${g.status}</span></td>
            <td style="text-align:right">${qty.toLocaleString()}</td>
            <td style="text-align:right">£${strike.toFixed(2)}</td>
            <td style="text-align:right"><strong>£${valGBP.toLocaleString('en-GB', {minimumFractionDigits:2})}</strong></td>
            <td style="text-align:right">
              <button class="btn-icon btn-delete-esop" data-idx="${actualIdx}" title="Delete" style="background:none; border:none; cursor:pointer; opacity:0.6">🗑️</button>
            </td>
          </tr>`;
        }).join('');
      }
    }

    // Final outflow for XIRR
    if (totalValGBP > 0) {
        cashflows.push({ date: new Date(), amount: totalValGBP });
    }

    // Calculate XIRR
    let xirrVal = null;
    if (cashflows.length >= 2) {
        // If all grants are free (strike 0), XIRR is infinite. 
        // We'll add a tiny cost to the first grant to allow calculation if needed, 
        // or just accept null which displays '—'
        try { xirrVal = Analytics.xirr(cashflows); } catch(e) { console.error(e); }
    }

    // Calculate Abs Return / CAGR
    let cagrVal = null;
    if (initialDate && totalInvestedGBP > 0) {
        const years = (new Date() - initialDate) / (1000 * 60 * 60 * 24 * 365.25);
        if (years > 0.1) {
            cagrVal = (Math.pow(totalValGBP / totalInvestedGBP, 1 / years) - 1);
        }
    }

    const setT = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setT('ba-total-shares', totalShares.toLocaleString());
    setT('ba-total-val-gbp', '£' + totalValGBP.toLocaleString('en-GB', {maximumFractionDigits:0}));
    setT('ba-total-val-inr', fmt(totalValGBP * GBP_INR));
    setT('ba-vested-split', `${vestedShares.toLocaleString()} Vested · ${unvestedShares.toLocaleString()} Unvested`);
    setT('ba-price-hint', `Price: £${BARC_PRICE_GBP.toFixed(4)}`);
    setT('ba-fx-hint', `FX: ₹${GBP_INR.toFixed(2)}`);
    
    let xirrDisplay = '—';
    if (xirrVal != null) {
      xirrDisplay = (xirrVal * 100).toFixed(1) + '%';
    } else if (totalInvestedGBP === 0 && totalValGBP > 0) {
      xirrDisplay = '∞% (Bonus)';
    }
    setT('ba-xirr', xirrDisplay);
    setT('ba-cagr', cagrVal != null ? 'CAGR: ' + (cagrVal * 100).toFixed(1) + '%' : '—');

    // Populate Goal datalist
    const goalInput = document.getElementById('barclays-goal-input');
    const goalList = document.getElementById('barclays-goals-list');
    if (goalInput && goalList) {
        goalInput.value = goal || '';
        const goalNames = Object.keys(global.appState.goalsMetadata || {});
        goalList.innerHTML = goalNames.map(name => `<option value="${name}">`).join('');
    }
  }

  function renderNSCDashboard(nscList, activePerson) {
    const rawList = nscList || [];
    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (global.appState?.activePerson || '');
    const filtered = pFilter ? rawList.filter(item => item.holder === pFilter) : rawList;
    const list = [...filtered].sort((a, b) => {
      const ta = new Date(a.date).getTime();
      const tb = new Date(b.date).getTime();
      if (isNaN(ta) && isNaN(tb)) return 0;
      if (isNaN(ta)) return 1;
      if (isNaN(tb)) return -1;
      return ta - tb;
    });

    const tbody = document.getElementById('nsc-tbody');
    const setT = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    let totalInvested = 0;
    let totalCurrent = 0;
    let activeCount = 0;

    if (tbody) {
        if (list.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:40px; color:var(--text3)">No NSC certificates added. Click "Add Certificate" to begin.</td></tr>`;
        } else {
            tbody.innerHTML = list.map(item => {
                const principal = parseFloat(item.amount) || 0;
                const rate = (parseFloat(item.rate) || 7.7) / 100;
                const pDate = new Date(item.date);
                const yearsHeld = (new Date() - pDate) / (1000 * 60 * 60 * 24 * 365.25);
                const maturityDate = new Date(pDate);
                maturityDate.setFullYear(maturityDate.getFullYear() + 5);

                // Annual compounding formula for NSC: P * (1 + r)^t
                // Though NSC is technically semi-annual but compounding is annual for interest.
                const val = principal * Math.pow(1 + rate, Math.max(0, yearsHeld));
                const isMatured = maturityDate <= new Date();
                
                // Auto-clear goal if matured
                let displayGoal = item.goal || '';
                if (isMatured && displayGoal) {
                    item.goal = ''; // Clear in data
                    displayGoal = '';
                    // We don't saveState here to avoid side effects during render, 
                    // but next save will persist this.
                }

                if (!isMatured) {
                    totalInvested += principal;
                    totalCurrent += val;
                    activeCount++;
                }

                const goalInputHtml = isMatured 
                    ? `<span style="opacity:0.3; font-size:11px; letter-spacing:0.05em">MATURED</span>`
                    : `<input type="text" class="nsc-goal-input goal-input" data-id="${item.id}" list="nsc-goals-list" value="${displayGoal}" placeholder="Link goal..." />`;

                return `<tr style="${isMatured ? 'opacity:0.75' : ''}">
                    <td><div class="td-fund-name">${item.label}</div></td>
                    <td><input type="text" class="nsc-holder-input holder-input" data-id="${item.id}" list="global-persons-list" value="${item.holder || ''}" placeholder="Tag holder..." /></td>
                    <td>${goalInputHtml}</td>
                    <td>${fmtDate(item.date)}</td>
                    <td>${fmtDate(maturityDate)}</td>
                    <td style="text-align:right">${fmt(principal)}</td>
                    <td style="text-align:right">${(rate * 100).toFixed(1)}%</td>
                    <td style="text-align:right"><strong>${fmt(val)}</strong></td>
                    <td style="text-align:right">
                        <button class="btn-icon btn-delete-nsc" data-id="${item.id}" title="Delete" style="background:none; border:none; cursor:pointer; opacity:0.6">🗑️</button>
                    </td>
                </tr>`;
            }).join('');
        }
    }

    const totalGains = totalCurrent - totalInvested;
    const yieldPct = totalInvested > 0 ? (totalGains / totalInvested) * 100 : 0;

    setT('nsc-total-invested', fmt(totalInvested));
    setT('nsc-total-current', fmt(totalCurrent));
    setT('nsc-total-gains', fmt(totalGains));
    setT('nsc-count', `${activeCount} Active Certificate${activeCount !== 1 ? 's' : ''}`);
    setT('nsc-yield', `${yieldPct.toFixed(1)}% Absolute Gain`);
  }

  function renderEPFDashboard(epfList, activePerson) {
    const rawList = epfList || [];
    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (global.appState?.activePerson || '');
    const list = pFilter ? rawList.filter(item => (item.holder || item.name) === pFilter) : rawList;

    const tbody = document.getElementById('epf-tbody');
    const setT = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    let totalEmployee = 0;
    let totalEmployer = 0;
    let totalPension = 0;
    let totalMonthly = 0;

    if (tbody) {
        if (list.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:40px; color:var(--text3)">No EPF accounts added. Click "Add Account" to begin.</td></tr>`;
        } else {
            tbody.innerHTML = list.map(item => {
                const emp = parseFloat(item.employeeShare) || 0;
                const mbr = parseFloat(item.employerShare) || 0;
                const pen = parseFloat(item.pensionShare) || 0;
                const mth = parseFloat(item.monthly) || 0;
                const total = emp + mbr; // Excludes non-withdrawable EPS pension share
                
                totalEmployee += emp;
                totalEmployer += mbr;
                totalPension += pen;
                totalMonthly += mth;

                const holderVal = item.holder || item.name || '';

                return `<tr>
                    <td>
                        <div class="td-fund-name">${item.name}</div>
                        <div class="td-amc" style="color:var(--text3); font-size:11px">
                            ${item.establishmentName ? `Employer: ${item.establishmentName}` : ''}
                            ${item.establishmentId ? ` (${item.establishmentId})` : ''}
                            ${item.establishmentName || item.establishmentId ? '<br>' : ''}
                            ${item.uan ? `UAN: ${item.uan}` : ''}
                            ${item.memberId ? `${item.uan ? ' | ' : ''}MID: ${item.memberId}` : ''}
                        </div>
                    </td>
                    <td><input type="text" class="epf-holder-input holder-input" data-id="${item.id}" list="global-persons-list" value="${holderVal}" placeholder="Tag holder..." /></td>
                    <td><input type="text" class="epf-goal-input goal-input" data-id="${item.id}" list="epf-goals-list" value="${item.goal || ''}" placeholder="Link goal..." /></td>
                    <td style="text-align:right">${fmt(emp)}</td>
                    <td style="text-align:right">${fmt(mbr)}</td>
                    <td style="text-align:right">${fmt(pen)}</td>
                    <td style="text-align:right"><strong>${fmt(total)}</strong></td>
                    <td style="text-align:right" class="positive">+${fmt(mth)}</td>
                    <td style="text-align:right">
                        <button class="btn-icon btn-delete-epf" data-id="${item.id}" title="Delete" style="background:none; border:none; cursor:pointer; opacity:0.6">🗑️</button>
                    </td>
                </tr>`;
            }).join('');
        }
    }

    setT('epf-total-employee', fmt(totalEmployee));
    setT('epf-total-employer', fmt(totalEmployer));
    setT('epf-total-pension', fmt(totalPension));
    setT('epf-total-current', fmt(totalEmployee + totalEmployer));
    setT('epf-total-monthly', fmt(totalMonthly) + ' monthly addition');
  }

  /* ════════════════════════════════════════════════ NSC DASHBOARD */
  let _activeSavingsType = 'account';

  function renderSavingsDashboard(savings, activePerson) {
    if (!savings) return;
    const { accounts: rawAccounts = [], fds: rawFDs = [], rds: rawRDs = [] } = savings;
    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (global.appState?.activePerson || '');

    const accounts = pFilter ? rawAccounts.filter(a => a.holder === pFilter) : rawAccounts;
    const fds = pFilter ? rawFDs.filter(f => f.holder === pFilter) : rawFDs;
    const rds = pFilter ? rawRDs.filter(r => r.holder === pFilter) : rawRDs;

    let totalBank = 0; accounts.forEach(a => totalBank += (parseFloat(a.balance) || 0));
    let totalFD = 0; fds.forEach(f => totalFD += (parseFloat(f.principal) || 0));
    let totalRD = 0; rds.forEach(r => totalRD += (parseFloat(r.principal) || 0));

    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = fmt(val); };
    setVal('savings-total-bank', totalBank);
    setVal('savings-total-fd', totalFD);
    setVal('savings-total-rd', totalRD);

    const renderTable = (tbodyId, emptyId, data, rawData, type) => {
      const tbody = document.getElementById(tbodyId);
      const empty = document.getElementById(emptyId);
      if (!tbody || !empty) return;
      tbody.innerHTML = '';
      if (data.length === 0) { empty.style.display = 'block'; return; }
      empty.style.display = 'none';

      data.forEach((item, idx) => {
        if (!item.id) item.id = Date.now() + Math.random() + idx; // Migration for old entries
        const rawIdx = rawData.indexOf(item);
        const actualIdx = rawIdx !== -1 ? rawIdx : idx;
        const tr = document.createElement('tr');
        if (type === 'account') {
          tr.innerHTML = `
            <td><div class="td-fund-name">${item.bank}</div></td>
            <td><input type="text" class="savings-holder-input holder-input" data-id="${item.id}" data-type="accounts" list="global-persons-list" value="${item.holder || ''}" placeholder="Tag holder..." /></td>
            <td>${item.type}</td>
            <td>
              <input type="text" class="savings-goal-input goal-input" data-id="${item.id}" data-type="accounts" value="${item.goal || ''}" placeholder="Link goal..." />
            </td>
            <td style="text-align:right">
              <input
                type="number"
                class="savings-balance-input"
                data-id="${item.id}"
                value="${item.balance || 0}"
                step="1"
                style="
                  width: 120px;
                  text-align: right;
                  background: transparent;
                  border: 1px solid transparent;
                  border-radius: 6px;
                  color: inherit;
                  font-weight: 700;
                  font-size: inherit;
                  padding: 4px 6px;
                  transition: border-color 0.15s;
                  outline: none;
                "
                onfocus="this.style.borderColor='var(--green)'; this.style.background='var(--card)'"
                onblur="this.style.borderColor='transparent'; this.style.background='transparent'"
              />
            </td>
            <td style="text-align:right"><button class="btn btn-ghost" style="padding:4px" onclick="UI.deleteSavings('accounts', ${actualIdx})">🗑️</button></td>
          `;
        } else {
          tr.innerHTML = `
            <td><div class="td-fund-name">${item.bank}</div></td>
            <td><input type="text" class="savings-holder-input holder-input" data-id="${item.id}" data-type="${type}s" list="global-persons-list" value="${item.holder || ''}" placeholder="Tag holder..." /></td>
            <td>${fmt(item.principal)}</td>
            <td>${item.rate}%</td>
            <td>${fmtDate(item.maturityDate)}</td>
            <td>
              <input type="text" class="savings-goal-input goal-input" data-id="${item.id}" data-type="${type}s" value="${item.goal || ''}" placeholder="Link goal..." />
            </td>
            <td style="text-align:right"><strong>${fmt(item.maturityValue)}</strong></td>
            <td style="text-align:right"><button class="btn btn-ghost" style="padding:4px" onclick="UI.deleteSavings('${type}s', ${actualIdx})">🗑️</button></td>
          `;
        }
        tbody.appendChild(tr);
      });
    };

    renderTable('savings-accounts-tbody', 'savings-accounts-empty', accounts, rawAccounts, 'account');
    renderTable('savings-fd-tbody', 'savings-fd-empty', fds, rawFDs, 'fd');
    renderTable('savings-rd-tbody', 'savings-rd-empty', rds, rawRDs, 'rd');
  }

  function openSavingsModal(type) {
    _activeSavingsType = type;
    const modal = document.getElementById('savings-modal');
    const title = document.getElementById('savings-modal-title');
    const row2 = document.getElementById('sav-row-2');
    
    // Reset fields
    ['sav-bank','sav-holder','sav-val-1','sav-val-2','sav-date','sav-rate','sav-goal'].forEach(id => {
      const el = document.getElementById(id); if (el) el.value = '';
    });
    // Auto fill current active person if selected
    const activeP = global.appState?.activePerson || '';
    const holderEl = document.getElementById('sav-holder');
    if (holderEl && activeP) holderEl.value = activeP;

    if (type === 'account') {
      title.textContent = 'Add Savings Account';
      document.getElementById('sav-val-label-1').textContent = 'Current Balance (₹)';
      document.getElementById('sav-val-label-2').textContent = 'Account Type';
      document.getElementById('sav-val-2').placeholder = 'e.g. Savings, Salary...';
      row2.style.display = 'none';
    } else {
      title.textContent = type === 'fd' ? 'Add Fixed Deposit (FD)' : 'Add Recurring Deposit (RD)';
      document.getElementById('sav-val-label-1').textContent = type === 'fd' ? 'Principal Amount (₹)' : 'Monthly Deposit (₹)';
      document.getElementById('sav-val-label-2').textContent = 'Maturity Value (₹)';
      document.getElementById('sav-val-2').placeholder = 'Estimated maturity value';
      row2.style.display = 'grid';
    }
    modal.style.display = 'flex';
  }

  function closeSavingsModal() {
    document.getElementById('savings-modal').style.display = 'none';
  }

  function deleteSavings(category, idx) {
    if (!confirm('Are you sure you want to delete this entry?')) return;
    const savings = global.appState?.savings;
    if (savings && savings[category]) {
      savings[category].splice(idx, 1);
      global.appState.isDirtySinceExport = true;
      if (global.refreshDashboard) global.refreshDashboard();
      else renderSavingsDashboard(savings);
    }
  }

  function getActiveSavingsType() { return _activeSavingsType; }

  function renderLandingChart(mfTotal, stocksTotal, npsTotal, savingsTotal, foreignTotal, nscTotal, epfTotal) {
    if (landingAllocChart) landingAllocChart.destroy();
    const ctx = document.getElementById('chart-landing-allocation').getContext('2d');
    if (!ctx) return;
    const data    = [mfTotal, stocksTotal, npsTotal, savingsTotal, foreignTotal, nscTotal || 0, epfTotal || 0];
    const labels  = ['Mutual Funds', 'Stocks', 'NPS', 'Savings', 'Foreign', 'NSC', 'EPF'];
    const colors  = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ef4444', '#facc15', '#6366f1'];
    // Only keep slices with a value
    const filtered = labels.map((l, i) => ({ l, d: data[i], c: colors[i] })).filter(x => x.d > 0);
    landingAllocChart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: filtered.map(x => x.l),
        datasets: [{ data: filtered.map(x => x.d), backgroundColor: filtered.map(x => x.c), borderColor: 'transparent', hoverOffset: 10 }]
      },
      options: { responsive: true, maintainAspectRatio: false, cutout: '75%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${fmt(ctx.raw)}` } } } }
    });
  }

  function openGoalManager(onSave) {
    const name = prompt("Enter Goal Name (e.g. Retirement, Children Education):");
    if (!name || !name.trim()) return;
    const gName = name.trim();
    const goalsMeta = getGoalsMeta();
    if (!goalsMeta[gName]) saveGoalMeta(gName, { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 });
    renderLandingPage(global.appState);
    renderGoalsDashboard(global.appState?.portfolios || [], global.appState?.npsPortfolios || []);
    if (onSave) onSave();
  }

  // Ensure any input being actively typed into is flushed to storage on tab unload/refresh
  window.addEventListener('beforeunload', () => {
    document.querySelectorAll('.goal-meta-input').forEach(input => {
      const { goal, field } = input.dataset;
      if (!goal || !field) return;
      const val = parseFloat(input.value.replace(/,/g, '')) || 0;
      const meta = getGoalsMeta();
      const existing = meta[goal] || { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
      existing[field] = val;
      saveGoalMeta(goal, existing);
    });
  });

  /* ════════════════════════════════════════════════ DEBTS / HOME LOAN */
  function renderDebtsDashboard(debts, activePerson) {
    const rawList = Array.isArray(debts) ? debts : [];
    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (global.appState?.activePerson || '');
    const list = pFilter ? rawList.filter(item => (item.holder || '') === pFilter) : rawList;

    const setT = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    const tbody = document.getElementById('debts-tbody');

    let totalOutstanding = 0;
    let totalEMI = 0;
    let weightedRateSum = 0;
    let annualInterest = 0;

    list.forEach(d => {
      const out = parseFloat(d.outstanding) || 0;
      const emi = parseFloat(d.emi) || 0;
      const rate = parseFloat(d.rate) || 0;
      totalOutstanding += out;
      totalEMI += emi;
      weightedRateSum += out * rate;
      annualInterest += out * (rate / 100);
    });

    const avgRate = totalOutstanding > 0 ? (weightedRateSum / totalOutstanding) : 0;
    setT('debts-total-outstanding', fmt(totalOutstanding));
    setT('debts-count-sub', `${list.length} Active Loan${list.length === 1 ? '' : 's'}`);
    setT('debts-total-emi', fmt(totalEMI));
    setT('debts-avg-rate', avgRate.toFixed(2) + '%');
    setT('debts-annual-interest', fmt(annualInterest));

    if (tbody) {
      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:40px; color:var(--text3)">No loans added yet. Click "Add Home Loan / Debt" to begin.</td></tr>`;
      } else {
        tbody.innerHTML = list.map(d => {
          const out = parseFloat(d.outstanding) || 0;
          const sanc = parseFloat(d.sanctionedAmount) || out;
          const emi = parseFloat(d.emi) || 0;
          const rate = parseFloat(d.rate) || 0;
          const months = parseInt(d.remainingMonths, 10) || 0;
          const tenureText = months > 0
            ? (months >= 12 ? `${(months / 12).toFixed(1)} yr (${months} mo)` : `${months} mo`)
            : '—';
          return `<tr>
            <td>
              <div class="td-fund-name">${d.type || 'Home Loan'}</div>
              <div class="td-amc">${d.lender || 'Bank / Lender'}</div>
            </td>
            <td><input type="text" class="debts-holder-input holder-input" data-id="${d.id}" list="global-persons-list" value="${d.holder || ''}" placeholder="Tag holder..." /></td>
            <td style="text-align:right">${rate.toFixed(2)}%</td>
            <td style="text-align:right">${emi > 0 ? fmt(emi) : '—'}</td>
            <td style="text-align:right">${tenureText}</td>
            <td style="text-align:right">${fmt(sanc)}</td>
            <td style="text-align:right">
              <input type="number" class="form-input debts-outstanding-input" data-id="${d.id}" value="${out}" style="width:120px; text-align:right; padding:3px 6px; font-size:12px" />
            </td>
            <td style="text-align:right">
              <button class="btn-icon btn-delete-debt" data-id="${d.id}" title="Delete" style="background:none; border:none; cursor:pointer; opacity:0.6">🗑️</button>
            </td>
          </tr>`;
        }).join('');
      }
    }

    renderDebtPropertyTracker(list);
    renderDebtSimulator(list);
  }

  function renderDebtPropertyTracker(list) {
    const propSection = document.getElementById('debt-property-section');
    if (!propSection) return;
    propSection.style.display = '';

    const hasLoans = Array.isArray(list) && list.length > 0;
    const selectedId = global.appState?.selectedDebtSimId;
    const activeLoan = hasLoans
      ? (list.find(d => String(d.id) === String(selectedId)) || list[0])
      : (global.appState?.standaloneProperty || { id: 'standalone', propertyCosts: {}, payments: [] });

    const sel = document.getElementById('debt-prop-select');
    if (sel) {
      sel.innerHTML = hasLoans
        ? list.map(d => `<option value="${d.id}" ${d.id === activeLoan.id ? 'selected' : ''}>${d.type || 'Home Loan'} — ${d.lender || 'Bank'}${d.holder ? ` (${d.holder})` : ''}</option>`).join('')
        : '<option value="standalone">Standalone Property (No loan linked)</option>';
    }

    const costs = activeLoan.propertyCosts || {};
    const fields = [
      { id: 'debt-cost-agreement', field: 'agreementValue', label: 'Agreement Value' },
      { id: 'debt-cost-stamp',     field: 'stampDuty',      label: 'Stamp Duty' },
      { id: 'debt-cost-reg',       field: 'registration',   label: 'Registration' },
      { id: 'debt-cost-gst',       field: 'gst',            label: 'GST' },
      { id: 'debt-cost-legal',     field: 'legal',          label: 'Legal' }
    ];

    fields.forEach(f => {
      const el = document.getElementById(f.id);
      if (el) {
        const v = parseFloat(costs[f.field]) || 0;
        el.value = v > 0 ? v : '';
      }
    });

    const payments = Array.isArray(activeLoan.payments) ? activeLoan.payments : [];
    const paidByCat = {};
    let ownFundsPaid = 0;
    let principalLogged = 0;

    payments.forEach(p => {
      const amt = parseFloat(p.amount) || 0;
      const cat = p.category || 'Agreement Value';
      paidByCat[cat] = (paidByCat[cat] || 0) + amt;
      if (p.source === 'Own Funds') ownFundsPaid += amt;
      if (cat === 'Loan Principal') principalLogged += amt;
    });

    let totalPropCost = 0;
    let totalPropPaid = 0;
    const breakdownBody = document.getElementById('debt-cost-breakdown-tbody');
    if (breakdownBody) {
      breakdownBody.innerHTML = fields.map(f => {
        const tot = parseFloat(costs[f.field]) || 0;
        const paid = paidByCat[f.label] || 0;
        const left = Math.max(0, tot - paid);
        totalPropCost += tot;
        totalPropPaid += paid;
        return `<tr>
          <td>${f.label}</td>
          <td style="text-align:right">${fmt(tot)}</td>
          <td style="text-align:right" class="positive">${fmt(paid)}</td>
          <td style="text-align:right" class="${left > 0 ? 'negative' : 'positive'}"><strong>${fmt(left)}</strong></td>
        </tr>`;
      }).join('');
    }

    const propLeft = Math.max(0, totalPropCost - totalPropPaid);
    const loanTaken = parseFloat(activeLoan.sanctionedAmount) || parseFloat(activeLoan.outstanding) || 0;
    const baseOutstanding = parseFloat(activeLoan.outstanding) || 0;
    const principalLeft = Math.max(0, baseOutstanding - principalLogged);
    const principalPaidTotal = Math.max(0, loanTaken - principalLeft);

    let interestLeft = 0;
    if (global.Analytics?.computeLoanAmortization) {
      const sim = global.Analytics.computeLoanAmortization({ ...activeLoan, outstanding: principalLeft });
      interestLeft = sim.withPrepay.totalInterest || 0;
    }
    const overallLeft = propLeft + principalLeft + interestLeft;

    const setT = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setT('debt-ro-total-cost', fmt(totalPropCost));
    setT('debt-ro-prop-left', `Paid: ${fmt(totalPropPaid)} · Left: ${fmt(propLeft)}`);
    setT('debt-ro-loan-taken', fmt(loanTaken));
    setT('debt-ro-own-paid', `Own Funds Paid: ${fmt(ownFundsPaid)}`);
    setT('debt-ro-principal-left', fmt(principalLeft));
    setT('debt-ro-principal-paid', `Principal Paid: ${fmt(principalPaidTotal)}`);
    setT('debt-ro-interest-left', fmt(interestLeft));
    setT('debt-ro-overall-left', fmt(overallLeft));

    const payDateEl = document.getElementById('debt-pay-date');
    if (payDateEl && !payDateEl.value) payDateEl.value = new Date().toISOString().split('T')[0];

    const payTbody = document.getElementById('debt-payments-tbody');
    if (payTbody) {
      if (payments.length === 0) {
        payTbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text3)">No payments logged yet. Use the form above to record a payment.</td></tr>`;
      } else {
        const sorted = [...payments].sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
        payTbody.innerHTML = sorted.map(p => `
          <tr>
            <td>${fmtDate(p.date)}</td>
            <td><strong>${p.category}</strong></td>
            <td>${p.source || 'Own Funds'}</td>
            <td style="color:var(--text3)">${p.notes || '—'}</td>
            <td style="text-align:right"><strong>${fmt(p.amount)}</strong></td>
            <td style="text-align:right">
              <button type="button" class="btn-icon btn-delete-debt-payment" data-loan-id="${activeLoan.id || 'standalone'}" data-pay-id="${p.id}" title="Delete" style="background:none; border:none; cursor:pointer; opacity:0.6">🗑️</button>
            </td>
          </tr>
        `).join('');
      }
    }
  }

  let debtAmortChart = null;
  function renderDebtSimulator(list) {
    const simSection = document.getElementById('debt-simulator-section');
    if (!simSection || !global.Analytics?.computeLoanAmortization) return;

    if (!list || list.length === 0) {
      simSection.style.display = 'none';
      return;
    }
    simSection.style.display = '';

    const sel = document.getElementById('debt-sim-select');
    const selectedId = global.appState?.selectedDebtSimId;
    let activeLoan = list.find(d => String(d.id) === String(selectedId)) || list[0];

    if (sel) {
      sel.innerHTML = list.map(d => `<option value="${d.id}" ${d.id === activeLoan.id ? 'selected' : ''}>${d.type || 'Home Loan'} — ${d.lender || 'Bank'}${d.holder ? ` (${d.holder})` : ''}</option>`).join('');
    }

    const extraEl = document.getElementById('debt-sim-extra-emi');
    const hikeEl = document.getElementById('debt-sim-hike');
    if (extraEl) extraEl.value = activeLoan.extraEmisPerYear || 0;
    if (hikeEl) hikeEl.value = activeLoan.annualEmiHikePct || 0;

    const principalLogged = (Array.isArray(activeLoan.payments) ? activeLoan.payments : [])
      .filter(p => p.category === 'Loan Principal')
      .reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
    const effectiveLoan = principalLogged > 0
      ? { ...activeLoan, outstanding: Math.max(0, (parseFloat(activeLoan.outstanding) || 0) - principalLogged) }
      : activeLoan;
    const sim = global.Analytics.computeLoanAmortization(effectiveLoan);
    const setT = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    setT('debt-sim-base-int', fmt(sim.baseline.totalInterest));
    setT('debt-sim-base-tenure', `${(sim.baseline.monthsPaid / 12).toFixed(1)} yrs (${sim.baseline.monthsPaid} mo)`);
    setT('debt-sim-pre-int', fmt(sim.withPrepay.totalInterest));
    setT('debt-sim-pre-total', `Total paid: ${fmt(sim.withPrepay.totalPaid)}`);
    setT('debt-sim-saved', fmt(sim.interestSaved));
    setT('debt-sim-months-saved', `${sim.monthsSaved} month${sim.monthsSaved === 1 ? '' : 's'} saved`);
    setT('debt-sim-paid-in', `${(sim.withPrepay.monthsPaid / 12).toFixed(1)} yrs`);
    setT('debt-sim-paid-months', `${sim.withPrepay.monthsPaid} months`);

    // Render Chart.js comparison (sampled yearly or every N months for crispness)
    const canvas = document.getElementById('chart-debt-amortization');
    if (canvas && typeof Chart !== 'undefined') {
      if (debtAmortChart) debtAmortChart.destroy();
      const baseRows = sim.baseline.rows;
      const preRows = sim.withPrepay.rows;
      const maxLen = Math.max(baseRows.length, preRows.length);
      const step = maxLen > 60 ? 12 : (maxLen > 24 ? 3 : 1);

      const labels = [];
      const baseData = [];
      const preData = [];
      for (let m = 1; m <= maxLen; m++) {
        if (m === 1 || m % step === 0 || m === maxLen) {
          labels.push(step === 12 ? `Yr ${Math.ceil(m / 12)}` : `M${m}`);
          baseData.push(Math.round(baseRows[m - 1]?.closingBalance ?? 0));
          preData.push(Math.round(preRows[m - 1]?.closingBalance ?? 0));
        }
      }

      debtAmortChart = new Chart(canvas, {
        type: 'line',
        data: {
          labels,
          datasets: [
            { label: 'Baseline Outstanding', data: baseData, borderColor: '#64748b', backgroundColor: 'rgba(100,116,139,0.08)', fill: true, tension: 0.25, pointRadius: 2 },
            { label: 'With Prepayments', data: preData, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.12)', fill: true, tension: 0.25, pointRadius: 2 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'top', labels: { color: '#94a3b8', boxWidth: 12 } } },
          scales: {
            x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { display: false } },
            y: { ticks: { color: '#94a3b8', font: { size: 11 }, callback: (v) => fmt(v) }, grid: { color: 'rgba(148,163,184,0.1)' } }
          }
        }
      });
    }

    // Render month-by-month schedule table
    const schedBody = document.getElementById('debt-schedule-tbody');
    if (schedBody) {
      schedBody.innerHTML = sim.withPrepay.rows.map(r => `
        <tr>
          <td><strong>${r.month}</strong></td>
          <td style="text-align:right">${fmt(r.emi)}</td>
          <td style="text-align:right" class="positive">${fmt(r.towardsPrincipal)}</td>
          <td style="text-align:right">${fmt(r.towardsInterest)}</td>
          <td style="text-align:right">${r.autoPrepay > 0 ? fmt(r.autoPrepay) : '—'}</td>
          <td style="text-align:right">
            <input type="number" min="0" class="form-input debt-manual-prepay-input" data-loan-id="${activeLoan.id}" data-month="${r.month}" value="${r.manualPrepay > 0 ? r.manualPrepay : ''}" placeholder="0" style="width:105px; text-align:right; padding:2px 6px; font-size:12px" />
          </td>
          <td style="text-align:right"><strong>${fmt(r.closingBalance)}</strong></td>
        </tr>
      `).join('');
    }
  }

  /* ════════════════════════════════════════════════ ADVANCE TAX DASHBOARD */
  function renderTaxDashboard(state, activePerson) {
    if (!global.AdvanceTax) return;
    const container = document.getElementById('tax-persons-container');
    const fySelect = document.getElementById('tax-fy-select');
    if (!container) return;

    const currentFY = global.AdvanceTax.getCurrentFYStartYear();
    const selectedFY = parseInt(state?.selectedTaxFY, 10) || currentFY;

    if (fySelect) {
      const years = [currentFY - 1, currentFY];
      fySelect.innerHTML = years
        .map(y => `<option value="${y}" ${y === selectedFY ? 'selected' : ''}>${global.AdvanceTax.getFYLabel(y)}</option>`)
        .join('');
    }

    const pFilter = (activePerson != null && activePerson !== '') ? activePerson : (state?.activePerson || '');
    const allNames = getAllPersonNames(state || {});
    const targetNames = pFilter ? allNames.filter(n => n === pFilter) : allNames;

    if (targetNames.length === 0) {
      container.innerHTML = `
        <div class="table-section" style="padding:36px; text-align:center">
          <div style="font-size:28px; margin-bottom:8px">🧾</div>
          <h3 style="margin:0 0 6px">No Portfolio Holders Found</h3>
          <p style="color:var(--text3); margin:0; font-size:13px">Tag holder names on your uploaded statements (Mutual Funds, Stocks, NPS, Savings, NSC, EPF) to compute per-person Advance Tax.</p>
        </div>`;
      return;
    }

    const fyKey = String(selectedFY);
    const allProfiles = (state?.taxProfiles && state.taxProfiles[fyKey]) || {};

    let selectedPerson = pFilter || state?.selectedTaxPerson || targetNames[0];
    if (!targetNames.includes(selectedPerson)) selectedPerson = targetNames[0];
    if (state) state.selectedTaxPerson = selectedPerson;

    const personSwitchCards = targetNames.length > 1 ? `
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:12px">
        ${targetNames.map(name => {
          const prof = allProfiles[name] || {};
          const res = global.AdvanceTax.computeTaxForPerson(state, name, prof, selectedFY);
          const color = personColorByName(name);
          const escName = name.replace(/"/g, '&quot;');
          const isSelected = name === selectedPerson;
          const slipsCount = global.AdvanceTax.summarizeMonthlySlips(prof).recordedCount;
          const docsCount = (prof.forecastFilename ? 1 : 0) + (slipsCount > 0 ? 1 : 0) + (prof.taxPnlFilename ? 1 : 0) + (prof.dhanPnlFilename ? 1 : 0);
          return `
            <button type="button" class="tax-person-switch-card" data-person="${escName}" style="text-align:left; cursor:pointer; background:var(--surface); border:${isSelected ? `2px solid ${color}` : '1px solid var(--border)'}; border-radius:12px; padding:14px 16px; transition:border-color 0.15s; box-shadow:${isSelected ? `0 0 0 3px ${color}22` : 'none'}">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px">
                <div style="display:flex; align-items:center; gap:8px">
                  <span style="width:10px; height:10px; border-radius:50%; background:${color}; display:inline-block"></span>
                  <strong style="font-size:14px; color:var(--text1)">${name}</strong>
                </div>
                <span style="font-size:11px; color:var(--text3)">${docsCount > 0 ? `${docsCount} doc${docsCount > 1 ? 's' : ''}` : 'No docs'}</span>
              </div>
              <div style="display:flex; justify-content:space-between; font-size:12px; color:var(--text2)">
                <span>Tax: <strong>${fmt(res.totalTaxLiability)}</strong></span>
                <span class="${res.remainingTax > 0 ? 'negative' : 'positive'}">Due: <strong>${fmt(res.remainingTax)}</strong></span>
              </div>
            </button>
          `;
        }).join('')}
      </div>` : '';

    container.innerHTML = personSwitchCards + [selectedPerson].map(name => {
      const prof = allProfiles[name] || {};
      const res = global.AdvanceTax.computeTaxForPerson(state, name, prof, selectedFY);
      const color = personColorByName(name);
      const escName = name.replace(/"/g, '&quot;');
      const isOld = res.regime === 'old';
      const valOrEmpty = (v) => (v !== undefined && v !== null && v !== '' && Number(v) !== 0) ? v : '';
      const salarySource = prof.salarySource || 'manual';
      const slipsSummary = global.AdvanceTax.summarizeMonthlySlips(prof);
      const monthlySlips = prof.monthlySlips || {};
      const fyMonths = global.AdvanceTax.FY_MONTHS || ['Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec','Jan','Feb','Mar'];

      return `
        <div class="table-section tax-person-card" style="padding:20px; border:1px solid var(--border); border-radius:12px">
          <div class="table-header-row" style="flex-wrap:wrap; gap:12px; margin-bottom:14px">
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap">
              <span class="tab-dot" style="width:10px; height:10px; border-radius:50%; background:${color}; display:inline-block"></span>
              <h3 class="table-heading" style="margin:0">${name}</h3>
              <span class="pill" style="font-size:11px; padding:3px 10px; ${res.advanceTaxRequired ? 'background:rgba(245,158,11,0.15); color:#f59e0b' : 'background:rgba(16,185,129,0.15); color:#10b981'}">
                ${res.advanceTaxRequired ? 'Sec 208: Advance Tax Applicable' : 'No Advance Tax Due (< ₹10,000)'}
              </span>
            </div>
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap">
              <select class="filter-select tax-field-input" data-person="${escName}" data-field="regime">
                <option value="new" ${!isOld ? 'selected' : ''}>New Regime (${global.AdvanceTax.getFYLabel(selectedFY)})</option>
                <option value="old" ${isOld ? 'selected' : ''}>Old Regime</option>
              </select>
              <select class="filter-select tax-field-input" data-person="${escName}" data-field="ageGroup">
                <option value="below60" ${(prof.ageGroup || 'below60') === 'below60' ? 'selected' : ''}>Age &lt; 60</option>
                <option value="senior" ${prof.ageGroup === 'senior' ? 'selected' : ''}>Senior (60–79)</option>
                <option value="superSenior" ${prof.ageGroup === 'superSenior' ? 'selected' : ''}>Super Senior (80+)</option>
              </select>
            </div>
          </div>

          <!-- Top Upload Bar: Always visible -->
          <div style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:12px 14px; margin-bottom:16px">
            <div style="font-size:11px; font-weight:600; color:var(--text3); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:8px">Upload Tax Documents for ${name}</div>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:10px">
              <div style="display:flex; flex-direction:column; gap:4px">
                <input type="file" class="tax-forecast-file" data-person="${escName}" accept=".pdf,.xlsx,.xls,.csv" style="display:none" />
                <button type="button" class="btn btn-ghost btn-upload-tax-forecast" data-person="${escName}" style="justify-content:flex-start; font-size:12px; padding:7px 10px">📄 Tax Forecast (PDF/XLSX)</button>
                <span style="font-size:11px; color:${prof.forecastFilename ? '#10b981' : 'var(--text3)'}; padding-left:4px">${prof.forecastFilename ? `✓ ${prof.forecastFilename}` : 'Not uploaded'}</span>
              </div>
              <div style="display:flex; flex-direction:column; gap:4px">
                <input type="file" class="tax-slips-file" data-person="${escName}" accept=".pdf" multiple style="display:none" />
                <button type="button" class="btn btn-ghost btn-upload-tax-slips" data-person="${escName}" style="justify-content:flex-start; font-size:12px; padding:7px 10px">📑 Monthly Salary Slips (PDF)</button>
                <span style="font-size:11px; color:${slipsSummary.recordedCount > 0 ? '#10b981' : 'var(--text3)'}; padding-left:4px">${slipsSummary.recordedCount > 0 ? `✓ ${slipsSummary.recordedCount}/12 months loaded` : 'Not uploaded'}</span>
              </div>
              <div style="display:flex; flex-direction:column; gap:4px">
                <input type="file" class="tax-pnl-file" data-person="${escName}" accept=".xlsx,.xls,.csv" style="display:none" />
                <button type="button" class="btn btn-ghost btn-upload-tax-pnl" data-person="${escName}" style="justify-content:flex-start; font-size:12px; padding:7px 10px">📊 Zerodha Tax P&amp;L</button>
                <span style="font-size:11px; color:${prof.taxPnlFilename ? '#10b981' : 'var(--text3)'}; padding-left:4px">${prof.taxPnlFilename ? `✓ ${prof.taxPnlFilename}` : 'Not uploaded'}</span>
              </div>
              <div style="display:flex; flex-direction:column; gap:4px">
                <input type="file" class="dhan-pnl-file" data-person="${escName}" accept=".xlsx,.xls,.csv" style="display:none" />
                <button type="button" class="btn btn-ghost btn-upload-dhan-pnl" data-person="${escName}" style="justify-content:flex-start; font-size:12px; padding:7px 10px">📈 Dhan F&amp;O / Tax P&amp;L</button>
                <span style="font-size:11px; color:${prof.dhanPnlFilename ? '#10b981' : 'var(--text3)'}; padding-left:4px">${prof.dhanPnlFilename ? `✓ ${prof.dhanPnlFilename}` : 'Not uploaded'}</span>
              </div>
            </div>
          </div>

          <div class="summary-row" style="margin-bottom:16px">
            <div class="summary-card">
              <div class="sc-label">Total Tax Liability</div>
              <div class="sc-value">${fmt(res.totalTaxLiability)}</div>
              <div class="sc-sub">Incl. Surcharge &amp; 4% Cess</div>
            </div>
            <div class="summary-card">
              <div class="sc-label">TDS Deducted</div>
              <div class="sc-value">${fmt(res.tdsDeducted)}</div>
              <div class="sc-sub">Employer / Bank / Other</div>
            </div>
            <div class="summary-card">
              <div class="sc-label">Net Advance Tax</div>
              <div class="sc-value">${fmt(res.netAdvanceTaxPayable)}</div>
              <div class="sc-sub">Liability minus TDS</div>
            </div>
            <div class="summary-card ${res.remainingTax > 0 ? 'negative' : 'gain'}">
              <div class="sc-label">Balance Remaining</div>
              <div class="sc-value">${fmt(res.remainingTax)}</div>
              <div class="sc-sub">Paid so far: ${fmt(res.totalAdvancePaid)}</div>
            </div>
          </div>

          <!-- Tax Computation & Quarterly Schedule -->
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:16px; margin-bottom:16px">
            <div style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:14px">
              <div style="font-size:12px; font-weight:600; color:var(--text2); margin-bottom:10px; text-transform:uppercase; letter-spacing:0.04em">Tax Computation Breakdown</div>
              <div style="display:grid; grid-template-columns:1fr auto; row-gap:6px; column-gap:12px; font-size:13px">
                <span style="color:var(--text3)">Taxable Normal Income (after ${fmt(res.totalDeductions)} ded.)</span><strong>${fmt(res.taxableNormal)}</strong>
                <span style="color:var(--text3)">Normal Slab Tax</span><span>${fmt(res.normalTax)}</span>
                <span style="color:var(--text3)">Equity STCG Tax (20% on ${fmt(Math.max(0, res.totalSTCG))})</span><span>${fmt(res.stcgTax)}</span>
                <span style="color:var(--text3)">Equity LTCG Tax (12.5% above ₹1.25L on ${fmt(res.taxableLTCG)})</span><span>${fmt(res.ltcgTax)}</span>
                <span style="color:var(--text3)">Surcharge + 4% Health &amp; Edu Cess</span><span>${fmt(res.surcharge + res.cess)}</span>
                <strong style="border-top:1px solid var(--border); padding-top:6px">Total Tax Liability</strong>
                <strong style="border-top:1px solid var(--border); padding-top:6px">${fmt(res.totalTaxLiability)}</strong>
              </div>
            </div>

            <div class="table-wrap" style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:14px">
              <div style="font-size:12px; font-weight:600; color:var(--text2); margin-bottom:10px; text-transform:uppercase; letter-spacing:0.04em">Quarterly Advance Tax Schedule (Sec 211)</div>
              <table class="txn-table">
                <thead>
                  <tr>
                    <th>Due Date</th>
                    <th style="text-align:right">Cum %</th>
                    <th style="text-align:right">Cum Target</th>
                    <th style="text-align:right">Paid in Qtr (₹)</th>
                    <th style="text-align:right">Balance Due</th>
                  </tr>
                </thead>
                <tbody>
                  ${res.schedule.map(q => `
                    <tr>
                      <td><strong>${q.id}</strong> (${q.label})</td>
                      <td style="text-align:right">${q.pct}%</td>
                      <td style="text-align:right">${fmt(q.cumTarget)}</td>
                      <td style="text-align:right">
                        <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="advancePaid${q.id}" value="${valOrEmpty(prof[`advancePaid${q.id}`])}" placeholder="0" style="width:100px; text-align:right; padding:3px 6px; font-size:12px" />
                      </td>
                      <td style="text-align:right" class="${q.dueNow > 0 ? 'negative' : 'positive'}"><strong>${fmt(q.dueNow)}</strong></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <!-- LTCG ₹1.25L Tax-Free Harvesting Tracker (Sec 112A) -->
          ${(() => {
            const h = res.ltcgHarvest || {};
            const limit = h.exemptionLimit || 125000;
            const realized = h.realizedLTCG || 0;
            const headroom = h.headroomLeft || 0;
            const unreal = h.totalEligibleUnrealizedLTCG || 0;
            const sugs = (h.suggestions || []).filter(s => s.unrealizedLTCG > 0 || s.suggestedAmount > 0);
            const usedPct = Math.min(100, Math.max(0, Math.round((Math.max(0, realized) / limit) * 100)));
            return `
            <div style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:14px; margin-bottom:16px">
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px">
                <div>
                  <span style="font-size:12px; font-weight:600; color:var(--text2); text-transform:uppercase; letter-spacing:0.04em">LTCG ₹1.25L Exemption &amp; Tax-Free Harvest Tracker (Sec 112A)</span>
                  <div style="font-size:11px; color:var(--text3); margin-top:2px">Realized LTCG up to ₹1,25,000/FY is 0% tax. Above ₹1.25L is taxed at 12.5%.</div>
                </div>
                <span class="pill" style="font-size:11px; padding:3px 10px; ${headroom > 0 ? 'background:rgba(16,185,129,0.15); color:#10b981' : 'background:rgba(245,158,11,0.15); color:#f59e0b'}">
                  ${headroom > 0 ? `${fmt(headroom)} Tax-Free Headroom Left` : `Exemption Used · Taxable LTCG: ${fmt(res.taxableLTCG)}`}
                </span>
              </div>

              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(175px, 1fr)); gap:10px; margin-bottom:10px">
                <div style="border:1px solid var(--border); border-radius:8px; padding:10px">
                  <div style="font-size:11px; color:var(--text3)">Sec 112A Limit</div>
                  <div style="font-size:15px; font-weight:700">${fmt(limit)}</div>
                </div>
                <div style="border:1px solid var(--border); border-radius:8px; padding:10px">
                  <div style="font-size:11px; color:var(--text3)">Realized LTCG So Far</div>
                  <div style="font-size:15px; font-weight:700">${fmt(realized)}</div>
                  <div style="font-size:11px; color:var(--text3)">MF: ${fmt(h.mfLTCG || 0)} · Stocks: ${fmt(h.stockLTCG || 0)}</div>
                </div>
                <div style="border:1px solid var(--border); border-radius:8px; padding:10px">
                  <div style="font-size:11px; color:var(--text3)">Can Still Redeem Tax-Free</div>
                  <div style="font-size:15px; font-weight:700; color:${headroom > 0 ? '#10b981' : 'var(--text2)'}">${fmt(headroom)}</div>
                  <div style="font-size:11px; color:var(--text3)">${usedPct}% of ₹1.25L limit used</div>
                </div>
                <div style="border:1px solid var(--border); border-radius:8px; padding:10px">
                  <div style="font-size:11px; color:var(--text3)">Eligible MF Unrealized LTCG (&gt;1 yr)</div>
                  <div style="font-size:15px; font-weight:700">${fmt(unreal)}</div>
                </div>
              </div>

              ${sugs.length > 0 ? `
              <div class="table-wrap" style="max-height:220px; overflow-y:auto; border:1px solid var(--border); border-radius:8px">
                <table class="txn-table" style="font-size:12px">
                  <thead>
                    <tr>
                      <th>Eligible Equity MF (&gt;1 yr held)</th>
                      <th style="text-align:right">Eligible Units</th>
                      <th style="text-align:right">Unrealized LTCG</th>
                      <th style="text-align:right">Tax-Free Redeem (Units)</th>
                      <th style="text-align:right">Tax-Free Redeem (₹)</th>
                      <th style="text-align:right">LTCG Harvested</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${sugs.map(s => `
                      <tr>
                        <td><strong>${s.schemeName}</strong></td>
                        <td style="text-align:right">${fmtUnits(s.eligibleUnits)}</td>
                        <td style="text-align:right" class="${s.unrealizedLTCG >= 0 ? 'positive' : 'negative'}">${fmt(s.unrealizedLTCG)}</td>
                        <td style="text-align:right"><strong>${s.suggestedUnits > 0 ? fmtUnits(s.suggestedUnits) : '—'}</strong></td>
                        <td style="text-align:right"><strong>${s.suggestedAmount > 0 ? fmt(s.suggestedAmount) : '—'}</strong></td>
                        <td style="text-align:right" class="positive"><strong>${s.suggestedGain > 0 ? fmt(s.suggestedGain) : '—'}</strong></td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>` : `<div style="font-size:12px; color:var(--text3)">No equity MF lots held &gt;1 year with positive unrealized LTCG found for ${name}.</div>`}
            </div>`;
          })()}

          <!-- Always-Visible Inputs & Auto-Pulled Portfolio Data -->
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:16px">
            <div style="display:flex; flex-direction:column; gap:12px">
              <div style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:14px">
                <div style="font-size:12px; font-weight:600; color:var(--text2); margin-bottom:8px; text-transform:uppercase; letter-spacing:0.04em">Auto-Pulled from Portfolio (${global.AdvanceTax.getFYLabel(selectedFY)})</div>
                <div style="display:grid; grid-template-columns:1fr auto; row-gap:6px; column-gap:12px; font-size:13px">
                  <span style="color:var(--text3)">MF Equity STCG (20% u/s 111A)</span><strong>${fmt(res.auto.mfEquitySTCG)}</strong>
                  <span style="color:var(--text3)">MF Equity LTCG (12.5% u/s 112A)</span><strong>${fmt(res.auto.mfEquityLTCG)}</strong>
                  <span style="color:var(--text3)">MF Debt / Other Gains (Slab)</span><strong>${fmt(res.auto.mfDebtGain)}</strong>
                  <span style="color:var(--text3)">MF Dividends (Slab)</span><strong>${fmt(res.auto.mfDividends)}</strong>
                  <span style="color:var(--text3)">Bank / FD / RD Interest (Est. Annual)</span><strong>${fmt(res.auto.savingsInterest + res.auto.fdRdInterest)}</strong>
                  <span style="color:var(--text3)">NSC Accrued Interest (Est. Annual)</span><strong>${fmt(res.auto.nscInterest)}</strong>
                </div>
              </div>

              <div style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:14px">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px">
                  <span style="font-size:12px; font-weight:600; color:var(--text2); text-transform:uppercase; letter-spacing:0.04em">Salary &amp; TDS Source</span>
                  <div style="display:flex; gap:4px; flex-wrap:wrap">
                    <button type="button" class="btn ${salarySource === 'manual' ? 'btn-primary' : 'btn-ghost'} tax-salary-mode-btn" data-person="${escName}" data-mode="manual" style="padding:3px 9px; font-size:11px">Manual</button>
                    <button type="button" class="btn ${salarySource === 'forecast' ? 'btn-primary' : 'btn-ghost'} tax-salary-mode-btn" data-person="${escName}" data-mode="forecast" style="padding:3px 9px; font-size:11px">Tax Forecast</button>
                    <button type="button" class="btn ${salarySource === 'slips' ? 'btn-primary' : 'btn-ghost'} tax-salary-mode-btn" data-person="${escName}" data-mode="slips" style="padding:3px 9px; font-size:11px">Monthly Slips (${slipsSummary.recordedCount}/12)</button>
                  </div>
                </div>

                ${salarySource === 'slips' ? `
                <div style="display:flex; flex-direction:column; gap:8px">
                  <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px">
                    <div style="font-size:12px; color:var(--text2); display:flex; gap:12px; flex-wrap:wrap">
                      <span>YTD Gross: <strong>${fmt(slipsSummary.ytdGross)}</strong></span>
                      <span>YTD TDS: <strong>${fmt(slipsSummary.ytdTDS)}</strong></span>
                      <span>Annual: <strong>${fmt(slipsSummary.projectedGross)}</strong></span>
                    </div>
                    <label style="font-size:11px; color:var(--text2); display:flex; align-items:center; gap:5px; cursor:pointer">
                      <input type="checkbox" class="tax-project-slips-cb" data-person="${escName}" ${prof.projectSlips !== false ? 'checked' : ''} />
                      Project remaining ${slipsSummary.remainingMonths} mo
                    </label>
                  </div>
                  <div style="max-height:190px; overflow-y:auto; border:1px solid var(--border); border-radius:8px">
                    <table class="txn-table" style="font-size:12px">
                      <thead><tr><th>Month</th><th style="text-align:right">Gross (₹)</th><th style="text-align:right">TDS (₹)</th></tr></thead>
                      <tbody>
                        ${fyMonths.map(m => {
                          const row = monthlySlips[m] || {};
                          return `<tr>
                            <td><strong>${m}</strong></td>
                            <td style="text-align:right"><input type="number" class="form-input tax-slip-input" data-person="${escName}" data-month="${m}" data-subfield="gross" value="${valOrEmpty(row.gross)}" placeholder="0" style="width:105px; text-align:right; padding:2px 6px; font-size:12px" /></td>
                            <td style="text-align:right"><input type="number" class="form-input tax-slip-input" data-person="${escName}" data-month="${m}" data-subfield="tds" value="${valOrEmpty(row.tds)}" placeholder="0" style="width:90px; text-align:right; padding:2px 6px; font-size:12px" /></td>
                          </tr>`;
                        }).join('')}
                      </tbody>
                    </table>
                  </div>
                  <div>
                    <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Other / Bank FD TDS (₹)</label>
                    <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="otherTDS" value="${valOrEmpty(prof.otherTDS)}" placeholder="0" style="width:100%" />
                  </div>
                </div>` : `
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px">
                  <div>
                    <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Gross Annual Salary</label>
                    <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="salaryIncome" value="${valOrEmpty(prof.salaryIncome)}" placeholder="0" style="width:100%" />
                  </div>
                  <div>
                    <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Total TDS Deducted / Est.</label>
                    <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="tdsDeducted" value="${valOrEmpty(prof.tdsDeducted)}" placeholder="0" style="width:100%" />
                  </div>
                </div>`}
              </div>
            </div>

            <div style="background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:14px">
              <div style="font-size:12px; font-weight:600; color:var(--text2); margin-bottom:10px; text-transform:uppercase; letter-spacing:0.04em">Capital Gains, F&amp;O &amp; Deductions (₹)</div>
              <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px">
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">F&amp;O Net P&amp;L (Slab)</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="fnoPnL" value="${valOrEmpty(prof.fnoPnL)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Stocks Realized STCG</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="stockSTCG" value="${valOrEmpty(prof.stockSTCG)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Stocks Realized LTCG</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="stockLTCG" value="${valOrEmpty(prof.stockLTCG)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Stock Dividends</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="stockDividends" value="${valOrEmpty(prof.stockDividends)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">Other Income (Rent/Misc)</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="otherIncome" value="${valOrEmpty(prof.otherIncome)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">NPS 80CCD(2) / 1B</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="deductionNPS" value="${valOrEmpty(prof.deductionNPS)}" placeholder="0" style="width:100%" />
                </div>
                ${isOld ? `
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">80C (Max ₹1.5L)</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="deduction80C" value="${valOrEmpty(prof.deduction80C)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">80D Medical Insurance</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="deduction80D" value="${valOrEmpty(prof.deduction80D)}" placeholder="0" style="width:100%" />
                </div>
                <div>
                  <label style="display:block; font-size:11px; color:var(--text3); margin-bottom:4px">HRA / Home Loan 24(b)</label>
                  <input type="number" class="form-input tax-field-input" data-person="${escName}" data-field="deductionOther" value="${valOrEmpty(prof.deductionOther)}" placeholder="0" style="width:100%" />
                </div>` : ''}
              </div>
            </div>
          </div>

          ${res.auto.realizedEvents.length > 0 ? `
          <details style="margin-top:14px; font-size:12px; color:var(--text3)">
            <summary style="cursor:pointer; font-weight:600; color:var(--text2)">View ${res.auto.realizedEvents.length} Realized MF Redemption(s) in ${global.AdvanceTax.getFYLabel(selectedFY)}</summary>
            <div class="table-wrap" style="margin-top:8px">
              <table class="txn-table">
                <thead><tr><th>Date</th><th>Scheme</th><th>Type</th><th style="text-align:right">Redemption</th><th style="text-align:right">FIFO Gain/Loss</th></tr></thead>
                <tbody>
                  ${res.auto.realizedEvents.map(ev => `
                    <tr>
                      <td>${fmtDate(ev.date)}</td>
                      <td>${ev.schemeName}</td>
                      <td>${ev.type}</td>
                      <td style="text-align:right">${fmt(ev.amount)}</td>
                      <td style="text-align:right" class="${ev.gain >= 0 ? 'positive' : 'negative'}">${ev.gain >= 0 ? '+' : ''}${fmt(ev.gain)}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </details>` : ''}
        </div>
      `;
    }).join('');
  }

  /* ══════════════════════════════════════════ EXPENSES DASHBOARD */
  let _expCatChart = null;
  let _expMonthChart = null;
  let _expMonthInitialized = false;
  let _expChecklistInitialized = false;
  const _collapsedExpMonths = new Set();
  if (typeof Chart !== 'undefined' && Chart.defaults && Chart.defaults.font) {
    Chart.defaults.font.family = "'Calibri', 'Carlito', Arial, sans-serif";
    Chart.defaults.font.size = 12;
  }

  function toggleExpenseMonth(month) {
    if (!month) return;
    if (_collapsedExpMonths.has(month)) _collapsedExpMonths.delete(month);
    else _collapsedExpMonths.add(month);
  }

  function formatMonthLabel(ym) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || 'Unknown';
    const [y, m] = ym.split('-');
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${names[parseInt(m, 10) - 1] || m} ${y}`;
  }

  function escHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  const DEFAULT_EXP_ACCOUNTS = [
    { account: 'ICICI Bank', holder: 'Sandeep Raulo', kind: 'Bank' },
    { account: 'IDFC First Bank', holder: 'Sandeep Raulo', kind: 'Bank' },
    { account: 'DBS Bank', holder: 'Sandeep Raulo', kind: 'Bank' },
    { account: 'IDFC First Bank (Anisha)', holder: 'Anisha Raulo', kind: 'Bank' },
    { account: 'HDFC Bank', holder: 'Anisha Raulo', kind: 'Bank' },
    { account: 'SBI', holder: 'Anisha Raulo', kind: 'Bank' },
    { account: 'Amex CC', holder: 'Sandeep Raulo', kind: 'Card' },
    { account: 'ICICI CC', holder: 'Sandeep Raulo', kind: 'Card' },
    { account: 'Scapia Federal CC', holder: 'Sandeep Raulo', kind: 'Card' },
    { account: 'HDFC CC', holder: 'Sandeep Raulo', kind: 'Card' },
    { account: 'IndusInd CC', holder: 'Sandeep Raulo', kind: 'Card' },
    { account: 'Amazon Pay', holder: 'Anisha Raulo', kind: 'Wallet' }
  ];

  function renderExpensesDashboard(state, activePerson) {
    if (!global.ExpenseEngine) return;
    const expState = state.expenses || { transactions: [], customRules: [], customCategories: [], accountsConfig: [] };
    if (!Array.isArray(expState.accountsConfig) || expState.accountsConfig.length === 0) {
      expState.accountsConfig = DEFAULT_EXP_ACCOUNTS.map(x => ({ ...x }));
    }
    const txs = expState.transactions || [];
    const customRules = expState.customRules || [];
    const allCats = Array.from(new Set([
      ...global.ExpenseEngine.DEFAULT_CATEGORIES,
      ...(expState.customCategories || [])
    ]));

    // Populate Month & Account & Category filters preserving current selection
    const monthEl = document.getElementById('exp-month-filter');
    const accEl = document.getElementById('exp-account-filter');
    const catEl = document.getElementById('exp-cat-filter');
    const ruleCatEl = document.getElementById('exp-rule-category');
    const cashCatEl = document.getElementById('exp-cash-category');
    const typeEl = document.getElementById('exp-type-filter');
    const searchEl = document.getElementById('exp-search-input');

    const prevMonth = monthEl ? monthEl.value : 'ALL';
    const prevAcc = accEl ? accEl.value : 'ALL';
    const prevCat = catEl ? catEl.value : 'ALL';
    const txType = typeEl ? typeEl.value : 'ALL';
    const query = (searchEl ? searchEl.value : '').trim().toLowerCase();

    const months = Array.from(new Set(txs.map(t => t.month).filter(Boolean))).sort().reverse();
    if (monthEl) {
      monthEl.innerHTML = `<option value="ALL">All Months (${months.length})</option>` +
        months.map(m => `<option value="${escHtml(m)}">${escHtml(m)}</option>`).join('');
      if (!_expMonthInitialized && months.length > 0) {
        monthEl.value = months[0]; // Default to latest uploaded month
        _expMonthInitialized = true;
      } else if (prevMonth && (prevMonth === 'ALL' || months.includes(prevMonth))) {
        monthEl.value = prevMonth;
      }
    }

    // Auto-collapse checklist when transactions already exist (first render only)
    const checklistDetails = document.getElementById('exp-checklist-details');
    if (checklistDetails && !_expChecklistInitialized) {
      checklistDetails.open = txs.length === 0;
      _expChecklistInitialized = true;
    }

    const accounts = Array.from(new Set(txs.map(t => t.account).filter(Boolean))).sort();
    if (accEl) {
      accEl.innerHTML = `<option value="ALL">All Accounts &amp; Cards</option>` +
        accounts.map(a => `<option value="${escHtml(a)}">${escHtml(a)}</option>`).join('');
      if (prevAcc && accounts.includes(prevAcc)) accEl.value = prevAcc;
    }

    if (catEl) {
      catEl.innerHTML = `<option value="ALL">All Categories</option>` +
        allCats.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
      if (prevCat && allCats.includes(prevCat)) catEl.value = prevCat;
    }

    if (ruleCatEl) {
      const prevRC = ruleCatEl.value;
      ruleCatEl.innerHTML = allCats.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
      if (prevRC && allCats.includes(prevRC)) ruleCatEl.value = prevRC;
    }

    if (cashCatEl) {
      const prevCC = cashCatEl.value;
      cashCatEl.innerHTML = allCats.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
      if (prevCC && allCats.includes(prevCC)) cashCatEl.value = prevCC;
      else if (allCats.includes('Misc')) cashCatEl.value = 'Misc';
    }

    const selectedMonth = monthEl ? monthEl.value : 'ALL';
    const selectedAcc = accEl ? accEl.value : 'ALL';
    const selectedCat = catEl ? catEl.value : 'ALL';

    // Render Month Folder Tabs above Transactions Table
    const monthTabsEl = document.getElementById('exp-month-tabs');
    if (monthTabsEl) {
      const tabItems = months.map(m => ({ value: m, label: formatMonthLabel(m) }));
      tabItems.push({ value: 'ALL', label: 'All Months' });
      monthTabsEl.innerHTML = tabItems.map(t => `
        <button class="exp-month-tab ${selectedMonth === t.value ? 'active' : ''}" data-month="${escHtml(t.value)}">${escHtml(t.label)}</button>
      `).join('');
    }

    // Render Static Statement Checklist
    const checklistGrid = document.getElementById('exp-checklist-grid');
    const checklistSub = document.getElementById('exp-checklist-sub');
    if (checklistGrid) {
      const visibleCfg = expState.accountsConfig
        .map((cfg, idx) => ({ ...cfg, idx }))
        .filter(cfg => !activePerson || !cfg.holder || cfg.holder === activePerson);

      let uploadedDone = 0;
      checklistGrid.innerHTML = visibleCfg.map(cfg => {
        const matching = txs.filter(t => {
          if (selectedMonth !== 'ALL' && t.month !== selectedMonth) return false;
          if (t.account !== cfg.account) return false;
          if (cfg.holder && t.holder && t.holder !== cfg.holder) return false;
          return true;
        });
        const isDone = matching.length > 0;
        if (isDone) uploadedDone++;
        return `
          <div style="border:1px solid ${isDone ? 'var(--green)' : 'var(--border)'}; background:${isDone ? 'rgba(16,185,129,0.06)' : 'var(--surface2, var(--bg))'}; border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:8px">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px">
              <span style="font-weight:600; font-size:13px; color:var(--text); display:flex; align-items:center; gap:6px">
                <span style="font-size:14px">${isDone ? '✅' : '⬜'}</span>
                ${escHtml(cfg.account)}
              </span>
              <span style="font-size:10px; padding:2px 6px; border-radius:999px; background:var(--surface, var(--card)); color:${isDone ? 'var(--green)' : 'var(--text3)'}; border:1px solid ${isDone ? 'var(--green)' : 'var(--border)'}">
                ${isDone ? `${matching.length} txns` : cfg.kind}
              </span>
            </div>
            <div style="display:flex; align-items:center; gap:6px">
              <input type="text" class="holder-input exp-cfg-holder" list="global-persons-list" data-acc-idx="${cfg.idx}" value="${escHtml(cfg.holder || '')}" placeholder="Tag holder..." style="flex:1; min-width:0; font-size:11px; padding:4px 7px" />
              <button class="btn btn-ghost exp-cfg-upload-btn" data-acc-idx="${cfg.idx}" style="padding:4px 9px; font-size:11px; white-space:nowrap">Upload</button>
            </div>
          </div>`;
      }).join('');

      if (checklistSub) {
        const periodLabel = selectedMonth === 'ALL' ? 'all months' : selectedMonth;
        checklistSub.textContent = `(${uploadedDone}/${visibleCfg.length} uploaded for ${periodLabel})`;
      }
    }

    const summary = global.ExpenseEngine.computeMonthlySummary(txs, {
      month: selectedMonth,
      holder: activePerson || null,
      account: selectedAcc
    });

    // KPIs
    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('exp-kpi-income', fmt(summary.monthlyIncome));
    setTxt('exp-kpi-living', fmt(summary.livingSpend));
    setTxt('exp-kpi-living-sub', selectedMonth === 'ALL' ? 'All uploaded months' : `Month: ${selectedMonth}`);
    setTxt('exp-kpi-inv', fmt(summary.investmentsDiverted));
    setTxt('exp-kpi-cc', fmt(summary.ccBillsPaid));
    setTxt('exp-kpi-transfer', fmt(summary.selfTransfers));
    setTxt('exp-kpi-uncat', String(summary.uncategorizedCount));

    // Needs Review pill in Transactions toolbar
    const reviewBtn = document.getElementById('btn-exp-needs-review');
    if (reviewBtn) {
      setTxt('exp-needs-review-count', String(summary.uncategorizedCount));
      reviewBtn.style.display = summary.uncategorizedCount > 0 ? 'inline-flex' : 'none';
      const isActiveReview = selectedCat === 'Uncategorized';
      reviewBtn.style.background = isActiveReview ? 'rgba(245,158,11,0.18)' : 'transparent';
    }

    // Top 5 Spenders / Merchants
    const topMerchEl = document.getElementById('exp-top-merchants');
    if (topMerchEl) {
      const merchMap = {};
      for (const tx of summary.filtered) {
        if (tx.type !== 'debit') continue;
        const cat = tx.category || 'Uncategorized';
        if (cat === 'Self / Family Transfer' || cat === 'Credit Card Bill' || cat === 'Investment / SIP' || cat === 'Do Not Track') continue;
        const raw = String(tx.narration || '').trim();
        const key = (global.ExpenseEngine.suggestKeyword(raw) || raw.slice(0, 22)).toUpperCase();
        if (!merchMap[key]) merchMap[key] = { label: key, amount: 0, count: 0 };
        merchMap[key].amount += Number(tx.amount) || 0;
        merchMap[key].count++;
      }
      const top5 = Object.values(merchMap).sort((a, b) => b.amount - a.amount).slice(0, 5);
      if (top5.length === 0) {
        topMerchEl.innerHTML = '<span style="font-size:12px; color:var(--text3)">No living spend merchants for this filter.</span>';
      } else {
        topMerchEl.innerHTML = top5.map(m => `
          <button class="btn btn-ghost exp-merchant-chip" data-merchant="${escHtml(m.label)}" style="padding:4px 10px; font-size:11px; border:1px solid var(--border); border-radius:999px; background:var(--surface2, var(--bg))">
            <strong>${escHtml(m.label)}</strong> · ${fmt(m.amount)} <span style="color:var(--text3)">(${m.count}x)</span>
          </button>`).join('');
      }
    }

    // Category Horizontal Bars
    const barsEl = document.getElementById('exp-category-bars');
    const palette = ['#10b981', '#0ea5e9', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444', '#14b8a6', '#f97316', '#6366f1', '#64748b'];
    if (barsEl) {
      if (summary.categories.length === 0) {
        barsEl.innerHTML = '<div style="font-size:13px; color:var(--text3)">No living spend transactions for this filter.</div>';
      } else {
        barsEl.innerHTML = summary.categories.map((c, idx) => {
          const color = palette[idx % palette.length];
          return `
            <div style="display:flex; flex-direction:column; gap:3px; cursor:pointer" class="exp-cat-bar-item" data-cat="${escHtml(c.category)}">
              <div style="display:flex; justify-content:space-between; font-size:12px">
                <span style="color:var(--text)">${escHtml(c.category)}</span>
                <span style="font-weight:600; color:var(--text)">${fmt(c.amount)} <span style="color:var(--text3); font-weight:400">(${c.pct}%)</span></span>
              </div>
              <div style="height:6px; background:var(--surface2, var(--bg)); border-radius:4px; overflow:hidden">
                <div style="height:100%; width:${Math.min(100, c.pct)}%; background:${color}; border-radius:4px"></div>
              </div>
            </div>`;
        }).join('');
      }
    }

    // Donut Chart
    const catCanvas = document.getElementById('chart-exp-categories');
    if (catCanvas && typeof Chart !== 'undefined') {
      if (_expCatChart) { _expCatChart.destroy(); _expCatChart = null; }
      const topCats = summary.categories.slice(0, 8);
      if (topCats.length > 0) {
        _expCatChart = new Chart(catCanvas.getContext('2d'), {
          type: 'doughnut',
          data: {
            labels: topCats.map(c => c.category),
            datasets: [{
              data: topCats.map(c => c.amount),
              backgroundColor: topCats.map((_, i) => palette[i % palette.length]),
              borderWidth: 0
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '64%',
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmt(ctx.raw)}` } }
            }
          }
        });
      }
    }

    // Monthly Trend Chart
    const monthCanvas = document.getElementById('chart-exp-monthly');
    if (monthCanvas && typeof Chart !== 'undefined') {
      if (_expMonthChart) { _expMonthChart.destroy(); _expMonthChart = null; }
      const trend = summary.monthlyTrend.slice(-12);
      if (trend.length > 0) {
        _expMonthChart = new Chart(monthCanvas.getContext('2d'), {
          type: 'bar',
          data: {
            labels: trend.map(t => t.month),
            datasets: [
              { label: 'Living Spend', data: trend.map(t => Math.round(t.livingSpend)), backgroundColor: '#0ea5e9', borderRadius: 4 },
              { label: 'Investments', data: trend.map(t => Math.round(t.investments)), backgroundColor: '#10b981', borderRadius: 4 }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { labels: { color: getComputedStyle(document.body).getPropertyValue('--text2').trim() || '#94a3b8', font: { size: 11 } } },
              tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmt(ctx.raw)}` } }
            },
            scales: {
              x: { ticks: { color: '#94a3b8', font: { size: 11 } }, grid: { display: false } },
              y: { ticks: { color: '#94a3b8', font: { size: 11 }, callback: v => fmt(v) }, grid: { color: 'rgba(148,163,184,0.12)' } }
            }
          }
        });
      }
    }

    // Uploaded Statements Summary Table
    const docsTbody = document.getElementById('exp-docs-tbody');
    const docsMap = {};
    for (const tx of txs) {
      if (activePerson && (tx.holder || '') !== activePerson) continue;
      const docKey = tx.sourceFile || `${tx.account || 'Bank / Card'} (Earlier Upload)`;
      if (!docsMap[docKey]) {
        docsMap[docKey] = {
          docKey,
          filename: tx.sourceFile || `${tx.account || 'Bank / Card'} (Earlier Upload)`,
          account: tx.account || '—',
          holder: tx.holder || '—',
          count: 0,
          debits: 0,
          credits: 0
        };
      }
      docsMap[docKey].count++;
      if (tx.type === 'credit') docsMap[docKey].credits += Number(tx.amount) || 0;
      else docsMap[docKey].debits += Number(tx.amount) || 0;
    }
    const docsList = Object.values(docsMap);
    setTxt('exp-docs-count', String(docsList.length));
    if (docsTbody) {
      if (docsList.length === 0) {
        docsTbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:16px; color:var(--text3)">No statements uploaded yet.</td></tr>';
      } else {
        docsTbody.innerHTML = docsList.map(d => `
          <tr>
            <td style="font-weight:600">${escHtml(d.filename)}</td>
            <td>${escHtml(d.account)}</td>
            <td>${escHtml(d.holder)}</td>
            <td style="text-align:right">${d.count}</td>
            <td style="text-align:right">${fmt(d.debits)}</td>
            <td style="text-align:right" class="positive">${fmt(d.credits)}</td>
            <td style="text-align:center">
              <button class="btn btn-ghost exp-doc-del-btn" data-doc-key="${escHtml(d.docKey)}" data-doc-count="${d.count}" style="padding:3px 10px; font-size:12px; color:var(--red)" title="Delete document and all its transactions">🗑️ Delete</button>
            </td>
          </tr>`).join('');
      }
    }

    // Table rows (Uncategorized sorted first for quick review, then newest date)
    const tableRows = summary.filtered.filter(tx => {
      if (selectedCat !== 'ALL' && (tx.category || 'Uncategorized') !== selectedCat) return false;
      if (txType !== 'ALL' && tx.type !== txType) return false;
      if (query) {
        const hay = `${tx.narration} ${tx.account} ${tx.holder} ${tx.category}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    }).sort((a, b) => {
      const aUncat = (a.category || 'Uncategorized') === 'Uncategorized' ? 0 : 1;
      const bUncat = (b.category || 'Uncategorized') === 'Uncategorized' ? 0 : 1;
      if (aUncat !== bUncat) return aUncat - bUncat;
      return (b.date || '').localeCompare(a.date || '');
    });

    setTxt('exp-tx-count', String(tableRows.length));
    const tbody = document.getElementById('exp-tbody');
    if (tbody) {
      if (tableRows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:28px; color:var(--text3)">No transactions match the current filter. Click <strong>Upload</strong> on any account above to import CSV/Excel/PDF statements.</td></tr>`;
      } else {
        tbody.innerHTML = tableRows.slice(0, 500).map(tx => {
          const cat = tx.category || 'Uncategorized';
          const isCr = tx.type === 'credit';
          const opts = allCats.map(c => `<option value="${escHtml(c)}" ${c === cat ? 'selected' : ''}>${escHtml(c)}</option>`).join('');
          return `
            <tr data-tx-id="${escHtml(tx.id)}">
              <td style="white-space:nowrap">${fmtDate(tx.date)}</td>
              <td style="white-space:nowrap">${escHtml(tx.account)}</td>
              <td><input type="text" class="holder-input exp-holder-input" list="global-persons-list" data-tx-id="${escHtml(tx.id)}" value="${escHtml(tx.holder || '')}" placeholder="Holder..." style="width:110px" /></td>
              <td style="max-width:340px; word-break:break-word; font-size:12px">${escHtml(tx.narration)}</td>
              <td style="text-align:right; font-weight:600; white-space:nowrap" class="${isCr ? 'positive' : ''}">${isCr ? '+' : ''}${fmt(tx.amount)}</td>
              <td><select class="filter-select exp-row-cat" data-tx-id="${escHtml(tx.id)}" style="font-size:12px; padding:4px 6px">${opts}</select></td>
              <td style="text-align:center; white-space:nowrap">
                <button class="btn btn-ghost exp-save-rule-btn" data-tx-id="${escHtml(tx.id)}" title="Remember this merchant/keyword rule for future uploads" style="padding:3px 7px; font-size:11px">📌 Rule</button>
                <button class="btn btn-ghost exp-del-btn" data-tx-id="${escHtml(tx.id)}" title="Delete transaction" style="padding:3px 7px; font-size:11px; color:var(--red)">🗑️</button>
              </td>
            </tr>`;
        }).join('');
      }
    }

    // Custom Rules badges
    setTxt('exp-rules-count', String(customRules.length));
    const rulesListEl = document.getElementById('exp-rules-list');
    if (rulesListEl) {
      if (customRules.length === 0) {
        rulesListEl.innerHTML = '<span style="font-size:12px; color:var(--text3)">No custom rules yet. Change a row\'s category and click <strong>📌 Rule</strong> to save it automatically.</span>';
      } else {
        rulesListEl.innerHTML = customRules.map((r, idx) => `
          <span style="display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; background:var(--surface2, var(--bg)); border:1px solid var(--border); font-size:12px">
            <code>${escHtml(r.keyword)}</code> → <strong>${escHtml(r.category)}</strong>
            <button class="exp-del-rule-btn" data-rule-idx="${idx}" style="background:none; border:none; cursor:pointer; color:var(--red); font-size:12px; padding:0" title="Remove rule">✕</button>
          </span>`).join('');
      }
    }
  }

  function updateBackupReminder(isVisible) {
    const dot = document.getElementById('export-reminder-dot');
    if (dot) dot.style.display = isVisible ? 'block' : 'none';
  }

  global.UI = {
    fmt, fmtPct, fmtXIRR, fmtUnits, fmtNav, fmtDate,
    toast, showLoading, setLoading, hideLoading,
    renderSummaryCards, renderPersonTabs, renderCharts, renderTable, renderTableBody, initMutualFundUI,
    openTransactionPanel, closeTransactionPanel, setScreen, updateMFViewState,
    renderLandingPage, renderGoalsDashboard, openGoalManager, deleteGoal, buildRows, personColor, personColorByName, getAllPersonNames, exportFullBackup, importFullData, updateBackupReminder,
    updateNPSViewState, renderNPSDashboard,
    renderNSCDashboard,
    renderStocksDashboard, updateStocksViewState,
    renderSavingsDashboard, renderForeignEquitiesDashboard, renderEPFDashboard, openSavingsModal, closeSavingsModal, deleteSavings, getActiveSavingsType,
    renderDebtsDashboard, renderTaxDashboard, renderExpensesDashboard, toggleExpenseMonth
  };
})(window);
