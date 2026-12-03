import type {
  AppSettings,
  MetaTemplateApprovalStatus,
  OrderRecord,
  WhatsAppTemplateKey,
} from './types.js';

export interface MetaTemplateDefinition {
  key: WhatsAppTemplateKey;
  metaName: string;
  title: string;
  stageBadge: string;
  description: string;
  category: 'UTILITY';
  bodyText: string;
  variableLabels: string[];
  sampleValues: string[];
  buttons?: Array<{ type: 'QUICK_REPLY'; text: string }>;
  settingsToggleKey:
    | 'autoSendPollOnNewOrder'
    | 'autoSendOrderStatusNotifications'
    | 'autoSendTrackingMessage'
    | 'autoSendOutForDeliveryMessage'
    | 'autoSendDeliveredMessage';
  forNewCustomers: boolean;
}

export const META_TEMPLATE_CATALOG: MetaTemplateDefinition[] = [
  {
    key: 'order_confirm_poll',
    metaName: 'orderpulse_order_confirm_poll',
    title: 'Order Confirmation Poll (New Customer)',
    stageBadge: 'Stage 1 · New Order Poll',
    description:
      'Sent automatically when a new order arrives. Includes tap-to-reply Confirm Order & Cancel Order buttons that track and tag the exact order in Shopify.',
    category: 'UTILITY',
    bodyText:
      'Hi {{1}}, thank you for placing order {{2}} worth {{3}} for {{4}} with {{5}}. Please tap an option below to confirm or cancel your order so we can process it right away.',
    variableLabels: [
      'Customer Name',
      'Order Number',
      'Order Total',
      'Items Summary',
      'Shop Name',
    ],
    sampleValues: [
      'Rahul Sharma',
      '#1042',
      'INR 799',
      '1x Chocolate Truffle Cake',
      'Broomies Bakery',
    ],
    buttons: [
      { type: 'QUICK_REPLY', text: 'Confirm Order' },
      { type: 'QUICK_REPLY', text: 'Cancel Order' },
    ],
    settingsToggleKey: 'autoSendPollOnNewOrder',
    forNewCustomers: true,
  },
  {
    key: 'order_confirmed',
    metaName: 'orderpulse_order_confirmed',
    title: 'Order Confirmed Update',
    stageBadge: 'Stage 2 · Confirmed',
    description:
      'Sent when a customer taps Confirm Order or when you mark an order confirmed from your dashboard.',
    category: 'UTILITY',
    bodyText:
      'Hi {{1}}, your order {{2}} worth {{3}} with {{4}} is confirmed. We are preparing your order for dispatch and will share tracking details soon.',
    variableLabels: ['Customer Name', 'Order Number', 'Order Total', 'Shop Name'],
    sampleValues: ['Rahul Sharma', '#1042', 'INR 799', 'Broomies Bakery'],
    settingsToggleKey: 'autoSendOrderStatusNotifications',
    forNewCustomers: true,
  },
  {
    key: 'order_cancelled',
    metaName: 'orderpulse_order_cancelled',
    title: 'Order Cancelled Update',
    stageBadge: 'Stage 2 · Cancelled',
    description:
      'Sent when a customer cancels via poll/reply or when an order is cancelled from the dashboard.',
    category: 'UTILITY',
    bodyText:
      'Hi {{1}}, your order {{2}} with {{3}} has been cancelled as requested. Please reply to this message if you need any assistance or wish to reorder.',
    variableLabels: ['Customer Name', 'Order Number', 'Shop Name'],
    sampleValues: ['Rahul Sharma', '#1042', 'Broomies Bakery'],
    settingsToggleKey: 'autoSendOrderStatusNotifications',
    forNewCustomers: true,
  },
  {
    key: 'order_shipped',
    metaName: 'orderpulse_order_shipped',
    title: 'Order Shipped & Live Tracking',
    stageBadge: 'Stage 3 · Dispatched',
    description:
      'Sent automatically as soon as your order is fulfilled with an AWB / tracking number from Shopify or Delhivery.',
    category: 'UTILITY',
    bodyText:
      'Hi {{1}}, your order {{2}} from {{3}} has been shipped via {{4}}. Tracking ID: {{5}}. You can track your shipment here: {{6}}. Thank you for shopping with us.',
    variableLabels: [
      'Customer Name',
      'Order Number',
      'Shop Name',
      'Courier Partner',
      'AWB / Tracking ID',
      'Tracking Link',
    ],
    sampleValues: [
      'Rahul Sharma',
      '#1042',
      'Broomies Bakery',
      'Delhivery',
      '1490876543210',
      'https://www.delhivery.com/track/package/1490876543210',
    ],
    settingsToggleKey: 'autoSendTrackingMessage',
    forNewCustomers: true,
  },
  {
    key: 'out_for_delivery',
    metaName: 'orderpulse_out_for_delivery',
    title: 'Out for Delivery Alert',
    stageBadge: 'Stage 4 · Out for Delivery',
    description:
      'Sent automatically when Shopify / courier tracking updates to Out for Delivery so customers are ready to receive COD/prepaid parcels.',
    category: 'UTILITY',
    bodyText:
      'Hi {{1}}, your order {{2}} from {{3}} is out for delivery today via {{4}} (Tracking ID: {{5}}). Please keep your phone available to receive your parcel.',
    variableLabels: [
      'Customer Name',
      'Order Number',
      'Shop Name',
      'Courier Partner',
      'AWB / Tracking ID',
    ],
    sampleValues: [
      'Rahul Sharma',
      '#1042',
      'Broomies Bakery',
      'Delhivery',
      '1490876543210',
    ],
    settingsToggleKey: 'autoSendOutForDeliveryMessage',
    forNewCustomers: true,
  },
  {
    key: 'order_delivered',
    metaName: 'orderpulse_order_delivered',
    title: 'Order Delivered Confirmation',
    stageBadge: 'Stage 5 · Delivered',
    description:
      'Sent automatically when your order status changes to Delivered in Shopify.',
    category: 'UTILITY',
    bodyText:
      'Hi {{1}}, your order {{2}} from {{3}} has been delivered. Thank you for shopping with us! Reply to this message anytime if you need any help with your order.',
    variableLabels: ['Customer Name', 'Order Number', 'Shop Name'],
    sampleValues: ['Rahul Sharma', '#1042', 'Broomies Bakery'],
    settingsToggleKey: 'autoSendDeliveredMessage',
    forNewCustomers: true,
  },
];

