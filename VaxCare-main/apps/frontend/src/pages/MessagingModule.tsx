import React, { useState, useMemo, useEffect, useCallback } from "react";
import {
  MessageSquare, Send, Phone, User, Users, Calendar, AlertCircle,
  CheckCircle2, Clock, Sparkles, Filter, Search, RotateCcw, Copy,
  Check, Smartphone, Bell, Shield, ArrowRight, ExternalLink, RefreshCw, AlertTriangle
} from "lucide-react";
import { Resident, ScheduleItem, AuthUser, SmsMessage } from "../lib/types";
import { smsApi, ApiClientError } from "../lib/api";

interface MessagingModuleProps {
  residents: Resident[];
  schedules: ScheduleItem[];
  currentUser: AuthUser;
}

const MAX_FREE_BROADCAST_RECIPIENTS = 50;

function normalizeMobilePreview(rawPhone: string): string | null {
  const cleaned = String(rawPhone || "").trim().replace(/[\s\-()]/g, "");
  if (/^09\d{9}$/.test(cleaned)) return `+63${cleaned.slice(1)}`;
  if (/^\+639\d{9}$/.test(cleaned)) return cleaned;
  return null;
}

export function MessagingModule({ residents, schedules, currentUser }: MessagingModuleProps) {
  const [recipientMode, setRecipientMode] = useState<"individual" | "purok">("individual");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [selectedResidentId, setSelectedResidentId] = useState("");
  const [selectedPurok, setSelectedPurok] = useState("Purok 1");
  const [messageText, setMessageText] = useState("");
  const [messageCategory, setMessageCategory] = useState<SmsMessage["category"]>("reminder");
  const [sentLog, setSentLog] = useState<SmsMessage[]>([]);
  const [outboxLoading, setOutboxLoading] = useState(true);
  const [outboxError, setOutboxError] = useState("");
  const [gatewayConfigured, setGatewayConfigured] = useState<boolean | null>(null);
  const [maxBroadcastLimit, setMaxBroadcastLimit] = useState(MAX_FREE_BROADCAST_RECIPIENTS);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [showBroadcastConfirm, setShowBroadcastConfirm] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [showSuccessToast, setShowSuccessToast] = useState(false);
  const [lastSentTo, setLastSentTo] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadSmsData = useCallback(async () => {
    setOutboxLoading(true);
    setOutboxError("");
    try {
      const [statusRes, messages] = await Promise.all([smsApi.getStatus(), smsApi.list()]);
      setGatewayConfigured(statusRes.configured);
      setMaxBroadcastLimit(statusRes.maxDailyFreeRecipients || MAX_FREE_BROADCAST_RECIPIENTS);
      setSentLog(messages);
    } catch (err) {
      setGatewayConfigured(false);
      setOutboxError(
        err instanceof ApiClientError
          ? err.message
          : "Could not load SMS outbox records from the server."
      );
    } finally {
      setOutboxLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSmsData();
  }, [loadSmsData]);

  // Support prefilled phone and residentId from URL query parameters (e.g. from Residents table)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const phoneParam = params.get("phone");
      const residentIdParam = params.get("residentId");
      if (residentIdParam) {
        setSelectedResidentId(residentIdParam);
        const res = residents.find(r => r.id === residentIdParam);
        if (res && res.phone) {
          setPhoneNumber(res.phone);
        } else if (phoneParam) {
          setPhoneNumber(phoneParam);
        }
      } else if (phoneParam) {
        setPhoneNumber(phoneParam);
      }
    } catch {
      // Ignore URL parsing errors
    }
  }, [residents]);

  // Selected resident details
  const selectedResident = useMemo(() => {
    return residents.find(r => r.id === selectedResidentId) || null;
  }, [residents, selectedResidentId]);

  // When resident selected, auto-fill their phone number
  const handleSelectResident = (resId: string) => {
    setSelectedResidentId(resId);
    if (!resId) return;
    const res = residents.find(r => r.id === resId);
    if (res && res.phone) {
      setPhoneNumber(res.phone);
    }
  };

  // Quick SMS Templates
  const applyTemplate = (type: "reminder" | "missed" | "drive" | "cert" | "pediatric") => {
    const residentName = selectedResident ? selectedResident.name : "Resident";
    const nextDue = selectedResident?.nextDue || "your scheduled date";
    const purok = selectedResident?.purok || selectedPurok || "your Purok";

    let template = "";
    if (type === "reminder") {
      template = `Good day ${residentName}! This is a reminder from Barangay Health Center for your scheduled vaccination on ${nextDue}. Please bring your valid ID or baby book. Thank you!`;
      setMessageCategory("reminder");
    } else if (type === "missed") {
      template = `Hello ${residentName}, our records indicate you missed your scheduled vaccination dose on ${nextDue}. Please visit the Barangay Health Station between 8:00 AM - 5:00 PM for your catch-up dose.`;
      setMessageCategory("followup");
    } else if (type === "drive") {
      template = `📢 Barangay Health Advisory: Free COVID-19 booster and flu vaccination drive for ${purok} residents this Friday at the Health Center. Walk-ins welcome!`;
      setMessageCategory("broadcast");
    } else if (type === "cert") {
      template = `Hello ${residentName}, your official Digital Vaccination Certificate is verified and available for download on the VaxCare Resident Portal with your ID ${selectedResident?.id || ""}.`;
      setMessageCategory("certificate");
    } else if (type === "pediatric") {
      template = `Barangay Health Reminder: Well-baby clinic and routine infant immunizations (BCG, Polio, MMR) are held every Wednesday & Friday, 8:30 AM - 3:30 PM.`;
      setMessageCategory("general");
    }

    setMessageText(template);
  };

  // Residents in selected Purok + deduplicated valid mobile recipients
  const purokResidents = useMemo(
    () => residents.filter(r => r.purok === selectedPurok),
    [residents, selectedPurok]
  );

  const validPurokRecipients = useMemo(() => {
    const byPhone = new Map<string, { phone: string; name: string; residentId: string; purok: string }>();
    for (const r of purokResidents) {
      const normalized = normalizeMobilePreview(r.phone);
      if (normalized && !byPhone.has(normalized)) {
        byPhone.set(normalized, {
          phone: normalized,
          name: r.name,
          residentId: r.id,
          purok: r.purok,
        });
      }
    }
    return Array.from(byPhone.values());
  }, [purokResidents]);

  const isBroadcastOverLimit = validPurokRecipients.length > maxBroadcastLimit;

  // Send single SMS via TextBee backend
  const dispatchIndividualSms = async () => {
    setSendError("");
    const normalized = normalizeMobilePreview(phoneNumber);
    if (!normalized) {
      setSendError("Please enter a valid Philippine mobile number (09XXXXXXXXX or +639XXXXXXXXX).");
      return;
    }

    setSending(true);
    try {
      const res = await smsApi.send({
        recipientPhone: normalized,
        recipientName: selectedResident ? selectedResident.name : "Direct Contact",
        residentId: selectedResident ? selectedResident.id : undefined,
        purok: selectedResident?.purok,
        category: messageCategory,
        message: messageText.trim(),
      });
      setSentLog(prev => [...res.records, ...prev]);
      setLastSentTo(normalized);
      setShowSuccessToast(true);
      setTimeout(() => setShowSuccessToast(false), 6000);
      setMessageText("");
    } catch (err) {
      setSendError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to queue SMS via TextBee. Please try again."
      );
      smsApi.list().then(setSentLog).catch(() => {});
    } finally {
      setSending(false);
    }
  };

  // Send Purok broadcast after explicit confirmation
  const dispatchBroadcastSms = async () => {
    setSendError("");
    if (validPurokRecipients.length === 0) {
      setSendError(`No residents in ${selectedPurok} have a valid mobile number (09XXXXXXXXX or +639XXXXXXXXX).`);
      setShowBroadcastConfirm(false);
      return;
    }
    if (validPurokRecipients.length > maxBroadcastLimit) {
      setSendError(
        `Broadcast blocked: ${validPurokRecipients.length} recipients exceeds TextBee's free tier limit of ${maxBroadcastLimit} SMS/day (300/month). Please reduce recipients to ${maxBroadcastLimit} or fewer.`
      );
      setShowBroadcastConfirm(false);
      return;
    }

    setSending(true);
    try {
      const res = await smsApi.send({
        purok: selectedPurok,
        category: "broadcast",
        message: messageText.trim(),
        recipients: validPurokRecipients,
      });
      setSentLog(prev => [...res.records, ...prev]);
      setLastSentTo(`${selectedPurok} (${res.count} recipient${res.count === 1 ? "" : "s"})`);
      setShowSuccessToast(true);
      setTimeout(() => setShowSuccessToast(false), 6000);
      setMessageText("");
      setShowBroadcastConfirm(false);
    } catch (err) {
      setSendError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to queue broadcast SMS via TextBee. Please try again."
      );
      setShowBroadcastConfirm(false);
      smsApi.list().then(setSentLog).catch(() => {});
    } finally {
      setSending(false);
    }
  };

  // Send SMS Form Handler
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendError("");
    setShowSuccessToast(false);

    if (!messageText.trim()) {
      setSendError("SMS message content cannot be empty.");
      return;
    }

    if (recipientMode === "individual") {
      await dispatchIndividualSms();
      return;
    }

    if (validPurokRecipients.length === 0) {
      setSendError(`No residents in ${selectedPurok} have a valid mobile number (09XXXXXXXXX or +639XXXXXXXXX).`);
      return;
    }

    if (validPurokRecipients.length > maxBroadcastLimit) {
      setSendError(
        `Broadcast blocked: ${validPurokRecipients.length} recipients exceeds TextBee's free tier limit of ${maxBroadcastLimit} SMS/day (300/month). Please reduce recipients to ${maxBroadcastLimit} or fewer.`
      );
      return;
    }

    // Require confirmation before dispatching a Purok broadcast
    setShowBroadcastConfirm(true);
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Filtered log
  const filteredLog = useMemo(() => {
    return sentLog.filter(m => {
      const matchesSearch =
        m.recipientPhone.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (m.recipientName && m.recipientName.toLowerCase().includes(searchTerm.toLowerCase())) ||
        m.message.toLowerCase().includes(searchTerm.toLowerCase());

      const matchesFilter = filterCategory === "all" || m.category === filterCategory;

      return matchesSearch && matchesFilter;
    });
  }, [sentLog, searchTerm, filterCategory]);

  // Character calculations
  const charCount = messageText.length;
  const smsUnits = Math.max(1, Math.ceil(charCount / 160));

  // Native phone sms link
  const nativeSmsUrl = `sms:${phoneNumber.replace(/[^0-9+]/g, "")}?body=${encodeURIComponent(messageText)}`;

  return (
    <div className="space-y-6" style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-[#0C1D2B] p-5 rounded-xl border border-slate-200 dark:border-[#193347]">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-1.5 rounded-lg bg-[#0B7065]/10 dark:bg-teal-950/60 text-[#0B7065] dark:text-teal-300">
              <MessageSquare size={18} />
            </span>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">Resident SMS & Contact Dispatch Center</h2>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Send SMS vaccination reminders, missed appointment notices, and health advisories directly to any mobile contact number.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto text-xs">
          {gatewayConfigured === null ? (
            <span className="bg-slate-100 dark:bg-[#091B27] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#193347] px-2.5 py-1 rounded-md font-semibold flex items-center gap-1.5">
              <RefreshCw size={12} className="animate-spin" />
              Checking Gateway…
            </span>
          ) : gatewayConfigured ? (
            <span className="bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 rounded-md font-semibold flex items-center gap-1.5">
              <CheckCircle2 size={13} className="text-emerald-600 dark:text-emerald-400" />
              TextBee Gateway Ready
            </span>
          ) : (
            <span className="bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 px-2.5 py-1 rounded-md font-semibold flex items-center gap-1.5">
              <AlertTriangle size={13} className="text-amber-600 dark:text-amber-400" />
              TextBee Not Configured
            </span>
          )}
          <span className="bg-slate-100 dark:bg-[#091B27] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#193347] px-2.5 py-1 rounded-md font-mono text-[11px]">
            Free Limit: {maxBroadcastLimit}/day
          </span>
        </div>
      </div>

      {/* Success Notification */}
      {showSuccessToast && (
        <div className="bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 px-4 py-3 rounded-xl flex items-center justify-between shadow-xs animate-in fade-in">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center">
              <Check size={14} />
            </div>
            <p className="text-xs font-semibold">
              SMS queued for dispatch to <span className="font-mono font-bold">{lastSentTo}</span> via TextBee Gateway.
            </p>
          </div>
          <button onClick={() => setShowSuccessToast(false)} className="text-emerald-700 dark:text-emerald-300 text-xs hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Error Notification */}
      {sendError && (
        <div className="bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200 px-4 py-3 rounded-xl flex items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2.5">
            <AlertTriangle size={16} className="text-rose-600 dark:text-rose-400 shrink-0" />
            <p className="text-xs font-semibold">{sendError}</p>
          </div>
          <button onClick={() => setSendError("")} className="text-rose-700 dark:text-rose-300 text-xs hover:underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* ── Two Column Main Area ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* ── Left Column: Compose & Dispatch Form (7 cols) ── */}
        <div className="lg:col-span-7 bg-white dark:bg-[#0C1D2B] border border-slate-200 dark:border-[#193347] rounded-xl p-6 shadow-2xs space-y-5">
          {/* Mode Switcher */}
          <div className="flex border-b border-slate-100 dark:border-[#193347] pb-4 justify-between items-center">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">Recipient Target</span>
            <div className="flex gap-1.5 bg-slate-100 dark:bg-[#091B27] p-1 rounded-lg text-xs font-semibold border border-slate-200/60 dark:border-[#193347]">
              <button
                type="button"
                onClick={() => { setRecipientMode("individual"); setShowBroadcastConfirm(false); setSendError(""); }}
                className={`px-3 py-1 rounded-md transition-colors ${recipientMode === "individual" ? "bg-white dark:bg-[#112C3F] text-slate-900 dark:text-white shadow-2xs" : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"}`}
              >
                Single Number
              </button>
              <button
                type="button"
                onClick={() => { setRecipientMode("purok"); setShowBroadcastConfirm(false); setSendError(""); }}
                className={`px-3 py-1 rounded-md transition-colors ${recipientMode === "purok" ? "bg-white dark:bg-[#112C3F] text-slate-900 dark:text-white shadow-2xs" : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"}`}
              >
                Purok Broadcast
              </button>
            </div>
          </div>

          <form onSubmit={handleSendMessage} className="space-y-4">
            {recipientMode === "individual" ? (
              <>
                {/* Resident Selection from Directory */}
                <div>
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5 flex items-center justify-between">
                    <span>Select from Resident Directory (Optional)</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-300 font-normal">{residents.length} residents on file</span>
                  </label>
                  <select
                    value={selectedResidentId}
                    onChange={e => handleSelectResident(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-lg px-3 py-2 text-xs text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-[#0B7065] focus:border-[#0B7065]"
                  >
                    <option value="">-- Choose a registered resident or type number below --</option>
                    {residents.map(r => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.id}) · {r.phone} · {r.purok} ({r.status})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Direct Phone Number Input */}
                <div>
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5 flex items-center justify-between">
                    <span>Contact Number (Mobile / SMS) *</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-300 font-normal">e.g. 09171234567 or +639171234567</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">
                      <Phone size={14} />
                    </span>
                    <input
                      type="text"
                      value={phoneNumber}
                      onChange={e => { setPhoneNumber(e.target.value); setSendError(""); }}
                      placeholder="09171234567 or +639171234567"
                      required
                      className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-lg pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-white font-mono placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[#0B7065] focus:border-[#0B7065]"
                    />
                  </div>

                  {selectedResident && (
                    <div className="mt-2 p-2.5 rounded-lg bg-teal-50/60 dark:bg-teal-950/40 border border-teal-100 dark:border-teal-800/60 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <div className="w-6 h-6 rounded-full bg-[#0B7065] text-white flex items-center justify-center font-bold text-[10px]">
                          {selectedResident.name.charAt(0)}
                        </div>
                        <div>
                          <p className="font-semibold text-slate-900 dark:text-white leading-tight">{selectedResident.name}</p>
                          <p className="text-[10px] text-slate-600 dark:text-slate-300">{selectedResident.purok} · Status: {selectedResident.status}</p>
                        </div>
                      </div>
                      {selectedResident.nextDue && (
                        <span className="font-mono text-[10px] bg-white dark:bg-[#091B27] border border-teal-200 dark:border-teal-800 text-[#0B7065] dark:text-teal-300 px-2 py-0.5 rounded font-semibold">
                          Due: {selectedResident.nextDue}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : (
              /* Purok Broadcast Mode */
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                  Select Target Purok for Broadcast *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(num => {
                    const purokLabel = `Purok ${num}`;
                    const count = residents.filter(r => r.purok === purokLabel).length;
                    const isSelected = selectedPurok === purokLabel;
                    return (
                      <button
                        key={num}
                        type="button"
                        onClick={() => { setSelectedPurok(purokLabel); setShowBroadcastConfirm(false); setSendError(""); }}
                        className={`p-2.5 rounded-lg border text-left transition-colors ${isSelected ? "bg-[#0B7065] text-white border-[#0B7065]" : "bg-slate-50 dark:bg-[#091B27] border-slate-200 dark:border-[#193347] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#112C3F]"}`}
                      >
                        <p className="font-bold text-xs">{purokLabel}</p>
                        <p className={`text-[10px] ${isSelected ? "text-white/80" : "text-slate-500 dark:text-slate-300"}`}>{count} residents</p>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2.5 p-2.5 rounded-lg bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] text-[11px] text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                  <span>
                    Target: <strong>{selectedPurok}</strong> ·{" "}
                    <strong className="text-slate-900 dark:text-white">{validPurokRecipients.length}</strong> valid mobile recipient{validPurokRecipients.length === 1 ? "" : "s"} (out of {purokResidents.length} residents).
                  </span>
                  <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 shrink-0">
                    Limit: {maxBroadcastLimit}/day
                  </span>
                </div>
                {isBroadcastOverLimit && (
                  <div className="mt-2 p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-800 dark:text-rose-200 font-semibold flex items-center gap-2">
                    <AlertTriangle size={14} className="text-rose-600 dark:text-rose-400 shrink-0" />
                    <span>
                      Broadcast blocked: {validPurokRecipients.length} recipients exceeds TextBee&apos;s free tier limit ({maxBroadcastLimit} SMS/day, 300/month). Reduce recipients to {maxBroadcastLimit} or fewer.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Quick Templates Selector */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                  <Sparkles size={13} className="text-[#0B7065] dark:text-teal-400" /> 1-Click Healthcare SMS Templates:
                </span>
                <span className="text-[10px] text-slate-500 dark:text-slate-300">Click to fill</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => applyTemplate("reminder")}
                  className="bg-slate-100 dark:bg-[#091B27] hover:bg-slate-200 dark:hover:bg-[#112C3F] text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-[#193347] text-[11px] font-medium px-2.5 py-1 rounded-md transition-colors"
                >
                  💉 Vaccine Reminder
                </button>
                <button
                  type="button"
                  onClick={() => applyTemplate("missed")}
                  className="bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60 text-[11px] font-medium px-2.5 py-1 rounded-md transition-colors"
                >
                  ⚠️ Missed Dose Notice
                </button>
                <button
                  type="button"
                  onClick={() => applyTemplate("drive")}
                  className="bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/50 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60 text-[11px] font-medium px-2.5 py-1 rounded-md transition-colors"
                >
                  📢 Community Drive
                </button>
                <button
                  type="button"
                  onClick={() => applyTemplate("cert")}
                  className="bg-blue-50 dark:bg-sky-950/50 hover:bg-blue-100 dark:hover:bg-sky-900/50 text-blue-700 dark:text-sky-300 border border-blue-200 dark:border-sky-800/60 text-[11px] font-medium px-2.5 py-1 rounded-md transition-colors"
                >
                  📋 Certificate Ready
                </button>
                <button
                  type="button"
                  onClick={() => applyTemplate("pediatric")}
                  className="bg-purple-50 dark:bg-purple-950/50 hover:bg-purple-100 dark:hover:bg-purple-900/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 text-[11px] font-medium px-2.5 py-1 rounded-md transition-colors"
                >
                  👶 Pediatric Clinic
                </button>
              </div>
            </div>

            {/* Message Content Textarea */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Message Content (SMS Body) *
                </label>
                <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                  {charCount} / 160 chars ({smsUnits} SMS {smsUnits > 1 ? "segments" : "unit"})
                </span>
              </div>
              <textarea
                rows={4}
                value={messageText}
                onChange={e => setMessageText(e.target.value)}
                placeholder="Type your official healthcare message or select a template above..."
                required
                className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-lg p-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[#0B7065] focus:border-[#0B7065] leading-relaxed resize-y"
              />
            </div>

            {/* Sender Identification info */}
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 pt-2 border-t border-slate-100 dark:border-[#193347]">
              <span className="flex items-center gap-1.5">
                <User size={13} className="text-[#0B7065] dark:text-teal-400" />
                Dispatching as: <strong className="text-slate-900 dark:text-white">{currentUser.displayName} ({currentUser.title})</strong>
              </span>
              <span className="text-[10px] bg-slate-100 dark:bg-[#091B27] px-2 py-0.5 rounded text-slate-600 dark:text-slate-300 border border-slate-200/60 dark:border-[#193347]">Standard GSM-7</span>
            </div>

            {/* Broadcast Confirmation Panel */}
            {recipientMode === "purok" && showBroadcastConfirm && (
              <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 text-xs">
                    <p className="font-bold text-amber-900 dark:text-amber-200">
                      Confirm Purok Broadcast to {selectedPurok}
                    </p>
                    <p className="text-amber-800 dark:text-amber-300">
                      You are about to queue real SMS messages to <strong>{validPurokRecipients.length}</strong> recipient{validPurokRecipients.length === 1 ? "" : "s"} via TextBee (free tier limit: {maxBroadcastLimit} SMS/day, 300/month).
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => setShowBroadcastConfirm(false)}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-[#193347] bg-white dark:bg-[#091B27] text-slate-700 dark:text-slate-200 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={sending || isBroadcastOverLimit}
                    onClick={dispatchBroadcastSms}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#0B7065] hover:bg-[#095c53] text-white flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {sending ? <RefreshCw size={13} className="animate-spin" /> : <Send size={13} />}
                    <span>{sending ? "Queueing Broadcast…" : `Confirm & Send (${validPurokRecipients.length})`}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Action buttons */}
            <div className="flex flex-col sm:flex-row items-center gap-2 pt-2">
              <button
                type="submit"
                disabled={
                  sending ||
                  !messageText.trim() ||
                  (recipientMode === "individual" && !phoneNumber.trim()) ||
                  (recipientMode === "purok" && (validPurokRecipients.length === 0 || isBroadcastOverLimit))
                }
                className="w-full sm:flex-1 bg-[#0B7065] hover:bg-[#095c53] text-white font-semibold text-xs py-2.5 px-4 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-xs"
              >
                {sending ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
                <span>
                  {sending
                    ? "Sending via TextBee…"
                    : recipientMode === "individual"
                      ? "Send SMS to Contact Number"
                      : `Broadcast to ${selectedPurok} (${validPurokRecipients.length} recipients)`}
                </span>
              </button>

              {/* Native device SMS launcher */}
              {phoneNumber && messageText && (
                <a
                  href={nativeSmsUrl}
                  title="Open in your device's native SMS application"
                  className="w-full sm:w-auto border border-slate-300 dark:border-[#193347] hover:bg-slate-50 dark:hover:bg-[#112C3F] text-slate-700 dark:text-slate-200 font-semibold text-xs py-2.5 px-3 rounded-lg transition-colors flex items-center justify-center gap-1.5"
                >
                  <Smartphone size={14} />
                  <span>Open in Mobile SMS</span>
                  <ExternalLink size={11} className="text-slate-400" />
                </a>
              )}
            </div>
          </form>
        </div>

        {/* ── Right Column: Phone Mockup & Live Outbox (5 cols) ── */}
        <div className="lg:col-span-5 space-y-6">
          {/* Live Mobile SMS Mockup Preview */}
          <div className="bg-white dark:bg-[#0C1D2B] border border-slate-200 dark:border-[#193347] rounded-xl p-5 shadow-2xs">
            <div className="flex items-center justify-between mb-3 text-xs font-bold text-slate-700 dark:text-slate-200">
              <span className="flex items-center gap-1.5">
                <Smartphone size={15} className="text-[#0B7065] dark:text-teal-400" />
                Resident Phone Preview
              </span>
              <span className="text-[10px] font-normal text-slate-500 dark:text-slate-300">Live Simulation</span>
            </div>

            {/* Smartphone Graphic Mockup */}
            <div className="mx-auto max-w-[280px] bg-slate-900 rounded-[28px] p-3 shadow-md border-4 border-slate-800">
              {/* Screen Top Speaker & Camera */}
              <div className="w-16 h-3 bg-slate-800 rounded-full mx-auto mb-2 flex items-center justify-center">
                <div className="w-2 h-2 rounded-full bg-slate-950" />
              </div>

              {/* Screen Content */}
              <div className="bg-[#EFEAE2] rounded-2xl p-3 min-h-[220px] flex flex-col justify-between text-slate-900 text-xs">
                {/* Header */}
                <div className="bg-white/80 backdrop-blur-xs rounded-lg p-2 flex items-center gap-2 shadow-2xs border border-black/5">
                  <div className="w-7 h-7 rounded-full bg-[#0B7065] text-white flex items-center justify-center font-bold text-[10px]">
                    V
                  </div>
                  <div className="leading-tight">
                    <p className="font-bold text-[11px] text-slate-900">VAXCARE-BRGY</p>
                    <p className="text-[9px] text-slate-600">Official Health Center SMS</p>
                  </div>
                </div>

                {/* SMS Bubble */}
                <div className="my-auto py-2">
                  <div className="bg-white rounded-xl p-3 shadow-xs border border-black/5 max-w-[90%] space-y-1">
                    <p className="text-[11px] text-slate-800 leading-relaxed break-words">
                      {messageText.trim() ? (
                        messageText
                      ) : (
                        <span className="italic text-slate-500">
                          Type a message or select a template on the left to preview how it looks on the resident's phone...
                        </span>
                      )}
                    </p>
                    <div className="flex justify-end items-center gap-1 text-[9px] text-slate-500 pt-1">
                      <span>{new Date().toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit" })}</span>
                      <CheckCircle2 size={10} className="text-[#0B7065]" />
                    </div>
                  </div>
                </div>

                {/* Screen Bottom Bar */}
                <div className="text-center text-[9px] text-slate-600 pt-1">
                  Recipient: {phoneNumber || "09XXXXXXXXX"}
                </div>
              </div>
            </div>
          </div>

          {/* ── Sent Messages Log / Outbox ── */}
          <div className="bg-white dark:bg-[#0C1D2B] border border-slate-200 dark:border-[#193347] rounded-xl p-5 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider flex items-center gap-1.5">
                <Clock size={14} className="text-[#0B7065] dark:text-teal-400" />
                SMS Outbox ({sentLog.length})
              </h3>
              <button
                type="button"
                onClick={loadSmsData}
                disabled={outboxLoading}
                className="text-[11px] font-semibold text-[#0B7065] dark:text-teal-400 hover:underline flex items-center gap-1 disabled:opacity-50"
              >
                <RefreshCw size={11} className={outboxLoading ? "animate-spin" : ""} />
                Refresh
              </button>
            </div>

            {/* Filter and Search */}
            <div className="flex gap-2 text-xs">
              <div className="relative flex-1">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Search recipient or text..."
                  className="w-full bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-lg pl-8 pr-2 py-1.5 text-xs text-slate-800 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[#0B7065]"
                />
              </div>
              <select
                value={filterCategory}
                onChange={e => setFilterCategory(e.target.value)}
                className="bg-slate-50 dark:bg-[#091B27] border border-slate-200 dark:border-[#193347] rounded-lg px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200"
              >
                <option value="all">All</option>
                <option value="reminder">Reminders</option>
                <option value="followup">Follow-ups</option>
                <option value="broadcast">Broadcasts</option>
              </select>
            </div>

            {/* Message Cards List */}
            <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1 divide-y divide-slate-100 dark:divide-[#193347]">
              {outboxLoading ? (
                <p className="text-center py-6 text-xs text-slate-500 dark:text-slate-300 flex items-center justify-center gap-2">
                  <RefreshCw size={13} className="animate-spin" /> Loading SMS outbox…
                </p>
              ) : outboxError ? (
                <p className="text-center py-6 text-xs text-rose-600 dark:text-rose-400">{outboxError}</p>
              ) : filteredLog.length === 0 ? (
                <p className="text-center py-6 text-xs text-slate-500 dark:text-slate-300">
                  {sentLog.length === 0 ? "No SMS messages dispatched yet." : "No sent messages match your filter."}
                </p>
              ) : (
                filteredLog.map(m => (
                  <div key={m.id} className="pt-2 first:pt-0 space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-slate-900 dark:text-white">{m.recipientName || "Direct Contact"}</span>
                      <span className="font-mono text-slate-500 dark:text-slate-300 text-[10px]">{m.sentAt}</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono text-[#0B7065] dark:text-teal-400 text-[10px] font-semibold">{m.recipientPhone}</span>
                      {m.status === "Delivered" ? (
                        <span className="text-[10px] bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 px-1.5 py-0.2 rounded font-medium flex items-center gap-1">
                          <Check size={10} /> Delivered
                        </span>
                      ) : m.status === "Failed" ? (
                        <span className="text-[10px] bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 px-1.5 py-0.2 rounded font-medium flex items-center gap-1">
                          <AlertCircle size={10} /> Failed
                        </span>
                      ) : m.status === "Sent" ? (
                        <span className="text-[10px] bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 px-1.5 py-0.2 rounded font-medium flex items-center gap-1">
                          <Send size={10} /> Sent
                        </span>
                      ) : (
                        <span className="text-[10px] bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 px-1.5 py-0.2 rounded font-medium flex items-center gap-1">
                          <Clock size={10} /> Queued
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-200 line-clamp-2 leading-relaxed bg-slate-50 dark:bg-[#091B27] p-2 rounded border border-slate-100 dark:border-[#193347]">
                      {m.message}
                    </p>
                    {m.status === "Failed" && m.errorMessage && (
                      <p className="text-[10px] text-rose-600 dark:text-rose-400">{m.errorMessage}</p>
                    )}
                    <div className="flex justify-between items-center text-[10px] text-slate-500 dark:text-slate-300 pt-0.5">
                      <span>By: {m.sentBy}</span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(m.message, m.id)}
                        className="text-[#0B7065] dark:text-teal-400 hover:underline flex items-center gap-1"
                      >
                        {copiedId === m.id ? <Check size={11} /> : <Copy size={11} />}
                        {copiedId === m.id ? "Copied" : "Copy text"}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
