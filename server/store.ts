import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  hasConfiguredShopify,
  isOrderDelivered,
  isOrderOnOrAfterStartDate,
  isOrderPendingConfirmation,
  isOrderRtoReturn,
  mergeProgressedOrderRecords,
  readCleanEnvVar,
  resolvePersistentDataDir,
  selectPriorityAuthFiles,
  shouldBackupWhatsAppAuth,
  shouldFetchFullRemoteDb,
} from '../src/lib/orderRules.js';
import {
  computeContentSignature,
  stripUndefinedDeep,
  toSafeFirestoreDocId,
} from '../src/lib/firestorePayload.js';
import { normalizeFestivalThemeConfig } from '../src/lib/festivalThemes.js';
import { DEFAULT_GEO_SEO_CONFIG } from '../src/lib/geoSeo.js';
import {
  DEFAULT_STOREFRONT_CONFIG,
} from '../src/lib/storefrontRules.js';
import type {
  AppSettings,
  GeoSeoConfig,
  OrderEvent,
  OrderRecord,
  ProductCatalogItem,
  StorefrontConfig,
  WhatsAppMessageLog,
  WhatsAppMessageLogStatus,
  WhatsAppMessageStage,
  WhatsAppState,
} from '../src/lib/types.js';

const RESOLVED_DATA = resolvePersistentDataDir(
  process.env,
  path.resolve(process.cwd(), 'data')
);
const DATA_DIR = path.resolve(RESOLVED_DATA.dir);
const VOLUME_MOUNTED = RESOLVED_DATA.volumeMounted;
const DB_PATH = path.join(DATA_DIR, 'db.json');
const DB_BACKUP_PATH = path.join(DATA_DIR, 'db.backup.json');
const POLL_CACHE_PATH = path.join(DATA_DIR, 'poll-messages.json');
const POLL_BACKUP_PATH = path.join(DATA_DIR, 'poll-messages.backup.json');
const DEFAULT_RTDB_DATABASE_URL =
  'https://shopify-9351f-default-rtdb.asia-southeast1.firebasedatabase.app';

const LEGACY_SEED_ORDER_IDS = new Set(['ord-1049', 'ord-1050', 'ord-1051', 'ord-1052']);
const REDIS_DB_KEY = 'orderpulse:v1:db';
const REDIS_DB_REV_KEY = 'orderpulse:v1:db_rev';
const REDIS_POLL_KEY = 'orderpulse:v1:polls';
const REDIS_WA_AUTH_KEY = 'orderpulse:v1:wa_auth';
const REDIS_WA_CREDS_KEY = 'orderpulse:v1:wa_creds';
const REDIS_HEARTBEAT_KEY = 'orderpulse:v1:wa_heartbeat';

