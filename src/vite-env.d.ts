/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare const __BRAIN_VERSION__: string;

interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN: string;
  readonly VITE_FIREBASE_PROJECT_ID: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID: string;
  readonly VITE_FIREBASE_APP_ID: string;
  readonly VITE_OWNER_UID: string;
  readonly VITE_APP_NAME?: string;
  readonly VITE_AUTH_EMAIL_DOMAIN?: string;
  readonly VITE_COMPANION_APPS?: string;
  readonly VITE_RTDB_URL?: string;
  readonly VITE_GYM_URL?: string;
  readonly VITE_VAULT_URL?: string;
  readonly VITE_ERROR_BEACON_URL?: string;
  readonly VITE_DESKTOP?: 'true';
  readonly VITE_EMULATOR?: 'true';
  readonly VITE_AUTH_EMULATOR_HOST?: string;
  readonly VITE_FIRESTORE_EMULATOR_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
