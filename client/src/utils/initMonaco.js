import { loader } from '@monaco-editor/react';

let configured = false;

/**
 * Configures `@monaco-editor/react` to load Monaco Editor and its Web Workers
 * from our own app (`/monaco/vs`) instead of `cdn.jsdelivr.net`.
 *
 * Monaco stays 100% lazy-loaded: `/monaco/vs/loader.js`, editor code, and
 * language workers are fetched only when a Problem or Study Room page mounts.
 */
export function ensureMonacoConfigured() {
  if (configured) return;
  configured = true;

  loader.config({
    paths: {
      vs: '/monaco/vs',
    },
  });
}
