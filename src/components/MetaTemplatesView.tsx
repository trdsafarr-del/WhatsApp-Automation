import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cloud,
  FileCheck2,
  RefreshCw,
  Send,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  MetaTemplateApprovalStatus,
  MetaTemplateStatusRecord,
  WhatsAppState,
  WhatsAppTemplateKey,
} from '../lib/types';
import {
  META_TEMPLATE_CATALOG,
  renderMetaTemplatePreview,
  type MetaTemplateDefinition,
} from '../lib/whatsappTemplates';

interface MetaTemplatesViewProps {
  whatsapp: WhatsAppState;
  settings: AppSettings;
  onSyncTemplates: (wabaId?: string) => Promise<{
    ok: boolean;
    error?: string;
    message?: string;
  }>;
  onSubmitTemplate: (params: {
    templateKey?: WhatsAppTemplateKey;
    submitAll?: boolean;
    language?: string;
    wabaId?: string;
  }) => Promise<{
    ok: boolean;
    error?: string;
    message?: string;
  }>;
  onToggleSetting: (patch: Partial<AppSettings>) => Promise<boolean>;
  onOpenApiLogin?: () => void;
  isBusy: boolean;
}

function getStatusBadgeMeta(status: MetaTemplateApprovalStatus) {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'Approved by Meta',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
        icon: CheckCircle2,
      };
    case 'PENDING':
      return {
        label: 'Pending Meta Review',
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
        icon: Clock,
      };
    case 'REJECTED':
      return {
        label: 'Rejected by Meta',
        className: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
        icon: XCircle,
      };
    case 'PAUSED':
    case 'DISABLED':
      return {
        label: status,
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
        icon: AlertTriangle,
      };
    default:
      return {
        label: 'Not Submitted Yet',
        className: 'border-slate-700 bg-slate-800/80 text-slate-300',
        icon: Clock,
      };
  }
}

