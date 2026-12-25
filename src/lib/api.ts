export interface HostConnection {
  baseUrl: string;
  token: string;
  authRequired: boolean;
  source: "tauri" | "injected" | "bootstrap";
}

declare global {
  interface Window {
    __HC_HOST__?: { baseUrl: string; token: string };
    __TAURI_INTERNALS__?: {
      invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
  }
}

let connection: HostConnection = {
  baseUrl: "",
  token: "",
  authRequired: true,
  source: "bootstrap",
};
let initPromise: Promise<HostConnection> | null = null;

export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__?.invoke);
}

async function tauriInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!window.__TAURI_INTERNALS__?.invoke) {
    throw new Error("Not running inside Tauri desktop shell");
  }
  return window.__TAURI_INTERNALS__.invoke<T>(cmd, args);
}

export function getHostConnection(): HostConnection {
  return connection;
}

/**
 * Resolve hc-host connection + Bearer token once at startup:
 *  1. Tauri injected `window.__HC_HOST__`
 *  2. Tauri native command `get_host_connection`
 *  3. Same-origin / Vite-proxied `GET /api/bootstrap`
 */
export async function initHostClient(forceRefresh = false): Promise<HostConnection> {
  if (initPromise && !forceRefresh) return initPromise;

  initPromise = (async () => {
    if (isTauriDesktop()) {
      try {
        const res = await tauriInvoke<{ baseUrl: string; token: string }>("get_host_connection");
        if (res?.baseUrl) {
          connection = {
            baseUrl: res.baseUrl.replace(/\/+$/, ""),
            token: res.token || "",
            authRequired: Boolean(res.token),
            source: "tauri",
          };
          return connection;
        }
      } catch {
        // fallback to injected or bootstrap
      }
    }

    if (!forceRefresh && window.__HC_HOST__?.baseUrl) {
      connection = {
        baseUrl: window.__HC_HOST__.baseUrl.replace(/\/+$/, ""),
        token: window.__HC_HOST__.token || "",
        authRequired: Boolean(window.__HC_HOST__.token),
        source: "injected",
      };
      return connection;
    }

    try {
      const res = await fetch("/api/bootstrap", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as {
          baseUrl?: string;
          token?: string;
          authRequired?: boolean;
        };
        // Keep relative baseUrl in browser/Vite mode so dev proxy & same-origin stay seamless
        connection = {
          baseUrl: "",
          token: data.token || "",
          authRequired: Boolean(data.authRequired),
          source: "bootstrap",
        };
        return connection;
      }
    } catch {
      // keep default
    }

    return connection;
  })();

  return initPromise;
}

export function resetHostClient(): void {
  initPromise = null;
}

function buildApiUrl(pathWithQuery: string): string {
  const base = connection.baseUrl;
  return base ? `${base}${pathWithQuery}` : pathWithQuery;
}

export async function apiJson<T = any>(pathWithQuery: string, opts?: RequestInit): Promise<T> {
  await initHostClient();
  const doFetch = async () => {
    const headers = new Headers(opts?.headers);
    if (!headers.has("Content-Type") && opts?.body) {
      headers.set("Content-Type", "application/json");
    }
    if (connection.token) {
      headers.set("Authorization", `Bearer ${connection.token}`);
    }
    return fetch(buildApiUrl(pathWithQuery), {
      ...opts,
      headers,
    });
  };

  let res = await doFetch();
  if (res.status === 401) {
    // Re-sync Bearer token from Tauri host.json or /api/bootstrap and retry once
    await initHostClient(true);
    res = await doFetch();
  }
  return res.json();
}

export function buildFileUrl(relPath: string): string {
  const params = new URLSearchParams({ path: relPath });
  if (connection.token) params.set("token", connection.token);
  return buildApiUrl(`/api/file?${params.toString()}`);
}

export function createHostEventSource(): EventSource {
  const params = new URLSearchParams();
  if (connection.token) params.set("token", connection.token);
  const qs = params.toString();
  return new EventSource(buildApiUrl(`/api/events${qs ? `?${qs}` : ""}`));
}

/** Native Tauri directory picker (returns null in plain browser) */
export async function pickLocalDirectory(title?: string): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await tauriInvoke<string | null>("pick_directory", title ? { title } : {});
  } catch {
    return null;
  }
}

/** Optional OS keychain bridge (available in Tauri desktop shell) */
export async function saveKeychainSecret(serviceKey: string, secret: string): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    await tauriInvoke("save_api_key", { serviceKey, secret });
    return true;
  } catch {
    return false;
  }
}

export async function loadKeychainSecret(serviceKey: string): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await tauriInvoke<string | null>("load_api_key", { serviceKey });
  } catch {
    return null;
  }
}

export async function deleteKeychainSecret(serviceKey: string): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    await tauriInvoke("delete_api_key", { serviceKey });
    return true;
  } catch {
    return false;
  }
}
