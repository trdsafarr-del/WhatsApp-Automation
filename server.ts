import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  computeOrderMetrics,
  detectHostRuntimeKind,
  extractShopifyTrackingInfo,
  inferInitialPollStatus,
  mergeShopifyTags,
  shouldAutoDispatchPoll,
  shouldAutoMarkDeliveredCodOrderAsPaid,
  shouldAutoSendCancelled,
  shouldAutoSendConfirmed,
  shouldAutoSendDelivered,
  shouldAutoSendOutForDelivery,
  shouldAutoSendTracking,
  shouldPreserveRecentLocalNote,
} from './src/lib/orderRules.js';
import type { AppSettings } from './src/lib/types.js';
import {
  cancelShopifyOrder,
  hasLiveShopifyCredentials,
  markShopifyOrderAsPaid,
  parseShopifyRawOrder,
  testShopifyConnection,
  updateShopifyOrderNote,
  updateShopifyOrderTags,
  verifyShopifyWebhookHmac,
  type ShopifyRawOrder,
} from './server/shopify.js';
import {
  hasDelhiveryCredentials,
  importDelhiveryBillingCsvToOrders,
  syncDelhiveryOrdersNow,
  testDelhiveryConnection,
} from './server/delhivery.js';
import { store } from './server/store.js';
import { registerDashboardAuth } from './server/auth.js';
import { registerGeoSeoRoutes } from './server/geoSeoRoutes.js';
import { registerStorefrontRoutes } from './server/storefront.js';
import { syncShopifyOrdersNow } from './server/sync.js';
import { whatsappManager } from './server/whatsapp.js';
import { registerWhatsAppCloudRoutes } from './server/whatsappCloud.js';

const PORT = Number(process.env.PORT) || 3000;

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

const SERVER_BOOT_MS = Date.now();

