import type { FestivalThemeConfig } from './festivalThemes.js';

export type { FestivalThemeConfig };

export type PollStatus =
  | 'queued'
  | 'poll_sent'
  | 'confirmed'
  | 'cancelled_by_user'
  | 'failed';

export type WhatsAppConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'error';

export type WhatsAppEngineMode = 'baileys_qr' | 'cloud_api';

export type WhatsAppTemplateKey =
  | 'order_confirm_poll'
  | 'order_confirmed'
  | 'order_cancelled'
  | 'order_shipped'
  | 'out_for_delivery'
  | 'order_delivered';

export type MetaTemplateApprovalStatus =
  | 'APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'NOT_SUBMITTED';

export interface MetaTemplateStatusRecord {
  key: WhatsAppTemplateKey;
  metaName: string;
  metaId?: string | null;
  status: MetaTemplateApprovalStatus;
  category?: string;
  language: string;
  rejectedReason?: string | null;
  updatedAt: string;
}

export interface OrderEvent {
  id: string;
  timestamp: string;
  actor: 'shopify' | 'whatsapp' | 'customer' | 'system' | 'admin';
  message: string;
}

export type WhatsAppMessageStage = WhatsAppTemplateKey;

export type WhatsAppMessageLogStatus =
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'skipped_duplicate';

export interface WhatsAppMessageLog {
  id: string;
  dedupeKey: string;
  orderId: string;
  shopifyOrderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  stage: WhatsAppMessageStage;
  stageLabel: string;
  channel: 'cloud_api' | 'baileys_qr';
  templateName?: string | null;
  messagePreview: string;
  whatsappMessageId?: string | null;
  status: WhatsAppMessageLogStatus;
  error?: string | null;
  sentAt: string;
  updatedAt: string;
  source?: 'auto' | 'manual' | 'backfill';
}

export interface OrderRecord {
  id: string;
  shopifyOrderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  totalPrice: string;
  currency: string;
  lineItemsSummary: string;
  financialStatus: string;
  fulfillmentStatus?: string | null;
  shipmentStatus?: string | null;
  shopifyShipmentSyncedAt?: string | null;
  fulfilledAt?: string | null;
  shopifyCancelledAt?: string | null;
  cancellationReason?: string | null;
  paymentMethod?: string;
  deliverySummary?: string;
  destinationPincode?: string;
  orderWeightGrams?: number;
  orderNote?: string;
  noteUpdatedAt?: string | null;
  trackingNumber?: string;
  trackingUrl?: string;
  trackingCompany?: string;
  trackingSentAt?: string | null;
  trackingSentValue?: string | null;
  delhiveryShippingCost?: number | null;
  delhiveryCodFee?: number | null;
  delhiveryRtoCost?: number | null;
  delhiveryChargeSource?: 'delhivery_api' | 'delhivery_wallet' | 'estimated' | null;
  delhiveryChargedWeightGrams?: number | null;
  delhiveryLastSyncedAt?: string | null;
  settlementStatus?: 'settled' | 'pending_remittance' | 'in_transit' | 'no_payout' | null;
  settledAmount?: number | null;
  settledAt?: string | null;
  settlementReference?: string | null;
  pickedUpAt?: string | null;
  expectedDeliveryAt?: string | null;
  deliveredAt?: string | null;
  deliveryAttemptsCount?: number | null;
  lastCourierScanLocation?: string | null;
  lastCourierScanRemark?: string | null;
  lastCourierScanAt?: string | null;
  shopifyTags: string;
  pollStatus: PollStatus;
  whatsappMessageId: string | null;
  whatsappTargetJid?: string | null;
  whatsappDeliveryStatus?: 'sent' | 'delivered' | 'read' | 'failed' | null;
  whatsappDeliveryError?: string | null;
  confirmNoticeSentAt?: string | null;
  cancelNoticeSentAt?: string | null;
  outForDeliverySentAt?: string | null;
  deliveredNoticeSentAt?: string | null;
  pollQuestion: string;
  pollSentAt: string | null;
  respondedAt: string | null;
  responseChannel: 'whatsapp_poll' | 'whatsapp_text' | 'manual' | null;
  shopifySynced: boolean;
  createdAt: string;
  events: OrderEvent[];
}

