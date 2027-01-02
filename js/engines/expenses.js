/**
 * expenses.js — Monthly Spendings Categorization & Analytics Engine
 * Separates true living spend from CC Bill Payments, Investments, and Self-Transfers.
 */
(function (global) {
  'use strict';

  const DEFAULT_CATEGORIES = [
    'Grocery & Vegetables',
    'Dining & Food',
    'Medicines & Health',
    'Utilities & Bills',
    'Shopping',
    'Travel & Fuel',
    'Rent & Home',
    'Entertainment & Subscriptions',
    'Education',
    'Unique Youtopia',
    'Misc',
    'Credit Card Bill',
    'Investment / SIP',
    'Self / Family Transfer',
    'Income / Refund',
    'Do Not Track',
    'Uncategorized'
  ];

  const SPECIAL_CATEGORIES = {
    CC_BILL: 'Credit Card Bill',
    INVESTMENT: 'Investment / SIP',
    TRANSFER: 'Self / Family Transfer',
    INCOME: 'Income / Refund',
    DO_NOT_TRACK: 'Do Not Track',
    UNCATEGORIZED: 'Uncategorized'
  };

  // Ordered by specificity: Transfers, CC Bills, and Investments checked before consumption
  const BUILTIN_RULES = [
    { category: 'Credit Card Bill', keywords: ['cred ', 'cred.club', 'billpay', 'cc payment', 'credit card', 'amex', 'american e', 'excc@', 'scapia', 'autopay cc', 'card bill', 'sbi card', 'hdfc card', 'icici card', 'indusind card'] },
    { category: 'Investment / SIP', keywords: ['iccl', 'indian clearing', 'clearing corp', 'bse clearing', 'zerodha', 'groww', 'kuvera', 'coin by zerodha', 'raise securities', 'dhan', 'mutual fund', 'sip ', 'cams', 'kfintech', 'nps', 'ppf', 'nsc', 'bse star', 'nse'] },
    { category: 'Self / Family Transfer', keywords: ['self transfer', 'own account', 'internal transfer', 'sandeep raulo', 'sandeep bhimo', 'sandeep bh/', 'anisha raulo', 'anisha r/', 'anisharaul'] },
    { category: 'Unique Youtopia', keywords: ['unique youtopia', 'unique associates', 'youtopia'] },
    { category: 'Grocery & Vegetables', keywords: ['blinkit', 'zepto', 'instamart', 'bigbasket', 'bbnow', 'dmart', 'd-mart', 'reliance fresh', 'smart bazaar', 'more retail', 'spar', 'veget', 'vegitable', 'veggies', 'sabzi', 'fruit', 'milk', 'dairy', 'amul', 'nandini', 'nature basket', 'jiomart', 'kirana', 'grocery', 'supermarket', 'fish', 'meat', 'chicken'] },
    { category: 'Medicines & Health', keywords: ['apollo', 'pharmeasy', '1mg', 'tata 1mg', 'netmeds', 'medplus', 'pharmacy', 'chemist', 'medical', 'medicine', 'hospital', 'clinic', 'diagnostic', 'pathology', 'pathlogy', 'lal path', 'thyrocare', 'dental', 'doctor', 'health'] },
    { category: 'Dining & Food', keywords: ['swiggy', 'zomato', 'eatsure', 'starbucks', 'mcdonald', 'kfc', 'domino', 'pizza', 'burger', 'cafe', 'coffee', 'bakery', 'sweets', 'snacks', 'chaha', 'food plaza', 'restaurant', 'biryani', 'briyani', 'hotel', 'barbeque', 'chai', 'chaayos', 'third wave', '/lunch/', '/dinner/', '/tea/', '/breakfast/'] },
    { category: 'Utilities & Bills', keywords: ['bescom', 'electricit', 'power', 'water bill', 'bwssb', 'indane', 'hp gas', 'bharatgas', 'piped gas', 'airtel', 'jio', 'vodafone', 'vi ', 'act fibernet', 'broadband', 'wifi', 'dth', 'tata play', 'recharge', 'postpaid', 'prepaid', 'billdesk', 'razorpay utilities'] },
    { category: 'Travel & Fuel', keywords: ['uber', 'ola', 'rapido', 'namma yatri', 'metro', 'bmrc', 'irctc', 'indigo', 'air india', 'vistara', 'akasa', 'makemytrip', 'goibibo', 'cleartrip', 'redbus', 'petrol', 'petroleum', 'fuel surcharge', 'diesel', 'fuel', 'hpcl', 'bpcl', 'iocl', 'indian oil', 'shell', 'fastag', 'toll', 'parking'] },
    { category: 'Rent & Home', keywords: ['rent', 'nobroker', 'mygate', 'society', 'maintenance', 'urban company', 'urbanclap', 'maid', 'cook', 'furniture', 'pepperfry', 'wakefit', 'ikea', 'plumber', 'electrician'] },
    { category: 'Shopping', keywords: ['amazon', 'flipkart', 'myntra', 'ajio', 'nykaa', 'decathlon', 'croma', 'reliance digital', 'vijay sales', 'uniqlo', 'zara', 'h&m', 'westside', 'tata cliq', 'lenskart', 'titan'] },
    { category: 'Entertainment & Subscriptions', keywords: ['netflix', 'prime video', 'hotstar', 'spotify', 'youtube', 'apple.com', 'google play', 'bookmyshow', 'pvr', 'inox', 'steam', 'playstation'] },
    { category: 'Education', keywords: ['udemy', 'coursera', 'school', 'tuition', 'college', 'books', 'kindle', 'crossword'] },
  ];

  function categorizeTransaction(tx, customRules = [], personNames = []) {
    if (!tx) return SPECIAL_CATEGORIES.UNCATEGORIZED;
    const text = String(tx.narration || '').toLowerCase();

    // 1. User-defined custom rules take highest priority
    for (const rule of (customRules || [])) {
      const kw = String(rule.keyword || '').trim().toLowerCase();
      if (kw && text.includes(kw)) {
        return rule.category;
      }
    }

    // 2. Dynamic family-member transfer check (both debits and credits)
    for (const p of (personNames || [])) {
      const pn = String(p || '').trim().toLowerCase();
      if (pn && pn.length >= 4 && text.includes(pn)) {
        return SPECIAL_CATEGORIES.TRANSFER;
      }
    }
    const transferRule = BUILTIN_RULES.find(r => r.category === SPECIAL_CATEGORIES.TRANSFER);
    if (transferRule && transferRule.keywords.some(kw => text.includes(kw))) {
      return SPECIAL_CATEGORIES.TRANSFER;
    }

    // 3. Credit inflows
    if (tx.type === 'credit') {
      return SPECIAL_CATEGORIES.INCOME;
    }

    // 4. Built-in keyword rules
    for (const rule of BUILTIN_RULES) {
      for (const kw of rule.keywords) {
        if (text.includes(kw)) return rule.category;
      }
    }

    return SPECIAL_CATEGORIES.UNCATEGORIZED;
  }

  function suggestKeyword(narration) {
    const cleaned = String(narration || '')
      .replace(/\b(upi|imps|neft|rtgs|pos|ecom|bil|inf|mmt|dr|cr|ref|txn)\b/gi, ' ')
      .replace(/[0-9@/_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const words = cleaned.split(' ').filter(w => w.length >= 3);
    return words.slice(0, 2).join(' ').toLowerCase();
  }

  function computeMonthlySummary(transactions, options = {}) {
    const month = options.month || 'ALL';
    const holder = options.holder || null;
    const account = options.account || 'ALL';

    const filtered = (transactions || []).filter(tx => {
      if (holder && (tx.holder || '') !== holder) return false;
      if (account !== 'ALL' && (tx.account || '') !== account) return false;
      if (month !== 'ALL' && (tx.month || '') !== month) return false;
      return true;
    });

    let livingSpend = 0;
    let monthlyIncome = 0;
    let investmentsDiverted = 0;
    let ccBillsPaid = 0;
    let selfTransfers = 0;
    let totalCredits = 0;
    let uncategorizedCount = 0;

    const categoryTotals = {};
    const monthTotalsMap = {};

    for (const tx of filtered) {
      const cat = tx.category || SPECIAL_CATEGORIES.UNCATEGORIZED;
      if (cat === SPECIAL_CATEGORIES.DO_NOT_TRACK) continue;
      const amt = Number(tx.amount) || 0;
      const isCC = Boolean(tx.isCreditCard || /\b(cc|card|amex|scapia)\b/i.test(tx.account || ''));

      if (tx.type === 'credit') {
        if (cat === SPECIAL_CATEGORIES.TRANSFER) {
          selfTransfers += amt;
        } else {
          totalCredits += amt;
          if (!isCC) {
            monthlyIncome += amt;
          }
        }
        continue;
      }

      // Debit transactions
      if (cat === SPECIAL_CATEGORIES.TRANSFER) {
        selfTransfers += amt;
        continue;
      }
      if (cat === SPECIAL_CATEGORIES.CC_BILL) {
        ccBillsPaid += amt;
        continue;
      }
      if (cat === SPECIAL_CATEGORIES.INVESTMENT) {
        investmentsDiverted += amt;
        continue;
      }

      // True living expense (includes Uncategorized debits)
      livingSpend += amt;
      if (cat === SPECIAL_CATEGORIES.UNCATEGORIZED) uncategorizedCount++;
      categoryTotals[cat] = (categoryTotals[cat] || 0) + amt;

      const m = tx.month || 'Unknown';
      if (!monthTotalsMap[m]) monthTotalsMap[m] = { month: m, livingSpend: 0, investments: 0, ccBills: 0 };
      monthTotalsMap[m].livingSpend += amt;
    }

    // Also populate investments & ccBills in monthly trend across all filtered (or all-months for trend)
    for (const tx of (transactions || [])) {
      if (holder && (tx.holder || '') !== holder) continue;
      if (account !== 'ALL' && (tx.account || '') !== account) continue;
      if (tx.type !== 'debit') continue;
      const cat = tx.category || SPECIAL_CATEGORIES.UNCATEGORIZED;
      if (cat === SPECIAL_CATEGORIES.DO_NOT_TRACK) continue;
      const amt = Number(tx.amount) || 0;
      const m = tx.month || 'Unknown';
      if (!monthTotalsMap[m]) monthTotalsMap[m] = { month: m, livingSpend: 0, investments: 0, ccBills: 0 };
      if (month !== 'ALL' && m !== month) {
        // When a single month is selected, still build full monthly trend for Living/Inv
        if (cat === SPECIAL_CATEGORIES.INVESTMENT) monthTotalsMap[m].investments += amt;
        else if (cat === SPECIAL_CATEGORIES.CC_BILL) monthTotalsMap[m].ccBills += amt;
        else if (cat !== SPECIAL_CATEGORIES.TRANSFER) monthTotalsMap[m].livingSpend += amt;
      } else {
        if (cat === SPECIAL_CATEGORIES.INVESTMENT) monthTotalsMap[m].investments += amt;
        else if (cat === SPECIAL_CATEGORIES.CC_BILL) monthTotalsMap[m].ccBills += amt;
      }
    }

    const categories = Object.entries(categoryTotals)
      .map(([category, amount]) => ({
        category,
        amount: Math.round(amount * 100) / 100,
        pct: livingSpend > 0 ? Math.round((amount / livingSpend) * 1000) / 10 : 0
      }))
      .sort((a, b) => b.amount - a.amount);

    const monthlyTrend = Object.values(monthTotalsMap)
      .filter(x => x.month !== 'Unknown')
      .sort((a, b) => a.month.localeCompare(b.month));

    return {
      filtered,
      livingSpend: Math.round(livingSpend * 100) / 100,
      monthlyIncome: Math.round(monthlyIncome * 100) / 100,
      investmentsDiverted: Math.round(investmentsDiverted * 100) / 100,
      ccBillsPaid: Math.round(ccBillsPaid * 100) / 100,
      selfTransfers: Math.round(selfTransfers * 100) / 100,
      totalCredits: Math.round(totalCredits * 100) / 100,
      uncategorizedCount,
      categories,
      monthlyTrend
    };
  }

  global.ExpenseEngine = {
    DEFAULT_CATEGORIES,
    SPECIAL_CATEGORIES,
    BUILTIN_RULES,
    categorizeTransaction,
    suggestKeyword,
    computeMonthlySummary
  };
})(window);
