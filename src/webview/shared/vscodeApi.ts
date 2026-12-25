import type { VsCodeApi } from './vscodeTypes';

declare global {
  interface Window {
    __vivavApi?: VsCodeApi;
  }
}

export function vs(): VsCodeApi {
  if (!window.__vivavApi) {
    const fn = (window as unknown as { acquireVsCodeApi: <T = unknown>() => VsCodeApi }).acquireVsCodeApi;
    window.__vivavApi = fn();
  }
  return window.__vivavApi;
}
