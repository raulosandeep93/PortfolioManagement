const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/engines/analytics.js');
require('../js/engines/tax.js');
require('../js/engines/expenses.js');
require('../js/parsers/expense-parser.js');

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

describe('ExpenseParser & ExpenseEngine', () => {
  it('parses bank CSV with metadata preamble, separates debits/credits, and deduplicates', () => {
    const csv = [
      'Account Statement,,',
      'Account Number,123456,',
      'Txn Date,Narration,Withdrawal Amt.,Deposit Amt.',
      '05/12/2026,UPI/BLINKIT/GROCERY,"1,250.00",',
      '07/12/2026,UPI/ANISHA RAULO/TRANSFER,"5,000.00",',
      '10/12/2026,CRED CLUB CC BILLPAY,"12,000.00",',
      '12/12/2026,ICCL MF SIP,"15,000.00",',
      '15/12/2026,SALARY CREDIT,,100000.00'
    ].join('\n');

    const rows = global.ExpenseParser.parseCSVText(csv, { account: 'ICICI Bank', holder: 'Sandeep Raulo' });
    assert.equal(rows.length, 5);
    assert.equal(rows[0].date, '2026-12-05');
    assert.equal(rows[0].amount, 1250);
    assert.equal(rows[0].type, 'debit');

    const persons = ['Sandeep Raulo', 'Anisha Raulo'];
    rows.forEach(tx => {
      tx.category = global.ExpenseEngine.categorizeTransaction(tx, [], persons);
    });

    assert.equal(rows[0].category, 'Grocery & Vegetables');
    assert.equal(rows[1].category, 'Self / Family Transfer');
    assert.equal(rows[2].category, 'Credit Card Bill');
    assert.equal(rows[3].category, 'Investment / SIP');
    assert.equal(rows[4].category, 'Income / Refund');

    const summary = global.ExpenseEngine.computeMonthlySummary(rows, { month: '2026-12' });
    assert.equal(summary.livingSpend, 1250);
    assert.equal(summary.selfTransfers, 5000);
    assert.equal(summary.ccBillsPaid, 12000);
    assert.equal(summary.investmentsDiverted, 15000);
    assert.equal(summary.totalCredits, 100000);
  });

  it('parses Credit Card CSV with single Amount column & custom rules', () => {
    const ccCsv = [
      'Date,Description,Amount',
      '20-Dec-2026,APOLLO PHARMACY,850.50',
      '21-Dec-2026,RANDOM LOCAL SHOP,400.00',
      '22-Dec-2026,PAYMENT RECEIVED THANK YOU,-15000.00'
    ].join('\n');

    const rows = global.ExpenseParser.parseCSVText(ccCsv, { account: 'Amex CC', holder: 'Sandeep Raulo' });
    assert.equal(rows.length, 3);
    assert.equal(rows[0].type, 'debit');
    assert.equal(rows[2].type, 'credit');

    const customRules = [{ keyword: 'random local', category: 'Misc' }];
    rows.forEach(tx => {
      tx.category = global.ExpenseEngine.categorizeTransaction(tx, customRules, []);
    });
    assert.equal(rows[0].category, 'Medicines & Health');
    assert.equal(rows[1].category, 'Misc');
    assert.equal(rows[2].category, 'Income / Refund');
  });
});
