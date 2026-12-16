/// <reference types="vite/client" />
/// <reference types="node" />
/// <reference types="vite-plugin-pwa/client" />

/** Hora (ISO) da build deste app, gravada pelo vite.config. */
declare const __APP_BUILD_TIME__: string;

/** Impressão digital do app do promotor nesta build (scripts/promoter-version.mjs). */
declare const __PROMOTER_APP_HASH__: string;
