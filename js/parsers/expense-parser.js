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

  const FULL_MONTHS = {
    january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
    july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
    ...MONTHS
  };

  function parseMonthDayPrefix(str, refYear, refMonth) {
    const m = String(str || '').trim().match(/^([A-Za-z]{3,9})\s+(\d{1,2})(?:\s+(.*))?$/);
    if (!m) return null;
    const mon = FULL_MONTHS[m[1].toLowerCase()];
    if (!mon) return null;
    const day = m[2].padStart(2, '0');
    let year = refYear || new Date().getFullYear();
    if (refMonth && parseInt(mon, 10) > parseInt(refMonth, 10) + 1) {
      year -= 1;
    }
    return { dateISO: `${year}-${mon}-${day}`, rest: (m[3] || '').trim() };
  }

  function cleanAmountCell(val) {
    const tokens = String(val || '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return 0;
    // Drop bare 7+ digit reference/serial numbers (e.g. SerNo 14387952083)
    const filtered = tokens.filter(t => !/^\d{7,}$/.test(t));
    if (filtered.length === 0) return 0;
    // Prefer a token with decimals/commas if multiple tokens landed in the cell
    const decimalTok = [...filtered].reverse().find(t => /\d+\.\d{1,2}/.test(t));
    return cleanNum(decimalTok || filtered.join(' '));
  }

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

    // DD-MMM-YYYY or DD MMM YYYY (also handles DD-MMM-YY)
    const full = String(val).trim();
    m = full.match(/^(\d{1,2})[-\s]([A-Za-z]{3,4})[-\s](\d{2,4})$/) || s.match(/^(\d{1,2})[-\s]([A-Za-z]{3,4})[-\s](\d{2,4})$/);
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
    const limit = Math.min(rows.length, 200);
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      if (!Array.isArray(row)) continue;
      const joined = row.map(normalizeHeader);
      const hasDate = joined.some(c =>
        c === 'date' || c === 'datetime' || c === 'txndate' || c === 'transactiondate' ||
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
        const exact = norm.findIndex(c => c === p);
        if (exact !== -1) return exact;
      }
      for (const p of patterns) {
        if (p.length <= 2) continue;
        const starts = norm.findIndex(c => c.startsWith(p) && c !== 'debitcredit' && c !== 'creditdebit');
        if (starts !== -1) return starts;
      }
      for (const p of patterns) {
        if (p.length <= 2) continue;
        const inc = norm.findIndex(c => c.includes(p) && !c.startsWith('intl') && c !== 'debitcredit' && c !== 'creditdebit');
        if (inc !== -1) return inc;
      }
      return -1;
    };
    return {
      date: findIdx(['transactiondate', 'txndate', 'transdate', 'postingdate', 'datetime', 'date1', 'date', 'valuedate']),
      desc: findIdx(['narration', 'detailsoftransaction', 'transactionreference', 'transactiondetails', 'transactionremarks', 'particulars', 'description', 'details', 'merchant', 'remarks', 'reference']),
      refNo: findIdx(['refno', 'chqno', 'chequeno', 'referenceno', 'serno']),
      rewardPoints: findIdx(['rewardpoints', 'reward', 'points']),
      intlAmount: findIdx(['intlamount', 'foreignspending']),
      debit: findIdx(['withdrawalamt', 'withdrawals', 'withdrawal', 'debitamount', 'debitamt', 'debit', 'deblt', 'deb1t', 'debi', 'dr']),
      credit: findIdx(['depositamt', 'deposits', 'deposit', 'creditamount', 'creditamt', 'credit', 'credlt', 'cred1t', 'credi', 'cr']),
      amount: findIdx(['transactionamount', 'txnamount', 'amount', 'amt']),
      type: (() => {
        const idx = norm.findIndex(c => c === 'drcr' || c === 'crdr' || c === 'debitcredit' || c === 'creditdebit');
        if (idx !== -1) return idx;
        return findIdx(['transactiontype', 'txntype', 'type', 'indicator']);
      })(),
      valueDate: findIdx(['valuedate']),
      balance: findIdx(['balance', 'closingbalance', 'availablebalance']),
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
    // cellDates: false prevents SheetJS from misinterpreting DD-MM-YYYY strings as MM-DD-YYYY
    const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });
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
      // raw: true + cellDates: false keeps DD-MM-YYYY strings untouched for parseDateISO
      const wb = XLSX.read(text, { type: 'string', raw: true, cellDates: false });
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

  /**
   * Coordinate-aware PDF table parser.
   * Accepts an array of pages, where each page is an array of { str, x, y } items.
   * Handles multi-line wrapped particulars (IDFC First, ICICI) and separate Debit/Credit columns (DBS, IDFC, ICICI).
   */
  function parsePDFItems(pagesItems, meta = {}) {
    const allItemsCount = (pagesItems || []).reduce((sum, p) => sum + (p ? p.length : 0), 0);
    if (allItemsCount === 0) return { transactions: [], isImageOnly: true };

    const account = meta.account || 'Bank / Card';
    const holder = meta.holder || '';
    const isCreditCard = Boolean(meta.isCreditCard || /\b(cc|card|amex|scapia)\b/i.test(account));

    let activeCols = null;
    let activeCenters = null;
    const rawTxRows = [];
    let currentTx = null;

    // Infer statement reference year/month (for Amex "November 28" / "December 22" dates without year)
    let refYear = new Date().getFullYear();
    let refMonth = null;
    const flatText = (pagesItems || []).slice(0, 2).flat().map(i => i.str).join(' ');
    const stmtDateMatch = flatText.match(/\b(\d{2})\/(\d{2})\/(20\d{2})\b/);
    if (stmtDateMatch) {
      refMonth = stmtDateMatch[2];
      refYear = parseInt(stmtDateMatch[3], 10);
    } else {
      const yrMatch = flatText.match(/\b(20\d{2})\b/);
      if (yrMatch) refYear = parseInt(yrMatch[1], 10);
    }

    const groupRows = (items) => {
      const yTol = meta.isOCR ? 7 : 5;
      const sorted = [...items].filter(it => it && String(it.str || '').trim() !== '').sort((a, b) => {
        if (Math.abs(b.y - a.y) > yTol) return b.y - a.y; // top-to-bottom (higher y first in PDF coords)
        return a.x - b.x;
      });
      const rows = [];
      for (const it of sorted) {
        const last = rows[rows.length - 1];
        if (last && Math.abs(last.y - it.y) <= yTol) {
          last.items.push(it);
        } else {
          rows.push({ y: it.y, items: [it] });
        }
      }
      rows.forEach(r => r.items.sort((a, b) => a.x - b.x));
      return rows;
    };

    const detectHeaderInRow = (rowItems) => {
      // Merge nearby horizontal words that form a single multi-word header (e.g. "Transaction" + "Reference")
      const merged = [];
      for (const it of rowItems) {
        const prev = merged[merged.length - 1];
        const prevEnd = prev ? (prev.xEnd ?? (prev.x + prev.str.length * 4.5)) : 0;
        if (prev && (it.x - prevEnd) < 18 && Math.abs(it.y - prev.y) <= 8) {
          prev.str = prev.str + ' ' + it.str;
          prev.xEnd = it.xEnd ?? (it.x + it.str.length * 4.5);
        } else {
          merged.push({ ...it, xEnd: it.xEnd ?? (it.x + it.str.length * 4.5) });
        }
      }

      const texts = merged.map(it => it.str);
      const norm = texts.map(normalizeHeader);
      const hasDate = norm.some(c => c === 'date' || /^date\d+$/.test(c) || c.includes('transactiondate') || c.includes('txndate'));
      const hasDesc = norm.some(c => c.includes('particular') || c.includes('detail') || c.includes('narration') || c.includes('description') || c.includes('remark') || c.includes('reference'));
      const hasAmt = norm.some(c => c.includes('debit') || c.includes('credit') || c.includes('withdrawal') || c.includes('deposit') || c.includes('amount'));
      const isAmexHeader = norm.includes('details') && norm.some(c => c.includes('amount'));
      if ((!hasDate && !isAmexHeader) || (!hasDesc && !hasAmt)) return null;

      const cols = mapColumns(texts);
      if (cols.date === -1 && !isAmexHeader) return null;
      const centers = {};
      for (const [k, idx] of Object.entries(cols)) {
        if (idx !== -1 && merged[idx]) {
          const item = merged[idx];
          const isNumericCol = (k === 'debit' || k === 'credit' || k === 'amount' || k === 'balance');
          centers[k] = isNumericCol ? (item.x + (item.xEnd ?? item.x)) / 2 : item.x;
        }
      }
      // If OCR missed "Debit" between "Credit" and "Balance" (or "Credit" before "Debit"), infer its midpoint
      if (centers.credit != null && centers.debit == null && centers.balance != null && (centers.balance - centers.credit) > 70) {
        centers.debit = (centers.credit + centers.balance) / 2;
      }
      return { cols, centers };
    };

    const assignToCol = (it, centers) => {
      const itemLeft = it.x;
      const itemCenter = (it.xCenter != null) ? it.xCenter : ((it.x + (it.xEnd ?? it.x)) / 2);
      // If item is clearly inside the Date column's left band (before desc starts), assign to date;
      // otherwise never let wide narration text fall back into Date.
      let bestKey = null;
      let bestDist = Infinity;
      for (const [k, cx] of Object.entries(centers)) {
        const isNumericCol = (k === 'debit' || k === 'credit' || k === 'amount' || k === 'balance');
        const refX = isNumericCol ? itemCenter : itemLeft;
        const d = Math.abs(refX - cx);
        if (d < bestDist) {
          bestDist = d;
          bestKey = k;
        }
      }
      if (bestKey === 'date' && centers.desc != null && itemLeft >= centers.desc - 15) {
        return 'desc';
      }
      return bestKey;
    };

    const isBoilerplateRow = (joined) => {
      return /^(opening balance|closing balance|b\/f|total:|page \d+ of \d+|\*\*\* end|------- end|registered office|statement of transactions|important message|new domestic transactions|new international transactions|# international spends|sl\.?\s*no\b)/i.test(joined.trim());
    };

    for (const pageItems of (pagesItems || [])) {
      const rows = groupRows(pageItems || []);
      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx];
        const joined = row.items.map(i => i.str).join(' ').trim();
        if (!joined) continue;

        let hdr = detectHeaderInRow(row.items);
        if (!hdr && rIdx + 1 < rows.length && Math.abs(row.y - rows[rIdx + 1].y) <= 18) {
          // Handle 2-line wrapped PDF table headers (e.g. IDFC First: "Transaction" / "Date" alongside "Value Date | Particulars | Debit | Credit")
          const mergedItems = [...row.items, ...rows[rIdx + 1].items].sort((a, b) => a.x - b.x);
          hdr = detectHeaderInRow(mergedItems);
          if (hdr) {
            rIdx++; // consume the second header line
          }
        }
        if (hdr) {
          activeCols = hdr.cols;
          activeCenters = hdr.centers;
          currentTx = null;
          continue;
        }
        if (!activeCols || !activeCenters) continue;
        if (isBoilerplateRow(joined)) {
          currentTx = null;
          continue;
        }

        // Map row items into columns
        const buckets = { date: [], valueDate: [], desc: [], refNo: [], rewardPoints: [], intlAmount: [], debit: [], credit: [], amount: [], type: [], balance: [] };
        for (const it of row.items) {
          const colKey = assignToCol(it, activeCenters);
          if (colKey && buckets[colKey]) buckets[colKey].push(it.str.trim());
        }

        const dateStr = buckets.date[0] || buckets.date.join(' ').trim();
        let dateISO = parseDateISO(dateStr);
        let narrationText = buckets.desc.join(' ').replace(/\s+/g, ' ').trim();

        // Amex PDF format: date ("November 28") is inside the Details column
        if (!dateISO && activeCols.date === -1 && narrationText) {
          const md = parseMonthDayPrefix(narrationText, refYear, refMonth);
          if (md) {
            dateISO = md.dateISO;
            narrationText = md.rest;
          }
        }

        if (dateISO) {
          // New transaction row
          const drVal = Math.abs(cleanAmountCell(buckets.debit.join(' ')));
          const crVal = Math.abs(cleanAmountCell(buckets.credit.join(' ')));
          const amtStr = buckets.amount.join(' ');
          const amtRaw = cleanAmountCell(amtStr);

          let amount = 0;
          let type = 'debit';
          if (drVal > 0) { amount = drVal; type = 'debit'; }
          else if (crVal > 0) { amount = crVal; type = 'credit'; }
          else if (amtRaw !== 0) {
            amount = Math.abs(amtRaw);
            const hasCr = /\bCR\b/i.test(amtStr);
            type = hasCr ? 'credit' : (isCreditCard ? (amtRaw < 0 ? 'credit' : 'debit') : (amtRaw < 0 ? 'debit' : 'credit'));
          }

          currentTx = {
            date: dateISO,
            month: dateISO.slice(0, 7),
            narration: narrationText,
            amount: Math.round(amount * 100) / 100,
            type,
            account,
            holder,
            isCreditCard,
          };
          if (currentTx.amount > 0) {
            rawTxRows.push(currentTx);
          } else {
            currentTx._pending = true;
          }
        } else if (currentTx) {
          // Check if CR appears on the continuation line (e.g. Amex "PAYMENT RECEIVED. THANK YOU" -> next line "CR")
          if (/\bCR\b/i.test(buckets.amount.join(' '))) {
            currentTx.type = 'credit';
          }
          // Continuation line for wrapped Particulars (e.g. IDFC First / ICICI / Amex Card Number)
          const extraDesc = buckets.desc.join(' ').trim();
          if (extraDesc && !/^card number\b/i.test(extraDesc)) {
            currentTx.narration = (currentTx.narration + ' ' + extraDesc).replace(/\s+/g, ' ').trim();
          }
          if (currentTx._pending) {
            const drVal = Math.abs(cleanNum(buckets.debit.join(' ')));
            const crVal = Math.abs(cleanNum(buckets.credit.join(' ')));
            if (drVal > 0 || crVal > 0) {
              currentTx.amount = Math.round((drVal > 0 ? drVal : crVal) * 100) / 100;
              currentTx.type = drVal > 0 ? 'debit' : 'credit';
              delete currentTx._pending;
              rawTxRows.push(currentTx);
            }
          }
        }
      }
    }

    const transactions = rawTxRows.map(tx => {
      tx.narration = tx.narration || '(No description)';
      tx.id = makeHash(tx);
      return tx;
    });

    // Scapia Federal CC list-row fallback (no table header; each row starts with "DD-MM-YYYY · HH:MM ... ₹amount")
    if (transactions.length === 0) {
      const scapiaTxns = [];
      const scapiaRe = /^(\d{2}-\d{2}-\d{4})\s*(?:[·•.\-]\s*)?\d{2}:\d{2}\s+(.+?)\s+(\+?₹\s*[\d,]+\.\d{1,2})(?:\s+\d+)?$/;
      for (const pageItems of (pagesItems || [])) {
        const rows = groupRows(pageItems || []);
        for (const row of rows) {
          const joined = row.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
          const m = joined.match(scapiaRe);
          if (!m) continue;
          const dateISO = parseDateISO(m[1]);
          if (!dateISO) continue;
          const amtToken = m[3];
          const isCredit = amtToken.startsWith('+') || /\b(refund|payment)\b/i.test(m[2]);
          const amount = Math.abs(cleanNum(amtToken));
          if (amount <= 0) continue;
          const narration = m[2].replace(/\s+\b(Refund|Payment)\b\s*$/i, '').trim();
          const tx = {
            date: dateISO,
            month: dateISO.slice(0, 7),
            narration: narration || '(No description)',
            amount: Math.round(amount * 100) / 100,
            type: isCredit ? 'credit' : 'debit',
            account,
            holder,
            isCreditCard: true,
          };
          tx.id = makeHash(tx);
          scapiaTxns.push(tx);
        }
      }
      if (scapiaTxns.length > 0) {
        return { transactions: scapiaTxns, isImageOnly: false };
      }

      // Amazon Pay History PDF fallback (3-line cards: Method / Title + [+]₹Amount / [Credited on:] DD MMM YYYY, HH:MM AM|PM)
      const amzTxns = [];
      const amzDateRe = /^(?:Credited on:\s*)?(\d{1,2}\s+[A-Za-z]{3,4}\s+20\d{2})(?:\b|,|$)/i;
      const amzAmtSymbolRe = /(\+\s*)?(?:₹|Rs\.?)\s*([\d,]+(?:\.\d{1,2})?)\s*[>›»]?$/i;
      const amzAmtTrailRe = /(\+\s*)?([\d,]+(?:\.\d{1,2})?)\s*[>›»]?$/;
      const amzMethodRe = /^(Amazon Pay Balance|Amazon Pay Credit card|Amazon Pay UPI|Amazon Pay Later)$/i;

      for (const pageItems of (pagesItems || [])) {
        const rows = groupRows(pageItems || []);
        const lineTexts = rows.map(r => r.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim());
        for (let i = 0; i < lineTexts.length; i++) {
          const dm = lineTexts[i].match(amzDateRe);
          if (!dm) continue;
          const dateISO = parseDateISO(dm[1]);
          if (!dateISO) continue;

          // Look 1-3 lines above for the title + amount, and optionally the payment method
          let titleLine = '';
          let amtMatch = null;
          let methodLine = '';
          for (let back = 1; back <= 3 && (i - back) >= 0; back++) {
            const prev = lineTexts[i - back];
            if (!prev || amzDateRe.test(prev)) continue;
            if (!amtMatch) {
              const am = prev.match(amzAmtSymbolRe) || prev.match(amzAmtTrailRe);
              if (am) {
                const candidate = Math.abs(cleanNum(am[2]));
                if (candidate > 0) {
                  amtMatch = am;
                  titleLine = prev.slice(0, am.index).replace(/[>›»]\s*$/, '').trim();
                  continue;
                }
              }
            }
            if (amzMethodRe.test(prev)) {
              methodLine = prev;
              break;
            }
            if (!titleLine) {
              titleLine = prev.replace(/[>›»]\s*$/, '').trim();
            }
          }
          if (!amtMatch) continue;
          const amount = Math.abs(cleanNum(amtMatch[2]));
          if (amount <= 0) continue;
          const isCredit = Boolean(amtMatch[1]) || /\b(cashback|refund)\b/i.test(titleLine);
          const narration = methodLine ? `${titleLine || 'Amazon Pay'} (${methodLine})` : (titleLine || 'Amazon Pay');

          const tx = {
            date: dateISO,
            month: dateISO.slice(0, 7),
            narration,
            amount: Math.round(amount * 100) / 100,
            type: isCredit ? 'credit' : 'debit',
            account,
            holder,
            isCreditCard: /credit card/i.test(methodLine),
          };
          tx.id = makeHash(tx);
          amzTxns.push(tx);
        }
      }
      if (amzTxns.length > 0) {
        return { transactions: amzTxns, isImageOnly: false };
      }
    }

    return { transactions, isImageOnly: false };
  }

  async function parsePDFFile(file, meta = {}, password = '') {
    if (typeof pdfjsLib === 'undefined') {
      throw new Error('PDF.js library is not loaded.');
    }
    const buf = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: buf, password: password || undefined });
    const pdf = await loadingTask.promise;
    const pagesItems = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const items = (tc.items || []).map(it => {
        const x = it.transform ? it.transform[4] : 0;
        const y = it.transform ? it.transform[5] : 0;
        const w = it.width || (String(it.str || '').length * 4.5);
        return {
          str: it.str || '',
          x,
          xEnd: x + w,
          xCenter: x + w / 2,
          y,
        };
      });
      pagesItems.push(items);
    }
    return parsePDFItems(pagesItems, meta);
  }

  /**
   * Fallback line-by-line parser for OCR plain text when word bounding boxes
   * don't align cleanly with table headers.
   */
  function parseOCRTextLines(fullText, meta = {}) {
    const lines = String(fullText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const account = meta.account || 'Bank / Card';
    const holder = meta.holder || '';
    const isCreditCard = Boolean(meta.isCreditCard || /\b(cc|card|amex|scapia)\b/i.test(account));

    let creditBeforeDebit = false;
    for (const l of lines) {
      if (/\bcredit\b/i.test(l) && /\bdebit\b/i.test(l)) {
        creditBeforeDebit = l.toLowerCase().indexOf('credit') < l.toLowerCase().indexOf('debit');
        break;
      }
      if (/\bdeposit/i.test(l) && /\bwithdrawal/i.test(l)) {
        creditBeforeDebit = l.toLowerCase().indexOf('deposit') < l.toLowerCase().indexOf('withdrawal');
        break;
      }
    }

    const txns = [];
    let current = null;
    const dateStartRe = /^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-\s][A-Za-z]{3,4}[-\s]\d{2,4})\s+(.+)$/;

    for (const line of lines) {
      if (/^(your opening balance|your closing balance|opening balance|closing balance|\*all dates|contents of this statement)/i.test(line)) {
        current = null;
        continue;
      }
      const m = line.match(dateStartRe);
      if (m) {
        const dateISO = parseDateISO(m[1]);
        if (!dateISO) continue;
        const rest = m[2];
        // Extract trailing numeric tokens (e.g., Credit, Debit, Balance or Amount, Balance)
        const nums = [];
        const numRe = /(?:^|\s)([\d,]+\.\d{1,2}|0)(?=\s|$)/g;
        let nm;
        let firstNumIdx = rest.length;
        while ((nm = numRe.exec(rest)) !== null) {
          if (nums.length === 0) firstNumIdx = nm.index;
          nums.push(cleanNum(nm[1]));
        }
        const narration = rest.slice(0, firstNumIdx).replace(/\s+-\s*$/, '').trim();
        let amount = 0;
        let type = 'debit';
        if (nums.length >= 3) {
          // 3 numbers: [col1, col2, balance]
          const c1 = Math.abs(nums[nums.length - 3]);
          const c2 = Math.abs(nums[nums.length - 2]);
          if (creditBeforeDebit) {
            if (c1 > 0) { amount = c1; type = 'credit'; }
            else if (c2 > 0) { amount = c2; type = 'debit'; }
          } else {
            if (c1 > 0) { amount = c1; type = 'debit'; }
            else if (c2 > 0) { amount = c2; type = 'credit'; }
          }
        } else if (nums.length === 2) {
          const val = nums[0];
          if (val !== 0) {
            amount = Math.abs(val);
            type = isCreditCard ? (val < 0 ? 'credit' : 'debit') : (val < 0 ? 'debit' : 'credit');
          }
        }
        if (amount > 0) {
          current = {
            date: dateISO,
            month: dateISO.slice(0, 7),
            narration: narration || '(No description)',
            amount: Math.round(amount * 100) / 100,
            type,
            account,
            holder,
            isCreditCard,
          };
          txns.push(current);
        }
      } else if (current && !/^(page\s+\d+|sbi|relationship summary)/i.test(line)) {
        current.narration = (current.narration + ' ' + line).replace(/\s+/g, ' ').trim();
      }
    }

    return txns.map(tx => {
      tx.id = makeHash(tx);
      return tx;
    });
  }

  async function parsePDFFileWithOCR(file, meta = {}, password = '', onProgress = null) {
    if (typeof pdfjsLib === 'undefined') throw new Error('PDF.js library is not loaded.');
    if (typeof Tesseract === 'undefined') throw new Error('Tesseract.js OCR library is not loaded.');
    if (typeof document === 'undefined') throw new Error('Canvas OCR requires a browser environment.');

    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf, password: password || undefined }).promise;
    const pagesItems = [];
    const allTexts = [];

    for (let p = 1; p <= pdf.numPages; p++) {
      if (onProgress) onProgress(`Running client-side OCR on page ${p} of ${pdf.numPages}...`);
      const page = await pdf.getPage(p);
      const scale = 2.0;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;

      // Request blocks: true explicitly for Tesseract.js v5
      const result = await Tesseract.recognize(canvas, 'eng', {}, { blocks: true });
      const data = (result && result.data) ? result.data : {};
      if (data.text) allTexts.push(data.text);
      let words = Array.isArray(data.words) ? data.words : [];
      if (words.length === 0 && Array.isArray(data.blocks)) {
        words = data.blocks.flatMap(b =>
          (b.paragraphs || []).flatMap(p =>
            (p.lines || []).flatMap(l => l.words || [])
          )
        );
      }
      const items = words
        .filter(w => w && String(w.text || '').trim() !== '' && w.bbox)
        .map(w => ({
          str: w.text,
          x: w.bbox.x0 / scale,
          xEnd: w.bbox.x1 / scale,
          xCenter: ((w.bbox.x0 + w.bbox.x1) / 2) / scale,
          y: (canvas.height - ((w.bbox.y0 + w.bbox.y1) / 2)) / scale,
        }));
      pagesItems.push(items);
    }

    let parsed = parsePDFItems(pagesItems, { ...meta, isOCR: true });
    if ((!parsed.transactions || parsed.transactions.length === 0) && allTexts.length > 0) {
      const textTxns = parseOCRTextLines(allTexts.join('\n'), meta);
      if (textTxns.length > 0) {
        parsed = { transactions: textTxns, isImageOnly: false };
      }
    }
    parsed.usedOCR = true;
    return parsed;
  }

  global.ExpenseParser = {
    parseRows,
    parseWorkbookBuffer,
    parseCSVText,
    parsePDFItems,
    parsePDFFile,
    parsePDFFileWithOCR,
    parseOCRTextLines,
    parseDateISO,
    cleanNum,
  };
})(window);
