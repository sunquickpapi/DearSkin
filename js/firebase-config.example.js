// Template: copy this file to js/firebase-config.js and fill in your Firebase web config.
// ========================================
// Firebase Configuration and Initialization
// ========================================

// Firebase configuration
const firebaseConfig = {
    apiKey: "YOUR_FIREBASE_API_KEY",
    authDomain: "YOUR_PROJECT.firebaseapp.com",
    projectId: "YOUR_PROJECT_ID",
    storageBucket: "YOUR_PROJECT.firebasestorage.app",
    messagingSenderId: "YOUR_SENDER_ID",
    appId: "YOUR_APP_ID",
    measurementId: "YOUR_MEASUREMENT_ID"
};

// Initialize Firebase
const fApp = firebase.initializeApp(firebaseConfig);

// Initialize services
const auth = firebase.auth();
const db = firebase.firestore();

// Force long-polling instead of WebChannel/WebSocket streaming.
// Capacitor's WKWebView frequently fails to establish Firestore's default
// streaming connection (reads/writes hang indefinitely with no error),
// while simple REST calls like Auth work fine. Long-polling is the
// standard fix for this exact symptom in Capacitor/Cordova apps.
// Wrapped in try/catch — must never block Auth/Firestore export below.
try {
    db.settings({
        experimentalForceLongPolling: true
    });
} catch (err) {
    console.warn('⚠️ Could not apply Firestore long-polling setting:', err.message);
}

// NOTE: Firestore's built-in IndexedDB persistence (enablePersistence) is
// intentionally NOT enabled here. WKWebView's IndexedDB implementation is
// known to hang Firestore reads/writes indefinitely when combined with
// experimentalForceLongPolling — this was the root cause of every Firestore
// read silently never resolving in this app. StorageManager already
// provides a robust offline-first cache (separate localStorage/IndexedDB
// layer), so Firestore's own persistence is redundant here.

// Export for use in other scripts
if (typeof window !== 'undefined') {
    window.firebaseApp = fApp;
    window.firebaseAuth = auth;
    window.firebaseDb = db;
}

console.log('✅ Firebase initialized successfully');
