import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  FileCheck2,
  KeyRound,
  Power,
  QrCode,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Webhook,
} from 'lucide-react';
import { getWhatsAppDisplayState } from '../lib/orderRules';
import type {
  AppSettings,
  WhatsAppEngineMode,
  WhatsAppState,
  WhatsAppTemplateKey,
} from '../lib/types';
import { META_TEMPLATE_CATALOG } from '../lib/whatsappTemplates';
import { MetaTemplatesView } from './MetaTemplatesView';

export interface WhatsAppCloudConnectPayload {
  phoneNumberId: string;
  wabaId?: string;
  accessToken: string;
  verifyToken: string;
  appSecret?: string;
  apiVersion?: string;
  templateName?: string;
  templateLanguage?: string;
}

interface WhatsAppQrViewProps {
  whatsapp: WhatsAppState;
  settings: AppSettings;
  onConnect: (mode: WhatsAppEngineMode, fresh?: boolean) => Promise<void>;
  onRequestPairingCode: (phoneNumber: string) => Promise<void>;
  onRestart: () => Promise<void>;
  onPause: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onConnectCloudApi: (
    payload: WhatsAppCloudConnectPayload
  ) => Promise<{ ok: boolean; error?: string; message?: string }>;
  onTestCloudApi: (
    testPhone?: string
  ) => Promise<{ ok: boolean; error?: string; message?: string }>;
  onCheckWebhookStatus?: () => Promise<{
    ok: boolean;
    webhookVerifiedAt: string | null;
    webhookVerifiedUrl: string | null;
    webhookLastEventAt: string | null;
    webhookLastEventUrl: string | null;
    webhookLastEventType: string | null;
    metaAppSubscribed: boolean | null;
    metaConfiguredWebhookUrl?: string | null;
    metaCheckNote?: string | null;
    error?: string;
  }>;
  onResetWebhookStatus?: () => Promise<void>;
  onDisconnectCloudApi: (clearCredentials?: boolean) => Promise<void>;
  onSyncMetaTemplates: (wabaId?: string) => Promise<{
    ok: boolean;
    error?: string;
    message?: string;
  }>;
  onSubmitMetaTemplate: (params: {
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
  isBusy: boolean;
}

type LinkMethodTab = 'qr' | 'phone';
type EnginePanelTab = 'baileys_qr' | 'cloud_api' | 'templates';

export function WhatsAppQrView({
  whatsapp,
  settings,
  onConnect,
  onRequestPairingCode,
  onRestart,
  onPause,
  onDisconnect,
  onConnectCloudApi,
  onTestCloudApi,
  onCheckWebhookStatus,
  onResetWebhookStatus,
  onDisconnectCloudApi,
  onSyncMetaTemplates,
  onSubmitMetaTemplate,
  onToggleSetting,
  isBusy,
}: WhatsAppQrViewProps) {
  const isCloudModeLive = whatsapp.mode === 'cloud_api' && whatsapp.status === 'connected';
  const [engineTab, setEngineTab] = useState<EnginePanelTab>(
    whatsapp.mode === 'cloud_api' || whatsapp.cloudApiConfigured ? 'cloud_api' : 'baileys_qr'
  );
  const userPickedTabRef = React.useRef(false);
  const selectEngineTab = (next: EnginePanelTab) => {
    userPickedTabRef.current = true;
    setEngineTab(next);
  };
  useEffect(() => {
    if (!userPickedTabRef.current && (isCloudModeLive || whatsapp.cloudApiConfigured)) {
      setEngineTab('cloud_api');
    }
  }, [isCloudModeLive, whatsapp.cloudApiConfigured]);

  const approvedTemplatesCount = META_TEMPLATE_CATALOG.filter(
    (t) =>
      (whatsapp.cloudTemplateStatuses?.[t.key]?.status ||
        settings.whatsappCloudTemplateStatuses?.[t.key]?.status) === 'APPROVED'
  ).length;
  const [linkMethod, setLinkMethod] = useState<LinkMethodTab>('qr');
  const [pairingPhone, setPairingPhone] = useState('');

  // Official WhatsApp Cloud API Login state
  const [phoneNumberId, setPhoneNumberId] = useState(whatsapp.cloudPhoneNumberId || '');
  const [wabaId, setWabaId] = useState(whatsapp.cloudWabaId || '');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState(
    whatsapp.cloudVerifyToken && whatsapp.cloudVerifyToken !== 'orderpulse_wa_verify'
      ? whatsapp.cloudVerifyToken
      : 'prestair_verify_2026'
  );
  const [appSecret, setAppSecret] = useState('');
  const [apiVersion, setApiVersion] = useState(whatsapp.cloudApiVersion || 'v21.0');
  const [templateName, setTemplateName] = useState(whatsapp.cloudTemplateName || '');
  const [templateLanguage, setTemplateLanguage] = useState(
    whatsapp.cloudTemplateLanguage || 'en'
  );
  const [showToken, setShowToken] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [editingCloudCreds, setEditingCloudCreds] = useState(false);
  const [cloudNotice, setCloudNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [copiedField, setCopiedField] = useState<'url' | 'token' | null>(null);
  const [webhookCheckFeedback, setWebhookCheckFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [metaAppSubscribed, setMetaAppSubscribed] = useState<boolean | null>(null);
  const [metaConfiguredWebhookUrl, setMetaConfiguredWebhookUrl] = useState<string | null>(null);

  useEffect(() => {
    if (whatsapp.cloudPhoneNumberId && !phoneNumberId) {
      setPhoneNumberId(whatsapp.cloudPhoneNumberId);
    }
    if (whatsapp.cloudWabaId && !wabaId) {
      setWabaId(whatsapp.cloudWabaId);
    }
    if (
      whatsapp.cloudVerifyToken &&
      whatsapp.cloudVerifyToken !== 'orderpulse_wa_verify' &&
      (verifyToken === 'prestair_verify_2026' || verifyToken === 'orderpulse_wa_verify')
    ) {
      setVerifyToken(whatsapp.cloudVerifyToken);
    }
    if (whatsapp.cloudApiVersion) {
      setApiVersion(whatsapp.cloudApiVersion);
    }
    if (whatsapp.cloudTemplateName !== undefined && whatsapp.cloudTemplateName !== null && !templateName) {
      setTemplateName(whatsapp.cloudTemplateName);
    }
    if (whatsapp.cloudTemplateLanguage) {
      setTemplateLanguage(whatsapp.cloudTemplateLanguage);
    }
  }, [
    whatsapp.cloudPhoneNumberId,
    whatsapp.cloudWabaId,
    whatsapp.cloudVerifyToken,
    whatsapp.cloudApiVersion,
    whatsapp.cloudTemplateName,
    whatsapp.cloudTemplateLanguage,
  ]);

  const display = getWhatsAppDisplayState(whatsapp);
  const isQrReady =
    whatsapp.mode !== 'cloud_api' &&
    whatsapp.status === 'qr_ready' &&
    Boolean(whatsapp.qrDataUrl);
  const isConnecting = whatsapp.mode !== 'cloud_api' && whatsapp.status === 'connecting';

  const formattedPairingCode = whatsapp.pairingCode
    ? whatsapp.pairingCode.length === 8
      ? `${whatsapp.pairingCode.slice(0, 4)}-${whatsapp.pairingCode.slice(4)}`
      : whatsapp.pairingCode
    : null;

  const showLinkedCard =
    !isCloudModeLive &&
    (display.isLinked || display.statusLabel === 'Session Paused') &&
    !isQrReady &&
    !isConnecting &&
    !formattedPairingCode;
  const canPauseOnThisHost =
    !isCloudModeLive && display.isLocalConnected && whatsapp.hostKind === 'dev_preview';

  const webhookCallbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/webhooks/whatsapp/cloud`
      : '/api/webhooks/whatsapp/cloud';

  const handleCopyValue = async (field: 'url' | 'token', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCloudLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCloudNotice(null);
    const res = await onConnectCloudApi({
      phoneNumberId: phoneNumberId.trim(),
      wabaId: wabaId.trim(),
      accessToken: accessToken.trim(),
      verifyToken: verifyToken.trim() || 'prestair_verify_2026',
      appSecret: appSecret.trim(),
      apiVersion: apiVersion.trim() || 'v21.0',
      templateName: templateName.trim(),
      templateLanguage: templateLanguage.trim() || 'en',
    });
    if (res.ok) {
      setAccessToken('');
      setAppSecret('');
      setEditingCloudCreds(false);
      setCloudNotice({ ok: true, text: res.message || 'Connected to Official WhatsApp Cloud API!' });
    } else {
      setCloudNotice({ ok: false, text: res.error || 'WhatsApp Cloud API login failed.' });
    }
  };

  const handleCloudTest = async (sendMessage: boolean) => {
    setCloudNotice(null);
    const res = await onTestCloudApi(sendMessage ? testPhone.trim() : '');
    setCloudNotice({
      ok: res.ok,
      text: res.ok
        ? res.message || 'WhatsApp Cloud API verified!'
        : res.error || 'WhatsApp Cloud API test failed.',
    });
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Engine Header + Mode Switcher */}
      <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h2 className="text-base font-semibold text-white">
              WhatsApp Login &amp; Connection Mode
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400 sm:text-sm">
              Connect using either <strong className="text-slate-200">Official Meta WhatsApp Cloud API</strong> (24/7 serverless HTTPS, works on Vercel &amp; Railway with zero QR scans) or <strong className="text-slate-200">WhatsApp Web QR / 8-Digit Phone Code</strong>.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="WhatsApp Connection Engine"
            className="grid shrink-0 grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={engineTab === 'baileys_qr'}
              onClick={() => selectEngineTab('baileys_qr')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                engineTab === 'baileys_qr'
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <QrCode className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              Web QR
              {!isCloudModeLive && display.isLinked && (
                <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={engineTab === 'cloud_api'}
              onClick={() => selectEngineTab('cloud_api')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                engineTab === 'cloud_api'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
              API Login
              {isCloudModeLive && (
                <span className="h-2 w-2 rounded-full bg-emerald-200" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={engineTab === 'templates'}
              onClick={() => selectEngineTab('templates')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                engineTab === 'templates'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              Meta Templates ({approvedTemplatesCount}/6)
            </button>
          </div>
        </div>

        {engineTab === 'baileys_qr' && isCloudModeLive && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
            <div className="flex items-start gap-2.5">
              <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              <div>
                <p className="font-semibold text-white">
                  Official WhatsApp Cloud API is currently active ({whatsapp.cloudDisplayPhone || whatsapp.phoneNumber})
                </p>
                <p className="mt-0.5 text-emerald-200/90">
                  Order confirmations and tracking messages are sending via Meta Cloud API. Switch to the API Login or Meta Templates tab above to manage them.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => selectEngineTab('cloud_api')}
              className="rounded-lg border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500/30"
            >
              Manage API Login
            </button>
          </div>
        )}

        {engineTab === 'baileys_qr' && !isCloudModeLive && whatsapp.isServerless && (
          <div
            className={`mt-4 flex items-start gap-2.5 rounded-lg border p-3.5 text-xs ${
              display.isRemoteLinked
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
            }`}
          >
            {display.isRemoteLinked ? (
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
                aria-hidden="true"
              />
            ) : (
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-300"
                aria-hidden="true"
              />
            )}
            <div>
              <p className="font-semibold text-white">
                {display.isRemoteLinked
                  ? `Cloud-Synced Host Session Linked (${whatsapp.phoneNumber})`
                  : 'Serverless Environment Detected (Vercel)'}
              </p>
              <p className="mt-0.5 leading-relaxed">
                {display.isRemoteLinked
                  ? 'Your WhatsApp login session is synced live from Railway via Firebase RTDB — no QR re-scan or socket action is needed on Vercel. Or switch to WhatsApp API Login above to run directly on Vercel 24/7.'
                  : <>Vercel serverless runs in read-only mode for QR sockets. Switch to <strong className="text-white">WhatsApp API Login</strong> above to send directly from Vercel, or link QR on your persistent Railway / Node host.</>}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* TAB 0: META TEMPLATES 1-CLICK APPROVAL */}
      {engineTab === 'templates' ? (
        <MetaTemplatesView
          whatsapp={whatsapp}
          settings={settings}
          onSyncTemplates={onSyncMetaTemplates}
          onSubmitTemplate={onSubmitMetaTemplate}
          onToggleSetting={onToggleSetting}
          onOpenApiLogin={() => selectEngineTab('cloud_api')}
          isBusy={isBusy}
        />
      ) : engineTab === 'cloud_api' ? (
        <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12">
          {/* Left: API Credentials Login / Active Connected Card */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-6 lg:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2.5">
                <Cloud className="h-5 w-5 text-emerald-400" aria-hidden="true" />
                <h3 className="text-base font-semibold text-white">
                  Official WhatsApp Cloud API Login
                </h3>
              </div>
              <span
                data-testid="whatsapp-cloud-status"
                className={`text-xs font-semibold ${
                  isCloudModeLive ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {isCloudModeLive ? 'Connected · Live API' : 'Not Connected'}
              </span>
            </div>

            {cloudNotice && (
              <div
                className={`mt-4 flex items-start gap-2.5 rounded-lg border p-3 text-xs ${
                  cloudNotice.ok
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                }`}
              >
                {cloudNotice.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
                )}
                <span>{cloudNotice.text}</span>
              </div>
            )}

            {isCloudModeLive && !editingCloudCreds ? (
              <div className="mt-5 space-y-5" data-testid="whatsapp-cloud-connected-card">
                <div className="flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white">
                      {whatsapp.cloudVerifiedName || whatsapp.pushName || 'WhatsApp Business Cloud API'}
                    </p>
                    <p className="mt-0.5 font-mono text-sm tabular-nums text-emerald-200">
                      {whatsapp.cloudDisplayPhone || whatsapp.phoneNumber}
                    </p>
                    <p className="mt-1 text-xs text-emerald-200/85">
                      Authenticated with Meta Graph API ({whatsapp.cloudApiVersion || 'v21.0'}). Active 24/7 on Vercel, Railway, and Cloud Run with zero QR disconnects.
                    </p>
                  </div>
                </div>

                <dl className="divide-y divide-slate-800 text-xs sm:text-sm">
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-slate-400">Phone Number ID</dt>
                    <dd className="text-right font-mono text-xs text-slate-200">
                      {whatsapp.cloudPhoneNumberId || '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-slate-400">Business Account (WABA ID)</dt>
                    <dd className="text-right font-mono text-xs text-slate-200">
                      {whatsapp.cloudWabaId || 'Optional (Not set)'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-slate-400">Quality Rating</dt>
                    <dd className="text-right font-mono text-xs font-semibold text-emerald-400">
                      {whatsapp.cloudQualityRating || 'CONNECTED'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-slate-400">Order Dispatch Format</dt>
                    <dd className="text-right text-xs text-slate-200">
                      {whatsapp.cloudTemplateName
                        ? `Template: ${whatsapp.cloudTemplateName} (${whatsapp.cloudTemplateLanguage || 'en'})`
                        : 'Interactive Confirm / Cancel Buttons'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-slate-400">Webhook Signature (HMAC)</dt>
                    <dd className="text-right text-xs text-slate-200">
                      {whatsapp.cloudHasAppSecret ? (
                        <span className="font-medium text-emerald-400">Verified with App Secret</span>
                      ) : (
                        <span className="text-slate-400">Verify Token Only</span>
                      )}
                    </dd>
                  </div>
                </dl>

                {/* Live Send Test Message */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                  <label
                    htmlFor="wa-cloud-test-phone"
                    className="block text-xs font-semibold text-slate-200"
                  >
                    Send Live Test WhatsApp Message
                  </label>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Verify outbound delivery with your number (include country code, e.g. <span className="font-mono text-slate-200">919876543210</span>).
                  </p>
                  <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                    <input
                      id="wa-cloud-test-phone"
                      type="tel"
                      value={testPhone}
                      onChange={(e) => setTestPhone(e.target.value)}
                      placeholder="919876543210"
                      className="min-h-[40px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none sm:min-h-0"
                    />
                    <button
                      type="button"
                      disabled={isBusy || !testPhone.trim()}
                      onClick={() => void handleCloudTest(true)}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap sm:min-h-0"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      Send Test
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleCloudTest(false)}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap sm:min-h-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Check Token
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 pt-1 sm:flex-row sm:flex-wrap sm:items-center">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => selectEngineTab('templates')}
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 sm:min-h-0"
                  >
                    <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Approve Meta Templates ({approvedTemplatesCount}/6)
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setEditingCloudCreds(true)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 sm:min-h-0"
                  >
                    <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Edit API Credentials
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={async () => {
                      await onDisconnectCloudApi(false);
                      selectEngineTab('baileys_qr');
                    }}
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/15 px-4 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/25 sm:min-h-0"
                  >
                    <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                    Switch to QR Mode
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onDisconnectCloudApi(true)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-4 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 sm:min-h-0"
                  >
                    <Power className="h-3.5 w-3.5" aria-hidden="true" />
                    Logout &amp; Clear Token
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCloudLoginSubmit} className="mt-5 space-y-4">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <label className="block text-xs text-slate-300">
                    Phone Number ID <span className="text-rose-400">*</span>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      value={phoneNumberId}
                      onChange={(e) => setPhoneNumberId(e.target.value.replace(/\D/g, ''))}
                      placeholder="e.g. 109876543210987"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    WhatsApp Business Account ID (WABA ID)
                    <input
                      type="text"
                      inputMode="numeric"
                      value={wabaId}
                      onChange={(e) => setWabaId(e.target.value.replace(/\D/g, ''))}
                      placeholder="Optional numeric WABA ID"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </label>
                </div>

                <label className="block text-xs text-slate-300">
                  Permanent Access Token <span className="text-rose-400">*</span>
                  <div className="relative mt-1">
                    <input
                      type={showToken ? 'text' : 'password'}
                      required={!whatsapp.cloudApiConfigured}
                      autoComplete="off"
                      value={accessToken}
                      onChange={(e) => setAccessToken(e.target.value)}
                      placeholder={
                        whatsapp.cloudApiConfigured
                          ? 'Saved on server — leave blank to keep existing token'
                          : 'Paste Meta System User Permanent Token (EAAG...)'
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950/90 py-2 pr-10 pl-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label={showToken ? 'Hide access token' : 'Show access token'}
                      onClick={() => setShowToken((prev) => !prev)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </label>

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <label className="block text-xs text-slate-300">
                    Webhook Verify Token
                    <input
                      type="text"
                      value={verifyToken}
                      onChange={(e) => setVerifyToken(e.target.value)}
                      placeholder="prestair_verify_2026"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    Meta App Secret (Optional HMAC Security)
                    <div className="relative mt-1">
                      <input
                        type={showSecret ? 'text' : 'password'}
                        autoComplete="off"
                        value={appSecret}
                        onChange={(e) => setAppSecret(e.target.value)}
                        placeholder={
                          whatsapp.cloudHasAppSecret
                            ? 'Saved on server — leave blank to keep'
                            : 'Optional Meta App Secret'
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-950/90 py-2 pr-9 pl-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showSecret ? 'Hide app secret' : 'Show app secret'}
                        onClick={() => setShowSecret((prev) => !prev)}
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-400 hover:text-white"
                      >
                        {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </label>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-3">
                  <label className="block text-xs text-slate-300">
                    Graph API Version
                    <select
                      value={apiVersion}
                      onChange={(e) => setApiVersion(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
                    >
                      <option value="v22.0">v22.0</option>
                      <option value="v21.0">v21.0 (Recommended)</option>
                      <option value="v20.0">v20.0</option>
                      <option value="v19.0">v19.0</option>
                    </select>
                  </label>
                  <label className="block text-xs text-slate-300">
                    Template Name (Optional)
                    <input
                      type="text"
                      value={templateName}
                      onChange={(e) => setTemplateName(e.target.value)}
                      placeholder="Leave blank for buttons"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    Template Language
                    <input
                      type="text"
                      value={templateLanguage}
                      onChange={(e) => setTemplateLanguage(e.target.value)}
                      placeholder="en"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-2">
                  <button
                    type="submit"
                    disabled={isBusy || !phoneNumberId.trim() || (!accessToken.trim() && !whatsapp.cloudApiConfigured)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
                  >
                    <Cloud className="h-4 w-4" aria-hidden="true" />
                    {isBusy ? 'Verifying with Meta...' : 'Verify & Login with WhatsApp API'}
                  </button>
                  {editingCloudCreds && isCloudModeLive && (
                    <button
                      type="button"
                      onClick={() => setEditingCloudCreds(false)}
                      className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700 sm:min-h-0"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>

          {/* Right: Meta Webhook Configuration & Real Two-Side Status */}
          {(() => {
            const extractHost = (urlStr?: string | null): string => {
              if (!urlStr) return '';
              try {
                return new URL(urlStr).host.toLowerCase();
              } catch {
                return urlStr.toLowerCase();
              }
            };
            const formatWebhookTime = (iso?: string | null): string => {
              if (!iso) return '';
              const d = new Date(iso);
              if (Number.isNaN(d.getTime())) return '';
              return d.toLocaleString([], {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });
            };

            const currentHost =
              typeof window !== 'undefined' ? window.location.host.toLowerCase() : '';
            const verifiedAt =
              whatsapp.cloudWebhookVerifiedAt || settings.whatsappCloudWebhookVerifiedAt || null;
            const verifiedUrl =
              whatsapp.cloudWebhookVerifiedUrl || settings.whatsappCloudWebhookVerifiedUrl || null;
            const lastEventAt =
              whatsapp.cloudWebhookLastEventAt || settings.whatsappCloudWebhookLastEventAt || null;
            const lastEventUrl =
              whatsapp.cloudWebhookLastEventUrl || settings.whatsappCloudWebhookLastEventUrl || null;
            const lastEventType =
              whatsapp.cloudWebhookLastEventType ||
              settings.whatsappCloudWebhookLastEventType ||
              null;

            const verifiedHost = extractHost(verifiedUrl);
            const lastEventHost = extractHost(lastEventUrl);
            const activeWebhookHost = lastEventHost || verifiedHost || null;
            const activeWebhookUrl = lastEventUrl || verifiedUrl || null;
            const hasVerifiedAnywhere = Boolean(verifiedAt && verifiedHost);
            const hasLiveEventAnywhere = Boolean(lastEventAt && lastEventHost);
            const isVerifiedOnCurrentHost = Boolean(
              verifiedAt && verifiedHost && currentHost && verifiedHost === currentHost
            );
            const isEventOnCurrentHost = Boolean(
              lastEventAt && lastEventHost && currentHost && lastEventHost === currentHost
            );
            const metaConfiguredHost = extractHost(metaConfiguredWebhookUrl);
            const isMetaHubForwarding = Boolean(
              metaConfiguredWebhookUrl &&
                metaConfiguredHost &&
                activeWebhookHost &&
                metaConfiguredHost !== activeWebhookHost &&
                (hasLiveEventAnywhere || hasVerifiedAnywhere)
            );
            const isMetaPointingElsewhereUnverified = Boolean(
              metaConfiguredWebhookUrl &&
                metaConfiguredHost &&
                !hasLiveEventAnywhere &&
                !hasVerifiedAnywhere
            );
            const isWebhookConfiguredBothSides = Boolean(
              isCloudModeLive && (hasLiveEventAnywhere || hasVerifiedAnywhere)
            );

            const handleRealWebhookCheck = async () => {
              if (!onCheckWebhookStatus) return;
              setWebhookCheckFeedback(null);
              const res = await onCheckWebhookStatus();
              if (!res.ok) {
                setWebhookCheckFeedback({
                  ok: false,
                  text: res.error || 'Could not check webhook status from server.',
                });
                return;
              }
              setMetaAppSubscribed(res.metaAppSubscribed);
              setMetaConfiguredWebhookUrl(res.metaConfiguredWebhookUrl || null);
              const resVerifiedHost = extractHost(res.webhookVerifiedUrl);
              const resEventHost = extractHost(res.webhookLastEventUrl);
              const resMetaHost = extractHost(res.metaConfiguredWebhookUrl);
              const resActiveHost = resEventHost || resVerifiedHost || null;
              const resHasLiveEvent = Boolean(res.webhookLastEventAt && resEventHost);
              const resHasVerified = Boolean(res.webhookVerifiedAt && resVerifiedHost);

              if (isCloudModeLive && (resHasLiveEvent || resHasVerified)) {
                const viaHubNote =
                  res.metaConfiguredWebhookUrl &&
                  resMetaHost &&
                  resActiveHost &&
                  resMetaHost !== resActiveHost
                    ? ` (forwarded via ${res.metaConfiguredWebhookUrl})`
                    : '';
                const targetSummary =
                  res.webhookLastEventUrl || res.webhookVerifiedUrl || webhookCallbackUrl;
                const liveDetail = resHasLiveEvent
                  ? ` Last live event (${res.webhookLastEventType || 'webhook'}) received at ${formatWebhookTime(res.webhookLastEventAt)}.`
                  : '';
                setWebhookCheckFeedback({
                  ok: true,
                  text: `Webhook Configured Success! Active on ${targetSummary}${viaHubNote}.${liveDetail}`,
                });
              } else if (res.metaConfiguredWebhookUrl) {
                setWebhookCheckFeedback({
                  ok: false,
                  text: `Meta sends webhooks to ${res.metaConfiguredWebhookUrl}, but no event or verification has reached this app yet. Make sure your forwarder sends to ${webhookCallbackUrl} or verify it directly in Meta.`,
                });
              } else {
                setWebhookCheckFeedback({
                  ok: false,
                  text: `Not connected yet — Meta has not sent a verification request or forwarded event to ${webhookCallbackUrl} yet. Copy the exact URL & Verify Token below into Meta Developers or your Webhook Forwarder.`,
                });
              }
            };

            return (
              <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-6 lg:col-span-6">
                <div className="flex flex-col justify-between gap-3 border-b border-slate-800 pb-4 sm:flex-row sm:items-center">
                  <div className="flex items-center gap-2.5">
                    <Webhook className="h-5 w-5 text-emerald-400" aria-hidden="true" />
                    <h3 className="text-base font-semibold text-white">
                      Meta Webhook &amp; Reply Auto-Tag Setup
                    </h3>
                  </div>
                  {isWebhookConfiguredBothSides ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      Webhook Configured Success
                    </span>
                  ) : isMetaPointingElsewhereUnverified ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                      Waiting for Forwarded Event
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-rose-300">
                      <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      Webhook Not Connected
                    </span>
                  )}
                </div>

                <div className="mt-5 space-y-4 text-xs text-slate-300">
                  {isWebhookConfiguredBothSides ? (
                    <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-3.5 flex items-start gap-3">
                      <CheckCircle2 className="h-5 w-5 text-emerald-400 mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-emerald-200">
                          {isMetaHubForwarding
                            ? 'Webhook Configured Success (Live via Forwarder Hub)'
                            : isEventOnCurrentHost || isVerifiedOnCurrentHost
                              ? 'Webhook Configured Success (Both Sides Verified Live)'
                              : `Webhook Configured Success (Live & Synced via ${activeWebhookHost})`}
                        </p>
                        <p className="mt-0.5 text-[11px] text-emerald-300/85 break-all">
                          {hasLiveEventAnywhere ? (
                            <>
                              Live Meta events ({lastEventType || 'webhook'}) are arriving on{' '}
                              <span className="font-mono text-white">{activeWebhookUrl}</span>
                              {isMetaHubForwarding && metaConfiguredWebhookUrl
                                ? ` via ${metaConfiguredWebhookUrl}`
                                : ''}
                              {lastEventAt ? ` (last event ${formatWebhookTime(lastEventAt)})` : ''}{' '}
                              and syncing across all dashboards in real time.
                            </>
                          ) : (
                            <>
                              Verified on{' '}
                              <span className="font-mono text-white">{verifiedUrl}</span>
                              {verifiedAt ? ` on ${formatWebhookTime(verifiedAt)}` : ''}. Make sure
                              the &quot;messages&quot; field is subscribed in Meta to receive
                              customer Confirm / Cancel taps.
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                  ) : isMetaPointingElsewhereUnverified ? (
                    <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 p-3.5 flex items-start gap-3">
                      <AlertTriangle className="h-5 w-5 text-amber-400 mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-amber-200">
                          Meta Points to {metaConfiguredWebhookUrl} — No Event Reached App Yet
                        </p>
                        <p className="mt-0.5 text-[11px] text-amber-200/85 break-all">
                          Make sure <span className="font-mono text-white">{metaConfiguredWebhookUrl}</span> forwards POST events to{' '}
                          <span className="font-mono text-emerald-300">{webhookCallbackUrl}</span> (or verify this URL directly in Meta Developers).
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-rose-500/35 bg-rose-950/25 p-3.5 flex items-start gap-3">
                      <AlertTriangle className="h-5 w-5 text-rose-400 mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-rose-200">
                          Webhook Not Configured in Meta Yet
                        </p>
                        <p className="mt-0.5 text-[11px] text-rose-200/80">
                          Meta has not contacted this webhook URL yet. Copy the exact Callback URL below (it must include <span className="font-mono text-white">/api/webhooks/whatsapp/cloud</span>) and Verify Token into Meta Developers → WhatsApp → Configuration → Webhook, click <span className="font-semibold text-white">Verify and Save</span>, and subscribe to <span className="font-mono text-emerald-300">messages</span>. Status turns green automatically once Meta verifies.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Honest Two-Side Verification Checklist */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Live Two-Side Connection Check
                      </span>
                      <div className="flex items-center gap-1.5">
                        {onCheckWebhookStatus && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRealWebhookCheck()}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                          >
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                            Check Real Status
                          </button>
                        )}
                        {(verifiedAt || lastEventAt) && onResetWebhookStatus && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setWebhookCheckFeedback(null);
                              setMetaAppSubscribed(null);
                              setMetaConfiguredWebhookUrl(null);
                              await onResetWebhookStatus();
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-400 hover:text-rose-300 disabled:opacity-50"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="divide-y divide-slate-800/80 text-[11px]">
                      <div className="flex items-center justify-between gap-3 py-1.5">
                        <span className="text-slate-300">1. App Side (Cloud API Login)</span>
                        {isCloudModeLive ? (
                          <span className="font-mono font-semibold text-emerald-400">
                            Connected ✓
                          </span>
                        ) : (
                          <span className="font-mono font-semibold text-amber-300">
                            Not Logged In
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-3 py-1.5">
                        <span className="text-slate-300">2. Meta Side (Webhook Endpoint)</span>
                        {isVerifiedOnCurrentHost ? (
                          <span className="font-mono font-semibold text-emerald-400">
                            Verified {formatWebhookTime(verifiedAt)} ✓
                          </span>
                        ) : hasVerifiedAnywhere ? (
                          <span className="font-mono font-semibold text-emerald-400">
                            Active on {verifiedHost} ✓
                          </span>
                        ) : (
                          <span className="font-mono font-semibold text-rose-300">
                            Waiting for Meta
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-3 py-1.5">
                        <span className="text-slate-300">3. Live Meta Events (POST messages)</span>
                        {hasLiveEventAnywhere ? (
                          <span className="font-mono font-semibold text-emerald-400">
                            {isEventOnCurrentHost
                              ? `Received ${formatWebhookTime(lastEventAt)} ✓`
                              : `Live on ${lastEventHost} (${formatWebhookTime(lastEventAt)}) ✓`}
                          </span>
                        ) : (
                          <span className="font-mono text-slate-400">
                            No event received yet
                          </span>
                        )}
                      </div>

                      {metaAppSubscribed !== null && (
                        <div className="flex items-center justify-between gap-3 py-1.5">
                          <span className="text-slate-300">4. Meta WABA App Subscription</span>
                          {metaAppSubscribed ? (
                            <span className="font-mono font-semibold text-emerald-400">
                              Subscribed on Meta ✓
                            </span>
                          ) : (
                            <span className="font-mono font-semibold text-rose-300">
                              Not Subscribed in Meta
                            </span>
                          )}
                        </div>
                      )}

                      {metaConfiguredWebhookUrl && (
                        <div className="flex items-center justify-between gap-3 py-1.5">
                          <span className="text-slate-300 shrink-0">5. Meta Active Callback URL</span>
                          <span
                            className={`font-mono font-semibold truncate ${
                              isMetaPointingElsewhereUnverified ? 'text-amber-300' : 'text-emerald-400'
                            }`}
                            title={metaConfiguredWebhookUrl}
                          >
                            {isMetaHubForwarding
                              ? `${metaConfiguredWebhookUrl} → ${activeWebhookHost} ✓`
                              : metaConfiguredWebhookUrl}
                          </span>
                        </div>
                      )}
                    </div>

                    {webhookCheckFeedback && (
                      <div
                        className={`rounded-lg border px-3 py-2 text-[11px] ${
                          webhookCheckFeedback.ok
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                            : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                        }`}
                      >
                        {webhookCheckFeedback.text}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Webhook Callback URL (Paste Full URL in Meta)
                    </p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <code className="flex-1 overflow-x-auto rounded-md border border-slate-800 bg-black/50 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
                        {webhookCallbackUrl}
                      </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyValue('url', webhookCallbackUrl)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    {copiedField === 'url' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </button>
                </div>

                <p className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Verify Token (META_WEBHOOK_VERIFY)
                </p>
                <div className="mt-1.5 flex items-center gap-2">
                  <code className="flex-1 overflow-x-auto rounded-md border border-slate-800 bg-black/50 px-2.5 py-1.5 font-mono text-[11px] text-sky-300">
                    {verifyToken && verifyToken !== 'orderpulse_wa_verify'
                      ? verifyToken
                      : 'prestair_verify_2026'}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyValue(
                        'token',
                        verifyToken && verifyToken !== 'orderpulse_wa_verify'
                          ? verifyToken
                          : 'prestair_verify_2026'
                      )
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    {copiedField === 'token' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="space-y-3 text-sm">
                <div>
                  <h4 className="font-medium text-white">
                    1. Get Meta Phone Number ID &amp; Permanent Token
                  </h4>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Open Meta Developers → Your App → <span className="text-slate-200">WhatsApp → API Setup</span> to copy your <span className="font-mono text-slate-200">Phone Number ID</span>. Generate a non-expiring System User token in Business Settings with <span className="font-mono text-slate-200">whatsapp_business_messaging</span> permission.
                  </p>
                </div>

                <div>
                  <h4 className="font-medium text-white">
                    2. Connect Webhook for Instant Confirm / Cancel Replies
                  </h4>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    In Meta App → <span className="text-slate-200">WhatsApp → Configuration → Webhook</span>, paste the Callback URL and Verify Token above, click Verify and Save, then subscribe to the <span className="font-mono text-emerald-300">messages</span> field.
                  </p>
                </div>

                <div>
                  <h4 className="font-medium text-white">
                    3. Interactive Buttons or Approved Template
                  </h4>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Leave Template Name blank to send interactive <span className="text-slate-200">Confirm Order</span> / <span className="text-slate-200">Cancel Order</span> tap buttons, or add a Meta-approved Utility template name (with 4 body variables: customer name, order number, total price, items) for initiating messages to brand-new customers.
                  </p>
                </div>
              </div>
            </div>
          </div>
            );
          })()}
        </div>
      ) : (
        /* TAB 2: WHATSAPP WEB QR & 8-DIGIT PHONE PAIRING (EXISTING) */
        <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12">
          {/* Left: Live QR Display / Active Linked Device */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-6 lg:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2.5">
                <QrCode className="h-5 w-5 text-emerald-400" aria-hidden="true" />
                <h3 className="text-base font-semibold text-white">
                  WhatsApp Linked Device
                </h3>
              </div>
              <span
                data-testid="whatsapp-connection-status"
                className={`text-xs font-semibold ${
                  !isCloudModeLive && (display.isHostLive || display.isRemoteLinked)
                    ? 'text-emerald-400'
                    : isQrReady || (!isCloudModeLive && display.statusLabel === 'Session Paused')
                      ? 'text-amber-300'
                      : 'text-slate-400'
                }`}
              >
                {isCloudModeLive
                  ? 'Standby (Cloud API Active)'
                  : display.isRemoteLinked && display.remoteHostLabel
                    ? `Connected on ${display.remoteHostLabel} · Live`
                    : display.statusLabel}
              </span>
            </div>

            <div className="mt-6 flex flex-col items-center text-center">
              {showLinkedCard ? (
                <div className="w-full space-y-5 text-left" data-testid="whatsapp-linked-card">
                  <div
                    className={`flex items-start gap-3 rounded-xl border p-4 ${
                      display.isHostLive || display.isRemoteLinked
                        ? 'border-emerald-500/30 bg-emerald-500/10'
                        : 'border-amber-500/35 bg-amber-500/10'
                    }`}
                  >
                    {display.isHostLive || display.isRemoteLinked ? (
                      <CheckCircle2
                        className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle
                        className="mt-0.5 h-5 w-5 shrink-0 text-amber-300"
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <p className="text-sm font-semibold text-white">
                        {whatsapp.pushName || 'WhatsApp Linked Device'}
                      </p>
                      <p
                        className={`mt-0.5 font-mono text-sm tabular-nums ${
                          display.isHostLive || display.isRemoteLinked
                            ? 'text-emerald-200'
                            : 'text-amber-200'
                        }`}
                      >
                        {whatsapp.phoneNumber || 'Saved Session'}
                      </p>
                      {display.isRemoteLinked ? (
                        <p className="mt-1 text-xs text-emerald-200/90">
                          Live on <span className="font-semibold text-white">{display.remoteHostLabel || 'Host'}</span> and synced instantly to this dashboard via Firebase RTDB — no QR re-scan needed here.
                        </p>
                      ) : !display.isHostLive ? (
                        <p className="mt-1 text-xs text-amber-200">
                          WhatsApp socket is currently paused on this server. Click Restore Saved Session below to resume 24/7 dispatch immediately.
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <dl className="divide-y divide-slate-800 text-xs sm:text-sm">
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="shrink-0 text-slate-400">Session Persistence</dt>
                      <dd
                        className={`text-right font-medium ${
                          display.isHostLive || display.isRemoteLinked
                            ? 'text-emerald-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {display.persistenceLabel}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="shrink-0 text-slate-400">Active WhatsApp Host</dt>
                      <dd className="text-right font-mono text-xs text-slate-200">
                        {display.isLocalConnected
                          ? 'This Server (Live)'
                          : display.remoteHostLabel
                            ? `${display.remoteHostLabel} (24/7 Host)`
                            : 'Local Host'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="shrink-0 text-slate-400">Connected At</dt>
                      <dd className="text-right font-mono text-xs tabular-nums text-slate-200">
                        {whatsapp.connectedAt
                          ? new Date(whatsapp.connectedAt).toLocaleString()
                          : '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="shrink-0 text-slate-400">Last Keep-Alive Heartbeat</dt>
                      <dd className="text-right font-mono text-xs tabular-nums text-slate-200">
                        {whatsapp.lastHeartbeatAt
                          ? new Date(whatsapp.lastHeartbeatAt).toLocaleTimeString()
                          : display.isRemoteLinked
                            ? 'Active on Host'
                            : '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="shrink-0 text-slate-400">Auto-Reconnect Counter</dt>
                      <dd className="text-right font-mono text-xs tabular-nums text-slate-200">
                        {whatsapp.reconnectCount}
                      </dd>
                    </div>
                    {!whatsapp.isServerless && (
                      <div className="flex items-center justify-between gap-3 py-2.5">
                        <dt className="shrink-0 text-slate-400">24/7 Auth Storage</dt>
                        <dd
                          className={`text-right font-mono text-xs ${
                            whatsapp.volumeMounted || whatsapp.cloudAuthBackupEnabled
                              ? 'text-emerald-400'
                              : 'text-amber-300'
                          }`}
                        >
                          {whatsapp.volumeMounted && whatsapp.cloudAuthBackupEnabled
                            ? 'Persistent Volume + Cloud Backup'
                            : whatsapp.volumeMounted
                              ? 'Persistent Volume Mounted'
                              : whatsapp.cloudAuthBackupEnabled
                                ? 'Cloud Auth Backup Active'
                                : 'Local Container Disk Only'}
                        </dd>
                      </div>
                    )}
                  </dl>

                  {!whatsapp.isServerless &&
                    (whatsapp.hostKind === 'railway' || whatsapp.hostKind === 'cloud') &&
                    !whatsapp.volumeMounted &&
                    !whatsapp.cloudAuthBackupEnabled && (
                      <p className="rounded-lg border border-amber-500/35 bg-amber-950/30 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
                        <strong className="text-amber-200">Prevent Overnight Logout on Railway:</strong> Attach a Railway Persistent Volume mounted at <span className="font-mono text-white">/data</span> (Service &rarr; Volumes &rarr; Add Volume) OR add <span className="font-mono text-white">FIREBASE_RTDB_SECRET</span> in Railway Variables so WhatsApp credentials survive container restarts &amp; redeploys.
                      </p>
                    )}

                  {display.isRemoteLinked && (
                    <p className="rounded-lg border border-emerald-500/25 bg-emerald-950/25 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-100/90">
                      WhatsApp is already connected on your 24/7 {display.remoteHostLabel || 'Host'} server and synced live via Firebase RTDB. Avoid scanning a second QR here so {display.remoteHostLabel || 'Railway'} stays uninterrupted.
                    </p>
                  )}

                  <div className="flex flex-col gap-2.5 pt-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                    {display.isLocalConnected ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onRestart()}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 sm:min-h-0 sm:w-auto"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          Refresh Socket (Stay Logged In)
                        </button>
                        {canPauseOnThisHost && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void onPause()}
                            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/15 px-4 py-2 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/25 whitespace-nowrap shrink-0 sm:min-h-0 sm:w-auto"
                          >
                            Pause Dev Socket (Let Railway Run 24/7)
                          </button>
                        )}
                      </>
                    ) : !whatsapp.isServerless && !display.isRemoteLinked ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onConnect('baileys_qr', false)}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap shrink-0 sm:min-h-0 sm:w-auto"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          Restore Saved Session
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onConnect('baileys_qr', true)}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 sm:min-h-0 sm:w-auto"
                        >
                          <QrCode className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                          Scan Fresh QR
                        </button>
                      </>
                    ) : !whatsapp.isServerless && display.isRemoteLinked ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onConnect('baileys_qr', true)}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 sm:min-h-0 sm:w-auto"
                      >
                        <QrCode className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                        Switch WhatsApp to This Server (Scan QR)
                      </button>
                    ) : null}

                    {!whatsapp.isServerless && !display.isRemoteLinked && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onDisconnect()}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-4 py-2 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/20 whitespace-nowrap shrink-0 sm:min-h-0 sm:w-auto"
                      >
                        <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        Logout Device
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="w-full space-y-5">
                  {/* Method Switcher Tabs when Unlinked */}
                  <div
                    role="tablist"
                    aria-label="WhatsApp Linking Method"
                    className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-950/70 p-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={linkMethod === 'qr'}
                      onClick={() => setLinkMethod('qr')}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        linkMethod === 'qr'
                          ? 'bg-slate-800 text-white shadow-xs'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      <QrCode className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                      Scan QR Code
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={linkMethod === 'phone'}
                      onClick={() => setLinkMethod('phone')}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        linkMethod === 'phone'
                          ? 'bg-slate-800 text-white shadow-xs'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      <KeyRound className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                      8-Digit Phone Code
                    </button>
                  </div>

                  {formattedPairingCode ? (
                    <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 sm:p-5">
                      <p className="text-xs font-medium text-emerald-200">
                        Enter this 8-character code in WhatsApp → Linked Devices → Link with phone number instead:
                      </p>
                      <p
                        data-testid="whatsapp-pairing-code"
                        className="mt-3 font-mono text-2xl font-bold tracking-[0.15em] text-white sm:text-3xl sm:tracking-[0.2em]"
                      >
                        {formattedPairingCode}
                      </p>
                    </div>
                  ) : linkMethod === 'qr' ? (
                    <div className="space-y-4">
                      {isQrReady && whatsapp.qrDataUrl ? (
                        <div className="space-y-4">
                          <div className="inline-block rounded-xl border border-slate-700 bg-white p-3 shadow-lg">
                            <img
                              src={whatsapp.qrDataUrl}
                              alt="Official WhatsApp Web QR Code"
                              referrerPolicy="no-referrer"
                              className="h-52 w-52 object-contain sm:h-60 sm:w-60"
                            />
                          </div>
                          <div className="mx-auto max-w-sm space-y-1 text-sm text-slate-300">
                            <p className="font-medium text-white">
                              Open WhatsApp → Settings → Linked Devices → Link a Device
                            </p>
                            <p className="text-xs text-slate-400">
                              Scan immediately — QR auto-rotates every ~20s. If camera scan fails, switch to the 8-Digit Phone Code tab above.
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="py-2">
                          <div className="mx-auto flex h-40 w-40 flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-4 sm:h-44 sm:w-44">
                            <Smartphone className="h-8 w-8 text-slate-500" aria-hidden="true" />
                            <p className="mt-2 text-xs font-medium text-slate-400">
                              {isConnecting
                                ? 'Completing WhatsApp handshake...'
                                : whatsapp.isServerless
                                  ? 'Use API Login or Railway Host'
                                  : 'QR Session Idle'}
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-center gap-3">
                        <button
                          type="button"
                          disabled={isBusy || Boolean(whatsapp.isServerless)}
                          onClick={() => void onConnect('baileys_qr', true)}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0 sm:w-auto"
                        >
                          <QrCode className="h-4 w-4" aria-hidden="true" />
                          {whatsapp.isServerless
                            ? 'Use Railway / Node Host to Scan QR'
                            : isBusy
                              ? 'Generating...'
                              : isQrReady
                                ? 'Reset & Fresh QR'
                                : 'Generate WhatsApp QR'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-left">
                      <label
                        htmlFor="wa-pairing-phone"
                        className="flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                      >
                        <KeyRound className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                        Link using your WhatsApp phone number
                      </label>
                      <p className="mt-1 text-xs text-slate-400">
                        Enter your WhatsApp number with country code (e.g. <span className="font-mono text-slate-200">919876543210</span>).
                      </p>
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                        <input
                          id="wa-pairing-phone"
                          type="tel"
                          value={pairingPhone}
                          onChange={(e) => setPairingPhone(e.target.value)}
                          placeholder="919876543210"
                          className="min-h-[44px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none sm:min-h-0"
                        />
                        <button
                          type="button"
                          disabled={isBusy || !pairingPhone.trim() || Boolean(whatsapp.isServerless)}
                          onClick={() => void onRequestPairingCode(pairingPhone)}
                          className="min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0 sm:min-h-0"
                        >
                          Get Pairing Code
                        </button>
                      </div>
                    </div>
                  )}

                  {whatsapp.lastError && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-left text-xs text-amber-200">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                      <span>{whatsapp.lastError}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right: 24/7 Persistence Architecture & Guarantees */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:p-6 lg:col-span-6">
            <div className="flex items-center gap-2.5 border-b border-slate-800 pb-4">
              <ShieldCheck className="h-5 w-5 text-emerald-400" aria-hidden="true" />
              <h3 className="text-base font-semibold text-white">
                24/7 Always-On Session Architecture
              </h3>
            </div>

            <div className="mt-5 space-y-5 text-sm text-slate-300">
              <div>
                <h4 className="font-medium text-white">
                  1. Atomic Session Backup &amp; Crash Recovery
                </h4>
                <p className="mt-1 leading-relaxed text-slate-400">
                  Multi-device encryption keys are saved to <span className="font-mono text-xs text-slate-200">data/wa-auth</span> with an atomic mirror backup so mid-write restarts never corrupt <span className="font-mono text-xs text-slate-200">creds.json</span>.
                </p>
              </div>

              <div>
                <h4 className="font-medium text-white">
                  2. Anti-Logout Protection (500 / 515 / 440 Safe)
                </h4>
                <p className="mt-1 leading-relaxed text-slate-400">
                  Transient WhatsApp drops (codes 500, 408, 428, 503), post-scan 515 handshakes, and 20s keep-alive pings auto-reconnect without wiping credentials. Auth is cleared only on a genuine phone-side unlink (401) or manual Logout.
                </p>
              </div>

              <div>
                <h4 className="font-medium text-white">
                  3. Native WhatsApp Poll + Text Reply Fallback
                </h4>
                <p className="mt-1 leading-relaxed text-slate-400">
                  Customers receive a native 1-tap WhatsApp Poll (<span className="font-medium text-slate-200">Confirm Order</span> / <span className="font-medium text-slate-200">Cancel Order</span>). If a customer replies with text (<span className="font-mono text-xs text-slate-200">1</span>, <span className="font-mono text-xs text-slate-200">2</span>, <span className="font-mono text-xs text-slate-200">confirm</span>, <span className="font-mono text-xs text-slate-200">cancel</span>), OrderPulse still detects it and updates Shopify tags automatically.
                </p>
              </div>

              <div className="border-t border-slate-800 pt-4">
                <p className="text-xs font-semibold text-slate-200">
                  {whatsapp.cloudAuthBackupEnabled
                    ? 'Cloud Session Backup: Active'
                    : '24/7 Hosting Note (Prevent Idle Container Restarts)'}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {whatsapp.cloudAuthBackupEnabled
                    ? 'Encrypted server-side cloud auth backup is enabled — WhatsApp credentials sync automatically within seconds so container restarts stay logged in.'
                    : <>Preview/ephemeral containers sleep after inactivity and reset local disk. For zero-logout 24/7 uptime, switch to <strong className="text-slate-200">WhatsApp API Login</strong> above or set <span className="font-mono text-slate-200">FIREBASE_RTDB_URL</span> + <span className="font-mono text-slate-200">FIREBASE_RTDB_SECRET</span> on Railway/VPS.</>}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
