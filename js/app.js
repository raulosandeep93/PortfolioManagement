/**
 * app.js — FolioSense application orchestrator
 * Coordinates: upload → parse → fetch NAV → compute analytics → render
 */
(function (global) {
  'use strict';

  /* ══════════════════════════════════════════════════════ STATE */
  const state = {
    portfolios:    [],   // parsed CAS data
    npsPortfolios: [],   // parsed NPS data
    stocksPortfolios: [],// parsed Indian Stocks data
    savings: { accounts: [], fds: [], rds: [] }, // manual bank entries
    foreignEquities: { 
      barclays: { grants: [] } 
    },
    nsc: [],
    epf: [],
    debts: [],
    liveNavMap:    {},   // amfiCode → { nav, date, schemeName }
    activePerson:  null, // null = All, otherwise name string
    goalsMetadata: {},   // goalName → { targetAmount, targetDate }
    goals: {},           // key → goalName mapping
    fundReturnsMap: {},   // amfiCode → { oneYear, threeYear }
    taxProfiles: {},      // fyStartYear → personName → { regime, salaryIncome, ... }
    selectedTaxFY: null,
    expenses: { transactions: [], customRules: [], customCategories: [] },
    isDirtySinceExport: false,
  };

  const STORAGE_KEY_STATE = 'foliosense_state';

  // Fingerprint a holdings portfolio by its actual content (sorted instruments+qty).
  // Two files with the same stocks & quantities = same fingerprint (true duplicate).
  // Two different people's files named the same = different fingerprint (kept separate).
  function holdingsFingerprint(portfolio) {
    if (!portfolio || !Array.isArray(portfolio.holdings) || portfolio.holdings.length === 0) return '';
    return portfolio.holdings
      .map(h => `${(h.instrument || '').trim().toUpperCase()}:${h.qty}:${h.avgCost}`)
      .sort()
      .join('|');
  }

  function saveState() {
    try {
      const data = {
        portfolios: state.portfolios,
        npsPortfolios: state.npsPortfolios,
        stocksPortfolios: state.stocksPortfolios,
        savings: state.savings,
        foreignEquities: state.foreignEquities,
        nsc: state.nsc,
        epf: state.epf,
        debts: state.debts,
        standaloneProperty: state.standaloneProperty,
        liveNavMap: state.liveNavMap,
        goalsMetadata: state.goalsMetadata,
        goals: state.goals,
        fundReturnsMap: state.fundReturnsMap,
        taxProfiles: state.taxProfiles,
        selectedTaxFY: state.selectedTaxFY,
        expenses: state.expenses,
      };
      const stripRaw = (k, v) => (k === '_rawLines' || k === '_rawRows') ? undefined : v;
      localStorage.setItem(STORAGE_KEY_STATE, JSON.stringify(data, stripRaw));
      localStorage.setItem('folio_savings', JSON.stringify(state.savings));
      localStorage.setItem('folio_foreign', JSON.stringify(state.foreignEquities));
      localStorage.setItem('folio_nsc', JSON.stringify(state.nsc));
      localStorage.setItem('folio_epf', JSON.stringify(state.epf));
      localStorage.setItem('folio_debts', JSON.stringify(state.debts));
      localStorage.setItem('folio_expenses', JSON.stringify(state.expenses));
      // Use the SAME keys as ui.js so goal edits are never lost
      localStorage.setItem('foliosense_goals_meta', JSON.stringify(state.goalsMetadata));
      localStorage.setItem('foliosense_goals', JSON.stringify(state.goals));
      localStorage.setItem('folio_fund_returns', JSON.stringify(state.fundReturnsMap));
    } catch (e) { console.warn('Failed to save state:', e); }
  }

  function loadState() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_STATE);
      
      const reviver = (key, value) => {
        // Revive ISO date strings back into Date objects
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) {
          return new Date(value);
        }
        return value;
      };

      let parsed = {};
      if (saved) {
        parsed = JSON.parse(saved, reviver);
      }

      // Helper to load from main parsed or fallback to legacy key
      const load = (key, legacyKey, defaultVal) => {
        const isDefault = (val) => {
          if (!val) return true;
          if (Array.isArray(val)) return val.length === 0;
          if (typeof val === 'object') {
            if (Object.keys(val).length === 0) return true;
            if (key === 'savings' && !val.accounts?.length && !val.fds?.length && !val.rds?.length) return true;
            if (key === 'foreignEquities' && !val.barclays?.grants?.length) return true;
          }
          return false;
        };

        const fromMain = parsed[key];
        if (fromMain !== undefined && !isDefault(fromMain)) return fromMain;

        try {
          const legacy = localStorage.getItem(legacyKey);
          if (legacy) {
            const parsedLegacy = JSON.parse(legacy, reviver);
            if (!isDefault(parsedLegacy)) return parsedLegacy;
          }
        } catch(e) {}
        
        return fromMain || defaultVal;
      };

      state.portfolios = parsed.portfolios || [];
      state.npsPortfolios = parsed.npsPortfolios || [];
      state.stocksPortfolios = (() => {
        const raw = parsed.stocksPortfolios || [];
        const seen = new Set();
        return raw.filter(p => {
          const key = holdingsFingerprint(p);
          if (!key) return true;          // keep if no content to fingerprint
          if (seen.has(key)) return false; // exact duplicate — drop
          seen.add(key);
          return true;
        });
      })();
      state.liveNavMap = parsed.liveNavMap || {};
      
      state.savings = load('savings', 'folio_savings', { accounts: [], fds: [], rds: [] });
      state.foreignEquities = load('foreignEquities', 'folio_foreign', { barclays: { grants: [] } });
      state.nsc = load('nsc', 'folio_nsc', []);
      state.epf = load('epf', 'folio_epf', []);
      state.debts = load('debts', 'folio_debts', []);
      state.standaloneProperty = (parsed.standaloneProperty && typeof parsed.standaloneProperty === 'object')
        ? parsed.standaloneProperty
        : { id: 'standalone', propertyCosts: {}, payments: [] };
      state.taxProfiles = (parsed.taxProfiles && typeof parsed.taxProfiles === 'object') ? parsed.taxProfiles : {};
      // Sanitize any date-concatenated stockDividends from older Zerodha Tax P&L title-row bug
      Object.values(state.taxProfiles).forEach(fyObj => {
        if (!fyObj || typeof fyObj !== 'object') return;
        Object.values(fyObj).forEach(prof => {
          if (prof && typeof prof === 'object' && (parseFloat(prof.stockDividends) || 0) > 1e11) {
            prof.stockDividends = 0;
          }
        });
      });
      state.selectedTaxFY = parsed.selectedTaxFY || null;

      // Robust goal metadata merge: preserves custom values (targetAmount > 0)
      const loadGoalsMetadata = () => {
        let fromMain = {};
        let fromLegacy = {};
        if (parsed.goalsMetadata && typeof parsed.goalsMetadata === 'object' && !Array.isArray(parsed.goalsMetadata)) {
          fromMain = parsed.goalsMetadata;
        }
        try {
          const raw = localStorage.getItem('foliosense_goals_meta');
          if (raw) {
            const parsedL = JSON.parse(raw, reviver);
            if (parsedL && typeof parsedL === 'object' && !Array.isArray(parsedL)) {
              fromLegacy = parsedL;
            }
          }
        } catch(e) {}

        const merged = {};
        const allKeys = new Set([...Object.keys(fromMain), ...Object.keys(fromLegacy)]);
        for (const k of allKeys) {
          const mA = fromMain[k];
          const mB = fromLegacy[k];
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
      };

      const loadGoalsMap = () => {
        let fromMain = {};
        let fromLegacy = {};
        if (parsed.goals && typeof parsed.goals === 'object' && !Array.isArray(parsed.goals)) {
          fromMain = parsed.goals;
        }
        try {
          const raw = localStorage.getItem('foliosense_goals');
          if (raw) {
            const parsedL = JSON.parse(raw, reviver);
            if (parsedL && typeof parsedL === 'object' && !Array.isArray(parsedL)) {
              fromLegacy = parsedL;
            }
          }
        } catch(e) {}
        return Object.assign({}, fromLegacy, fromMain);
      };

      state.goalsMetadata = loadGoalsMetadata();
      state.goals = loadGoalsMap();
      state.fundReturnsMap = load('fundReturnsMap', 'folio_fund_returns', {});
      state.expenses = load('expenses', 'folio_expenses', { transactions: [], customRules: [], customCategories: [], documents: [], accountsConfig: [] });
      if (!state.expenses || typeof state.expenses !== 'object') {
        state.expenses = { transactions: [], customRules: [], customCategories: [], documents: [], accountsConfig: [] };
      }
      if (!Array.isArray(state.expenses.transactions)) state.expenses.transactions = [];
      if (!Array.isArray(state.expenses.customRules)) state.expenses.customRules = [];
      if (!Array.isArray(state.expenses.customCategories)) state.expenses.customCategories = [];
      if (!Array.isArray(state.expenses.documents)) state.expenses.documents = [];
      if (!Array.isArray(state.expenses.accountsConfig)) state.expenses.accountsConfig = [];

      return !!saved;
    } catch (e) { console.warn('Failed to load state:', e); }
    return false;
  }

  /* ══════════════════════════════ PASSWORD MODAL MANAGEMENT */
  let _pwResolve = null;

  function promptPassword(filename) {
    return new Promise((resolve) => {
      _pwResolve = resolve;
      document.getElementById('pw-filename').textContent = filename;
      document.getElementById('pw-input').value          = '';
      document.getElementById('pw-error').style.display  = 'none';
      document.getElementById('password-modal').style.display = 'flex';
      document.getElementById('pw-input').focus();
    });
  }

  function closePasswordModal() {
    document.getElementById('password-modal').style.display = 'none';
    _pwResolve = null;
  }

  /* ════════════════════════════════════════ PROCESS ONE FILE */
  async function processFile(file) {
    let password = '';
    let parsed   = null;
    let attempt  = 0;

    while (attempt < 5) {
      try {
        UI.setLoading(`Parsing ${file.name}…`, attempt === 0 ? 'Extracting text' : 'Retrying…', 10);
        parsed = await CASParser.parsePDF(file, password);
        break;
      } catch (err) {
        const msg = err?.message || String(err);
        if (msg.includes('password') || msg.includes('Password') || (err?.name === 'PasswordException')) {
          password = await promptPassword(file.name);
          if (password === '__SKIP__') return null;
          if (attempt > 0) document.getElementById('pw-error').style.display = '';
          attempt++;
        } else {
          UI.toast('error', 'Parse Error', `Could not read ${file.name}`);
          return null;
        }
      }
    }
    return parsed;
  }

  function persistResolvedAmfiCodes(rows) {
    let updated = false;
    rows.forEach(r => {
      if (r.amfiCode && r.personIdx != null) {
        const portfolio = state.portfolios[r.personIdx];
        if (portfolio) {
          for (const f of (portfolio.folios || [])) {
            const scheme = f.schemes?.find(s => (r.isin && s.isin === r.isin) || s.name === r.name);
            if (scheme && !scheme.amfiCode) {
              scheme.amfiCode = r.amfiCode;
              updated = true;
            }
          }
        }
      }
    });
    if (updated) saveState();
  }

  /* ═══════════════════════════════════════════════ FULL REFRESH */
  function refreshDashboard() {
    try {
      const activePerson = state.activePerson || '';
      const hasData = state.portfolios.length > 0;
      UI.updateMFViewState(hasData);
      
      if (hasData) {
        // 1. Filter by person
        const filtered = activePerson 
          ? state.portfolios.filter(p => p.holder === activePerson)
          : state.portfolios;

        // 2. Compute Summary & Rows
        const summary = Analytics.computePortfolioSummary(filtered, state.liveNavMap);
        const rows    = UI.buildRows(filtered);

        // 3. Render
        UI.renderSummaryCards(summary);
        UI.renderCharts(rows);
        UI.renderTable(filtered, (row) => UI.openTransactionPanel(row));
      }
      
      // Global Person Tabs across all assets
      UI.renderPersonTabs(state, activePerson);

      // Update Overview Screen View
      UI.renderLandingPage(state, activePerson);
      
      // ── NPS ─────────────────────────────────────────────────────────────
      if (state.npsPortfolios) {
        state.npsPortfolios = state.npsPortfolios.filter(p => 
          p.tiers && p.tiers.some(t => t.schemes && t.schemes.length > 0)
        );
        const hasNPS = state.npsPortfolios.length > 0;
        if (hasNPS) {
          const filteredNPS = activePerson
            ? state.npsPortfolios.filter(p => p.holder === activePerson)
            : state.npsPortfolios;
          UI.renderNPSDashboard(filteredNPS);
        }
        UI.updateNPSViewState(hasNPS);
      }

      if (state.stocksPortfolios && state.stocksPortfolios.length > 0) {
        const filteredStocks = activePerson
          ? state.stocksPortfolios.map(p => {
              const stmtHolder = p.holder || '';
              const matchedHoldings = (p.holdings || []).filter(h => (h.holder || stmtHolder) === activePerson);
              return {
                ...p,
                holdings: matchedHoldings,
                _summary: {
                  ...p._summary,
                  totalInvested: matchedHoldings.reduce((s, h) => s + (h.invested || 0), 0),
                  totalCurrentValue: matchedHoldings.reduce((s, h) => s + (h.currentValue || 0), 0),
                  totalPnL: matchedHoldings.reduce((s, h) => s + (h.pnl || 0), 0)
                }
              };
            }).filter(p => p.holder === activePerson || p.holdings.length > 0)
          : state.stocksPortfolios;
        UI.renderStocksDashboard(filteredStocks);
        UI.updateStocksViewState(true);
      } else {
        UI.updateStocksViewState(false);
      }

      // ── Foreign Stocks ──────────────────────────────────────────────────
      if (state.foreignEquities) {
        UI.renderForeignEquitiesDashboard(state.foreignEquities, activePerson);
      }

      if (state.nsc) {
        UI.renderNSCDashboard(state.nsc, activePerson);
      }

      if (state.epf) {
        UI.renderEPFDashboard(state.epf, activePerson);
      }

      if (state.savings) {
        UI.renderSavingsDashboard(state.savings, activePerson);
      }

      if (state.debts) {
        UI.renderDebtsDashboard(state.debts, activePerson);
      }

      if (global.AdvanceTax) {
        UI.renderTaxDashboard(state, activePerson);
      }

      if (global.ExpenseEngine) {
        UI.renderExpensesDashboard(state, activePerson);
      }
      
      UI.updateBackupReminder(state.isDirtySinceExport);
      saveState();
    } catch (err) {
      console.error('Refresh Dashboard Detailed Error:', err);
      // Fallback: at least try to render bank records if everything else crashes
      if (state.savings) UI.renderSavingsDashboard(state.savings);
    }
  }
  global.refreshDashboard = refreshDashboard;

  /* ═══════════════════════════════════════════ HANDLE NEW FILES */
  async function processNPSFile(file) {
    let password = '';
    let parsed   = null;
    let attempt  = 0;

    while (attempt < 5) {
      try {
        UI.setLoading(`Parsing ${file.name}…`, attempt === 0 ? 'Extracting text' : 'Retrying…', 10);
        parsed = await NPSParser.parsePDF(file, password);
        break;
      } catch (err) {
        const msg = err?.message || String(err);
        if (msg.includes('password') || msg.includes('Password') || (err?.name === 'PasswordException')) {
          password = await promptPassword(file.name);
          if (password === '__SKIP__') return null;
          if (attempt > 0) document.getElementById('pw-error').style.display = '';
          attempt++;
        } else {
          UI.toast('error', 'Parse Error', `Could not read ${file.name}`);
          return null;
        }
      }
    }
    return parsed;
  }

  async function handleNPSFiles(files) {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files).filter(f => f.name.toLowerCase().endsWith('.pdf'));
    if (fileArr.length === 0) { UI.toast('warning', 'No PDFs', 'Please upload .pdf files.'); return; }

    UI.showLoading('Loading…', 'Preparing NPS files', 0);
    const newParsedFiles = [];

    for (let i = 0; i < fileArr.length; i++) {
        UI.setLoading(`Parsing ${fileArr[i].name}…`, `File ${i+1}/${fileArr.length}`, Math.round((i/fileArr.length)*80));
        const parsed = await processNPSFile(fileArr[i]);
        closePasswordModal();
        if (parsed && parsed.transactions && parsed.transactions.length > 0) {
          newParsedFiles.push(parsed);
        } else if (parsed && parsed.holdings && Object.keys(parsed.holdings).length > 0) {
          // Holdings-only statement, still useful
          newParsedFiles.push(parsed);
        }
    }

    if (newParsedFiles.length === 0) {
      UI.hideLoading();
      UI.toast('warning', 'No Data Found', 'Could not extract NPS data from the statement(s). Try another format.');
      return;
    }

    UI.setLoading('Building portfolio…', 'Merging transactions', 90);

    // Find existing portfolio for this investor (by PRAN or name) and MERGE with it
    const newPRAN = newParsedFiles[0]?.investor?.pran;
    const newName = newParsedFiles[0]?.investor?.name;
    let existingIdx = -1;
    if (newPRAN || newName) {
      existingIdx = state.npsPortfolios.findIndex(p =>
        (newPRAN && p.investor?.pran === newPRAN) || (!newPRAN && newName && p.investor?.name === newName)
      );
    }

    let finalPortfolio = null;
    if (existingIdx !== -1) {
      const existing = state.npsPortfolios[existingIdx];
      finalPortfolio = NPSParser.mergeAndBuild(existing, newParsedFiles);
      if (finalPortfolio && existing.holder) finalPortfolio.holder = existing.holder;
    } else {
      finalPortfolio = NPSParser.buildPortfolio(newParsedFiles);
      if (finalPortfolio) finalPortfolio._parsedFiles = newParsedFiles;
    }

    if (!finalPortfolio) {
      UI.hideLoading();
      UI.toast('warning', 'No Data Found', 'Could not build NPS portfolio from the uploaded statements.');
      return;
    }

    const latestFn = newParsedFiles[newParsedFiles.length - 1]?._filename;
    if (latestFn && !finalPortfolio._filename) finalPortfolio._filename = latestFn;

    if (existingIdx !== -1) {
      state.npsPortfolios[existingIdx] = finalPortfolio;
    } else {
      state.npsPortfolios.push(finalPortfolio);
    }

    const totalTxns = finalPortfolio.tiers.reduce((sum, t) => sum + t.schemes.reduce((s, sc) => s + sc.transactions.length, 0), 0);
    const totalFiles = finalPortfolio._parsedFiles?.length || newParsedFiles.length;
    UI.toast('success', existingIdx !== -1 ? 'NPS Merged!' : 'NPS Updated!', `${totalFiles} statement(s) · ${totalTxns} transactions`);

    UI.hideLoading();
    state.isDirtySinceExport = true;
    refreshDashboard();
    UI.setScreen('nps');
  }

  async function handleFiles(files) {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files).filter(f => f.name.toLowerCase().endsWith('.pdf'));
    if (fileArr.length === 0) { UI.toast('warning', 'No PDFs', 'Please upload .pdf files.'); return; }

    UI.showLoading('Loading…', 'Preparing files', 0);
    const newPortfolios = [];

    for (let i = 0; i < fileArr.length; i++) {
        const parsed = await processFile(fileArr[i]);
        closePasswordModal();
        if (parsed) {
          const activeSchemes = (parsed.folios || []).reduce(
            (n, f) => n + (f.schemes || []).filter(s => parseFloat(s.closingUnits || 0) > 0.001).length,
            0
          );
          if (activeSchemes > 0) {
            newPortfolios.push(parsed);
          } else {
            UI.toast('warning', 'No Active Schemes Found', `${fileArr[i].name} had 0 active schemes. Please upload a Detailed CAMS/KFintech CAS PDF (not a Summary-only or NSDL/CDSL statement).`, 6000);
          }
        }
    }

    if (newPortfolios.length === 0) { UI.hideLoading(); return; }

    // De-duplicate based on PAN
    newPortfolios.forEach(newP => {
      const pan = newP.investor?.pan;
      const name = newP.investor?.name;
      if (pan || name) {
        const idx = state.portfolios.findIndex(p => 
          (pan && p.investor?.pan === pan) || (!pan && name && p.investor?.name === name)
        );
        if (idx !== -1) {
          if (!newP.holder && state.portfolios[idx].holder) {
            newP.holder = state.portfolios[idx].holder;
          }
          state.portfolios[idx] = newP;
        } else {
          state.portfolios.push(newP);
        }
      } else {
        state.portfolios.push(newP);
      }
    });

    UI.toast('success', 'Parsed!', `${newPortfolios.length} statement(s) processed.`);

    // Fetch live NAV
    const schemes = UI.buildRows(state.portfolios);
    UI.setLoading('Fetching live NAV…', `Resolving ${schemes.length} units…`, 45);
    state.liveNavMap = await NavFetch.fetchAll(schemes);
    persistResolvedAmfiCodes(schemes);

    UI.hideLoading();
    state.isDirtySinceExport = true;
    refreshDashboard();
    UI.setScreen('mf'); // Switch to MF dashboard after upload
  }

  /* ═══════════════════════════════════════════ HANDLE STOCKS FILES */
  async function handleZerodhaFiles(files) {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files).filter(f => f.name.toLowerCase().endsWith('.csv') || f.name.toLowerCase().endsWith('.xlsx'));
    if (fileArr.length === 0) { UI.toast('warning', 'Invalid File', 'Please upload your Zerodha Holdings CSV.'); return; }

    UI.showLoading('Loading…', 'Reading Holdings', 0);
    const newPortfolios = [];

    for (let i = 0; i < fileArr.length; i++) {
        try {
          const parsed = await ZerodhaParser.parseFile(fileArr[i]);
          if (parsed && parsed.holdings.length > 0) newPortfolios.push(parsed);
        } catch (err) {
          console.error(err);
          UI.toast('error', 'Parse Error', `Could not read ${fileArr[i].name}. Is it a valid Zerodha CSV?`);
        }
    }

    UI.hideLoading();
    if (newPortfolios.length === 0) return;

    // De-duplicate based on holdings content (fingerprint), not filename.
    // This lets two different people's files named the same coexist,
    // while a true re-upload of the identical file replaces the old entry.
    newPortfolios.forEach(newP => {
      const fp = holdingsFingerprint(newP);
      const idx = fp
        ? state.stocksPortfolios.findIndex(p => holdingsFingerprint(p) === fp)
        : -1;
      if (idx !== -1) {
        state.stocksPortfolios[idx] = newP; // replace exact duplicate
      } else {
        state.stocksPortfolios.push(newP);  // new distinct portfolio
      }
    });

    UI.toast('success', 'Parsed!', `${newPortfolios.length} tradebook(s) processed.`);
    state.isDirtySinceExport = true;
    refreshDashboard();
    UI.setScreen('stocks-in');
  }

  function setEvent(id, event, handler) {
    const el = document.getElementById(id);
    if (el) el.addEventListener(event, handler);
  }

  function setClick(id, handler) {
    const el = document.getElementById(id);
    if (el) el.onclick = handler;
  }

  /* ═════════════════════════════════════════════════ EVENT WIRING */
  function wireNavigation() {
    // Screen Tabs in Header
    setEvent('nav-screen-tabs', 'click', (e) => {
      const btn = e.target.closest('.screen-tab');
      if (!btn) return;
      UI.setScreen(btn.dataset.screen);
    });

    // Asset Cards / Buttons that trigger screen shifts
    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('.btn-tab-trigger, .asset-card');
      if (trigger && trigger.dataset.target) {
        UI.setScreen(trigger.dataset.target);
      }
    });

    // MF Person Switching
    setEvent('nav-person-tabs', 'click', (e) => {
      const btn = e.target.closest('.person-tab');
      if (!btn) return;
      state.activePerson = btn.dataset.person;
      refreshDashboard();
    });
  }

  function wireActions() {
    // MF Upload Zone
    const dropZone  = document.getElementById('drop-zone');
    const fileInput = document.getElementById('file-input');
    if (dropZone && fileInput) {
      dropZone.onclick = () => fileInput.click();
    }
    
    setClick('browse-btn', (e) => { e.stopPropagation(); if (fileInput) fileInput.click(); });
    setClick('nav-add-btn', () => {
      const activeTab = document.querySelector('.screen-tab.active');
      const screen = activeTab ? activeTab.dataset.screen : 'mf';
      if (screen === 'nps') {
        const npsInput = document.getElementById('nps-file-input');
        if (npsInput) npsInput.click();
      } else if (screen === 'stocks-in') {
        const stocksInput = document.getElementById('zerodha-file-input');
        if (stocksInput) stocksInput.click();
      } else if (screen === 'tax') {
        const taxInput = document.getElementById('tax-universal-file-input');
        if (taxInput) taxInput.click();
      } else if (screen === 'expenses') {
        const panel = document.getElementById('exp-upload-panel');
        if (panel) panel.style.display = 'block';
        const expInput = document.getElementById('exp-file-input');
        if (expInput) expInput.click();
      } else {
        // Fallback or default to MF
        const mfInput = document.getElementById('file-input');
        if (mfInput) mfInput.click();
      }
    });

    setClick('theme-toggle-btn', () => {
      const isLight = document.body.getAttribute('data-theme') === 'light';
      if (isLight) {
        document.body.removeAttribute('data-theme');
        localStorage.setItem('foliosense_theme', 'dark');
        document.getElementById('theme-icon-light').style.display = 'block';
        document.getElementById('theme-icon-dark').style.display = 'none';
      } else {
        document.body.setAttribute('data-theme', 'light');
        localStorage.setItem('foliosense_theme', 'light');
        document.getElementById('theme-icon-light').style.display = 'none';
        document.getElementById('theme-icon-dark').style.display = 'block';
      }
    });

    if (fileInput) {
      fileInput.onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
    }

    // NPS Upload Zone
    const npsDropZone  = document.getElementById('nps-drop-zone');
    const npsFileInput = document.getElementById('nps-file-input');
    if (npsDropZone && npsFileInput) {
      npsDropZone.onclick = () => npsFileInput.click();
    }
    
    setClick('nps-browse-btn', (e) => { e.stopPropagation(); if (npsFileInput) npsFileInput.click(); });
    // nps-add-btn (shown on dashboard): directly open file picker without re-routing
    setClick('nps-add-btn', () => { if (npsFileInput) npsFileInput.click(); });

    // Broker Selection
    document.querySelectorAll('.broker-card').forEach(card => {
      card.onclick = () => {
        const broker = card.dataset.broker;
        if (broker === 'zerodha') {
          document.getElementById('stocks-in-broker-selection').style.display = 'none';
          document.getElementById('stocks-in-zerodha-upload').style.display = 'flex';
        } else {
          UI.toast('info', 'Coming Soon', 'Integration for this broker is currently in progress.');
        }
      };
    });

    setClick('stocks-back-btn', () => {
      document.getElementById('stocks-in-zerodha-upload').style.display = 'none';
      document.getElementById('stocks-in-broker-selection').style.display = 'flex';
    });

    // Zerodha Upload Zone
    const zerodhaDropZone = document.getElementById('zerodha-drop-zone');
    const zerodhaFileInput = document.getElementById('zerodha-file-input');
    if (zerodhaDropZone && zerodhaFileInput) {
      zerodhaDropZone.onclick = () => zerodhaFileInput.click();
    }
    setClick('zerodha-browse-btn', (e) => { e.stopPropagation(); if (zerodhaFileInput) zerodhaFileInput.click(); });
    
    if (zerodhaFileInput) {
      zerodhaFileInput.onchange = (e) => { 
        handleZerodhaFiles(e.target.files);
        e.target.value = ''; 
      };
    }

    // stocks-in-add-btn (shown on dashboard): directly open zerodha file picker
    setClick('stocks-in-add-btn', () => { if (zerodhaFileInput) zerodhaFileInput.click(); });

    if (npsFileInput) {
      npsFileInput.onchange = (e) => { handleNPSFiles(e.target.files); e.target.value = ''; };
    }



    // Barclays ESOPs
    setClick('btn-add-barclays-grant', () => {
      document.getElementById('esop-modal').style.display = 'flex';
      document.getElementById('esop-date').valueAsDate = new Date();
    });

    setClick('esop-cancel', () => {
      document.getElementById('esop-modal').style.display = 'none';
    });

    setClick('btn-add-esop', () => {
      const modal = document.getElementById('esop-modal');
      if (modal) {
        modal.style.display = 'flex';
        const holderEl = document.getElementById('esop-holder');
        if (holderEl) holderEl.value = state.activePerson || state.foreignEquities?.barclays?.holder || '';
      }
    });

    setClick('esop-submit', () => {
      const holder = (document.getElementById('esop-holder')?.value || '').trim();
      const date = document.getElementById('esop-date').value;
      const qty  = document.getElementById('esop-qty').value;
      const strike = document.getElementById('esop-strike').value;
      const status = document.getElementById('esop-status').value;

      if (!date || !qty || !strike) {
        UI.toast('error', 'Missing Data', 'Please fill in all fields (Date, Quantity, Strike Price).');
        return;
      }

      state.foreignEquities.barclays.grants.push({ 
        date: new Date(date), 
        qty: parseFloat(qty), 
        strike: parseFloat(strike), 
        status: status,
        holder: holder
      });

      if (holder && !state.foreignEquities.barclays.holder) {
        state.foreignEquities.barclays.holder = holder;
      }

      state.isDirtySinceExport = true;
      saveState();
      refreshDashboard();
      document.getElementById('esop-modal').style.display = 'none';
      
      // Clear inputs
      document.getElementById('esop-qty').value = '';
      document.getElementById('esop-strike').value = '';
      if (document.getElementById('esop-holder')) document.getElementById('esop-holder').value = '';
      
      UI.toast('success', 'Grant Added', 'New Barclays ESOP grant recorded.');
    });

    // Delete ESOP (delegated) & Inline Holder Change
    const baTable = document.getElementById('barclays-tbody');
    if (baTable) {
        baTable.onclick = (e) => {
            if (e.target.classList.contains('btn-delete-esop')) {
                const idx = parseInt(e.target.dataset.idx);
                if (confirm('Are you sure you want to delete this grant?')) {
                    state.foreignEquities.barclays.grants.splice(idx, 1);
                    saveState();
                    UI.renderForeignEquitiesDashboard(state.foreignEquities);
                    UI.toast('info', 'Grant Removed', 'The grant has been deleted.');
                }
            }
        };

        baTable.onchange = (e) => {
            if (e.target.classList.contains('barclays-holder-input')) {
                const idx = parseInt(e.target.dataset.idx);
                const newHolder = e.target.value.trim();
                const grant = state.foreignEquities.barclays.grants[idx];
                if (grant) {
                    grant.holder = newHolder;
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `Grant tagged to "${newHolder || 'All'}".`);
                }
            }
        };
    }

    const baGoalInput = document.getElementById('barclays-goal-input');
    if (baGoalInput) {
        baGoalInput.onchange = (e) => {
            const newGoal = e.target.value.trim();
            state.foreignEquities.barclays.goal = newGoal;
            
            if (newGoal && !state.goalsMetadata[newGoal]) {
                state.goalsMetadata[newGoal] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
            }
            
            saveState();
            refreshDashboard();
            UI.toast('info', 'Goal Linked', `Barclays portfolio linked to "${newGoal || 'no goal'}".`);
        };
    }

    const applyBarclaysBulkHolder = () => {
        const input = document.getElementById('barclays-bulk-holder');
        if (!input) return;
        const newHolder = input.value.trim();
        const barc = state.foreignEquities?.barclays;
        if (!barc || !barc.grants || barc.grants.length === 0) {
            UI.toast('warning', 'No Grants', 'No Barclays grants to update.');
            return;
        }
        const activeP = state.activePerson || '';
        const baseHolder = barc.holder || '';
        if (!activeP) barc.holder = newHolder;
        let count = 0;
        barc.grants.forEach(g => {
            if (!activeP || (g.holder || baseHolder) === activeP) {
                g.holder = newHolder;
                count++;
            }
        });
        state.isDirtySinceExport = true;
        saveState();
        refreshDashboard();
        UI.toast('success', 'Holder Applied', `${count} Barclays grant(s) tagged to "${newHolder || 'Unassigned'}".`);
    };
    setClick('btn-barclays-bulk-holder', applyBarclaysBulkHolder);
    const baBulkInput = document.getElementById('barclays-bulk-holder');
    if (baBulkInput) {
        baBulkInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); applyBarclaysBulkHolder(); }
        });
    }

    async function refreshLiveBarclays(showToast) {
      if (!global.NavFetch?.fetchBarclaysQuote && !global.NavFetch?.fetchGbpInrRate) return;
      const barc = state.foreignEquities?.barclays;
      if (!barc) return;
      try {
        const [qRes, fxRes] = await Promise.allSettled([
          global.NavFetch.fetchBarclaysQuote(),
          global.NavFetch.fetchGbpInrRate()
        ]);
        let updated = false;
        const quote = qRes.status === 'fulfilled' ? qRes.value : null;
        const fx = fxRes.status === 'fulfilled' ? fxRes.value : null;
        if (quote && quote.priceGBP > 0) {
          barc.marketPriceGBP = quote.priceGBP;
          updated = true;
        }
        if (fx && fx.rate > 10) {
          barc.gbpInrRate = fx.rate;
          updated = true;
        }
        if (updated) {
          saveState();
          refreshDashboard();
          if (showToast) {
            UI.toast('success', 'Barclays Live Updated', `BARC: £${(barc.marketPriceGBP || 0).toFixed(4)} · FX: ₹${(barc.gbpInrRate || 0).toFixed(2)}`);
          }
        } else if (showToast) {
          UI.toast('warning', 'Live Fetch Unavailable', 'Could not fetch live BARC.L price or GBP/INR rate right now.');
        }
      } catch (err) {
        console.warn('Barclays live refresh failed:', err);
        if (showToast) UI.toast('error', 'Refresh Failed', 'Could not fetch live Barclays price/FX.');
      }
    }
    setClick('btn-refresh-barclays', () => refreshLiveBarclays(true));

    async function refreshLiveIndianStocks(showToast) {
      if (!global.NavFetch?.fetchAllIndianStocks || !state.stocksPortfolios?.length) return;
      const symbols = [];
      state.stocksPortfolios.forEach(p => {
        (p.holdings || []).forEach(h => { if (h.instrument) symbols.push(h.instrument); });
      });
      if (symbols.length === 0) return;

      try {
        const quotes = await global.NavFetch.fetchAllIndianStocks(symbols);
        let updatedCount = 0;
        state.stocksPortfolios.forEach(p => {
          let totInv = 0, totCur = 0, totPnL = 0;
          (p.holdings || []).forEach(h => {
            const q = quotes[h.instrument];
            if (q && q.price > 0) {
              h.ltp = q.price;
              h.currentValue = (parseFloat(h.qty) || 0) * q.price;
              h.pnl = h.currentValue - (parseFloat(h.invested) || 0);
              h.netChangePct = (parseFloat(h.invested) || 0) > 0 ? (h.pnl / h.invested) * 100 : 0;
              if (q.prevClose > 0) {
                h.dayChangePct = ((q.price - q.prevClose) / q.prevClose) * 100;
              }
              updatedCount++;
            }
            totInv += parseFloat(h.invested) || 0;
            totCur += parseFloat(h.currentValue) || 0;
            totPnL += parseFloat(h.pnl) || 0;
          });
          p._summary = { totalInvested: totInv, totalCurrentValue: totCur, totalPnL: totPnL };
        });

        if (updatedCount > 0) {
          saveState();
          refreshDashboard();
          if (showToast) UI.toast('success', 'Live Prices Updated', `Refreshed ${updatedCount} stock holding(s).`);
        } else if (showToast) {
          UI.toast('warning', 'No Live Quotes', 'Could not fetch live prices for your stock symbols.');
        }
      } catch (err) {
        console.warn('Indian stocks live refresh failed:', err);
        if (showToast) UI.toast('error', 'Refresh Failed', 'Could not fetch live Indian stock prices.');
      }
    }
    async function refreshLiveMFNavs(showToast) {
      if (!state.portfolios || state.portfolios.length === 0) return;
      try {
        const rows = UI.buildRows(state.portfolios);
        const map = await NavFetch.fetchAll(rows);
        const updatedCount = Object.keys(map || {}).length;
        state.liveNavMap = { ...(state.liveNavMap || {}), ...(map || {}) };
        persistResolvedAmfiCodes(rows);
        saveState();
        refreshDashboard();
        if (showToast) {
          UI.toast(
            updatedCount > 0 ? 'success' : 'warning',
            updatedCount > 0 ? 'Live NAVs Updated' : 'No NAVs Updated',
            updatedCount > 0 ? `Refreshed latest NAV for ${updatedCount} Mutual Fund(s).` : 'Could not fetch live NAVs right now.'
          );
        }

        // Background fetch fund histories for Advice
        const amfiCodes = [...new Set(rows.map(r => r.amfiCode).filter(Boolean))];
        const CONCURRENCY = 3;
        for (let i = 0; i < amfiCodes.length; i += CONCURRENCY) {
          const batch = amfiCodes.slice(i, i + CONCURRENCY);
          await Promise.allSettled(batch.map(async code => {
            if (state.fundReturnsMap[code]) return;
            const ret = await NavFetch.fetchReturns(code);
            if (ret) state.fundReturnsMap[code] = ret;
          }));
          refreshDashboard();
        }
      } catch (err) {
        console.error('NAV Refresh Error:', err);
        if (showToast) UI.toast('error', 'NAV Refresh Failed', 'Could not fetch latest MF NAVs.');
      }
    }
    setClick('btn-refresh-mf-navs', () => refreshLiveMFNavs(true));

    setClick('btn-refresh-stocks-in', () => refreshLiveIndianStocks(true));

    // Goals
    setClick('btn-manage-goals', () => {
      UI.openGoalManager(() => {
        state.isDirtySinceExport = true;
        UI.renderGoalsDashboard(state.portfolios, state.npsPortfolios);
        refreshDashboard();
      });
    });

    // Import/Export
    setClick('nav-export-btn', () => {
      UI.exportFullBackup(state);
      state.isDirtySinceExport = false;
      UI.updateBackupReminder(false);
    });
    
    setClick('nav-import-btn', () => {
      const impInput = document.getElementById('nav-import-input');
      if (impInput) impInput.click();
    });

    const navImpInput = document.getElementById('nav-import-input');
    if (navImpInput) {
      navImpInput.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => UI.importFullData(ev.target.result, () => {
          loadState();
          state.isDirtySinceExport = false; // Freshly imported data is not "dirty"
          refreshDashboard();
        });
        reader.readAsText(file);
        e.target.value = '';
      };
    }

    // Bank Savings Actions
    setClick('btn-add-savings-account', () => UI.openSavingsModal('account'));
    setClick('btn-add-fd', () => UI.openSavingsModal('fd'));
    setClick('btn-add-rd', () => UI.openSavingsModal('rd'));
    setClick('sav-cancel', () => UI.closeSavingsModal());
    setClick('sav-submit', () => {
      const type = UI.getActiveSavingsType();
      const bankSelect = document.getElementById('sav-bank');
      const bankName = bankSelect.value;
      if (!bankName) {
        UI.toast('warning', 'Selection Required', 'Please select a bank from the list.');
        return;
      }
      
      const entry = {
        id: Date.now() + Math.random(),
        bank: bankName,
        holder: (document.getElementById('sav-holder')?.value || '').trim() || state.activePerson || '',
        goal: document.getElementById('sav-goal').value.trim(),
      };

      if (type === 'account') {
        entry.balance = parseFloat(document.getElementById('sav-val-1').value) || 0;
        entry.type = document.getElementById('sav-val-2').value.trim() || 'Savings';
        state.savings.accounts.push(entry);
      } else if (type === 'fd' || type === 'rd') {
        entry.principal = parseFloat(document.getElementById('sav-val-1').value) || 0;
        entry.maturityValue = parseFloat(document.getElementById('sav-val-2').value) || 0;
        entry.maturityDate = document.getElementById('sav-date').value;
        entry.rate = parseFloat(document.getElementById('sav-rate').value) || 0;
        if (type === 'fd') state.savings.fds.push(entry);
        else state.savings.rds.push(entry);
      }

      state.isDirtySinceExport = true;
      UI.closeSavingsModal();
      saveState();
      refreshDashboard();
      UI.toast('success', `${type.toUpperCase()} Added`, 'Entry saved to your bank savings.');
    });

    // NSC Events
    setClick('btn-add-nsc', () => {
        const modal = document.getElementById('nsc-modal');
        if (modal) {
            // Clear inputs
            document.getElementById('nsc-id').value = '';
            document.getElementById('nsc-amount').value = '';
            document.getElementById('nsc-date').value = '';
            document.getElementById('nsc-rate').value = '7.7';
            document.getElementById('nsc-goal-input').value = '';
            const holderEl = document.getElementById('nsc-holder-input');
            if (holderEl) holderEl.value = state.activePerson || '';
            
            modal.style.display = 'flex';
            const dl = document.getElementById('nsc-goals-list');
            if (dl) {
                const goalNames = Object.keys(state.goalsMetadata || {});
                dl.innerHTML = goalNames.map(n => `<option value="${n}">`).join('');
            }
        }
    });

    setClick('nsc-cancel', () => {
        const modal = document.getElementById('nsc-modal');
        if (modal) modal.style.display = 'none';
    });

    setClick('nsc-submit', () => {
        const label = document.getElementById('nsc-id').value.trim() || 'NSC Certificate';
        const holder = (document.getElementById('nsc-holder-input')?.value || '').trim() || state.activePerson || '';
        const amount = parseFloat(document.getElementById('nsc-amount').value) || 0;
        const date = document.getElementById('nsc-date').value;
        const rate = parseFloat(document.getElementById('nsc-rate').value) || 0;
        const goal = document.getElementById('nsc-goal-input').value.trim();

        if (amount <= 0 || !date) {
            UI.toast('error', 'Invalid Input', 'Please enter a valid amount and purchase date.');
            return;
        }

        const newEntry = { id: Date.now(), label, holder, amount, date, rate, goal };
        state.nsc.push(newEntry);

        if (goal && !state.goalsMetadata[goal]) {
            state.goalsMetadata[goal] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
        }

        saveState();
        refreshDashboard();
        
        document.getElementById('nsc-modal').style.display = 'none';
        UI.toast('success', 'NSC Added', 'Certificate saved successfully.');
    });

    document.addEventListener('click', (e) => {
        const delBtn = e.target.closest('.btn-delete-nsc');
        if (delBtn) {
            const id = parseInt(delBtn.dataset.id);
            if (confirm('Are you sure you want to delete this certificate?')) {
                state.nsc = state.nsc.filter(n => n.id !== id);
                saveState();
                refreshDashboard();
                UI.toast('info', 'NSC Deleted', 'Certificate removed.');
            }
        }

        const delStockBtn = e.target.closest('.btn-delete-stocks-portfolio');
        if (delStockBtn) {
            const idx = parseInt(delStockBtn.dataset.idx);
            if (confirm('Are you sure you want to remove this stocks portfolio statement?')) {
                state.stocksPortfolios.splice(idx, 1);
                saveState();
                refreshDashboard();
                UI.toast('info', 'Portfolio Removed', 'Stocks statement removed.');
            }
        }
    });

    // Indian Stocks Statement & Holding Holder Change Delegation
    const stocksTable = document.getElementById('stocks-tbody');
    if (stocksTable) {
        stocksTable.onchange = (e) => {
            if (e.target.classList.contains('stocks-holding-holder-input')) {
                const pIdx = parseInt(e.target.dataset.pidx);
                const hIdx = parseInt(e.target.dataset.hidx);
                const newHolder = e.target.value.trim();
                const holding = state.stocksPortfolios[pIdx]?.holdings?.[hIdx];
                if (holding) {
                    holding.holder = newHolder;
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `Holding tagged to "${newHolder || 'All'}".`);
                }
            }
        };
    }

    const stocksStmtTable = document.getElementById('stocks-statements-tbody');
    if (stocksStmtTable) {
        stocksStmtTable.onchange = (e) => {
            if (e.target.classList.contains('stocks-stmt-holder-input')) {
                const idx = parseInt(e.target.dataset.idx);
                const newHolder = e.target.value.trim();
                const port = state.stocksPortfolios[idx];
                if (port) {
                    port.holder = newHolder;
                    // Also propagate to holdings that don't have an individual holder
                    (port.holdings || []).forEach(h => {
                        if (!h.holder) h.holder = newHolder;
                    });
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `Stocks statement tagged to "${newHolder || 'All'}".`);
                }
            }
        };
    }

    const applyStocksBulkHolder = () => {
        const input = document.getElementById('stocks-bulk-holder');
        if (!input) return;
        const newHolder = input.value.trim();
        if (!state.stocksPortfolios || state.stocksPortfolios.length === 0) {
            UI.toast('warning', 'No Holdings', 'No Indian stocks holdings to update.');
            return;
        }
        let count = 0;
        const activeP = state.activePerson || '';
        state.stocksPortfolios.forEach(p => {
            const stmtHolder = p.holder || '';
            if (!activeP) p.holder = newHolder;
            (p.holdings || []).forEach(h => {
                if (!activeP || (h.holder || stmtHolder) === activeP) {
                    h.holder = newHolder;
                    count++;
                }
            });
        });
        state.isDirtySinceExport = true;
        saveState();
        refreshDashboard();
        UI.toast('success', 'Holder Applied', `${count} stock holding(s) tagged to "${newHolder || 'Unassigned'}".`);
    };
    setClick('btn-stocks-bulk-holder', applyStocksBulkHolder);
    const stocksBulkInput = document.getElementById('stocks-bulk-holder');
    if (stocksBulkInput) {
        stocksBulkInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); applyStocksBulkHolder(); }
        });
    }

    // MF Statements holder change delegation
    const mfStmtTable = document.getElementById('mf-statements-tbody');
    if (mfStmtTable) {
        mfStmtTable.onchange = (e) => {
            if (e.target.classList.contains('mf-stmt-holder-input')) {
                const idx = parseInt(e.target.dataset.idx);
                const newHolder = e.target.value.trim();
                const port = state.portfolios[idx];
                if (port) {
                    port.holder = newHolder;
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `MF statement tagged to "${newHolder || 'All'}".`);
                }
            }
        };
        mfStmtTable.addEventListener('click', (e) => {
            const delBtn = e.target.closest('.btn-delete-mf-portfolio');
            if (delBtn) {
                const idx = parseInt(delBtn.dataset.idx);
                if (confirm('Are you sure you want to remove this MF portfolio statement?')) {
                    state.portfolios.splice(idx, 1);
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Portfolio Removed', 'MF statement removed.');
                }
            }
        });
    }

    // Debts / Home Loan Modal & Table Delegation
    setClick('btn-add-debt', () => {
        const modal = document.getElementById('debt-modal');
        if (modal) modal.style.display = 'flex';
        const holderEl = document.getElementById('debt-holder');
        if (holderEl) holderEl.value = state.activePerson || '';
    });
    setClick('debt-cancel', () => {
        const modal = document.getElementById('debt-modal');
        if (modal) modal.style.display = 'none';
    });
    setClick('debt-submit', () => {
        const type = document.getElementById('debt-type')?.value || 'Home Loan';
        const lender = (document.getElementById('debt-lender')?.value || '').trim() || 'Bank / Lender';
        const holder = (document.getElementById('debt-holder')?.value || '').trim() || state.activePerson || '';
        const outstanding = parseFloat(document.getElementById('debt-outstanding')?.value) || 0;
        const sanctionedAmount = parseFloat(document.getElementById('debt-sanctioned')?.value) || outstanding;
        const rate = parseFloat(document.getElementById('debt-rate')?.value) || 0;
        let emi = parseFloat(document.getElementById('debt-emi')?.value) || 0;
        const remainingMonths = parseInt(document.getElementById('debt-months')?.value, 10) || 0;

        if (outstanding <= 0) {
            UI.toast('warning', 'Invalid Amount', 'Please enter the outstanding principal.');
            return;
        }

        // Auto-compute standard EMI if left blank and rate + months are provided
        if (emi <= 0 && rate > 0 && remainingMonths > 0) {
            const r = (rate / 100) / 12;
            const pow = Math.pow(1 + r, remainingMonths);
            emi = Math.round((outstanding * r * pow) / (pow - 1));
        }

        if (!state.debts) state.debts = [];
        state.debts.push({
            id: Date.now(),
            type,
            lender,
            holder,
            sanctionedAmount,
            outstanding,
            rate,
            emi,
            remainingMonths
        });

        state.isDirtySinceExport = true;
        saveState();
        refreshDashboard();

        const modal = document.getElementById('debt-modal');
        if (modal) modal.style.display = 'none';
        ['debt-lender', 'debt-outstanding', 'debt-sanctioned', 'debt-rate', 'debt-emi', 'debt-months'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        UI.toast('success', 'Loan Added', `${type} (${lender}) saved.`);
    });

    const debtsTable = document.getElementById('debts-tbody');
    if (debtsTable) {
        debtsTable.addEventListener('change', (e) => {
            const id = parseInt(e.target.dataset.id, 10);
            const item = (state.debts || []).find(d => d.id === id);
            if (!item) return;

            if (e.target.classList.contains('debts-holder-input')) {
                item.holder = e.target.value.trim();
                state.isDirtySinceExport = true;
                saveState();
                refreshDashboard();
                UI.toast('info', 'Holder Updated', `Loan tagged to "${item.holder || 'Unassigned'}".`);
            } else if (e.target.classList.contains('debts-outstanding-input')) {
                item.outstanding = Math.max(0, parseFloat(e.target.value) || 0);
                state.isDirtySinceExport = true;
                saveState();
                refreshDashboard();
                UI.toast('info', 'Balance Updated', `Outstanding principal updated to ${UI.fmt(item.outstanding)}.`);
            }
        });

        debtsTable.addEventListener('click', (e) => {
            const delBtn = e.target.closest('.btn-delete-debt');
            if (delBtn) {
                const id = parseInt(delBtn.dataset.id, 10);
                if (confirm('Are you sure you want to delete this loan?')) {
                    state.debts = (state.debts || []).filter(d => d.id !== id);
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Loan Removed', 'Loan entry deleted.');
                }
            }
        });
    }

    // Debt Simulator Controls (loan selector, extra EMIs/yr, annual EMI hike, manual month prepayments)
    const getActiveSimLoan = () => {
        const selId = document.getElementById('debt-sim-select')?.value || state.selectedDebtSimId;
        return (state.debts || []).find(d => String(d.id) === String(selId)) || (state.debts || [])[0];
    };
    const debtSimSelect = document.getElementById('debt-sim-select');
    if (debtSimSelect) {
        debtSimSelect.addEventListener('change', (e) => {
            state.selectedDebtSimId = e.target.value;
            UI.renderDebtsDashboard(state.debts, state.activePerson || '');
        });
    }
    const debtExtraEmiEl = document.getElementById('debt-sim-extra-emi');
    if (debtExtraEmiEl) {
        debtExtraEmiEl.addEventListener('change', (e) => {
            const loan = getActiveSimLoan();
            if (!loan) return;
            loan.extraEmisPerYear = Math.max(0, parseFloat(e.target.value) || 0);
            state.isDirtySinceExport = true;
            saveState();
            UI.renderDebtsDashboard(state.debts, state.activePerson || '');
        });
    }
    const debtHikeEl = document.getElementById('debt-sim-hike');
    if (debtHikeEl) {
        debtHikeEl.addEventListener('change', (e) => {
            const loan = getActiveSimLoan();
            if (!loan) return;
            loan.annualEmiHikePct = Math.max(0, parseFloat(e.target.value) || 0);
            state.isDirtySinceExport = true;
            saveState();
            UI.renderDebtsDashboard(state.debts, state.activePerson || '');
        });
    }
    const debtSchedBody = document.getElementById('debt-schedule-tbody');
    if (debtSchedBody) {
        debtSchedBody.addEventListener('change', (e) => {
            if (!e.target.classList.contains('debt-manual-prepay-input')) return;
            const loanId = parseInt(e.target.dataset.loanId, 10);
            const month = parseInt(e.target.dataset.month, 10);
            const loan = (state.debts || []).find(d => d.id === loanId);
            if (!loan || !month) return;
            if (!loan.manualPrepayments) loan.manualPrepayments = {};
            const amt = Math.max(0, parseFloat(e.target.value) || 0);
            if (amt > 0) loan.manualPrepayments[month] = amt;
            else delete loan.manualPrepayments[month];
            state.isDirtySinceExport = true;
            saveState();
            UI.renderDebtsDashboard(state.debts, state.activePerson || '');
        });
    }

    // Property Cost & Payment Tracker Controls
    const propSection = document.getElementById('debt-property-section');
    if (propSection) {
        const getActivePropLoan = () => {
            const debts = state.debts || [];
            if (debts.length > 0) {
                const selId = state.selectedDebtSimId || document.getElementById('debt-prop-select')?.value;
                return debts.find(d => String(d.id) === String(selId)) || debts[0];
            }
            if (!state.standaloneProperty) {
                state.standaloneProperty = { id: 'standalone', propertyCosts: {}, payments: [] };
            }
            return state.standaloneProperty;
        };

        propSection.addEventListener('change', (e) => {
            if (e.target.id === 'debt-prop-select') {
                state.selectedDebtSimId = e.target.value;
                UI.renderDebtsDashboard(state.debts, state.activePerson || '');
                return;
            }
            if (e.target.classList.contains('debt-cost-input')) {
                const loan = getActivePropLoan();
                if (!loan) return;
                const field = e.target.getAttribute('data-field');
                if (!field) return;
                if (!loan.propertyCosts) loan.propertyCosts = {};
                loan.propertyCosts[field] = Math.max(0, parseFloat(e.target.value) || 0);
                state.isDirtySinceExport = true;
                saveState();
                UI.renderDebtsDashboard(state.debts, state.activePerson || '');
            }
        });

        const addPayBtn = document.getElementById('btn-add-debt-payment');
        if (addPayBtn) {
            addPayBtn.addEventListener('click', () => {
                const loan = getActivePropLoan();
                if (!loan) return;
                const dateEl = document.getElementById('debt-pay-date');
                const catEl = document.getElementById('debt-pay-category');
                const srcEl = document.getElementById('debt-pay-source');
                const amtEl = document.getElementById('debt-pay-amount');
                const notesEl = document.getElementById('debt-pay-notes');

                const amount = parseFloat(amtEl?.value) || 0;
                if (amount <= 0) {
                    UI.toast('warning', 'Invalid Amount', 'Please enter a payment amount greater than zero.');
                    return;
                }
                const date = dateEl?.value || new Date().toISOString().slice(0, 10);
                const category = catEl?.value || 'agreementValue';
                const source = srcEl?.value || 'Own Funds';
                const notes = (notesEl?.value || '').trim();

                if (!Array.isArray(loan.payments)) loan.payments = [];
                loan.payments.push({
                    id: Date.now(),
                    date,
                    category,
                    source,
                    amount,
                    notes
                });

                if (amtEl) amtEl.value = '';
                if (notesEl) notesEl.value = '';
                state.isDirtySinceExport = true;
                saveState();
                UI.renderDebtsDashboard(state.debts, state.activePerson || '');
                UI.toast('success', 'Payment Logged', `Recorded ₹${amount.toLocaleString('en-IN')} payment.`);
            });
        }

        const payTbody = document.getElementById('debt-payments-tbody');
        if (payTbody) {
            payTbody.addEventListener('click', (e) => {
                const delBtn = e.target.closest('.btn-delete-debt-payment');
                if (!delBtn) return;
                const loanId = delBtn.getAttribute('data-loan-id');
                const payId = delBtn.getAttribute('data-pay-id');
                const loan = (loanId === 'standalone')
                    ? state.standaloneProperty
                    : (state.debts || []).find(d => String(d.id) === String(loanId));
                if (!loan || !Array.isArray(loan.payments)) return;
                loan.payments = loan.payments.filter(p => String(p.id) !== String(payId));
                state.isDirtySinceExport = true;
                saveState();
                UI.renderDebtsDashboard(state.debts, state.activePerson || '');
                UI.toast('info', 'Payment Deleted', 'Removed payment entry.');
            });
        }
    }

    // Advance Tax FY selector & per-person input delegation
    const taxFySelect = document.getElementById('tax-fy-select');
    if (taxFySelect) {
        taxFySelect.addEventListener('change', (e) => {
            state.selectedTaxFY = parseInt(e.target.value, 10) || global.AdvanceTax?.getCurrentFYStartYear();
            saveState();
            UI.renderTaxDashboard(state, state.activePerson || '');
        });
    }

    const getPersonTaxProfile = (person) => {
        const fy = String(state.selectedTaxFY || global.AdvanceTax?.getCurrentFYStartYear() || 2026);
        if (!state.taxProfiles) state.taxProfiles = {};
        if (!state.taxProfiles[fy]) state.taxProfiles[fy] = {};
        if (!state.taxProfiles[fy][person]) state.taxProfiles[fy][person] = {};
        return state.taxProfiles[fy][person];
    };

    const taxPersonsContainerEl = document.getElementById('tax-persons-container');
    if (taxPersonsContainerEl) {
        taxPersonsContainerEl.addEventListener('click', (e) => {
            const card = e.target.closest('.tax-person-switch-card');
            if (card) {
                const person = card.getAttribute('data-person');
                if (person) {
                    state.selectedTaxPerson = person;
                    UI.renderTaxDashboard(state, state.activePerson || '');
                }
            }
        });
    }

    const taxUniversalInput = document.getElementById('tax-universal-file-input');
    if (taxUniversalInput) {
        taxUniversalInput.addEventListener('change', async (e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            if (files.length === 0 || !global.TaxParsers) return;

            const allNames = UI.getAllPersonNames ? UI.getAllPersonNames(state) : [];
            const targetPerson = state.activePerson || state.selectedTaxPerson || allNames[0] || '';
            if (!targetPerson) {
                UI.toast('warning', 'No Person Selected', 'Tag a holder name on any uploaded statement first, or select a person tab.');
                return;
            }

            const prof = getPersonTaxProfile(targetPerson);
            const fyMonths = global.AdvanceTax?.FY_MONTHS || ['Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec','Jan','Feb','Mar'];
            let loadedCount = 0;

            UI.showLoading('Processing Tax Docs…', `0 / ${files.length}`, 10);
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                const fname = file.name.toLowerCase();
                UI.setLoading('Processing Tax Docs…', file.name, Math.round(((i + 1) / files.length) * 90));

                try {
                    if (fname.endsWith('.pdf')) {
                        const looksLikeForecast = fname.includes('forecast') || fname.includes('tax_projection') || fname.includes('form16');
                        if (looksLikeForecast) {
                            const parsed = await parsePDFWithRetry(global.TaxParsers.parseTaxForecastFile, file);
                            if (parsed) {
                                prof.salarySource = 'forecast';
                                prof.forecastFilename = parsed.filename;
                                if (parsed.salaryIncome > 0) prof.salaryIncome = parsed.salaryIncome;
                                if (parsed.tdsDeducted > 0) prof.tdsDeducted = parsed.tdsDeducted;
                                if (parsed.deductionNPS > 0) prof.deductionNPS = parsed.deductionNPS;
                                if (parsed.deduction80C > 0) prof.deduction80C = parsed.deduction80C;
                                if (parsed.deduction80D > 0) prof.deduction80D = parsed.deduction80D;
                                loadedCount++;
                            }
                        } else {
                            const slip = await parsePDFWithRetry(global.TaxParsers.parseSalarySlipPDF, file);
                            if (slip && (slip.gross > 0 || slip.tds > 0)) {
                                prof.salarySource = 'slips';
                                if (!prof.monthlySlips) prof.monthlySlips = {};
                                const mKey = slip.monthKey || fyMonths.find(m => !prof.monthlySlips[m] || (!prof.monthlySlips[m].gross && !prof.monthlySlips[m].tds)) || fyMonths[0];
                                prof.monthlySlips[mKey] = { gross: slip.gross, tds: slip.tds };
                                if (slip.nps > 0) prof.deductionNPS = (parseFloat(prof.deductionNPS) || 0) + slip.nps;
                                loadedCount++;
                            } else {
                                const parsed = await parsePDFWithRetry(global.TaxParsers.parseTaxForecastFile, file);
                                if (parsed && (parsed.salaryIncome > 0 || parsed.tdsDeducted > 0)) {
                                    prof.salarySource = 'forecast';
                                    prof.forecastFilename = parsed.filename;
                                    if (parsed.salaryIncome > 0) prof.salaryIncome = parsed.salaryIncome;
                                    if (parsed.tdsDeducted > 0) prof.tdsDeducted = parsed.tdsDeducted;
                                    if (parsed.deductionNPS > 0) prof.deductionNPS = parsed.deductionNPS;
                                    if (parsed.deduction80C > 0) prof.deduction80C = parsed.deduction80C;
                                    if (parsed.deduction80D > 0) prof.deduction80D = parsed.deduction80D;
                                    loadedCount++;
                                }
                            }
                        }
                    } else if (fname.endsWith('.xlsx') || fname.endsWith('.xls') || fname.endsWith('.csv')) {
                        if (fname.includes('dhan') || fname.includes('fno')) {
                            const parsed = await global.TaxParsers.parseDhanPnL(file);
                            prof.fnoPnL = parsed.fnoPnL;
                            if (parsed.stockSTCG !== 0) prof.stockSTCG = parsed.stockSTCG;
                            if (parsed.stockLTCG !== 0) prof.stockLTCG = parsed.stockLTCG;
                            if (parsed.stockDividends > 0) prof.stockDividends = parsed.stockDividends;
                            prof.dhanPnlFilename = parsed.filename;
                            loadedCount++;
                        } else if (fname.includes('forecast')) {
                            const parsed = await global.TaxParsers.parseTaxForecastFile(file);
                            prof.salarySource = 'forecast';
                            prof.forecastFilename = parsed.filename;
                            if (parsed.salaryIncome > 0) prof.salaryIncome = parsed.salaryIncome;
                            if (parsed.tdsDeducted > 0) prof.tdsDeducted = parsed.tdsDeducted;
                            if (parsed.deductionNPS > 0) prof.deductionNPS = parsed.deductionNPS;
                            if (parsed.deduction80C > 0) prof.deduction80C = parsed.deduction80C;
                            if (parsed.deduction80D > 0) prof.deduction80D = parsed.deduction80D;
                            loadedCount++;
                        } else {
                            const z = await global.TaxParsers.parseZerodhaTaxPnL(file);
                            if (z.stockSTCG !== 0 || z.stockLTCG !== 0 || z.stockDividends > 0 || z.fnoPnL !== 0) {
                                prof.stockSTCG = z.stockSTCG;
                                prof.stockLTCG = z.stockLTCG;
                                if (z.stockDividends > 0) prof.stockDividends = z.stockDividends;
                                if (z.fnoPnL !== 0) prof.fnoPnL = z.fnoPnL;
                                prof.taxPnlFilename = z.filename;
                                loadedCount++;
                            } else {
                                const d = await global.TaxParsers.parseDhanPnL(file);
                                prof.fnoPnL = d.fnoPnL;
                                if (d.stockSTCG !== 0) prof.stockSTCG = d.stockSTCG;
                                if (d.stockLTCG !== 0) prof.stockLTCG = d.stockLTCG;
                                if (d.stockDividends > 0) prof.stockDividends = d.stockDividends;
                                prof.dhanPnlFilename = d.filename;
                                loadedCount++;
                            }
                        }
                    }
                } catch (err) {
                    console.error('Universal tax upload error:', file.name, err);
                    UI.toast('error', 'Parse Error', `Could not read ${file.name}.`);
                }
            }

            UI.hideLoading();
            if (loadedCount > 0) {
                state.isDirtySinceExport = true;
                saveState();
                UI.updateBackupReminder(true);
                UI.renderTaxDashboard(state, state.activePerson || '');
                UI.toast('success', 'Tax Docs Loaded', `Processed ${loadedCount} file(s) for ${targetPerson}.`);
            }
        });
    }

    // ── Expenses & Monthly Spendings Events ───────────────────────────────────
    const ensureExpensesState = () => {
      if (!state.expenses || typeof state.expenses !== 'object') {
        state.expenses = { transactions: [], customRules: [], customCategories: [], documents: [], accountsConfig: [] };
      }
      if (!Array.isArray(state.expenses.transactions)) state.expenses.transactions = [];
      if (!Array.isArray(state.expenses.customRules)) state.expenses.customRules = [];
      if (!Array.isArray(state.expenses.customCategories)) state.expenses.customCategories = [];
      if (!Array.isArray(state.expenses.documents)) state.expenses.documents = [];
      if (!Array.isArray(state.expenses.accountsConfig)) state.expenses.accountsConfig = [];
      return state.expenses;
    };

    const reRenderExpenses = () => {
      saveState();
      UI.updateBackupReminder(state.isDirtySinceExport);
      UI.renderExpensesDashboard(state, state.activePerson);
    };

    setClick('btn-exp-upload', () => {
      const panel = document.getElementById('exp-upload-panel');
      if (panel) {
        const isHidden = panel.style.display === 'none';
        panel.style.display = isHidden ? 'block' : 'none';
        const holderInput = document.getElementById('exp-upload-holder');
        if (isHidden && holderInput && !holderInput.value && state.activePerson) {
          holderInput.value = state.activePerson;
        }
      }
    });
    setClick('btn-exp-upload-close', () => {
      const panel = document.getElementById('exp-upload-panel');
      if (panel) panel.style.display = 'none';
    });

    setClick('btn-exp-add-cash', () => {
      const panel = document.getElementById('exp-cash-panel');
      if (panel) {
        const isHidden = panel.style.display === 'none';
        panel.style.display = isHidden ? 'block' : 'none';
        if (isHidden) {
          const dateEl = document.getElementById('exp-cash-date');
          if (dateEl && !dateEl.value) dateEl.value = new Date().toISOString().slice(0, 10);
          const holderEl = document.getElementById('exp-cash-holder');
          if (holderEl && !holderEl.value && state.activePerson) holderEl.value = state.activePerson;
        }
      }
    });
    setClick('btn-exp-cash-close', () => {
      const panel = document.getElementById('exp-cash-panel');
      if (panel) panel.style.display = 'none';
    });
    setClick('btn-exp-cash-save', () => {
      const dateISO = document.getElementById('exp-cash-date')?.value || new Date().toISOString().slice(0, 10);
      const holder = (document.getElementById('exp-cash-holder')?.value || '').trim() || state.activePerson || '';
      const narration = (document.getElementById('exp-cash-desc')?.value || '').trim();
      const amount = parseFloat(document.getElementById('exp-cash-amount')?.value || '0');
      const category = document.getElementById('exp-cash-category')?.value || 'Misc';

      if (!narration) {
        UI.toast('warning', 'Description Required', 'Enter what you spent cash on.');
        return;
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        UI.toast('warning', 'Invalid Amount', 'Enter a positive cash amount.');
        return;
      }

      const exp = ensureExpensesState();
      const tx = {
        id: `cash_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date: dateISO,
        month: dateISO.slice(0, 7),
        narration,
        amount: Math.round(amount * 100) / 100,
        type: 'debit',
        account: 'Cash',
        holder,
        isCreditCard: false,
        sourceFile: 'Manual Cash Entries',
        category
      };
      exp.transactions.push(tx);
      document.getElementById('exp-cash-desc').value = '';
      document.getElementById('exp-cash-amount').value = '';
      state.isDirtySinceExport = true;
      reRenderExpenses();
      UI.renderPersonTabs(UI.getAllPersonNames(state), state.activePerson, (p) => {
        state.activePerson = p;
        refreshDashboard();
      });
      UI.toast('success', 'Cash Expense Added', `${narration} (${UI.fmt(tx.amount)}) saved under ${category}.`);
    });

    const importExpenseFiles = async (files, account, holder) => {
      if (!files || files.length === 0 || !global.ExpenseParser || !global.ExpenseEngine) return;
      const exp = ensureExpensesState();
      const personNames = UI.getAllPersonNames(state);
      const existingIds = new Set(exp.transactions.map(t => t.id));

      let added = 0;
      let skipped = 0;
      let ocrUsed = false;
      let failedFiles = [];

      UI.showLoading('Parsing statement(s)...');
      for (const file of files) {
        try {
          const fname = file.name.toLowerCase();
          let parsed = [];
          if (fname.endsWith('.csv')) {
            const text = await file.text();
            parsed = global.ExpenseParser.parseCSVText(text, { account, holder });
          } else if (fname.endsWith('.pdf')) {
            let res = null;
            let pw = '';
            for (let attempt = 0; attempt < 4; attempt++) {
              try {
                res = await global.ExpenseParser.parsePDFFile(file, { account, holder }, pw);
                closePasswordModal();
                break;
              } catch (pdfErr) {
                const isPwErr = pdfErr && (pdfErr.name === 'PasswordException' || /password/i.test(pdfErr.message || ''));
                if (!isPwErr) throw pdfErr;
                UI.hideLoading();
                pw = await promptPassword(file.name, attempt > 0);
                if (pw === null) break;
                UI.showLoading('Unlocking & parsing PDF...');
              }
            }
            if (res && (res.isImageOnly || res.transactions.length === 0) && global.ExpenseParser.parsePDFFileWithOCR) {
              UI.showLoading(`Running client-side OCR for ${file.name}...`);
              res = await global.ExpenseParser.parsePDFFileWithOCR(
                file,
                { account, holder },
                pw,
                (msg) => UI.showLoading(msg)
              );
              ocrUsed = true;
            }
            if (res && res.isImageOnly) {
              failedFiles.push(file.name);
              continue;
            }
            parsed = res ? res.transactions : [];
          } else {
            const buf = await file.arrayBuffer();
            parsed = global.ExpenseParser.parseWorkbookBuffer(buf, { account, holder });
          }

          let fileAdded = 0;
          for (const tx of parsed) {
            if (existingIds.has(tx.id)) {
              skipped++;
              continue;
            }
            tx.sourceFile = file.name;
            tx.category = global.ExpenseEngine.categorizeTransaction(tx, exp.customRules, personNames);
            exp.transactions.push(tx);
            existingIds.add(tx.id);
            added++;
            fileAdded++;
          }
          if (fileAdded > 0 && !exp.documents.some(d => d.filename === file.name && d.account === account && d.holder === holder)) {
            exp.documents.push({ filename: file.name, account, holder, uploadedAt: new Date().toISOString() });
          }
        } catch (err) {
          console.error('Expense parse error:', file.name, err);
          UI.toast('error', 'Parse Failed', `Could not parse ${file.name}.`);
        }
      }
      UI.hideLoading();

      if (failedFiles.length > 0) {
        UI.toast('warning', 'OCR Could Not Read PDF', `${failedFiles.join(', ')} returned no readable text.`);
      }

      if (added > 0) {
        state.isDirtySinceExport = true;
        reRenderExpenses();
        UI.renderPersonTabs(UI.getAllPersonNames(state), state.activePerson, (p) => {
          state.activePerson = p;
          refreshDashboard();
        });
        const ocrNote = ocrUsed ? ' (via client-side OCR — please verify totals)' : '';
        UI.toast('success', 'Statement Imported', `Added ${added} transaction(s) for ${account}${skipped ? ` (${skipped} duplicates skipped)` : ''}${ocrNote}.`);
      } else if (skipped > 0) {
        UI.toast('info', 'No New Transactions', `All ${skipped} transaction(s) were already imported.`);
      } else if (failedFiles.length === 0) {
        UI.toast('warning', 'No Transactions Found', 'Check that the statement has Date, Narration/Particulars, and Amount/Debit/Credit columns.');
      }
    };

    const expFileInput = document.getElementById('exp-file-input');
    if (expFileInput) {
      expFileInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        const account = document.getElementById('exp-upload-account')?.value || 'Bank / Card';
        const holder = (document.getElementById('exp-upload-holder')?.value || '').trim() || state.activePerson || '';
        await importExpenseFiles(files, account, holder);
      });
    }

    let _pendingQuickUpload = null;
    const expQuickInput = document.getElementById('exp-quick-file-input');
    if (expQuickInput) {
      expQuickInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        if (!_pendingQuickUpload) return;
        const { account, holder } = _pendingQuickUpload;
        _pendingQuickUpload = null;
        await importExpenseFiles(files, account, holder);
      });
    }

    setClick('btn-exp-add-acc', () => {
      const accName = prompt('Enter Bank or Credit Card name (e.g. "Axis CC", "Kotak Bank"):');
      if (!accName || !accName.trim()) return;
      const holder = prompt(`Who does "${accName.trim()}" belong to?`, state.activePerson || 'Sandeep Raulo') || '';
      const kind = /cc|card|amex|scapia/i.test(accName) ? 'Card' : 'Bank';
      const exp = ensureExpensesState();
      exp.accountsConfig.push({ account: accName.trim(), holder: holder.trim(), kind });
      state.isDirtySinceExport = true;
      reRenderExpenses();
      UI.toast('success', 'Account Added', `Added "${accName.trim()}" to Monthly Statement Checklist.`);
    });

    ['exp-month-filter', 'exp-account-filter', 'exp-cat-filter', 'exp-type-filter'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', () => UI.renderExpensesDashboard(state, state.activePerson));
    });
    const expSearch = document.getElementById('exp-search-input');
    if (expSearch) expSearch.addEventListener('input', () => UI.renderExpensesDashboard(state, state.activePerson));

    setClick('exp-kpi-uncat-card', () => {
      const catEl = document.getElementById('exp-cat-filter');
      if (catEl) {
        catEl.value = 'Uncategorized';
        UI.renderExpensesDashboard(state, state.activePerson);
      }
    });

    setClick('btn-exp-needs-review', () => {
      const catEl = document.getElementById('exp-cat-filter');
      if (catEl) {
        catEl.value = (catEl.value === 'Uncategorized') ? 'ALL' : 'Uncategorized';
        UI.renderExpensesDashboard(state, state.activePerson);
      }
    });

    setClick('btn-exp-add-cat', () => {
      const name = prompt('Enter new Expense Category name (e.g. "Pet Care", "Gifts"):');
      if (!name || !name.trim()) return;
      const exp = ensureExpensesState();
      const clean = name.trim();
      if (!exp.customCategories.includes(clean)) {
        exp.customCategories.push(clean);
        state.isDirtySinceExport = true;
        reRenderExpenses();
        UI.toast('success', 'Category Added', `"${clean}" is now available.`);
      }
    });

    setClick('btn-exp-add-rule', () => {
      const kw = (document.getElementById('exp-rule-keyword')?.value || '').trim().toLowerCase();
      const cat = document.getElementById('exp-rule-category')?.value || 'Misc';
      if (!kw) {
        UI.toast('warning', 'Keyword Required', 'Enter a merchant or narration keyword.');
        return;
      }
      const exp = ensureExpensesState();
      const existing = exp.customRules.find(r => r.keyword === kw);
      if (existing) existing.category = cat;
      else exp.customRules.unshift({ keyword: kw, category: cat });

      // Apply rule to any currently Uncategorized matching transactions
      let updated = 0;
      exp.transactions.forEach(tx => {
        if ((tx.category === 'Uncategorized' || !tx.category) && (tx.narration || '').toLowerCase().includes(kw)) {
          tx.category = cat;
          updated++;
        }
      });
      document.getElementById('exp-rule-keyword').value = '';
      state.isDirtySinceExport = true;
      reRenderExpenses();
      UI.toast('success', 'Rule Saved', `"${kw}" → ${cat}${updated ? ` (updated ${updated} matching row(s))` : ''}.`);
    });

    setClick('btn-exp-clear-filtered', () => {
      const exp = ensureExpensesState();
      const month = document.getElementById('exp-month-filter')?.value || 'ALL';
      const acc = document.getElementById('exp-account-filter')?.value || 'ALL';
      const cat = document.getElementById('exp-cat-filter')?.value || 'ALL';
      const type = document.getElementById('exp-type-filter')?.value || 'ALL';
      const q = (document.getElementById('exp-search-input')?.value || '').trim().toLowerCase();

      const matches = (tx) => {
        if (state.activePerson && (tx.holder || '') !== state.activePerson) return false;
        if (month !== 'ALL' && tx.month !== month) return false;
        if (acc !== 'ALL' && tx.account !== acc) return false;
        if (cat !== 'ALL' && (tx.category || 'Uncategorized') !== cat) return false;
        if (type !== 'ALL' && tx.type !== type) return false;
        if (q && !`${tx.narration} ${tx.account} ${tx.holder} ${tx.category}`.toLowerCase().includes(q)) return false;
        return true;
      };
      const count = exp.transactions.filter(matches).length;
      if (count === 0) return;
      if (!confirm(`Delete ${count} filtered transaction(s)?`)) return;
      exp.transactions = exp.transactions.filter(tx => !matches(tx));
      state.isDirtySinceExport = true;
      reRenderExpenses();
      UI.toast('info', 'Transactions Removed', `Deleted ${count} transaction(s).`);
    });

    const expScreen = document.getElementById('screen-expenses');
    if (expScreen) {
      expScreen.addEventListener('change', (e) => {
        const exp = ensureExpensesState();
        if (e.target.classList.contains('exp-row-cat')) {
          const tx = exp.transactions.find(t => t.id === e.target.dataset.txId);
          if (tx) {
            tx.category = e.target.value;
            state.isDirtySinceExport = true;
            reRenderExpenses();
          }
        } else if (e.target.classList.contains('exp-holder-input')) {
          const tx = exp.transactions.find(t => t.id === e.target.dataset.txId);
          if (tx) {
            tx.holder = e.target.value.trim();
            state.isDirtySinceExport = true;
            reRenderExpenses();
          }
        } else if (e.target.classList.contains('exp-cfg-holder')) {
          const idx = parseInt(e.target.dataset.accIdx, 10);
          if (!isNaN(idx) && exp.accountsConfig[idx]) {
            exp.accountsConfig[idx].holder = e.target.value.trim();
            state.isDirtySinceExport = true;
            reRenderExpenses();
          }
        }
      });

      expScreen.addEventListener('click', (e) => {
        const exp = ensureExpensesState();
        const monthTab = e.target.closest('.exp-month-tab');
        if (monthTab) {
          const monthEl = document.getElementById('exp-month-filter');
          if (monthEl) monthEl.value = monthTab.dataset.month || 'ALL';
          UI.renderExpensesDashboard(state, state.activePerson);
          return;
        }
        const monthGrpRow = e.target.closest('.exp-month-group-row');
        if (monthGrpRow && UI.toggleExpenseMonth) {
          UI.toggleExpenseMonth(monthGrpRow.dataset.month);
          UI.renderExpensesDashboard(state, state.activePerson);
          return;
        }
        const cfgUploadBtn = e.target.closest('.exp-cfg-upload-btn');
        if (cfgUploadBtn && expQuickInput) {
          const idx = parseInt(cfgUploadBtn.dataset.accIdx, 10);
          const cfg = exp.accountsConfig[idx];
          if (cfg) {
            _pendingQuickUpload = { account: cfg.account, holder: cfg.holder || state.activePerson || '' };
            expQuickInput.click();
          }
          return;
        }
        const barItem = e.target.closest('.exp-cat-bar-item');
        if (barItem) {
          const catEl = document.getElementById('exp-cat-filter');
          if (catEl) {
            catEl.value = barItem.dataset.cat;
            UI.renderExpensesDashboard(state, state.activePerson);
          }
          return;
        }
        const merchChip = e.target.closest('.exp-merchant-chip');
        if (merchChip) {
          const sEl = document.getElementById('exp-search-input');
          if (sEl) {
            sEl.value = (sEl.value.toUpperCase() === merchChip.dataset.merchant) ? '' : (merchChip.dataset.merchant || '');
            UI.renderExpensesDashboard(state, state.activePerson);
          }
          return;
        }
        const delDocBtn = e.target.closest('.exp-doc-del-btn');
        if (delDocBtn) {
          const docKey = delDocBtn.dataset.docKey;
          const count = delDocBtn.dataset.docCount || '0';
          if (!confirm(`Warning: Delete "${docKey}" and all ${count} transaction(s) linked to it?\n\nThis will also remove them from your exported JSON backup.`)) {
            return;
          }
          exp.transactions = exp.transactions.filter(tx => {
            if (state.activePerson && (tx.holder || '') !== state.activePerson) return true;
            const k = tx.sourceFile || `${tx.account || 'Bank / Card'} (Earlier Upload)`;
            return k !== docKey;
          });
          exp.documents = (exp.documents || []).filter(d => d.filename !== docKey);
          state.isDirtySinceExport = true;
          reRenderExpenses();
          UI.toast('info', 'Statement Deleted', `Removed "${docKey}" and its transactions.`);
          return;
        }
        const delBtn = e.target.closest('.exp-del-btn');
        if (delBtn) {
          const id = delBtn.dataset.txId;
          exp.transactions = exp.transactions.filter(t => t.id !== id);
          state.isDirtySinceExport = true;
          reRenderExpenses();
          return;
        }
        const ruleBtn = e.target.closest('.exp-save-rule-btn');
        if (ruleBtn) {
          const tx = exp.transactions.find(t => t.id === ruleBtn.dataset.txId);
          if (!tx) return;
          const suggested = global.ExpenseEngine.suggestKeyword(tx.narration);
          const kw = prompt(`Save auto-categorization rule for "${tx.category || 'Misc'}".\nKeyword to match in narration:`, suggested);
          if (!kw || !kw.trim()) return;
          const cleanKw = kw.trim().toLowerCase();
          const cat = tx.category || 'Misc';
          const existing = exp.customRules.find(r => r.keyword === cleanKw);
          if (existing) existing.category = cat;
          else exp.customRules.unshift({ keyword: cleanKw, category: cat });
          let updated = 0;
          exp.transactions.forEach(t => {
            if ((t.category === 'Uncategorized' || !t.category) && (t.narration || '').toLowerCase().includes(cleanKw)) {
              t.category = cat;
              updated++;
            }
          });
          state.isDirtySinceExport = true;
          reRenderExpenses();
          UI.toast('success', 'Rule Saved', `"${cleanKw}" → ${cat}${updated ? ` (${updated} more row(s) updated)` : ''}.`);
          return;
        }
        const delRuleBtn = e.target.closest('.exp-del-rule-btn');
        if (delRuleBtn) {
          const idx = parseInt(delRuleBtn.dataset.ruleIdx, 10);
          if (!isNaN(idx)) {
            exp.customRules.splice(idx, 1);
            state.isDirtySinceExport = true;
            reRenderExpenses();
          }
        }
      });
    }

    const parsePDFWithRetry = async (fn, file) => {
        let password = '';
        let attempt = 0;
        while (attempt < 4) {
            try {
                const res = await fn(file, password);
                closePasswordModal();
                return res;
            } catch (err) {
                const msg = err?.message || String(err);
                if (msg.includes('password') || msg.includes('Password') || err?.name === 'PasswordException') {
                    password = await promptPassword(file.name);
                    if (password === '__SKIP__') { closePasswordModal(); return null; }
                    if (attempt > 0) document.getElementById('pw-error').style.display = '';
                    attempt++;
                } else {
                    closePasswordModal();
                    throw err;
                }
            }
        }
        closePasswordModal();
        return null;
    };

    const taxContainer = document.getElementById('tax-persons-container');
    if (taxContainer) {
        taxContainer.addEventListener('click', (e) => {
            const modeBtn = e.target.closest('.tax-salary-mode-btn');
            if (modeBtn) {
                const { person, mode } = modeBtn.dataset;
                if (person && mode) {
                    const prof = getPersonTaxProfile(person);
                    prof.salarySource = mode;
                    state.isDirtySinceExport = true;
                    saveState();
                    UI.renderTaxDashboard(state, state.activePerson || '');
                }
                return;
            }
            const fcBtn = e.target.closest('.btn-upload-tax-forecast');
            if (fcBtn) {
                const card = fcBtn.closest('.tax-person-card');
                const inp = card?.querySelector('.tax-forecast-file');
                if (inp) inp.click();
                return;
            }
            const slipBtn = e.target.closest('.btn-upload-tax-slips');
            if (slipBtn) {
                const card = slipBtn.closest('.tax-person-card');
                const inp = card?.querySelector('.tax-slips-file');
                if (inp) inp.click();
                return;
            }
            const pnlBtn = e.target.closest('.btn-upload-tax-pnl');
            if (pnlBtn) {
                const card = pnlBtn.closest('.tax-person-card');
                const inp = card?.querySelector('.tax-pnl-file');
                if (inp) inp.click();
                return;
            }
            const dhanBtn = e.target.closest('.btn-upload-dhan-pnl');
            if (dhanBtn) {
                const card = dhanBtn.closest('.tax-person-card');
                const inp = card?.querySelector('.dhan-pnl-file');
                if (inp) inp.click();
            }
        });

        taxContainer.addEventListener('change', async (e) => {
            const target = e.target;

            // 1. Standard tax field inputs
            if (target.classList.contains('tax-field-input')) {
                const { person, field } = target.dataset;
                if (!person || !field) return;
                const prof = getPersonTaxProfile(person);
                prof[field] = (target.type === 'number') ? (parseFloat(target.value) || 0) : target.value;
                state.isDirtySinceExport = true;
                saveState();
                UI.updateBackupReminder(true);
                UI.renderTaxDashboard(state, state.activePerson || '');
                return;
            }

            // 2. Monthly slip manual inputs
            if (target.classList.contains('tax-slip-input')) {
                const { person, month, subfield } = target.dataset;
                if (!person || !month || !subfield) return;
                const prof = getPersonTaxProfile(person);
                if (!prof.monthlySlips) prof.monthlySlips = {};
                if (!prof.monthlySlips[month]) prof.monthlySlips[month] = { gross: 0, tds: 0 };
                prof.monthlySlips[month][subfield] = parseFloat(target.value) || 0;
                state.isDirtySinceExport = true;
                saveState();
                UI.updateBackupReminder(true);
                UI.renderTaxDashboard(state, state.activePerson || '');
                return;
            }

            // 3. Project remaining months checkbox
            if (target.classList.contains('tax-project-slips-cb')) {
                const person = target.dataset.person;
                if (!person) return;
                const prof = getPersonTaxProfile(person);
                prof.projectSlips = target.checked;
                state.isDirtySinceExport = true;
                saveState();
                UI.renderTaxDashboard(state, state.activePerson || '');
                return;
            }

            // 4. Organization Tax Forecast upload
            if (target.classList.contains('tax-forecast-file')) {
                const file = target.files?.[0];
                const person = target.dataset.person;
                target.value = '';
                if (!file || !person || !global.TaxParsers) return;
                try {
                    UI.showLoading('Reading Tax Forecast…', file.name, 40);
                    const parsed = await parsePDFWithRetry(global.TaxParsers.parseTaxForecastFile, file);
                    UI.hideLoading();
                    if (!parsed) return;
                    const prof = getPersonTaxProfile(person);
                    prof.salarySource = 'forecast';
                    prof.forecastFilename = parsed.filename;
                    if (parsed.salaryIncome > 0) prof.salaryIncome = parsed.salaryIncome;
                    if (parsed.tdsDeducted > 0) prof.tdsDeducted = parsed.tdsDeducted;
                    if (parsed.deductionNPS > 0) prof.deductionNPS = parsed.deductionNPS;
                    if (parsed.deduction80C > 0) prof.deduction80C = parsed.deduction80C;
                    if (parsed.deduction80D > 0) prof.deduction80D = parsed.deduction80D;
                    state.isDirtySinceExport = true;
                    saveState();
                    UI.updateBackupReminder(true);
                    UI.renderTaxDashboard(state, state.activePerson || '');
                    UI.toast('success', 'Forecast Loaded', `${file.name} applied for ${person}. Review extracted numbers.`);
                } catch (err) {
                    UI.hideLoading();
                    console.error(err);
                    UI.toast('error', 'Forecast Parse Error', `Could not read ${file.name}.`);
                }
                return;
            }

            // 5. Monthly Salary Slip PDF(s) upload
            if (target.classList.contains('tax-slips-file')) {
                const files = Array.from(target.files || []);
                const person = target.dataset.person;
                target.value = '';
                if (files.length === 0 || !person || !global.TaxParsers) return;
                const prof = getPersonTaxProfile(person);
                prof.salarySource = 'slips';
                if (!prof.monthlySlips) prof.monthlySlips = {};
                const fyMonths = global.AdvanceTax?.FY_MONTHS || ['Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec','Jan','Feb','Mar'];
                let loaded = 0;
                try {
                    UI.showLoading('Parsing Salary Slips…', `0 / ${files.length}`, 10);
                    for (let i = 0; i < files.length; i++) {
                        UI.setLoading('Parsing Salary Slips…', files[i].name, Math.round(((i + 1) / files.length) * 90));
                        const parsed = await parsePDFWithRetry(global.TaxParsers.parseSalarySlipPDF, files[i]);
                        if (!parsed) continue;
                        let mKey = parsed.monthKey;
                        if (!mKey) {
                            mKey = fyMonths.find(m => !prof.monthlySlips[m] || (!prof.monthlySlips[m].gross && !prof.monthlySlips[m].tds)) || fyMonths[0];
                        }
                        prof.monthlySlips[mKey] = { gross: parsed.gross, tds: parsed.tds };
                        if (parsed.nps > 0) prof.deductionNPS = (parseFloat(prof.deductionNPS) || 0) + parsed.nps;
                        loaded++;
                    }
                    UI.hideLoading();
                    state.isDirtySinceExport = true;
                    saveState();
                    UI.updateBackupReminder(true);
                    UI.renderTaxDashboard(state, state.activePerson || '');
                    UI.toast('success', 'Salary Slips Loaded', `${loaded} slip(s) added for ${person}.`);
                } catch (err) {
                    UI.hideLoading();
                    console.error(err);
                    UI.toast('error', 'Payslip Parse Error', 'Could not read one or more salary slip PDFs.');
                }
                return;
            }

            // 6. Zerodha Tax P&L XLSX/CSV upload
            if (target.classList.contains('tax-pnl-file')) {
                const file = target.files?.[0];
                const person = target.dataset.person;
                target.value = '';
                if (!file || !person || !global.TaxParsers) return;
                try {
                    UI.showLoading('Parsing Zerodha Tax P&L…', file.name, 50);
                    const parsed = await global.TaxParsers.parseZerodhaTaxPnL(file);
                    UI.hideLoading();
                    const prof = getPersonTaxProfile(person);
                    prof.stockSTCG = parsed.stockSTCG;
                    prof.stockLTCG = parsed.stockLTCG;
                    if (parsed.stockDividends > 0) prof.stockDividends = parsed.stockDividends;
                    if (parsed.fnoPnL !== 0) prof.fnoPnL = parsed.fnoPnL;
                    prof.taxPnlFilename = parsed.filename;
                    state.isDirtySinceExport = true;
                    saveState();
                    UI.updateBackupReminder(true);
                    UI.renderTaxDashboard(state, state.activePerson || '');
                    UI.toast('success', 'Tax P&L Loaded', `STCG: ${UI.fmt(parsed.stockSTCG)} · LTCG: ${UI.fmt(parsed.stockLTCG)}`);
                } catch (err) {
                    UI.hideLoading();
                    console.error(err);
                    UI.toast('error', 'Tax P&L Error', `Could not read ${file.name}. Is it a Zerodha Tax P&L XLSX/CSV?`);
                }
                return;
            }

            // 7. Dhan F&O / Tax P&L XLSX/CSV upload
            if (target.classList.contains('dhan-pnl-file')) {
                const file = target.files?.[0];
                const person = target.dataset.person;
                target.value = '';
                if (!file || !person || !global.TaxParsers) return;
                try {
                    UI.showLoading('Parsing Dhan P&L…', file.name, 50);
                    const parsed = await global.TaxParsers.parseDhanPnL(file);
                    UI.hideLoading();
                    const prof = getPersonTaxProfile(person);
                    prof.fnoPnL = parsed.fnoPnL;
                    if (parsed.stockSTCG !== 0) prof.stockSTCG = parsed.stockSTCG;
                    if (parsed.stockLTCG !== 0) prof.stockLTCG = parsed.stockLTCG;
                    if (parsed.stockDividends > 0) prof.stockDividends = parsed.stockDividends;
                    prof.dhanPnlFilename = parsed.filename;
                    state.isDirtySinceExport = true;
                    saveState();
                    UI.updateBackupReminder(true);
                    UI.renderTaxDashboard(state, state.activePerson || '');
                    UI.toast('success', 'Dhan P&L Loaded', `F&O Net P&L: ${UI.fmt(parsed.fnoPnL)}`);
                } catch (err) {
                    UI.hideLoading();
                    console.error(err);
                    UI.toast('error', 'Dhan P&L Error', `Could not read ${file.name}. Is it a Dhan Tax / F&O P&L XLSX/CSV?`);
                }
            }
        });
    }

    // NPS holder change & delete delegation (uses event delegation on the container)
    const npsTiersContainer = document.getElementById('nps-tiers-container');
    if (npsTiersContainer) {
        npsTiersContainer.addEventListener('change', (e) => {
            if (e.target.classList.contains('nps-stmt-holder-input')) {
                const idx = parseInt(e.target.dataset.idx);
                const newHolder = e.target.value.trim();
                const port = state.npsPortfolios[idx];
                if (port) {
                    port.holder = newHolder;
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `NPS statement tagged to "${newHolder || 'All'}".`);
                }
            }
        });
        npsTiersContainer.addEventListener('click', (e) => {
            const delBtn = e.target.closest('.btn-delete-nps-portfolio');
            if (delBtn) {
                const idx = parseInt(delBtn.dataset.idx);
                if (confirm('Are you sure you want to remove this NPS portfolio?')) {
                    state.npsPortfolios.splice(idx, 1);
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Portfolio Removed', 'NPS statement removed.');
                }
            }
        });
    }

    const applyNSCBulkHolder = () => {
        const input = document.getElementById('nsc-bulk-holder');
        if (!input) return;
        const newHolder = input.value.trim();
        if (!state.nsc || state.nsc.length === 0) {
            UI.toast('warning', 'No Certificates', 'No NSC certificates to update.');
            return;
        }
        const activeP = state.activePerson || '';
        let count = 0;
        state.nsc.forEach(cert => {
            if (!activeP || (cert.holder || '') === activeP) {
                cert.holder = newHolder;
                count++;
            }
        });
        state.isDirtySinceExport = true;
        saveState();
        refreshDashboard();
        UI.toast('success', 'Holder Applied', `${count} NSC certificate(s) tagged to "${newHolder || 'Unassigned'}".`);
    };
    setClick('btn-nsc-bulk-holder', applyNSCBulkHolder);
    const nscBulkInput = document.getElementById('nsc-bulk-holder');
    if (nscBulkInput) {
        nscBulkInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); applyNSCBulkHolder(); }
        });
    }

    const nscTable = document.getElementById('nsc-tbody');
    if (nscTable) {
        nscTable.onchange = (e) => {
            if (e.target.classList.contains('nsc-holder-input')) {
                const id = parseInt(e.target.dataset.id);
                const newHolder = e.target.value.trim();
                const cert = state.nsc.find(n => n.id === id);
                if (cert) {
                    cert.holder = newHolder;
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `NSC certificate tagged to "${newHolder || 'All'}".`);
                }
            }

            if (e.target.classList.contains('nsc-goal-input')) {
                const id = parseInt(e.target.dataset.id);
                const newGoal = e.target.value.trim();
                const cert = state.nsc.find(n => n.id === id);
                if (cert) {
                    cert.goal = newGoal;
                    if (newGoal && !state.goalsMetadata[newGoal]) {
                        state.goalsMetadata[newGoal] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
                    }
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Goal Updated', `Certificate linked to "${newGoal || 'no goal'}".`);
                }
            }
        };
    }

    // Bank Savings Goal + Balance + Holder Delegation
    const handleSavingsGoalChange = (e) => {
        if (e.target.classList.contains('savings-holder-input')) {
            const id = parseFloat(e.target.dataset.id);
            const type = e.target.dataset.type; // accounts, fds, or rds
            const newHolder = e.target.value.trim();
            const entry = state.savings[type].find(n => n.id === id);
            if (entry) {
                entry.holder = newHolder;
                state.isDirtySinceExport = true;
                saveState();
                refreshDashboard();
                UI.toast('info', 'Holder Updated', `Savings entry tagged to "${newHolder || 'All'}".`);
            }
        }

        if (e.target.classList.contains('savings-goal-input')) {
            const id = parseFloat(e.target.dataset.id);
            const type = e.target.dataset.type; // accounts, fds, or rds
            const newGoal = e.target.value.trim();
            const entry = state.savings[type].find(n => n.id === id);
            if (entry) {
                entry.goal = newGoal;
                if (newGoal && !state.goalsMetadata[newGoal]) {
                    state.goalsMetadata[newGoal] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
                }
                saveState();
                refreshDashboard();
                UI.toast('info', 'Goal Updated', `Savings entry linked to "${newGoal || 'no goal'}".`);
            }
        }

        if (e.target.classList.contains('savings-balance-input')) {
            const id = parseFloat(e.target.dataset.id);
            const newBalance = parseFloat(e.target.value) || 0;
            const entry = state.savings.accounts.find(n => n.id === id);
            if (entry) {
                entry.balance = newBalance;
                state.isDirtySinceExport = true;
                saveState();
                // Re-render only the summary totals without blowing away the focused input
                const totalBank = state.savings.accounts.reduce((s, a) => s + (parseFloat(a.balance) || 0), 0);
                const el = document.getElementById('savings-total-bank');
                if (el) el.textContent = fmt(totalBank);
                const lsEl = document.getElementById('ls-val-savings');
                if (lsEl) {
                    const totalFD = (state.savings.fds || []).reduce((s, f) => s + (parseFloat(f.principal) || 0), 0);
                    const totalRD = (state.savings.rds || []).reduce((s, r) => s + (parseFloat(r.principal) || 0), 0);
                    lsEl.textContent = fmt(totalBank + totalFD + totalRD);
                }
            }
        }
    };

    ['savings-accounts-tbody', 'savings-fd-tbody', 'savings-rd-tbody'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.onchange = handleSavingsGoalChange;
    });

    const epfTable = document.getElementById('epf-tbody');
    if (epfTable) {
        epfTable.onchange = (e) => {
            if (e.target.classList.contains('epf-holder-input')) {
                const id = parseInt(e.target.dataset.id);
                const newHolder = e.target.value.trim();
                const acct = state.epf.find(n => n.id === id);
                if (acct) {
                    acct.holder = newHolder;
                    state.isDirtySinceExport = true;
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Holder Updated', `EPF account tagged to "${newHolder || 'All'}".`);
                }
            }

            if (e.target.classList.contains('epf-goal-input')) {
                const id = parseInt(e.target.dataset.id);
                const newGoal = e.target.value.trim();
                const acct = state.epf.find(n => n.id === id);
                if (acct) {
                    acct.goal = newGoal;
                    if (newGoal && !state.goalsMetadata[newGoal]) {
                        state.goalsMetadata[newGoal] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
                    }
                    saveState();
                    refreshDashboard();
                    UI.toast('info', 'Goal Updated', `EPF account linked to "${newGoal || 'no goal'}".`);
                }
            }
        };
    }

    // EPF Events
    setClick('btn-add-epf', () => {
        const modal = document.getElementById('epf-modal');
        if (modal) {
            // Clear inputs
            document.getElementById('epf-name').value = state.activePerson || '';
            document.getElementById('epf-employee').value = '';
            document.getElementById('epf-employer').value = '';
            document.getElementById('epf-monthly').value = '';
            document.getElementById('epf-goal-input').value = '';

            modal.style.display = 'flex';
            const dl = document.getElementById('epf-goals-list');
            if (dl) {
                const goalNames = Object.keys(state.goalsMetadata || {});
                dl.innerHTML = goalNames.map(n => `<option value="${n}">`).join('');
            }
        }
    });

    setClick('epf-cancel', () => {
        const modal = document.getElementById('epf-modal');
        if (modal) modal.style.display = 'none';
    });

    setClick('epf-submit', () => {
        const name = document.getElementById('epf-name').value.trim() || state.activePerson || 'EPF Account';
        const emp = parseFloat(document.getElementById('epf-employee').value) || 0;
        const mbr = parseFloat(document.getElementById('epf-employer').value) || 0;
        const pen = parseFloat(document.getElementById('epf-pension').value) || 0;
        const mth = parseFloat(document.getElementById('epf-monthly').value) || 0;
        const goal = document.getElementById('epf-goal-input').value.trim();

        if (emp < 0 || mbr < 0 || pen < 0) {
            UI.toast('error', 'Invalid Input', 'Balances cannot be negative.');
            return;
        }

        const newEntry = { 
            id: Date.now(), 
            name,
            holder: name, 
            employeeShare: emp, 
            employerShare: mbr, 
            pensionShare: pen,
            monthly: mth, 
            goal 
        };
        state.epf.push(newEntry);

        if (goal && !state.goalsMetadata[goal]) {
            state.goalsMetadata[goal] = { targetAmount: 0, yearsToGoal: 10, expectedReturn: 12, inflation: 7 };
        }

        saveState();
        refreshDashboard();
        
        document.getElementById('epf-modal').style.display = 'none';
        UI.toast('success', 'EPF Account Added', 'Details saved successfully.');
    });

    document.addEventListener('click', (e) => {
        const delBtn = e.target.closest('.btn-delete-epf');
        if (delBtn) {
            const id = parseInt(delBtn.dataset.id);
            if (confirm('Are you sure you want to delete this EPF account?')) {
                state.epf = state.epf.filter(n => n.id !== id);
                saveState();
                refreshDashboard();
                UI.toast('info', 'EPF Deleted', 'Account removed.');
            }
        }
    });

    // Password Modal
    setClick('pw-submit', () => {
      const pwEl = document.getElementById('pw-input');
      const pw = pwEl ? pwEl.value.trim() : '';
      if (_pwResolve) { _pwResolve(pw); closePasswordModal(); }
    });
    
    setClick('pw-skip', () => {
      if (_pwResolve) { _pwResolve('__SKIP__'); closePasswordModal(); }
    });

    // Transaction Panel
    setClick('txn-panel-close', () => UI.closeTransactionPanel());
    setClick('panel-overlay', () => UI.closeTransactionPanel());
    
    // Barclays
    const baInput = document.getElementById('barclays-file-input');
    setClick('btn-upload-barclays', () => { if (baInput) baInput.click(); });
    if (baInput) {
      baInput.onchange = (e) => { handleBarclaysFiles(e.target.files); e.target.value = ''; };
    }

    // EPF
    const epfInput = document.getElementById('epf-file-input');
    setClick('btn-upload-epf', () => { if (epfInput) epfInput.click(); });
    if (epfInput) {
      epfInput.onchange = (e) => { handleEPFFiles(e.target.files); e.target.value = ''; };
    }

    // Mutual Fund UI
    const onMFRowClick = (row) => UI.openTransactionPanel(row);
    UI.initMutualFundUI(state, onMFRowClick);
  }

  async function handleBarclaysFiles(files) {
    if (!files || files.length === 0) return;
    const file = files[0];
    UI.showLoading('Reading Statement', file.name, 20);

    const parseWithPW = async (pw = '') => {
        try {
            const result = await global.BarclaysParser.parseFile(file, pw);
            if (!result.grants || result.grants.length === 0) {
                UI.hideLoading();
                UI.toast('warning', 'No Grants Found', 'Parsed the file but could not identify any ESOP grants.');
                return;
            }

            // De-duplicate: Create a unique key for each grant and only add new ones
            const existingGrants = state.foreignEquities.barclays.grants || [];
            const existingKeys = new Set(existingGrants.map(g => `${new Date(g.date).toISOString()}_${g.qty}_${g.strike}`));
            
            const newGrants = result.grants.filter(g => {
                const key = `${new Date(g.date).toISOString()}_${g.qty}_${g.strike}`;
                if (existingKeys.has(key)) return false;
                existingKeys.add(key);
                return true;
            });

            if (result.marketPriceGBP > 0) state.foreignEquities.barclays.marketPriceGBP = result.marketPriceGBP;
            if (result.gbpInrRate > 0) state.foreignEquities.barclays.gbpInrRate = result.gbpInrRate;

            if (newGrants.length === 0 && result.grants.length > 0) {
                saveState();
                refreshDashboard();
                UI.hideLoading();
                UI.toast('info', 'Rates Updated', `Market price & FX refreshed from ${file.name}.`);
                return;
            }

            state.foreignEquities.barclays.grants = [...existingGrants, ...newGrants];
            saveState();
            UI.hideLoading();
            UI.toast('success', 'Import Complete', `Found ${result.grants.length} grants in ${file.name}`);
            refreshDashboard();
        } catch (e) {
            UI.hideLoading();
            if (e.name === 'PasswordException' || e.message?.includes('password')) {
                const pw = await openPasswordModal(file.name);
                if (pw === '__SKIP__') return;
                UI.showLoading('Retrying with Password...', file.name, 40);
                await parseWithPW(pw);
            } else {
                console.error(e);
                const type = file.name.split('.').pop().toUpperCase();
                UI.toast('error', 'Parse Error', `Failed to read ${type}: ${e.message || 'Unknown error'}`);
            }
        }
    };

    await parseWithPW();
  }

  async function handleEPFFiles(files) {
    if (!files || files.length === 0) return;
    const file = files[0];
    UI.showLoading('Parsing EPF Passbook', file.name, 30);
    try {
        const result = await global.EPFParser.parsePDF(file);
        if (!result.summary || (result.summary.employeeShare === 0 && result.summary.employerShare === 0)) {
            UI.hideLoading();
            UI.toast('warning', 'No Data Found', 'Could not extract balances from this EPF passbook.');
            return;
        }

        const name = result.investor.name || 'EPF Account';
        const estName = result.establishment.name || '';
        const estId = result.establishment.id || '';
        const uan = result.investor.uan || '';
        const memberId = result.investor.memberId || '';
        
        // De-duplication Logic
        let existingIdx = -1;
        if (memberId) {
            existingIdx = state.epf.findIndex(e => e.memberId === memberId);
        } else if (uan && estId) {
            // Stronger fallback: UAN + Establishment ID
            existingIdx = state.epf.findIndex(e => e.uan === uan && (e.establishmentId === estId || e.memberId.includes(estId)) && !e.memberId);
        } else if (uan && estName && estName !== 'EPF Account') {
            // Weaker fallback: UAN + Establishment Name
            // ONLY match if shares are also identical (likely a re-upload of the same file)
            existingIdx = state.epf.findIndex(e => 
                e.uan === uan && 
                e.establishmentName === estName && 
                !e.memberId && 
                e.employeeShare === result.summary.employeeShare &&
                e.employerShare === result.summary.employerShare
            );
        }

        if (existingIdx > -1) {
            // Update existing entry
            state.epf[existingIdx].employeeShare = result.summary.employeeShare;
            state.epf[existingIdx].employerShare = result.summary.employerShare;
            state.epf[existingIdx].pensionShare = result.summary.pensionShare;
            state.epf[existingIdx].name = name;
            state.epf[existingIdx].establishmentName = estName;
            if (estId) state.epf[existingIdx].establishmentId = estId;
            UI.toast('info', 'Account Updated', `Updated balances for ${name} at ${estName || 'EPF'}`);
        } else {
            // Add to state
            const newEntry = {
                id: Date.now(),
                uan: uan,
                memberId: memberId,
                establishmentId: estId,
                name: name,
                establishmentName: estName,
                employeeShare: result.summary.employeeShare,
                employerShare: result.summary.employerShare,
                pensionShare: result.summary.pensionShare,
                monthly: 0,
                goal: ''
            };
            state.epf.push(newEntry);
            const displayTotal = result.summary.employeeShare + result.summary.employerShare + result.summary.pensionShare;
            UI.toast('success', 'Passbook Imported', `Retrieved ${UI.fmt(displayTotal)} for MID: ${memberId || estName || 'New Account'}`);
        }

        saveState();
        UI.hideLoading();
        refreshDashboard();
    } catch (e) {
        UI.hideLoading();
        console.error('EPF Parse Error:', e);
        UI.toast('error', 'Parse Error', `Failed to read EPF file: ${e.message}`);
    }
  }

  function cleanUpPortfolios() {
    const dedupe = (list, keyFn) => {
      const seen = new Set();
      const unique = [];
      list.forEach(item => {
        const key = keyFn(item);
        if (key && !seen.has(key)) {
          seen.add(key);
          unique.push(item);
        } else if (!key) {
           unique.push(item);
        }
      });
      return unique;
    };

    const oldNPS = state.npsPortfolios.length;
    const oldMF = state.portfolios.length;
    const oldStocks = state.stocksPortfolios.length;

    state.npsPortfolios = dedupe(state.npsPortfolios, p => p.investor?.pran || p.investor?.name);
    state.portfolios = dedupe(state.portfolios, p => p.investor?.pan || p.investor?.name);
    
    // Deep cleanup for Mutual Funds
    state.portfolios.forEach(p => {
      // 1. Dedupe Folios
      p.folios = dedupe(p.folios || [], f => f.folio);
      
      // 2. Dedupe Schemes within each folio
      p.folios.forEach(f => {
        f.schemes = (f.schemes || []).reduce((acc, s) => {
          const key = s.isin || s.name;
          const existing = acc.find(x => (x.isin && x.isin === s.isin) || (x.name && x.name === s.name));
          if (existing) {
            // Pick scheme with better data
            if (s.closingUnits > existing.closingUnits) existing.closingUnits = s.closingUnits;
            if (s.transactions?.length > existing.transactions?.length) existing.transactions = s.transactions;
            Object.assign(existing.valuation || {}, s.valuation || {});
          } else {
            acc.push(s);
          }
          return acc;
        }, []);
      });
    });
    if (state.stocksPortfolios) {
      state.stocksPortfolios = dedupe(state.stocksPortfolios, p => holdingsFingerprint(p) || p.pan);
    }
    
    // ── Barclays ESOPs ──────────────────────────────────────────────
    if (state.foreignEquities?.barclays?.grants) {
      state.foreignEquities.barclays.grants = dedupe(
        state.foreignEquities.barclays.grants,
        g => `${new Date(g.date).toISOString()}_${g.qty}_${g.strike}`
      );
    }

    saveState();

    if (state.npsPortfolios.length !== oldNPS || state.portfolios.length !== oldMF || state.stocksPortfolios.length !== oldStocks) {
      saveState();
    }
  }

  function init() {
    try {
      // Theme setup
      const savedTheme = localStorage.getItem('foliosense_theme') || 'dark';
      if (savedTheme === 'light') {
        document.body.setAttribute('data-theme', 'light');
        const lightIcon = document.getElementById('theme-icon-light');
        const darkIcon = document.getElementById('theme-icon-dark');
        if (lightIcon) lightIcon.style.display = 'none';
        if (darkIcon) darkIcon.style.display = 'block';
      }

      loadState();
      cleanUpPortfolios();
      window.appState = state; // Shared with UI

      wireNavigation();
      wireActions();

      document.getElementById('nav-screen-tabs').style.display = 'flex';
      
      // Initial routing
      UI.setScreen('overview');
      cleanUpPortfolios();
      refreshDashboard();

      // Auto NAV refresh
      if (state.portfolios.length > 0) {
        refreshLiveMFNavs(false);
      }

      // Auto live refresh for Indian Stocks & Barclays (GBP/INR + BARC.L)
      if (state.stocksPortfolios && state.stocksPortfolios.length > 0) {
        refreshLiveIndianStocks(false);
      }
      if (state.foreignEquities?.barclays?.grants?.length > 0) {
        refreshLiveBarclays(false);
      }
    } catch (err) {
      console.error('FolioSense Init Error:', err);
      // Fallback
      UI.setScreen('overview');
    }

    // Tab Closure Warning
    window.addEventListener('beforeunload', (e) => {
      if (state.isDirtySinceExport && state.portfolios.length > 0) {
        e.preventDefault();
        e.returnValue = ''; // Required for Chrome
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else { init(); }

  global._FolioSense = state;
  global._FolioSense.saveState = saveState;

})(window);