// Guard against stray Baileys/WebSocket exceptions crashing the 24/7 Railway container
process.on('uncaughtException', (err) => {
  console.error('[OrderPulse] Uncaught exception (process kept alive):', err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error(
    '[OrderPulse] Unhandled promise rejection (process kept alive):',
    reason instanceof Error ? reason.message : reason
  );
});

async function startServer() {
  // Bound initial cloud hydration to 3.5s so Railway healthcheck never times out on boot
  await Promise.race([
    store.ensureHydrated(true).catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, 3_500)),
  ]);

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    express.json({
      limit: '4mb',
      verify: (req: RawBodyRequest, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  // Protect all admin / dashboard / mutation /api/* routes with password lock (storefront & proxy remain public)
  registerDashboardAuth(app);

  // Healthcheck for Railway & uptime monitors (UptimeRobot / Cron-Job.org 24/7 keep-alive)
  app.get('/api/health', async (_req: Request, res: Response) => {
    await Promise.race([
      store.ensureHydrated().catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 2_500)),
    ]);
    const waState = whatsappManager.getState();
    const sfConfig = store.getStorefrontConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      hostKind: detectHostRuntimeKind(),
      uptimeSeconds: Math.floor((Date.now() - SERVER_BOOT_MS) / 1000),
      whatsappStatus: waState.status,
      lastHeartbeatAt: waState.lastHeartbeatAt,
      volumeMounted: store.isVolumeMounted(),
      cloudSyncEnabled: store.isCloudSyncEnabled(),
      privateAuthCloudBackup: store.isPrivateAuthCloudSyncEnabled(),
      themeEnabled: Boolean(sfConfig.festivalTheme?.enabled),
      timestamp: new Date().toISOString(),
    });
  });

  // Full dashboard snapshot (shared across all devices)
  app.get('/api/dashboard', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    if (hasLiveShopifyCredentials(store.getSettings())) {
      void syncShopifyOrdersNow('auto');
    }
    const orders = store.getOrders();
    store.backfillMessageLogsFromOrders(false);
    res.json({
      orders,
      messageLogs: store.getMessageLogs(),
      whatsapp: whatsappManager.getState(),
      settings: store.getSettings(),
      metrics: computeOrderMetrics(orders),
      products: store.getProducts(),
      storefrontConfig: store.getStorefrontConfig(),
      geoSeoConfig: store.getGeoSeoConfig(),
      cloudSyncEnabled: store.isCloudSyncEnabled(),
      upstashQuotaExceeded: store.isUpstashQuotaExceeded(),
      serverTime: new Date().toISOString(),
    });
  });

  app.get('/api/message-logs', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    store.backfillMessageLogsFromOrders(false);
    res.json({
      ok: true,
      messageLogs: store.getMessageLogs(),
    });
  });

  // Restore server memory from authenticated Google Firebase Firestore backup (keeps Vercel live even if Redis hits quota)
  app.post('/api/sync/restore-from-cloud', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      settings?: Partial<AppSettings>;
      orders?: unknown[];
      products?: unknown[];
      storefrontConfig?: Record<string, unknown>;
      geoSeoConfig?: Record<string, unknown>;
      whatsappMeta?: Record<string, unknown>;
    };
    const result = store.restoreFromCloudBackup({
      settings: body.settings,
      orders: Array.isArray(body.orders) ? (body.orders as Parameters<typeof store.restoreFromCloudBackup>[0]['orders']) : undefined,
      products: Array.isArray(body.products) ? (body.products as Parameters<typeof store.restoreFromCloudBackup>[0]['products']) : undefined,
      storefrontConfig: body.storefrontConfig as Parameters<typeof store.restoreFromCloudBackup>[0]['storefrontConfig'],
      geoSeoConfig: body.geoSeoConfig as Parameters<typeof store.restoreFromCloudBackup>[0]['geoSeoConfig'],
      whatsappMeta: body.whatsappMeta as Parameters<typeof store.restoreFromCloudBackup>[0]['whatsappMeta'],
    });
    const orders = store.getOrders();
    res.json({
      ok: true,
      ...result,
      orders,
      whatsapp: whatsappManager.getState(),
      settings: store.getSettings(),
      metrics: computeOrderMetrics(orders),
      products: store.getProducts(),
      storefrontConfig: store.getStorefrontConfig(),
      geoSeoConfig: store.getGeoSeoConfig(),
    });
  });

  registerStorefrontRoutes(app);
  registerGeoSeoRoutes(app);
  registerWhatsAppCloudRoutes(app, {
    getState: () => whatsappManager.getState(),
    pauseLocalSocketForCloudApi: () => whatsappManager.pauseLocalSocketForCloudApi(),
    applyVoteToOrder: (orderId, selectedOption, channel, preferredReplyJid) =>
      whatsappManager.applyVoteToOrder(orderId, selectedOption, channel, preferredReplyJid),
    flushQueuedOrders: () => whatsappManager.flushQueuedOrders(),
  });

  // WhatsApp QR / Session controls
  app.post('/api/whatsapp/connect', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const mode = req.body?.mode as AppSettings['whatsappMode'] | undefined;
    const fresh = Boolean(req.body?.fresh);
    const state = await whatsappManager.connect(mode, { fresh, waitForQr: true });
    res.json({ whatsapp: state });
  });

  app.post('/api/whatsapp/pairing-code', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const phoneNumber = String(req.body?.phoneNumber || '');
    const state = await whatsappManager.requestPairingCode(phoneNumber);
    res.status(state.lastError ? 400 : 200).json({ whatsapp: state });
  });

  app.post('/api/whatsapp/restart', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const currentMode = store.getWhatsAppMeta().mode;
    const state = await whatsappManager.connect(currentMode, { waitForQr: true });
    res.json({ whatsapp: state });
  });

  app.post('/api/whatsapp/disconnect', async (_req: Request, res: Response) => {
    const state = await whatsappManager.disconnect(true);
    res.json({ whatsapp: state });
  });

  app.post('/api/whatsapp/pause', async (_req: Request, res: Response) => {
    const runtime = detectHostRuntimeKind();
    if (runtime === 'railway' || runtime === 'cloud') {
      res.json({ whatsapp: whatsappManager.getState() });
      return;
    }
    const state = await whatsappManager.disconnect(false);
    res.json({ whatsapp: state });
  });

  // Save Shopify & Poll automation settings
  app.post('/api/settings', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as Partial<AppSettings>;
    const cur = store.getSettings();
    const updated = store.updateSettings({
      shopName: body.shopName ?? cur.shopName,
      shopifyStoreDomain: body.shopifyStoreDomain ?? cur.shopifyStoreDomain,
      shopifyClientId: body.shopifyClientId ?? cur.shopifyClientId,
      shopifyClientSecret: body.shopifyClientSecret ?? cur.shopifyClientSecret,
      shopifyAccessToken: body.shopifyAccessToken ?? cur.shopifyAccessToken,
      shopifyWebhookSecret: body.shopifyWebhookSecret ?? cur.shopifyWebhookSecret,
      whatsappMode: cur.whatsappMode,
      defaultCountryCode: body.defaultCountryCode ?? cur.defaultCountryCode,
      autoSendPollOnNewOrder:
        typeof body.autoSendPollOnNewOrder === 'boolean'
          ? body.autoSendPollOnNewOrder
          : cur.autoSendPollOnNewOrder,
      autoCancelInShopify:
        typeof body.autoCancelInShopify === 'boolean'
          ? body.autoCancelInShopify
          : cur.autoCancelInShopify,
      autoSendTrackingMessage:
        typeof body.autoSendTrackingMessage === 'boolean'
          ? body.autoSendTrackingMessage
          : cur.autoSendTrackingMessage,
      autoSendOrderStatusNotifications:
        typeof body.autoSendOrderStatusNotifications === 'boolean'
          ? body.autoSendOrderStatusNotifications
          : cur.autoSendOrderStatusNotifications ?? true,
      autoSendOutForDeliveryMessage:
        typeof body.autoSendOutForDeliveryMessage === 'boolean'
          ? body.autoSendOutForDeliveryMessage
          : cur.autoSendOutForDeliveryMessage ?? true,
      autoSendDeliveredMessage:
        typeof body.autoSendDeliveredMessage === 'boolean'
          ? body.autoSendDeliveredMessage
          : cur.autoSendDeliveredMessage ?? true,
      pollMessageTemplate: body.pollMessageTemplate ?? cur.pollMessageTemplate,
      confirmOptionLabel: body.confirmOptionLabel ?? cur.confirmOptionLabel,
      cancelOptionLabel: body.cancelOptionLabel ?? cur.cancelOptionLabel,
      waitingTag: body.waitingTag ?? cur.waitingTag,
      confirmTag: body.confirmTag ?? cur.confirmTag,
      cancelTag: body.cancelTag ?? cur.cancelTag,
      confirmReplyMessage: body.confirmReplyMessage ?? cur.confirmReplyMessage,
      cancelReplyMessage: body.cancelReplyMessage ?? cur.cancelReplyMessage,
      trackingMessageTemplate: body.trackingMessageTemplate ?? cur.trackingMessageTemplate,
      outForDeliveryMessageTemplate:
        body.outForDeliveryMessageTemplate ?? cur.outForDeliveryMessageTemplate,
      deliveredMessageTemplate:
        body.deliveredMessageTemplate ?? cur.deliveredMessageTemplate,
      syncStartDate: body.syncStartDate ?? cur.syncStartDate,
      delhiveryApiToken: body.delhiveryApiToken ?? cur.delhiveryApiToken,
      delhiveryPickupPincode: body.delhiveryPickupPincode ?? cur.delhiveryPickupPincode,
      delhiveryBillingMode:
        body.delhiveryBillingMode === 'S' || body.delhiveryBillingMode === 'E'
          ? body.delhiveryBillingMode
          : cur.delhiveryBillingMode,
      delhiveryDefaultWeightGrams:
        typeof body.delhiveryDefaultWeightGrams === 'number' &&
        Number.isFinite(body.delhiveryDefaultWeightGrams)
          ? Math.max(50, body.delhiveryDefaultWeightGrams)
          : cur.delhiveryDefaultWeightGrams,
      cogsPercent:
        typeof body.cogsPercent === 'number' && Number.isFinite(body.cogsPercent)
          ? Math.max(0, Math.min(100, body.cogsPercent))
          : cur.cogsPercent,
      packagingCostPerOrder:
        typeof body.packagingCostPerOrder === 'number' &&
        Number.isFinite(body.packagingCostPerOrder)
          ? Math.max(0, body.packagingCostPerOrder)
          : cur.packagingCostPerOrder,
      fallbackForwardShippingCost:
        typeof body.fallbackForwardShippingCost === 'number' &&
        Number.isFinite(body.fallbackForwardShippingCost)
          ? Math.max(0, body.fallbackForwardShippingCost)
          : cur.fallbackForwardShippingCost,
      fallbackRtoShippingCost:
        typeof body.fallbackRtoShippingCost === 'number' &&
        Number.isFinite(body.fallbackRtoShippingCost)
          ? Math.max(0, body.fallbackRtoShippingCost)
          : cur.fallbackRtoShippingCost,
      fallbackCodFee:
        typeof body.fallbackCodFee === 'number' && Number.isFinite(body.fallbackCodFee)
          ? Math.max(0, body.fallbackCodFee)
          : cur.fallbackCodFee,
      prepaidGatewayPercent:
        typeof body.prepaidGatewayPercent === 'number' &&
        Number.isFinite(body.prepaidGatewayPercent)
          ? Math.max(0, Math.min(25, body.prepaidGatewayPercent))
          : cur.prepaidGatewayPercent,
      marketingCostPerOrder:
        typeof body.marketingCostPerOrder === 'number' &&
        Number.isFinite(body.marketingCostPerOrder)
          ? Math.max(0, body.marketingCostPerOrder)
          : cur.marketingCostPerOrder,
      dailyMetaAdsSpend:
        typeof body.dailyMetaAdsSpend === 'number' &&
        Number.isFinite(body.dailyMetaAdsSpend)
          ? Math.max(0, body.dailyMetaAdsSpend)
          : cur.dailyMetaAdsSpend ?? 1500,
      metaAdsRateHistory: Array.isArray(body.metaAdsRateHistory)
        ? body.metaAdsRateHistory
            .filter(
              (e): e is { effectiveFrom: string; dailySpend: number } =>
                Boolean(e) &&
                typeof e.effectiveFrom === 'string' &&
                /^\d{4}-\d{2}-\d{2}$/.test(e.effectiveFrom.trim()) &&
                typeof e.dailySpend === 'number' &&
                Number.isFinite(e.dailySpend) &&
                e.dailySpend >= 0
            )
            .map((e) => ({
              effectiveFrom: e.effectiveFrom.trim(),
              dailySpend: Math.round(e.dailySpend * 100) / 100,
            }))
        : cur.metaAdsRateHistory,
      deliverySlaDays:
        typeof body.deliverySlaDays === 'number' && Number.isFinite(body.deliverySlaDays)
          ? Math.max(1, Math.min(30, body.deliverySlaDays))
          : cur.deliverySlaDays ?? 4,
      pickupSlaHours:
        typeof body.pickupSlaHours === 'number' && Number.isFinite(body.pickupSlaHours)
          ? Math.max(6, Math.min(168, body.pickupSlaHours))
          : cur.pickupSlaHours ?? 48,
    });
    const tokenChanged =
      typeof body.delhiveryApiToken === 'string' &&
      body.delhiveryApiToken.trim() !== (cur.delhiveryApiToken || '').trim();
    if (tokenChanged && hasDelhiveryCredentials(updated)) {
      void syncDelhiveryOrdersNow(
        store.getOrders(),
        store.getSettings(),
        (order) => store.upsertOrder(order),
        (pin) => store.updateSettings({ delhiveryPickupPincode: pin })
      );
    }
    res.json({ settings: updated });
  });

  // Test Delhivery One API token
  app.post('/api/delhivery/test', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const result = await testDelhiveryConnection(store.getSettings());
    if (result.ok && result.detectedOriginPin && !store.getSettings().delhiveryPickupPincode) {
      store.updateSettings({ delhiveryPickupPincode: result.detectedOriginPin });
    }
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Sync live Delhivery One tracking & shipping/RTO/COD invoice charges
  app.post('/api/delhivery/sync', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const result = await syncDelhiveryOrdersNow(
      store.getOrders(),
      store.getSettings(),
      (order) => store.upsertOrder(order),
      (pin) => store.updateSettings({ delhiveryPickupPincode: pin }),
      async (order, stage) => {
        if (!whatsappManager.isConnected()) return;
        if (stage === 'out_for_delivery') {
          await whatsappManager.dispatchOutForDeliveryMessage(order);
        } else if (stage === 'order_delivered') {
          await whatsappManager.dispatchDeliveredMessage(order);
        }
      }
    );
    await store.flushRemote();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    const orders = store.getOrders();
    res.json({
      ok: true,
      trackedCount: result.trackedCount,
      chargesUpdatedCount: result.chargesUpdatedCount,
      detectedOriginPin: result.detectedOriginPin,
      warning: result.warning,
      settings: store.getSettings(),
      orders,
      metrics: computeOrderMetrics(orders),
    });
  });

  // Import exact per-AWB deductions from Delhivery One Wallet / Passbook / Invoice CSV
  app.post('/api/delhivery/import-csv', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    if (!csvText.trim()) {
      res.status(400).json({ ok: false, error: 'Upload a valid Delhivery One CSV file.' });
      return;
    }
    const result = importDelhiveryBillingCsvToOrders(csvText, store.getOrders(), (order) =>
      store.upsertOrder(order)
    );
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    await store.flushRemote();
    const orders = store.getOrders();
    res.json({
      ok: true,
      updatedCount: result.updatedCount,
      parsedCount: result.parsedCount,
      orders,
      metrics: computeOrderMetrics(orders),
    });
  });

  // Test live Shopify Admin API connection
  app.post('/api/shopify/test', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as { settings?: Partial<AppSettings> };
    if (!hasLiveShopifyCredentials(store.getSettings()) && body.settings) {
      store.restoreFromCloudBackup({ settings: body.settings });
    }
    const result = await testShopifyConnection(store.getSettings());
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Pull recent orders from Shopify Admin API & automatically dispatch polls
  app.post('/api/shopify/sync', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const body = (req.body || {}) as {
      settings?: Partial<AppSettings>;
      orders?: Parameters<typeof store.restoreFromCloudBackup>[0]['orders'];
    };
    if (
      (!hasLiveShopifyCredentials(store.getSettings()) && body.settings) ||
      (store.getOrders().length === 0 && Array.isArray(body.orders) && body.orders.length > 0)
    ) {
      store.restoreFromCloudBackup({
        settings: body.settings,
        orders: Array.isArray(body.orders) ? body.orders : undefined,
      });
    }
    const result = await syncShopifyOrdersNow('manual');
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }

    const orders = store.getOrders();
    res.json({
      ok: true,
      importedCount: result.importedCount,
      dispatchedCount: result.dispatchedCount,
      cancelledInShopifyCount: result.cancelledInShopifyCount,
      orders,
      metrics: computeOrderMetrics(orders),
    });
  });

  // Official Shopify Webhook: orders/create
  app.post('/api/webhooks/shopify/orders-create', async (req: RawBodyRequest, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const hmac = req.header('X-Shopify-Hmac-Sha256');
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const secret = settings.shopifyWebhookSecret || settings.shopifyClientSecret;

    if (!verifyShopifyWebhookHmac(rawBody, hmac, secret)) {
      res.status(401).json({ error: 'Invalid Shopify HMAC signature' });
      return;
    }

    const payload = (req.body || {}) as ShopifyRawOrder;
    if (!payload.id) {
      res.status(400).json({ error: 'Missing Shopify order id' });
      return;
    }

    const existing = store.getOrderByShopifyId(String(payload.id));
    if (existing) {
      res.json({ ok: true, duplicate: true, order: existing });
      return;
    }

    const order = parseShopifyRawOrder(payload, settings);
    store.upsertOrder(order);

    if (shouldAutoDispatchPoll(order, settings)) {
      await whatsappManager.dispatchOrderPoll(order);
    }

    res.status(200).json({ ok: true, order: store.getOrderById(order.id) });
  });

  // Official Shopify Webhook: orders/updated, orders/fulfilled, or orders/cancelled (real-time lifecycle notifications)
  const handleShopifyOrderUpdatedWebhook = async (req: RawBodyRequest, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const hmac = req.header('X-Shopify-Hmac-Sha256');
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const secret = settings.shopifyWebhookSecret || settings.shopifyClientSecret;

    if (!verifyShopifyWebhookHmac(rawBody, hmac, secret)) {
      res.status(401).json({ error: 'Invalid Shopify HMAC signature' });
      return;
    }

    const payload = (req.body || {}) as ShopifyRawOrder;
    if (!payload.id) {
      res.status(400).json({ error: 'Missing Shopify order id' });
      return;
    }

    const tracking = extractShopifyTrackingInfo(payload);
    const parsed = parseShopifyRawOrder(payload, settings);
    const existing = store.getOrderByShopifyId(String(payload.id));

    if (!existing) {
      store.upsertOrder(parsed);
      if (shouldAutoDispatchPoll(parsed, settings)) {
        await whatsappManager.dispatchOrderPoll(parsed);
      }
      if (whatsappManager.isConnected() && shouldAutoSendCancelled(undefined, parsed, settings)) {
        await whatsappManager.dispatchOrderCancelledNotice(parsed);
      } else if (
        whatsappManager.isConnected() &&
        shouldAutoSendConfirmed(undefined, parsed, settings)
      ) {
        await whatsappManager.dispatchOrderConfirmedNotice(parsed);
      }
      if (whatsappManager.isConnected() && shouldAutoSendTracking(undefined, parsed, settings, tracking.fulfilledAt)) {
        await whatsappManager.dispatchTrackingMessage(parsed);
      }
      if (whatsappManager.isConnected() && shouldAutoSendOutForDelivery(undefined, parsed, settings)) {
        await whatsappManager.dispatchOutForDeliveryMessage(parsed);
      }
      if (whatsappManager.isConnected() && shouldAutoSendDelivered(undefined, parsed, settings)) {
        await whatsappManager.dispatchDeliveredMessage(parsed);
      }
      if (hasLiveShopifyCredentials(settings) && shouldAutoMarkDeliveredCodOrderAsPaid(parsed)) {
        const paidRes = await markShopifyOrderAsPaid(settings, parsed.shopifyOrderId, {
          amount: parsed.totalPrice,
          currency: parsed.currency,
        });
        if (paidRes.paid) {
          parsed.financialStatus = 'paid';
          store.upsertOrder(parsed);
          store.appendOrderEvent(parsed.id, {
            actor: 'shopify',
            message: paidRes.alreadyPaid
              ? `Shopify COD order ${parsed.orderNumber} verified already Paid in Shopify`
              : `Shopify COD order ${parsed.orderNumber} auto-marked as Paid (successfully delivered)`,
          });
        }
      }
      await store.flushRemote();
      res.status(200).json({ ok: true, order: store.getOrderById(parsed.id) });
      return;
    }

    const prevSnapshot = {
      trackingUrl: existing.trackingUrl,
      trackingNumber: existing.trackingNumber,
      trackingSentValue: existing.trackingSentValue,
    };
    const prevLifecycleSnapshot = {
      shipmentStatus: existing.shipmentStatus,
      outForDeliverySentAt: existing.outForDeliverySentAt,
      deliveredNoticeSentAt: existing.deliveredNoticeSentAt,
      pollStatus: existing.pollStatus,
      shopifyCancelledAt: existing.shopifyCancelledAt,
      confirmNoticeSentAt: existing.confirmNoticeSentAt,
      cancelNoticeSentAt: existing.cancelNoticeSentAt,
    };
    if (payload.tags !== undefined) existing.shopifyTags = payload.tags;
    if (!shouldPreserveRecentLocalNote(existing) && payload.note !== undefined) {
      existing.orderNote = parsed.orderNote;
    }
    if (parsed.financialStatus) existing.financialStatus = parsed.financialStatus;
    if (parsed.shopifyCancelledAt) {
      existing.shopifyCancelledAt = parsed.shopifyCancelledAt;
      existing.pollStatus = 'cancelled_by_user';
    } else {
      const externalStatus = inferInitialPollStatus(payload, settings);
      if (
        (existing.pollStatus === 'queued' || existing.pollStatus === 'poll_sent') &&
        (externalStatus === 'confirmed' || externalStatus === 'cancelled_by_user')
      ) {
        existing.pollStatus = externalStatus;
      }
    }
    existing.fulfillmentStatus = parsed.fulfillmentStatus ?? null;
    existing.shipmentStatus = parsed.shipmentStatus ?? null;
    existing.shopifyShipmentSyncedAt = new Date().toISOString();
    if ((parsed.shipmentStatus || '').trim().toLowerCase() !== 'delivered') {
      existing.deliveredAt = null;
    } else if (!existing.deliveredAt) {
      existing.deliveredAt = parsed.deliveredAt || parsed.fulfilledAt || new Date().toISOString();
    }
    if (parsed.fulfilledAt) existing.fulfilledAt = parsed.fulfilledAt;
    if (parsed.trackingUrl) existing.trackingUrl = parsed.trackingUrl;
    if (parsed.trackingNumber) existing.trackingNumber = parsed.trackingNumber;
    if (parsed.trackingCompany) existing.trackingCompany = parsed.trackingCompany;
    store.upsertOrder(existing);

    if (whatsappManager.isConnected() && shouldAutoDispatchPoll(existing, settings)) {
      await whatsappManager.dispatchOrderPoll(existing);
    }

    if (
      whatsappManager.isConnected() &&
      shouldAutoSendCancelled(prevLifecycleSnapshot, existing, settings)
    ) {
      await whatsappManager.dispatchOrderCancelledNotice(existing);
    } else if (
      whatsappManager.isConnected() &&
      shouldAutoSendConfirmed(prevLifecycleSnapshot, existing, settings)
    ) {
      await whatsappManager.dispatchOrderConfirmedNotice(existing);
    }

    if (
      whatsappManager.isConnected() &&
      shouldAutoSendTracking(prevSnapshot, existing, settings, tracking.fulfilledAt)
    ) {
      await whatsappManager.dispatchTrackingMessage(existing);
    }

    if (
      whatsappManager.isConnected() &&
      shouldAutoSendOutForDelivery(prevLifecycleSnapshot, existing, settings)
    ) {
      await whatsappManager.dispatchOutForDeliveryMessage(existing);
    }

    if (
      whatsappManager.isConnected() &&
      shouldAutoSendDelivered(prevLifecycleSnapshot, existing, settings)
    ) {
      await whatsappManager.dispatchDeliveredMessage(existing);
    }

    if (hasLiveShopifyCredentials(settings) && shouldAutoMarkDeliveredCodOrderAsPaid(existing)) {
      const paidRes = await markShopifyOrderAsPaid(settings, existing.shopifyOrderId, {
        amount: existing.totalPrice,
        currency: existing.currency,
      });
      if (paidRes.paid) {
        existing.financialStatus = 'paid';
        store.upsertOrder(existing);
        store.appendOrderEvent(existing.id, {
          actor: 'shopify',
          message: paidRes.alreadyPaid
            ? `Shopify COD order ${existing.orderNumber} verified already Paid in Shopify`
            : `Shopify COD order ${existing.orderNumber} auto-marked as Paid (successfully delivered)`,
        });
      }
    }

    await store.flushRemote();
    res.status(200).json({ ok: true, order: store.getOrderById(existing.id) });
  };

  app.post('/api/webhooks/shopify/orders-updated', handleShopifyOrderUpdatedWebhook);
  app.post('/api/webhooks/shopify/orders-cancelled', handleShopifyOrderUpdatedWebhook);

  // Resend WhatsApp Poll for an order
  app.post('/api/orders/:id/resend-poll', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const order = store.getOrderById(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    const updated = await whatsappManager.dispatchOrderPoll(order, { forceManual: true });
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      order: updated,
      orders: allOrders,
      messageLogs: store.getMessageLogs(),
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Send / Resend Tracking Link on WhatsApp for an order
  app.post('/api/orders/:id/send-tracking', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const order = store.getOrderById(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (!order.trackingUrl && !order.trackingNumber) {
      res.status(400).json({ error: 'No tracking link or tracking number found on this order yet.' });
      return;
    }
    const updated = await whatsappManager.dispatchTrackingMessage(order, { forceManual: true });
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      order: updated,
      orders: allOrders,
      messageLogs: store.getMessageLogs(),
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Manual tag override for an order
  app.post('/api/orders/:id/vote', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const option = String(req.body?.option || '');
    const reason = req.body?.reason ? String(req.body.reason).trim() : undefined;
    const updated = await whatsappManager.applyVoteToOrder(
      String(req.params.id),
      option,
      'manual',
      undefined,
      reason
    );
    if (!updated) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      order: updated,
      orders: allOrders,
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Explicitly cancel an order in Shopify (GraphQL orderCancel + REST fallback) & ensure cancel tag
  app.post('/api/orders/:id/cancel-shopify', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const order = store.getOrderById(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const settings = store.getSettings();
    const refund = Boolean(req.body?.refund);
    const reason = String(req.body?.reason || '').trim();
    const staffReason = reason || 'Manual cancellation from OrderPulse dashboard';
    const cancelRes = await cancelShopifyOrder(settings, order.shopifyOrderId, {
      restock: true,
      refund,
      notifyCustomer: false,
      staffNote: `Cancelled in Shopify from OrderPulse dashboard. Reason: ${staffReason}`,
    });

    const cancelTag = settings.cancelTag || 'cancelled by user';
    const nextTags = mergeShopifyTags(order.shopifyTags, cancelTag, [
      settings.confirmTag || 'confirm',
      settings.waitingTag || 'waiting for confirmation',
    ]);
    if (nextTags !== order.shopifyTags && hasLiveShopifyCredentials(settings)) {
      await updateShopifyOrderTags(settings, order.shopifyOrderId, nextTags, false);
      order.shopifyTags = nextTags;
    } else {
      order.shopifyTags = nextTags;
    }

    order.pollStatus = 'cancelled_by_user';
    order.shopifyCancelledAt = cancelRes.cancelled
      ? order.shopifyCancelledAt || new Date().toISOString()
      : order.shopifyCancelledAt;
    order.respondedAt = order.respondedAt || new Date().toISOString();
    order.responseChannel = order.responseChannel || 'manual';
    order.cancellationReason = staffReason;
    order.shopifySynced = cancelRes.cancelled || !hasLiveShopifyCredentials(settings);
    store.upsertOrder(order);

    store.appendOrderEvent(order.id, {
      actor: 'shopify',
      message: cancelRes.cancelled
        ? (cancelRes.alreadyCancelled
          ? `Shopify order ${order.orderNumber} verified already cancelled in Shopify`
          : `Shopify order ${order.orderNumber} cancelled in Shopify. Reason: ${staffReason}`)
        : `Order #${order.orderNumber} cancelled locally (Shopify sync notice: ${cancelRes.error || 'Shopify credentials not configured or order not in Shopify'})`,
    });

    if (whatsappManager.isConnected() && settings.autoSendOrderStatusNotifications !== false) {
      await whatsappManager.dispatchOrderCancelledNotice(order);
    }

    await store.flushRemote();
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      cancelledInShopify: cancelRes.cancelled,
      alreadyCancelled: Boolean(cancelRes.alreadyCancelled),
      shopifyError: cancelRes.error,
      order: store.getOrderById(order.id),
      orders: allOrders,
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Save order remark & sync directly into Shopify Admin Order Notes
  app.post('/api/orders/:id/remark', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const order = store.getOrderById(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const rawRemark = typeof req.body?.remark === 'string'
      ? req.body.remark
      : typeof req.body?.note === 'string'
        ? req.body.note
        : '';
    const cleanRemark = rawRemark.trim();

    order.orderNote = cleanRemark;
    order.noteUpdatedAt = new Date().toISOString();
    store.upsertOrder(order);

    const settings = store.getSettings();
    const shopifyResult = await updateShopifyOrderNote(
      settings,
      order.shopifyOrderId,
      cleanRemark
    );

    if (shopifyResult.synced) {
      order.shopifySynced = true;
      store.upsertOrder(order);
    }

    const preview = cleanRemark.length > 100 ? `${cleanRemark.slice(0, 100)}…` : cleanRemark;
    store.appendOrderEvent(order.id, {
      actor: 'system',
      message: cleanRemark
        ? shopifyResult.synced
          ? `Remark saved & synced to Shopify Notes: "${preview}"`
          : `Remark saved locally${shopifyResult.error ? ` (Shopify Notes sync issue: ${shopifyResult.error})` : ''}: "${preview}"`
        : shopifyResult.synced
          ? 'Order remark cleared in dashboard & Shopify Notes'
          : `Order remark cleared locally${shopifyResult.error ? ` (Shopify Notes sync issue: ${shopifyResult.error})` : ''}`,
    });

    await store.flushRemote();
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      shopifySynced: shopifyResult.synced,
      shopifyError: shopifyResult.error,
      order: store.getOrderById(order.id),
      orders: allOrders,
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Mark / undo COD payment remittance settlement for an order
  app.post('/api/orders/:id/settle', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const order = store.getOrderById(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const settled = req.body?.settled !== false;
    const reference =
      typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';
    const amountRaw = Number(req.body?.amount);
    const defaultVal = Number.parseFloat(order.totalPrice || '0') || 0;

    if (settled) {
      order.settlementStatus = 'settled';
      order.settledAmount =
        Number.isFinite(amountRaw) && amountRaw > 0 ? amountRaw : defaultVal;
      order.settledAt = new Date().toISOString();
      order.settlementReference = reference || order.settlementReference || 'Manual Bank Settlement';
      store.appendOrderEvent(order.id, {
        actor: 'system',
        message: `Payment marked settled (${order.currency} ${order.settledAmount}${reference ? ` · UTR: ${reference}` : ''})`,
      });
    } else {
      order.settlementStatus = 'pending_remittance';
      order.settledAmount = null;
      order.settledAt = null;
      order.settlementReference = null;
      store.appendOrderEvent(order.id, {
        actor: 'system',
        message: 'Payment settlement status reverted to Pending COD Remittance',
      });
    }

    store.upsertOrder(order);
    await store.flushRemote();
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      order: store.getOrderById(order.id),
      orders: allOrders,
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Bulk mark COD orders as settled with shared UTR / remittance ref
  app.post('/api/orders/settle-bulk', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const orderIds = Array.isArray(req.body?.orderIds)
      ? req.body.orderIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    const reference =
      typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';
    const nowIso = new Date().toISOString();
    let updatedCount = 0;

    for (const id of orderIds) {
      const order = store.getOrderById(id);
      if (!order) continue;
      const val = Number.parseFloat(order.totalPrice || '0') || 0;
      order.settlementStatus = 'settled';
      order.settledAmount = val;
      order.settledAt = nowIso;
      order.settlementReference = reference || 'Bulk Bank Settlement';
      store.upsertOrder(order);
      store.appendOrderEvent(order.id, {
        actor: 'system',
        message: `COD Remittance settled (${order.currency} ${val}${reference ? ` · UTR: ${reference}` : ''})`,
      });
      updatedCount += 1;
    }

    await store.flushRemote();
    const allOrders = store.getOrders();
    res.json({
      ok: true,
      updatedCount,
      orders: allOrders,
      metrics: computeOrderMetrics(allOrders),
    });
  });

  // Frontend Vite middleware (dev) or static dist (production)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // 24/7 automatic Shopify order sync on boot + every 30s so new orders are picked up even without webhooks
  if (!process.env.VERCEL) {
    setTimeout(() => {
      if (hasLiveShopifyCredentials(store.getSettings())) {
        void syncShopifyOrdersNow('auto');
      } else if (whatsappManager.isConnected()) {
        void whatsappManager.flushQueuedOrders();
      }
    }, 2_000);
    setInterval(() => {
      if (hasLiveShopifyCredentials(store.getSettings())) {
        void syncShopifyOrdersNow('auto');
      } else if (whatsappManager.isConnected()) {
        void whatsappManager.flushQueuedOrders();
      }
    }, 30_000);

    // 4-minute self-keepalive on Railway public domain so inbound HTTP activity stays continuous 24/7
    const railwayPublicDomain = (process.env.RAILWAY_PUBLIC_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (railwayPublicDomain) {
      const keepAliveUrl = `https://${railwayPublicDomain}/api/health`;
      setInterval(() => {
        fetch(keepAliveUrl, { signal: AbortSignal.timeout(4_500) }).catch(() => {
          // Non-fatal keepalive ping error
        });
      }, 4 * 60 * 1000).unref?.();
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`OrderPulse server running on http://0.0.0.0:${PORT}`);
  });

  const handleShutdown = async () => {
    // Allow up to 8s (Railway sends SIGKILL at 10s) so WhatsApp auth backup & cloud sync flush cleanly
    const forceExitTimer = setTimeout(() => process.exit(0), 8_000);
    forceExitTimer.unref();
    try {
      await whatsappManager.shutdownGracefully();
      await store.flushRemote();
    } catch {
      // Ignore shutdown flush errors
    }
    server.close(() => {
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => {
    void handleShutdown();
  });
  process.once('SIGINT', () => {
    void handleShutdown();
  });
}

startServer();