export const META_TEMPLATE_BY_KEY: Record<WhatsAppTemplateKey, MetaTemplateDefinition> =
  META_TEMPLATE_CATALOG.reduce(
    (acc, item) => {
      acc[item.key] = item;
      return acc;
    },
    {} as Record<WhatsAppTemplateKey, MetaTemplateDefinition>
  );

export function sanitizeMetaTemplateLanguage(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (/^[a-z]{2}(_[A-Z]{2})?$/.test(clean)) return clean;
  return 'en';
}

/**
 * Meta Cloud API rejects empty template parameters, tabs, newlines, or >4 consecutive spaces (#132018).
 * This normalizes every variable safely so dispatches never fail due to formatting.
 */
export function sanitizeMetaTemplateParam(
  raw: string | undefined | null,
  fallback: string,
  maxLen = 160
): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const value = cleaned || fallback;
  return value.slice(0, maxLen).trim() || fallback;
}

/**
 * Builds the Meta Graph API POST /{WABA_ID}/message_templates creation payload.
 */
export function buildMetaCreateTemplatePayload(
  def: MetaTemplateDefinition,
  options?: {
    language?: string;
    shopName?: string;
    confirmButtonLabel?: string;
    cancelButtonLabel?: string;
  }
): Record<string, unknown> {
  const language = sanitizeMetaTemplateLanguage(options?.language);
  const shopSample = sanitizeMetaTemplateParam(options?.shopName, 'Broomies Bakery', 50);

  const sampleValues = def.sampleValues.map((val, idx) =>
    def.variableLabels[idx] === 'Shop Name' ? shopSample : val
  );

  const components: Array<Record<string, unknown>> = [
    {
      type: 'BODY',
      text: def.bodyText,
      example: {
        body_text: [sampleValues],
      },
    },
  ];

  if (def.buttons && def.buttons.length > 0) {
    const confirmText = sanitizeMetaTemplateParam(
      options?.confirmButtonLabel,
      def.buttons[0]?.text || 'Confirm Order',
      25
    );
    const cancelText = sanitizeMetaTemplateParam(
      options?.cancelButtonLabel,
      def.buttons[1]?.text || 'Cancel Order',
      25
    );
    components.push({
      type: 'BUTTONS',
      buttons: [
        { type: 'QUICK_REPLY', text: confirmText },
        { type: 'QUICK_REPLY', text: cancelText },
      ],
    });
  }

  return {
    name: def.metaName,
    language,
    category: def.category,
    components,
  };
}

