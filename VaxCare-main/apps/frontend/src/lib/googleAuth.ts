/**
 * Google Identity Services (ID Token / renderButton) helper for VaxCare Staff Portal.
 *
 * Dynamically loads https://accounts.google.com/gsi/client once, initializes
 * google.accounts.id with the public Client ID, and renders Google's official
 * Sign-In button so Google issues a signed OIDC ID token (JWT credential).
 */

export interface GoogleCredentialResponse {
  credential?: string;
  select_by?: string;
}

export interface GoogleRenderButtonOptions {
  type?: "standard" | "icon";
  theme?: "outline" | "filled_blue" | "filled_black";
  size?: "large" | "medium" | "small";
  text?: "signin_with" | "signup_with" | "continue_with" | "signin";
  shape?: "rectangular" | "pill" | "circle" | "square";
  width?: number;
  logo_alignment?: "left" | "center";
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (response: GoogleCredentialResponse) => void;
            auto_select?: boolean;
            cancel_on_tap_outside?: boolean;
          }) => void;
          renderButton: (parent: HTMLElement, options: GoogleRenderButtonOptions) => void;
        };
      };
    };
  }
}

const GSI_SCRIPT_ID = "vaxcare-google-gsi-script";
const PLACEHOLDER_CLIENT_ID = "your-google-client-id.apps.googleusercontent.com";
let gsiLoadPromise: Promise<void> | null = null;
let initializedClientId: string | null = null;
let activeCredentialHandler: ((idToken: string) => void) | null = null;
let activeMissingCredentialHandler: ((msg: string) => void) | null = null;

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
  if (window.google?.accounts?.id) return Promise.resolve();
  if (gsiLoadPromise) return gsiLoadPromise;

  gsiLoadPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById(GSI_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.google?.accounts?.id) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => {
        gsiLoadPromise = null;
        reject(new Error("Could not load Google Sign-In script."));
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
      reject(new Error("Could not load Google Sign-In script from accounts.google.com."));
    };
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

export async function initializeAndRenderGoogleButton(params: {
  container: HTMLElement;
  clientId: string;
  onCredential: (idToken: string) => void;
  onError: (message: string) => void;
  text?: GoogleRenderButtonOptions["text"];
}): Promise<void> {
  await loadGoogleIdentityScript();

  const gsiId = window.google?.accounts?.id;
  if (!gsiId) {
    throw new Error("Google Identity Services did not initialize in this browser.");
  }

  activeCredentialHandler = params.onCredential;
  activeMissingCredentialHandler = params.onError;

  if (initializedClientId !== params.clientId) {
    gsiId.initialize({
      client_id: params.clientId,
      callback: (response: GoogleCredentialResponse) => {
        if (!response?.credential) {
          if ((import.meta as any).env?.DEV) {
            console.error("[Google ID Sign-In] Callback missing credential:", response);
          }
          activeMissingCredentialHandler?.("Google Sign-In did not return a valid ID token.");
          return;
        }
        activeCredentialHandler?.(response.credential);
      },
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    initializedClientId = params.clientId;
  }

  const width = Math.min(400, Math.max(240, params.container.clientWidth || 360));
  params.container.innerHTML = "";
  gsiId.renderButton(params.container, {
    type: "standard",
    theme: "outline",
    size: "large",
    text: params.text || "signin_with",
    shape: "rectangular",
    logo_alignment: "left",
    width,
  });
}
