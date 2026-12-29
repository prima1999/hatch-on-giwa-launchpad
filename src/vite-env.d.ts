/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GIWA_RPC_URL?: string;
  readonly VITE_HATCH_CONFIG_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
