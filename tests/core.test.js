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
    assert.equal(rows[0].month, '2026-12');
    assert.equal(rows[1].date, '2026-12-07');
    assert.equal(rows[2].date, '2026-12-10');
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
    assert.equal(summary.monthlyIncome, 100000);
    assert.equal(summary.selfTransfers, 5000);
    assert.equal(summary.ccBillsPaid, 12000);
    assert.equal(summary.investmentsDiverted, 15000);
    assert.equal(summary.totalCredits, 100000);

    // Ensure Credit Card credits (e.g. bill payments/refunds) do not count as Monthly Income
    const mixed = [
      ...rows,
      { id: 'cc1', date: '2026-12-20', month: '2026-12', account: 'Amex CC', isCreditCard: true, type: 'credit', amount: 14950, narration: 'PAYMENT RECEIVED', category: 'Income / Refund' },
      { id: 'bk_self', date: '2026-12-21', month: '2026-12', account: 'ICICI Bank', isCreditCard: false, type: 'credit', amount: 25000, narration: 'ANISHA RAULO', category: 'Self / Family Transfer' }
    ];
    const mixedSum = global.ExpenseEngine.computeMonthlySummary(mixed, { month: '2026-12' });
    assert.equal(mixedSum.monthlyIncome, 100000);

    // Ensure 'Unique Youtopia' is included and 'Do Not Track' is excluded from totals
    const extra = [
      ...rows,
      { id: 'uy1', date: '2026-12-22', month: '2026-12', account: 'Cash', isCreditCard: false, type: 'debit', amount: 5000, narration: 'UNIQUE YOUTOPIA MAINTENANCE', category: global.ExpenseEngine.categorizeTransaction({ type: 'debit', narration: 'UNIQUE YOUTOPIA MAINTENANCE' }, [], []) },
      { id: 'dnt1', date: '2026-12-23', month: '2026-12', account: 'ICICI Bank', isCreditCard: false, type: 'debit', amount: 99999, narration: 'IGNORE THIS ENTRY', category: 'Do Not Track' }
    ];
    assert.equal(extra[extra.length - 2].category, 'Unique Youtopia');
    const extraSum = global.ExpenseEngine.computeMonthlySummary(extra, { month: '2026-12' });
    assert.equal(extraSum.livingSpend, 6250);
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

  it('parses HDFC Credit Card Excel rows with Date & Time, AMT, and Debit / Credit indicator', () => {
    const hdfcRows = [
      ['Name', '', 'ANISHA RAULO'],
      ['Statement Date', '', '13 Dec, 2026'],
      ['Transaction type', 'Primary / Addon Customer Name', 'Date & Time', 'Description', 'REWARDS', 'AMT', 'Debit / Credit'],
      ['Domestic', 'ANISHA RAULO', '21/11/2026 / 13:26', 'UPI-KRISHNA TRADING COMPANY', '', '274.00', ''],
      ['Domestic', 'ANISHA RAULO', '21/11/2026 / 20:10', 'UPI-ANKW PHARMA RETAIL PRIVAT', '', '470.30', ''],
      ['Domestic', 'ANISHA RAULO', '29/11/2026 / 00:02', 'BPPY PYMT DP2163334LG3', '', '883.00', 'Cr'],
      ['Domestic', 'ANISHA RAULO', '04/12/2026 / 10:12', 'UPI-Gold rush hospital', '', '3,200.00', ''],
    ];
    const parsed = global.ExpenseParser.parseRows(hdfcRows, { account: 'HDFC CC', holder: 'Anisha Raulo' });
    assert.equal(parsed.length, 4);
    assert.equal(parsed[0].date, '2026-11-21');
    assert.equal(parsed[0].type, 'debit');
    assert.equal(parsed[0].amount, 274);
    assert.equal(parsed[2].date, '2026-11-29');
    assert.equal(parsed[2].type, 'credit');
    assert.equal(parsed[2].amount, 883);
    assert.equal(parsed[3].date, '2026-12-04');
    assert.equal(parsed[3].type, 'debit');
    assert.equal(parsed[3].amount, 3200);
  });

  it('parses DBS & IDFC First coordinate-based PDF items including wrapped particulars', () => {
    const dbsPage = [
      { str: 'Transaction Date', x: 50, y: 700 },
      { str: 'Value Date', x: 130, y: 700 },
      { str: 'Details of transaction', x: 210, y: 700 },
      { str: 'Debit', x: 400, y: 700 },
      { str: 'Credit', x: 460, y: 700 },
      { str: 'Balance', x: 520, y: 700 },

      { str: 'Opening Balance', x: 210, y: 680 },
      { str: '5,00,000.00', x: 520, y: 680 },

      { str: '30-Sep-2026', x: 50, y: 660 },
      { str: '30-Sep-2026', x: 130, y: 660 },
      { str: 'CREDIT INTEREST - Saving -881020760311', x: 210, y: 660 },
      { str: '5,057.00', x: 460, y: 660 },
      { str: '5,05,057.00', x: 520, y: 660 },

      { str: 'Closing Balance', x: 210, y: 640 },
      { str: '5,05,057.00', x: 520, y: 640 },
    ];
    const dbsRes = global.ExpenseParser.parsePDFItems([dbsPage], { account: 'DBS Bank', holder: 'Sandeep Raulo' });
    assert.equal(dbsRes.isImageOnly, false);
    assert.equal(dbsRes.transactions.length, 1);
    assert.equal(dbsRes.transactions[0].date, '2026-09-30');
    assert.equal(dbsRes.transactions[0].type, 'credit');
    assert.equal(dbsRes.transactions[0].amount, 5057);

    // IDFC First with 2-line wrapped header ("Transaction" / "Date") and multi-line wrapped Particulars
    const idfcPage = [
      { str: 'Transaction', x: 40, y: 706 },
      { str: 'Date', x: 40, y: 694 },
      { str: 'Value Date', x: 110, y: 700 },
      { str: 'Particulars', x: 180, y: 700 },
      { str: 'Cheque', x: 320, y: 706 },
      { str: 'No', x: 320, y: 694 },
      { str: 'Debit', x: 380, y: 700 },
      { str: 'Credit', x: 440, y: 700 },
      { str: 'Balance', x: 500, y: 700 },

      { str: '06-Nov-2026', x: 40, y: 670 },
      { str: '06-Nov-2026', x: 110, y: 670 },
      { str: 'UPI/DR/667642036435/A', x: 180, y: 670 },
      { str: '14,110.00', x: 380, y: 670 },
      { str: '1,74,813.02', x: 500, y: 670 },
      { str: 'RIHANT /UTIB/arihant/Blin', x: 180, y: 658 },
      { str: 'kit', x: 180, y: 646 },
    ];
    const idfcRes = global.ExpenseParser.parsePDFItems([idfcPage], { account: 'IDFC First Bank', holder: 'Sandeep Raulo' });
    assert.equal(idfcRes.transactions.length, 1);
    assert.equal(idfcRes.transactions[0].amount, 14110);
    assert.equal(idfcRes.transactions[0].type, 'debit');
    assert.ok(idfcRes.transactions[0].narration.includes('Blinkit') || idfcRes.transactions[0].narration.includes('Blin kit'));

    // Self-transfer & BSE clearing rules
    const selfTx = { type: 'debit', narration: 'BIL/NEFT/SANDEEP BH/IDFC BANK LTD' };
    assert.equal(global.ExpenseEngine.categorizeTransaction(selfTx, [], []), 'Self / Family Transfer');
    const bseTx = { type: 'debit', narration: 'ACH/BSE CLEARING LIMITED' };
    assert.equal(global.ExpenseEngine.categorizeTransaction(bseTx, [], []), 'Investment / SIP');

    // Empty / image-only PDF detection
    const imgRes = global.ExpenseParser.parsePDFItems([[]], { account: 'ICICI Bank' });
    assert.equal(imgRes.isImageOnly, true);
    assert.equal(imgRes.transactions.length, 0);

    // SBI Relationship Summary layout (Credit before Debit, Transaction Reference header, DD-MM-YY)
    const sbiPage = [
      { str: 'Date', x: 30, y: 700 },
      { str: 'Transaction Reference', x: 100, y: 700 },
      { str: 'Ref.No./Chq.No.', x: 310, y: 700 },
      { str: 'Credit', x: 400, y: 700 },
      { str: 'Debit', x: 460, y: 700 },
      { str: 'Balance', x: 520, y: 700 },

      { str: '01-10-26', x: 30, y: 670 },
      { str: 'NEFT*ICIC0SF0002*BIZMAP', x: 100, y: 670 },
      { str: '-', x: 310, y: 670 },
      { str: '61850.00', x: 400, y: 670 },
      { str: '0', x: 460, y: 670 },
      { str: '565001.02', x: 520, y: 670 },

      { str: '02-10-26', x: 30, y: 650 },
      { str: 'UPI/DR/734340942240/ANISHA R/HDFC/anisharaul/Extra', x: 100, y: 650 },
      { str: '-', x: 310, y: 650 },
      { str: '0', x: 400, y: 650 },
      { str: '65001.00', x: 460, y: 650 },
      { str: '500000.02', x: 520, y: 650 },
    ];
    const sbiRes = global.ExpenseParser.parsePDFItems([sbiPage], { account: 'SBI', holder: 'Anisha Raulo' });
    assert.equal(sbiRes.transactions.length, 2);
    assert.equal(sbiRes.transactions[0].date, '2026-10-01');
    assert.equal(sbiRes.transactions[0].type, 'credit');
    assert.equal(sbiRes.transactions[0].amount, 61850);
    assert.equal(sbiRes.transactions[1].date, '2026-10-02');
    assert.equal(sbiRes.transactions[1].type, 'debit');
    assert.equal(sbiRes.transactions[1].amount, 65001);
    assert.equal(global.ExpenseEngine.categorizeTransaction(sbiRes.transactions[1], [], ['Anisha Raulo']), 'Self / Family Transfer');

    // OCR plain-text fallback for SBI
    const ocrText = [
      'Date Transaction Reference Ref.No./Chq.No. Credit Debit Balance',
      'Your Opening Balance on 01-10-26: 503151.02',
      '01-10-26 NEFT*ICIC0SF0002*BIZMAP - 61850.00 0 565001.02',
      '02-10-26 UPI/DR/734340942240/ANISHA R/HDFC/anisharaul/Extra - 0 65001.00 500000.02'
    ].join('\n');
    const ocrTxns = global.ExpenseParser.parseOCRTextLines(ocrText, { account: 'SBI', holder: 'Anisha Raulo' });
    assert.equal(ocrTxns.length, 2);
    assert.equal(ocrTxns[0].type, 'credit');
    assert.equal(ocrTxns[0].amount, 61850);
    assert.equal(ocrTxns[1].type, 'debit');
    assert.equal(ocrTxns[1].amount, 65001);

    // Amex CC PDF format (Details + Amount Rs, Month DD prefix, CR on next line)
    const amexPage = [
      { str: '25/12/2026', x: 460, y: 760 },
      { str: 'Details', x: 30, y: 650 },
      { str: 'Foreign Spending', x: 320, y: 650 },
      { str: 'Amount Rs', x: 480, y: 650 },
      { str: 'November 28 PAYMENT RECEIVED. THANK YOU', x: 30, y: 630 },
      { str: '14,950.00', x: 480, y: 630 },
      { str: 'Card Number XXXX-XXXXXX-32001', x: 30, y: 618 },
      { str: 'CR', x: 495, y: 618 },
      { str: 'December 22 RBL*GOLD RUSH PATHLOGY PUNE', x: 30, y: 590 },
      { str: '607.00', x: 480, y: 590 },
      { str: 'New domestic transactions for SANDEEP BHIMO RAULO', x: 30, y: 570 },
      { str: '2,657.00', x: 480, y: 570 },
    ];
    const amexRes = global.ExpenseParser.parsePDFItems([amexPage], { account: 'Amex CC', holder: 'Sandeep Raulo' });
    assert.equal(amexRes.transactions.length, 2);
    assert.equal(amexRes.transactions[0].date, '2026-11-28');
    assert.equal(amexRes.transactions[0].type, 'credit');
    assert.equal(amexRes.transactions[0].amount, 14950);
    assert.equal(amexRes.transactions[1].date, '2026-12-22');
    assert.equal(amexRes.transactions[1].type, 'debit');
    assert.equal(amexRes.transactions[1].amount, 607);
    assert.equal(global.ExpenseEngine.categorizeTransaction(amexRes.transactions[1], [], []), 'Medicines & Health');

    // ICICI Credit Card PDF format (Date1, SerNo., Transaction Details, Intl.# amount, Amount (in`))
    const iciciCCPage = [
      { str: 'Date1', x: 30, y: 500 },
      { str: 'SerNo.', x: 100, y: 500 },
      { str: 'Transaction Details', x: 170, y: 500 },
      { str: 'Reward Points', x: 350, y: 500 },
      { str: 'Intl.# amount', x: 410, y: 500 },
      { str: 'Amount (in`)', x: 480, y: 500 },
      { str: '17/10/2026', x: 30, y: 470 },
      { str: '14387952083', x: 100, y: 470 },
      { str: 'AMAZON PAY IN E COMMERC BANGALORE', x: 170, y: 470 },
      { str: '19', x: 350, y: 470 },
      { str: '664.00', x: 480, y: 470 },
      { str: '01/11/2026', x: 30, y: 450 },
      { str: '14480935500', x: 100, y: 450 },
      { str: 'INFINITY PAYMENT RECEIVED, THANK YOU', x: 170, y: 450 },
      { str: '0', x: 350, y: 450 },
      { str: '2,480.00 CR', x: 480, y: 450 },
    ];
    const iciciCCRes = global.ExpenseParser.parsePDFItems([iciciCCPage], { account: 'ICICI CC', holder: 'Sandeep Raulo' });
    assert.equal(iciciCCRes.transactions.length, 2);
    assert.equal(iciciCCRes.transactions[0].date, '2026-10-17');
    assert.equal(iciciCCRes.transactions[0].type, 'debit');
    assert.equal(iciciCCRes.transactions[0].amount, 664);
    assert.equal(iciciCCRes.transactions[1].date, '2026-11-01');
    assert.equal(iciciCCRes.transactions[1].type, 'credit');
    assert.equal(iciciCCRes.transactions[1].amount, 2480);

    // Scapia Federal CC list-row PDF format
    const scapiaPage = [
      { str: '25-11-2026 · 19:19', x: 30, y: 600 },
      { str: 'Shri Venkateshwara Petroleum', x: 150, y: 600 },
      { str: '₹100.00', x: 450, y: 600 },
      { str: '28-11-2026 · 23:55', x: 30, y: 570 },
      { str: 'Bill payment', x: 150, y: 570 },
      { str: 'Payment', x: 350, y: 570 },
      { str: '+₹20,611.99', x: 450, y: 570 },
      { str: '29-11-2026 · 20:56', x: 30, y: 540 },
      { str: 'Gagan Sweets', x: 150, y: 540 },
      { str: '₹620.00', x: 450, y: 540 },
      { str: '31', x: 520, y: 540 },
    ];
    const scapiaRes = global.ExpenseParser.parsePDFItems([scapiaPage], { account: 'Scapia Federal CC', holder: 'Sandeep Raulo' });
    assert.equal(scapiaRes.transactions.length, 3);
    assert.equal(scapiaRes.transactions[0].date, '2026-11-25');
    assert.equal(scapiaRes.transactions[0].type, 'debit');
    assert.equal(scapiaRes.transactions[0].amount, 100);
    assert.equal(global.ExpenseEngine.categorizeTransaction(scapiaRes.transactions[0], [], []), 'Travel & Fuel');
    assert.equal(scapiaRes.transactions[1].type, 'credit');
    assert.equal(scapiaRes.transactions[1].amount, 20611.99);
    assert.equal(scapiaRes.transactions[2].amount, 620);
    assert.equal(global.ExpenseEngine.categorizeTransaction(scapiaRes.transactions[2], [], []), 'Dining & Food');

    // Amazon Pay History PDF format (3-line cards with integer & decimal amounts)
    const amzPage = [
      { str: 'Amazon Pay Balance', x: 100, y: 700 },
      { str: 'Electricity bill payment', x: 100, y: 685 },
      { str: '₹700 >', x: 450, y: 685 },
      { str: '27 Dec 2026, 07:32 PM', x: 100, y: 670 },

      { str: 'Amazon Pay Balance', x: 100, y: 640 },
      { str: 'Cashback - Amazon Shopping', x: 100, y: 625 },
      { str: '+ ₹40.62 >', x: 450, y: 625 },
      { str: '23 Dec 2026, 11:33 AM', x: 100, y: 610 },

      { str: 'Amazon Pay Balance', x: 100, y: 580 },
      { str: 'Paid on Zepto Marketplace', x: 100, y: 565 },
      { str: '599 >', x: 450, y: 565 },
      { str: '10 Dec 2026, 11:06 AM', x: 100, y: 550 },
    ];
    const amzRes = global.ExpenseParser.parsePDFItems([amzPage], { account: 'Amazon Pay', holder: 'Anisha Raulo' });
    assert.equal(amzRes.transactions.length, 3);
    assert.equal(amzRes.transactions[0].date, '2026-12-27');
    assert.equal(amzRes.transactions[0].type, 'debit');
    assert.equal(amzRes.transactions[0].amount, 700);
    assert.equal(global.ExpenseEngine.categorizeTransaction(amzRes.transactions[0], [], []), 'Utilities & Bills');
    assert.equal(amzRes.transactions[1].date, '2026-12-23');
    assert.equal(amzRes.transactions[1].type, 'credit');
    assert.equal(amzRes.transactions[1].amount, 40.62);
    assert.equal(amzRes.transactions[2].date, '2026-12-10');
    assert.equal(amzRes.transactions[2].amount, 599);
    assert.equal(global.ExpenseEngine.categorizeTransaction(amzRes.transactions[2], [], []), 'Grocery & Vegetables');
  });
});
