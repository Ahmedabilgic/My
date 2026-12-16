/**
 * My — Firebase Auth (Google + Email/Password) & Real-Time Firestore Cloud Vault
 * Security is enforced server-side by Firestore Security Rules (single-owner Gmail whitelist).
 */

const CloudVault = (() => {
  const FIREBASE_CONFIG = {
    apiKey: "AIzaSyCLbTVk7mlRRpy91RQ8KToBSx33RQomitU",
    authDomain: "my-panel-e67c8.firebaseapp.com",
    projectId: "my-panel-e67c8",
    storageBucket: "my-panel-e67c8.firebasestorage.app",
    messagingSenderId: "203323028877",
    appId: "1:203323028877:web:a1d3c5f2e85dc1c8a8f9c4",
  };

  let auth = null;
  let db = null;
  let unsubscribeSnapshot = null;

  function ensureInit() {
    if (auth && db) return true;
    if (typeof firebase === "undefined") {
      throw new Error("Firebase SDK yüklenemedi. İnternet bağlantınızı kontrol edin.");
    }
    if (!firebase.apps.length) {
      firebase.initializeApp(FIREBASE_CONFIG);
    }
    auth = firebase.auth();
    db = firebase.firestore();
    // Session persistence: survives page refresh & mobile Google redirect, locks when browser closes
    auth.setPersistence(firebase.auth.Auth.Persistence.SESSION).catch(() => {});
    return true;
  }

  function mapAuthError(err) {
    const code = (err && err.code) || "";
    if (
      code === "auth/invalid-credential" ||
      code === "auth/wrong-password" ||
      code === "auth/user-not-found" ||
      code === "auth/invalid-login-credentials"
    ) {
      return "E-posta veya şifre hatalı.";
    }
    if (code === "auth/invalid-email") {
      return "Geçerli bir e-posta adresi girin.";
    }
    if (code === "auth/email-already-in-use") {
      return "Bu e-posta adresi zaten kayıtlı. Giriş Yap sekmesinden devam edebilirsiniz.";
    }
    if (code === "auth/weak-password") {
      return "Şifre en az 6 karakter olmalıdır.";
    }
    if (code === "auth/popup-closed-by-user") {
      return "Google giriş penceresi kapatıldı.";
    }
    if (code === "auth/unauthorized-domain") {
      return "Bu alan adı Firebase Authorized Domains listesinde değil (ahmedabilgic.github.io ekleyin).";
    }
    if (code === "auth/too-many-requests") {
      return "Çok fazla hatalı deneme yapıldı. Lütfen biraz bekleyin.";
    }
    if (code === "auth/network-request-failed") {
      return "İnternet bağlantısı kurulamadı.";
    }
    if (code === "auth/requires-recent-login") {
      return "Güvenlik için lütfen çıkış yapıp tekrar giriş yaptıktan sonra şifrenizi değiştirin.";
    }
    if (code === "permission-denied") {
      return "Firestore erişim izni reddedildi. Lütfen güvenlik kurallarını kontrol edin.";
    }
    return (err && err.message) || "Bulut bağlantı hatası.";
  }

  async function signInWithEmail(email, password) {
    ensureInit();
    try {
      const cred = await auth.signInWithEmailAndPassword(email.trim(), password);
      return cred.user;
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function signUpWithEmail(email, password) {
    ensureInit();
    try {
      const cred = await auth.createUserWithEmailAndPassword(email.trim(), password);
      return cred.user;
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function sendPasswordReset(email) {
    ensureInit();
    try {
      await auth.sendPasswordResetEmail(email.trim());
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function signInWithGoogle() {
    ensureInit();
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      const cred = await auth.signInWithPopup(provider);
      return cred.user;
    } catch (err) {
      const code = (err && err.code) || "";
      // Fallback to redirect on mobile/browsers that block popups
      if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
        await auth.signInWithRedirect(provider);
        return null;
      }
      throw new Error(mapAuthError(err));
    }
  }

  async function checkRedirectOrSession() {
    ensureInit();
    try {
      const redirectRes = await auth.getRedirectResult();
      if (redirectRes && redirectRes.user) {
        return redirectRes.user;
      }
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
    return new Promise((resolve) => {
      const unsub = auth.onAuthStateChanged((user) => {
        unsub();
        resolve(user || null);
      });
    });
  }

  async function signOut() {
    stopListening();
    if (auth) {
      try {
        await auth.signOut();
      } catch {
        // ignore
      }
    }
  }

  function currentUser() {
    return auth ? auth.currentUser : null;
  }

  async function loadVaultDoc(uid) {
    ensureInit();
    try {
      const snap = await db.collection("vaults").doc(uid).get();
      if (!snap.exists) return null;
      return snap.data() || null;
    } catch (err) {
      const wrapped = new Error(mapAuthError(err));
      wrapped.code = (err && err.code) || "";
      throw wrapped;
    }
  }

  async function saveVaultDoc(uid, payload, clientId) {
    ensureInit();
    try {
      await db.collection("vaults").doc(uid).set(
        {
          ...payload,
          updatedAt: new Date().toISOString(),
          clientId: clientId || "",
        },
        { merge: true }
      );
    } catch (err) {
      const wrapped = new Error(mapAuthError(err));
      wrapped.code = (err && err.code) || "";
      throw wrapped;
    }
  }

  function listenVaultDoc(uid, onUpdate) {
    ensureInit();
    stopListening();
    unsubscribeSnapshot = db
      .collection("vaults")
      .doc(uid)
      .onSnapshot(
        (snap) => {
          if (!snap.exists) return;
          const data = snap.data();
          if (data) {
            onUpdate(data, data.clientId || "");
          }
        },
        () => {
          // ignore background disconnect errors
        }
      );
  }

  function stopListening() {
    if (unsubscribeSnapshot) {
      try {
        unsubscribeSnapshot();
      } catch {
        // ignore
      }
      unsubscribeSnapshot = null;
    }
  }

  function normalizeEmail(email) {
    return String(email || "")
      .trim()
      .replace(/İ/g, "i")
      .replace(/I/g, "i")
      .toLowerCase()
      .replace(/\u0307/g, "");
  }

  async function findSharedVaults(userEmail) {
    ensureInit();
    const email = normalizeEmail(userEmail);
    if (!email) return { vaults: [], error: null };
    try {
      const snap = await db
        .collection("vaults")
        .where("sharedWith", "array-contains", email)
        .get();
      const list = [];
      snap.forEach((doc) => {
        const d = doc.data() || {};
        list.push({
          uid: doc.id,
          ownerEmail: d.ownerEmail || "",
          sharedWith: Array.isArray(d.sharedWith) ? d.sharedWith : [],
        });
      });
      return { vaults: list, error: null };
    } catch (err) {
      return { vaults: [], error: (err && err.code) || (err && err.message) || "query-error" };
    }
  }

  async function saveLinkedVaults(myUid, linkedUids) {
    ensureInit();
    const clean = [...new Set((linkedUids || []).filter((id) => id && id !== myUid))];
    try {
      await db.collection("vaults").doc(myUid).set(
        { linkedVaults: clean },
        { merge: true }
      );
    } catch {
      // non-fatal
    }
  }

  async function updateVaultSharing(ownerUid, ownerEmail, sharedWithEmails) {
    ensureInit();
    const cleanOwner = normalizeEmail(ownerEmail);
    const cleanList = [
      ...new Set(
        (sharedWithEmails || [])
          .map(normalizeEmail)
          .filter((e) => e && e.includes("@") && e !== cleanOwner)
      ),
    ];
    try {
      await db.collection("vaults").doc(ownerUid).set(
        {
          ownerEmail: cleanOwner,
          sharedWith: cleanList,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      return cleanList;
    } catch (err) {
      const wrapped = new Error(mapAuthError(err));
      wrapped.code = (err && err.code) || "";
      throw wrapped;
    }
  }

  async function changePassword(currentPassword, newPassword) {
    ensureInit();
    const user = auth.currentUser;
    if (!user) throw new Error("Oturum bulunamadı.");
    try {
      if (currentPassword && user.email) {
        const cred = firebase.auth.EmailAuthProvider.credential(user.email, currentPassword);
        await user.reauthenticateWithCredential(cred);
      }
      await user.updatePassword(newPassword);
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  return {
    normalizeEmail,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    signInWithGoogle,
    checkRedirectOrSession,
    signOut,
    currentUser,
    loadVaultDoc,
    saveVaultDoc,
    listenVaultDoc,
    stopListening,
    findSharedVaults,
    saveLinkedVaults,
    updateVaultSharing,
    changePassword,
  };
})();
