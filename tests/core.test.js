const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/engines/analytics.js');
require('../js/engines/tax.js');

describe('Analytics.xirr', () => {
  it('converges on a standard 1-year 12% return', () => {
    const rate = global.Analytics.xirr([
      { date: new Date('2025-01-01'), amount: -100000 },
      { date: new Date('2026-01-01'), amount: 112000 }
    ]);
    assert.ok(rate !== null);
    assert.ok(Math.abs(rate - 0.12) < 0.002, `Expected ~0.12, got ${rate}`);
  });

  it('returns null on invalid or single cashflow', () => {
    assert.equal(global.Analytics.xirr([]), null);
    assert.equal(global.Analytics.xirr([{ date: new Date(), amount: -1000 }]), null);
    assert.equal(global.Analytics.xirr([
      { date: 'invalid-date', amount: -1000 },
      { date: new Date(), amount: 1200 }
    ]), null);
  });
});

describe('Analytics.computeActiveSIP', () => {
  it('detects recurring PURCHASE_SIP and fallback PURCHASE installments', () => {
    const now = new Date();
    const m1 = new Date(now.getFullYear(), now.getMonth() - 2, 5);
    const m2 = new Date(now.getFullYear(), now.getMonth() - 1, 5);
    const sip = global.Analytics.computeActiveSIP([
      { date: m1, type: 'PURCHASE', rawAmount: 15000 },
      { date: m2, type: 'PURCHASE', rawAmount: 15000 }
    ]);
    assert.equal(sip, 15000);
  });
});

describe('Analytics.computeLoanAmortization', () => {
  it('computes baseline EMI and prepayment savings accurately', () => {
    const sim = global.Analytics.computeLoanAmortization({
      outstanding: 9100000,
      rate: 8.0,
      remainingMonths: 240,
      extraEmisPerYear: 1,
      annualEmiHikePct: 5,
      manualPrepayments: { 8: 100000 }
    });
    assert.equal(Math.round(sim.baseline.baseEmi), 76116);
    assert.equal(sim.baseline.monthsPaid, 240);
    assert.ok(sim.interestSaved > 3800000);
    assert.equal(sim.withPrepay.monthsPaid, 136);
  });
});

describe('AdvanceTax.computeTaxForPerson', () => {
  it('computes MF FIFO LTCG, Bank/FD interest, and New Regime tax', () => {
    const state = {
      portfolios: [{
        holder: 'Sandeep',
        folios: [{
          folio: '123',
          schemes: [{
            name: 'HDFC Flexi Cap Fund - Direct Plan - Growth',
            transactions: [
              { date: '2024-01-10', type: 'PURCHASE', rawAmount: 100000, units: 1000 },
              { date: '2026-06-15', type: 'REDEMPTION', rawAmount: 250000, units: 1000 }
            ]
          }]
        }]
      }],
      savings: {
        accounts: [{ holder: 'Sandeep', balance: 200000, rate: 3 }],
        fds: [{ holder: 'Sandeep', principal: 500000, rate: 7 }],
        rds: []
      },
      nsc: []
    };
    const res = global.AdvanceTax.computeTaxForPerson(state, 'Sandeep', {
      regime: 'new',
      salaryIncome: 2000000,
      tdsDeducted: 150000,
      advancePaidQ1: 10000
    }, 2026);
    assert.equal(res.auto.mfEquityLTCG, 150000);
    assert.equal(res.auto.savingsInterest + res.auto.fdRdInterest, 41000);
    assert.equal(res.ltcgTax, 3125);
    assert.equal(res.totalTaxLiability, 204178);
    assert.equal(res.netAdvanceTaxPayable, 54178);
    assert.equal(res.remainingTax, 44178);
  });

  it('applies Sec 71(2A) F&O loss against non-salary income & CG but not salary', () => {
    const res = global.AdvanceTax.computeTaxForPerson(
      { portfolios: [], savings: { accounts: [], fds: [], rds: [] }, nsc: [] },
      'Anisha',
      {
        regime: 'new',
        salaryIncome: 1500000,
        otherIncome: 100000,
        stockSTCG: 200000,
        fnoPnL: -250000
      },
      2026
    );
    assert.equal(res.taxableNormal, 1425000);
    assert.equal(res.totalSTCG, 50000);
  });
});