export function MetaTemplatesView({
  whatsapp,
  settings,
  onSyncTemplates,
  onSubmitTemplate,
  onToggleSetting,
  onOpenApiLogin,
  isBusy,
}: MetaTemplatesViewProps) {
  const [wabaId, setWabaId] = useState(
    whatsapp.cloudWabaId || settings.whatsappCloudWabaId || ''
  );
  const [language, setLanguage] = useState(
    whatsapp.cloudTemplateLanguage || settings.whatsappCloudTemplateLanguage || 'en'
  );
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const incomingWaba = whatsapp.cloudWabaId || settings.whatsappCloudWabaId || '';
    if (incomingWaba && !wabaId) {
      setWabaId(incomingWaba);
    }
  }, [whatsapp.cloudWabaId, settings.whatsappCloudWabaId]);

  const statuses: Partial<Record<WhatsAppTemplateKey, MetaTemplateStatusRecord>> =
    whatsapp.cloudTemplateStatuses || settings.whatsappCloudTemplateStatuses || {};

  const approvedCount = META_TEMPLATE_CATALOG.filter(
    (t) => statuses[t.key]?.status === 'APPROVED'
  ).length;
  const pendingCount = META_TEMPLATE_CATALOG.filter(
    (t) => statuses[t.key]?.status === 'PENDING'
  ).length;
  const unsubmittedCount = META_TEMPLATE_CATALOG.length - approvedCount - pendingCount;
  const isCloudConnected = Boolean(whatsapp.cloudApiConfigured);

  const isToggleEnabled = (def: MetaTemplateDefinition): boolean => {
    const key = def.settingsToggleKey;
    const val = settings[key];
    return val !== false;
  };

  const handleToggle = async (def: MetaTemplateDefinition) => {
    const key = def.settingsToggleKey;
    const nextVal = !isToggleEnabled(def);
    setTogglingKey(def.key);
    try {
      await onToggleSetting({ [key]: nextVal });
    } finally {
      setTogglingKey(null);
    }
  };

  const handleSync = async () => {
    setNotice(null);
    setSubmittingKey('__sync__');
    try {
      const res = await onSyncTemplates(wabaId.trim());
      setNotice({
        ok: res.ok,
        text: res.ok
          ? res.message || 'Synced live template approval statuses from Meta!'
          : res.error || 'Could not sync template statuses from Meta.',
      });
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleSubmitOne = async (templateKey: WhatsAppTemplateKey) => {
    setNotice(null);
    setSubmittingKey(templateKey);
    try {
      const res = await onSubmitTemplate({
        templateKey,
        language,
        wabaId: wabaId.trim(),
      });
      setNotice({
        ok: res.ok,
        text: res.ok
          ? res.message || 'Submitted template to Meta for approval!'
          : res.error || 'Could not submit template to Meta.',
      });
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleSubmitAll = async () => {
    setNotice(null);
    setSubmittingKey('__all__');
    try {
      const res = await onSubmitTemplate({
        submitAll: true,
        language,
        wabaId: wabaId.trim(),
      });
      setNotice({
        ok: res.ok,
        text: res.ok
          ? res.message || 'Submitted all lifecycle templates to Meta for approval!'
          : res.error || 'Could not submit templates to Meta.',
      });
    } finally {
      setSubmittingKey(null);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header & 1-Click Bulk Approval Controls */}
      <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileCheck2 className="h-5 w-5 text-emerald-400" aria-hidden="true" />
              <h2 className="text-base font-semibold text-white">
                Meta WhatsApp Templates (1-Click Approval for New Customers)
              </h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400 sm:text-sm">
              Meta requires approved <strong className="text-slate-200">Utility Templates</strong> to message brand-new customers and send order updates after 24 hours. Click once below to submit all 6 pre-built templates — Order Confirmation Poll (with Confirm/Cancel buttons), Order Confirmed, Order Cancelled, Shipped &amp; Tracking, Out for Delivery, and Delivered — directly to Meta.
            </p>
          </div>

          <div className="grid shrink-0 grid-cols-3 gap-2 text-center">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
              <p className="font-mono text-lg font-bold text-emerald-300 tabular-nums">
                {approvedCount}/6
              </p>
              <p className="text-[10px] font-medium uppercase tracking-wider text-emerald-200/80">
                Approved
              </p>
            </div>
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
              <p className="font-mono text-lg font-bold text-amber-200 tabular-nums">
                {pendingCount}
              </p>
              <p className="text-[10px] font-medium uppercase tracking-wider text-amber-200/80">
                Pending
              </p>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2">
              <p className="font-mono text-lg font-bold text-slate-200 tabular-nums">
                {unsubmittedCount}
              </p>
              <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                To Submit
              </p>
            </div>
          </div>
        </div>

        {!isCloudConnected && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-200">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
              <p>
                Connect your <strong className="text-white">WhatsApp Cloud API</strong> (Phone Number ID + Permanent Access Token) first so templates can be submitted directly to your Meta Business Account.
              </p>
            </div>
            {onOpenApiLogin && (
              <button
                type="button"
                onClick={onOpenApiLogin}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500/30"
              >
                <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                Open API Login
              </button>
            )}
          </div>
        )}

        {/* WABA ID + Language + Bulk Actions Bar */}
        <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 md:grid-cols-12 md:items-end">
          <label className="block text-xs text-slate-300 md:col-span-4">
            WhatsApp Business Account ID (WABA ID)
            <input
              type="text"
              inputMode="numeric"
              value={wabaId}
              onChange={(e) => setWabaId(e.target.value.replace(/\D/g, ''))}
              placeholder="e.g. 2911323185916549"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </label>
          <label className="block text-xs text-slate-300 md:col-span-2">
            Language
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="en">English (en)</option>
              <option value="en_US">English US (en_US)</option>
              <option value="hi">Hindi (hi)</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-2 md:col-span-6 md:justify-end">
            <button
              type="button"
              disabled={isBusy || submittingKey !== null || !isCloudConnected || !wabaId.trim()}
              onClick={() => void handleSubmitAll()}
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 md:flex-initial"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {submittingKey === '__all__'
                ? 'Submitting to Meta...'
                : 'Submit All 6 Templates to Meta'}
            </button>
            <button
              type="button"
              disabled={isBusy || submittingKey !== null || !isCloudConnected || !wabaId.trim()}
              onClick={() => void handleSync()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${submittingKey === '__sync__' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Refresh Status
            </button>
          </div>
        </div>

        {notice && (
          <div
            className={`mt-4 flex items-start gap-2.5 rounded-lg border p-3 text-xs ${
              notice.ok
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {notice.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
            )}
            <span>{notice.text}</span>
          </div>
        )}
      </div>

      {/* 6 Pre-Built Lifecycle Template Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {META_TEMPLATE_CATALOG.map((def) => {
          const rec = statuses[def.key];
          const status: MetaTemplateApprovalStatus = rec?.status || 'NOT_SUBMITTED';
          const badge = getStatusBadgeMeta(status);
          const StatusIcon = badge.icon;
          const enabled = isToggleEnabled(def);
          const previewText = renderMetaTemplatePreview(def, settings.shopName);
          const confirmBtn = settings.confirmOptionLabel?.trim() || 'Confirm Order';
          const cancelBtn = settings.cancelOptionLabel?.trim() || 'Cancel Order';
          const isCardSubmitting = submittingKey === def.key || submittingKey === '__all__';

          return (
            <div
              key={def.key}
              className="flex flex-col justify-between rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-5"
            >
              <div>
                {/* Card Header */}
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-800/80 pb-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                        {def.stageBadge}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {def.metaName}
                      </span>
                    </div>
                    <h3 className="mt-1 text-sm font-semibold text-white">{def.title}</h3>
                  </div>

                  <span
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold ${badge.className}`}
                  >
                    <StatusIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    {badge.label}
                  </span>
                </div>

                <p className="mt-3 text-xs leading-relaxed text-slate-400">
                  {def.description}
                </p>

                {/* Live WhatsApp Message Preview Bubble */}
                <div className="mt-3.5 rounded-xl border border-emerald-500/20 bg-[#0b1f1a]/80 p-3.5">
                  <div className="flex items-center justify-between text-[10px] text-emerald-300/80">
                    <span className="font-semibold uppercase tracking-wider">
                      WhatsApp Customer Preview · Utility
                    </span>
                    <span className="font-mono">New Customer Safe</span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-100 whitespace-pre-line">
                    {previewText}
                  </p>
                  {def.buttons && def.buttons.length > 0 && (
                    <div className="mt-3 grid grid-cols-2 gap-2 border-t border-emerald-500/20 pt-2.5">
                      <div className="rounded-lg border border-emerald-400/35 bg-emerald-500/15 py-1.5 text-center text-xs font-semibold text-emerald-200">
                        {confirmBtn}
                      </div>
                      <div className="rounded-lg border border-slate-700 bg-slate-900/70 py-1.5 text-center text-xs font-semibold text-slate-200">
                        {cancelBtn}
                      </div>
                    </div>
                  )}
                </div>

                {/* Variable Mapping Summary */}
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {def.variableLabels.map((label, idx) => (
                    <span
                      key={label}
                      className="rounded border border-slate-800 bg-slate-950/70 px-2 py-0.5 font-mono text-[10px] text-slate-400"
                    >
                      {`{{${idx + 1}}}`} {label}
                    </span>
                  ))}
                </div>

                {rec?.rejectedReason && (
                  <div className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
                    <strong className="text-rose-100">Meta Rejection Note:</strong> {rec.rejectedReason}
                  </div>
                )}
              </div>

              {/* Card Footer: Auto-Send Switch + 1-Click Meta Submit Button */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3.5">
                <button
                  type="button"
                  disabled={togglingKey === def.key}
                  onClick={() => void handleToggle(def)}
                  className="inline-flex items-center gap-2 text-xs font-medium text-slate-300 hover:text-white"
                >
                  <span
                    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                      enabled ? 'bg-emerald-600' : 'bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        enabled ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </span>
                  <span>{enabled ? 'Auto-Notify ON' : 'Auto-Notify OFF'}</span>
                </button>

                {status === 'APPROVED' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Active for New Customers
                  </span>
                ) : status === 'PENDING' ? (
                  <button
                    type="button"
                    disabled={isBusy || submittingKey !== null || !isCloudConnected || !wabaId.trim()}
                    onClick={() => void handleSync()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Check Approval Status
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isBusy || submittingKey !== null || !isCloudConnected || !wabaId.trim()}
                    onClick={() => void handleSubmitOne(def.key)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {isCardSubmitting ? 'Submitting...' : 'Submit to Meta for Approval'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
