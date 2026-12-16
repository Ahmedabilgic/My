/**
 * Birikim Kasası — Main Application Controller
 * Portfolio Accounting (Weighted Average Cost), Charts, Live Rates, Encrypted Persistence
 */

(() => {
  "use strict";

  const THEME_KEY = "birikim_kasasi_theme";
  const LAST_EMAIL_KEY = "birikim_kasasi_last_email";
  const ACTIVE_VAULT_KEY = "birikim_kasasi_active_vault_v1";
  const RATE_REFRESH_MS = 60_000;
  const CLIENT_ID = "cli_" + Math.random().toString(36).slice(2, 10);

  // In-memory unlocked session state (wiped completely on lock/signout)
  let sessionUser = null;
  let sessionPassword = null;
  let vault = null;
  let activeVaultUid = null;
  let activeVaultOwnerEmail = "";
  let ownSharedWith = [];
  let availableVaults = [];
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
  ]);

  let displayCurrency = "TRY";
  let showZeroHoldings = false;
  let activeTxType = "buy";
  let activeChartFilter = "ALL";
  let activeChartRange = "ALL";
  let activeMonthlyMode = "TRY";
  let scenarioOverrides = {};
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
    const isCrypto = assetId === "BTC" || assetId === "ETH";
    const decimals = isWholeCoin && Number.isInteger(n) ? 0 : Math.abs(n) < 1 ? (isCrypto ? 4 : 4) : 2;
    return n.toLocaleString("tr-TR", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: isCrypto ? 6 : 4,
    });
  }

  const TR_MONTHS_SHORT = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

  function fmtShortDateTR(iso) {
    if (!iso || iso.length < 10) return iso || "";
    const [y, m, d] = iso.split("-");
    const mi = Number(m) - 1;
    if (mi < 0 || mi > 11) return iso;
    return `${Number(d)} ${TR_MONTHS_SHORT[mi]} ${y}`;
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

  function isOwnVault() {
    return Boolean(sessionUser && activeVaultUid === sessionUser.uid);
  }

  function renderVaultSwitcherAndSharing() {
    const switcherWrap = $("vault-switcher-wrap");
    const switcherSel = $("vault-switcher-select");

    if (switcherWrap && switcherSel) {
      if (availableVaults.length > 1) {
        switcherSel.innerHTML = availableVaults
          .map((v) => `<option value="${escapeHtml(v.uid)}">${escapeHtml(v.label)}</option>`)
          .join("");
        switcherSel.value = activeVaultUid || (sessionUser && sessionUser.uid) || "";
        switcherWrap.classList.remove("hidden");
      } else {
        switcherWrap.classList.add("hidden");
      }
    }

    const own = isOwnVault();
    $("share-owner-view").classList.toggle("hidden", !own);
    $("share-guest-view").classList.toggle("hidden", own);
    $("danger-zone-wrap").classList.toggle("hidden", !own);

    if (own) {
      const listEl = $("shared-members-list");
      const inviteActions = $("share-invite-actions");
      if (inviteActions) inviteActions.classList.toggle("hidden", ownSharedWith.length === 0);
      if (ownSharedWith.length === 0) {
        listEl.innerHTML = `<div class="muted-copy">Henüz kimseyle paylaşılmadı. Sadece siz erişebilirsiniz.</div>`;
      } else {
        listEl.innerHTML = ownSharedWith
          .map(
            (em) => `
            <div class="shared-member-row">
              <span class="shared-member-email">${escapeHtml(em)}</span>
              <button type="button" class="btn-table" data-revoke-email="${escapeHtml(em)}">Yetkiyi Kaldır</button>
            </div>
          `
          )
          .join("");
      }
    } else {
      $("share-guest-owner").textContent = activeVaultOwnerEmail || "Ortak Kasa Sahibi";
    }
  }

  async function switchActiveVault(targetUid, silent = false) {
    if (!sessionUser || !targetUid) return;
    const targetInfo = availableVaults.find((v) => v.uid === targetUid);
    if (!targetInfo) return;

    updateCloudSyncUI("syncing");
    try {
      const docData = await CloudVault.loadVaultDoc(targetUid);
      let decoded = null;
      if (docData && (docData.data || docData.envelope)) {
        decoded = await decodeCloudDoc(docData, targetInfo.isOwner ? sessionPassword : null);
      }
      activeVaultUid = targetUid;
      activeVaultOwnerEmail = targetInfo.ownerEmail || "";
      if (targetInfo.isOwner && Array.isArray(docData?.sharedWith)) {
        ownSharedWith = docData.sharedWith;
      }
      localStorage.setItem(ACTIVE_VAULT_KEY, targetUid);

      vault = decoded
        ? {
            ...createEmptyVault(),
            ...decoded,
            settings: { ...createEmptyVault().settings, ...(decoded.settings || {}) },
          }
        : createEmptyVault();

      scenarioOverrides = {};
      startLiveCloudListener();
      renderVaultSwitcherAndSharing();
      loadSettingsToForm();
      renderAll();
      updateCloudSyncUI("synced");
      if (!silent) {
        toast(
          targetInfo.isOwner
            ? "Kendi kişisel kasanıza geçildi."
            : `Ortak kasaya geçildi (${targetInfo.ownerEmail || "Paylaşılan"}).`,
          "info"
        );
      }
    } catch (err) {
      updateCloudSyncUI("idle");
      toast(err.message || "Kasa yüklenemedi.", "error");
    }
  }

  async function persistVault(pushCloud = true) {
    if (!vault || !sessionUser || !activeVaultUid) return;
    if (!pushCloud) return;

    updateCloudSyncUI("syncing");
    try {
      const payload = { mode: "cloud", data: vault, envelope: null };
      if (isOwnVault() && sessionUser.email) {
        payload.ownerEmail = sessionUser.email.trim().toLowerCase();
      }
      await CloudVault.saveVaultDoc(activeVaultUid, payload, CLIENT_ID);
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
    if (!sessionUser || !activeVaultUid) return;
    updateCloudSyncUI("syncing");
    try {
      const docData = await CloudVault.loadVaultDoc(activeVaultUid);
      const decoded = await decodeCloudDoc(docData, isOwnVault() ? sessionPassword : null);
      if (decoded) {
        vault = {
          ...createEmptyVault(),
          ...decoded,
          settings: { ...createEmptyVault().settings, ...(decoded.settings || {}) },
        };
        if (isOwnVault() && Array.isArray(docData?.sharedWith)) {
          ownSharedWith = docData.sharedWith;
          renderVaultSwitcherAndSharing();
        }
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
    if (!sessionUser || !activeVaultUid) return;
    CloudVault.listenVaultDoc(activeVaultUid, async (docData, fromClientId) => {
      if (!sessionUser || fromClientId === CLIENT_ID) return;
      try {
        let decoded = null;
        if (docData.data && typeof docData.data === "object") {
          decoded = docData.data;
        } else if (docData.envelope && isOwnVault() && sessionPassword) {
          decoded = await VaultCrypto.decryptVault(docData.envelope, sessionPassword);
        }
        if (!decoded) return;
        vault = {
          ...createEmptyVault(),
          ...decoded,
          settings: { ...createEmptyVault().settings, ...(decoded.settings || {}) },
        };
        if (isOwnVault() && Array.isArray(docData.sharedWith)) {
          ownSharedWith = docData.sharedWith;
          renderVaultSwitcherAndSharing();
        }
        loadSettingsToForm();
        renderAll();
        const statusEl = $("cloud-status-msg");
        if (statusEl) {
          statusEl.textContent = `Anlık güncellendi • ${new Date().toLocaleTimeString("tr-TR")}`;
        }
        updateCloudSyncUI("synced");
        const isShared = !isOwnVault() || ownSharedWith.length > 0;
        toast(
          isShared ? "Ortak kasadaki değişiklik anlık eşitlendi." : "Diğer cihazdaki değişiklik anlık eşitlendi.",
          "info"
        );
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
    activeVaultUid = null;
    activeVaultOwnerEmail = "";
    ownSharedWith = [];
    availableVaults = [];
    scenarioOverrides = {};
    if (rateTimer) clearInterval(rateTimer);
    if (autoLockTimer) clearTimeout(autoLockTimer);

    // Scrub sensitive tables from DOM
    $("holdings-tbody").innerHTML = "";
    $("tx-tbody").innerHTML = "";
    $("total-wealth-value").textContent = "—";
    $("vault-switcher-wrap").classList.add("hidden");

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
    renderVaultSwitcherAndSharing();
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
    renderAnalytics(portfolio);
    renderMarketsTable();
    updateConverter();
    renderSimulators(portfolio);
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
        <svg viewBox="0 0 200 200" width="184" height="184">
          <circle cx="100" cy="100" r="74" fill="none" stroke="var(--bg-subtle)" stroke-width="18"></circle>
          <text x="100" y="104" text-anchor="middle" fill="var(--text-muted)" font-size="12">Veri yok</text>
        </svg>
      `;
      legendEl.innerHTML = `<div class="muted-copy">Portföyünüze varlık eklediğinizde dağılım grafiği burada oluşur.</div>`;
      return;
    }

    // Group physical gold coins (Çeyrek, Yarım, Tam, Cumhuriyet) together; keep Gram Altın separate
    const groups = [];
    let physVal = 0;
    let physCost = 0;
    const physNames = [];

    for (const item of active) {
      if (PHYSICAL_GOLD_IDS.has(item.asset.id)) {
        physVal += item.currentValue;
        physCost += item.costBasis;
        physNames.push(item.asset.short);
      } else {
        groups.push({
          key: item.asset.id,
          label: item.asset.name,
          sub: `${fmtQty(item.qty, item.asset.id)} ${item.asset.unit}`,
          color: item.asset.color,
          value: item.currentValue,
          cost: item.costBasis,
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
        cost: physCost,
      });
    }

    groups.sort((a, b) => b.value - a.value);
    groups.forEach((g) => {
      g.sharePct = p.totalValueTRY > 0 ? (g.value / p.totalValueTRY) * 100 : 0;
      g.pl = g.value - g.cost;
      g.plPct = g.cost > 0 ? (g.pl / g.cost) * 100 : 0;
    });

    const r = 74;
    const cx = 100;
    const cy = 100;
    const circ = 2 * Math.PI * r;
    const gap = groups.length > 1 ? 3.5 : 0;
    let offset = 0;

    const slices = groups
      .map((g, idx) => {
        const frac = g.value / p.totalValueTRY;
        const rawLen = frac * circ;
        const drawLen = Math.max(3, rawLen - gap);
        const seg = `<circle class="donut-slice" data-slice-idx="${idx}" data-chart-filter="${g.key}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${g.color}" stroke-width="18" stroke-linecap="${groups.length > 1 ? "butt" : "round"}" stroke-dasharray="${drawLen.toFixed(2)} ${(circ - drawLen).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(g.label)}: %${fmtNum(g.sharePct, 1)}</title></circle>`;
        offset += rawLen;
        return seg;
      })
      .join("");

    const defaultCenterLabel = "TOPLAM";
    const defaultCenterValue = fmtCompactTRY(p.totalValueTRY);
    const defaultCenterSub = `${groups.length} ${groups.length === 1 ? "varlık" : "grup"}`;

    donutEl.innerHTML = `
      <svg viewBox="0 0 200 200" width="184" height="184" role="img" aria-label="Varlık Dağılım Grafiği">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="18"></circle>
        <circle cx="${cx}" cy="${cy}" r="58" fill="none" stroke="var(--border)" stroke-width="1" stroke-dasharray="2 4" opacity="0.7"></circle>
        ${slices}
        <text id="donut-center-label" x="${cx}" y="86" text-anchor="middle" fill="var(--text-muted)" font-size="10.5" font-weight="600" letter-spacing="0.06em">${escapeHtml(defaultCenterLabel)}</text>
        <text id="donut-center-val" class="masked-num" x="${cx}" y="108" text-anchor="middle" fill="var(--text)" font-size="17" font-weight="700" font-family="var(--font-mono)">${escapeHtml(defaultCenterValue)}</text>
        <text id="donut-center-sub" x="${cx}" y="124" text-anchor="middle" fill="var(--text-muted)" font-size="10.5" font-family="var(--font-mono)">${escapeHtml(defaultCenterSub)}</text>
      </svg>
    `;

    legendEl.innerHTML = groups
      .map((g, idx) => {
        const plCls = g.pl > 0.01 ? "val-pos" : g.pl < -0.01 ? "val-neg" : "";
        const plLabel = g.cost > 0 ? `${fmtPct(g.plPct)}` : "—";
        return `
        <div class="legend-item ${activeChartFilter === g.key ? "active" : ""}" data-chart-filter="${g.key}" data-slice-idx="${idx}" style="--item-accent:${g.color}" title="Grafikte ${escapeHtml(g.label)} filtresini göster">
          <div class="legend-top">
            <div class="legend-left">
              <span class="asset-dot" style="background:${g.color}"></span>
              <div class="legend-text-wrap">
                <span class="legend-title">${escapeHtml(g.label)}</span>
                ${g.sub ? `<span class="legend-sub masked-num">${escapeHtml(g.sub)}</span>` : ""}
              </div>
            </div>
            <div class="legend-right masked-num">
              <div class="legend-val-row">
                <span class="legend-val">${fmtDisplayCurrency(g.value)}</span>
                <span class="legend-pct-pill">%${fmtNum(g.sharePct, 1)}</span>
              </div>
              <span class="legend-pl ${plCls}">${plLabel}</span>
            </div>
          </div>
          <div class="legend-bar-track">
            <div class="legend-bar-fill" style="width:${Math.min(100, g.sharePct).toFixed(1)}%;background:${g.color};"></div>
          </div>
        </div>
      `;
      })
      .join("");

    // Synchronized hover highlight between donut slices & legend cards
    const centerLblEl = donutEl.querySelector("#donut-center-label");
    const centerValEl = donutEl.querySelector("#donut-center-val");
    const centerSubEl = donutEl.querySelector("#donut-center-sub");
    const sliceEls = donutEl.querySelectorAll(".donut-slice");

    const setHoverSlice = (idx) => {
      if (idx === null || !groups[idx]) {
        sliceEls.forEach((s) => s.classList.remove("is-hovered", "is-dimmed"));
        centerLblEl.textContent = defaultCenterLabel;
        centerValEl.textContent = defaultCenterValue;
        centerSubEl.textContent = defaultCenterSub;
        return;
      }
      const g = groups[idx];
      sliceEls.forEach((s, i) => {
        s.classList.toggle("is-hovered", i === idx);
        s.classList.toggle("is-dimmed", groups.length > 1 && i !== idx);
      });
      centerLblEl.textContent = g.label.length > 14 ? g.label.slice(0, 13) + "…" : g.label;
      centerValEl.textContent = `%${fmtNum(g.sharePct, 1)}`;
      centerSubEl.textContent = fmtCompactTRY(g.value);
    };

    sliceEls.forEach((s) => {
      const idx = Number(s.dataset.sliceIdx);
      s.addEventListener("pointerenter", () => setHoverSlice(idx));
      s.addEventListener("pointerleave", () => setHoverSlice(null));
      s.addEventListener("click", () => {
        const key = s.dataset.chartFilter;
        activeChartFilter = activeChartFilter === key ? "ALL" : key;
        const portfolio = computePortfolio();
        renderDonutChart(portfolio);
        renderGrowthChart(portfolio);
      });
    });

    legendEl.querySelectorAll(".legend-item").forEach((el) => {
      const idx = Number(el.dataset.sliceIdx);
      el.addEventListener("pointerenter", () => setHoverSlice(idx));
      el.addEventListener("pointerleave", () => setHoverSlice(null));
    });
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
      { id: "BTC", label: "Bitcoin" },
      { id: "ETH", label: "Ethereum" },
      { id: "USDT", label: "USDT" },
      { id: "VADELI", label: "Vadeli" },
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

  function filterPointsByRange(allPoints, range) {
    if (range === "ALL" || allPoints.length <= 1) return allPoints;
    const daysMap = { "1M": 30, "3M": 90, "6M": 180, "1Y": 365 };
    const days = daysMap[range];
    if (!days) return allPoints;

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffISO = cutoff.toISOString().slice(0, 10);

    const inWindow = allPoints.filter((pt) => pt.date >= cutoffISO);
    const before = allPoints.filter((pt) => pt.date < cutoffISO);
    if (inWindow.length === 0) return allPoints.slice(-2);
    if (before.length > 0 && inWindow[0].date > cutoffISO) {
      return [{ ...before[before.length - 1], date: cutoffISO }, ...inWindow];
    }
    return inWindow;
  }

  function niceCeiling(rawMax) {
    if (!(rawMax > 0)) return 100;
    const exp = Math.pow(10, Math.floor(Math.log10(rawMax)));
    const frac = rawMax / exp;
    let nice;
    if (frac <= 1.2) nice = 1.2;
    else if (frac <= 1.5) nice = 1.5;
    else if (frac <= 2) nice = 2;
    else if (frac <= 3) nice = 3;
    else if (frac <= 4) nice = 4;
    else if (frac <= 5) nice = 5;
    else if (frac <= 6) nice = 6;
    else if (frac <= 8) nice = 8;
    else nice = 10;
    return nice * exp;
  }

  function buildSmoothPath(coords) {
    if (coords.length === 0) return "";
    if (coords.length === 1) return `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
    if (coords.length === 2) {
      return `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)} L${coords[1].x.toFixed(1)},${coords[1].y.toFixed(1)}`;
    }
    // Monotone-friendly cubic Bezier (clamped tangents so curve never overshoots)
    let d = `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const p0 = coords[Math.max(0, i - 1)];
      const p1 = coords[i];
      const p2 = coords[i + 1];
      const p3 = coords[Math.min(coords.length - 1, i + 2)];
      const dx = p2.x - p1.x;
      const tension = 0.22;
      const cp1x = p1.x + dx * 0.35;
      const cp2x = p2.x - dx * 0.35;
      let cp1y = p1.y + (p2.y - p0.y) * tension;
      let cp2y = p2.y - (p3.y - p1.y) * tension;
      const minY = Math.min(p1.y, p2.y);
      const maxY = Math.max(p1.y, p2.y);
      cp1y = Math.max(minY, Math.min(maxY, cp1y));
      cp2y = Math.max(minY, Math.min(maxY, cp2y));
      d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
    }
    return d;
  }

  function renderGrowthChart(p) {
    const box = $("growth-chart");
    const filtersEl = $("growth-chart-filters");
    const metaEl = $("growth-chart-meta");
    const stripEl = $("growth-summary-strip");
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

    // Sync active range pill UI
    document.querySelectorAll("[data-chart-range]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.chartRange === activeChartRange);
    });

    if (dotEl) dotEl.style.background = currentDef.color;

    const filteredTxs = allTxs.filter((tx) => currentDef.match(tx.asset));

    // Compute current total value & cost for the selected filter
    const filteredRows = p.rows.filter((r) => currentDef.match(r.asset.id));
    const filteredValTRY = filteredRows.reduce((s, r) => s + r.currentValue, 0);
    const filteredCostTRY = filteredRows.reduce((s, r) => s + r.costBasis, 0);

    const renderSummaryStrip = (valTRY, costTRY, dateLabel = "") => {
      if (!stripEl) return;
      if (filteredTxs.length === 0) {
        stripEl.classList.add("hidden");
        return;
      }
      const pl = valTRY - costTRY;
      const pct = costTRY > 0 ? (pl / costTRY) * 100 : 0;
      const plCls = pl > 0.01 ? "pos" : pl < -0.01 ? "neg" : "";
      const plTextCls = pl > 0.01 ? "val-pos" : pl < -0.01 ? "val-neg" : "";
      stripEl.classList.remove("hidden");
      stripEl.innerHTML = `
        <div class="growth-stat">
          <span class="growth-stat-label">${dateLabel ? escapeHtml(dateLabel) + " · Değer" : "Güncel Değer"}</span>
          <span class="growth-stat-val masked-num">${escapeHtml(fmtDisplayCurrency(valTRY))}</span>
        </div>
        <div class="growth-stat">
          <span class="growth-stat-label">Toplam Maliyet</span>
          <span class="growth-stat-val masked-num">${escapeHtml(fmtDisplayCurrency(costTRY))}</span>
        </div>
        <div class="growth-stat">
          <span class="growth-stat-label">Net Kâr / Zarar</span>
          <div class="growth-stat-val-row masked-num">
            <span class="growth-stat-val ${plTextCls}">${escapeHtml(fmtDisplayCurrency(pl, true))}</span>
            <span class="growth-stat-pill ${plCls}">${escapeHtml(fmtPct(pct))}</span>
          </div>
        </div>
      `;
    };

    if (metaEl) {
      metaEl.textContent =
        filteredTxs.length > 0
          ? `${currentDef.label} · ${filteredTxs.length} işlem üzerinden maliyet ve değer seyri`
          : "Zaman içi toplam maliyet ve değer seyri";
    }
    renderSummaryStrip(filteredValTRY, filteredCostTRY);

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

    const sortedAll = [...pointsMap.values()].sort((a, b) => a.date.localeCompare(b.date));
    const points = filterPointsByRange(sortedAll, activeChartRange);

    if (points.length === 0) {
      box.innerHTML = `<div class="muted-copy" style="padding:48px 0;text-align:center;">İşlem eklendikçe birikim gelişim eğrisi burada görünecek.</div>`;
      return;
    }

    const singleDay = points.length === 1;
    if (singleDay) {
      points.unshift({ ...points[0], date: points[0].date });
    }

    const W = 600;
    const H = 228;
    const padL = 56;
    const padR = 16;
    const padT = 16;
    const padB = 30;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const rawMax = Math.max(1, ...points.map((pt) => Math.max(pt.valueTRY || 0, pt.costTRY || 0)));
    const maxVal = niceCeiling(rawMax * 1.08);

    const xFor = (i) => padL + (i / Math.max(1, points.length - 1)) * innerW;
    const yFor = (v) => padT + innerH - (Math.max(0, v) / maxVal) * innerH;

    const valCoords = points.map((pt, i) => ({ x: xFor(i), y: yFor(pt.valueTRY) }));
    const costCoords = points.map((pt, i) => ({ x: xFor(i), y: yFor(pt.costTRY) }));

    const valPath = buildSmoothPath(valCoords);
    const costPath = buildSmoothPath(costCoords);
    const areaPath = `${valPath} L${valCoords[valCoords.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${valCoords[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

    const lastPt = points[points.length - 1];
    const lastCoord = valCoords[valCoords.length - 1];
    const strokeCol = currentDef.color;
    const gradId = `chartGrad_${activeChartFilter}`;

    // Clean 4-level Y-axis gridlines (0, 1/3, 2/3, max)
    const yTicks = [0, 1 / 3, 2 / 3, 1].map((frac) => {
      const val = maxVal * frac;
      const y = yFor(val);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" ${frac > 0 ? 'stroke-dasharray="3 4"' : ""} stroke-width="1" />
        <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--text-muted)" font-size="10" font-family="var(--font-mono)">${escapeHtml(fmtCompactTRY(val))}</text>
      `;
    }).join("");

    // Evenly spaced readable Turkish X-axis date ticks (up to 4)
    const tickCount = Math.min(4, points.length);
    const xTickIndices = [];
    for (let t = 0; t < tickCount; t++) {
      const idx = Math.round((t / Math.max(1, tickCount - 1)) * (points.length - 1));
      if (!xTickIndices.includes(idx)) xTickIndices.push(idx);
    }
    const fmtAxisDate = (iso) => {
      if (!iso || iso.length < 10) return iso || "";
      const [, m, d] = iso.split("-");
      return `${Number(d)} ${TR_MONTHS_SHORT[Number(m) - 1] || m}`;
    };
    const xTicksHtml = xTickIndices
      .map((idx, pos) => {
        const anchor = pos === 0 ? "start" : pos === xTickIndices.length - 1 ? "end" : "middle";
        return `<text x="${xFor(idx).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" fill="var(--text-muted)" font-size="10.5" font-family="var(--font-mono)">${escapeHtml(fmtAxisDate(points[idx].date))}</text>`;
      })
      .join("");

    // Subtle milestone dots for transaction points
    const milestoneDots =
      points.length <= 24
        ? valCoords
            .slice(0, -1)
            .map(
              (c) =>
                `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="2.6" fill="var(--bg-elevated)" stroke="${strokeCol}" stroke-width="1.6" opacity="0.85" />`
            )
            .join("")
        : "";

    box.innerHTML = `
      <svg class="growth-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(currentDef.label)} Birikim Gelişim Grafiği">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeCol}" stop-opacity="0.28" />
            <stop offset="100%" stop-color="${strokeCol}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${yTicks}
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${costPath}" fill="none" stroke="var(--text-muted)" stroke-width="1.7" stroke-dasharray="5 4" opacity="0.8" />
        <path d="${valPath}" fill="none" stroke="${strokeCol}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
        ${milestoneDots}
        <line id="growth-crosshair" x1="0" y1="${padT}" x2="0" y2="${padT + innerH}" stroke="${strokeCol}" stroke-dasharray="3 3" stroke-width="1.2" opacity="0" />
        <circle id="growth-hover-cost" cx="0" cy="0" r="4" fill="var(--bg-elevated)" stroke="var(--text-muted)" stroke-width="2" opacity="0" />
        <circle id="growth-hover-halo" cx="${lastCoord.x.toFixed(1)}" cy="${lastCoord.y.toFixed(1)}" r="9" fill="${strokeCol}" opacity="0.18" />
        <circle id="growth-hover-dot" cx="${lastCoord.x.toFixed(1)}" cy="${lastCoord.y.toFixed(1)}" r="4.5" fill="${strokeCol}" stroke="var(--bg-elevated)" stroke-width="2" />
        ${xTicksHtml}
      </svg>
      <div id="growth-tooltip" class="chart-tooltip hidden"></div>
    `;

    // Interactive pointer hover / touch scrub tooltip
    const svg = box.querySelector(".growth-svg");
    const tooltip = box.querySelector("#growth-tooltip");
    const crosshair = box.querySelector("#growth-crosshair");
    const hoverDot = box.querySelector("#growth-hover-dot");
    const hoverHalo = box.querySelector("#growth-hover-halo");
    const hoverCost = box.querySelector("#growth-hover-cost");

    const showPointAtClientX = (clientX) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const svgX = ((clientX - rect.left) / rect.width) * W;
      const rel = Math.max(0, Math.min(1, (svgX - padL) / innerW));
      const idx = Math.round(rel * (points.length - 1));
      const pt = points[idx];
      if (!pt) return;

      const cx = xFor(idx);
      const cyVal = yFor(pt.valueTRY);
      const cyCost = yFor(pt.costTRY);

      crosshair.setAttribute("x1", cx.toFixed(1));
      crosshair.setAttribute("x2", cx.toFixed(1));
      crosshair.setAttribute("opacity", "0.75");

      hoverDot.setAttribute("cx", cx.toFixed(1));
      hoverDot.setAttribute("cy", cyVal.toFixed(1));
      hoverDot.setAttribute("r", "5");

      hoverHalo.setAttribute("cx", cx.toFixed(1));
      hoverHalo.setAttribute("cy", cyVal.toFixed(1));
      hoverHalo.setAttribute("r", "10");

      hoverCost.setAttribute("cx", cx.toFixed(1));
      hoverCost.setAttribute("cy", cyCost.toFixed(1));
      hoverCost.setAttribute("opacity", "1");

      renderSummaryStrip(pt.valueTRY, pt.costTRY, fmtShortDateTR(pt.date));

      const pl = (pt.valueTRY || 0) - (pt.costTRY || 0);
      const pct = pt.costTRY > 0 ? (pl / pt.costTRY) * 100 : 0;
      const plCls = pl > 0.01 ? "val-pos" : pl < -0.01 ? "val-neg" : "";

      tooltip.innerHTML = `
        <div class="chart-tooltip-date">${escapeHtml(fmtShortDateTR(pt.date))}</div>
        <div class="chart-tooltip-row"><span>Değer</span><strong class="masked-num">${escapeHtml(fmtDisplayCurrency(pt.valueTRY))}</strong></div>
        <div class="chart-tooltip-row"><span>Maliyet</span><strong class="masked-num">${escapeHtml(fmtDisplayCurrency(pt.costTRY))}</strong></div>
        <div class="chart-tooltip-row"><span>Kâr / Zarar</span><strong class="masked-num ${plCls}">${escapeHtml(fmtDisplayCurrency(pl, true))} (${escapeHtml(fmtPct(pct))})</strong></div>
      `;
      tooltip.classList.remove("hidden");

      const tipW = tooltip.offsetWidth || 184;
      const px = (cx / W) * rect.width;
      const leftPx = px + 14 + tipW > rect.width ? Math.max(4, px - tipW - 14) : px + 14;
      tooltip.style.left = `${leftPx.toFixed(0)}px`;
    };

    const resetHover = () => {
      crosshair.setAttribute("opacity", "0");
      hoverCost.setAttribute("opacity", "0");
      hoverDot.setAttribute("cx", lastCoord.x.toFixed(1));
      hoverDot.setAttribute("cy", lastCoord.y.toFixed(1));
      hoverDot.setAttribute("r", "4.5");
      hoverHalo.setAttribute("cx", lastCoord.x.toFixed(1));
      hoverHalo.setAttribute("cy", lastCoord.y.toFixed(1));
      hoverHalo.setAttribute("r", "9");
      tooltip.classList.add("hidden");
      renderSummaryStrip(filteredValTRY, filteredCostTRY);
    };

    svg.addEventListener("pointermove", (e) => showPointAtClientX(e.clientX));
    svg.addEventListener("pointerdown", (e) => showPointAtClientX(e.clientX));
    svg.addEventListener("pointerleave", resetHover);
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

  // =========================================================================
  // Rendering: Analytics (Monthly Savings Pace & Where Are My Assets?)
  // =========================================================================

  function renderAnalytics(portfolio) {
    renderMonthlyPace();
    renderLocations(portfolio);
  }

  function renderMonthlyPace() {
    const chartBox = $("monthly-chart");
    const txs = [...(vault.transactions || [])];

    // Sync toggle button UI
    document.querySelectorAll("[data-monthly-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.monthlyMode === activeMonthlyMode);
    });

    const graRate = getPrice("GRA") || RateEngine.BASELINE_RATES.GRA.buying || 1;
    const buckets = new Map();

    for (const tx of txs) {
      if (!tx.date || tx.date.length < 7) continue;
      const ym = tx.date.slice(0, 7); // YYYY-MM
      if (!buckets.has(ym)) {
        buckets.set(ym, { ym, netTRY: 0, netGRA: 0, count: 0 });
      }
      const b = buckets.get(ym);
      const sign = tx.type === "sell" ? -1 : 1;
      const qty = Number(tx.qty) || 0;
      const price = Number(tx.unitPrice) || 0;
      const tryVal = qty * price;
      b.netTRY += sign * tryVal;
      if (tx.asset === "GRA") {
        b.netGRA += sign * qty;
      } else {
        b.netGRA += sign * (tryVal / graRate);
      }
      b.count += 1;
    }

    const fmtVal = (v) =>
      activeMonthlyMode === "GRA" ? `${fmtNum(v, 2)} gr` : fmtTRY(v);
    const fmtCompact = (v) => {
      if (activeMonthlyMode === "GRA") return `${fmtNum(v, 1)}gr`;
      return fmtCompactTRY(v);
    };

    const currentYM = todayISO().slice(0, 7);
    const curBucket = buckets.get(currentYM) || { netTRY: 0, netGRA: 0, count: 0 };
    const curVal = activeMonthlyMode === "GRA" ? curBucket.netGRA : curBucket.netTRY;

    const sortedAll = [...buckets.values()].sort((a, b) => a.ym.localeCompare(b.ym));
    const vals = sortedAll.map((b) => (activeMonthlyMode === "GRA" ? b.netGRA : b.netTRY));
    const positiveVals = vals.filter((v) => v > 0);
    const avgVal = positiveVals.length > 0 ? positiveVals.reduce((s, v) => s + v, 0) / positiveVals.length : 0;

    let bestBucket = null;
    let bestVal = -Infinity;
    for (const b of sortedAll) {
      const v = activeMonthlyMode === "GRA" ? b.netGRA : b.netTRY;
      if (v > bestVal) {
        bestVal = v;
        bestBucket = b;
      }
    }

    const fmtYM = (ym) => {
      const [y, m] = ym.split("-");
      const mi = Number(m) - 1;
      return `${TR_MONTHS_SHORT[mi] || m} ${y}`;
    };

    $("monthly-kpi-current").textContent = fmtVal(curVal);
    $("monthly-kpi-current-sub").textContent = `${curBucket.count} işlem (${fmtYM(currentYM)})`;
    $("monthly-kpi-avg").textContent = fmtVal(avgVal);
    $("monthly-kpi-months").textContent = `${sortedAll.length} aktif ay`;
    $("monthly-kpi-best").textContent = bestBucket ? fmtVal(bestVal) : fmtVal(0);
    $("monthly-kpi-best-label").textContent = bestBucket ? `${fmtYM(bestBucket.ym)} (${bestBucket.count} işlem)` : "—";

    if (sortedAll.length === 0) {
      chartBox.innerHTML = `<div class="muted-copy" style="padding:44px 0;text-align:center;">İşlem eklendikçe aylık birikim temponuz burada sütun grafiği olarak görünecek.</div>`;
      return;
    }

    const shown = sortedAll.slice(-12);
    const W = 720;
    const H = 220;
    const padL = 16;
    const padR = 16;
    const padT = 26;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const maxV = Math.max(1, ...shown.map((b) => Math.max(0, activeMonthlyMode === "GRA" ? b.netGRA : b.netTRY))) * 1.15;
    const slotW = innerW / shown.length;
    const barW = Math.min(44, Math.max(18, slotW * 0.58));

    const barsHtml = shown
      .map((b, i) => {
        const rawV = activeMonthlyMode === "GRA" ? b.netGRA : b.netTRY;
        const clamped = Math.max(0, rawV);
        const h = Math.max(clamped > 0 ? 4 : 0, (clamped / maxV) * innerH);
        const x = padL + i * slotW + (slotW - barW) / 2;
        const y = padT + innerH - h;
        const cx = padL + i * slotW + slotW / 2;
        const [yr, mo] = b.ym.split("-");
        const shortLbl = `${TR_MONTHS_SHORT[Number(mo) - 1] || mo} '${yr.slice(2)}`;
        const isCurrent = b.ym === currentYM;
        const fill = rawV < 0 ? "var(--negative)" : isCurrent ? "var(--gold)" : "url(#monthlyBarGrad)";
        return `
          <g class="monthly-bar-group">
            <title>${escapeHtml(fmtYM(b.ym))}: ${escapeHtml(fmtVal(rawV))} (${b.count} işlem)</title>
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="${fill}" opacity="${isCurrent ? "1" : "0.88"}" />
            <text x="${cx.toFixed(1)}" y="${Math.max(13, y - 6).toFixed(1)}" text-anchor="middle" fill="var(--text-secondary)" font-size="10" font-family="var(--font-mono)">${escapeHtml(fmtCompact(rawV))}</text>
            <text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="${isCurrent ? "var(--gold)" : "var(--text-muted)"}" font-size="10.5" font-weight="${isCurrent ? "600" : "400"}" font-family="var(--font-mono)">${escapeHtml(shortLbl)}</text>
          </g>
        `;
      })
      .join("");

    chartBox.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="220" role="img" aria-label="Aylık Birikim Temposu Grafiği">
        <defs>
          <linearGradient id="monthlyBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#E0B83C" stop-opacity="0.95" />
            <stop offset="100%" stop-color="#B88E24" stop-opacity="0.55" />
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" stroke="var(--border)" stroke-width="1" />
        <line x1="${padL}" y1="${padT + innerH * 0.5}" x2="${W - padR}" y2="${padT + innerH * 0.5}" stroke="var(--border)" stroke-dasharray="3 4" stroke-width="1" />
        ${barsHtml}
      </svg>
    `;
  }

  function renderLocations(portfolio) {
    const grid = $("locations-grid");
    const txs = [...(vault.transactions || [])].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    const locMap = new Map();
    for (const tx of txs) {
      const locName = (tx.location || "").trim() || "Belirtilmemiş";
      const key = locName.toLocaleLowerCase("tr-TR");
      if (!locMap.has(key)) {
        locMap.set(key, { name: locName, assets: {} });
      }
      const entry = locMap.get(key);
      const q = Number(tx.qty) || 0;
      if (!entry.assets[tx.asset]) entry.assets[tx.asset] = 0;
      if (tx.type === "buy") {
        entry.assets[tx.asset] += q;
      } else {
        entry.assets[tx.asset] = Math.max(0, entry.assets[tx.asset] - q);
      }
    }

    const cards = [];
    let grandTotal = 0;

    for (const entry of locMap.values()) {
      const assetItems = [];
      let locTotal = 0;
      for (const [assetId, qty] of Object.entries(entry.assets)) {
        if (qty <= 1e-8) continue;
        const asset = RateEngine.ASSET_MAP[assetId];
        if (!asset) continue;
        const val = qty * getPrice(assetId);
        locTotal += val;
        assetItems.push({ asset, qty, val });
      }
      if (locTotal <= 0) continue;
      assetItems.sort((a, b) => b.val - a.val);
      grandTotal += locTotal;
      cards.push({ name: entry.name, total: locTotal, assets: assetItems });
    }

    cards.sort((a, b) => b.total - a.total);

    if (cards.length === 0) {
      grid.innerHTML = `<div class="muted-copy" style="padding:24px 0;">Henüz aktif varlık bulunmuyor. İşlem eklerken "Yer / Hesap" alanına banka veya kasa bilgisi yazarsanız burada dağılım otomatik oluşur.</div>`;
      return;
    }

    grid.innerHTML = cards
      .map((c) => {
        const pct = grandTotal > 0 ? (c.total / grandTotal) * 100 : 0;
        const chips = c.assets
          .map(
            (it) => `
            <span class="location-asset-chip masked-num">
              <span class="asset-dot" style="background:${it.asset.color};width:7px;height:7px;"></span>
              <span>${escapeHtml(it.asset.short)}: <strong>${fmtQty(it.qty, it.asset.id)} ${escapeHtml(it.asset.unit)}</strong></span>
            </span>
          `
          )
          .join("");
        return `
          <div class="location-card">
            <div class="location-card-head">
              <span class="location-name">${escapeHtml(c.name)}</span>
              <span class="location-pct">%${fmtNum(pct, 1)}</span>
            </div>
            <div class="location-val masked-num">${fmtDisplayCurrency(c.total)}</div>
            <div class="location-bar-track"><div class="location-bar-fill" style="width:${Math.min(100, pct).toFixed(1)}%"></div></div>
            <div class="location-assets">${chips}</div>
          </div>
        `;
      })
      .join("");
  }

  // =========================================================================
  // Rendering: What-If Simulators (Average Cost & Target Price Scenario)
  // =========================================================================

  function renderSimulators(portfolio) {
    const sel = $("sim-avg-asset");
    if (sel && !sel.dataset.userPicked && portfolio && portfolio.rows.length > 0) {
      const topHeld = portfolio.rows.find((r) => r.qty > 1e-8 && r.asset.id !== "TRY" && r.asset.id !== "VADELI");
      if (topHeld) {
        sel.value = topHeld.asset.id;
      }
    }
    updateAvgCostSimulator(portfolio);
    renderScenarioRows(portfolio);
  }

  function updateAvgCostSimulator(portfolio = null) {
    if (!vault) return;
    const p = portfolio || computePortfolio();
    const assetId = $("sim-avg-asset").value || "GRA";
    const asset = RateEngine.ASSET_MAP[assetId] || RateEngine.ASSETS[0];
    const row = p.rows.find((r) => r.asset.id === assetId);

    const curQty = row ? row.qty : 0;
    const curCost = row ? row.costBasis : 0;
    const curAvg = row ? row.avgCost : 0;
    const live = getPrice(assetId);

    $("sim-avg-unit").textContent = `(${asset.unit})`;
    $("sim-avg-current").textContent =
      curQty > 0
        ? `Mevcut: ${fmtQty(curQty, assetId)} ${asset.unit} • Ort. Maliyet: ${fmtTRY(curAvg)} • Güncel: ${fmtTRY(live)}`
        : `Portföyünüzde henüz ${asset.name} yok • Güncel Kur: ${fmtTRY(live)}`;

    const priceInput = $("sim-avg-price");
    if (!priceInput.value && live > 0) {
      priceInput.placeholder = live.toFixed(2);
    }

    const addQty = Number($("sim-avg-qty").value) || 0;
    const addPrice = Number(priceInput.value) || (addQty > 0 ? live : 0);

    if (addQty <= 0 || addPrice <= 0) {
      $("sim-avg-new").textContent = curQty > 0 ? fmtTRY(curAvg) : "—";
      $("sim-avg-delta").textContent = "Miktar ve fiyat girin";
      $("sim-avg-delta").className = "metric-sub mono";
      $("sim-avg-needed").textContent = fmtTRY(0);
      $("sim-avg-total-qty").textContent = `Yeni toplam: ${fmtQty(curQty, assetId)} ${asset.unit}`;
      return;
    }

    const needed = addQty * addPrice;
    const newTotalQty = curQty + addQty;
    const newAvg = (curCost + needed) / newTotalQty;
    const diff = curQty > 0 ? newAvg - curAvg : 0;
    const diffPct = curAvg > 0 ? (diff / curAvg) * 100 : 0;

    $("sim-avg-new").textContent = fmtTRY(newAvg);
    if (curQty > 0) {
      const cls = diff < 0 ? "val-pos" : diff > 0 ? "val-neg" : "";
      $("sim-avg-delta").textContent = `Maliyet değişimi: ${fmtSignedTRY(diff)} (${fmtPct(diffPct)})`;
      $("sim-avg-delta").className = `metric-sub mono ${cls}`;
    } else {
      $("sim-avg-delta").textContent = "İlk pozisyon maliyeti";
      $("sim-avg-delta").className = "metric-sub mono";
    }
    $("sim-avg-needed").textContent = fmtTRY(needed);
    $("sim-avg-total-qty").textContent = `Yeni toplam: ${fmtQty(newTotalQty, assetId)} ${asset.unit}`;
  }

  function renderScenarioRows(portfolio = null) {
    if (!vault) return;
    const p = portfolio || computePortfolio();
    const wrap = $("sim-scenario-rows");
    const heldRows = p.rows.filter((r) => r.qty > 1e-8 && r.asset.id !== "TRY" && r.asset.id !== "VADELI");

    if (heldRows.length === 0) {
      wrap.innerHTML = `<div class="muted-copy" style="padding:18px 0;">Hedef kur senaryosu için portföyünüzde en az bir altın, döviz veya kripto varlığı bulunmalıdır.</div>`;
      $("sim-scenario-total").textContent = fmtDisplayCurrency(p.totalValueTRY);
      $("sim-scenario-diff").textContent = "Mevcut değere göre fark: 0,00 ₺ (%0,00)";
      return;
    }

    wrap.innerHTML = heldRows
      .map((r) => {
        const live = r.livePrice || 0;
        const target = scenarioOverrides[r.asset.id] > 0 ? scenarioOverrides[r.asset.id] : live;
        const pct = live > 0 ? ((target - live) / live) * 100 : 0;
        const pctCls = pct > 0.01 ? "val-pos" : pct < -0.01 ? "val-neg" : "";
        return `
          <div class="scenario-row">
            <div class="scenario-row-info">
              <span class="scenario-row-name">
                <span class="asset-dot" style="background:${r.asset.color}"></span>
                <span>${escapeHtml(r.asset.short)}</span>
              </span>
              <span class="scenario-row-qty masked-num">${fmtQty(r.qty, r.asset.id)} ${escapeHtml(r.asset.unit)}</span>
            </div>
            <input
              type="number"
              step="any"
              min="0"
              class="scenario-input"
              data-scenario-asset="${r.asset.id}"
              value="${Number(target.toFixed(2))}"
              aria-label="${escapeHtml(r.asset.name)} hedef fiyat"
            />
            <span class="scenario-row-pct ${pctCls}" data-scenario-pct-label="${r.asset.id}">${fmtPct(pct)}</span>
          </div>
        `;
      })
      .join("");

    updateScenarioTotals(p);
  }

  function updateScenarioTotals(portfolio = null) {
    if (!vault) return;
    const p = portfolio || computePortfolio();
    let scenarioTotal = 0;
    for (const r of p.rows) {
      if (r.qty <= 1e-8) continue;
      if (r.asset.id === "TRY" || r.asset.id === "VADELI") {
        scenarioTotal += r.qty;
        continue;
      }
      const target = scenarioOverrides[r.asset.id] > 0 ? scenarioOverrides[r.asset.id] : r.livePrice;
      scenarioTotal += r.qty * target;

      const lbl = document.querySelector(`[data-scenario-pct-label="${r.asset.id}"]`);
      if (lbl && r.livePrice > 0) {
        const pct = ((target - r.livePrice) / r.livePrice) * 100;
        lbl.textContent = fmtPct(pct);
        lbl.className = `scenario-row-pct ${pct > 0.01 ? "val-pos" : pct < -0.01 ? "val-neg" : ""}`;
      }
    }

    const diff = scenarioTotal - p.totalValueTRY;
    const diffPct = p.totalValueTRY > 0 ? (diff / p.totalValueTRY) * 100 : 0;
    const diffEl = $("sim-scenario-diff");
    $("sim-scenario-total").textContent = fmtDisplayCurrency(scenarioTotal);
    diffEl.textContent = `Mevcut değere göre fark: ${fmtDisplayCurrency(diff, true)} (${fmtPct(diffPct)})`;
    diffEl.className = `conv-unit-rate mono masked-num ${diff > 0.01 ? "val-pos" : diff < -0.01 ? "val-neg" : ""}`;
  }

  function renderMarketsTable() {
    const overrides = (vault && vault.settings && vault.settings.manualRates) || {};
    const hasManual = Object.keys(overrides).some((k) => overrides[k] > 0);
    $("reset-manual-rates-btn").classList.toggle("hidden", !hasManual);

    $("markets-tbody").innerHTML = RateEngine.ASSETS.filter((a) => a.id !== "TRY" && a.id !== "VADELI")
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
    const tradeableHtml = RateEngine.ASSETS.filter((a) => a.id !== "TRY" && a.id !== "VADELI")
      .map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${escapeHtml(a.unit)})</option>`)
      .join("");

    const pickerGroups = [
      ["GRA", "CEYREKALTIN", "YARIMALTIN", "TAMALTIN", "CUMHURIYETALTINI", "GUMUS"],
      ["USD", "EUR", "GBP", "CHF"],
      ["BTC", "ETH", "USDT"],
      ["VADELI", "TRY"],
    ];
    $("tx-asset-menu").innerHTML = pickerGroups
      .map((ids) =>
        ids
          .map((id) => RateEngine.ASSET_MAP[id])
          .filter(Boolean)
          .map(
            (a) => `
      <button type="button" class="asset-picker-option" data-asset-opt="${a.id}" role="option" aria-selected="false">
        <span class="asset-picker-opt-left">
          <span class="asset-dot" style="background:${a.color}"></span>
          <span>${escapeHtml(a.name)}</span>
        </span>
        <span class="asset-picker-opt-unit">${escapeHtml(a.unit)}</span>
      </button>
    `
          )
          .join("")
      )
      .join(`<div class="asset-picker-sep" role="separator"></div>`);

    $("tx-filter-asset").innerHTML = `<option value="ALL">Tüm Varlıklar</option>` + optionsHtml;
    $("conv-from").innerHTML = optionsHtml;
    $("conv-to").innerHTML = optionsHtml;
    $("import-default-asset").innerHTML = optionsHtml;
    $("sim-avg-asset").innerHTML = tradeableHtml;

    setTxAsset("GRA");
    $("conv-from").value = "GRA";
    $("conv-to").value = "TRY";
    $("import-default-asset").value = "GRA";
    $("sim-avg-asset").value = "GRA";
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

  const PENDING_SHARED_KEY = "my_pending_shared_uid";

  function captureSharedLinkParam() {
    try {
      const params = new URLSearchParams(window.location.search);
      const sharedUid = (params.get("shared") || "").trim();
      if (sharedUid && sharedUid.length >= 10) {
        sessionStorage.setItem(PENDING_SHARED_KEY, sharedUid);
        // Clean URL bar without reloading
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState(null, "", cleanUrl);
      }
    } catch {
      // ignore
    }
  }

  let shareDiagMessage = "";

  async function discoverAccessibleVaults(user, ownDocData) {
    const emailNorm = CloudVault.normalizeEmail(user.email);
    const list = [
      {
        uid: user.uid,
        label: "Kendi Kasam",
        isOwner: true,
        ownerEmail: emailNorm,
      },
    ];
    const seen = new Set([user.uid]);

    // 1. Discover via Firestore array-contains query
    const queryRes = await CloudVault.findSharedVaults(emailNorm);
    for (const s of queryRes.vaults || []) {
      if (!s.uid || seen.has(s.uid)) continue;
      seen.add(s.uid);
      list.push({
        uid: s.uid,
        label: `Ortak (${s.ownerEmail || "Paylaşılan"})`,
        isOwner: false,
        ownerEmail: s.ownerEmail || "",
      });
    }

    // 2. Also check direct invite link (?shared=...) and previously linked vault UIDs
    let pendingFromLink = "";
    const candidateUids = [];
    try {
      const pending = sessionStorage.getItem(PENDING_SHARED_KEY);
      if (pending) {
        pendingFromLink = pending;
        candidateUids.push(pending);
        sessionStorage.removeItem(PENDING_SHARED_KEY);
      }
    } catch {
      // ignore
    }
    if (Array.isArray(ownDocData?.linkedVaults)) {
      for (const id of ownDocData.linkedVaults) {
        if (id) candidateUids.push(id);
      }
    }

    const newlyLinked = [];
    let directError = null;
    for (const cid of candidateUids) {
      if (!cid || seen.has(cid)) continue;
      try {
        const sharedDoc = await CloudVault.loadVaultDoc(cid);
        if (sharedDoc) {
          seen.add(cid);
          newlyLinked.push(cid);
          list.push({
            uid: cid,
            label: `Ortak (${sharedDoc.ownerEmail || "Paylaşılan"})`,
            isOwner: false,
            ownerEmail: sharedDoc.ownerEmail || "",
          });
        }
      } catch (err) {
        if (cid === pendingFromLink) {
          directError = (err && err.code) || (err && err.message) || "permission-denied";
        }
      }
    }

    // Persist any discovered shared vault UIDs on user's own doc for instant future access
    const allLinked = list.filter((v) => !v.isOwner).map((v) => v.uid);
    const prevLinked = Array.isArray(ownDocData?.linkedVaults) ? ownDocData.linkedVaults : [];
    if (allLinked.length > 0 && (newlyLinked.length > 0 || allLinked.some((id) => !prevLinked.includes(id)))) {
      CloudVault.saveLinkedVaults(user.uid, allLinked);
    }

    // Build clear diagnostic message if any error occurred
    let diag = "";
    if (directError) {
      diag = `Davet linkindeki ortak kasaya erişim reddedildi (${directError}). Giriş yaptığınız e-posta (${emailNorm}) kasa sahibinin yetki verdiği listede birebir aynı yazılmış olmalı ve Firebase Firestore kuralları yayınlanmış olmalıdır.`;
    } else if (queryRes.error && list.length === 1) {
      diag = `Ortak kasa sorgusu engellendi (${queryRes.error}). Firebase Console → Firestore → Kurallar ekranında ortak kasa kuralının Yayınla (Publish) yapıldığını kontrol edin.`;
    }
    shareDiagMessage = diag;

    return {
      vaults: list,
      directSharedUid: pendingFromLink && seen.has(pendingFromLink) ? pendingFromLink : "",
      diag,
    };
  }

  function updateShareDiagBanner() {
    const el = $("share-diag-banner");
    if (!el) return;
    if (shareDiagMessage) {
      el.textContent = shareDiagMessage;
      el.classList.remove("hidden");
    } else {
      el.classList.add("hidden");
    }
  }

  async function finishCloudLogin(user, password = null) {
    sessionUser = user;
    sessionPassword = password;
    activeVaultUid = user.uid;
    activeVaultOwnerEmail = CloudVault.normalizeEmail(user.email);

    let docData;
    try {
      docData = await CloudVault.loadVaultDoc(user.uid);
    } catch (err) {
      await CloudVault.signOut();
      sessionUser = null;
      sessionPassword = null;
      activeVaultUid = null;
      throw err;
    }

    ownSharedWith = Array.isArray(docData?.sharedWith) ? docData.sharedWith : [];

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

    // Discover any shared vaults (via query, direct ?shared= link, or saved linkedVaults)
    const discovered = await discoverAccessibleVaults(user, docData);
    availableVaults = discovered.vaults;

    // Pick direct invite link first, else saved choice, else auto-enter shared vault if own vault is empty
    const savedUid = localStorage.getItem(ACTIVE_VAULT_KEY);
    const savedChoice = savedUid ? availableVaults.find((v) => v.uid === savedUid) : null;
    let targetChoice = savedChoice || availableVaults[0];
    if (discovered.directSharedUid) {
      const directChoice = availableVaults.find((v) => v.uid === discovered.directSharedUid);
      if (directChoice) targetChoice = directChoice;
    } else if (!savedChoice && (vault.transactions || []).length === 0 && availableVaults.length > 1) {
      targetChoice = availableVaults[1];
    }

    if (targetChoice && targetChoice.uid !== user.uid) {
      try {
        const sharedDoc = await CloudVault.loadVaultDoc(targetChoice.uid);
        if (sharedDoc && sharedDoc.data) {
          activeVaultUid = targetChoice.uid;
          activeVaultOwnerEmail = targetChoice.ownerEmail || "";
          vault = {
            ...createEmptyVault(),
            ...sharedDoc.data,
            settings: { ...createEmptyVault().settings, ...(sharedDoc.data.settings || {}) },
          };
          localStorage.setItem(ACTIVE_VAULT_KEY, activeVaultUid);
        }
      } catch {
        // Fallback silently to own vault
      }
    }

    $("login-password").value = "";
    await enterUnlockedApp();
    updateShareDiagBanner();
    if (discovered.diag) {
      toast(discovered.diag, "error");
    }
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
        activeVaultUid = user.uid;
        activeVaultOwnerEmail = email.toLowerCase();
        ownSharedWith = [];
        vault = createEmptyVault();
        if ($("reg-sample-data").checked) {
          vault.transactions = createSampleTransactions();
        }
        await persistVault(true);

        const discovered = await discoverAccessibleVaults(user, null);
        availableVaults = discovered.vaults;

        // If newly registered user has no sample data and was invited to a shared vault, open it right away
        if ((vault.transactions || []).length === 0 && availableVaults.length > 1) {
          const shared = availableVaults[1];
          const sharedDoc = await CloudVault.loadVaultDoc(shared.uid).catch(() => null);
          if (sharedDoc && sharedDoc.data) {
            activeVaultUid = shared.uid;
            activeVaultOwnerEmail = shared.ownerEmail || "";
            vault = {
              ...createEmptyVault(),
              ...sharedDoc.data,
              settings: { ...createEmptyVault().settings, ...(sharedDoc.data.settings || {}) },
            };
          }
        }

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

    // Navigation Tabs & Brand Home Click
    const switchTab = (target) => {
      document.querySelectorAll(".nav-tab").forEach((t) =>
        t.classList.toggle("active", t.dataset.tab === target)
      );
      document.querySelectorAll(".tab-panel").forEach((panel) =>
        panel.classList.toggle("active", panel.id === `tab-${target}`)
      );
    };

    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchTab(tab.dataset.tab));
    });

    const goHome = () => {
      switchTab("overview");
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
    $("brand-home-btn").addEventListener("click", goHome);
    $("brand-home-btn").addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        goHome();
      }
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

    // Interactive Growth Chart Filter Pills, Range Pills & Clickable Donut Legend
    $("growth-chart-filters").addEventListener("click", (e) => {
      const pill = e.target.closest("[data-chart-filter]");
      if (!pill || !vault) return;
      activeChartFilter = pill.dataset.chartFilter || "ALL";
      const portfolio = computePortfolio();
      renderDonutChart(portfolio);
      renderGrowthChart(portfolio);
    });

    $("growth-chart-ranges").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-chart-range]");
      if (!btn || !vault) return;
      activeChartRange = btn.dataset.chartRange || "ALL";
      renderGrowthChart(computePortfolio());
    });

    $("monthly-mode-switch").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-monthly-mode]");
      if (!btn || !vault) return;
      activeMonthlyMode = btn.dataset.monthlyMode || "TRY";
      renderMonthlyPace();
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

    // Mobile-only collapsible accordion cards inside Markets & Calculator tab
    const toggleMobileCard = (header) => {
      if (window.innerWidth > 680) return;
      const card = header.closest(".mobile-collapsible");
      if (!card) return;
      const open = card.classList.toggle("mobile-open");
      header.setAttribute("aria-expanded", open ? "true" : "false");
    };

    $("tab-markets").addEventListener("click", (e) => {
      const header = e.target.closest(".mobile-collapsible > .section-header");
      if (!header) return;
      if (e.target.closest("button, input, select, a")) return;
      toggleMobileCard(header);
    });

    $("tab-markets").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const header = e.target.closest(".mobile-collapsible > .section-header");
      if (!header || e.target.closest("button, input, select, a")) return;
      e.preventDefault();
      toggleMobileCard(header);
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

    // What-If Simulators: Average Cost & Target Price Scenario
    $("sim-avg-asset").addEventListener("change", () => {
      $("sim-avg-asset").dataset.userPicked = "1";
      const live = getPrice($("sim-avg-asset").value);
      $("sim-avg-price").value = live > 0 ? Number(live.toFixed(2)) : "";
      updateAvgCostSimulator();
    });
    $("sim-avg-qty").addEventListener("input", () => updateAvgCostSimulator());
    $("sim-avg-price").addEventListener("input", () => updateAvgCostSimulator());
    $("sim-avg-live-btn").addEventListener("click", () => {
      const live = getPrice($("sim-avg-asset").value);
      if (live > 0) {
        $("sim-avg-price").value = Number(live.toFixed(2));
        updateAvgCostSimulator();
      }
    });

    $("sim-scenario-rows").addEventListener("input", (e) => {
      const inp = e.target.closest("[data-scenario-asset]");
      if (!inp || !vault) return;
      const assetId = inp.dataset.scenarioAsset;
      const val = Number(inp.value);
      if (val > 0) scenarioOverrides[assetId] = val;
      else delete scenarioOverrides[assetId];
      updateScenarioTotals();
    });

    $("sim-scenario-presets").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-scenario-pct]");
      if (!btn || !vault) return;
      const pct = Number(btn.dataset.scenarioPct) || 0;
      if (pct === 0) {
        scenarioOverrides = {};
      } else {
        const p = computePortfolio();
        for (const r of p.rows) {
          if (r.qty <= 1e-8 || r.asset.id === "TRY" || r.asset.id === "VADELI") continue;
          scenarioOverrides[r.asset.id] = Number((r.livePrice * (1 + pct / 100)).toFixed(2));
        }
      }
      renderScenarioRows();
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
      if (!isOwnVault()) {
        toast("Yalnızca kasa sahibi tüm kayıtları temizleyebilir.", "error");
        return;
      }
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

    // Shared Vault Switcher & Partner Permissions
    $("vault-switcher-select").addEventListener("change", (e) => {
      const targetUid = e.target.value;
      if (targetUid && targetUid !== activeVaultUid) {
        switchActiveVault(targetUid);
      }
    });

    $("switch-own-vault-btn").addEventListener("click", () => {
      if (sessionUser) switchActiveVault(sessionUser.uid);
    });

    $("share-add-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!sessionUser || !isOwnVault()) return;
      const input = $("share-email-input");
      const targetEmail = CloudVault.normalizeEmail(input.value);
      const myEmail = CloudVault.normalizeEmail(sessionUser.email);

      if (!targetEmail || !targetEmail.includes("@")) {
        toast("Lütfen geçerli bir e-posta adresi girin.", "error");
        return;
      }
      if (targetEmail === myEmail) {
        toast("Kendi e-posta adresinize zaten tam yetkiniz var.", "info");
        return;
      }
      if (ownSharedWith.includes(targetEmail)) {
        toast("Bu e-posta adresine zaten yetki verilmiş.", "info");
        return;
      }

      const btn = $("share-add-btn");
      btn.disabled = true;
      try {
        ownSharedWith = await CloudVault.updateVaultSharing(
          sessionUser.uid,
          myEmail,
          [...ownSharedWith, targetEmail]
        );
        input.value = "";
        renderVaultSwitcherAndSharing();
        toast(`${targetEmail} adresine ortak kasa yetkisi verildi!`, "success");
      } catch (err) {
        toast(err.message || "Yetki verilemedi.", "error");
      } finally {
        btn.disabled = false;
      }
    });

    $("shared-members-list").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-revoke-email]");
      if (!btn || !sessionUser || !isOwnVault()) return;
      const emailToRemove = btn.dataset.revokeEmail;
      if (!window.confirm(`${emailToRemove} adresinin ortak kasa yetkisi kaldırılsın mı?`)) {
        return;
      }
      try {
        const nextList = ownSharedWith.filter((em) => em !== emailToRemove);
        ownSharedWith = await CloudVault.updateVaultSharing(
          sessionUser.uid,
          sessionUser.email || "",
          nextList
        );
        renderVaultSwitcherAndSharing();
        toast(`${emailToRemove} yetkisi kaldırıldı.`, "info");
      } catch (err) {
        toast(err.message || "Yetki kaldırılamadı.", "error");
      }
    });

    const buildInviteMessage = () => {
      const shareUrl = sessionUser
        ? `https://ahmedabilgic.github.io/My/?shared=${encodeURIComponent(sessionUser.uid)}`
        : "https://ahmedabilgic.github.io/My/";
      return `Ortak portföyümüze seni de ekledim: ${shareUrl} — Kendi e-postan (Gmail) ile giriş yapınca ortak kasamız otomatik açılacak.`;
    };

    $("share-whatsapp-btn").addEventListener("click", () => {
      const msg = buildInviteMessage();
      const waUrl = `https://wa.me/?text=${encodeURIComponent(msg)}`;
      window.open(waUrl, "_blank", "noopener,noreferrer");
    });

    $("share-copy-invite-btn").addEventListener("click", async () => {
      const msg = buildInviteMessage();
      try {
        await navigator.clipboard.writeText(msg);
        toast("Davet mesajı panoya kopyalandı!", "success");
      } catch {
        window.prompt("Aşağıdaki davet mesajını kopyalayıp gönderebilirsiniz:", msg);
      }
    });

    $("share-check-btn").addEventListener("click", async () => {
      if (!sessionUser) return;
      const btn = $("share-check-btn");
      btn.disabled = true;
      btn.textContent = "Kontrol ediliyor…";
      try {
        const ownDoc = await CloudVault.loadVaultDoc(sessionUser.uid).catch(() => null);
        const discovered = await discoverAccessibleVaults(sessionUser, ownDoc);
        availableVaults = discovered.vaults;
        renderVaultSwitcherAndSharing();
        updateShareDiagBanner();
        const shared = availableVaults.filter((v) => !v.isOwner);
        if (shared.length > 0) {
          toast(`${shared.length} ortak kasa bulundu, açılıyor…`, "success");
          await switchActiveVault(shared[0].uid);
        } else if (discovered.diag) {
          toast(discovered.diag, "error");
        } else {
          const em = CloudVault.normalizeEmail(sessionUser.email);
          shareDiagMessage = `E-postanız (${em}) için paylaşılmış bir ortak kasa bulunamadı. Kasa sahibinin yetki listesinde tam olarak "${em}" yazdığından emin olun.`;
          updateShareDiagBanner();
          toast("Paylaşılan ortak kasa bulunamadı.", "info");
        }
      } finally {
        btn.disabled = false;
        btn.textContent = "Ortak Kasaları Kontrol Et";
      }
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
    captureSharedLinkParam();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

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
