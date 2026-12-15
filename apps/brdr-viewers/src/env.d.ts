/// <reference types="vite/client" />

// Injected at build time by vite.config.ts.
declare const __APP_VERSION__: string;
declare const __APP_GIT_COMMIT__: string;
declare const __APP_BUILD_DATE__: string;

interface ImportMetaEnv {
  readonly VITE_BRDR_API_BASE_URL?: string;
  readonly VITE_BRDR_ALLOWED_HOST_ORIGINS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