export interface MetaAdsRateEntry {
  effectiveFrom: string; // YYYY-MM-DD (IST), inclusive
  dailySpend: number;
}

export interface AppSettings {
  shopName: string;
  shopifyStoreDomain: string;
  shopifyClientId: string;
  shopifyClientSecret: string;
  shopifyAccessToken: string;
  shopifyWebhookSecret: string;
  whatsappMode: WhatsAppEngineMode;
  whatsappCloudPhoneNumberId?: string;
  whatsappCloudWabaId?: string;
  whatsappCloudAccessToken?: string;
  whatsappCloudVerifyToken?: string;
  whatsappCloudAppSecret?: string;
  whatsappCloudApiVersion?: string;
  whatsappCloudTemplateName?: string;
  whatsappCloudTemplateLanguage?: string;
  whatsappCloudVerifiedName?: string;
  whatsappCloudDisplayPhone?: string;
  whatsappCloudQualityRating?: string;
  whatsappCloudExplicitlyDisabled?: boolean;
  whatsappCloudTemplateStatuses?: Partial<
    Record<WhatsAppTemplateKey, MetaTemplateStatusRecord>
  >;
  whatsappCloudWebhookVerifiedAt?: string | null;
  whatsappCloudWebhookVerifiedUrl?: string | null;
  whatsappCloudWebhookLastEventAt?: string | null;
  whatsappCloudWebhookLastEventUrl?: string | null;
  whatsappCloudWebhookLastEventType?: string | null;
  defaultCountryCode: string;
  autoSendPollOnNewOrder: boolean;
  autoCancelInShopify: boolean;
  autoSendTrackingMessage: boolean;
  autoSendOrderStatusNotifications?: boolean;
  autoSendOutForDeliveryMessage?: boolean;
  autoSendDeliveredMessage?: boolean;
  pollMessageTemplate: string;
  confirmOptionLabel: string;
  cancelOptionLabel: string;
  waitingTag: string;
  confirmTag: string;
  cancelTag: string;
  confirmReplyMessage: string;
  cancelReplyMessage: string;
  trackingMessageTemplate: string;
  outForDeliveryMessageTemplate?: string;
  deliveredMessageTemplate?: string;
  syncStartDate: string;
  delhiveryApiToken: string;
  delhiveryPickupPincode: string;
  delhiveryBillingMode: 'E' | 'S';
  delhiveryDefaultWeightGrams: number;
  cogsPercent: number;
  packagingCostPerOrder: number;
  fallbackForwardShippingCost: number;
  fallbackRtoShippingCost: number;
  fallbackCodFee: number;
  prepaidGatewayPercent: number;
  marketingCostPerOrder: number;
  dailyMetaAdsSpend?: number;
  metaAdsRateHistory?: MetaAdsRateEntry[];
  deliverySlaDays?: number;
  pickupSlaHours?: number;
}

export interface WhatsAppState {
  status: WhatsAppConnectionStatus;
  mode: WhatsAppEngineMode;
  phoneNumber: string | null;
  pushName: string | null;
  qrDataUrl: string | null;
  qrRaw: string | null;
  pairingCode?: string | null;
  isServerless?: boolean;
  connectedAt: string | null;
  lastHeartbeatAt: string | null;
  reconnectCount: number;
  sessionPersisted: boolean;
  cloudAuthBackupEnabled?: boolean;
  volumeMounted?: boolean;
  uptimeSeconds?: number;
  remoteSessionActive?: boolean;
  activeHostKind?: string | null;
  hostKind?: string | null;
  cloudApiConfigured?: boolean;
  cloudPhoneNumberId?: string | null;
  cloudWabaId?: string | null;
  cloudVerifiedName?: string | null;
  cloudDisplayPhone?: string | null;
  cloudQualityRating?: string | null;
  cloudApiVersion?: string | null;
  cloudVerifyToken?: string | null;
  cloudHasAppSecret?: boolean;
  cloudTemplateName?: string | null;
  cloudTemplateLanguage?: string | null;
  cloudTemplateStatuses?: Partial<
    Record<WhatsAppTemplateKey, MetaTemplateStatusRecord>
  >;
  cloudWebhookVerified?: boolean;
  cloudWebhookVerifiedAt?: string | null;
  cloudWebhookVerifiedUrl?: string | null;
  cloudWebhookLastEventAt?: string | null;
  cloudWebhookLastEventUrl?: string | null;
  cloudWebhookLastEventType?: string | null;
  lastError: string | null;
}

