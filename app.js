/**
 * Birikim Kasası — Main Application Controller
 * Portfolio Accounting (Weighted Average Cost), Charts, Live Rates, Encrypted Persistence
 */

(() => {
  "use strict";

  const THEME_KEY = "birikim_kasasi_theme";
  const LAST_EMAIL_KEY = "birikim_kasasi_last_email";
  const RATE_REFRESH_MS = 60_000;
  const CLIENT_ID = "cli_" + Math.random().toString(36).slice(2, 10);

  // In-memory unlocked session state (wiped completely on lock/signout)
  let sessionUser = null;
  let sessionPassword = null;
  let vault = null;
  let rateBundle = {
    rates: RateEngine.BASELINE_RATES,
    updatedAt: "Yükleniyor…",
    source: "Yükleniyor…",
    status: "fallback",
  };
  const PHYSICAL_GOLD_IDS = new Set([
    "CEYREKALTIN",
    "YARIMALTIN",
    "TAMALTIN",
    "CUMHURIYETALTINI",
    "BILEZIK22",
  ]);

  let displayCurrency = "TRY";
  let showZeroHoldings = false;
  let activeTxType = "buy";
  let activeChartFilter = "ALL";
  let rateTimer = null;
  let autoLockTimer = null;

  const $ = (id) => document.getElementById(id);

  // =========================================================================
  // Formatting & Helpers
  // =========================================================================

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(val, decimals = 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "0,00";
    return n.toLocaleString("tr-TR", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function fmtQty(val, assetId) {
    const n = Number(val) || 0;
    const isWholeCoin = ["CEYREKALTIN", "YARIMALTIN", "TAMALTIN", "CUMHURIYETALTINI"].includes(assetId);
    const decimals = isWholeCoin && Number.isInteger(n) ? 0 : Math.abs(n) < 1 ? 4 : 2;
    return n.toLocaleString("tr-TR", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: 4,
    });
  }

  function fmtTRY(val) {
    return `${fmtNum(val, 2)} ₺`;
  }

  function fmtSignedTRY(val) {
    const n = Number(val) || 0;
    const sign = n > 0 ? "+" : n < 0 ? "-" : "";
    return `${sign}${fmtNum(Math.abs(n), 2)} ₺`;
  }

  function fmtDisplayCurrency(tryAmount, signed = false) {
    const n = Number(tryAmount) || 0;
    const sign = signed ? (n > 0 ? "+" : n < 0 ? "-" : "") : n < 0 ? "-" : "";
    const abs = Math.abs(n);

    if (displayCurrency === "USD") {
      const rate = getPrice("USD") || 1;
      return `${sign}$${fmtNum(abs / rate, 2)}`;
    }
    if (displayCurrency === "EUR") {
      const rate = getPrice("EUR") || 1;
      return `${sign}€${fmtNum(abs / rate, 2)}`;
    }
    if (displayCurrency === "GRA") {
      const rate = getPrice("GRA") || 1;
      return `${sign}${fmtNum(abs / rate, 2)} gr`;
    }
    return `${sign}${fmtNum(abs, 2)} ₺`;
  }

  function fmtPct(val) {
    const n = Number(val) || 0;
    const sign = n > 0 ? "+" : "";
    return `${sign}%${fmtNum(n, 2)}`;
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function uid() {
    return `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function toast(message, type = "info") {
    const container = $("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function getPrice(assetId) {
    const mode = (vault && vault.settings && vault.settings.rateMode) || "buying";
    const overrides = (vault && vault.settings && vault.settings.manualRates) || {};
    return RateEngine.getUnitPrice(assetId, rateBundle.rates, mode, overrides);
  }

  // =========================================================================
  // Default Vault Schema & Sample Data
  // =========================================================================

  function createEmptyVault() {
    return {
      version: 1,
      createdAt: new Date().toISOString(),
      transactions: [],
      snapshots: [],
      settings: {
        rateMode: "buying",
        autoLockMinutes: 15,
        goalTitle: "",
        goalAmountTRY: 0,
        manualRates: {},
        gistToken: "",
        gistId: "",
      },
    };
  }

  function createSampleTransactions() {
    const now = new Date();
    const monthsAgo = (m) => {
      const d = new Date(now);
      d.setMonth(d.getMonth() - m);
      return d.toISOString().slice(0, 10);
    };

    const gra = RateEngine.BASELINE_RATES.GRA.buying;
    const usd = RateEngine.BASELINE_RATES.USD.buying;
    const eur = RateEngine.BASELINE_RATES.EUR.buying;
    const ceyrek = RateEngine.BASELINE_RATES.CEYREKALTIN.buying;
    const gumus = RateEngine.BASELINE_RATES.GUMUS.buying;

    return [
      {
        id: uid(),
        type: "buy",
        asset: "GRA",
        qty: 15,
        unitPrice: Math.round(gra * 0.78),
        date: monthsAgo(6),
        location: "Banka Hesabı",
        note: "İlk altın birikimi",
        createdAt: Date.now() - 600000,
      },
      {
        id: uid(),
        type: "buy",
        asset: "USD",
        qty: 1500,
        unitPrice: Number((usd * 0.86).toFixed(2)),
        date: monthsAgo(5),
        location: "Döviz Hesabı",
        note: "Dolar alımı",
        createdAt: Date.now() - 500000,
      },
      {
        id: uid(),
        type: "buy",
        asset: "EUR",
        qty: 900,
        unitPrice: Number((eur * 0.89).toFixed(2)),
        date: monthsAgo(4),
        location: "Döviz Hesabı",
        note: "Avrupa tatil / birikim",
        createdAt: Date.now() - 400000,
      },
      {
        id: uid(),
        type: "buy",
        asset: "CEYREKALTIN",
        qty: 4,
        unitPrice: Math.round(ceyrek * 0.85),
        date: monthsAgo(3),
        location: "Fiziki / Kasa",
        note: "Kapalıçarşı",
        createdAt: Date.now() - 300000,
      },
      {
        id: uid(),
        type: "buy",
        asset: "GRA",
        qty: 10,
        unitPrice: Math.round(gra * 0.91),
        date: monthsAgo(2),
        location: "Banka Hesabı",
        note: "Aylık düzenli alım",
        createdAt: Date.now() - 200000,
      },
      {
        id: uid(),
        type: "sell",
        asset: "USD",
        qty: 300,
        unitPrice: Number((usd * 0.96).toFixed(2)),
        date: monthsAgo(1),
        location: "Döviz Hesabı",
        note: "Kısmi kâr realizasyonu",
        createdAt: Date.now() - 100000,
      },
      {
        id: uid(),
        type: "buy",
        asset: "GUMUS",
        qty: 250,
        unitPrice: Number((gumus * 0.84).toFixed(2)),
        date: monthsAgo(1),
        location: "Yatırım Hesabı",
        note: "Gümüş çeşitlendirme",
        createdAt: Date.now() - 50000,
      },
    ];
  }

  // =========================================================================
  // Portfolio Accounting Engine (Weighted Average Cost)
  // =========================================================================

  function computePortfolio() {
    const txs = [...(vault.transactions || [])].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    const positions = {};
    for (const a of RateEngine.ASSETS) {
      positions[a.id] = {
        asset: a,
        qty: 0,
        costBasis: 0,
        avgCost: 0,
        realizedPL: 0,
        txCount: 0,
      };
    }

    let totalRealizedPL = 0;

    for (const tx of txs) {
      const pos = positions[tx.asset];
      if (!pos) continue;
      const qty = Number(tx.qty) || 0;
      const price = Number(tx.unitPrice) || 0;
      if (qty <= 0) continue;

      pos.txCount += 1;

      if (tx.type === "buy") {
        pos.costBasis += qty * price;
        pos.qty += qty;
        pos.avgCost = pos.qty > 0 ? pos.costBasis / pos.qty : 0;
      } else if (tx.type === "sell") {
        const matchedQty = Math.min(qty, pos.qty);
        const costRemoved = matchedQty * pos.avgCost;
        const proceeds = qty * price;
        const pl = proceeds - costRemoved;
        pos.realizedPL += pl;
        totalRealizedPL += pl;
        pos.qty = Math.max(0, pos.qty - qty);
        pos.costBasis = pos.qty > 1e-8 ? pos.qty * pos.avgCost : 0;
        if (pos.qty <= 1e-8) {
          pos.qty = 0;
          pos.costBasis = 0;
          pos.avgCost = 0;
        }
      }
    }

    let totalValueTRY = 0;
    let totalCostTRY = 0;
    const rows = [];

    for (const pos of Object.values(positions)) {
      if (pos.txCount === 0) continue;
      const livePrice = getPrice(pos.asset.id);
      const currentValue = pos.qty * livePrice;
      const unrealizedPL = currentValue - pos.costBasis;
      const unrealizedPct = pos.costBasis > 0 ? (unrealizedPL / pos.costBasis) * 100 : 0;

      totalValueTRY += currentValue;
      totalCostTRY += pos.costBasis;

      rows.push({
        ...pos,
        livePrice,
        currentValue,
        unrealizedPL,
        unrealizedPct,
        sharePct: 0,
      });
    }

    for (const r of rows) {
      r.sharePct = totalValueTRY > 0 ? (r.currentValue / totalValueTRY) * 100 : 0;
    }

    rows.sort((a, b) => b.currentValue - a.currentValue);

    const totalUnrealizedPL = totalValueTRY - totalCostTRY;
    const totalUnrealizedPct = totalCostTRY > 0 ? (totalUnrealizedPL / totalCostTRY) * 100 : 0;
    const totalNetPL = totalUnrealizedPL + totalRealizedPL;

    return {
      rows,
      activeCount: rows.filter((r) => r.qty > 1e-8).length,
      totalValueTRY,
      totalCostTRY,
      totalUnrealizedPL,
      totalUnrealizedPct,
      totalRealizedPL,
      totalNetPL,
    };
  }

  function recordDailySnapshot(portfolio) {
    if (!vault || !portfolio || portfolio.totalValueTRY <= 0) return;
    const today = todayISO();
    vault.snapshots = vault.snapshots || [];
    const existing = vault.snapshots.find((s) => s.date === today);
    const point = {
      date: today,
      valueTRY: Number(portfolio.totalValueTRY.toFixed(2)),
      costTRY: Number(portfolio.totalCostTRY.toFixed(2)),
    };
    if (existing) {
      existing.valueTRY = point.valueTRY;
      existing.costTRY = point.costTRY;
    } else {
      vault.snapshots.push(point);
      if (vault.snapshots.length > 365) {
        vault.snapshots = vault.snapshots.slice(-365);
      }
    }
  }

  // =========================================================================
  // Encrypted Persistence & Auto-Lock
  // =========================================================================

  function updateCloudSyncUI(state = "synced") {
    const cloudBtn = $("cloud-sync-btn");
    if (cloudBtn) {
      cloudBtn.classList.toggle("hidden", !sessionUser);
      cloudBtn.classList.toggle("synced", state === "synced");
      cloudBtn.classList.toggle("syncing", state === "syncing");
    }
    const legacyBox = $("legacy-import-box");
    if (legacyBox) {
      legacyBox.classList.toggle("hidden", !VaultCrypto.hasLocalVault());
    }
  }

  async function decodeCloudDoc(docData, password) {
    if (!docData) return null;
    if (docData.data && typeof docData.data === "object") {
      return docData.data;
    }
    if (docData.envelope) {
      if (password) {
        return await VaultCrypto.decryptVault(docData.envelope, password);
      }
      const prevPw = window.prompt(
        "Bulutta önceki şifrenizle şifrelenmiş veriniz bulundu. Google hesabınıza aktarmak için önceki şifrenizi bir kez girin:"
      );
      if (!prevPw) throw new Error("Önceki şifre girilmedi.");
      return await VaultCrypto.decryptVault(docData.envelope, prevPw);
    }
    return null;
  }

  async function persistVault(pushCloud = true) {
    if (!vault || !sessionUser) return;
    if (!pushCloud) return;

    updateCloudSyncUI("syncing");
    try {
      await CloudVault.saveVaultDoc(
        sessionUser.uid,
        { mode: "cloud", data: vault, envelope: null },
        CLIENT_ID
      );
      const statusEl = $("cloud-status-msg");
      if (statusEl) {
        statusEl.textContent = `Bulutla eşitlendi • Son kayıt: ${new Date().toLocaleTimeString("tr-TR")}`;
      }
      updateCloudSyncUI("synced");
    } catch (err) {
      updateCloudSyncUI("idle");
      toast(`Bulut kayıt hatası: ${err.message}`, "error");
    }
  }

  async function pullCloudNow(silent = false) {
    if (!sessionUser) return;
    updateCloudSyncUI("syncing");
    try {
      const docData = await CloudVault.loadVaultDoc(sessionUser.uid);
      const decoded = await decodeCloudDoc(docData, sessionPassword);
      if (decoded) {
        vault = {
          ...createEmptyVault(),
          ...decoded,
          settings: { ...createEmptyVault().settings, ...(decoded.settings || {}) },
        };
        loadSettingsToForm();
        renderAll();
      }
      const statusEl = $("cloud-status-msg");
      if (statusEl) {
        statusEl.textContent = `Bulutla güncel • Kontrol: ${new Date().toLocaleTimeString("tr-TR")}`;
      }
      updateCloudSyncUI("synced");
      if (!silent) toast("Buluttaki güncel veriler eşitlendi.", "success");
    } catch (err) {
      updateCloudSyncUI("idle");
      if (!silent) toast(`Bulut eşitleme hatası: ${err.message}`, "error");
    }
  }

  function startLiveCloudListener() {
    if (!sessionUser) return;
    CloudVault.listenVaultDoc(sessionUser.uid, async (docData, fromClientId) => {
      if (!sessionUser || fromClientId === CLIENT_ID) return;
      try {
        let decoded = null;
        if (docData.data && typeof docData.data === "object") {
          decoded = docData.data;
        } else if (docData.envelope && sessionPassword) {
          decoded = await VaultCrypto.decryptVault(docData.envelope, sessionPassword);
        }
        if (!decoded) return;
        vault = {
          ...createEmptyVault(),
          ...decoded,
          settings: { ...createEmptyVault().settings, ...(decoded.settings || {}) },
        };
        loadSettingsToForm();
        renderAll();
        const statusEl = $("cloud-status-msg");
        if (statusEl) {
          statusEl.textContent = `Diğer cihazdan anlık güncellendi • ${new Date().toLocaleTimeString("tr-TR")}`;
        }
        updateCloudSyncUI("synced");
        toast("Diğer cihazdaki değişiklik anlık eşitlendi.", "info");
      } catch {
        // ignore background decode mismatch
      }
    });
  }

  function resetAutoLockTimer() {
    if (autoLockTimer) clearTimeout(autoLockTimer);
    if (!vault) return;
    const mins = Number(vault.settings.autoLockMinutes ?? 15);
    if (mins <= 0) return;
    autoLockTimer = setTimeout(() => {
      lockVault("Hareketsizlik nedeniyle oturum kilitlendi.");
    }, mins * 60 * 1000);
  }

  async function lockVault(reason = "") {
    closeTxModal();
    closeImportModal();
    await CloudVault.signOut();
    sessionUser = null;
    sessionPassword = null;
    vault = null;
    if (rateTimer) clearInterval(rateTimer);
    if (autoLockTimer) clearTimeout(autoLockTimer);

    // Scrub sensitive tables from DOM
    $("holdings-tbody").innerHTML = "";
    $("tx-tbody").innerHTML = "";
    $("total-wealth-value").textContent = "—";

    $("boot-screen").classList.add("hidden");
    $("app-shell").classList.add("hidden");
    $("auth-screen").classList.remove("hidden");
    $("login-password").value = "";
    $("login-error").classList.add("hidden");
    $("login-info").classList.add("hidden");
    setTimeout(() => {
      if ($("login-email").value) $("login-password").focus();
      else $("login-email").focus();
    }, 40);

    if (reason) toast(reason, "info");
  }

  async function enterUnlockedApp() {
    $("boot-screen").classList.add("hidden");
    $("auth-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");

    const accEl = $("cloud-account-email");
    if (accEl && sessionUser) accEl.textContent = sessionUser.email || "—";

    const hasPasswordProvider = Boolean(
      sessionUser &&
        Array.isArray(sessionUser.providerData) &&
        sessionUser.providerData.some((p) => p && p.providerId === "password")
    );
    $("password-change-block").classList.toggle("hidden", !hasPasswordProvider);
    $("google-auth-block").classList.toggle("hidden", hasPasswordProvider);

    populateAssetSelects();
    loadSettingsToForm();
    updateCloudSyncUI("synced");
    renderAll();
    resetAutoLockTimer();
    startLiveCloudListener();

    await refreshRates(false);
    if (rateTimer) clearInterval(rateTimer);
    rateTimer = setInterval(() => refreshRates(true), RATE_REFRESH_MS);
  }

  // =========================================================================
  // Live Rates Refresh
  // =========================================================================

  async function refreshRates(silent = false) {
    const btn = $("refresh-rates-btn");
    btn.classList.add("spinning");
    try {
      rateBundle = await RateEngine.fetchLiveRates();
      const dot = $("rate-status-dot");
      dot.className = `status-dot ${rateBundle.status}`;
      $("rate-status-text").textContent = `${rateBundle.source} • ${rateBundle.updatedAt}`;
      $("market-source-desc").textContent = `Kaynak: ${rateBundle.source} — Güncelleme: ${rateBundle.updatedAt}`;

      if (vault) {
        const portfolio = computePortfolio();
        recordDailySnapshot(portfolio);
        await persistVault(false);
        renderAll();
      }
      if (!silent) toast("Piyasa kurları güncellendi.", "success");
    } catch {
      if (!silent) toast("Kurlar alınamadı, son kayıtlı kurlar kullanılıyor.", "error");
    } finally {
      btn.classList.remove("spinning");
    }
  }

  // =========================================================================
  // Rendering: Ticker, Overview, Holdings, Charts
  // =========================================================================

  function renderAll() {
    if (!vault) return;
    const portfolio = computePortfolio();
    renderTicker();
    renderOverview(portfolio);
    renderHoldings(portfolio);
    renderDonutChart(portfolio);
    renderGrowthChart(portfolio);
    renderTransactionsTable();
    renderMarketsTable();
    updateConverter();
    $("tx-count-badge").textContent = String((vault.transactions || []).length);
  }

  function renderTicker() {
    const strip = $("ticker-strip");
    const items = RateEngine.ASSETS.filter((a) => a.ticker);
    const makeTickerHtml = (label, priceStr, change) => {
      const ch = Number(change) || 0;
      const cls = ch > 0 ? "up" : ch < 0 ? "down" : "flat";
      const chText = ch !== 0 ? `${ch > 0 ? "+" : ""}%${fmtNum(ch, 2)}` : "%0,00";
      return `
        <div class="ticker-item">
          <span class="ticker-label">${escapeHtml(label)}</span>
          <span class="ticker-price">${priceStr}</span>
          <span class="ticker-change ${cls}">${chText}</span>
        </div>
      `;
    };

    const parts = [];
    for (const a of items) {
      const q = rateBundle.rates[a.id] || { buying: 0, selling: 0, change: 0 };
      const price = getPrice(a.id);
      parts.push(makeTickerHtml(a.short, `${fmtNum(price, 2)} ₺`, q.change));

      if (a.id === "GRA") {
        const ons = rateBundle.rates.ONS || RateEngine.BASELINE_RATES.ONS;
        if (ons && ons.buying > 0) {
          const onsMode = (vault && vault.settings && vault.settings.rateMode) || "buying";
          const onsPrice =
            onsMode === "selling"
              ? ons.selling || ons.buying
              : onsMode === "mid"
              ? ((ons.buying || 0) + (ons.selling || ons.buying || 0)) / 2
              : ons.buying;
          parts.push(makeTickerHtml("Ons Altın", `$${fmtNum(onsPrice, 2)}`, ons.change));
        }
      }
    }
    strip.innerHTML = parts.join("");
  }

  function renderOverview(p) {
    const modeMap = {
      buying: "Alış Kuru (Bozdurma)",
      selling: "Satış Kuru",
      mid: "Orta Kur",
    };
    $("price-mode-chip").textContent = modeMap[vault.settings.rateMode || "buying"];

    $("total-wealth-value").textContent = fmtDisplayCurrency(p.totalValueTRY, false);

    const usdRate = getPrice("USD") || 1;
    const eurRate = getPrice("EUR") || 1;
    const graRate = getPrice("GRA") || 1;

    $("total-wealth-equivalents").innerHTML = `
      <span>≈ $${fmtNum(p.totalValueTRY / usdRate, 2)}</span>
      <span>•</span>
      <span>≈ €${fmtNum(p.totalValueTRY / eurRate, 2)}</span>
      <span>•</span>
      <span>≈ ${fmtNum(p.totalValueTRY / graRate, 2)} gr Altın</span>
    `;

    $("metric-cost").textContent = fmtDisplayCurrency(p.totalCostTRY, false);
    $("metric-asset-count").textContent = `${p.activeCount} aktif varlık`;

    const unrealEl = $("metric-unrealized");
    unrealEl.textContent = fmtDisplayCurrency(p.totalUnrealizedPL, true);
    unrealEl.className = `metric-value mono masked-num ${p.totalUnrealizedPL >= 0 ? "val-pos" : "val-neg"}`;

    const unrealPctEl = $("metric-unrealized-pct");
    unrealPctEl.textContent =
      p.totalRealizedPL !== 0
        ? `${fmtPct(p.totalUnrealizedPct)} · Satış: ${fmtDisplayCurrency(p.totalRealizedPL, true)}`
        : fmtPct(p.totalUnrealizedPct);
    unrealPctEl.className = `metric-sub mono ${p.totalUnrealizedPL >= 0 ? "val-pos" : "val-neg"}`;

    // Altın (& Gümüş) Varlıklarım
    const goldRows = p.rows.filter(
      (r) => r.qty > 1e-8 && (r.asset.category === "Altın" || r.asset.category === "Emtia")
    );
    const goldTotalTRY = goldRows.reduce((s, r) => s + r.currentValue, 0);
    $("gold-summary-total").textContent = fmtDisplayCurrency(goldTotalTRY, false);
    $("gold-summary-list").innerHTML =
      goldRows.length > 0
        ? goldRows
            .map(
              (r) => `
            <div class="holding-summary-row">
              <span class="holding-summary-name">
                <span class="asset-dot" style="background:${r.asset.color}"></span>
                <span>${escapeHtml(r.asset.name)}</span>
              </span>
              <span class="holding-summary-qty">${fmtQty(r.qty, r.asset.id)} ${escapeHtml(r.asset.unit)}</span>
            </div>
          `
            )
            .join("")
        : `<span class="holding-summary-empty">Henüz altın kaydı yok</span>`;

    // Döviz (& Nakit) Varlıklarım
    const fxRows = p.rows.filter(
      (r) => r.qty > 1e-8 && (r.asset.category === "Döviz" || r.asset.category === "Nakit")
    );
    const fxTotalTRY = fxRows.reduce((s, r) => s + r.currentValue, 0);
    $("fx-summary-total").textContent = fmtDisplayCurrency(fxTotalTRY, false);
    $("fx-summary-list").innerHTML =
      fxRows.length > 0
        ? fxRows
            .map(
              (r) => `
            <div class="holding-summary-row">
              <span class="holding-summary-name">
                <span class="asset-dot" style="background:${r.asset.color}"></span>
                <span>${escapeHtml(r.asset.name)}</span>
              </span>
              <span class="holding-summary-qty">${fmtQty(r.qty, r.asset.id)} ${escapeHtml(r.asset.unit)}</span>
            </div>
          `
            )
            .join("")
        : `<span class="holding-summary-empty">Henüz döviz kaydı yok</span>`;

    // Goal progress bar
    const goalAmt = Number(vault.settings.goalAmountTRY) || 0;
    const goalWrap = $("goal-bar-wrap");
    if (goalAmt > 0) {
      goalWrap.classList.remove("hidden");
      const pct = Math.min(100, Math.max(0, (p.totalValueTRY / goalAmt) * 100));
      $("goal-label-text").textContent = vault.settings.goalTitle || "Birikim Hedefi";
      $("goal-progress-text").textContent = `${fmtTRY(p.totalValueTRY)} / ${fmtTRY(goalAmt)} (%${fmtNum(pct, 1)})`;
      $("goal-fill").style.width = `${pct}%`;
    } else {
      goalWrap.classList.add("hidden");
    }
  }

  function renderHoldings(p) {
    const visibleRows = showZeroHoldings ? p.rows : p.rows.filter((r) => r.qty > 1e-8);
    const hasAny = visibleRows.length > 0;

    $("holdings-empty").classList.toggle("hidden", hasAny);
    $("holdings-table-wrap").classList.toggle("hidden", !hasAny);
    $("toggle-zero-holdings-btn").textContent = showZeroHoldings
      ? "Sıfırlananları Gizle"
      : "Sıfırlananları Göster";

    if (!hasAny) return;

    $("holdings-tbody").innerHTML = visibleRows
      .map((r) => {
        const plCls = r.unrealizedPL >= 0 ? "val-pos" : "val-neg";
        return `
          <tr>
            <td>
              <div class="asset-cell">
                <span class="asset-dot" style="background:${r.asset.color}"></span>
                <div>
                  <div class="asset-name">${escapeHtml(r.asset.name)}</div>
                  <div class="asset-code">${escapeHtml(r.asset.category)} • ${escapeHtml(r.asset.id)}</div>
                </div>
              </div>
            </td>
            <td class="num masked-num">${fmtQty(r.qty, r.asset.id)} ${escapeHtml(r.asset.unit)}</td>
            <td class="num masked-num">${fmtTRY(r.avgCost)}</td>
            <td class="num">${fmtTRY(r.livePrice)}</td>
            <td class="num masked-num"><strong>${fmtDisplayCurrency(r.currentValue)}</strong></td>
            <td class="num masked-num ${plCls}">
              <div class="pl-stack">
                <span>${fmtDisplayCurrency(r.unrealizedPL, true)}</span>
                <span class="pl-pct">${fmtPct(r.unrealizedPct)}</span>
              </div>
            </td>
            <td class="num">${fmtNum(r.sharePct, 1)}%</td>
            <td class="num">
              <div class="row-actions">
                <button type="button" class="btn-table" data-quick-tx="buy" data-asset="${r.asset.id}">Al</button>
                <button type="button" class="btn-table" data-quick-tx="sell" data-asset="${r.asset.id}">Sat</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function fmtCompactTRY(val) {
    const abs = Math.abs(Number(val) || 0);
    if (abs >= 1_000_000) return `${fmtNum(val / 1_000_000, 2)} Mn ₺`;
    if (abs >= 1_000) return `${fmtNum(val / 1_000, 0)} B ₺`;
    return `${fmtNum(val, 0)} ₺`;
  }

  function renderDonutChart(p) {
    const active = p.rows.filter((r) => r.currentValue > 0);
    const donutEl = $("allocation-donut");
    const legendEl = $("allocation-legend");

    if (active.length === 0) {
      donutEl.innerHTML = `
        <svg viewBox="0 0 180 180" width="180" height="180">
          <circle cx="90" cy="90" r="66" fill="none" stroke="var(--bg-subtle)" stroke-width="20"></circle>
          <text x="90" y="94" text-anchor="middle" fill="var(--text-muted)" font-size="12">Veri yok</text>
        </svg>
      `;
      legendEl.innerHTML = `<div class="muted-copy">Portföyünüze varlık eklediğinizde dağılım grafiği burada oluşur.</div>`;
      return;
    }

    // Group physical gold coins (Çeyrek, Yarım, Tam, Cumhuriyet, 22 Ayar) together; keep Gram Altın separate
    const groups = [];
    let physVal = 0;
    const physNames = [];

    for (const item of active) {
      if (PHYSICAL_GOLD_IDS.has(item.asset.id)) {
        physVal += item.currentValue;
        physNames.push(item.asset.short);
      } else {
        groups.push({
          key: item.asset.id,
          label: item.asset.name,
          sub: "",
          color: item.asset.color,
          value: item.currentValue,
        });
      }
    }

    if (physVal > 0) {
      groups.push({
        key: "PHYSICAL_GOLD",
        label: "Fiziki Altınlar",
        sub: physNames.join(" · "),
        color: "#C87D32",
        value: physVal,
      });
    }

    groups.sort((a, b) => b.value - a.value);
    groups.forEach((g) => {
      g.sharePct = p.totalValueTRY > 0 ? (g.value / p.totalValueTRY) * 100 : 0;
    });

    const r = 66;
    const cx = 90;
    const cy = 90;
    const circ = 2 * Math.PI * r;
    let offset = 0;

    const slices = groups
      .map((g) => {
        const frac = g.value / p.totalValueTRY;
        const len = Math.max(2, frac * circ);
        const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${g.color}" stroke-width="20" stroke-dasharray="${len} ${circ - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(g.label)}: %${fmtNum(g.sharePct, 1)}</title></circle>`;
        offset += len;
        return seg;
      })
      .join("");

    donutEl.innerHTML = `
      <svg viewBox="0 0 180 180" width="180" height="180" role="img" aria-label="Varlık Dağılım Grafiği">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="20"></circle>
        ${slices}
        <text x="90" y="86" text-anchor="middle" fill="var(--text-muted)" font-size="11">GRUP</text>
        <text x="90" y="106" text-anchor="middle" fill="var(--text)" font-size="20" font-weight="600" font-family="var(--font-mono)">${groups.length}</text>
      </svg>
    `;

    legendEl.innerHTML = groups
      .map(
        (g) => `
        <div class="legend-item ${activeChartFilter === g.key ? "active" : ""}" data-chart-filter="${g.key}" title="Grafikte ${escapeHtml(g.label)} filtresini göster">
          <div class="legend-left">
            <span class="asset-dot" style="background:${g.color}"></span>
            <div class="legend-text-wrap">
              <span class="legend-title">${escapeHtml(g.label)}</span>
              ${g.sub ? `<span class="legend-sub">${escapeHtml(g.sub)}</span>` : ""}
            </div>
          </div>
          <div class="legend-right masked-num">
            <strong>%${fmtNum(g.sharePct, 1)}</strong> · ${fmtDisplayCurrency(g.value)}
          </div>
        </div>
      `
      )
      .join("");
  }

  function getChartFilterDefs(txs) {
    const presentIds = new Set(txs.map((t) => t.asset));
    const hasGram = presentIds.has("GRA");
    const hasPhys = [...presentIds].some((id) => PHYSICAL_GOLD_IDS.has(id));

    const defs = [{ id: "ALL", label: "Tümü", color: "var(--gold)", match: () => true }];

    if (hasGram) {
      defs.push({ id: "GRA", label: "Gram Altın", color: "#E0B83C", match: (id) => id === "GRA" });
    }
    if (hasPhys) {
      defs.push({
        id: "PHYSICAL_GOLD",
        label: "Fiziki Altınlar",
        color: "#C87D32",
        match: (id) => PHYSICAL_GOLD_IDS.has(id),
      });
    }
    if (hasGram && hasPhys) {
      defs.push({
        id: "ALL_GOLD",
        label: "Tüm Altın",
        color: "#D4AF37",
        match: (id) => id === "GRA" || PHYSICAL_GOLD_IDS.has(id),
      });
    }

    const otherOrder = [
      { id: "USD", label: "Dolar" },
      { id: "EUR", label: "Euro" },
      { id: "GBP", label: "Sterlin" },
      { id: "CHF", label: "Frank" },
      { id: "GUMUS", label: "Gümüş" },
      { id: "TRY", label: "TL Nakit" },
    ];
    for (const o of otherOrder) {
      if (presentIds.has(o.id)) {
        const asset = RateEngine.ASSET_MAP[o.id];
        defs.push({
          id: o.id,
          label: o.label,
          color: asset ? asset.color : "var(--gold)",
          match: (id) => id === o.id,
        });
      }
    }
    return defs;
  }

  function renderGrowthChart(p) {
    const box = $("growth-chart");
    const filtersEl = $("growth-chart-filters");
    const metaEl = $("growth-chart-meta");
    const dotEl = $("growth-legend-dot");

    const allTxs = [...(vault.transactions || [])].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    const filterDefs = getChartFilterDefs(allTxs);
    if (!filterDefs.some((d) => d.id === activeChartFilter)) {
      activeChartFilter = "ALL";
    }
    const currentDef = filterDefs.find((d) => d.id === activeChartFilter) || filterDefs[0];

    // Render filter pills
    filtersEl.innerHTML = filterDefs
      .map(
        (d) => `
        <button
          type="button"
          class="chart-pill ${d.id === activeChartFilter ? "active" : ""}"
          data-chart-filter="${d.id}"
          style="--pill-accent:${d.color}"
          role="tab"
          aria-selected="${d.id === activeChartFilter}"
        >
          <span class="chart-pill-dot" style="background:${d.color}"></span>
          <span>${escapeHtml(d.label)}</span>
        </button>
      `
      )
      .join("");

    if (dotEl) dotEl.style.background = currentDef.color;

    const filteredTxs = allTxs.filter((tx) => currentDef.match(tx.asset));

    // Compute current total value & cost for the selected filter
    const filteredRows = p.rows.filter((r) => currentDef.match(r.asset.id));
    const filteredValTRY = filteredRows.reduce((s, r) => s + r.currentValue, 0);
    const filteredCostTRY = filteredRows.reduce((s, r) => s + r.costBasis, 0);

    if (metaEl) {
      if (filteredTxs.length === 0) {
        metaEl.textContent = "Zaman içi toplam maliyet ve kasa değeri seyri";
      } else {
        const pl = filteredValTRY - filteredCostTRY;
        const pct = filteredCostTRY > 0 ? (pl / filteredCostTRY) * 100 : 0;
        metaEl.textContent = `${currentDef.label}: ${fmtDisplayCurrency(filteredValTRY)} · Maliyet: ${fmtDisplayCurrency(filteredCostTRY)} (${fmtPct(pct)})`;
      }
    }

    // Build timeline points for selected filter
    const pointsMap = new Map();
    const runningQty = {};

    for (const tx of filteredTxs) {
      const q = Number(tx.qty) || 0;
      const pr = Number(tx.unitPrice) || 0;
      if (!runningQty[tx.asset]) runningQty[tx.asset] = { qty: 0, cost: 0, lastPrice: pr };
      const st = runningQty[tx.asset];
      st.lastPrice = pr;

      if (tx.type === "buy") {
        st.cost += q * pr;
        st.qty += q;
      } else {
        const avg = st.qty > 0 ? st.cost / st.qty : 0;
        const removed = Math.min(q, st.qty) * avg;
        st.qty = Math.max(0, st.qty - q);
        st.cost = Math.max(0, st.cost - removed);
      }

      const runningCost = Object.values(runningQty).reduce((acc, s) => acc + s.cost, 0);
      let estVal = 0;
      for (const s of Object.values(runningQty)) {
        if (s.qty <= 0) continue;
        estVal += s.qty * s.lastPrice;
      }
      pointsMap.set(tx.date, { date: tx.date, costTRY: runningCost, valueTRY: estVal });
    }

    if (activeChartFilter === "ALL") {
      for (const snap of vault.snapshots || []) {
        pointsMap.set(snap.date, snap);
      }
    }

    if (filteredValTRY > 0 || filteredCostTRY > 0) {
      pointsMap.set(todayISO(), {
        date: todayISO(),
        costTRY: filteredCostTRY,
        valueTRY: filteredValTRY,
      });
    }

    const points = [...pointsMap.values()].sort((a, b) => a.date.localeCompare(b.date));

    if (points.length === 0) {
      box.innerHTML = `<div class="muted-copy" style="padding:48px 0;text-align:center;">İşlem eklendikçe birikim gelişim eğrisi burada görünecek.</div>`;
      return;
    }

    const singleDay = points.length === 1;
    if (singleDay) {
      points.unshift({ ...points[0], date: points[0].date });
    }

    const W = 560;
    const H = 210;
    const padL = 12;
    const padR = 12;
    const padT = 22;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const maxVal =
      Math.max(1, ...points.map((pt) => Math.max(pt.valueTRY || 0, pt.costTRY || 0))) * 1.12;

    const xFor = (i) => padL + (i / Math.max(1, points.length - 1)) * innerW;
    const yFor = (v) => padT + innerH - (Math.max(0, v) / maxVal) * innerH;

    const valPath = points
      .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(pt.valueTRY).toFixed(1)}`)
      .join(" ");
    const costPath = points
      .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(pt.costTRY).toFixed(1)}`)
      .join(" ");

    const areaPath = `${valPath} L${xFor(points.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${xFor(0).toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

    const firstDate = points[0].date;
    const lastDate = points[points.length - 1].date;
    const lastPt = points[points.length - 1];
    const strokeCol = currentDef.color;
    const gradId = `chartGrad_${activeChartFilter}`;

    box.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="210" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(currentDef.label)} Birikim Gelişim Grafiği">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeCol}" stop-opacity="0.26" />
            <stop offset="100%" stop-color="${strokeCol}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--border)" stroke-dasharray="2 5" stroke-width="1" />
        <line x1="${padL}" y1="${padT + innerH * 0.5}" x2="${W - padR}" y2="${padT + innerH * 0.5}" stroke="var(--border)" stroke-dasharray="3 4" stroke-width="1" />
        <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" stroke="var(--border)" stroke-width="1" />
        <text x="${padL}" y="${padT - 5}" fill="var(--text-muted)" font-size="10.5" font-family="var(--font-mono)">${escapeHtml(fmtCompactTRY(maxVal))}</text>
        <text x="${padL}" y="${padT + innerH * 0.5 - 4}" fill="var(--text-muted)" font-size="10.5" font-family="var(--font-mono)">${escapeHtml(fmtCompactTRY(maxVal * 0.5))}</text>
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${costPath}" fill="none" stroke="var(--text-muted)" stroke-width="1.8" stroke-dasharray="5 4" />
        <path d="${valPath}" fill="none" stroke="${strokeCol}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" />
        <circle cx="${xFor(points.length - 1).toFixed(1)}" cy="${yFor(lastPt.valueTRY).toFixed(1)}" r="4.5" fill="${strokeCol}" />
        <text x="${padL}" y="${H - 5}" fill="var(--text-muted)" font-size="11" font-family="var(--font-mono)">${escapeHtml(firstDate)}</text>
        <text x="${W - padR}" y="${H - 5}" text-anchor="end" fill="var(--text-muted)" font-size="11" font-family="var(--font-mono)">${escapeHtml(lastDate)}</text>
      </svg>
    `;
  }

  // =========================================================================
  // Rendering: Transactions Ledger & Markets
  // =========================================================================

  function renderTransactionsTable() {
    const query = ($("tx-search").value || "").trim().toLowerCase();
    const assetFilter = $("tx-filter-asset").value || "ALL";
    const typeFilter = $("tx-filter-type").value || "ALL";

    const list = [...(vault.transactions || [])]
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return (b.createdAt || 0) - (a.createdAt || 0);
      })
      .filter((tx) => {
        if (assetFilter !== "ALL" && tx.asset !== assetFilter) return false;
        if (typeFilter !== "ALL" && tx.type !== typeFilter) return false;
        if (query) {
          const assetName = (RateEngine.ASSET_MAP[tx.asset]?.name || "").toLowerCase();
          const hay = `${assetName} ${tx.asset} ${tx.location || ""} ${tx.note || ""} ${tx.date}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

    $("tx-empty").classList.toggle("hidden", list.length > 0);
    $("tx-table-wrap").classList.toggle("hidden", list.length === 0);
    if (list.length === 0) return;

    $("tx-tbody").innerHTML = list
      .map((tx) => {
        const asset = RateEngine.ASSET_MAP[tx.asset] || { name: tx.asset, unit: "", color: "#888" };
        const total = (Number(tx.qty) || 0) * (Number(tx.unitPrice) || 0);
        const typeBadge =
          tx.type === "buy"
            ? `<span class="badge badge-buy">Alım</span>`
            : `<span class="badge badge-sell">Satım</span>`;
        const meta = [tx.location, tx.note].filter(Boolean).join(" • ") || "—";

        return `
          <tr>
            <td class="mono">${escapeHtml(tx.date)}</td>
            <td>${typeBadge}</td>
            <td>
              <div class="asset-cell">
                <span class="asset-dot" style="background:${asset.color}"></span>
                <span class="asset-name">${escapeHtml(asset.name)}</span>
              </div>
            </td>
            <td class="num masked-num">${fmtQty(tx.qty, tx.asset)} ${escapeHtml(asset.unit)}</td>
            <td class="num">${fmtTRY(tx.unitPrice)}</td>
            <td class="num masked-num"><strong>${fmtTRY(total)}</strong></td>
            <td style="color:var(--text-secondary);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(meta)}">${escapeHtml(meta)}</td>
            <td class="num">
              <button type="button" class="btn-table" data-edit-tx="${escapeHtml(tx.id)}">Düzenle</button>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function renderMarketsTable() {
    const overrides = (vault && vault.settings && vault.settings.manualRates) || {};
    const hasManual = Object.keys(overrides).some((k) => overrides[k] > 0);
    $("reset-manual-rates-btn").classList.toggle("hidden", !hasManual);

    $("markets-tbody").innerHTML = RateEngine.ASSETS.filter((a) => a.id !== "TRY")
      .map((a) => {
        const q = rateBundle.rates[a.id] || { buying: 0, selling: 0, change: 0 };
        const ch = Number(q.change) || 0;
        const chCls = ch > 0 ? "val-pos" : ch < 0 ? "val-neg" : "";
        const manualVal = overrides[a.id] > 0 ? overrides[a.id] : "";

        return `
          <tr>
            <td>
              <div class="asset-cell">
                <span class="asset-dot" style="background:${a.color}"></span>
                <div>
                  <div class="asset-name">${escapeHtml(a.name)}</div>
                  <div class="asset-code">${escapeHtml(a.id)}</div>
                </div>
              </div>
            </td>
            <td class="num">${fmtTRY(q.buying)}</td>
            <td class="num">${fmtTRY(q.selling)}</td>
            <td class="num ${chCls}">${fmtPct(ch)}</td>
            <td class="num">
              <input
                type="number"
                step="any"
                min="0"
                class="manual-rate-input"
                data-manual-rate="${a.id}"
                value="${manualVal}"
                placeholder="Otomatik"
                aria-label="${escapeHtml(a.name)} özel kur"
              />
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function setTxAsset(assetId) {
    const asset = RateEngine.ASSET_MAP[assetId] || RateEngine.ASSETS[0];
    $("tx-asset").value = asset.id;
    $("tx-asset-dot").style.background = asset.color;
    $("tx-asset-label").textContent = `${asset.name} (${asset.unit})`;
    $("tx-asset-picker").style.setProperty("--picker-accent", asset.color);

    document.querySelectorAll(".asset-picker-option").forEach((opt) => {
      const sel = opt.dataset.assetOpt === asset.id;
      opt.classList.toggle("selected", sel);
      opt.setAttribute("aria-selected", sel ? "true" : "false");
    });
  }

  function closeAssetMenu() {
    $("tx-asset-menu").classList.add("hidden");
    $("tx-asset-picker").classList.remove("open");
    $("tx-asset-trigger").setAttribute("aria-expanded", "false");
  }

  function populateAssetSelects() {
    const optionsHtml = RateEngine.ASSETS.map(
      (a) => `<option value="${a.id}">${escapeHtml(a.name)} (${escapeHtml(a.unit)})</option>`
    ).join("");

    $("tx-asset-menu").innerHTML = RateEngine.ASSETS.map(
      (a) => `
      <button type="button" class="asset-picker-option" data-asset-opt="${a.id}" role="option" aria-selected="false">
        <span class="asset-picker-opt-left">
          <span class="asset-dot" style="background:${a.color}"></span>
          <span>${escapeHtml(a.name)}</span>
        </span>
        <span class="asset-picker-opt-unit">${escapeHtml(a.unit)}</span>
      </button>
    `
    ).join("");

    $("tx-filter-asset").innerHTML = `<option value="ALL">Tüm Varlıklar</option>` + optionsHtml;
    $("conv-from").innerHTML = optionsHtml;
    $("conv-to").innerHTML = optionsHtml;
    $("import-default-asset").innerHTML = optionsHtml;

    setTxAsset("GRA");
    $("conv-from").value = "GRA";
    $("conv-to").value = "TRY";
    $("import-default-asset").value = "GRA";
  }

  function updateConverter() {
    const amount = Number($("conv-amount").value) || 0;
    const fromId = $("conv-from").value || "GRA";
    const toId = $("conv-to").value || "TRY";

    const fromPrice = getPrice(fromId) || 1;
    const toPrice = getPrice(toId) || 1;
    const unitRatio = fromPrice / toPrice;
    const result = amount * unitRatio;

    const fromAsset = RateEngine.ASSET_MAP[fromId];
    const toAsset = RateEngine.ASSET_MAP[toId];

    $("conv-output").textContent = `${fmtNum(result, toId === "TRY" ? 2 : 4)} ${toAsset ? toAsset.unit : ""}`;
    $("conv-unit-rate").textContent = `1 ${fromAsset ? fromAsset.short : fromId} = ${fmtNum(unitRatio, 4)} ${toAsset ? toAsset.short : toId}`;
  }

  // =========================================================================
  // Transaction Modal
  // =========================================================================

  function setTxType(type) {
    activeTxType = type;
    document.querySelectorAll(".type-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.txType === type);
    });
  }

  function updateTxPreview() {
    const qty = Number($("tx-qty").value) || 0;
    const price = Number($("tx-price").value) || 0;
    $("tx-total-display").textContent = fmtTRY(qty * price);
    const asset = RateEngine.ASSET_MAP[$("tx-asset").value];
    $("tx-unit-hint").textContent = asset ? `(${asset.unit})` : "";
  }

  function openTxModal({ editId = "", defaultAsset = "GRA", defaultType = "buy" } = {}) {
    $("tx-form-error").classList.add("hidden");
    $("tx-edit-id").value = editId;
    closeAssetMenu();

    if (editId) {
      const tx = (vault.transactions || []).find((t) => t.id === editId);
      if (!tx) return;
      $("tx-modal-title").textContent = "İşlemi Düzenle";
      setTxType(tx.type);
      setTxAsset(tx.asset);
      $("tx-date").value = tx.date;
      $("tx-qty").value = tx.qty;
      $("tx-price").value = tx.unitPrice;
      $("tx-location").value = tx.location || "";
      $("tx-note").value = tx.note || "";
      $("tx-delete-btn").classList.remove("hidden");
    } else {
      $("tx-modal-title").textContent = "Yeni Alım / Satım Ekle";
      setTxType(defaultType);
      setTxAsset(defaultAsset);
      $("tx-date").value = todayISO();
      $("tx-qty").value = "";
      const live = getPrice(defaultAsset);
      $("tx-price").value = live > 0 ? Number(live.toFixed(2)) : "";
      $("tx-location").value = "";
      $("tx-note").value = "";
      $("tx-delete-btn").classList.add("hidden");
    }

    updateTxPreview();
    $("tx-modal").classList.remove("hidden");
    setTimeout(() => $("tx-qty").focus(), 40);
  }

  function closeTxModal() {
    closeAssetMenu();
    $("tx-modal").classList.add("hidden");
  }

  // =========================================================================
  // Settings, Backup & Export
  // =========================================================================

  function loadSettingsToForm() {
    const s = vault.settings || {};
    $("pref-rate-mode").value = s.rateMode || "buying";
    $("pref-autolock").value = String(s.autoLockMinutes ?? 15);
    $("pref-goal-title").value = s.goalTitle || "";
    $("pref-goal-amount").value = s.goalAmountTRY > 0 ? s.goalAmountTRY : "";
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCSV() {
    const csv = LedgerIO.buildCSV(vault.transactions || []);
    downloadFile(csv, `birikim-kasasi-islemler-${todayISO()}.csv`, "text/csv;charset=utf-8");
    toast("İşlem defteri CSV olarak indirildi.", "success");
  }

  function exportJSON() {
    const json = LedgerIO.buildJSON(vault.transactions || []);
    downloadFile(json, `birikim-kasasi-islemler-${todayISO()}.json`, "application/json;charset=utf-8");
    toast("İşlem defteri JSON olarak indirildi.", "success");
  }

  // =========================================================================
  // Bulk Import Modal (Not Defteri .txt / CSV / JSON)
  // =========================================================================

  let parsedImportRows = [];
  let importFilename = "";

  function openImportModal() {
    parsedImportRows = [];
    importFilename = "";
    $("import-textarea").value = "";
    $("import-file-badge").textContent = "";
    $("import-location").value = "";
    $("import-price-mode").value = "auto";
    $("import-default-asset").value = "GRA";
    $("import-preview-wrap").classList.add("hidden");
    $("import-confirm-btn").disabled = true;
    $("import-confirm-btn").textContent = "İşlemleri Kasaya Ekle";
    $("import-modal").classList.remove("hidden");
    setTimeout(() => $("import-textarea").focus(), 40);
  }

  function closeImportModal() {
    $("import-modal").classList.add("hidden");
  }

  function refreshImportPreview() {
    const raw = $("import-textarea").value || "";
    if (!raw.trim()) {
      parsedImportRows = [];
      $("import-preview-wrap").classList.add("hidden");
      $("import-confirm-btn").disabled = true;
      $("import-confirm-btn").textContent = "İşlemleri Kasaya Ekle";
      return;
    }

    const { format, rows } = LedgerIO.autoParseContent(raw, importFilename, {
      priceMode: $("import-price-mode").value,
      defaultAsset: $("import-default-asset").value,
    });

    parsedImportRows = rows.map((r) => ({ ...r, selected: r.ok }));

    const okRows = parsedImportRows.filter((r) => r.ok);
    const errCount = parsedImportRows.length - okRows.length;
    const totalTRY = okRows.reduce((s, r) => s + (r.totalTRY || 0), 0);

    const fmtLabel = format === "csv" ? "CSV" : format === "json" ? "JSON" : "Not Defteri";
    $("import-summary-text").textContent =
      errCount > 0
        ? `${fmtLabel}: ${okRows.length} geçerli, ${errCount} hatalı satır`
        : `${fmtLabel}: ${okRows.length} işlem başarıyla algılandı`;
    $("import-summary-total").textContent = `Toplam: ${fmtTRY(totalTRY)}`;

    $("import-preview-tbody").innerHTML = parsedImportRows
      .map((r, i) => {
        if (!r.ok) {
          return `
            <tr class="import-row-err">
              <td></td>
              <td colspan="6" class="mono" style="font-size:12px;">Satır ${r.lineNumber}: ${escapeHtml(r.raw || "(boş)")}</td>
              <td><span class="row-err-pill">${escapeHtml(r.error)}</span></td>
            </tr>
          `;
        }
        const asset = RateEngine.ASSET_MAP[r.tx.asset] || { name: r.tx.asset, unit: "", color: "#888" };
        const badge =
          r.tx.type === "buy"
            ? `<span class="badge badge-buy">Alım</span>`
            : `<span class="badge badge-sell">Satım</span>`;
        const statusNote = r.inferredYear
          ? "Hazır (yıl tamamlandı)"
          : r.missingDate
          ? "Hazır (bugün)"
          : "Hazır";
        return `
          <tr>
            <td><input type="checkbox" class="import-row-cb" data-import-idx="${i}" ${r.selected ? "checked" : ""} /></td>
            <td class="mono">${escapeHtml(r.tx.date)}</td>
            <td>${badge}</td>
            <td>
              <div class="asset-cell">
                <span class="asset-dot" style="background:${asset.color}"></span>
                <span>${escapeHtml(asset.short)}</span>
              </div>
            </td>
            <td class="num">${fmtQty(r.tx.qty, r.tx.asset)} ${escapeHtml(asset.unit)}</td>
            <td class="num">${fmtTRY(r.tx.unitPrice)}</td>
            <td class="num"><strong>${fmtTRY(r.totalTRY)}</strong></td>
            <td><span class="row-ok-pill">✓ ${statusNote}</span></td>
          </tr>
        `;
      })
      .join("");

    $("import-select-all").checked = okRows.length > 0;
    $("import-preview-wrap").classList.remove("hidden");
    updateImportConfirmState();
  }

  function updateImportConfirmState() {
    const selected = parsedImportRows.filter((r) => r.ok && r.selected);
    const btn = $("import-confirm-btn");
    btn.disabled = selected.length === 0;
    btn.textContent =
      selected.length > 0
        ? `${selected.length} İşlemi Kasaya Ekle`
        : "İşlemleri Kasaya Ekle";
  }

  async function importEncryptedFile(file) {
    if (!file || !sessionUser) return;
    try {
      const text = await file.text();
      const envelope = JSON.parse(text);
      if (!envelope || !envelope.ct || !envelope.salt || !envelope.iv) {
        throw new Error("Geçerli bir .kasa şifreli yedek dosyası değil.");
      }
      let decrypted;
      if (sessionPassword) {
        try {
          decrypted = await VaultCrypto.decryptVault(envelope, sessionPassword);
        } catch {
          const oldPw = window.prompt("Bu yedek dosyası farklı bir şifreyle oluşturulmuş. Yedek şifresini girin:");
          if (!oldPw) return;
          decrypted = await VaultCrypto.decryptVault(envelope, oldPw);
        }
      } else {
        const bakPw = window.prompt("Şifreli yedek dosyasının şifresini girin:");
        if (!bakPw) return;
        decrypted = await VaultCrypto.decryptVault(envelope, bakPw);
      }
      vault = {
        ...createEmptyVault(),
        ...decrypted,
        settings: { ...createEmptyVault().settings, ...(decrypted.settings || {}) },
      };
      await persistVault(true);
      loadSettingsToForm();
      renderAll();
      toast("Şifreli yedek çözüldü ve bulut hesabınıza aktarıldı!", "success");
    } catch (err) {
      toast(err.message || "Yedek dosyası açılamadı.", "error");
    }
  }

  async function finishCloudLogin(user, password = null) {
    sessionUser = user;
    sessionPassword = password;

    let docData;
    try {
      docData = await CloudVault.loadVaultDoc(user.uid);
    } catch (err) {
      await CloudVault.signOut();
      sessionUser = null;
      sessionPassword = null;
      throw err;
    }

    if (docData && (docData.data || docData.envelope)) {
      const hadOnlyEnvelope = Boolean(docData.envelope && !docData.data);
      const decoded = await decodeCloudDoc(docData, password);
      vault = {
        ...createEmptyVault(),
        ...decoded,
        settings: { ...createEmptyVault().settings, ...(decoded.settings || {}) },
      };
      // If user migrated from encrypted envelope to 1-click Google mode, persist clean cloud copy
      if (hadOnlyEnvelope && !password) {
        await persistVault(true);
        toast("Önceki verileriniz Google hesabınıza aktarıldı!", "success");
      }
    } else {
      // First time in Firestore: if same password matches legacy local vault, auto-migrate
      let migrated = false;
      if (password && VaultCrypto.hasLocalVault()) {
        try {
          const localEnv = VaultCrypto.loadLocalEnvelope();
          const decLocal = await VaultCrypto.decryptVault(localEnv, password);
          vault = {
            ...createEmptyVault(),
            ...decLocal,
            settings: { ...createEmptyVault().settings, ...(decLocal.settings || {}) },
          };
          await persistVault(true);
          VaultCrypto.clearLocalVault();
          migrated = true;
        } catch {
          vault = createEmptyVault();
          await persistVault(true);
        }
      } else {
        vault = createEmptyVault();
        await persistVault(true);
      }
      if (migrated) {
        toast("Bu bilgisayardaki tüm verileriniz otomatik olarak buluta aktarıldı!", "success");
      }
    }

    $("login-password").value = "";
    await enterUnlockedApp();
  }

  // =========================================================================
  // Theme Handling
  // =========================================================================

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
    $("theme-icon-sun").classList.toggle("hidden", theme === "light");
    $("theme-icon-moon").classList.toggle("hidden", theme !== "light");
  }

  // =========================================================================
  // Event Binding & Boot
  // =========================================================================

  function bindEvents() {
    // Password visibility toggle buttons
    document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = $(btn.dataset.togglePw);
        const isPw = input.type === "password";
        input.type = isPw ? "text" : "password";
        btn.textContent = isPw ? "Gizle" : "Göster";
      });
    });

    // Auth mode tabs: Giriş Yap / Kayıt Ol
    $("auth-mode-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-auth-mode]");
      if (!btn) return;
      const mode = btn.dataset.authMode;
      document.querySelectorAll(".auth-mode-btn").forEach((b) => {
        const active = b.dataset.authMode === mode;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      $("login-form").classList.toggle("hidden", mode !== "login");
      $("register-form").classList.toggle("hidden", mode !== "register");
      $("login-error").classList.add("hidden");
      $("login-info").classList.add("hidden");
    });

    // 1-Click Google Sign-In / Sign-Up
    $("google-login-btn").addEventListener("click", async () => {
      const errEl = $("login-error");
      const infoEl = $("login-info");
      errEl.classList.add("hidden");
      infoEl.classList.add("hidden");
      const btn = $("google-login-btn");
      btn.disabled = true;
      const origHtml = btn.innerHTML;
      btn.textContent = "Google ile bağlanılıyor…";

      try {
        const user = await CloudVault.signInWithGoogle();
        if (user) {
          await finishCloudLogin(user, null);
        }
      } catch (err) {
        errEl.textContent = err.message || "Google ile giriş yapılamadı.";
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    });

    // Forgot Password Reset Email
    $("forgot-pw-btn").addEventListener("click", async () => {
      const email = $("login-email").value.trim();
      const errEl = $("login-error");
      const infoEl = $("login-info");
      errEl.classList.add("hidden");
      infoEl.classList.add("hidden");

      if (!email) {
        errEl.textContent = "Şifre sıfırlama bağlantısı göndermek için önce e-posta adresinizi yazın.";
        errEl.classList.remove("hidden");
        $("login-email").focus();
        return;
      }

      try {
        await CloudVault.sendPasswordReset(email);
        infoEl.textContent = `Şifre sıfırlama bağlantısı ${email} adresine gönderildi (spam klasörünü de kontrol edin).`;
        infoEl.classList.remove("hidden");
      } catch (err) {
        errEl.textContent = err.message || "Sıfırlama e-postası gönderilemedi.";
        errEl.classList.remove("hidden");
      }
    });

    // Firebase Email + Password Login Form
    $("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("login-email").value.trim();
      const pw = $("login-password").value;
      const errEl = $("login-error");
      const infoEl = $("login-info");
      errEl.classList.add("hidden");
      infoEl.classList.add("hidden");

      const btn = $("login-submit-btn");
      btn.disabled = true;
      btn.textContent = "Giriş Yapılıyor…";

      try {
        const user = await CloudVault.signInWithEmail(email, pw);
        localStorage.setItem(LAST_EMAIL_KEY, email);
        await finishCloudLogin(user, pw);
      } catch (err) {
        errEl.textContent = err.message || "Giriş yapılamadı.";
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = "Giriş Yap";
      }
    });

    // Firebase Email + Password Register Form
    $("register-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("reg-email").value.trim();
      const pw = $("reg-password").value;
      const pw2 = $("reg-password-confirm").value;
      const errEl = $("login-error");
      const infoEl = $("login-info");
      errEl.classList.add("hidden");
      infoEl.classList.add("hidden");

      if (pw.length < 6) {
        errEl.textContent = "Şifre en az 6 karakter olmalıdır.";
        errEl.classList.remove("hidden");
        return;
      }
      if (pw !== pw2) {
        errEl.textContent = "Girilen şifreler birbiriyle eşleşmiyor.";
        errEl.classList.remove("hidden");
        return;
      }

      const btn = $("reg-submit-btn");
      btn.disabled = true;
      btn.textContent = "Hesap Oluşturuluyor…";

      try {
        const user = await CloudVault.signUpWithEmail(email, pw);
        localStorage.setItem(LAST_EMAIL_KEY, email);
        sessionUser = user;
        sessionPassword = pw;
        vault = createEmptyVault();
        if ($("reg-sample-data").checked) {
          vault.transactions = createSampleTransactions();
        }
        await persistVault(true);
        $("reg-password").value = "";
        $("reg-password-confirm").value = "";
        toast("Hesabınız oluşturuldu! Hoş geldiniz.", "success");
        await enterUnlockedApp();
      } catch (err) {
        errEl.textContent = err.message || "Hesap oluşturulamadı.";
        errEl.classList.remove("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = "Ücretsiz Hesap Oluştur";
      }
    });

    // Topbar controls
    document.querySelectorAll("[data-display-cur]").forEach((btn) => {
      btn.addEventListener("click", () => {
        displayCurrency = btn.dataset.displayCur;
        document.querySelectorAll("[data-display-cur]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderAll();
      });
    });

    $("refresh-rates-btn").addEventListener("click", () => refreshRates(false));
    $("markets-refresh-btn").addEventListener("click", () => refreshRates(false));
    $("cloud-sync-btn").addEventListener("click", () => pullCloudNow(false));

    $("privacy-toggle-btn").addEventListener("click", () => {
      const on = document.body.classList.toggle("privacy-mode");
      $("privacy-icon-show").classList.toggle("hidden", on);
      $("privacy-icon-hide").classList.toggle("hidden", !on);
      toast(on ? "Gizlilik modu açık (tutarlar gizlendi)." : "Gizlilik modu kapalı.", "info");
    });

    $("theme-toggle-btn").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    $("lock-vault-btn").addEventListener("click", () => lockVault("Çıkış yapıldı."));
    $("settings-logout-btn").addEventListener("click", () => lockVault("Çıkış yapıldı."));

    // Navigation Tabs
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.tab;
        document.querySelectorAll(".nav-tab").forEach((t) =>
          t.classList.toggle("active", t === tab)
        );
        document.querySelectorAll(".tab-panel").forEach((panel) =>
          panel.classList.toggle("active", panel.id === `tab-${target}`)
        );
      });
    });

    // Open Transaction Modal triggers
    $("open-tx-modal-btn").addEventListener("click", () => openTxModal());
    $("add-tx-from-holdings-btn").addEventListener("click", () => openTxModal());
    $("empty-add-btn").addEventListener("click", () => openTxModal());
    $("add-tx-from-ledger-btn").addEventListener("click", () => openTxModal());

    $("toggle-zero-holdings-btn").addEventListener("click", () => {
      showZeroHoldings = !showZeroHoldings;
      renderAll();
    });

    // Interactive Growth Chart Filter Pills & Clickable Donut Legend
    $("growth-chart-filters").addEventListener("click", (e) => {
      const pill = e.target.closest("[data-chart-filter]");
      if (!pill || !vault) return;
      activeChartFilter = pill.dataset.chartFilter || "ALL";
      const portfolio = computePortfolio();
      renderDonutChart(portfolio);
      renderGrowthChart(portfolio);
    });

    $("allocation-legend").addEventListener("click", (e) => {
      const row = e.target.closest("[data-chart-filter]");
      if (!row || !vault) return;
      const target = row.dataset.chartFilter;
      activeChartFilter = activeChartFilter === target ? "ALL" : target;
      const portfolio = computePortfolio();
      renderDonutChart(portfolio);
      renderGrowthChart(portfolio);
    });

    // Delegate Quick Buy/Sell from Holdings Table
    $("holdings-tbody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-quick-tx]");
      if (!btn) return;
      openTxModal({ defaultType: btn.dataset.quickTx, defaultAsset: btn.dataset.asset });
    });

    // Delegate Edit from Transactions Table
    $("tx-tbody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-edit-tx]");
      if (!btn) return;
      openTxModal({ editId: btn.dataset.editTx });
    });

    // Transaction Modal Events
    $("tx-modal-close").addEventListener("click", closeTxModal);
    $("tx-cancel-btn").addEventListener("click", closeTxModal);
    $("tx-modal").addEventListener("click", (e) => {
      if (e.target === $("tx-modal")) closeTxModal();
    });

    document.querySelectorAll(".type-btn").forEach((btn) => {
      btn.addEventListener("click", () => setTxType(btn.dataset.txType));
    });

    $("tx-asset-trigger").addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = $("tx-asset-menu");
      const opening = menu.classList.contains("hidden");
      menu.classList.toggle("hidden", !opening);
      $("tx-asset-picker").classList.toggle("open", opening);
      $("tx-asset-trigger").setAttribute("aria-expanded", opening ? "true" : "false");
    });

    $("tx-asset-menu").addEventListener("click", (e) => {
      const opt = e.target.closest("[data-asset-opt]");
      if (!opt) return;
      const assetId = opt.dataset.assetOpt;
      setTxAsset(assetId);
      closeAssetMenu();
      if (!$("tx-edit-id").value) {
        const live = getPrice(assetId);
        if (live > 0) $("tx-price").value = Number(live.toFixed(2));
      }
      updateTxPreview();
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#tx-asset-picker")) {
        closeAssetMenu();
      }
    });

    $("tx-fill-live-btn").addEventListener("click", () => {
      const live = getPrice($("tx-asset").value);
      if (live > 0) {
        $("tx-price").value = Number(live.toFixed(2));
        updateTxPreview();
      }
    });

    $("tx-qty").addEventListener("input", updateTxPreview);
    $("tx-price").addEventListener("input", updateTxPreview);

    $("tx-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = $("tx-form-error");
      errEl.classList.add("hidden");

      const qty = Number($("tx-qty").value);
      const unitPrice = Number($("tx-price").value);
      const date = $("tx-date").value;
      const asset = $("tx-asset").value;

      if (!(qty > 0) || !(unitPrice >= 0) || !date) {
        errEl.textContent = "Lütfen geçerli miktar, fiyat ve tarih girin.";
        errEl.classList.remove("hidden");
        return;
      }

      const editId = $("tx-edit-id").value;
      const entry = {
        id: editId || uid(),
        type: activeTxType,
        asset,
        qty,
        unitPrice,
        date,
        location: $("tx-location").value.trim(),
        note: $("tx-note").value.trim(),
        createdAt: Date.now(),
      };

      if (editId) {
        const idx = vault.transactions.findIndex((t) => t.id === editId);
        if (idx >= 0) {
          entry.createdAt = vault.transactions[idx].createdAt || Date.now();
          vault.transactions[idx] = entry;
        }
      } else {
        vault.transactions.push(entry);
      }

      const portfolio = computePortfolio();
      recordDailySnapshot(portfolio);
      await persistVault(true);
      renderAll();
      closeTxModal();
      toast(editId ? "İşlem güncellendi." : "İşlem şifreli kasaya kaydedildi.", "success");
    });

    $("tx-delete-btn").addEventListener("click", async () => {
      const editId = $("tx-edit-id").value;
      if (!editId) return;
      if (!window.confirm("Bu işlemi silmek istediğinize emin misiniz?")) return;
      vault.transactions = vault.transactions.filter((t) => t.id !== editId);
      await persistVault(true);
      renderAll();
      closeTxModal();
      toast("İşlem silindi.", "info");
    });

    // Filters, Export (CSV / JSON) & Bulk Import (Not Defteri / CSV / JSON)
    $("tx-search").addEventListener("input", renderTransactionsTable);
    $("tx-filter-asset").addEventListener("change", renderTransactionsTable);
    $("tx-filter-type").addEventListener("change", renderTransactionsTable);
    $("export-csv-btn").addEventListener("click", exportCSV);
    $("export-json-btn").addEventListener("click", exportJSON);

    $("open-import-modal-btn").addEventListener("click", openImportModal);
    $("import-modal-close").addEventListener("click", closeImportModal);
    $("import-cancel-btn").addEventListener("click", closeImportModal);
    $("import-modal").addEventListener("click", (e) => {
      if (e.target === $("import-modal")) closeImportModal();
    });

    $("import-pick-file-btn").addEventListener("click", () => $("import-file-input").click());
    $("import-file-input").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      importFilename = file.name || "";
      $("import-file-badge").textContent = `Seçilen dosya: ${importFilename}`;
      $("import-textarea").value = await file.text();
      refreshImportPreview();
    });

    $("import-clear-btn").addEventListener("click", () => {
      importFilename = "";
      $("import-file-badge").textContent = "";
      $("import-textarea").value = "";
      refreshImportPreview();
    });

    $("import-textarea").addEventListener("input", () => {
      importFilename = "";
      $("import-file-badge").textContent = "";
      refreshImportPreview();
    });
    $("import-price-mode").addEventListener("change", refreshImportPreview);
    $("import-default-asset").addEventListener("change", refreshImportPreview);

    $("import-select-all").addEventListener("change", (e) => {
      const checked = e.target.checked;
      parsedImportRows.forEach((r) => {
        if (r.ok) r.selected = checked;
      });
      document.querySelectorAll(".import-row-cb").forEach((cb) => {
        cb.checked = checked;
      });
      updateImportConfirmState();
    });

    $("import-preview-tbody").addEventListener("change", (e) => {
      const cb = e.target.closest(".import-row-cb");
      if (!cb) return;
      const idx = Number(cb.dataset.importIdx);
      if (parsedImportRows[idx]) {
        parsedImportRows[idx].selected = cb.checked;
        const okRows = parsedImportRows.filter((r) => r.ok);
        $("import-select-all").checked = okRows.length > 0 && okRows.every((r) => r.selected);
        updateImportConfirmState();
      }
    });

    $("import-confirm-btn").addEventListener("click", async () => {
      const chosen = parsedImportRows.filter((r) => r.ok && r.selected);
      if (chosen.length === 0) return;

      const defaultLoc = $("import-location").value.trim();
      const baseTime = Date.now();
      chosen.forEach((r, idx) => {
        vault.transactions.push({
          id: uid(),
          type: r.tx.type,
          asset: r.tx.asset,
          qty: r.tx.qty,
          unitPrice: r.tx.unitPrice,
          date: r.tx.date,
          location: r.tx.location || defaultLoc,
          note: r.tx.note || "",
          createdAt: baseTime + idx,
        });
      });

      const portfolio = computePortfolio();
      recordDailySnapshot(portfolio);
      await persistVault(true);
      renderAll();
      closeImportModal();
      toast(`${chosen.length} işlem şifreli kasaya eklendi!`, "success");
    });

    // Markets manual override
    $("markets-tbody").addEventListener("change", async (e) => {
      const input = e.target.closest("[data-manual-rate]");
      if (!input || !vault) return;
      const id = input.dataset.manualRate;
      const val = Number(input.value);
      vault.settings.manualRates = vault.settings.manualRates || {};
      if (val > 0) {
        vault.settings.manualRates[id] = val;
      } else {
        delete vault.settings.manualRates[id];
      }
      await persistVault(true);
      renderAll();
      toast("Özel kur güncellendi.", "info");
    });

    $("reset-manual-rates-btn").addEventListener("click", async () => {
      vault.settings.manualRates = {};
      await persistVault(true);
      renderAll();
      toast("Tüm manuel kurlar sıfırlandı, canlı kurlar aktif.", "success");
    });

    // Converter
    $("conv-amount").addEventListener("input", updateConverter);
    $("conv-from").addEventListener("change", updateConverter);
    $("conv-to").addEventListener("change", updateConverter);
    $("conv-swap-btn").addEventListener("click", () => {
      const tmp = $("conv-from").value;
      $("conv-from").value = $("conv-to").value;
      $("conv-to").value = tmp;
      updateConverter();
    });

    // Settings: Preferences
    $("preferences-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      vault.settings.rateMode = $("pref-rate-mode").value;
      vault.settings.autoLockMinutes = Number($("pref-autolock").value);
      vault.settings.goalTitle = $("pref-goal-title").value.trim();
      vault.settings.goalAmountTRY = Number($("pref-goal-amount").value) || 0;
      await persistVault(true);
      resetAutoLockTimer();
      renderAll();
      toast("Tercihler kaydedildi.", "success");
    });

    // Settings: Encrypted Backup Download / Upload
    $("download-backup-btn").addEventListener("click", async () => {
      const pw =
        sessionPassword ||
        window.prompt("İndirilecek şifreli .kasa yedeği için bir şifre belirleyin (en az 6 karakter):");
      if (!pw || pw.length < 6) {
        if (pw !== null) toast("Yedek şifresi en az 6 karakter olmalıdır.", "error");
        return;
      }
      const envelope = await VaultCrypto.encryptVault(vault, pw);
      downloadFile(
        JSON.stringify(envelope, null, 2),
        `my-yedek-${todayISO()}.kasa.json`,
        "application/json"
      );
      toast("AES-256 şifreli yedek dosyası indirildi.", "success");
    });

    $("upload-backup-btn").addEventListener("click", () => $("settings-file-input").click());
    $("settings-file-input").addEventListener("change", (e) => {
      importEncryptedFile(e.target.files[0]);
      e.target.value = "";
    });

    // Settings: Firebase Manual Sync & Legacy Local Migration
    $("cloud-manual-sync-btn").addEventListener("click", () => pullCloudNow(false));

    $("legacy-import-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const oldPw = $("legacy-pw-input").value;
      if (!oldPw) return;
      try {
        const localEnv = VaultCrypto.loadLocalEnvelope();
        if (!localEnv) {
          toast("Eski yerel kayıt bulunamadı.", "info");
          updateCloudSyncUI("synced");
          return;
        }
        const decLocal = await VaultCrypto.decryptVault(localEnv, oldPw);
        const oldTxs = Array.isArray(decLocal.transactions) ? decLocal.transactions : [];
        if (oldTxs.length > 0) {
          const existingIds = new Set((vault.transactions || []).map((t) => t.id));
          oldTxs.forEach((tx) => {
            if (!existingIds.has(tx.id)) vault.transactions.push(tx);
          });
        }
        if (decLocal.settings) {
          vault.settings = { ...vault.settings, ...decLocal.settings };
        }
        await persistVault(true);
        VaultCrypto.clearLocalVault();
        $("legacy-pw-input").value = "";
        updateCloudSyncUI("synced");
        loadSettingsToForm();
        renderAll();
        toast(`${oldTxs.length} eski işlem bulut hesabınıza aktarıldı!`, "success");
      } catch {
        toast("Eski yerel kasa şifresi hatalı.", "error");
      }
    });

    $("legacy-dismiss-btn").addEventListener("click", () => {
      if (!window.confirm("Bu tarayıcıdaki eski yerel kasa kaydı silinsin mi? (Bulut hesabınız etkilenmez.)")) {
        return;
      }
      VaultCrypto.clearLocalVault();
      updateCloudSyncUI("synced");
      toast("Eski yerel kayıt temizlendi.", "info");
    });

    // Settings: Change Password (for Email/Password logins)
    $("change-pw-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const hasPasswordProvider = Boolean(
        sessionUser &&
          Array.isArray(sessionUser.providerData) &&
          sessionUser.providerData.some((p) => p && p.providerId === "password")
      );
      if (!hasPasswordProvider) {
        toast("Google hesabıyla giriş yaptınız; şifrenizi Google Hesabınızdan yönetebilirsiniz.", "info");
        return;
      }
      const cur = $("current-pw-input").value;
      const next = $("new-pw-input").value;
      const next2 = $("new-pw-confirm-input").value;

      if (!cur) {
        toast("Mevcut şifrenizi girin.", "error");
        return;
      }
      if (next.length < 6) {
        toast("Yeni şifre en az 6 karakter olmalıdır.", "error");
        return;
      }
      if (next !== next2) {
        toast("Yeni şifreler eşleşmiyor.", "error");
        return;
      }

      try {
        await CloudVault.changePassword(cur, next);
        sessionPassword = next;
        $("current-pw-input").value = "";
        $("new-pw-input").value = "";
        $("new-pw-confirm-input").value = "";
        toast("Giriş şifreniz güncellendi.", "success");
      } catch (err) {
        toast(err.message || "Şifre güncellenemedi.", "error");
      }
    });

    // Danger Zone Wipe (Clears all transactions in cloud vault)
    $("danger-wipe-btn").addEventListener("click", async () => {
      if (
        !window.confirm(
          "DİKKAT: Hesabınızdaki tüm işlemler kalıcı olarak silinecek! Önce yedek almanız önerilir. Devam edilsin mi?"
        )
      ) {
        return;
      }
      vault = createEmptyVault();
      await persistVault(true);
      renderAll();
      toast("Tüm kayıtlar temizlendi.", "info");
    });

    // Activity listeners for auto-lock
    ["click", "keydown", "pointerdown"].forEach((evt) => {
      window.addEventListener(evt, () => {
        if (vault) resetAutoLockTimer();
      }, { passive: true });
    });

    // ESC closes modals
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("tx-modal").classList.contains("hidden")) closeTxModal();
        if (!$("import-modal").classList.contains("hidden")) closeImportModal();
      }
    });
  }

  async function init() {
    const savedTheme = localStorage.getItem(THEME_KEY) || "dark";
    applyTheme(savedTheme);

    const lastEmail = localStorage.getItem(LAST_EMAIL_KEY) || "";
    if (lastEmail) {
      $("login-email").value = lastEmail;
    }

    bindEvents();

    // Handle returning Google redirect sign-in or active browser tab session
    try {
      const activeUser = await CloudVault.checkRedirectOrSession();
      if (activeUser) {
        await finishCloudLogin(activeUser, null);
      } else {
        $("boot-screen").classList.add("hidden");
        $("auth-screen").classList.remove("hidden");
      }
    } catch (err) {
      $("boot-screen").classList.add("hidden");
      $("auth-screen").classList.remove("hidden");
      const errEl = $("login-error");
      errEl.textContent = err.message || "Giriş tamamlanamadı.";
      errEl.classList.remove("hidden");
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
