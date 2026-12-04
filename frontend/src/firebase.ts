import type { FirebaseApp } from "firebase/app";
import { initializeApp } from "firebase/app";
import type { Auth } from "firebase/auth";
import { getAuth, GoogleAuthProvider } from "firebase/auth";

type FirebaseConfig = {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
};

/**
 * Production reads VITE_FIREBASE_PUBLIC_* from the committed frontend/.env.production.
 * They use their own names because variables set on the hosting platform (Vercel) take
 * precedence over .env files: the platform's VITE_FIREBASE_* still name the old project,
 * and could not be edited. These values are a web app's public Firebase config, not secrets.
 * Local development and tests do not load .env.production, so they fall back to
 * VITE_FIREBASE_* from a local .env as before.
 */
const env = import.meta.env;
const firebaseConfig: FirebaseConfig = {
  apiKey: env.VITE_FIREBASE_PUBLIC_API_KEY || env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_PUBLIC_AUTH_DOMAIN || env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PUBLIC_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID,
};

const firebaseReady =
  Boolean(firebaseConfig.apiKey) &&
  Boolean(firebaseConfig.authDomain) &&
  Boolean(firebaseConfig.projectId);

if (!firebaseReady) {
  console.warn(
    "[Firebase] Missing VITE_FIREBASE_* env vars. Auth is disabled (the app will still work)."
  );
}

export const app: FirebaseApp | null = firebaseReady ? initializeApp(firebaseConfig) : null;
export const auth: Auth | null = app ? getAuth(app) : null;
export const googleProvider: GoogleAuthProvider | null = app ? new GoogleAuthProvider() : null;