export interface OrderMetrics {
  totalOrders: number;
  pendingPolls: number;
  confirmedCount: number;
  cancelledCount: number;
  confirmationRate: number;
  avgResponseMinutes: number | null;
}

export type PincodeRuleMode = 'all_india' | 'allow_list' | 'block_list';

export interface ProductCatalogItem {
  id: string;
  shopifyProductId: string;
  title: string;
  handle: string;
  status: 'active' | 'draft' | 'archived';
  productType: string;
  vendor: string;
  imageUrl: string;
  imageAlt: string;
  price: string;
  currency: string;
  seoTitle: string;
  seoDescription: string;
  tags: string;
  pincodeMode: PincodeRuleMode;
  allowedPincodes: string[];
  blockedPincodes: string[];
  allowCod: boolean;
  estimatedDeliveryDays: number | null;
  updatedAt: string;
  shopifySyncedAt?: string | null;
}

export interface StorefrontConfig {
  pincodeGateEnabled: boolean;
  autoDetectPincode: boolean;
  hideUnavailableProducts: boolean;
  showDeliveryEstimateOnPdp: boolean;
  defaultDeliveryDays: number;
  pincodePromptTitle: string;
  unavailableBadgeText: string;
  seoTitleTemplate: string;
  seoDescriptionTemplate: string;
  enableJsonLdSchema: boolean;
  storefrontAppUrl: string;
  festivalTheme?: FestivalThemeConfig;
}

export interface PincodeAutoDetectResult {
  ok: boolean;
  detected: boolean;
  pincode: string;
  city: string;
  state: string;
  source: 'vercel_edge' | 'ip_geo' | 'gps_nominatim' | 'india_post' | 'none';
  reason?: string;
}

export interface DelhiveryServiceabilityResult {
  pincode: string;
  serviceable: boolean;
  codAvailable: boolean;
  prepaidAvailable: boolean;
  pickupAvailable: boolean;
  city: string;
  state: string;
  remarks: string;
  source: 'delhivery_api' | 'rules_only';
}

export interface GeoZoneHub {
  id: string;
  name: string;
  slug: string;
  pincode: string;
  lat: number;
  lng: number;
  radiusKm: number;
  enabled: boolean;
}

export interface GeoLocality {
  id: string;
  name: string;
  slug: string;
  pincode: string;
  lat: number;
  lng: number;
  areaType?: 'sector' | 'colony' | 'society' | 'landmark';
}

export interface GeoCakeCategory {
  id: string;
  name: string;
  slug: string;
  keywords: string[];
  matchTerms: string[];
  enabled: boolean;
}

export interface GeoIntentModifier {
  id: string;
  label: string;
  slug: string;
  shortDesc: string;
  enabled: boolean;
}

export interface GeoSeoConfig {
  enabled: boolean;
  primaryWebsiteUrl: string;
  brandName: string;
  cityName: string;
  stateName: string;
  combineAllHubsIntoSingleZone: boolean;
  includeTier2Matrix: boolean;
  includeTier3Matrix: boolean;
  injectStorefrontGeoSchema: boolean;
  shopifyProxyPrefix?: string;
  showStorefrontZoneFooter?: boolean;
  hubs: GeoZoneHub[];
  localities: GeoLocality[];
  categories: GeoCakeCategory[];
  modifiers: GeoIntentModifier[];
  updatedAt: string;
}

export interface DashboardPayload {
  orders: OrderRecord[];
  messageLogs?: WhatsAppMessageLog[];
  whatsapp: WhatsAppState;
  settings: AppSettings;
  metrics: OrderMetrics;
  products?: ProductCatalogItem[];
  storefrontConfig?: StorefrontConfig;
  geoSeoConfig?: GeoSeoConfig;
  cloudSyncEnabled?: boolean;
  upstashQuotaExceeded?: boolean;
  serverTime: string;
}

