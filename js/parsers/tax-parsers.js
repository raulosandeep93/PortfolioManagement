/**
 * tax-parsers.js — Client-side parsers for:
 *   1. Zerodha Tax P&L (XLSX / XLS / CSV) -> stockSTCG, stockLTCG, stockDividends
 *   2. Organization Tax Forecast Sheet (PDF / XLSX / CSV) -> salaryIncome, tdsDeducted, deductionNPS
 *   3. Monthly Salary Slip PDFs -> monthKey (Apr..Mar), gross, tds, nps
 * Exposes: window.TaxParsers
 */
(function (global) {
  'use strict';

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTH_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b[\s,\-\/]*(20\d{2}|\d{2})?/i;

  function cleanNum(val) {
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    if (!val) return 0;
    const s = String(val).trim();
    if (!/^[-(\[]?\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d+)?\s*[\)\]]?$/i.test(s)) return 0;
    const neg = /^\(.*\)$/.test(s) || s.startsWith('-');
    const n = parseFloat(s.replace(/[^0-9.]/g, ''));
    return isNaN(n) ? 0 : (neg ? -n : n);
  }

  function extractLastNumber(text) {
    if (!text) return 0;
    const matches = String(text).match(/[-(\[]?\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?\s*[\)\]]?/gi);
    if (!matches) return 0;
    for (let i = matches.length - 1; i >= 0; i--) {
      const n = cleanNum(matches[i]);
      if (n !== 0) return n;
    }
    return 0;
  }

  function extractNumberInSegment(line, labelRe, preferFirst) {
    const segments = String(line).split('|');
    for (const seg of segments) {
      if (!labelRe.test(seg)) continue;
      // Look only at the portion starting from the matched label
      const m = seg.match(labelRe);
      const tail = m ? seg.slice(m.index + m[0].length) : seg;
      const matches = tail.match(/[-(\[]?\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?\s*[\)\]]?/gi);
      if (matches && matches.length > 0) {
        const nums = matches.map(cleanNum).filter(n => n !== 0);
        if (nums.length > 0) return preferFirst ? nums[0] : nums[nums.length - 1];
      }
      const fallback = extractLastNumber(seg);
      if (fallback !== 0) return fallback;
    }
    return 0;
  }

  async function extractPDFLines(file, password) {
    if (typeof pdfjsLib === 'undefined') throw new Error('PDF.js not loaded');
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer), password: password || '' }).promise;
    const lines = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const rows = new Map();
      for (const item of tc.items) {
        if (!item.str || !item.str.trim()) continue;
        const y = Math.round(item.transform[5] / 3) * 3;
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push({ x: item.transform[4], str: item.str });
      }
      const ys = [...rows.keys()].sort((a, b) => b - a);
      for (const y of ys) {
        const parts = rows.get(y).sort((a, b) => a.x - b.x).map(i => i.str.trim());
        const text = parts.join(' ').replace(/\s+/g, ' ').trim();
        if (text) lines.push(text);
      }
    }
    return lines;
  }

  function sheetToRows(sheet) {
    return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  }

  /* ── 1. Zerodha Tax P&L XLSX / CSV Parser ───────────────────── */
  async function parseZerodhaTaxPnL(file) {
    if (typeof XLSX === 'undefined') throw new Error('SheetJS (XLSX) not loaded');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });

    let stockSTCG = 0;
    let stockLTCG = 0;
    let stockDividends = 0;
    let fnoPnL = 0;
    let summaryFound = false;

    for (const sheetName of wb.SheetNames) {
      const rows = sheetToRows(wb.Sheets[sheetName]);
      const isFnoSheet = /^(f&o|fno|commodity|currency)$/i.test(sheetName.trim());
      for (const row of rows) {
        const cells = row.map(c => String(c ?? '').trim()).filter(Boolean);
        if (cells.length === 0) continue;
        const rowText = cells.join(' ');
        if (/from\s+\d{4}-\d{2}-\d{2}/i.test(rowText)) continue;

        // Summary labels in Zerodha Tax P&L
        if (/short[\s\-]*term(?:\s*capital\s*gain|\s*profit|\s*p&l)?/i.test(rowText) && !/period/i.test(rowText)) {
          const nums = row.map(cleanNum).filter(n => n !== 0);
          if (nums.length > 0 && stockSTCG === 0) {
            stockSTCG = nums[nums.length - 1];
            summaryFound = true;
          }
        } else if (/long[\s\-]*term(?:\s*capital\s*gain|\s*profit|\s*p&l)?/i.test(rowText) && !/period/i.test(rowText)) {
          const nums = row.map(cleanNum).filter(n => n !== 0);
          if (nums.length > 0 && stockLTCG === 0) {
            stockLTCG = nums[nums.length - 1];
            summaryFound = true;
          }
        } else if (/total\s+dividend(?:\s+amount)?|equity\s+dividend/i.test(rowText)) {
          const nums = row.map(cleanNum).filter(n => n !== 0);
          if (nums.length > 0 && stockDividends === 0) {
            stockDividends = Math.abs(nums[nums.length - 1]);
          }
        } else if (isFnoSheet && /(?:options|futures)\s+realized\s+profit/i.test(rowText)) {
          const nums = row.map(cleanNum).filter(n => n !== 0);
          if (nums.length > 0) {
            fnoPnL += nums[nums.length - 1];
            summaryFound = true;
          }
        }
      }
    }

    // Fallback: tradewise sheet summation if no summary rows matched
    if (!summaryFound) {
      for (const sheetName of wb.SheetNames) {
        const rows = sheetToRows(wb.Sheets[sheetName]);
        let hdrIdx = -1;
        let colProfit = -1, colHold = -1, colEntry = -1, colExit = -1;

        for (let i = 0; i < Math.min(25, rows.length); i++) {
          const hdr = rows[i].map(c => String(c ?? '').trim().toLowerCase());
          const pIdx = hdr.findIndex(h => h === 'taxable profit' || h === 'profit' || h === 'realized p&l');
          const sIdx = hdr.findIndex(h => h === 'symbol' || h === 'isin' || h === 'stock name');
          if (pIdx !== -1 && sIdx !== -1) {
            hdrIdx = i;
            colProfit = pIdx;
            colHold = hdr.findIndex(h => h.includes('period') || h.includes('holding'));
            colEntry = hdr.findIndex(h => h.includes('entry') || h.includes('buy date'));
            colExit = hdr.findIndex(h => h.includes('exit') || h.includes('sell date'));
            break;
          }
        }

        if (hdrIdx !== -1) {
          for (let i = hdrIdx + 1; i < rows.length; i++) {
            const r = rows[i];
            const firstCell = String(r[0] ?? '').trim().toLowerCase();
            if (!firstCell || firstCell.startsWith('total')) continue;
            const profit = cleanNum(r[colProfit]);
            if (profit === 0) continue;

            let days = 0;
            if (colHold !== -1) {
              days = cleanNum(r[colHold]);
            } else if (colEntry !== -1 && colExit !== -1) {
              const d1 = new Date(r[colEntry]);
              const d2 = new Date(r[colExit]);
              if (!isNaN(d1) && !isNaN(d2)) days = (d2 - d1) / (1000 * 60 * 60 * 24);
            }
            if (days > 365) stockLTCG += profit;
            else stockSTCG += profit;
          }
        }
      }
    }

    return {
      stockSTCG: Math.round(stockSTCG),
      stockLTCG: Math.round(stockLTCG),
      stockDividends: Math.round(stockDividends),
      fnoPnL: Math.round(fnoPnL),
      filename: file.name,
      summaryFound
    };
  }

  /* ── 2. Organization Tax Forecast Sheet (PDF / XLSX / CSV) ──── */
  async function parseTaxForecastFile(file, password) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    let lines = [];

    if (ext === 'pdf') {
      lines = await extractPDFLines(file, password);
    } else if (typeof XLSX !== 'undefined') {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      for (const s of wb.SheetNames) {
        const rows = sheetToRows(wb.Sheets[s]);
        for (const r of rows) {
          const text = r.map(c => String(c ?? '').trim()).filter(Boolean).join(' ');
          if (text) lines.push(text);
        }
      }
    } else {
      const txt = await file.text();
      lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    }

    let totalGross = 0;
    let totalEarning = 0;
    let taxApplied = 0;
    let tdsSoFar = 0;
    let balancePayable = 0;
    let deductionNPS = 0;
    let deduction80C = 0;
    let deduction80D = 0;

    for (const line of lines) {
      // Total Gross (includes Perks like Employer NPS) vs Total Earning
      if (!totalGross && /\bTOTAL\s+GROSS\b/i.test(line)) {
        const n = extractNumberInSegment(line, /\bTOTAL\s+GROSS\b/i, true);
        if (n > 10000) totalGross = Math.round(n);
      }
      if (!totalEarning && /(?:^|\|)\s*(?:TOTAL\s+EARNING|GROSS\s+SALARY|GROSS\s+EARNINGS|INCOME\s+CHARGEABLE\s+UNDER.*SALARIES)/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:TOTAL\s+EARNING|GROSS\s+SALARY|GROSS\s+EARNINGS|INCOME\s+CHARGEABLE\s+UNDER.*SALARIES)/i, true);
        if (n > 10000) totalEarning = Math.round(n);
      }

      // Full-year projected salary tax (New/Old regime applied)
      if (!taxApplied && /TAX\s+APPLIED\s+AS\s+PER/i.test(line)) {
        const n = extractNumberInSegment(line, /TAX\s+APPLIED\s+AS\s+PER(?:\s+(?:NEW|OLD)\s+REGIME)?/i, true);
        if (n > 0) taxApplied = Math.round(n);
      }
      if (!tdsSoFar && /(?:TAX\s+DEDUCTED\s+AT\s+SOURCE|TOTAL\s+TAX\s+DEDUCTED|TOTAL\s+TDS|TDS\s+DEDUCTED)/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:TAX\s+DEDUCTED\s+AT\s+SOURCE|TOTAL\s+TAX\s+DEDUCTED|TOTAL\s+TDS|TDS\s+DEDUCTED)/i, true);
        if (n > 0) tdsSoFar = Math.round(n);
      }
      if (!balancePayable && /BALANCE\s+TAX\s+PAYABLE/i.test(line)) {
        const n = extractNumberInSegment(line, /BALANCE\s+TAX\s+PAYABLE/i, true);
        if (n > 0) balancePayable = Math.round(n);
      }

      // Employer NPS 80CCD(2) — prefer New Regime or Employer Contribution line
      if (!deductionNPS && /(?:80\s*CCD\s*\(\s*2\s*\).*NEW|NPS\s+EMPLOYER\s+CONTRIBUTION|80\s*CCD\s*\(\s*2\s*\))/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:80\s*CCD\s*\(\s*2\s*\).*?NEW|NPS\s+EMPLOYER\s+CONTRIBUTION|80\s*CCD\s*\(\s*2\s*\))/i, false);
        if (n > 0) deductionNPS = Math.round(n);
      }

      // 80C (PF-DED or Chapter VIA 80C) & 80D
      if (!deduction80C && /(?:\bPF-DED\b|\b80\s*C\b(?!\s*CD))/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:\bPF-DED\b|\b80\s*C\b(?!\s*CD))/i, false);
        if (n > 0) deduction80C = Math.round(n);
      }
      if (!deduction80D && /\b80\s*D\b/i.test(line)) {
        const n = extractNumberInSegment(line, /\b80\s*D\b/i, false);
        if (n > 0) deduction80D = Math.round(n);
      }
    }

    const salaryIncome = totalGross || totalEarning;
    const tdsDeducted = taxApplied || (tdsSoFar + balancePayable) || tdsSoFar;

    return {
      salaryIncome,
      tdsDeducted,
      deductionNPS,
      deduction80C,
      deduction80D,
      filename: file.name
    };
  }

  /* ── 3. Monthly Salary Slip PDF Parser ──────────────────────── */
  async function parseSalarySlipPDF(file, password) {
    const lines = await extractPDFLines(file, password);
    let monthKey = '';
    let gross = 0;
    let tds = 0;
    let nps = 0;

    // Detect month from text or filename
    const searchSources = [...lines.slice(0, 20), file.name];
    for (const src of searchSources) {
      const m = String(src).match(MONTH_RE);
      if (m) {
        const abbr = m[1].slice(0, 3).toLowerCase();
        const found = MONTHS.find(mo => mo.toLowerCase() === abbr);
        if (found) { monthKey = found; break; }
      }
    }

    for (const line of lines) {
      if (!gross && /(?:total\s+earnings|gross\s+earnings|gross\s+pay|gross\s+salary)/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:total\s+earnings|gross\s+earnings|gross\s+pay|gross\s+salary)/i, true);
        if (n > 1000) gross = Math.round(n);
      }
      if (!tds && /(?:income\s+tax|\btds\b|tax\s+deducted)/i.test(line) && !/professional\s+tax/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:income\s+tax|\btds\b|tax\s+deducted)/i, true);
        if (n > 0) tds = Math.round(n);
      }
      if (!nps && /(?:employer\s+nps|nps\s+employer|80\s*ccd)/i.test(line)) {
        const n = extractNumberInSegment(line, /(?:employer\s+nps|nps\s+employer|80\s*ccd)/i, true);
        if (n > 0) nps = Math.round(n);
      }
    }

    return {
      monthKey,
      gross,
      tds,
      nps,
      filename: file.name
    };
  }

  /* ── 4. Dhan Tax / F&O P&L XLSX / CSV Parser ────────────────── */
  async function parseDhanPnL(file) {
    if (typeof XLSX === 'undefined') throw new Error('SheetJS (XLSX) not loaded');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });

    let fnoPnL = 0;
    let stockSTCG = 0;
    let stockLTCG = 0;
    let stockDividends = 0;
    let summaryFound = false;

    for (const sheetName of wb.SheetNames) {
      const rows = sheetToRows(wb.Sheets[sheetName]);
      for (const row of rows) {
        const cells = row.map(c => String(c ?? '').trim()).filter(Boolean);
        if (cells.length === 0) continue;
        const rowText = cells.join(' ');
        const nums = row.map(cleanNum).filter(n => n !== 0);
        if (nums.length === 0) continue;

        if (/(?:f\s*&\s*o|futures\s*(?:&|and)\s*options|non[\s\-]*speculative|\bfno\b)/i.test(rowText) && !/segment|exchange/i.test(rowText)) {
          fnoPnL = nums[nums.length - 1];
          summaryFound = true;
        } else if (/short[\s\-]*term(?:\s*capital\s*gain|\s*profit|\s*p&l)?/i.test(rowText) && !/period/i.test(rowText)) {
          if (stockSTCG === 0) stockSTCG = nums[nums.length - 1];
          summaryFound = true;
        } else if (/long[\s\-]*term(?:\s*capital\s*gain|\s*profit|\s*p&l)?/i.test(rowText) && !/period/i.test(rowText)) {
          if (stockLTCG === 0) stockLTCG = nums[nums.length - 1];
          summaryFound = true;
        } else if (/total\s+dividend|equity\s+dividend/i.test(rowText)) {
          if (stockDividends === 0) stockDividends = Math.abs(nums[nums.length - 1]);
        }
      }
    }

    // Tradewise fallback if no summary rows matched
    if (!summaryFound) {
      for (const sheetName of wb.SheetNames) {
        const rows = sheetToRows(wb.Sheets[sheetName]);
        let hdrIdx = -1;
        let colPnL = -1, colCharges = -1, colSeg = -1, colSym = -1, colHold = -1;

        for (let i = 0; i < Math.min(25, rows.length); i++) {
          const hdr = rows[i].map(c => String(c ?? '').trim().toLowerCase());
          const pIdx = hdr.findIndex(h => h.includes('net p&l') || h.includes('net profit') || h.includes('realized p&l') || h.includes('realised p&l') || h === 'p&l' || h === 'profit/loss' || h === 'profit');
          const sIdx = hdr.findIndex(h => h.includes('symbol') || h.includes('scrip') || h.includes('instrument') || h.includes('contract'));
          if (pIdx !== -1 && sIdx !== -1) {
            hdrIdx = i;
            colPnL = pIdx;
            colSym = sIdx;
            colCharges = hdr.findIndex(h => h.includes('charge') || h.includes('brokerage') || h.includes('tax'));
            colSeg = hdr.findIndex(h => h.includes('segment') || h.includes('exchange') || h.includes('product'));
            colHold = hdr.findIndex(h => h.includes('period') || h.includes('holding'));
            break;
          }
        }

        if (hdrIdx !== -1) {
          for (let i = hdrIdx + 1; i < rows.length; i++) {
            const r = rows[i];
            const sym = String(r[colSym] ?? '').trim();
            if (!sym || /^total/i.test(sym)) continue;
            let pnl = cleanNum(r[colPnL]);
            if (colCharges !== -1 && !/net/i.test(String(rows[hdrIdx][colPnL] ?? ''))) {
              pnl -= Math.abs(cleanNum(r[colCharges]));
            }
            if (pnl === 0) continue;

            const seg = colSeg !== -1 ? String(r[colSeg] ?? '').toUpperCase() : '';
            const isFno = /FNO|F&O|OPT|FUT|DERIVATIVE/i.test(seg) || /\b(?:CE|PE|FUT)\b/i.test(sym) || /FNO/i.test(sheetName);
            if (isFno) {
              fnoPnL += pnl;
            } else {
              const days = colHold !== -1 ? cleanNum(r[colHold]) : 0;
              if (days > 365) stockLTCG += pnl;
              else stockSTCG += pnl;
            }
          }
        }
      }
    }

    return {
      fnoPnL: Math.round(fnoPnL),
      stockSTCG: Math.round(stockSTCG),
      stockLTCG: Math.round(stockLTCG),
      stockDividends: Math.round(stockDividends),
      filename: file.name
    };
  }

  global.TaxParsers = {
    parseZerodhaTaxPnL,
    parseTaxForecastFile,
    parseSalarySlipPDF,
    parseDhanPnL
  };
})(window);
