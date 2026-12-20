/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_VAPID_PUBLIC_KEY?: string;
  /** '1' only in the staging E2E build. */
  readonly VITE_E2E?: string;
}

/** Build id stamped by vite.config.ts (F69): the app compares it with /version.json. */
declare const __BUILD_ID__: string;
