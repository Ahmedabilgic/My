/**
 * My — Firebase Auth + Firestore Zero-Knowledge Cloud Vault Module
 * Only existing users created in Firebase Console can sign in (no public sign-up).
 * All portfolio data is encrypted client-side with AES-256-GCM before being written to Firestore.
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
    // Keep auth in memory/session so closing browser requires password again
    auth.setPersistence(firebase.auth.Auth.Persistence.NONE).catch(() => {});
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
      return "Firestore erişim izni reddedildi. Firebase Console → Firestore → Rules kuralının yayınlandığından emin olun.";
    }
    return (err && err.message) || "Bulut bağlantı hatası.";
  }

  async function signIn(email, password) {
    ensureInit();
    try {
      const cred = await auth.signInWithEmailAndPassword(email.trim(), password);
      return cred.user;
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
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

  async function loadEnvelope(uid) {
    ensureInit();
    try {
      const snap = await db.collection("vaults").doc(uid).get();
      if (!snap.exists) return null;
      const data = snap.data();
      return data && data.envelope ? data.envelope : null;
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  async function saveEnvelope(uid, envelope, clientId) {
    ensureInit();
    try {
      await db.collection("vaults").doc(uid).set(
        {
          envelope,
          updatedAt: envelope.updatedAt || new Date().toISOString(),
          clientId: clientId || "",
        },
        { merge: true }
      );
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  function listenEnvelope(uid, onUpdate) {
    ensureInit();
    stopListening();
    unsubscribeSnapshot = db
      .collection("vaults")
      .doc(uid)
      .onSnapshot(
        (snap) => {
          if (!snap.exists) return;
          const data = snap.data();
          if (data && data.envelope) {
            onUpdate(data.envelope, data.clientId || "");
          }
        },
        () => {
          // ignore background listener disconnects; manual sync still works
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

  async function changePassword(newPassword) {
    ensureInit();
    const user = auth.currentUser;
    if (!user) throw new Error("Oturum bulunamadı.");
    try {
      await user.updatePassword(newPassword);
    } catch (err) {
      throw new Error(mapAuthError(err));
    }
  }

  return {
    signIn,
    signOut,
    currentUser,
    loadEnvelope,
    saveEnvelope,
    listenEnvelope,
    stopListening,
    changePassword,
  };
})();
