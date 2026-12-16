/**
 * Birikim Kasası — Akıllı Not Defteri (.txt), CSV ve JSON İçe/Dışa Aktarım Motoru
 *
 * Örnek desteklenen serbest not satırları:
 *   23 mart 2026 16.28 gram 100 bin
 *   22 Temmuz 2026 3,79 gram 24 bin
 *   24 kasım 5.03 gram 30 bin
 *   10 haziran 2026 500 dolar 25.5 bin
 *   12 temmuz 2026 300 euro 55.20 tl den
 *   15 ağustos 2026 4 çeyrek 40 bin
 *   20 eylül 2026 200 dolar 10.5 bin sattım
 */

const LedgerIO = (() => {
  const MONTHS_TR = {
    ocak: 1,
    oca: 1,
    subat: 2,
    sub: 2,
    mart: 3,
    mar: 3,
    nisan: 4,
    nis: 4,
    mayis: 5,
    may: 5,
    haziran: 6,
    haz: 6,
    temmuz: 7,
    tem: 7,
    agustos: 8,
    agu: 8,
    eylul: 9,
    eyl: 9,
    ekim: 10,
    eki: 10,
    kasim: 11,
    kas: 11,
    aralik: 12,
    ara: 12,
  };

  function foldTR(str) {
    return String(str || "")
      .replace(/İ/g, "i")
      .replace(/I/g, "i")
      .replace(/ı/g, "i")
      .toLowerCase()
      .replace(/ş/g, "s")
      .replace(/ğ/g, "g")
      .replace(/ü/g, "u")
      .replace(/ö/g, "o")
      .replace(/ç/g, "c");
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toISODate(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  function parseFlexibleNumber(raw) {
    let s = String(raw || "").trim().replace(/\s+/g, "");
    if (!s) return NaN;
    // Handle both "." and ","
    if (s.includes(",") && s.includes(".")) {
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
        s = s.replace(/\./g, "").replace(",", ".");
      } else {
        s = s.replace(/,/g, "");
      }
    } else if (s.includes(",")) {
      // Single comma: if 3 digits after comma and >= 1 digit before AND multiple commas, thousands; else decimal
      const parts = s.split(",");
      if (parts.length > 2) {
        s = s.replace(/,/g, "");
      } else {
        s = s.replace(",", ".");
      }
    } else if (s.includes(".")) {
      const parts = s.split(".");
      if (parts.length > 2) {
        // e.g. 1.250.000
        s = s.replace(/\./g, "");
      } else if (parts[1].length === 3 && Number(parts[0]) >= 1 && parts[0].length <= 3) {
        // Ambiguous: e.g., "100.000" -> thousands (100000), whereas "1.500" -> could be 1500
        // If >= 10 before dot and 3 digits after (e.g., 25.000, 100.000), definitely thousands
        if (parts[0].length >= 2 || parts[1] === "000") {
          s = parts[0] + parts[1];
        }
      }
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  // Extract date from start or anywhere in normalized line, returning { iso, yearSeen, rest }
  function extractDate(foldedLine, fallbackYear) {
    // 1. ISO format YYYY-MM-DD
    let m = foldedLine.match(/\b(20\d{2}|19\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/);
    if (m) {
      const iso = toISODate(m[1], m[2], m[3]);
      if (iso) {
        return {
          iso,
          yearSeen: Number(m[1]),
          rest: foldedLine.replace(m[0], " "),
        };
      }
    }

    // 2. DD.MM.YYYY or DD/MM/YYYY
    m = foldedLine.match(/\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2}|19\d{2})\b/);
    if (m) {
      const iso = toISODate(m[3], m[2], m[1]);
      if (iso) {
        return {
          iso,
          yearSeen: Number(m[3]),
          rest: foldedLine.replace(m[0], " "),
        };
      }
    }

    // 3. Turkish named month: "23 mart 2026" or "24 kasim"
    const monthNames = Object.keys(MONTHS_TR).join("|");
    const trDateRe = new RegExp(`\\b(\\d{1,2})\\s+(${monthNames})(?:\\s+(20\\d{2}|19\\d{2}))?\\b`);
    m = foldedLine.match(trDateRe);
    if (m) {
      const day = Number(m[1]);
      const month = MONTHS_TR[m[2]];
      const hasYear = Boolean(m[3]);
      const year = hasYear ? Number(m[3]) : fallbackYear;
      const iso = toISODate(year, month, day);
      if (iso) {
        return {
          iso,
          yearSeen: hasYear ? year : null,
          rest: foldedLine.replace(m[0], " "),
        };
      }
    }

    return { iso: null, yearSeen: null, rest: foldedLine };
  }

  // Asset pattern matcher (ordered most-specific first)
  const ASSET_PATTERNS = [
    { id: "BILEZIK22", re: /(?:22\s*ayar(?:\s*bilezik)?|bilezik)/i },
    { id: "CUMHURIYETALTINI", re: /(?:cumhuriyet(?:\s*altin\w*)?|ata\s*altin\w*|\bata\b)/i },
    { id: "CEYREKALTIN", re: /(?:ceyrek(?:\s*altin\w*)?)/i },
    { id: "YARIMALTIN", re: /(?:yarim(?:\s*altin\w*)?)/i },
    { id: "TAMALTIN", re: /(?:tam\s*altin\w*|\btam\b)/i },
    { id: "GUMUS", re: /(?:(?:gr(?:am)?\s*)?gumus\w*|\bxag\b)/i },
    { id: "GRA", re: /(?:gram\s*altin\w*|gr\s*altin\w*|has\s*altin\w*|\bgram\b|\bgr\b|\baltin\w*|\bgra\b)/i },
    { id: "USD", re: /(?:amerikan\s*dolar\w*|\bdolar\w*|\busd\b|\$)/i },
    { id: "EUR", re: /(?:\beuro\w*|\bavro\w*|\beur\b|€)/i },
    { id: "GBP", re: /(?:ingiliz\s*sterlin\w*|\bsterlin\w*|\bpound\w*|\bgbp\b|£)/i },
    { id: "CHF", re: /(?:isvicre\s*frang\w*|\bfrank\w*|\bfrang\w*|\bchf\b)/i },
    { id: "BTC", re: /(?:\bbitcoin\w*|\bbtc\b)/i },
    { id: "ETH", re: /(?:\bethereum\w*|\bether\b|\beth\b)/i },
    { id: "USDT", re: /(?:\btether\b|\busdt\b)/i },
    { id: "VADELI", re: /(?:\bvadeli\w*|\bppf\b|\bmevduat\w*|\bfaiz\w*)/i },
    { id: "TRY", re: /(?:\bnakit\b)/i },
  ];

  function detectAsset(text) {
    for (const entry of ASSET_PATTERNS) {
      const m = text.match(entry.re);
      if (m) return { id: entry.id, match: m[0], index: m.index };
    }
    return null;
  }

  function detectType(foldedLine) {
    if (/\b(satis|satim|sattim|satti|sat|bozdum|bozdurdum|bozdurma|sell)\b/.test(foldedLine)) {
      return "sell";
    }
    return "buy";
  }

  function extractAmountTokens(text) {
    // Matches numbers with optional Turkish multiplier (bin, k, milyon, m) and optional currency tag
    const re = /(\d+(?:[.,]\d+)*)\s*(milyon|mn|bin|k)?\s*(tl|try|₺)?\b/gi;
    const tokens = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      const base = parseFlexibleNumber(m[1]);
      if (!Number.isFinite(base)) continue;
      const multWord = (m[2] || "").toLowerCase();
      let mult = 1;
      if (multWord === "bin" || multWord === "k") mult = 1000;
      else if (multWord === "milyon" || multWord === "mn") mult = 1_000_000;

      tokens.push({
        raw: m[0],
        value: base * mult,
        hasMultiplier: mult > 1,
        hasCurrency: Boolean(m[3]),
        index: m.index,
        end: m.index + m[0].length,
      });
    }
    return tokens;
  }

  /**
   * Parse freeform Turkish notes (e.g. Notepad / Apple Notes / WhatsApp list).
   * @param {string} rawText
   * @param {{ priceMode?: 'auto'|'total'|'unit', defaultAsset?: string, defaultYear?: number }} options
   */
  function parseTurkishNotes(rawText, options = {}) {
    const priceMode = options.priceMode || "auto";
    const defaultAsset = options.defaultAsset || "GRA";
    let runningYear = Number(options.defaultYear) || new Date().getFullYear();

    const lines = String(rawText || "").split(/\r?\n/);
    const results = [];

    lines.forEach((origLine, idx) => {
      const trimmed = origLine.trim();
      if (!trimmed) return;
      // Ignore markdown/comment headings
      if (/^(#|\/\/|--|===)/.test(trimmed)) return;

      const lineNumber = idx + 1;
      const folded = foldTR(trimmed);
      const txType = detectType(folded);

      const dateInfo = extractDate(folded, runningYear);
      if (dateInfo.yearSeen) runningYear = dateInfo.yearSeen;

      const dateISO = dateInfo.iso || new Date().toISOString().slice(0, 10);
      const rest = dateInfo.rest;

      const assetInfo = detectAsset(rest);
      const assetId = assetInfo ? assetInfo.id : defaultAsset;

      // Remove matched asset word so e.g. "22 ayar" doesn't get parsed as qty 22
      const restNoAsset = assetInfo
        ? rest.slice(0, assetInfo.index) + " " + rest.slice(assetInfo.index + assetInfo.match.length)
        : rest;

      const tokens = extractAmountTokens(restNoAsset);

      if (tokens.length < 2) {
        results.push({
          ok: false,
          lineNumber,
          raw: trimmed,
          error:
            tokens.length === 0
              ? "Miktar ve tutar bulunamadı."
              : "Hem miktar hem de tutar/fiyat belirtilmelidir (ör. 16.28 gram 100 bin).",
        });
        return;
      }

      // Pick qty token (prefer token immediately before asset word if asset was found; else first non-multiplier token)
      let qtyToken = tokens[0];
      let moneyToken = tokens[tokens.length - 1];

      if (assetInfo) {
        const beforeAsset = tokens.filter((t) => t.end <= assetInfo.index + 2 && !t.hasMultiplier && !t.hasCurrency);
        const afterAsset = tokens.filter((t) => t.index >= assetInfo.index);
        if (beforeAsset.length > 0) {
          qtyToken = beforeAsset[beforeAsset.length - 1];
        }
        const remaining = tokens.filter((t) => t !== qtyToken);
        if (remaining.length > 0) {
          // Prefer token with multiplier/currency or after asset
          moneyToken =
            remaining.find((t) => t.hasMultiplier || t.hasCurrency) ||
            afterAsset.find((t) => t !== qtyToken) ||
            remaining[remaining.length - 1];
        }
      }

      const qty = qtyToken.value;
      const moneyVal = moneyToken.value;

      if (!(qty > 0) || !(moneyVal >= 0)) {
        results.push({
          ok: false,
          lineNumber,
          raw: trimmed,
          error: "Geçersiz miktar veya tutar.",
        });
        return;
      }

      // Decide if moneyVal is Total TRY paid or Unit Price TRY
      const hasUnitKeyword = /\b(den|dan|ten|tan|birim|kur|kurdan|tanesi|grami|adetinden|fiyat|fiyattan)\b|[@x×]/.test(
        folded
      );
      const hasTotalKeyword = /\b(toplam|tutar|odendi|odedim|bin|milyon)\b/.test(folded) || moneyToken.hasMultiplier;

      let treatAsUnit = false;
      if (priceMode === "unit") {
        treatAsUnit = true;
      } else if (priceMode === "total") {
        treatAsUnit = false;
      } else {
        // auto mode: default to TOTAL when user writes "16.28 gram 100 bin" or "4 gram 26000"
        if (hasUnitKeyword && !hasTotalKeyword) {
          treatAsUnit = true;
        } else {
          treatAsUnit = false;
        }
      }

      const unitPrice = treatAsUnit ? moneyVal : moneyVal / qty;
      const totalTRY = treatAsUnit ? qty * moneyVal : moneyVal;

      results.push({
        ok: true,
        lineNumber,
        raw: trimmed,
        inferredYear: !dateInfo.yearSeen && Boolean(dateInfo.iso),
        missingDate: !dateInfo.iso,
        tx: {
          type: txType,
          asset: assetId,
          qty: Number(qty.toFixed(6)),
          unitPrice: Number(unitPrice.toFixed(4)),
          date: dateISO,
          location: "",
          note: trimmed,
        },
        totalTRY: Number(totalTRY.toFixed(2)),
      });
    });

    return results;
  }

  // =========================================================================
  // CSV Import & Export
  // =========================================================================

  function parseCSVLine(line, delimiter = ",") {
    const out = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delimiter) {
          out.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
    }
    out.push(cur.trim());
    return out;
  }

  function normalizeAssetCode(raw) {
    const clean = String(raw || "").trim().toUpperCase();
    const validIds = [
      "GRA", "CEYREKALTIN", "YARIMALTIN", "TAMALTIN", "CUMHURIYETALTINI",
      "BILEZIK22", "USD", "EUR", "GBP", "CHF", "GUMUS",
      "BTC", "ETH", "USDT", "VADELI", "TRY",
    ];
    if (validIds.includes(clean)) return clean;
    const found = detectAsset(foldTR(raw));
    return found ? found.id : null;
  }

  function parseCSV(rawText) {
    const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) {
      return [{ ok: false, lineNumber: 1, raw: text, error: "CSV dosyasında başlık ve en az 1 işlem satırı olmalıdır." }];
    }

    const headerLine = lines[0];
    const delimiter = (headerLine.match(/;/g) || []).length > (headerLine.match(/,/g) || []).length ? ";" : ",";
    const headers = parseCSVLine(headerLine, delimiter).map((h) => foldTR(h));

    const col = (...names) => headers.findIndex((h) => names.some((n) => h.includes(n)));
    const idxDate = col("tarih", "date");
    const idxType = col("islem", "tur", "type");
    const idxAsset = col("varlik", "asset", "sembol", "kod");
    const idxQty = col("miktar", "qty", "adet", "gram");
    const idxUnit = col("birim", "unit", "fiyat", "kur");
    const idxTotal = col("toplam", "total", "tutar");
    const idxLoc = col("yer", "hesap", "location");
    const idxNote = col("not", "aciklama", "note");

    if (idxAsset < 0 || idxQty < 0) {
      return [{ ok: false, lineNumber: 1, raw: headerLine, error: "CSV başlıklarında 'Varlik' ve 'Miktar' sütunları bulunamadı." }];
    }

    const results = [];
    for (let i = 1; i < lines.length; i++) {
      const cells = parseCSVLine(lines[i], delimiter);
      const rawDate = idxDate >= 0 ? cells[idxDate] : "";
      const dateInfo = extractDate(foldTR(rawDate), new Date().getFullYear());
      const dateISO = dateInfo.iso || new Date().toISOString().slice(0, 10);

      const assetId = normalizeAssetCode(cells[idxAsset]);
      const qty = parseFlexibleNumber(cells[idxQty]);
      let unitPrice = idxUnit >= 0 ? parseFlexibleNumber(cells[idxUnit]) : NaN;
      const totalVal = idxTotal >= 0 ? parseFlexibleNumber(cells[idxTotal]) : NaN;

      if (!Number.isFinite(unitPrice) && Number.isFinite(totalVal) && qty > 0) {
        unitPrice = totalVal / qty;
      }

      if (!assetId || !(qty > 0) || !Number.isFinite(unitPrice) || unitPrice < 0) {
        results.push({
          ok: false,
          lineNumber: i + 1,
          raw: lines[i],
          error: "Satırda geçersiz varlık, miktar veya fiyat var.",
        });
        continue;
      }

      const rawType = idxType >= 0 ? foldTR(cells[idxType]) : "alim";
      const type = rawType.includes("sat") || rawType.includes("sell") ? "sell" : "buy";

      results.push({
        ok: true,
        lineNumber: i + 1,
        raw: lines[i],
        tx: {
          type,
          asset: assetId,
          qty: Number(qty.toFixed(6)),
          unitPrice: Number(unitPrice.toFixed(4)),
          date: dateISO,
          location: idxLoc >= 0 ? cells[idxLoc] || "" : "",
          note: idxNote >= 0 ? cells[idxNote] || "" : "",
        },
        totalTRY: Number((qty * unitPrice).toFixed(2)),
      });
    }

    return results;
  }

  // =========================================================================
  // JSON Import & Export
  // =========================================================================

  function parseJSON(rawText) {
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return [{ ok: false, lineNumber: 1, raw: "", error: "Geçerli bir JSON formatı değil." }];
    }

    // Detect if user accidentally uploaded an encrypted .kasa.json file here
    if (data && data.ct && data.salt && data.iv) {
      return [
        {
          ok: false,
          lineNumber: 1,
          raw: "",
          error: "Bu dosya AES-256 şifreli kasa yedeğidir. 'Güvenlik & Yedekleme → Yedek Dosyası Yükle' bölümünü kullanın.",
        },
      ];
    }

    const list = Array.isArray(data) ? data : Array.isArray(data && data.transactions) ? data.transactions : null;
    if (!list) {
      return [{ ok: false, lineNumber: 1, raw: "", error: "JSON içinde 'transactions' dizisi bulunamadı." }];
    }

    return list.map((item, idx) => {
      const assetId = normalizeAssetCode(item.asset || item.varlik);
      const qty = Number(item.qty ?? item.miktar);
      let unitPrice = Number(item.unitPrice ?? item.birimFiyat);
      const total = Number(item.totalTRY ?? item.toplam);
      if (!Number.isFinite(unitPrice) && Number.isFinite(total) && qty > 0) {
        unitPrice = total / qty;
      }

      if (!assetId || !(qty > 0) || !Number.isFinite(unitPrice) || unitPrice < 0) {
        return {
          ok: false,
          lineNumber: idx + 1,
          raw: JSON.stringify(item),
          error: "Eksik veya geçersiz işlem kaydı.",
        };
      }

      const rawType = foldTR(item.type || item.islem || "buy");
      const type = rawType.includes("sat") || rawType === "sell" ? "sell" : "buy";
      const dateISO = /^\d{4}-\d{2}-\d{2}$/.test(String(item.date || ""))
        ? item.date
        : extractDate(foldTR(item.date || ""), new Date().getFullYear()).iso || new Date().toISOString().slice(0, 10);

      return {
        ok: true,
        lineNumber: idx + 1,
        raw: `${dateISO} ${assetId} ${qty}`,
        tx: {
          type,
          asset: assetId,
          qty: Number(qty.toFixed(6)),
          unitPrice: Number(unitPrice.toFixed(4)),
          date: dateISO,
          location: String(item.location || item.yer || "").trim(),
          note: String(item.note || item.not || "").trim(),
        },
        totalTRY: Number((qty * unitPrice).toFixed(2)),
      };
    });
  }

  function buildCSV(transactions) {
    const headers = ["Tarih", "Islem", "Varlik", "Miktar", "Birim_Fiyat_TRY", "Toplam_TRY", "Yer", "Not"];
    const rows = (transactions || []).map((tx) => {
      const total = ((Number(tx.qty) || 0) * (Number(tx.unitPrice) || 0)).toFixed(2);
      const cells = [
        tx.date,
        tx.type === "buy" ? "Alim" : "Satim",
        tx.asset,
        tx.qty,
        tx.unitPrice,
        total,
        tx.location || "",
        tx.note || "",
      ];
      return cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",");
    });
    return "\uFEFF" + [headers.join(","), ...rows].join("\n");
  }

  function buildJSON(transactions) {
    const payload = {
      app: "birikim-kasasi",
      format: "ledger-json-v1",
      exportedAt: new Date().toISOString(),
      count: (transactions || []).length,
      transactions: (transactions || []).map((tx) => ({
        date: tx.date,
        type: tx.type,
        asset: tx.asset,
        qty: Number(tx.qty),
        unitPrice: Number(tx.unitPrice),
        totalTRY: Number(((Number(tx.qty) || 0) * (Number(tx.unitPrice) || 0)).toFixed(2)),
        location: tx.location || "",
        note: tx.note || "",
      })),
    };
    return JSON.stringify(payload, null, 2);
  }

  function autoParseContent(text, filename = "", options = {}) {
    const ext = (filename.split(".").pop() || "").toLowerCase();
    const trimmed = String(text || "").trim();

    if (ext === "json" || trimmed.startsWith("{") || trimmed.startsWith("[")) {
      return { format: "json", rows: parseJSON(trimmed) };
    }
    if (ext === "csv" || /^(\uFEFF)?["']?(tarih|date)[,;]/i.test(trimmed)) {
      return { format: "csv", rows: parseCSV(trimmed) };
    }
    return { format: "notes", rows: parseTurkishNotes(trimmed, options) };
  }

  return {
    parseTurkishNotes,
    parseCSV,
    parseJSON,
    autoParseContent,
    buildCSV,
    buildJSON,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = LedgerIO;
}
