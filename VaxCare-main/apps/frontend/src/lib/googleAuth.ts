/**
 * Google OAuth 2.0 (Google Identity Services) helper for VaxCare Staff Portal.
 *
 * Dynamically loads https://accounts.google.com/gsi/client once and opens a
 * Google Account chooser popup so staff can connect their actual Gmail account
 * for sign-in or password reset verification.
 */

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            prompt?: string;
            callback: (response: {
              access_token?: string;
              error?: string;
              error_description?: string;
            }) => void;
            error_callback?: (error: { type: string; message?: string }) => void;
          }) => {
            requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
          };
        };
      };
    };
  }
}

const GSI_SCRIPT_ID = "vaxcare-google-gsi-script";
const PLACEHOLDER_CLIENT_ID = "your-google-client-id.apps.googleusercontent.com";
let gsiLoadPromise: Promise<void> | null = null;

export function getEnvGoogleClientId(): string | null {
  const raw = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID as string | undefined;
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === PLACEHOLDER_CLIENT_ID || trimmed === "your_google_oauth_client_id") {
    return null;
  }
  return trimmed;
}

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gsiLoadPromise) return gsiLoadPromise;

  gsiLoadPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById(GSI_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.google?.accounts?.oauth2) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => {
        gsiLoadPromise = null;
        reject(new Error("Failed to load Google Sign-In script."));
      });
      return;
    }

    const script = document.createElement("script");
    script.id = GSI_SCRIPT_ID;
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gsiLoadPromise = null;
      reject(new Error("Could not load Google Sign-In from accounts.google.com."));
    };
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

/**
 * Opens Google's account selection / OAuth popup and resolves with an OAuth access_token
 * for the user's verified Gmail account.
 */
export async function requestGoogleGmailAccessToken(options?: {
  clientId?: string | null;
  loginHint?: string;
}): Promise<string> {
  const resolvedClientId = options?.clientId || getEnvGoogleClientId();
  if (!resolvedClientId) {
    throw new Error(
      "Google OAuth is not configured yet. Set VITE_GOOGLE_CLIENT_ID in apps/frontend/.env and GOOGLE_CLIENT_ID in apps/backend/.env."
    );
  }

  await loadGoogleIdentityScript();

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error("Google Identity Services failed to initialize.");
  }

  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: resolvedClientId,
      scope: "openid email profile",
      prompt: "select_account",
      hint: options?.loginHint?.trim() || undefined,
      callback: (response) => {
        if (response.error) {
          reject(new Error(response.error_description || response.error || "Google sign-in was cancelled."));
          return;
        }
        if (!response.access_token) {
          reject(new Error("Google did not return an access token."));
          return;
        }
        resolve(response.access_token);
      },
      error_callback: (err) => {
        if (err.type === "popup_closed") {
          reject(new Error("Google account connection was cancelled."));
        } else if (err.type === "popup_failed_to_open") {
          reject(new Error("Google Sign-In popup was blocked by your browser. Please allow popups and try again."));
        } else {
          reject(new Error(err.message || "Google Sign-In popup error."));
        }
      },
    });

    client.requestAccessToken({
      prompt: "select_account",
      hint: options?.loginHint?.trim() || undefined,
    });
  });
}
