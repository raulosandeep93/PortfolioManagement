/**
 * tax.js — Indian Income Tax & Advance Tax Engine (FY 2025-26 / 2026-27)
 * Auto-extracts MF FIFO realized gains, MF dividends, Bank/FD/RD interest,
 * and NSC accrued interest per holder, then combines with manual income/TDS
 * inputs to compute quarterly Advance Tax installments (Sec 208 / 211).
 */
(function (global) {
  'use strict';

  function getCurrentFYStartYear(refDate) {
    const d = refDate || new Date();
    const m = d.getMonth(); // 0 = Jan, 3 = Apr
    return m >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  }

  function getFYBounds(fyStartYear) {
    return {
      start: new Date(fyStartYear, 3, 1, 0, 0, 0, 0),          // Apr 1
      end:   new Date(fyStartYear + 1, 2, 31, 23, 59, 59, 999) // Mar 31
    };
  }

  function getFYLabel(fyStartYear) {
    const yy = String((fyStartYear + 1) % 100).padStart(2, '0');
    return `FY ${fyStartYear}-${yy}`;
  }

  function daysBetween(d1, d2) {
    return (d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24);
  }

  /* ── Auto-extract portfolio income for a given person & FY ── */
  function extractPortfolioTaxData(state, personName, fyStartYear) {
    const { start, end } = getFYBounds(fyStartYear);
    const pMatch = (holder) => (holder || '').trim() === personName;

    let mfEquitySTCG = 0;
    let mfEquityLTCG = 0;
    let mfDebtGain = 0;
    let mfDividends = 0;
    const realizedEvents = [];
    const eligibleLTCGSchemes = [];
    const now = new Date();
    const lotRefDate = end < now ? end : now;
    const liveNavMap = state.liveNavMap || {};

    // 1. Mutual Funds (FIFO realized gains + dividends in FY)
    (state.portfolios || []).forEach(portfolio => {
      if (!pMatch(portfolio.holder)) return;

      (portfolio.folios || []).forEach(folio => {
        (folio.schemes || []).forEach(scheme => {
          const cat = global.Analytics?.inferCategory
            ? global.Analytics.inferCategory(scheme.name)
            : 'EQUITY';
          const isEquityOriented = cat.startsWith('EQUITY') || cat === 'HYBRID';

          const txns = [...(scheme.transactions || [])]
            .map(t => ({
              ...t,
              _date: t.date instanceof Date ? t.date : new Date(t.date)
            }))
            .filter(t => !isNaN(t._date.getTime()))
            .sort((a, b) => a._date - b._date);

          const lots = []; // FIFO queue: { date, units, costPerUnit }

          for (const txn of txns) {
            const type = txn.type || (global.Analytics?.classifyTxn ? global.Analytics.classifyTxn(txn.description) : 'OTHER');
            const amt = Math.abs(txn.rawAmount || 0);
            const u = Math.abs(txn.units || 0);

            if (['PURCHASE', 'PURCHASE_SIP', 'SWITCH_IN', 'DIVIDEND_REINVEST', 'BONUS'].includes(type) && u > 0) {
              lots.push({
                date: txn._date,
                units: u,
                costPerUnit: type === 'BONUS' ? 0 : (amt / u)
              });
            } else if (['REDEMPTION', 'SWITCH_OUT'].includes(type) && u > 0) {
              const salePricePerUnit = amt / u;
              let remainingToSell = u;
              const inFY = txn._date >= start && txn._date <= end;

              let eventGain = 0;
              let eventSTCG = 0;
              let eventLTCG = 0;

              while (remainingToSell > 0.0001 && lots.length > 0) {
                const lot = lots[0];
                const used = Math.min(remainingToSell, lot.units);
                const gain = (salePricePerUnit - lot.costPerUnit) * used;

                if (inFY) {
                  eventGain += gain;
                  const heldDays = daysBetween(lot.date, txn._date);
                  if (isEquityOriented) {
                    if (heldDays > 365) {
                      mfEquityLTCG += gain;
                      eventLTCG += gain;
                    } else {
                      mfEquitySTCG += gain;
                      eventSTCG += gain;
                    }
                  } else {
                    mfDebtGain += gain;
                  }
                }

                lot.units -= used;
                remainingToSell -= used;
                if (lot.units <= 0.0001) lots.shift();
              }

              if (inFY && Math.abs(eventGain) > 0.01) {
                realizedEvents.push({
                  date: txn._date,
                  schemeName: scheme.name || 'MF Scheme',
                  type: isEquityOriented ? (eventLTCG !== 0 && eventSTCG === 0 ? 'Equity LTCG' : (eventSTCG !== 0 && eventLTCG === 0 ? 'Equity STCG' : 'Equity Mixed')) : 'Debt/Slab Gain',
                  amount: amt,
                  gain: eventGain
                });
              }
            } else if (type === 'DIVIDEND' && amt > 0) {
              if (txn._date >= start && txn._date <= end) {
                mfDividends += amt;
              }
            }
          }

          // Remaining open equity-oriented lots eligible for LTCG (> 365 days held)
          if (isEquityOriented && lots.length > 0) {
            const liveEntry = scheme.amfiCode ? liveNavMap[scheme.amfiCode] : null;
            const lastTxnNav = txns.length > 0 ? (parseFloat(txns[txns.length - 1].nav) || 0) : 0;
            const currentNav = parseFloat(liveEntry?.nav || scheme.closingNav || scheme.latestNav || lastTxnNav) || 0;
            if (currentNav > 0) {
              const ltcgLots = [];
              let eligibleUnits = 0;
              let eligibleValue = 0;
              let unrealizedLTCG = 0;
              for (const lot of lots) {
                if (daysBetween(lot.date, lotRefDate) > 365 && lot.units > 0.001) {
                  const gainPerUnit = currentNav - lot.costPerUnit;
                  ltcgLots.push({ units: lot.units, costPerUnit: lot.costPerUnit, gainPerUnit });
                  eligibleUnits += lot.units;
                  eligibleValue += lot.units * currentNav;
                  unrealizedLTCG += lot.units * gainPerUnit;
                }
              }
              if (eligibleUnits > 0.001) {
                eligibleLTCGSchemes.push({
                  schemeName: scheme.name || 'MF Scheme',
                  folio: folio.folioNumber || '',
                  currentNav,
                  eligibleUnits,
                  eligibleValue,
                  unrealizedLTCG,
                  ltcgLots
                });
              }
            }
          }
        });
      });
    });

    // 2. Bank Savings / FDs / RDs estimated annual interest
    let savingsInterest = 0;
    let fdRdInterest = 0;
    const savings = state.savings || { accounts: [], fds: [], rds: [] };
    (savings.accounts || []).forEach(a => {
      if (!pMatch(a.holder)) return;
      const bal = parseFloat(a.balance) || 0;
      const rate = parseFloat(a.rate) || 0;
      if (bal > 0 && rate > 0) savingsInterest += bal * (rate / 100);
    });
    [...(savings.fds || []), ...(savings.rds || [])].forEach(item => {
      if (!pMatch(item.holder)) return;
      const principal = parseFloat(item.principal) || 0;
      const rate = parseFloat(item.rate) || 0;
      if (principal > 0 && rate > 0) fdRdInterest += principal * (rate / 100);
    });

    // 3. NSC accrued annual interest
    let nscInterest = 0;
    (state.nsc || []).forEach(item => {
      if (!pMatch(item.holder)) return;
      const principal = parseFloat(item.amount) || 0;
      const rate = parseFloat(item.rate) || 7.7;
      const pDate = new Date(item.date);
      if (isNaN(pDate.getTime())) return;
      const matDate = new Date(pDate);
      matDate.setFullYear(matDate.getFullYear() + 5);
      if (pDate <= end && matDate >= start && principal > 0) {
        nscInterest += principal * (rate / 100);
      }
    });

    return {
      mfEquitySTCG,
      mfEquityLTCG,
      mfDebtGain,
      mfDividends,
      savingsInterest,
      fdRdInterest,
      nscInterest,
      realizedEvents,
      eligibleLTCGSchemes
    };
  }

  /* ── Slab Tax Helpers ────────────────────────────────────────── */
  function calcProgressiveTax(income, slabs) {
    if (income <= 0) return 0;
    let tax = 0;
    let prev = 0;
    for (const [limit, rate] of slabs) {
      if (income <= prev) break;
      const taxable = Math.min(income, limit) - prev;
      if (taxable > 0) tax += taxable * rate;
      prev = limit;
    }
    return tax;
  }

  const FY_MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];

  function summarizeMonthlySlips(profile) {
    const slips = (profile && profile.monthlySlips) || {};
    const project = profile?.projectSlips !== false;
    let ytdGross = 0;
    let ytdTDS = 0;
    let recordedCount = 0;
    let latestGross = 0;
    let latestTDS = 0;

    for (const m of FY_MONTHS) {
      const row = slips[m];
      if (!row) continue;
      const g = Math.max(0, parseFloat(row.gross) || 0);
      const t = Math.max(0, parseFloat(row.tds) || 0);
      if (g > 0 || t > 0) {
        ytdGross += g;
        ytdTDS += t;
        recordedCount++;
        latestGross = g;
        latestTDS = t;
      }
    }

    const remainingMonths = Math.max(0, 12 - recordedCount);
    const projectedGross = project && recordedCount > 0 ? ytdGross + (remainingMonths * latestGross) : ytdGross;
    const projectedTDS = project && recordedCount > 0 ? ytdTDS + (remainingMonths * latestTDS) : ytdTDS;

    return {
      ytdGross,
      ytdTDS,
      recordedCount,
      remainingMonths,
      projectedGross,
      projectedTDS
    };
  }

  function computeTaxForPerson(state, personName, profile, fyStartYear) {
    const auto = extractPortfolioTaxData(state, personName, fyStartYear);
    const p = profile || {};
    const regime = p.regime === 'old' ? 'old' : 'new';
    const ageGroup = p.ageGroup || 'below60';
    const salarySource = p.salarySource || 'manual';

    const slipsSummary = summarizeMonthlySlips(p);
    const salary = salarySource === 'slips'
      ? slipsSummary.projectedGross
      : Math.max(0, parseFloat(p.salaryIncome) || 0);

    const otherIncome = Math.max(0, parseFloat(p.otherIncome) || 0);
    const stockDividends = Math.max(0, parseFloat(p.stockDividends) || 0);
    const stockSTCG = parseFloat(p.stockSTCG) || 0;
    const stockLTCG = parseFloat(p.stockLTCG) || 0;
    const fnoPnL = parseFloat(p.fnoPnL) || 0;
    const foreignGain = parseFloat(p.foreignGain) || 0;
    const tdsDeducted = salarySource === 'slips'
      ? (slipsSummary.projectedTDS + Math.max(0, parseFloat(p.otherTDS) || 0))
      : Math.max(0, parseFloat(p.tdsDeducted) || 0);

    const stdDeduction = salary > 0 ? Math.min(salary, regime === 'new' ? 75000 : 50000) : 0;

    const ded80C = regime === 'old' ? Math.min(150000, Math.max(0, parseFloat(p.deduction80C) || 0)) : 0;
    const ded80D = regime === 'old' ? Math.max(0, parseFloat(p.deduction80D) || 0) : 0;
    const dedNPS = Math.max(0, parseFloat(p.deductionNPS) || 0); // 80CCD(2) allowed in both
    const dedOther = regime === 'old' ? Math.max(0, parseFloat(p.deductionOther) || 0) : 0;
    const dedSavings = regime === 'old'
      ? (ageGroup === 'below60'
          ? Math.min(10000, auto.savingsInterest)
          : Math.min(50000, auto.savingsInterest + auto.fdRdInterest))
      : 0;

    const totalDeductions = stdDeduction + ded80C + ded80D + dedNPS + dedOther + dedSavings;

    const nonSalaryNormal = otherIncome + stockDividends + auto.mfDebtGain + auto.mfDividends +
      auto.savingsInterest + auto.fdRdInterest + auto.nscInterest + foreignGain;

    // F&O (Non-speculative business income):
    // Profit adds to normal income; Loss (Sec 71(2A)) can offset non-salary normal income & CG, NOT salary.
    let adjNonSalaryNormal = nonSalaryNormal + (fnoPnL >= 0 ? fnoPnL : 0);
    let totalSTCG = auto.mfEquitySTCG + stockSTCG;
    let totalLTCG = auto.mfEquityLTCG + stockLTCG;

    if (fnoPnL < 0) {
      let remLoss = Math.abs(fnoPnL);
      if (adjNonSalaryNormal > 0) {
        const used = Math.min(adjNonSalaryNormal, remLoss);
        adjNonSalaryNormal -= used;
        remLoss -= used;
      }
      if (remLoss > 0 && totalSTCG > 0) {
        const used = Math.min(totalSTCG, remLoss);
        totalSTCG -= used;
        remLoss -= used;
      }
      if (remLoss > 0 && totalLTCG > 0) {
        const used = Math.min(totalLTCG, remLoss);
        totalLTCG -= used;
      }
    }

    const normalGross = salary + adjNonSalaryNormal;
    const taxableNormal = Math.max(0, normalGross - totalDeductions);

    const taxableSTCG = Math.max(0, totalSTCG);
    const taxableLTCG = Math.max(0, totalLTCG - 125000); // ₹1.25L exemption u/s 112A

    const stcgTax = taxableSTCG * 0.20;
    const ltcgTax = taxableLTCG * 0.125;

    let normalTax = 0;
    if (regime === 'new') {
      // Budget 2025 New Regime slabs (FY 2025-26 / FY 2026-27)
      normalTax = calcProgressiveTax(taxableNormal, [
        [400000,  0.00],
        [800000,  0.05],
        [1200000, 0.10],
        [1600000, 0.15],
        [2000000, 0.20],
        [2400000, 0.25],
        [Infinity, 0.30]
      ]);
      // 87A Rebate up to ₹12L normal income + marginal relief
      if (taxableNormal <= 1200000) {
        normalTax = 0;
      } else {
        const excessOver12L = taxableNormal - 1200000;
        if (normalTax > excessOver12L) normalTax = excessOver12L;
      }
    } else {
      const basicExemp = ageGroup === 'superSenior' ? 500000 : (ageGroup === 'senior' ? 300000 : 250000);
      normalTax = calcProgressiveTax(taxableNormal, [
        [basicExemp, 0.00],
        [500000,     0.05],
        [1000000,    0.20],
        [Infinity,   0.30]
      ]);
      if (taxableNormal + taxableSTCG + taxableLTCG <= 500000) {
        normalTax = Math.max(0, normalTax - 12500);
      }
    }

    const totalIncomeForSurcharge = taxableNormal + taxableSTCG + taxableLTCG;
    let surchargeRateNormal = 0;
    let surchargeRateCG = 0;
    if (totalIncomeForSurcharge > 50000000) {
      surchargeRateNormal = regime === 'new' ? 0.25 : 0.37;
      surchargeRateCG = 0.15;
    } else if (totalIncomeForSurcharge > 20000000) {
      surchargeRateNormal = 0.25;
      surchargeRateCG = 0.15;
    } else if (totalIncomeForSurcharge > 10000000) {
      surchargeRateNormal = 0.15;
      surchargeRateCG = 0.15;
    } else if (totalIncomeForSurcharge > 5000000) {
      surchargeRateNormal = 0.10;
      surchargeRateCG = 0.10;
    }

    const surcharge = (normalTax * surchargeRateNormal) + ((stcgTax + ltcgTax) * surchargeRateCG);
    const baseTax = normalTax + stcgTax + ltcgTax + surcharge;
    const cess = baseTax * 0.04;
    const totalTaxLiability = baseTax + cess;
    const netAdvanceTaxPayable = Math.max(0, totalTaxLiability - tdsDeducted);
    const advanceTaxRequired = netAdvanceTaxPayable >= 10000;

    // Quarterly installments (cumulative Sec 211)
    const q1Paid = Math.max(0, parseFloat(p.advancePaidQ1) || 0);
    const q2Paid = Math.max(0, parseFloat(p.advancePaidQ2) || 0);
    const q3Paid = Math.max(0, parseFloat(p.advancePaidQ3) || 0);
    const q4Paid = Math.max(0, parseFloat(p.advancePaidQ4) || 0);
    const totalAdvancePaid = q1Paid + q2Paid + q3Paid + q4Paid;
    const remainingTax = Math.max(0, netAdvanceTaxPayable - totalAdvancePaid);

    const schedule = [
      { id: 'Q1', label: '15 Jun', pct: 15,  cumTarget: netAdvanceTaxPayable * 0.15, paidInQ: q1Paid, cumPaid: q1Paid },
      { id: 'Q2', label: '15 Sep', pct: 45,  cumTarget: netAdvanceTaxPayable * 0.45, paidInQ: q2Paid, cumPaid: q1Paid + q2Paid },
      { id: 'Q3', label: '15 Dec', pct: 75,  cumTarget: netAdvanceTaxPayable * 0.75, paidInQ: q3Paid, cumPaid: q1Paid + q2Paid + q3Paid },
      { id: 'Q4', label: '15 Mar', pct: 100, cumTarget: netAdvanceTaxPayable * 1.00, paidInQ: q4Paid, cumPaid: totalAdvancePaid }
    ].map(q => ({
      ...q,
      dueNow: Math.max(0, q.cumTarget - q.cumPaid)
    }));

    const LTCG_EXEMPTION_LIMIT = 125000;
    const realizedLTCGTotal = totalLTCG;
    const ltcgHeadroom = Math.max(0, LTCG_EXEMPTION_LIMIT - Math.max(0, realizedLTCGTotal));
    let remHeadroom = ltcgHeadroom;
    let totalEligibleUnrealizedLTCG = 0;
    const harvestSuggestions = (auto.eligibleLTCGSchemes || []).map(sc => {
      totalEligibleUnrealizedLTCG += sc.unrealizedLTCG;
      let sugUnits = 0;
      let sugAmount = 0;
      let sugGain = 0;
      if (remHeadroom > 1 && sc.unrealizedLTCG > 0) {
        for (const lot of sc.ltcgLots) {
          if (remHeadroom <= 1) break;
          if (lot.gainPerUnit <= 0) continue;
          const maxGainInLot = lot.units * lot.gainPerUnit;
          if (maxGainInLot <= remHeadroom) {
            sugUnits += lot.units;
            sugAmount += lot.units * sc.currentNav;
            sugGain += maxGainInLot;
            remHeadroom -= maxGainInLot;
          } else {
            const partialUnits = remHeadroom / lot.gainPerUnit;
            sugUnits += partialUnits;
            sugAmount += partialUnits * sc.currentNav;
            sugGain += remHeadroom;
            remHeadroom = 0;
          }
        }
      }
      return {
        schemeName: sc.schemeName,
        eligibleUnits: sc.eligibleUnits,
        eligibleValue: sc.eligibleValue,
        unrealizedLTCG: sc.unrealizedLTCG,
        suggestedUnits: sugUnits,
        suggestedAmount: sugAmount,
        suggestedGain: sugGain
      };
    });

    return {
      personName,
      fyStartYear,
      regime,
      auto,
      grossTotalIncome: normalGross + Math.max(0, totalSTCG) + Math.max(0, totalLTCG),
      totalDeductions,
      taxableNormal,
      totalSTCG,
      totalLTCG,
      fnoPnL,
      taxableLTCG,
      ltcgHarvest: {
        exemptionLimit: LTCG_EXEMPTION_LIMIT,
        realizedLTCG: realizedLTCGTotal,
        mfLTCG: auto.mfEquityLTCG,
        stockLTCG,
        headroomLeft: ltcgHeadroom,
        totalEligibleUnrealizedLTCG,
        suggestions: harvestSuggestions
      },
      normalTax,
      stcgTax,
      ltcgTax,
      surcharge,
      cess,
      totalTaxLiability,
      tdsDeducted,
      netAdvanceTaxPayable,
      advanceTaxRequired,
      totalAdvancePaid,
      remainingTax,
      schedule
    };
  }

  global.AdvanceTax = {
    FY_MONTHS,
    getCurrentFYStartYear,
    getFYLabel,
    extractPortfolioTaxData,
    summarizeMonthlySlips,
    computeTaxForPerson
  };
})(window);