/**
 * Builds the Meta Cloud API `components` body parameters array for a specific order & template key.
 */
export function buildMetaTemplateSendParameters(
  key: WhatsAppTemplateKey,
  order: Pick<
    OrderRecord,
    | 'id'
    | 'customerName'
    | 'orderNumber'
    | 'totalPrice'
    | 'currency'
    | 'lineItemsSummary'
    | 'trackingCompany'
    | 'trackingNumber'
    | 'trackingUrl'
  >,
  settings: Pick<AppSettings, 'shopName'>
): Array<{ type: 'text'; text: string }> {
  const customerName = sanitizeMetaTemplateParam(order.customerName, 'Customer', 60);
  const orderNumber = sanitizeMetaTemplateParam(order.orderNumber || order.id, '#Order', 40);
  const totalPrice = sanitizeMetaTemplateParam(
    `${order.currency || 'INR'} ${order.totalPrice || '0'}`,
    'INR 0',
    40
  );
  const itemsSummary = sanitizeMetaTemplateParam(order.lineItemsSummary, 'Your items', 160);
  const shopName = sanitizeMetaTemplateParam(settings.shopName, 'Our Store', 60);
  const courier = sanitizeMetaTemplateParam(order.trackingCompany, 'Our Courier Partner', 50);
  const trackingId = sanitizeMetaTemplateParam(order.trackingNumber, 'Updating shortly', 60);
  const trackingLink = sanitizeMetaTemplateParam(
    order.trackingUrl || (order.trackingNumber ? `AWB ${order.trackingNumber}` : ''),
    'Shared in order email',
    200
  );

  const valuesByKey: Record<WhatsAppTemplateKey, string[]> = {
    order_confirm_poll: [customerName, orderNumber, totalPrice, itemsSummary, shopName],
    order_confirmed: [customerName, orderNumber, totalPrice, shopName],
    order_cancelled: [customerName, orderNumber, shopName],
    order_shipped: [customerName, orderNumber, shopName, courier, trackingId, trackingLink],
    out_for_delivery: [customerName, orderNumber, shopName, courier, trackingId],
    order_delivered: [customerName, orderNumber, shopName],
  };

  return valuesByKey[key].map((text) => ({ type: 'text', text }));
}

/**
 * Renders a human-readable sample preview of a Meta template for the dashboard UI.
 */
export function renderMetaTemplatePreview(
  def: MetaTemplateDefinition,
  shopName?: string
): string {
  const shop = sanitizeMetaTemplateParam(shopName, 'Broomies Bakery', 50);
  let out = def.bodyText;
  def.sampleValues.forEach((sample, index) => {
    const val = def.variableLabels[index] === 'Shop Name' ? shop : sample;
    out = out.replaceAll(`{{${index + 1}}}`, val);
  });
  return out;
}

export function normalizeMetaApprovalStatus(raw?: string | null): MetaTemplateApprovalStatus {
  const upper = String(raw || '').trim().toUpperCase();
  if (
    upper === 'APPROVED' ||
    upper === 'PENDING' ||
    upper === 'REJECTED' ||
    upper === 'PAUSED' ||
    upper === 'DISABLED'
  ) {
    return upper;
  }
  return 'NOT_SUBMITTED';
}
