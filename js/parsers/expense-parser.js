/**
 * expense-parser.js — Bank & Credit Card Statement Parser (CSV / XLSX / XLS)
 * Supports Indian Savings Banks (ICICI, IDFC First, DBS, SBI, HDFC, etc.)
 * and Credit Cards (Amex, ICICI, Scapia Federal, HDFC, IndusInd, etc.).
 */
(function (global) {
  'use strict';

  const MONTHS = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12'
  };

  function cleanNum(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val === null || val === undefined) return 0;
    let s = String(val).trim();
    if (!s || s === '-' || s === '--') return 0;
    let neg = false;
    if (/^\(.*\)$/.test(s)) {
      neg = true;
      s = s.slice(1, -1);
    }
    s = s.replace(/[₹$,\s]/g, '').replace(/(CR|DR)$/i, '');
    const n = parseFloat(s);
    if (!Number.isFinite(n)) return 0;
    return neg ? -Math.abs(n) : n;
  }

  function parseDateISO(val) {
    if (val === null || val === undefined || val === '') return '';
    if (val instanceof Date && !isNaN(val.getTime())) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    // Excel serial date
    if (typeof val === 'number' && val > 20000 && val < 80000) {
      const utcDays = Math.floor(val - 25569);
      const dt = new Date(utcDays * 86400 * 1000);
      if (!isNaN(dt.getTime())) {
        const y = dt.getUTCFullYear();
        const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const d = String(dt.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    }
    const s = String(val).trim().split(/\s+/)[0];
    // YYYY-MM-DD or YYYY/MM/DD
    let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;

    // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) {
      const year = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${year}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    }

    // DD-MMM-YYYY or DD MMM YYYY
    const full = String(val).trim();
    m = full.match(/^(\d{1,2})[-\s]([A-Za-z]{3,4})[-\s](\d{2,4})$/);
    if (m) {
      const mon = MONTHS[m[2].toLowerCase()];
      if (mon) {
        const year = m[3].length === 2 ? `20${m[3]}` : m[3];
        return `${year}-${mon}-${m[1].padStart(2, '0')}`;
      }
    }
    return '';
  }

  function normalizeHeader(h) {
    return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function findHeaderRow(rows) {
    const limit = Math.min(rows.length, 40);
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      if (!Array.isArray(row)) continue;
      const joined = row.map(normalizeHeader);
      const hasDate = joined.some(c =>
        c === 'date' || c === 'txndate' || c === 'transactiondate' ||
        c === 'valuedate' || c === 'postingdate' || c === 'transdate'
      );
      const hasDesc = joined.some(c =>
        c.includes('narration') || c.includes('description') || c.includes('particular') ||
        c.includes('remark') || c.includes('detail') || c.includes('merchant')
      );
      const hasAmt = joined.some(c =>
        c.includes('amount') || c.includes('withdrawal') || c.includes('debit') ||
        c.includes('deposit') || c.includes('credit')
      );
      if (hasDate && (hasDesc || hasAmt)) return i;
    }
    return -1;
  }

  function mapColumns(headerRow) {
    const norm = headerRow.map(normalizeHeader);
    const findIdx = (patterns) => {
      for (const p of patterns) {
        const idx = norm.findIndex(c => c === p || (p.length > 2 && c.includes(p)));
        if (idx !== -1) return idx;
      }
      return -1;
    };
    return {
      date: findIdx(['transactiondate', 'txndate', 'transdate', 'postingdate', 'date', 'valuedate']),
      desc: findIdx(['narration', 'transactionremarks', 'particulars', 'description', 'details', 'merchant', 'remarks']),
      debit: findIdx(['withdrawalamt', 'withdrawal', 'debitamount', 'debitamt', 'debit', 'dr']),
      credit: findIdx(['depositamt', 'deposit', 'creditamount', 'creditamt', 'credit', 'cr']),
      amount: findIdx(['transactionamount', 'txnamount', 'amount', 'amt']),
      type: findIdx(['drcr', 'crdr', 'transactiontype', 'txntype', 'type', 'indicator']),
    };
  }

  function makeHash(tx) {
    const raw = `${tx.date}|${tx.amount.toFixed(2)}|${tx.type}|${tx.narration.toLowerCase().slice(0, 80)}|${tx.account}`;
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'tx_' + (h >>> 0).toString(36);
  }

  function parseRows(rows, meta = {}) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const headerIdx = findHeaderRow(rows);
    if (headerIdx === -1) return [];

    const cols = mapColumns(rows[headerIdx]);
    if (cols.date === -1) return [];

    const account = meta.account || 'Bank / Card';
    const holder = meta.holder || '';
    const isCreditCard = Boolean(meta.isCreditCard || /\b(cc|card|amex|scapia)\b/i.test(account));

    const results = [];
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const r = rows[i];
      if (!Array.isArray(r) || r.every(cell => cell === '' || cell === null || cell === undefined)) continue;

      const dateISO = parseDateISO(r[cols.date]);
      if (!dateISO) continue;

      const narration = cols.desc !== -1 ? String(r[cols.desc] || '').trim().replace(/\s+/g, ' ') : '';
      if (!narration && cols.desc !== -1) continue;

      let amount = 0;
      let type = 'debit';

      if (cols.debit !== -1 || cols.credit !== -1) {
        const drVal = cols.debit !== -1 ? Math.abs(cleanNum(r[cols.debit])) : 0;
        const crVal = cols.credit !== -1 ? Math.abs(cleanNum(r[cols.credit])) : 0;
        if (drVal > 0) {
          amount = drVal;
          type = 'debit';
        } else if (crVal > 0) {
          amount = crVal;
          type = 'credit';
        } else {
          continue;
        }
      } else if (cols.amount !== -1) {
        const rawCell = String(r[cols.amount] ?? '').trim();
        const rawNum = cleanNum(r[cols.amount]);
        if (rawNum === 0) continue;

        const typeCell = cols.type !== -1 ? String(r[cols.type] || '').trim().toUpperCase() : '';
        const hasCrSuffix = /\bCR$/i.test(rawCell) || typeCell === 'CR' || typeCell === 'CREDIT' || typeCell === 'C';
        const hasDrSuffix = /\bDR$/i.test(rawCell) || typeCell === 'DR' || typeCell === 'DEBIT' || typeCell === 'D';

        if (hasCrSuffix) {
          type = 'credit';
          amount = Math.abs(rawNum);
        } else if (hasDrSuffix) {
          type = 'debit';
          amount = Math.abs(rawNum);
        } else if (isCreditCard) {
          // On most CC exports (Amex, HDFC, ICICI, Scapia), purchases are positive and payments/refunds are negative
          if (rawNum < 0) {
            type = 'credit';
            amount = Math.abs(rawNum);
          } else {
            type = 'debit';
            amount = rawNum;
          }
        } else {
          // Bank statement single-amount convention: negative = debit, positive = credit
          if (rawNum < 0) {
            type = 'debit';
            amount = Math.abs(rawNum);
          } else {
            type = 'credit';
            amount = rawNum;
          }
        }
      } else {
        continue;
      }

      const tx = {
        date: dateISO,
        month: dateISO.slice(0, 7),
        narration: narration || '(No description)',
        amount: Math.round(amount * 100) / 100,
        type,
        account,
        holder,
        isCreditCard,
      };
      tx.id = makeHash(tx);
      results.push(tx);
    }
    return results;
  }

  function parseWorkbookBuffer(arrayBuffer, meta = {}) {
    if (typeof XLSX === 'undefined') {
      throw new Error('SheetJS (XLSX) library is not loaded.');
    }
    const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: true });
    let all = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
      const parsed = parseRows(rows, meta);
      if (parsed.length > 0) {
        all = all.concat(parsed);
      }
    }
    return all;
  }

  function parseCSVText(text, meta = {}) {
    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.read(text, { type: 'string', cellDates: true });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
      return parseRows(rows, meta);
    }
    // Lightweight fallback CSV splitter for Node/unit tests without SheetJS
    const lines = String(text || '').split(/\r?\n/).filter(Boolean);
    const rows = lines.map(line => {
      const out = [];
      let cur = '';
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          inQ = !inQ;
        } else if (ch === ',' && !inQ) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    });
    return parseRows(rows, meta);
  }

  global.ExpenseParser = {
    parseRows,
    parseWorkbookBuffer,
    parseCSVText,
    parseDateISO,
    cleanNum,
  };
})(window);
