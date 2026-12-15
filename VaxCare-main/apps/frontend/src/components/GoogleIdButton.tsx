import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { initializeAndRenderGoogleButton, GoogleRenderButtonOptions } from "../lib/googleAuth";

interface GoogleIdButtonProps {
  clientId: string | null;
  text?: GoogleRenderButtonOptions["text"];
  disabled?: boolean;
  onCredential: (idToken: string) => void;
  onError: (message: string) => void;
}

export function GoogleIdButton({
  clientId,
  text = "signin_with",
  disabled = false,
  onCredential,
  onError,
}: GoogleIdButtonProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scriptError, setScriptError] = useState("");
  const [ready, setReady] = useState(false);

  const onCredentialRef = useRef(onCredential);
  onCredentialRef.current = onCredential;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let active = true;

    if (!clientId) {
      setReady(false);
      setScriptError("");
      return;
    }

    const container = containerRef.current;
    if (!container) return;

    setReady(false);
    setScriptError("");

    initializeAndRenderGoogleButton({
      container,
      clientId,
      text,
      onCredential: (idToken) => onCredentialRef.current(idToken),
      onError: (msg) => onErrorRef.current(msg),
    })
      .then(() => {
        if (active) setReady(true);
      })
      .catch((err: any) => {
        if ((import.meta as any).env?.DEV) {
          console.error("[GoogleIdButton] Failed to render GIS button:", err);
        }
        if (active) {
          const msg = err?.message || "Could not load Google Sign-In.";
          setScriptError(msg);
          onErrorRef.current(msg);
        }
      });

    return () => {
      active = false;
    };
  }, [clientId, text]);

  if (!clientId) {
    return (
      <div className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-center text-xs text-slate-600">
        Google Sign-In is not configured yet. Set <code className="font-mono font-semibold">VITE_GOOGLE_CLIENT_ID</code> and <code className="font-mono font-semibold">GOOGLE_CLIENT_ID</code>.
      </div>
    );
  }

  if (scriptError) {
    return (
      <div className="w-full rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 flex items-center justify-center gap-2">
        <AlertTriangle size={14} className="shrink-0" />
        <span>{scriptError}</span>
      </div>
    );
  }

  return (
    <div className={`relative w-full flex flex-col items-center ${disabled ? "pointer-events-none opacity-60" : ""}`}>
      {!ready && (
        <div className="w-full h-[42px] rounded-md border border-slate-200 bg-slate-50 flex items-center justify-center gap-2 text-xs text-slate-500">
          <RefreshCw size={14} className="animate-spin" />
          <span>Loading Google Sign-In…</span>
        </div>
      )}
      <div
        ref={containerRef}
        className={`w-full flex justify-center ${ready ? "" : "hidden"}`}
      />
    </div>
  );
}
