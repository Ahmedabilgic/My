/**
 * Birikim Kasası — Zero-Knowledge Client-Side Vault Encryption
 * Uses Web Crypto API: PBKDF2-HMAC-SHA256 (310,000 iterations) + AES-256-GCM.
 * Your master password never leaves the browser and is never stored.
 */

const VaultCrypto = (() => {
  const STORAGE_KEY = "birikim_kasasi_vault_v1";
  const GIST_META_KEY = "birikim_kasasi_gist_id_v1";
  const PBKDF2_ITERATIONS = 310000;
  const GIST_FILENAME = "birikim-kasasi-vault.kasa.json";

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function toBase64(bytes) {
    let bin = "";
    const arr = new Uint8Array(bytes);
    const chunkSize = 0x8000;
    for (let i = 0; i < arr.length; i += chunkSize) {
      bin += String.fromCharCode(...arr.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  function fromBase64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function assertCryptoAvailable() {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error(
        "Tarayıcınız Web Crypto API desteklemiyor veya güvenli bağlam (HTTPS / localhost) dışında çalışıyor."
      );
    }
  }

  async function deriveKey(password, saltBytes) {
    assertCryptoAvailable();
    const keyMaterial = await window.crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      { name: "PBKDF2" },
      false,
      ["deriveKey"]
    );

    return window.crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: saltBytes,
        iterations: PBKDF2_ITERATIONS,
        hash: "SHA-256",
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function encryptVault(plainObject, password) {
    assertCryptoAvailable();
    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt);

    const plaintext = enc.encode(JSON.stringify(plainObject));
    const ciphertext = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      plaintext
    );

    return {
      app: "birikim-kasasi",
      v: 1,
      alg: "AES-256-GCM",
      kdf: "PBKDF2-SHA256",
      iter: PBKDF2_ITERATIONS,
      updatedAt: new Date().toISOString(),
      salt: toBase64(salt),
      iv: toBase64(iv),
      ct: toBase64(ciphertext),
    };
  }

  async function decryptVault(envelope, password) {
    assertCryptoAvailable();
    if (!envelope || !envelope.salt || !envelope.iv || !envelope.ct) {
      throw new Error("Geçersiz şifreli kasa formatı.");
    }
    const salt = fromBase64(envelope.salt);
    const iv = fromBase64(envelope.iv);
    const ct = fromBase64(envelope.ct);
    const key = await deriveKey(password, salt);

    try {
      const decrypted = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv },
        key,
        ct
      );
      return JSON.parse(dec.decode(decrypted));
    } catch {
      throw new Error("Şifre hatalı veya kasa verisi bozulmuş.");
    }
  }

  function hasLocalVault() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.ct && parsed.salt && parsed.iv);
    } catch {
      return false;
    }
  }

  function loadLocalEnvelope() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  }

  function saveLocalEnvelope(envelope) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
  }

  function clearLocalVault() {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(GIST_META_KEY);
  }

  function getSavedGistId() {
    return localStorage.getItem(GIST_META_KEY) || "";
  }

  function setSavedGistId(id) {
    if (id) localStorage.setItem(GIST_META_KEY, id.trim());
    else localStorage.removeItem(GIST_META_KEY);
  }

  async function pushToGist(envelope, token, gistId) {
    const cleanToken = (token || "").trim();
    if (!cleanToken) throw new Error("GitHub token gerekli.");

    const payload = {
      description: "Birikim Kasası — AES-256 Şifreli Kasa Yedeği",
      public: false,
      files: {
        [GIST_FILENAME]: {
          content: JSON.stringify(envelope, null, 2),
        },
      },
    };

    const cleanId = (gistId || "").trim();
    const url = cleanId
      ? `https://api.github.com/gists/${encodeURIComponent(cleanId)}`
      : "https://api.github.com/gists";
    const method = cleanId ? "PATCH" : "POST";

    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      let msg = `GitHub Gist hatası (${res.status})`;
      try {
        const err = await res.json();
        if (err && err.message) msg = err.message;
      } catch {
        // ignore parse errors
      }
      throw new Error(msg);
    }

    const data = await res.json();
    if (data && data.id) {
      setSavedGistId(data.id);
    }
    return data;
  }

  async function pullFromGist(token, gistId) {
    const cleanToken = (token || "").trim();
    const cleanId = (gistId || "").trim();
    if (!cleanToken || !cleanId) {
      throw new Error("GitHub token ve Gist ID zorunludur.");
    }

    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cleanId)}`, {
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/vnd.github+json",
      },
    });

    if (!res.ok) {
      throw new Error(`Gist okunamadı (HTTP ${res.status}). Token ve Gist ID'yi kontrol edin.`);
    }

    const data = await res.json();
    const files = data.files || {};
    const targetFile =
      files[GIST_FILENAME] ||
      Object.values(files).find((f) => f && f.content && f.content.includes('"birikim-kasasi"'));

    if (!targetFile || !targetFile.content) {
      throw new Error("Bu Gist içinde geçerli bir Birikim Kasası yedeği bulunamadı.");
    }

    const envelope = JSON.parse(targetFile.content);
    if (!envelope.ct || !envelope.salt || !envelope.iv) {
      throw new Error("Gist dosyası geçerli bir şifreli kasa formatında değil.");
    }

    setSavedGistId(cleanId);
    return envelope;
  }

  async function encodePairingToken(gistToken, gistId, password) {
    const env = await encryptVault(
      { gistToken: (gistToken || "").trim(), gistId: (gistId || "").trim() },
      password
    );
    // Compact URL-safe base64 payload (only salt, iv, ct)
    const compact = JSON.stringify({ s: env.salt, i: env.iv, c: env.ct });
    return btoa(compact).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  async function decodePairingToken(tokenStr, password) {
    const b64 = String(tokenStr || "")
      .trim()
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
    let compact;
    try {
      compact = JSON.parse(atob(b64 + pad));
    } catch {
      throw new Error("Eşleştirme bağlantısı bozuk veya eksik.");
    }
    const env = { salt: compact.s, iv: compact.i, ct: compact.c };
    const data = await decryptVault(env, password);
    if (!data || !data.gistToken || !data.gistId) {
      throw new Error("Eşleştirme bilgisinde Gist verisi bulunamadı.");
    }
    return data;
  }

  return {
    encryptVault,
    decryptVault,
    hasLocalVault,
    loadLocalEnvelope,
    saveLocalEnvelope,
    clearLocalVault,
    getSavedGistId,
    setSavedGistId,
    pushToGist,
    pullFromGist,
    encodePairingToken,
    decodePairingToken,
  };
})();