function nextDbRevision(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export interface DatabaseState {
  settings: AppSettings;
  orders: OrderRecord[];
  messageLogs: WhatsAppMessageLog[];
  products: ProductCatalogItem[];
  storefrontConfig: StorefrontConfig;
  geoSeoConfig: GeoSeoConfig;
  whatsappMeta: {
    mode: WhatsAppState['mode'];
    connectedAt: string | null;
    lastHeartbeatAt?: string | null;
    activeHostKind?: string | null;
    phoneNumber: string | null;
    pushName: string | null;
  };
}

const MAX_MESSAGE_LOGS = 1500;

const MESSAGE_STATUS_RANK: Record<WhatsAppMessageLogStatus, number> = {
  skipped_duplicate: 0,
  failed: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

export const MESSAGE_STAGE_LABELS: Record<WhatsAppMessageStage, string> = {
  order_confirm_poll: 'Order Confirmation Poll',
  order_confirmed: 'Order Confirmed',
  order_cancelled: 'Order Cancelled',
  order_shipped: 'Shipped & Tracking',
  out_for_delivery: 'Out for Delivery',
  order_delivered: 'Order Delivered',
};

export function buildMessageDedupeKey(
  orderId: string,
  stage: WhatsAppMessageStage,
  variant?: string | null
): string {
  const cleanOrder = String(orderId || '').trim();
  const cleanVariant = (variant || '').trim().toLowerCase();
  if (stage === 'order_shipped' && cleanVariant) {
    return `${cleanOrder}:${stage}:${cleanVariant}`;
  }
  return `${cleanOrder}:${stage}`;
}

function mergeMessageLogEntry(
  a: WhatsAppMessageLog,
  b: WhatsAppMessageLog
): WhatsAppMessageLog {
  const rankA = MESSAGE_STATUS_RANK[a.status] ?? 0;
  const rankB = MESSAGE_STATUS_RANK[b.status] ?? 0;
  const preferB =
    rankB > rankA ||
    (rankB === rankA &&
      Date.parse(b.updatedAt || b.sentAt || '0') > Date.parse(a.updatedAt || a.sentAt || '0'));
  const winner = preferB ? b : a;
  const loser = preferB ? a : b;
  return {
    ...loser,
    ...winner,
    whatsappMessageId: winner.whatsappMessageId || loser.whatsappMessageId || null,
    templateName: winner.templateName || loser.templateName || null,
    messagePreview:
      winner.messagePreview && winner.messagePreview.length >= (loser.messagePreview?.length || 0)
        ? winner.messagePreview
        : loser.messagePreview || winner.messagePreview,
    error: winner.status === 'failed' ? winner.error || loser.error || null : null,
  };
}

function mergeMessageLogLists(
  primary: WhatsAppMessageLog[],
  secondary: WhatsAppMessageLog[]
): WhatsAppMessageLog[] {
  const byId = new Map<string, WhatsAppMessageLog>();
  for (const item of [...secondary, ...primary]) {
    if (!item || typeof item !== 'object' || !item.id || !item.orderId || !item.stage) continue;
    const prev = byId.get(item.id);
    byId.set(item.id, prev ? mergeMessageLogEntry(prev, item) : item);
  }
  return Array.from(byId.values())
    .sort((a, b) => Date.parse(b.sentAt || '0') - Date.parse(a.sentAt || '0'))
    .slice(0, MAX_MESSAGE_LOGS);
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readWhatsAppCloudEnv(env: NodeJS.ProcessEnv) {
  const phoneNumberId = readCleanEnvVar(env, [
    'WHATSAPP_CLOUD_PHONE_NUMBER_ID',
    'WHATSAPP_PHONE_NUMBER_ID',
    'META_PHONE_NUMBER_ID',
  ]).replace(/\D/g, '');
  const wabaId = readCleanEnvVar(env, [
    'WHATSAPP_CLOUD_WABA_ID',
    'WHATSAPP_WABA_ID',
    'WHATSAPP_BUSINESS_ACCOUNT_ID',
    'META_WABA_ID',
  ]).replace(/\D/g, '');
  const accessToken = readCleanEnvVar(env, [
    'WHATSAPP_CLOUD_ACCESS_TOKEN',
    'WHATSAPP_ACCESS_TOKEN',
    'WHATSAPP_API_TOKEN',
    'META_WHATSAPP_TOKEN',
  ]);
  const verifyToken = readCleanEnvVar(env, [
    'META_WEBHOOK_VERIFY',
    'META_WEBHOOK_VERIFY_TOKEN',
    'WHATSAPP_CLOUD_VERIFY_TOKEN',
    'WHATSAPP_VERIFY_TOKEN',
    'META_VERIFY_TOKEN',
  ]);
  const appSecret = readCleanEnvVar(env, [
    'WHATSAPP_CLOUD_APP_SECRET',
    'WHATSAPP_APP_SECRET',
    'META_APP_SECRET',
  ]);
  const apiVersion = readCleanEnvVar(env, [
    'WHATSAPP_CLOUD_API_VERSION',
    'WHATSAPP_API_VERSION',
  ]);
  return {
    phoneNumberId,
    wabaId,
    accessToken,
    verifyToken,
    appSecret,
    apiVersion,
    hasEnvCredentials: phoneNumberId.length >= 5 && accessToken.length >= 16,
  };
}

function hydrateEnvDefaults(settings: AppSettings): AppSettings {
  const waEnv = readWhatsAppCloudEnv(process.env);
  const resolvedPhoneId = settings.whatsappCloudPhoneNumberId || waEnv.phoneNumberId || '';
  const resolvedWabaId = settings.whatsappCloudWabaId || waEnv.wabaId || '';
  const resolvedAccessToken = settings.whatsappCloudAccessToken || waEnv.accessToken || '';
  const hasAnyCloudCreds =
    resolvedPhoneId.replace(/\D/g, '').length >= 5 && resolvedAccessToken.trim().length >= 16;

  // Auto-activate WhatsApp Cloud API whenever Secrets/env credentials exist (unless user explicitly switched back to QR)
  const resolvedWhatsappMode: AppSettings['whatsappMode'] =
    settings.whatsappMode === 'cloud_api'
      ? 'cloud_api'
      : !settings.whatsappCloudExplicitlyDisabled && (waEnv.hasEnvCredentials || hasAnyCloudCreds)
        ? 'cloud_api'
        : 'baileys_qr';

  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    shopName:
      settings.shopName || process.env.SHOPIFY_SHOP_NAME || DEFAULT_SETTINGS.shopName,
    shopifyStoreDomain:
      settings.shopifyStoreDomain || process.env.SHOPIFY_STORE_DOMAIN || '',
    shopifyClientId:
      settings.shopifyClientId || process.env.SHOPIFY_CLIENT_ID || '',
    shopifyClientSecret:
      settings.shopifyClientSecret || process.env.SHOPIFY_CLIENT_SECRET || '',
    shopifyAccessToken:
      settings.shopifyAccessToken || process.env.SHOPIFY_ACCESS_TOKEN || '',
    shopifyWebhookSecret:
      settings.shopifyWebhookSecret || process.env.SHOPIFY_WEBHOOK_SECRET || '',
    whatsappMode: resolvedWhatsappMode,
    whatsappCloudPhoneNumberId: resolvedPhoneId,
    whatsappCloudWabaId: resolvedWabaId,
    whatsappCloudAccessToken: resolvedAccessToken,
    whatsappCloudVerifyToken:
      waEnv.verifyToken ||
      (settings.whatsappCloudVerifyToken &&
      settings.whatsappCloudVerifyToken !== 'orderpulse_wa_verify'
        ? settings.whatsappCloudVerifyToken
        : DEFAULT_SETTINGS.whatsappCloudVerifyToken),
    whatsappCloudAppSecret:
      settings.whatsappCloudAppSecret || waEnv.appSecret || '',
    whatsappCloudApiVersion:
      settings.whatsappCloudApiVersion ||
      waEnv.apiVersion ||
      DEFAULT_SETTINGS.whatsappCloudApiVersion,
    syncStartDate:
      settings.syncStartDate || process.env.SYNC_START_DATE || DEFAULT_SETTINGS.syncStartDate,
    delhiveryApiToken:
      settings.delhiveryApiToken || process.env.DELHIVERY_API_TOKEN || '',
    delhiveryPickupPincode:
      settings.delhiveryPickupPincode || process.env.DELHIVERY_PICKUP_PINCODE || '',
    dailyMetaAdsSpend:
      Array.isArray(settings.metaAdsRateHistory) && settings.metaAdsRateHistory.length > 0
        ? [...settings.metaAdsRateHistory]
            .filter(
              (entry) =>
                entry &&
                typeof entry.effectiveFrom === 'string' &&
                Number.isFinite(Number(entry.dailySpend))
            )
            .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
            .slice(-1)[0]?.dailySpend ??
          settings.dailyMetaAdsSpend ??
          DEFAULT_SETTINGS.dailyMetaAdsSpend
        : settings.dailyMetaAdsSpend ?? DEFAULT_SETTINGS.dailyMetaAdsSpend,
  };
}

function getRtdbPublicConfig(): { url: string; secret: string | null } | null {
  if (process.env.DISABLE_DEFAULT_RTDB === '1') {
    const explicitUrl = readCleanEnvVar(process.env, [
      'FIREBASE_RTDB_URL',
      'FIREBASE_DATABASE_URL',
    ]).replace(/\/+$/, '');
    if (!explicitUrl) return null;
    const secret =
      readCleanEnvVar(process.env, ['FIREBASE_RTDB_SECRET', 'FIREBASE_DATABASE_SECRET']) || null;
    return { url: explicitUrl, secret };
  }
  const url = (
    readCleanEnvVar(process.env, ['FIREBASE_RTDB_URL', 'FIREBASE_DATABASE_URL']) ||
    DEFAULT_RTDB_DATABASE_URL
  ).replace(/\/+$/, '');
  const secret =
    readCleanEnvVar(process.env, ['FIREBASE_RTDB_SECRET', 'FIREBASE_DATABASE_SECRET']) || null;
  if (!url) return null;
  return { url, secret };
}

function getRtdbServerConfig(): { url: string; secret: string } | null {
  const pub = getRtdbPublicConfig();
  if (!pub || !pub.secret) return null;
  return { url: pub.url, secret: pub.secret };
}

function buildRtdbRestUrl(nodePath: string): string | null {
  const cleanPath = nodePath.replace(/^\/+/, '');
  const isPrivateServerNode =
    cleanPath === 'orderpulse_server' || cleanPath.startsWith('orderpulse_server/');
  if (isPrivateServerNode) {
    const priv = getRtdbServerConfig();
    if (!priv) return null;
    return `${priv.url}/${cleanPath}.json?auth=${encodeURIComponent(priv.secret)}`;
  }
  const pub = getRtdbPublicConfig();
  if (!pub) return null;
  return pub.secret
    ? `${pub.url}/${cleanPath}.json?auth=${encodeURIComponent(pub.secret)}`
    : `${pub.url}/${cleanPath}.json`;
}

function getUpstashConfig(): { url: string; token: string } | null {
  const url = readCleanEnvVar(process.env, [
    'UPSTASH_REDIS_REST_URL',
    'KV_REST_API_URL',
  ]).replace(/\/+$/, '');
  const token = readCleanEnvVar(process.env, [
    'UPSTASH_REDIS_REST_TOKEN',
    'KV_REST_API_TOKEN',
  ]);
  if (!url || !token) return null;
  return { url, token };
}

async function rtdbRestGet<T = unknown>(nodePath: string): Promise<T | null> {
  const endpoint = buildRtdbRestUrl(nodePath);
  if (!endpoint) return null;
  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = (await res.json()) as T | null;
    return data ?? null;
  } catch {
    return null;
  }
}

async function rtdbRestPatch(nodePath: string, body: Record<string, unknown>): Promise<boolean> {
  const endpoint = buildRtdbRestUrl(nodePath);
  if (!endpoint) return false;
  try {
    const res = await fetch(endpoint, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function rtdbRestPut(nodePath: string, body: unknown): Promise<boolean> {
  const endpoint = buildRtdbRestUrl(nodePath);
  if (!endpoint) return false;
  try {
    const res = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function rtdbRestDelete(nodePath: string): Promise<void> {
  const endpoint = buildRtdbRestUrl(nodePath);
  if (!endpoint) return;
  try {
    await fetch(endpoint, {
      method: 'DELETE',
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Ignore delete errors
  }
}

function dedupeOrderEvents(orders: OrderRecord[]): { cleaned: OrderRecord[]; changed: boolean } {
  let changed = false;
  const cleaned = orders.map((order) => {
    if (!Array.isArray(order.events) || order.events.length <= 1) return order;
    const deduped: OrderEvent[] = [];
    for (const evt of order.events) {
      const prev = deduped[deduped.length - 1];
      if (
        prev &&
        prev.message.startsWith('WhatsApp QR not linked yet') &&
        evt.message.startsWith('WhatsApp QR not linked yet')
      ) {
        changed = true;
        continue;
      }
      deduped.push(evt);
    }
    return deduped.length === order.events.length ? order : { ...order, events: deduped };
  });
  return { cleaned, changed };
}

let upstashQuotaBlockedUntilMs = 0;

function isUpstashCircuitOpen(): boolean {
  return upstashQuotaBlockedUntilMs > Date.now();
}

function inspectUpstashErrorResponse(status: number, bodyText = ''): void {
  const lower = bodyText.toLowerCase();
  if (
    status === 429 ||
    status === 402 ||
    lower.includes('bandwidth') ||
    lower.includes('max daily request') ||
    lower.includes('limit exceeded') ||
    lower.includes('quota')
  ) {
    upstashQuotaBlockedUntilMs = Date.now() + 30 * 60 * 1000;
  }
}

async function upstashGet(key: string): Promise<string | null> {
  const cfg = getUpstashConfig();
  if (!cfg || isUpstashCircuitOpen()) return null;
  try {
    const res = await fetch(`${cfg.url}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      inspectUpstashErrorResponse(res.status, await res.text().catch(() => ''));
      return null;
    }
    const data = (await res.json()) as { result?: string | null; error?: string };
    if (data.error) {
      inspectUpstashErrorResponse(429, data.error);
      return null;
    }
    return typeof data.result === 'string' ? data.result : null;
  } catch {
    return null;
  }
}

async function upstashMGet(keys: string[]): Promise<Array<string | null>> {
  const cfg = getUpstashConfig();
  if (!cfg || keys.length === 0 || isUpstashCircuitOpen()) return keys.map(() => null);
  try {
    const encoded = keys.map((k) => encodeURIComponent(k)).join('/');
    const res = await fetch(`${cfg.url}/mget/${encoded}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      inspectUpstashErrorResponse(res.status, await res.text().catch(() => ''));
      return keys.map(() => null);
    }
    const data = (await res.json()) as { result?: Array<string | null>; error?: string };
    if (data.error) {
      inspectUpstashErrorResponse(429, data.error);
      return keys.map(() => null);
    }
    return Array.isArray(data.result)
      ? keys.map((_, idx) => (typeof data.result?.[idx] === 'string' ? data.result[idx] : null))
      : keys.map(() => null);
  } catch {
    return keys.map(() => null);
  }
}

async function upstashSet(key: string, value: string): Promise<void> {
  const cfg = getUpstashConfig();
  if (!cfg || isUpstashCircuitOpen()) return;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', key, value]),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      inspectUpstashErrorResponse(res.status, await res.text().catch(() => ''));
    }
  } catch {
    // Keep local disk persistence intact even if remote sync fails momentarily
  }
}

async function upstashPipelineSet(pairs: Array<[string, string]>): Promise<void> {
  const cfg = getUpstashConfig();
  if (!cfg || pairs.length === 0 || isUpstashCircuitOpen()) return;
  try {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(pairs.map(([key, value]) => ['SET', key, value])),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      inspectUpstashErrorResponse(res.status, await res.text().catch(() => ''));
    }
  } catch {
    if (!isUpstashCircuitOpen()) {
      for (const [key, value] of pairs) {
        await upstashSet(key, value);
      }
    }
  }
}

async function upstashDel(key: string): Promise<void> {
  const cfg = getUpstashConfig();
  if (!cfg || isUpstashCircuitOpen()) return;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['DEL', key]),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      inspectUpstashErrorResponse(res.status, await res.text().catch(() => ''));
    }
  } catch {
    // Ignore remote delete error
  }
}

class PersistentStore {
  private state: DatabaseState;
  private pollMessages: Record<string, unknown> = {};
  private lastHydratedAtMs = 0;
  private lastSyncedRev: string | null = null;
  private pollsHydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private remoteSyncQueue: Promise<void> = Promise.resolve();
  private pendingDbFlushTimer: NodeJS.Timeout | null = null;
  private pendingPollFlushTimer: NodeJS.Timeout | null = null;
  private lastAuthBackupAtMs = 0;
  private lastAuthBackupDigest: string | null = null;
  private lastCredsBackupDigest: string | null = null;
  private authBackupQueue: Promise<void> = Promise.resolve();
  private rtdbConfigSig: string | null = null;
  private rtdbOrderSigs = new Map<string, string>();
  private rtdbProductSigs = new Map<string, string>();
  private rtdbMessageLogSigs = new Map<string, string>();
  private storefrontHydratedFromPersistence = false;
  private lastStorefrontFastRefreshAtMs = 0;

  constructor() {
    try {
      ensureDataDir();
    } catch {
      // Allow serverless cold starts to proceed in memory if local disk is read-only/unavailable
    }
    this.state = this.loadState();
    this.pollMessages = this.loadPollCache();
  }

  isCloudSyncEnabled(): boolean {
    return getRtdbPublicConfig() !== null || getUpstashConfig() !== null;
  }

  isPrivateAuthCloudSyncEnabled(): boolean {
    return (
      getRtdbServerConfig() !== null ||
      (getUpstashConfig() !== null && !isUpstashCircuitOpen())
    );
  }

  isVolumeMounted(): boolean {
    return VOLUME_MOUNTED;
  }

  isStorefrontConfigAuthoritative(): boolean {
    return this.storefrontHydratedFromPersistence;
  }

  private buildRtdbDeltaPatch(rev: string): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    const {
      whatsappCloudAccessToken: _waToken,
      whatsappCloudAppSecret: _waSecret,
      ...safeRtdbSettings
    } = this.state.settings;
    const configNode = stripUndefinedDeep({
      settings: safeRtdbSettings,
      storefrontConfig: { ...this.state.storefrontConfig },
      geoSeoConfig: { ...this.state.geoSeoConfig },
      whatsappMeta: {
        mode:
          this.state.settings.whatsappMode === 'cloud_api'
            ? 'cloud_api'
            : this.state.whatsappMeta.mode || 'baileys_qr',
        connectedAt: this.state.whatsappMeta.connectedAt || null,
        lastHeartbeatAt: null,
        activeHostKind: this.state.whatsappMeta.activeHostKind || null,
        phoneNumber: this.state.whatsappMeta.phoneNumber || null,
        pushName: this.state.whatsappMeta.pushName || null,
      },
    });
    const configSig = computeContentSignature(configNode);
    if (configSig !== this.rtdbConfigSig) {
      patch['config'] = configNode;
      this.rtdbConfigSig = configSig;
    }

    for (const order of this.state.orders) {
      const safeId = toSafeFirestoreDocId(order.id || `ord-${order.shopifyOrderId}`, 'ord');
      const cleanOrder = stripUndefinedDeep({
        ...order,
        id: safeId,
        events: Array.isArray(order.events) ? order.events.slice(-25) : [],
      });
      const sig = computeContentSignature(cleanOrder);
      if (this.rtdbOrderSigs.get(safeId) !== sig) {
        patch[`orders/${safeId}`] = cleanOrder;
        this.rtdbOrderSigs.set(safeId, sig);
      }
    }

    for (const product of this.state.products) {
      const safeId = toSafeFirestoreDocId(product.id || `prod-${product.shopifyProductId}`, 'prod');
      const cleanProduct = stripUndefinedDeep({
        ...product,
        id: safeId,
        allowedPincodes: Array.isArray(product.allowedPincodes) ? product.allowedPincodes : [],
        blockedPincodes: Array.isArray(product.blockedPincodes) ? product.blockedPincodes : [],
      });
      const sig = computeContentSignature(cleanProduct);
      if (this.rtdbProductSigs.get(safeId) !== sig) {
        patch[`products/${safeId}`] = cleanProduct;
        this.rtdbProductSigs.set(safeId, sig);
      }
    }

    for (const log of (this.state.messageLogs || []).slice(0, 600)) {
      const safeId = toSafeFirestoreDocId(log.id || `msg-${log.dedupeKey}`, 'msg');
      const cleanLog = stripUndefinedDeep({
        ...log,
        id: safeId,
      });
      const sig = computeContentSignature(cleanLog);
      if (this.rtdbMessageLogSigs.get(safeId) !== sig) {
        patch[`messageLogs/${safeId}`] = cleanLog;
        this.rtdbMessageLogSigs.set(safeId, sig);
      }
    }

    if (Object.keys(patch).length > 0) {
      patch['meta'] = { rev, updatedAt: new Date().toISOString() };
    }
    return patch;
  }

  private flushPendingDbNow() {
    if (this.pendingDbFlushTimer) {
      clearTimeout(this.pendingDbFlushTimer);
      this.pendingDbFlushTimer = null;
    }
    if (!this.isCloudSyncEnabled()) return;
    const rev = nextDbRevision();
    this.lastSyncedRev = rev;

    if (getRtdbPublicConfig() !== null) {
      const patch = this.buildRtdbDeltaPatch(rev);
      if (Object.keys(patch).length === 0) return;
      this.remoteSyncQueue = this.remoteSyncQueue
        .then(async () => {
          await rtdbRestPatch('orderpulse', patch);
        })
        .catch(() => {
          // Keep queue healthy even if a transient network error occurs
        });
      return;
    }

    const payload = JSON.stringify(this.state);
    this.remoteSyncQueue = this.remoteSyncQueue
      .then(() =>
        upstashPipelineSet([
          [REDIS_DB_KEY, payload],
          [REDIS_DB_REV_KEY, rev],
        ])
      )
      .catch(() => {
        // Keep queue healthy even if a transient network error occurs
      });
  }

  private flushPendingPollsNow() {
    if (this.pendingPollFlushTimer) {
      clearTimeout(this.pendingPollFlushTimer);
      this.pendingPollFlushTimer = null;
    }
    if (!this.isCloudSyncEnabled()) return;
    if (getRtdbServerConfig() !== null) {
      const payload = stripUndefinedDeep(this.pollMessages);
      this.remoteSyncQueue = this.remoteSyncQueue
        .then(async () => {
          await rtdbRestPut('orderpulse_server/polls', payload);
        })
        .catch(() => {
          // Keep queue healthy
        });
      return;
    }
    const payload = JSON.stringify(this.pollMessages);
    this.remoteSyncQueue = this.remoteSyncQueue
      .then(() => upstashSet(REDIS_POLL_KEY, payload))
      .catch(() => {
        // Keep queue healthy
      });
  }

  async flushRemote(): Promise<void> {
    if (this.pendingDbFlushTimer) {
      this.flushPendingDbNow();
    }
    if (this.pendingPollFlushTimer) {
      this.flushPendingPollsNow();
    }
    await this.remoteSyncQueue;
  }

  /**
   * Hydrates state from Upstash Redis (when configured) using a lightweight ~100-byte
   * revision + heartbeat check first so unchanged polls/storefront hits avoid downloading ~400 KB.
   */
  async ensureHydrated(force = false): Promise<void> {
    if (!this.isCloudSyncEnabled()) return;
    const now = Date.now();
    // Lightweight ~150-byte revision + live WhatsApp check every 5s on Vercel, 15s on persistent servers
    const ttlMs = process.env.VERCEL ? 5_000 : 15_000;
    if (!force && this.lastHydratedAtMs > 0 && now - this.lastHydratedAtMs < ttlMs) {
      return;
    }
    if (this.hydratePromise) {
      return this.hydratePromise;
    }

    this.hydratePromise = (async () => {
      try {
        await this.flushRemote();

        if (getRtdbPublicConfig() !== null) {
          const hasPrivateRtdb = getRtdbServerConfig() !== null;
          const [metaNode, heartbeatNode, waLiveNode] = await Promise.all([
            rtdbRestGet<{ rev?: string; updatedAt?: string }>('orderpulse/meta'),
            hasPrivateRtdb
              ? rtdbRestGet<{ lastHeartbeatAt?: string | null; activeHostKind?: string | null }>(
                  'orderpulse_server/heartbeat'
                )
              : Promise.resolve(null),
            rtdbRestGet<Partial<DatabaseState['whatsappMeta']>>('orderpulse/whatsappLive'),
          ]);

          if (waLiveNode && typeof waLiveNode === 'object' && waLiveNode.phoneNumber) {
            const curHbMs = this.state.whatsappMeta.lastHeartbeatAt
              ? Date.parse(this.state.whatsappMeta.lastHeartbeatAt)
              : 0;
            const liveHbMs = waLiveNode.lastHeartbeatAt
              ? Date.parse(waLiveNode.lastHeartbeatAt)
              : 0;
            const liveConnMs = waLiveNode.connectedAt ? Date.parse(waLiveNode.connectedAt) : 0;
            const latestLiveMs = Math.max(
              Number.isFinite(liveHbMs) ? liveHbMs : 0,
              Number.isFinite(liveConnMs) ? liveConnMs : 0
            );
            if (!this.state.whatsappMeta.phoneNumber || latestLiveMs >= (Number.isFinite(curHbMs) ? curHbMs : 0)) {
              this.state.whatsappMeta = {
                ...this.state.whatsappMeta,
                mode: waLiveNode.mode || this.state.whatsappMeta.mode || 'baileys_qr',
                phoneNumber: waLiveNode.phoneNumber || this.state.whatsappMeta.phoneNumber || null,
                pushName: waLiveNode.pushName ?? this.state.whatsappMeta.pushName ?? null,
                connectedAt: waLiveNode.connectedAt || this.state.whatsappMeta.connectedAt || null,
                lastHeartbeatAt:
                  waLiveNode.lastHeartbeatAt || this.state.whatsappMeta.lastHeartbeatAt || null,
                activeHostKind:
                  waLiveNode.activeHostKind || this.state.whatsappMeta.activeHostKind || null,
              };
            }
          }

          if (heartbeatNode && typeof heartbeatNode === 'object') {
            const curHbMs = this.state.whatsappMeta.lastHeartbeatAt
              ? Date.parse(this.state.whatsappMeta.lastHeartbeatAt)
              : 0;
            const remHbMs = heartbeatNode.lastHeartbeatAt
              ? Date.parse(heartbeatNode.lastHeartbeatAt)
              : 0;
            if (Number.isFinite(remHbMs) && remHbMs > (Number.isFinite(curHbMs) ? curHbMs : 0)) {
              this.state.whatsappMeta = {
                ...this.state.whatsappMeta,
                lastHeartbeatAt: heartbeatNode.lastHeartbeatAt || null,
                activeHostKind:
                  heartbeatNode.activeHostKind || this.state.whatsappMeta.activeHostKind || null,
              };
            }
          }

          const remoteRev = typeof metaNode?.rev === 'string' ? metaNode.rev : null;
          const needDbFetch = shouldFetchFullRemoteDb({
            localRev: this.lastSyncedRev,
            remoteRev,
            force,
          });
          const needPollsFetch = !process.env.VERCEL && (force || !this.pollsHydrated);

          if (needDbFetch) {
            const rootNode = await rtdbRestGet<{
              config?: {
                settings?: Partial<AppSettings>;
                storefrontConfig?: Partial<StorefrontConfig>;
                geoSeoConfig?: Partial<GeoSeoConfig>;
                whatsappMeta?: Partial<DatabaseState['whatsappMeta']>;
              };
              orders?: Record<string, OrderRecord>;
              products?: Record<string, ProductCatalogItem>;
              messageLogs?: Record<string, WhatsAppMessageLog>;
            }>('orderpulse');

            if (rootNode && (rootNode.config || rootNode.orders || rootNode.products || rootNode.messageLogs)) {
              const ordersArr =
                rootNode.orders && typeof rootNode.orders === 'object'
                  ? Object.values(rootNode.orders).filter(
                      (o): o is OrderRecord => Boolean(o && typeof o === 'object' && o.orderNumber)
                    )
                  : [];
              const productsArr =
                rootNode.products && typeof rootNode.products === 'object'
                  ? Object.values(rootNode.products).filter(
                      (p): p is ProductCatalogItem => Boolean(p && typeof p === 'object' && p.title)
                    )
                  : [];
              const messageLogsArr =
                rootNode.messageLogs && typeof rootNode.messageLogs === 'object'
                  ? Object.values(rootNode.messageLogs).filter(
                      (m): m is WhatsAppMessageLog =>
                        Boolean(m && typeof m === 'object' && m.orderId && m.stage)
                    )
                  : [];

              this.restoreFromCloudBackup({
                settings: rootNode.config?.settings,
                storefrontConfig: rootNode.config?.storefrontConfig,
                geoSeoConfig: rootNode.config?.geoSeoConfig,
                whatsappMeta: rootNode.config?.whatsappMeta,
                orders: ordersArr,
                products: productsArr,
                messageLogs: messageLogsArr,
              });

              // Seed local signature maps so we don't re-write unchanged nodes back to RTDB
              if (rootNode.config?.settings && rootNode.config.storefrontConfig && rootNode.config.geoSeoConfig) {
                this.rtdbConfigSig = computeContentSignature(
                  stripUndefinedDeep({
                    settings: { ...rootNode.config.settings },
                    storefrontConfig: { ...rootNode.config.storefrontConfig },
                    geoSeoConfig: { ...rootNode.config.geoSeoConfig },
                    whatsappMeta: {
                      mode: rootNode.config.whatsappMeta?.mode || 'baileys_qr',
                      connectedAt: rootNode.config.whatsappMeta?.connectedAt || null,
                      lastHeartbeatAt: null,
                      activeHostKind: rootNode.config.whatsappMeta?.activeHostKind || null,
                      phoneNumber: rootNode.config.whatsappMeta?.phoneNumber || null,
                      pushName: rootNode.config.whatsappMeta?.pushName || null,
                    },
                  })
                );
              }
              this.rtdbOrderSigs.clear();
              for (const o of ordersArr) {
                const safeId = toSafeFirestoreDocId(o.id || `ord-${o.shopifyOrderId}`, 'ord');
                const clean = stripUndefinedDeep({
                  ...o,
                  id: safeId,
                  events: Array.isArray(o.events) ? o.events.slice(-25) : [],
                });
                this.rtdbOrderSigs.set(safeId, computeContentSignature(clean));
              }
              this.rtdbProductSigs.clear();
              for (const p of productsArr) {
                const safeId = toSafeFirestoreDocId(p.id || `prod-${p.shopifyProductId}`, 'prod');
                const clean = stripUndefinedDeep({
                  ...p,
                  id: safeId,
                  allowedPincodes: Array.isArray(p.allowedPincodes) ? p.allowedPincodes : [],
                  blockedPincodes: Array.isArray(p.blockedPincodes) ? p.blockedPincodes : [],
                });
                this.rtdbProductSigs.set(safeId, computeContentSignature(clean));
              }
              this.rtdbMessageLogSigs.clear();
              for (const log of messageLogsArr) {
                const safeId = toSafeFirestoreDocId(log.id || `msg-${log.dedupeKey}`, 'msg');
                const clean = stripUndefinedDeep({ ...log, id: safeId });
                this.rtdbMessageLogSigs.set(safeId, computeContentSignature(clean));
              }
              this.lastSyncedRev = remoteRev || nextDbRevision();
            } else if (
              hasConfiguredShopify(this.state.settings) ||
              this.state.orders.length > 0 ||
              this.state.products.length > 0
            ) {
              const seedRev = nextDbRevision();
              const patch = this.buildRtdbDeltaPatch(seedRev);
              if (Object.keys(patch).length > 0) {
                await rtdbRestPatch('orderpulse', patch);
              }
              this.lastSyncedRev = seedRev;
            }
          }

          if (needPollsFetch && hasPrivateRtdb) {
            this.pollsHydrated = true;
            const remotePolls = await rtdbRestGet<Record<string, unknown>>(
              'orderpulse_server/polls'
            );
            if (remotePolls && typeof remotePolls === 'object') {
              this.pollMessages = { ...remotePolls, ...this.pollMessages };
              this.writeLocalPollCache();
            } else if (Object.keys(this.pollMessages).length > 0) {
              await rtdbRestPut('orderpulse_server/polls', stripUndefinedDeep(this.pollMessages));
            }
          }

          this.lastHydratedAtMs = Date.now();
          return;
        }

        const [remoteRev, remoteHeartbeatRaw] = await upstashMGet([
          REDIS_DB_REV_KEY,
          REDIS_HEARTBEAT_KEY,
        ]);

        let heartbeatMeta: { lastHeartbeatAt?: string | null; activeHostKind?: string | null } | null =
          null;
        if (remoteHeartbeatRaw) {
          try {
            heartbeatMeta = JSON.parse(remoteHeartbeatRaw) as {
              lastHeartbeatAt?: string | null;
              activeHostKind?: string | null;
            };
            if (heartbeatMeta && typeof heartbeatMeta === 'object') {
              const curHbMs = this.state.whatsappMeta.lastHeartbeatAt
                ? Date.parse(this.state.whatsappMeta.lastHeartbeatAt)
                : 0;
              const remHbMs = heartbeatMeta.lastHeartbeatAt
                ? Date.parse(heartbeatMeta.lastHeartbeatAt)
                : 0;
              if (Number.isFinite(remHbMs) && remHbMs > (Number.isFinite(curHbMs) ? curHbMs : 0)) {
                this.state.whatsappMeta = {
                  ...this.state.whatsappMeta,
                  lastHeartbeatAt: heartbeatMeta.lastHeartbeatAt || null,
                  activeHostKind:
                    heartbeatMeta.activeHostKind || this.state.whatsappMeta.activeHostKind || null,
                };
              }
            }
          } catch {
            heartbeatMeta = null;
          }
        }

        const needDbFetch = shouldFetchFullRemoteDb({
          localRev: this.lastSyncedRev,
          remoteRev,
          force,
        });
        const needPollsFetch = !process.env.VERCEL && (force || !this.pollsHydrated);

        if (!needDbFetch && !needPollsFetch) {
          this.lastHydratedAtMs = Date.now();
          return;
        }

        const [remoteDbRaw, remotePollsRaw] = await Promise.all([
          needDbFetch ? upstashGet(REDIS_DB_KEY) : Promise.resolve(null),
          needPollsFetch ? upstashGet(REDIS_POLL_KEY) : Promise.resolve(null),
        ]);

        if (needDbFetch) {
          if (remoteDbRaw) {
            const parsed = JSON.parse(remoteDbRaw) as Partial<DatabaseState>;
            const mergedSettings = hydrateEnvDefaults({
              ...DEFAULT_SETTINGS,
              ...(parsed.settings || {}),
              whatsappMode:
                parsed.settings?.whatsappMode === 'cloud_api' ? 'cloud_api' : 'baileys_qr',
            });
            const remoteOrders = Array.isArray(parsed.orders)
              ? parsed.orders.filter(
                  (o) =>
                    !LEGACY_SEED_ORDER_IDS.has(o.id) &&
                    isOrderOnOrAfterStartDate(o.createdAt, mergedSettings.syncStartDate)
                )
              : [];
            const mergedByKey = new Map<string, OrderRecord>();
            for (const remote of remoteOrders) {
              mergedByKey.set(remote.shopifyOrderId || remote.id, remote);
            }
            for (const local of this.state.orders) {
              if (
                LEGACY_SEED_ORDER_IDS.has(local.id) ||
                !isOrderOnOrAfterStartDate(local.createdAt, mergedSettings.syncStartDate)
              ) {
                continue;
              }
              const key = local.shopifyOrderId || local.id;
              const prev = mergedByKey.get(key);
              mergedByKey.set(key, prev ? mergeProgressedOrderRecords(local, prev) : local);
            }
            const combinedOrders = Array.from(mergedByKey.values()).sort(
              (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
            );
            const { cleaned: cleanedOrders } = dedupeOrderEvents(combinedOrders);
            const remoteProducts = Array.isArray(parsed.products) ? parsed.products : [];
            const mergedProductsMap = new Map<string, ProductCatalogItem>();
            for (const rp of remoteProducts) {
              mergedProductsMap.set(rp.shopifyProductId || rp.id, rp);
            }
            for (const lp of this.state.products) {
              const key = lp.shopifyProductId || lp.id;
              const prev = mergedProductsMap.get(key);
              if (!prev || Date.parse(lp.updatedAt || '0') > Date.parse(prev.updatedAt || '0')) {
                mergedProductsMap.set(key, lp);
              }
            }
            const mergedStorefrontConfig: StorefrontConfig = {
              ...DEFAULT_STOREFRONT_CONFIG,
              ...(parsed.storefrontConfig || {}),
            };
            const mergedGeoSeoConfig: GeoSeoConfig = {
              ...DEFAULT_GEO_SEO_CONFIG,
              ...(parsed.geoSeoConfig || {}),
            };
            const parsedHbMs = parsed.whatsappMeta?.lastHeartbeatAt
              ? Date.parse(parsed.whatsappMeta.lastHeartbeatAt)
              : 0;
            const hbKeyMs = heartbeatMeta?.lastHeartbeatAt
              ? Date.parse(heartbeatMeta.lastHeartbeatAt)
              : 0;
            const bestHeartbeatAt =
              Number.isFinite(hbKeyMs) && hbKeyMs > (Number.isFinite(parsedHbMs) ? parsedHbMs : 0)
                ? heartbeatMeta?.lastHeartbeatAt || null
                : parsed.whatsappMeta?.lastHeartbeatAt || null;
            const bestHostKind =
              (Number.isFinite(hbKeyMs) && hbKeyMs > (Number.isFinite(parsedHbMs) ? parsedHbMs : 0)
                ? heartbeatMeta?.activeHostKind
                : parsed.whatsappMeta?.activeHostKind) ||
              heartbeatMeta?.activeHostKind ||
              null;

            const remoteLogs = Array.isArray(parsed.messageLogs) ? parsed.messageLogs : [];
            const combinedLogs = mergeMessageLogLists(this.state.messageLogs || [], remoteLogs);

            this.state = {
              settings: mergedSettings,
              orders: cleanedOrders,
              messageLogs: combinedLogs,
              products: Array.from(mergedProductsMap.values()),
              storefrontConfig: mergedStorefrontConfig,
              geoSeoConfig: mergedGeoSeoConfig,
              whatsappMeta: {
                mode:
                  parsed.whatsappMeta?.mode === 'cloud_api' ||
                  mergedSettings.whatsappMode === 'cloud_api'
                    ? 'cloud_api'
                    : 'baileys_qr',
                connectedAt: parsed.whatsappMeta?.connectedAt || null,
                lastHeartbeatAt: bestHeartbeatAt,
                activeHostKind: bestHostKind,
                phoneNumber: parsed.whatsappMeta?.phoneNumber || null,
                pushName: parsed.whatsappMeta?.pushName || null,
              },
            };
            this.backfillMessageLogsFromOrders(false);
            this.storefrontHydratedFromPersistence = true;
            this.writeLocalState(this.state);

            if (!remoteRev) {
              const seedRev = nextDbRevision();
              await upstashSet(REDIS_DB_REV_KEY, seedRev);
              this.lastSyncedRev = seedRev;
            } else {
              this.lastSyncedRev = remoteRev;
            }
          } else if (
            hasConfiguredShopify(this.state.settings) ||
            this.state.orders.length > 0 ||
            this.state.products.length > 0 ||
            this.state.whatsappMeta.phoneNumber
          ) {
            // First time Redis is connected on an already-configured host: seed Redis immediately
            const seedRev = nextDbRevision();
            await upstashPipelineSet([
              [REDIS_DB_KEY, JSON.stringify(this.state)],
              [REDIS_DB_REV_KEY, seedRev],
            ]);
            this.lastSyncedRev = seedRev;
          }
        }

        if (needPollsFetch) {
          this.pollsHydrated = true;
          if (remotePollsRaw) {
            const parsedPolls = JSON.parse(remotePollsRaw) as Record<string, unknown>;
            if (parsedPolls && typeof parsedPolls === 'object') {
              this.pollMessages = parsedPolls;
              this.writeLocalPollCache();
            }
          } else if (Object.keys(this.pollMessages).length > 0) {
            await upstashSet(REDIS_POLL_KEY, JSON.stringify(this.pollMessages));
          }
        }
        this.lastHydratedAtMs = Date.now();
      } catch {
        // Fallback safely to local disk cache
      } finally {
        this.hydratePromise = null;
      }
    })();

    return this.hydratePromise;
  }

  private tryParseStateFile(filePath: string): { state: DatabaseState; needsRewrite: boolean } | null {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DatabaseState>;
      const mergedSettings = hydrateEnvDefaults({
        ...DEFAULT_SETTINGS,
        ...(parsed.settings || {}),
        whatsappMode:
          parsed.settings?.whatsappMode === 'cloud_api' ? 'cloud_api' : 'baileys_qr',
      });
      const nonSeedOrders = Array.isArray(parsed.orders)
        ? parsed.orders.filter(
            (o) =>
              !LEGACY_SEED_ORDER_IDS.has(o.id) &&
              isOrderOnOrAfterStartDate(o.createdAt, mergedSettings.syncStartDate)
          )
        : [];
      const { cleaned: cleanedOrders, changed: eventsDeduped } =
        dedupeOrderEvents(nonSeedOrders);
      const loaded: DatabaseState = {
        settings: mergedSettings,
        orders: cleanedOrders,
        messageLogs: Array.isArray(parsed.messageLogs) ? parsed.messageLogs : [],
        products: Array.isArray(parsed.products) ? parsed.products : [],
        storefrontConfig: {
          ...DEFAULT_STOREFRONT_CONFIG,
          ...(parsed.storefrontConfig || {}),
        },
        geoSeoConfig: {
          ...DEFAULT_GEO_SEO_CONFIG,
          ...(parsed.geoSeoConfig || {}),
        },
        whatsappMeta: {
          mode:
            parsed.whatsappMeta?.mode === 'cloud_api' || mergedSettings.whatsappMode === 'cloud_api'
              ? 'cloud_api'
              : 'baileys_qr',
          connectedAt: parsed.whatsappMeta?.connectedAt || null,
          lastHeartbeatAt: parsed.whatsappMeta?.lastHeartbeatAt || null,
          activeHostKind: parsed.whatsappMeta?.activeHostKind || null,
          phoneNumber: parsed.whatsappMeta?.phoneNumber || null,
          pushName: parsed.whatsappMeta?.pushName || null,
        },
      };
      const needsRewrite =
        eventsDeduped ||
        !parsed.settings?.syncStartDate ||
        !parsed.storefrontConfig ||
        !parsed.geoSeoConfig ||
        (Array.isArray(parsed.orders) && cleanedOrders.length !== parsed.orders.length);
      return { state: loaded, needsRewrite };
    } catch {
      return null;
    }
  }

  private loadState(): DatabaseState {
    const primary = this.tryParseStateFile(DB_PATH);
    if (primary) {
      if (primary.needsRewrite) {
        this.writeLocalState(primary.state);
      }
      if (!process.env.VERCEL || Boolean(primary.state.storefrontConfig?.festivalTheme?.updatedAt)) {
        this.storefrontHydratedFromPersistence = true;
      }
      return primary.state;
    }

    const backup = this.tryParseStateFile(DB_BACKUP_PATH);
    if (backup) {
      this.writeLocalState(backup.state);
      if (!process.env.VERCEL || Boolean(backup.state.storefrontConfig?.festivalTheme?.updatedAt)) {
        this.storefrontHydratedFromPersistence = true;
      }
      return backup.state;
    }

    const initial: DatabaseState = {
      settings: hydrateEnvDefaults(DEFAULT_SETTINGS),
      orders: [],
      messageLogs: [],
      products: [],
      storefrontConfig: { ...DEFAULT_STOREFRONT_CONFIG },
      geoSeoConfig: { ...DEFAULT_GEO_SEO_CONFIG },
      whatsappMeta: {
        mode: 'baileys_qr',
        connectedAt: null,
        lastHeartbeatAt: null,
        activeHostKind: null,
        phoneNumber: null,
        pushName: null,
      },
    };
    this.writeLocalState(initial);
    return initial;
  }

  private writeLocalState(nextState: DatabaseState) {
    try {
      ensureDataDir();
      const serialized = JSON.stringify(nextState, null, 2);
      const tmp = `${DB_PATH}.tmp`;
      fs.writeFileSync(tmp, serialized, 'utf8');
      fs.renameSync(tmp, DB_PATH);

      const backupTmp = `${DB_BACKUP_PATH}.tmp`;
      fs.writeFileSync(backupTmp, serialized, 'utf8');
      fs.renameSync(backupTmp, DB_BACKUP_PATH);
    } catch {
      // Non-fatal on ephemeral/read-only serverless containers
    }
  }

  private persistState(nextState: DatabaseState) {
    this.writeLocalState(nextState);
    if (!this.isCloudSyncEnabled()) return;
    if (process.env.VERCEL) {
      this.flushPendingDbNow();
      return;
    }
    if (this.pendingDbFlushTimer) clearTimeout(this.pendingDbFlushTimer);
    this.pendingDbFlushTimer = setTimeout(() => {
      this.flushPendingDbNow();
    }, 450);
  }

  private loadPollCache(): Record<string, unknown> {
    for (const filePath of [POLL_CACHE_PATH, POLL_BACKUP_PATH]) {
      if (!fs.existsSync(filePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      } catch {
        // Try backup if primary poll cache was truncated mid-write
      }
    }
    return {};
  }

  private writeLocalPollCache() {
    try {
      ensureDataDir();
      const serialized = JSON.stringify(this.pollMessages);
      const tmp = `${POLL_CACHE_PATH}.tmp`;
      fs.writeFileSync(tmp, serialized, 'utf8');
      fs.renameSync(tmp, POLL_CACHE_PATH);

      const backupTmp = `${POLL_BACKUP_PATH}.tmp`;
      fs.writeFileSync(backupTmp, serialized, 'utf8');
      fs.renameSync(backupTmp, POLL_BACKUP_PATH);
    } catch {
      // Non-fatal on ephemeral containers
    }
  }

  private persistPollCache(flushNow = false) {
    this.writeLocalPollCache();
    if (!this.isCloudSyncEnabled()) return;
    if (process.env.VERCEL || flushNow) {
      this.flushPendingPollsNow();
      return;
    }
    if (this.pendingPollFlushTimer) clearTimeout(this.pendingPollFlushTimer);
    this.pendingPollFlushTimer = setTimeout(() => {
      this.flushPendingPollsNow();
    }, 1000);
  }

  /**
   * Records host WhatsApp heartbeat into a tiny (~80-byte) Redis key without re-uploading
   * the entire db.json payload on every tick.
   */
  recordWhatsAppHeartbeat(meta: {
    lastHeartbeatAt: string | null;
    activeHostKind: string | null;
  }) {
    this.state.whatsappMeta = {
      ...this.state.whatsappMeta,
      lastHeartbeatAt: meta.lastHeartbeatAt,
      activeHostKind: meta.activeHostKind,
    };
    if (this.isCloudSyncEnabled()) {
      if (getRtdbPublicConfig() !== null) {
        const hasPrivateRtdb = getRtdbServerConfig() !== null;
        const liveSnapshot = stripUndefinedDeep({
          mode: this.state.whatsappMeta.mode || 'baileys_qr',
          phoneNumber: this.state.whatsappMeta.phoneNumber || null,
          pushName: this.state.whatsappMeta.pushName || null,
          connectedAt: this.state.whatsappMeta.connectedAt || null,
          lastHeartbeatAt: meta.lastHeartbeatAt,
          activeHostKind: meta.activeHostKind,
        });
        this.remoteSyncQueue = this.remoteSyncQueue
          .then(async () => {
            const ops: Array<Promise<unknown>> = [
              rtdbRestPut('orderpulse/whatsappLive', liveSnapshot),
            ];
            if (hasPrivateRtdb) {
              ops.push(rtdbRestPut('orderpulse_server/heartbeat', meta));
            }
            await Promise.all(ops);
          })
          .catch(() => {
            // Ignore transient heartbeat write errors
          });
        return;
      }
      const payload = JSON.stringify(meta);
      this.remoteSyncQueue = this.remoteSyncQueue
        .then(() => upstashSet(REDIS_HEARTBEAT_KEY, payload))
        .catch(() => {
          // Ignore transient heartbeat write errors
        });
    }
  }

  /**
   * Backs up Baileys multi-file auth credentials (data/wa-auth/*) to private Firebase RTDB
   * (`orderpulse_server/*` when FIREBASE_RTDB_SECRET is set) or Upstash Redis.
   */
  async backupAuthFiles(authDir: string, options?: { force?: boolean }): Promise<void> {
    if (process.env.VERCEL || !this.isPrivateAuthCloudSyncEnabled() || !fs.existsSync(authDir)) {
      return;
    }
    const runBackup = async () => {
      const isRtdb = getRtdbServerConfig() !== null;
      const allowFullBundle =
        isRtdb ||
        shouldBackupWhatsAppAuth({
          lastBackupAtMs: this.lastAuthBackupAtMs,
          force: options?.force,
        });
      try {
        const credsPath = path.join(authDir, 'creds.json');
        const credsContent = fs.existsSync(credsPath) ? fs.readFileSync(credsPath, 'utf8') : '';
        if (!credsContent) return;
        // Validate creds.json is complete valid JSON before backing up (never upload a truncated write)
        JSON.parse(credsContent);

        const credsDigest = crypto.createHash('sha256').update(credsContent).digest('hex');

        // On Upstash free tier, always keep tiny creds.json (~2 KB) fresh even between 15m full bundle windows
        if (!allowFullBundle) {
          if (credsDigest === this.lastCredsBackupDigest) return;
          await upstashSet(REDIS_WA_CREDS_KEY, credsContent);
          this.lastCredsBackupDigest = credsDigest;
          return;
        }

        const entries = fs.readdirSync(authDir);
        const fileEntries: Array<{ name: string; size: number }> = [];
        for (const name of entries) {
          if (name.endsWith('.tmp')) continue;
          const fullPath = path.join(authDir, name);
          try {
            const stat = fs.statSync(fullPath);
            if (stat.isFile()) {
              fileEntries.push({ name, size: stat.size });
            }
          } catch {
            // Skip files removed mid-rotation
          }
        }

        const maxBytes = isRtdb ? 4_000_000 : 650_000;
        const pickedNames = selectPriorityAuthFiles(fileEntries, maxBytes);
        const bundle: Record<string, string> = {};
        for (const name of pickedNames) {
          try {
            const content = fs.readFileSync(path.join(authDir, name), 'utf8');
            if (name.endsWith('.json')) {
              JSON.parse(content);
            }
            bundle[name] = content;
          } catch {
            // Skip files modified or removed mid-read rather than aborting backup
          }
        }
        const bundleJson = Object.keys(bundle).length > 0 ? JSON.stringify(bundle) : '';
        if (!credsContent && !bundleJson) return;

        const digest = crypto
          .createHash('sha256')
          .update(credsContent)
          .update('|')
          .update(bundleJson)
          .digest('hex');

        if (digest === this.lastAuthBackupDigest) {
          this.lastAuthBackupAtMs = Date.now();
          return;
        }

        if (isRtdb) {
          const authPatch: Record<string, unknown> = {};
          if (credsContent) authPatch['wa_creds'] = credsContent;
          if (bundleJson) authPatch['wa_auth'] = bundleJson;
          await rtdbRestPatch('orderpulse_server', authPatch);
        } else {
          const pairs: Array<[string, string]> = [];
          if (credsContent) pairs.push([REDIS_WA_CREDS_KEY, credsContent]);
          if (bundleJson) pairs.push([REDIS_WA_AUTH_KEY, bundleJson]);

          await upstashPipelineSet(pairs);
        }
        this.lastAuthBackupAtMs = Date.now();
        this.lastAuthBackupDigest = digest;
        this.lastCredsBackupDigest = credsDigest;
      } catch {
        // Ignore transient backup error
      }
    };

    this.authBackupQueue = this.authBackupQueue.then(runBackup, runBackup);
    return this.authBackupQueue;
  }

  async restoreAuthFiles(authDir: string): Promise<boolean> {
    if (process.env.VERCEL || !this.isPrivateAuthCloudSyncEnabled()) return false;
    try {
      const [rawBundle, rawCreds] =
        getRtdbServerConfig() !== null
          ? await Promise.all([
              rtdbRestGet<string>('orderpulse_server/wa_auth'),
              rtdbRestGet<string>('orderpulse_server/wa_creds'),
            ])
          : await Promise.all([
              upstashGet(REDIS_WA_AUTH_KEY),
              upstashGet(REDIS_WA_CREDS_KEY),
            ]);
      const bundle = rawBundle ? (JSON.parse(rawBundle) as Record<string, string>) : {};
      const credsContent = rawCreds || bundle['creds.json'];
      if (!credsContent) {
        return false;
      }
      if (!fs.existsSync(authDir)) {
        fs.mkdirSync(authDir, { recursive: true });
      }
      for (const [name, content] of Object.entries(bundle)) {
        if (name.includes('/') || name.includes('..')) continue;
        fs.writeFileSync(path.join(authDir, name), content, 'utf8');
      }
      fs.writeFileSync(path.join(authDir, 'creds.json'), credsContent, 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  async clearRemoteAuth(): Promise<void> {
    // Hard invariant: Vercel serverless containers NEVER wipe shared 24/7 Railway WhatsApp auth
    if (process.env.VERCEL) return;
    this.lastAuthBackupAtMs = 0;
    this.lastAuthBackupDigest = null;
    this.lastCredsBackupDigest = null;
    if (getRtdbServerConfig() !== null) {
      await Promise.all([
        rtdbRestDelete('orderpulse_server/wa_auth'),
        rtdbRestDelete('orderpulse_server/wa_creds'),
        rtdbRestDelete('orderpulse_server/heartbeat'),
      ]);
      return;
    }
    await Promise.all([
      upstashDel(REDIS_WA_AUTH_KEY),
      upstashDel(REDIS_WA_CREDS_KEY),
      upstashDel(REDIS_HEARTBEAT_KEY),
    ]);
  }

  getSettings(): AppSettings {
    return this.state.settings;
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.state.settings = {
      ...this.state.settings,
      ...partial,
    };
    if (partial.syncStartDate !== undefined) {
      this.state.orders = this.state.orders.filter((o) =>
        isOrderOnOrAfterStartDate(o.createdAt, this.state.settings.syncStartDate)
      );
    }
    this.persistState(this.state);
    return this.state.settings;
  }

  getOrders(): OrderRecord[] {
    return this.state.orders;
  }

  getQueuedOrders(): OrderRecord[] {
    return this.state.orders.filter(
      (o) => o.pollStatus === 'queued' && isOrderPendingConfirmation(o)
    );
  }

  getOrderById(id: string): OrderRecord | undefined {
    return this.state.orders.find((o) => o.id === id);
  }

  getOrderByShopifyId(shopifyOrderId: string): OrderRecord | undefined {
    return this.state.orders.find((o) => o.shopifyOrderId === shopifyOrderId);
  }

  getOrderByWhatsAppMessageId(messageId: string): OrderRecord | undefined {
    return this.state.orders.find((o) => o.whatsappMessageId === messageId);
  }

  findLatestPendingOrderByPhone(phoneDigits: string): OrderRecord | undefined {
    return this.state.orders.find((o) => {
      if (isOrderDelivered(o) || isOrderRtoReturn(o) || o.shopifyCancelledAt || o.pollStatus === 'cancelled_by_user') return false;
      const orderDigits = o.customerPhone.replace(/\D/g, '');
      if (orderDigits.length < 7 || phoneDigits.length < 7) return false;
      return (
        orderDigits.endsWith(phoneDigits.slice(-10)) ||
        phoneDigits.endsWith(orderDigits.slice(-10))
      );
    });
  }

  upsertOrder(order: OrderRecord): OrderRecord {
    const idx = this.state.orders.findIndex(
      (o) => o.id === order.id || o.shopifyOrderId === order.shopifyOrderId
    );
    if (idx >= 0) {
      this.state.orders[idx] = order;
    } else {
      this.state.orders.unshift(order);
    }
    // Keep orders sorted newest first
    this.state.orders.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    this.persistState(this.state);
    return order;
  }

  appendOrderEvent(orderId: string, event: Omit<OrderEvent, 'id' | 'timestamp'>): OrderRecord | null {
    const order = this.getOrderById(orderId);
    if (!order) return null;
    const fullEvent: OrderEvent = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...event,
    };
    order.events.push(fullEvent);
    this.persistState(this.state);
    return order;
  }

  getMessageLogs(): WhatsAppMessageLog[] {
    if (!Array.isArray(this.state.messageLogs)) {
      this.state.messageLogs = [];
    }
    return this.state.messageLogs;
  }

  /**
   * Returns an existing successfully sent/delivered/read WhatsAppMessageLog for this order + stage
   * (optionally scoped by tracking variant) so automated syncs/webhooks NEVER repeat a message.
   */
  hasSentMessageLog(
    orderId: string,
    stage: WhatsAppMessageStage,
    variant?: string | null,
    shopifyOrderId?: string | null
  ): WhatsAppMessageLog | undefined {
    const logs = this.getMessageLogs();
    const expectedKey = buildMessageDedupeKey(orderId, stage, variant);
    const altKey = shopifyOrderId
      ? buildMessageDedupeKey(`ord-${shopifyOrderId}`, stage, variant)
      : '';
    return logs.find((log) => {
      if (log.status !== 'sent' && log.status !== 'delivered' && log.status !== 'read') {
        return false;
      }
      if (log.dedupeKey === expectedKey || (altKey && log.dedupeKey === altKey)) {
        return true;
      }
      const sameOrder =
        log.orderId === orderId ||
        (Boolean(shopifyOrderId) && log.shopifyOrderId === shopifyOrderId);
      if (!sameOrder || log.stage !== stage) return false;
      // For non-tracking stages, any sent log for that order+stage blocks repeats
      if (stage !== 'order_shipped' || !variant) return true;
      return log.dedupeKey.endsWith(`:${variant.trim().toLowerCase()}`);
    });
  }

  recordMessageLog(
    entry: Omit<WhatsAppMessageLog, 'id' | 'updatedAt' | 'stageLabel' | 'dedupeKey'> & {
      id?: string;
      dedupeKey?: string;
      stageLabel?: string;
      variant?: string | null;
    }
  ): WhatsAppMessageLog {
    if (!Array.isArray(this.state.messageLogs)) {
      this.state.messageLogs = [];
    }
    const now = new Date().toISOString();
    const dedupeKey =
      entry.dedupeKey || buildMessageDedupeKey(entry.orderId, entry.stage, entry.variant);
    const id =
      entry.id ||
      toSafeFirestoreDocId(
        entry.whatsappMessageId
          ? `msg-${entry.stage}-${entry.orderId}-${entry.whatsappMessageId.slice(-10)}`
          : `msg-${entry.stage}-${entry.orderId}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        'msg'
      );
    const fullLog: WhatsAppMessageLog = {
      id,
      dedupeKey,
      orderId: entry.orderId,
      shopifyOrderId: entry.shopifyOrderId,
      orderNumber: entry.orderNumber,
      customerName: entry.customerName,
      customerPhone: entry.customerPhone,
      stage: entry.stage,
      stageLabel: entry.stageLabel || MESSAGE_STAGE_LABELS[entry.stage] || entry.stage,
      channel: entry.channel,
      templateName: entry.templateName || null,
      messagePreview: (entry.messagePreview || '').slice(0, 600),
      whatsappMessageId: entry.whatsappMessageId || null,
      status: entry.status,
      error: entry.error || null,
      sentAt: entry.sentAt || now,
      updatedAt: now,
      source: entry.source || 'auto',
    };

    const existingIdx = this.state.messageLogs.findIndex(
      (m) =>
        m.id === fullLog.id ||
        (Boolean(fullLog.whatsappMessageId) && m.whatsappMessageId === fullLog.whatsappMessageId)
    );
    if (existingIdx >= 0) {
      this.state.messageLogs[existingIdx] = mergeMessageLogEntry(
        this.state.messageLogs[existingIdx],
        fullLog
      );
    } else {
      this.state.messageLogs.unshift(fullLog);
    }
    this.state.messageLogs.sort((a, b) => Date.parse(b.sentAt || '0') - Date.parse(a.sentAt || '0'));
    if (this.state.messageLogs.length > MAX_MESSAGE_LOGS) {
      this.state.messageLogs = this.state.messageLogs.slice(0, MAX_MESSAGE_LOGS);
    }
    this.persistState(this.state);
    return existingIdx >= 0 ? this.state.messageLogs[existingIdx] : fullLog;
  }

  updateMessageLogStatusByWamid(
    wamid: string,
    status: 'sent' | 'delivered' | 'read' | 'failed',
    errorText?: string | null
  ): WhatsAppMessageLog | null {
    const cleanWamid = String(wamid || '').trim();
    if (!cleanWamid) return null;
    const logs = this.getMessageLogs();
    const target = logs.find((m) => m.whatsappMessageId === cleanWamid);
    if (!target) return null;

    const prevRank = MESSAGE_STATUS_RANK[target.status] ?? 0;
    const nextRank = MESSAGE_STATUS_RANK[status] ?? 0;
    if (status !== 'failed' && nextRank <= prevRank) {
      return target;
    }

    target.status = status;
    target.error = status === 'failed' ? errorText || 'Meta delivery failed' : null;
    target.updatedAt = new Date().toISOString();
    this.persistState(this.state);
    return target;
  }

  /**
   * Idempotently backfills messageLogs from existing order sent timestamps (`pollSentAt`,
   * `confirmNoticeSentAt`, `cancelNoticeSentAt`, `trackingSentAt`, `outForDeliverySentAt`,
   * `deliveredNoticeSentAt`) so historical orders are immediately protected against duplicates
   * and visible inside the Message Logs dashboard.
   */
  backfillMessageLogsFromOrders(persist = true): number {
    if (!Array.isArray(this.state.messageLogs)) {
      this.state.messageLogs = [];
    }
    let added = 0;
    const defaultChannel: 'cloud_api' | 'baileys_qr' =
      this.state.settings.whatsappMode === 'cloud_api' ? 'cloud_api' : 'baileys_qr';

    const trySeed = (
      order: OrderRecord,
      stage: WhatsAppMessageStage,
      sentAt: string | null | undefined,
      preview: string,
      opts?: { variant?: string | null; wamid?: string | null; status?: WhatsAppMessageLogStatus }
    ) => {
      if (!sentAt) return;
      if (this.hasSentMessageLog(order.id, stage, opts?.variant, order.shopifyOrderId)) return;
      const dedupeKey = buildMessageDedupeKey(order.id, stage, opts?.variant);
      const id = toSafeFirestoreDocId(`msg-bf-${stage}-${order.id}`, 'msg');
      if (this.state.messageLogs.some((m) => m.id === id || m.dedupeKey === dedupeKey)) return;
      this.state.messageLogs.push({
        id,
        dedupeKey,
        orderId: order.id,
        shopifyOrderId: order.shopifyOrderId,
        orderNumber: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        stage,
        stageLabel: MESSAGE_STAGE_LABELS[stage],
        channel: defaultChannel,
        templateName: null,
        messagePreview: preview.slice(0, 600),
        whatsappMessageId: opts?.wamid || null,
        status: opts?.status || 'sent',
        error: null,
        sentAt,
        updatedAt: sentAt,
        source: 'backfill',
      });
      added += 1;
    };

    for (const order of this.state.orders) {
      const pollStatus: WhatsAppMessageLogStatus =
        order.whatsappDeliveryStatus === 'read'
          ? 'read'
          : order.whatsappDeliveryStatus === 'delivered'
            ? 'delivered'
            : order.whatsappDeliveryStatus === 'failed'
              ? 'failed'
              : 'sent';
      trySeed(
        order,
        'order_confirm_poll',
        order.pollSentAt,
        order.pollQuestion || `Order confirmation poll for ${order.orderNumber}`,
        { wamid: order.whatsappMessageId, status: pollStatus }
      );
      trySeed(
        order,
        'order_confirmed',
        order.confirmNoticeSentAt,
        `Order Confirmed notification for ${order.orderNumber} (${order.lineItemsSummary || 'items'})`
      );
      trySeed(
        order,
        'order_cancelled',
        order.cancelNoticeSentAt,
        `Order Cancelled notification for ${order.orderNumber}`
      );
      trySeed(
        order,
        'order_shipped',
        order.trackingSentAt,
        `Shipped & tracking update for ${order.orderNumber}${order.trackingSentValue ? ` (${order.trackingSentValue})` : ''}`,
        { variant: order.trackingSentValue || order.trackingUrl || order.trackingNumber || null }
      );
      trySeed(
        order,
        'out_for_delivery',
        order.outForDeliverySentAt,
        `Out for Delivery notification for ${order.orderNumber}`
      );
      trySeed(
        order,
        'order_delivered',
        order.deliveredNoticeSentAt,
        `Order Delivered notification for ${order.orderNumber}`
      );
    }

    if (added > 0) {
      this.state.messageLogs.sort((a, b) => Date.parse(b.sentAt || '0') - Date.parse(a.sentAt || '0'));
      if (this.state.messageLogs.length > MAX_MESSAGE_LOGS) {
        this.state.messageLogs = this.state.messageLogs.slice(0, MAX_MESSAGE_LOGS);
      }
    }
    if (
      persist &&
      (added > 0 ||
        (this.state.messageLogs.length > 0 &&
          this.rtdbMessageLogSigs.size < this.state.messageLogs.length))
    ) {
      this.persistState(this.state);
    }
    return added;
  }

  getWhatsAppMeta() {
    return this.state.whatsappMeta;
  }

  updateWhatsAppMeta(partial: Partial<DatabaseState['whatsappMeta']>) {
    this.state.whatsappMeta = {
      ...this.state.whatsappMeta,
      ...partial,
    };
    this.persistState(this.state);
    if (getRtdbPublicConfig() !== null) {
      const liveSnapshot = stripUndefinedDeep({
        mode: this.state.whatsappMeta.mode || 'baileys_qr',
        phoneNumber: this.state.whatsappMeta.phoneNumber || null,
        pushName: this.state.whatsappMeta.pushName || null,
        connectedAt: this.state.whatsappMeta.connectedAt || null,
        lastHeartbeatAt: this.state.whatsappMeta.lastHeartbeatAt || null,
        activeHostKind: this.state.whatsappMeta.activeHostKind || null,
      });
      this.remoteSyncQueue = this.remoteSyncQueue
        .then(async () => {
          await rtdbRestPut('orderpulse/whatsappLive', liveSnapshot);
        })
        .catch(() => {
          // Non-fatal
        });
    }
  }

  savePollMessage(
    messageId: string,
    messagePayload: unknown,
    options?: { flushNow?: boolean }
  ) {
    this.pollMessages[messageId] = messagePayload;
    const keys = Object.keys(this.pollMessages);
    if (keys.length > 500) {
      for (const oldKey of keys.slice(0, keys.length - 500)) {
        delete this.pollMessages[oldKey];
      }
    }
    this.persistPollCache(Boolean(options?.flushNow));
  }

  getPollMessage(messageId: string): unknown | undefined {
    return this.pollMessages[messageId];
  }

  private normalizeProductRecord(product: ProductCatalogItem): ProductCatalogItem {
    return {
      ...product,
      title: product.title || 'Untitled Product',
      handle: product.handle || '',
      productType: product.productType || '',
      pincodeMode: product.pincodeMode || 'all_india',
      allowCod: product.allowCod !== false,
      estimatedDeliveryDays:
        typeof product.estimatedDeliveryDays === 'number' ? product.estimatedDeliveryDays : null,
      allowedPincodes: Array.isArray(product.allowedPincodes) ? product.allowedPincodes : [],
      blockedPincodes: Array.isArray(product.blockedPincodes) ? product.blockedPincodes : [],
    };
  }

  getProducts(): ProductCatalogItem[] {
    return Array.isArray(this.state.products)
      ? this.state.products.map((p) => this.normalizeProductRecord(p))
      : [];
  }

  getProductById(id: string): ProductCatalogItem | undefined {
    return this.getProducts().find((p) => p.id === id || p.shopifyProductId === id);
  }

  upsertProduct(product: ProductCatalogItem): ProductCatalogItem {
    const normalized = this.normalizeProductRecord(product);
    if (!Array.isArray(this.state.products)) {
      this.state.products = [];
    }
    const idx = this.state.products.findIndex(
      (p) => p.id === normalized.id || p.shopifyProductId === normalized.shopifyProductId
    );
    if (idx >= 0) {
      this.state.products[idx] = normalized;
    } else {
      this.state.products.unshift(normalized);
    }
    this.persistState(this.state);
    return normalized;
  }

  setProducts(products: ProductCatalogItem[]): ProductCatalogItem[] {
    this.state.products = (Array.isArray(products) ? products : []).map((p) =>
      this.normalizeProductRecord(p)
    );
    this.persistState(this.state);
    return this.state.products;
  }

  deleteProduct(id: string): boolean {
    const prevLen = this.getProducts().length;
    this.state.products = this.getProducts().filter((p) => p.id !== id && p.shopifyProductId !== id);
    if (this.state.products.length !== prevLen) {
      this.persistState(this.state);
      return true;
    }
    return false;
  }

  /**
   * Ultra-fast (~1 KB) cloud refresh of ONLY storefrontConfig + shop identity from RTDB
   * (works with or without FIREBASE_RTDB_SECRET via public `/orderpulse/config` REST)
   * so cold Vercel instances and public Shopify endpoints (/widget.js, /theme, /theme.css)
   * ALWAYS serve the true live festival theme 24/7 even when the dashboard tab & PC are closed.
   */
  async refreshStorefrontConfigFast(force = false): Promise<void> {
    const now = Date.now();
    if (
      !force &&
      this.storefrontHydratedFromPersistence &&
      this.lastStorefrontFastRefreshAtMs > 0 &&
      now - this.lastStorefrontFastRefreshAtMs < 8_000
    ) {
      return;
    }

    if (getRtdbPublicConfig() !== null) {
      try {
        const [sfNode, shopName, shopDomain] = await Promise.all([
          rtdbRestGet<Partial<StorefrontConfig>>('orderpulse/config/storefrontConfig'),
          rtdbRestGet<string>('orderpulse/config/settings/shopName'),
          rtdbRestGet<string>('orderpulse/config/settings/shopifyStoreDomain'),
        ]);
        if (sfNode && typeof sfNode === 'object') {
          const currentSf = this.getStorefrontConfig();
          this.state.storefrontConfig = {
            ...currentSf,
            ...sfNode,
            festivalTheme:
              sfNode.festivalTheme !== undefined
                ? normalizeFestivalThemeConfig(sfNode.festivalTheme)
                : currentSf.festivalTheme,
          };
          this.storefrontHydratedFromPersistence = true;
          this.lastStorefrontFastRefreshAtMs = Date.now();
        }
        if (typeof shopName === 'string' && shopName.trim()) {
          this.state.settings.shopName = shopName.trim();
        }
        if (typeof shopDomain === 'string' && shopDomain.trim()) {
          this.state.settings.shopifyStoreDomain = shopDomain.trim();
        }
        if (this.storefrontHydratedFromPersistence) {
          this.writeLocalState(this.state);
          return;
        }
      } catch {
        // Fall through to cached state or standard hydration
      }
    }
    await this.ensureHydrated(force);
  }

  getStorefrontConfig(): StorefrontConfig {
    const merged = {
      ...DEFAULT_STOREFRONT_CONFIG,
      ...(this.state.storefrontConfig || {}),
    };
    return {
      ...merged,
      pincodeGateEnabled: false,
      autoDetectPincode: false,
      hideUnavailableProducts: false,
      showDeliveryEstimateOnPdp: false,
      festivalTheme: normalizeFestivalThemeConfig(merged.festivalTheme),
    };
  }

  updateStorefrontConfig(partial: Partial<StorefrontConfig>): StorefrontConfig {
    const current = this.getStorefrontConfig();
    this.state.storefrontConfig = {
      ...current,
      ...partial,
      pincodeGateEnabled: false,
      autoDetectPincode: false,
      hideUnavailableProducts: false,
      showDeliveryEstimateOnPdp: false,
      festivalTheme:
        partial.festivalTheme !== undefined
          ? normalizeFestivalThemeConfig({
              ...current.festivalTheme,
              ...partial.festivalTheme,
              updatedAt: new Date().toISOString(),
            })
          : normalizeFestivalThemeConfig(current.festivalTheme),
    };
    this.storefrontHydratedFromPersistence = true;
    this.lastStorefrontFastRefreshAtMs = Date.now();
    this.persistState(this.state);
    return this.state.storefrontConfig;
  }

  getGeoSeoConfig(): GeoSeoConfig {
    const merged: GeoSeoConfig = {
      ...DEFAULT_GEO_SEO_CONFIG,
      ...(this.state.geoSeoConfig || {}),
    };
    return {
      ...merged,
      hubs: Array.isArray(merged.hubs) ? merged.hubs : DEFAULT_GEO_SEO_CONFIG.hubs,
      localities: Array.isArray(merged.localities)
        ? merged.localities
        : DEFAULT_GEO_SEO_CONFIG.localities,
      modifiers: Array.isArray(merged.modifiers)
        ? merged.modifiers
        : DEFAULT_GEO_SEO_CONFIG.modifiers,
      categories: (Array.isArray(merged.categories)
        ? merged.categories
        : DEFAULT_GEO_SEO_CONFIG.categories
      ).map((cat) => ({
        ...cat,
        keywords: Array.isArray(cat.keywords) ? cat.keywords : [],
      })),
    };
  }

  updateGeoSeoConfig(partial: Partial<GeoSeoConfig>): GeoSeoConfig {
    this.state.geoSeoConfig = {
      ...this.getGeoSeoConfig(),
      ...partial,
      updatedAt: new Date().toISOString(),
    };
    this.persistState(this.state);
    return this.getGeoSeoConfig();
  }

  isUpstashQuotaExceeded(): boolean {
    if (getRtdbPublicConfig() !== null) return false;
    return isUpstashCircuitOpen();
  }

  /**
   * Hydrates a cold or Redis-depleted server (e.g. Vercel) from a verified Google Firebase
   * Firestore backup sent by the authenticated admin dashboard without regressing newer orders.
   */
  restoreFromCloudBackup(payload: {
    settings?: Partial<AppSettings>;
    orders?: OrderRecord[];
    messageLogs?: WhatsAppMessageLog[];
    products?: ProductCatalogItem[];
    storefrontConfig?: Partial<StorefrontConfig>;
    geoSeoConfig?: Partial<GeoSeoConfig>;
    whatsappMeta?: Partial<DatabaseState['whatsappMeta']>;
  }): { restoredOrders: number; restoredProducts: number; restoredSettings: boolean } {
    let restoredSettings = false;
    if (payload.settings && typeof payload.settings === 'object') {
      const incomingHasMetaHistory =
        Array.isArray(payload.settings.metaAdsRateHistory) &&
        payload.settings.metaAdsRateHistory.length > 0;
      const mergedSettings = hydrateEnvDefaults({
        ...DEFAULT_SETTINGS,
        ...this.state.settings,
        ...payload.settings,
        dailyMetaAdsSpend: incomingHasMetaHistory
          ? payload.settings.dailyMetaAdsSpend ?? this.state.settings.dailyMetaAdsSpend
          : this.state.settings.dailyMetaAdsSpend ?? DEFAULT_SETTINGS.dailyMetaAdsSpend,
        metaAdsRateHistory: incomingHasMetaHistory
          ? payload.settings.metaAdsRateHistory
          : this.state.settings.metaAdsRateHistory ?? DEFAULT_SETTINGS.metaAdsRateHistory,
        shopifyStoreDomain:
          this.state.settings.shopifyStoreDomain || payload.settings.shopifyStoreDomain || '',
        shopifyClientId:
          this.state.settings.shopifyClientId || payload.settings.shopifyClientId || '',
        shopifyClientSecret:
          this.state.settings.shopifyClientSecret || payload.settings.shopifyClientSecret || '',
        shopifyAccessToken:
          this.state.settings.shopifyAccessToken || payload.settings.shopifyAccessToken || '',
        shopifyWebhookSecret:
          this.state.settings.shopifyWebhookSecret || payload.settings.shopifyWebhookSecret || '',
        whatsappCloudPhoneNumberId:
          this.state.settings.whatsappCloudPhoneNumberId ||
          payload.settings.whatsappCloudPhoneNumberId ||
          '',
        whatsappCloudWabaId:
          this.state.settings.whatsappCloudWabaId ||
          payload.settings.whatsappCloudWabaId ||
          '',
        whatsappCloudAccessToken:
          this.state.settings.whatsappCloudAccessToken ||
          payload.settings.whatsappCloudAccessToken ||
          '',
        whatsappCloudVerifyToken:
          (this.state.settings.whatsappCloudVerifyToken &&
          this.state.settings.whatsappCloudVerifyToken !== 'orderpulse_wa_verify' &&
          this.state.settings.whatsappCloudVerifyToken !== DEFAULT_SETTINGS.whatsappCloudVerifyToken
            ? this.state.settings.whatsappCloudVerifyToken
            : payload.settings.whatsappCloudVerifyToken &&
                payload.settings.whatsappCloudVerifyToken !== 'orderpulse_wa_verify'
              ? payload.settings.whatsappCloudVerifyToken
              : DEFAULT_SETTINGS.whatsappCloudVerifyToken),
        whatsappCloudAppSecret:
          this.state.settings.whatsappCloudAppSecret ||
          payload.settings.whatsappCloudAppSecret ||
          '',
        whatsappCloudApiVersion:
          this.state.settings.whatsappCloudApiVersion ||
          payload.settings.whatsappCloudApiVersion ||
          DEFAULT_SETTINGS.whatsappCloudApiVersion,
        whatsappCloudVerifiedName:
          this.state.settings.whatsappCloudVerifiedName ||
          payload.settings.whatsappCloudVerifiedName ||
          '',
        whatsappCloudDisplayPhone:
          this.state.settings.whatsappCloudDisplayPhone ||
          payload.settings.whatsappCloudDisplayPhone ||
          '',
        whatsappCloudQualityRating:
          this.state.settings.whatsappCloudQualityRating ||
          payload.settings.whatsappCloudQualityRating ||
          '',
        whatsappCloudExplicitlyDisabled:
          this.state.settings.whatsappMode === 'cloud_api'
            ? false
            : payload.settings.whatsappCloudExplicitlyDisabled ??
              this.state.settings.whatsappCloudExplicitlyDisabled ??
              false,
        whatsappCloudTemplateStatuses: {
          ...(payload.settings.whatsappCloudTemplateStatuses || {}),
          ...(this.state.settings.whatsappCloudTemplateStatuses || {}),
        },
        ...(() => {
          const localVerifiedAt = this.state.settings.whatsappCloudWebhookVerifiedAt || null;
          const remoteVerifiedAt = payload.settings.whatsappCloudWebhookVerifiedAt || null;
          const useRemoteVerified =
            Boolean(remoteVerifiedAt) &&
            (!localVerifiedAt ||
              Date.parse(remoteVerifiedAt || '') >= Date.parse(localVerifiedAt || ''));

          const localEventAt = this.state.settings.whatsappCloudWebhookLastEventAt || null;
          const remoteEventAt = payload.settings.whatsappCloudWebhookLastEventAt || null;
          const useRemoteEvent =
            Boolean(remoteEventAt) &&
            (!localEventAt ||
              Date.parse(remoteEventAt || '') >= Date.parse(localEventAt || ''));

          return {
            whatsappCloudWebhookVerifiedAt: useRemoteVerified ? remoteVerifiedAt : localVerifiedAt,
            whatsappCloudWebhookVerifiedUrl: useRemoteVerified
              ? payload.settings.whatsappCloudWebhookVerifiedUrl || null
              : this.state.settings.whatsappCloudWebhookVerifiedUrl || null,
            whatsappCloudWebhookLastEventAt: useRemoteEvent ? remoteEventAt : localEventAt,
            whatsappCloudWebhookLastEventUrl: useRemoteEvent
              ? payload.settings.whatsappCloudWebhookLastEventUrl || null
              : this.state.settings.whatsappCloudWebhookLastEventUrl || null,
            whatsappCloudWebhookLastEventType: useRemoteEvent
              ? payload.settings.whatsappCloudWebhookLastEventType || null
              : this.state.settings.whatsappCloudWebhookLastEventType || null,
          };
        })(),
        whatsappMode:
          this.state.settings.whatsappMode === 'cloud_api' ||
          payload.settings.whatsappMode === 'cloud_api'
            ? 'cloud_api'
            : this.state.settings.whatsappMode || payload.settings.whatsappMode || 'baileys_qr',
      });
      this.state.settings = mergedSettings;
      restoredSettings = hasConfiguredShopify(mergedSettings);
    }

    if (payload.storefrontConfig && typeof payload.storefrontConfig === 'object') {
      const currentSf = this.getStorefrontConfig();
      this.state.storefrontConfig = {
        ...currentSf,
        ...payload.storefrontConfig,
        festivalTheme:
          payload.storefrontConfig.festivalTheme !== undefined
            ? normalizeFestivalThemeConfig(payload.storefrontConfig.festivalTheme)
            : currentSf.festivalTheme,
      };
      this.storefrontHydratedFromPersistence = true;
      this.lastStorefrontFastRefreshAtMs = Date.now();
    }

    if (payload.geoSeoConfig && typeof payload.geoSeoConfig === 'object') {
      this.state.geoSeoConfig = {
        ...this.getGeoSeoConfig(),
        ...payload.geoSeoConfig,
        showStorefrontZoneFooter: false,
      };
    }

    if (payload.whatsappMeta && typeof payload.whatsappMeta === 'object') {
      const incoming = payload.whatsappMeta;
      const incomingHasSession = Boolean(incoming.phoneNumber && (incoming.connectedAt || incoming.activeHostKind));
      if (incomingHasSession) {
        const curHbMs = this.state.whatsappMeta.lastHeartbeatAt
          ? Date.parse(this.state.whatsappMeta.lastHeartbeatAt)
          : 0;
        const incHbMs = incoming.lastHeartbeatAt ? Date.parse(incoming.lastHeartbeatAt) : 0;
        const curConnMs = this.state.whatsappMeta.connectedAt
          ? Date.parse(this.state.whatsappMeta.connectedAt)
          : 0;
        const incConnMs = incoming.connectedAt ? Date.parse(incoming.connectedAt) : 0;
        const incomingIsFresher =
          !this.state.whatsappMeta.phoneNumber ||
          (Number.isFinite(incHbMs) && incHbMs > (Number.isFinite(curHbMs) ? curHbMs : 0)) ||
          (Number.isFinite(incConnMs) && incConnMs >= (Number.isFinite(curConnMs) ? curConnMs : 0));

        if (incomingIsFresher || Boolean(process.env.VERCEL)) {
          this.state.whatsappMeta = {
            ...this.state.whatsappMeta,
            mode: incoming.mode || this.state.whatsappMeta.mode || 'baileys_qr',
            phoneNumber: incoming.phoneNumber || this.state.whatsappMeta.phoneNumber || null,
            pushName: incoming.pushName ?? this.state.whatsappMeta.pushName ?? null,
            connectedAt: incoming.connectedAt || this.state.whatsappMeta.connectedAt || null,
            lastHeartbeatAt:
              incoming.lastHeartbeatAt || this.state.whatsappMeta.lastHeartbeatAt || null,
            activeHostKind:
              incoming.activeHostKind || this.state.whatsappMeta.activeHostKind || null,
          };
        }
      }
    }

    let restoredOrders = 0;
    if (Array.isArray(payload.orders) && payload.orders.length > 0) {
      const mergedMap = new Map<string, OrderRecord>();
      for (const existingOrder of this.state.orders) {
        mergedMap.set(existingOrder.shopifyOrderId || existingOrder.id, existingOrder);
      }
      for (const incomingOrder of payload.orders) {
        if (!incomingOrder || typeof incomingOrder !== 'object') continue;
        if (
          LEGACY_SEED_ORDER_IDS.has(incomingOrder.id) ||
          !isOrderOnOrAfterStartDate(incomingOrder.createdAt, this.state.settings.syncStartDate)
        ) {
          continue;
        }
        const normalizedOrder: OrderRecord = {
          ...incomingOrder,
          events: Array.isArray(incomingOrder.events) ? incomingOrder.events : [],
        };
        const key = normalizedOrder.shopifyOrderId || normalizedOrder.id;
        const prev = mergedMap.get(key);
        mergedMap.set(
          key,
          prev ? mergeProgressedOrderRecords(prev, normalizedOrder) : normalizedOrder
        );
        if (!prev) restoredOrders += 1;
      }
      this.state.orders = Array.from(mergedMap.values()).sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      );
    }

    let restoredProducts = 0;
    if (Array.isArray(payload.products) && payload.products.length > 0) {
      const prodMap = new Map<string, ProductCatalogItem>();
      for (const existingProd of this.getProducts()) {
        prodMap.set(existingProd.shopifyProductId || existingProd.id, existingProd);
      }
      for (const incomingProd of payload.products) {
        if (!incomingProd || typeof incomingProd !== 'object') continue;
        const normalizedProd = this.normalizeProductRecord(incomingProd);
        const key = normalizedProd.shopifyProductId || normalizedProd.id;
        if (!prodMap.has(key)) {
          prodMap.set(key, normalizedProd);
          restoredProducts += 1;
        }
      }
      this.state.products = Array.from(prodMap.values());
    }

    if (Array.isArray(payload.messageLogs) && payload.messageLogs.length > 0) {
      this.state.messageLogs = mergeMessageLogLists(
        this.state.messageLogs || [],
        payload.messageLogs
      );
    }

    this.backfillMessageLogsFromOrders(false);
    this.writeLocalState(this.state);
    return { restoredOrders, restoredProducts, restoredSettings };
  }
}

export const store = new PersistentStore();
