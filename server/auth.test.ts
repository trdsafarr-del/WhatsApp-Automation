import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDashboardSessionToken,
  extractPasscodeFromBody,
  isPublicApiPath,
  parseCookieHeader,
  verifyDashboardSessionToken,
  verifyPasscodeMatch,
} from './auth';
import { mapDelhiveryStatusToShipmentStatus } from './delhivery';
import {
  extractPollSecretFromMessage,
  serializePollCacheEntry,
} from './whatsapp';
import {
  extractCloudWebhookStatusEvents,
  extractInboundCloudWebhookEvents,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
} from './whatsappCloud';
import {
  getWhatsAppDisplayState,
  shouldAutoSendDelivered,
  shouldAutoSendOutForDelivery,
} from '../src/lib/orderRules';
import {
  META_TEMPLATE_CATALOG,
  buildMetaCreateTemplatePayload,
  buildMetaTemplateSendParameters,
  sanitizeMetaTemplateParam,
} from '../src/lib/whatsappTemplates';

test('verifyPasscodeMatch checks exact password cleanly with whitespace trimming', () => {
  assert.equal(verifyPasscodeMatch('5060', '5060'), true);
  assert.equal(verifyPasscodeMatch(' 5060 ', '5060'), true);
  assert.equal(verifyPasscodeMatch('5061', '5060'), false);
  assert.equal(verifyPasscodeMatch('506', '5060'), false);
  assert.equal(verifyPasscodeMatch('', '5060'), false);
});

test('stateless dashboard session tokens sign, verify, reject tampering, and expire cleanly', () => {
  const secret = 'test-signing-secret-broomies';
  const now = 1_700_000_000_000;
  const token = createDashboardSessionToken(secret, 3600, now);

  assert.equal(verifyDashboardSessionToken(token, secret, now + 1000), true);
  assert.equal(verifyDashboardSessionToken(token, secret, now + 3_700_000), false);
  assert.equal(verifyDashboardSessionToken(token, 'wrong-secret', now + 1000), false);

  const [payload, sig] = token.split('.');
  const tampered = `${payload}.${sig.slice(0, -1)}${sig.slice(-1) === 'A' ? 'B' : 'A'}`;
  assert.equal(verifyDashboardSessionToken(tampered, secret, now + 1000), false);
  assert.equal(verifyDashboardSessionToken(undefined, secret, now + 1000), false);
});

test('parseCookieHeader extracts cookie value reliably', () => {
  const hdr = 'foo=bar; op_dash_session=abc.123%2Bxyz; theme=dark';
  assert.equal(parseCookieHeader(hdr, 'op_dash_session'), 'abc.123+xyz');
  assert.equal(parseCookieHeader(hdr, 'missing'), '');
});

test('isPublicApiPath allows Shopify storefront, App Proxy, webhooks, and health while locking all admin routes', () => {
  // Public routes that MUST never require dashboard password
  assert.equal(isPublicApiPath('/api/health'), true);
  assert.equal(isPublicApiPath('/api/auth/status'), true);
  assert.equal(isPublicApiPath('/api/auth/login'), true);
  assert.equal(isPublicApiPath('/api/auth/logout'), true);
  assert.equal(isPublicApiPath('/api/webhooks/shopify/orders-create'), true);
  assert.equal(isPublicApiPath('/api/webhooks/shopify/orders-updated'), true);
  assert.equal(isPublicApiPath('/api/webhooks/whatsapp/cloud'), true);
  assert.equal(isPublicApiPath('/api/shopify-proxy'), true);
  assert.equal(isPublicApiPath('/api/shopify-proxy/cakes-near-sector-31-faridabad'), true);
  assert.equal(isPublicApiPath('/api/shopify-proxy/sitemap.xml'), true);
  assert.equal(isPublicApiPath('/api/storefront/widget.js'), true);
  assert.equal(isPublicApiPath('/api/storefront/auto-pincode'), true);
  assert.equal(isPublicApiPath('/api/storefront/reverse-pincode'), true);
  assert.equal(isPublicApiPath('/api/storefront/pincode-check'), true);

  // Admin / mutation / sensitive routes that MUST require dashboard password
  assert.equal(isPublicApiPath('/api/dashboard'), false);
  assert.equal(isPublicApiPath('/api/settings'), false);
  assert.equal(isPublicApiPath('/api/whatsapp/connect'), false);
  assert.equal(isPublicApiPath('/api/whatsapp/cloud/connect'), false);
  assert.equal(isPublicApiPath('/api/whatsapp/cloud/test'), false);
  assert.equal(isPublicApiPath('/api/whatsapp/cloud/disconnect'), false);
  assert.equal(isPublicApiPath('/api/shopify/sync'), false);
  assert.equal(isPublicApiPath('/api/orders/123/vote'), false);
  assert.equal(isPublicApiPath('/api/seo/geo-config'), false);
  assert.equal(isPublicApiPath('/api/seo/pages'), false);
  assert.equal(isPublicApiPath('/api/seo/push-shopify-pages'), false);
  assert.equal(isPublicApiPath('/api/products/sync-shopify'), false);
  assert.equal(isPublicApiPath('/api/storefront/config'), false);
  assert.equal(isPublicApiPath('/api/storefront/install-shopify'), false);
});

test('all relative imports reachable from api/index.ts and server.ts include explicit .js extensions for Node/Vercel ESM', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const visited = new Set<string>();
  const missingJs: Array<{ from: string; spec: string }> = [];

  const walk = (file: string) => {
    const abs = path.resolve(file);
    if (visited.has(abs) || !fs.existsSync(abs)) return;
    visited.add(abs);
    const text = fs.readFileSync(abs, 'utf8');
    const re = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"](\.[^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const spec = m[1];
      if (!/\.(js|mjs|cjs|json)$/.test(spec)) {
        missingJs.push({ from: path.relative(process.cwd(), abs), spec });
      }
      const base = path.resolve(path.dirname(abs), spec.replace(/\.js$/, ''));
      const targetTs = fs.existsSync(`${base}.ts`) ? `${base}.ts` : fs.existsSync(base) ? base : null;
      if (targetTs && targetTs.endsWith('.ts')) walk(targetTs);
    }
  };

  walk('api/auth.ts');
  walk('api/index.ts');
  walk('server.ts');

  assert.ok(visited.size >= 16, `Expected to inspect server graph, only visited ${visited.size} files`);
  assert.deepEqual(missingJs, []);
});

test('extractPasscodeFromBody handles string, numeric, JSON-string, and empty payloads safely', () => {
  assert.equal(extractPasscodeFromBody({ passcode: '5060' }), '5060');
  assert.equal(extractPasscodeFromBody({ passcode: 5060 }), '5060');
  assert.equal(extractPasscodeFromBody('{"passcode":" 5060 "}'), '5060');
  assert.equal(extractPasscodeFromBody(null), '');
  assert.equal(extractPasscodeFromBody('not-json'), '');
});

test('mapDelhiveryStatusToShipmentStatus never falsely marks Undelivered or In-Transit scans as delivered', () => {
  assert.equal(mapDelhiveryStatusToShipmentStatus('Undelivered', 'UD', 'Customer unavailable'), 'attempted_delivery');
  assert.equal(mapDelhiveryStatusToShipmentStatus('In Transit', 'IT', 'Expected to be delivered tomorrow'), 'in_transit');
  assert.equal(mapDelhiveryStatusToShipmentStatus('In Transit', '', 'Could not be delivered today'), 'attempted_delivery');
  assert.equal(mapDelhiveryStatusToShipmentStatus('Dispatched', 'OO', 'Out for delivery'), 'out_for_delivery');
  assert.equal(mapDelhiveryStatusToShipmentStatus('RTO', 'RT', 'Returned to origin'), 'rto_initiated');
  assert.equal(mapDelhiveryStatusToShipmentStatus('Delivered', 'DL', 'Delivered to consignee'), 'delivered');
});

test('server/shopify.ts never mutates Shopify fulfillment or delivery statuses', async () => {
  const fs = await import('node:fs');
  const shopifySrc = fs.readFileSync('server/shopify.ts', 'utf8');
  assert.equal(/\/fulfillments\.json|fulfillment_events|shipment_status\s*:/.test(shopifySrc), false);
});

test('WhatsApp poll messageSecret survives JSON & Firebase RTDB serialization via Base64 round-trip', () => {
  const secretBytes = Uint8Array.from([1, 2, 3, 4, 250, 251, 252, 253, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
  const stored = serializePollCacheEntry({
    sent: {
      key: { id: 'msg-poll-1', remoteJid: '919876543210@s.whatsapp.net', fromMe: true },
      message: {
        messageContextInfo: {
          messageSecret: secretBytes,
        },
        pollCreationMessageV3: {
          name: 'Confirm Order #1455',
          options: [{ optionName: 'Confirm Order' }, { optionName: 'Cancel Order' }],
          selectableOptionsCount: 1,
        },
      },
    },
    question: 'Confirm Order #1455',
    orderId: 'ord-123',
    targetJid: '919876543210@s.whatsapp.net',
    creatorJid: '919266424088@s.whatsapp.net',
    creatorLid: '1234567890@lid',
    options: ['Confirm Order', 'Cancel Order'],
  });

  // Simulate Firebase RTDB JSON round-trip (where Buffers/Uint8Arrays become plain objects)
  const hydrated = JSON.parse(JSON.stringify(stored)) as typeof stored;
  assert.equal(typeof hydrated.messageSecretBase64, 'string');
  const recovered = extractPollSecretFromMessage(hydrated);
  assert.ok(recovered);
  assert.deepEqual(Array.from(recovered), Array.from(secretBytes));
});

test('WhatsApp Cloud API webhook challenge, HMAC-SHA256 verification, inbound event parsing, and display state work accurately', async () => {
  const crypto = await import('node:crypto');

  // 1) Webhook GET challenge verification
  assert.deepEqual(
    verifyMetaWebhookChallenge(
      { mode: 'subscribe', verifyToken: 'orderpulse_wa_verify', challenge: '123456789' },
      'orderpulse_wa_verify'
    ),
    { ok: true, challenge: '123456789' }
  );
  assert.equal(
    verifyMetaWebhookChallenge(
      { mode: 'subscribe', verifyToken: 'wrong_token', challenge: '123456789' },
      'orderpulse_wa_verify'
    ).ok,
    false
  );

  // 2) Webhook POST HMAC-SHA256 verification
  const rawPayload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
  const secret = 'meta-app-secret-test';
  const validSig =
    'sha256=' + crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
  assert.equal(verifyMetaWebhookSignature(rawPayload, validSig, secret), true);
  assert.equal(verifyMetaWebhookSignature(rawPayload, 'sha256=' + '0'.repeat(64), secret), false);
  assert.equal(verifyMetaWebhookSignature(rawPayload, undefined, secret), false);
  assert.equal(verifyMetaWebhookSignature(rawPayload, undefined, ''), true);

  // 3) Inbound interactive button + text parsing
  const parsed = extractInboundCloudWebhookEvents({
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  from: '919876543210',
                  type: 'interactive',
                  context: { id: 'wamid.orig1' },
                  interactive: {
                    type: 'button_reply',
                    button_reply: { id: 'confirm:ord-999', title: 'Confirm Order' },
                  },
                },
                {
                  from: '919811112222',
                  type: 'text',
                  text: { body: 'cancel' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].buttonDecision, 'confirm');
  assert.equal(parsed[0].buttonOrderId, 'ord-999');
  assert.equal(parsed[0].channel, 'whatsapp_poll');
  assert.equal(parsed[1].replyText, 'cancel');
  assert.equal(parsed[1].channel, 'whatsapp_text');

  // 4) Cloud API display state works on serverless (Vercel) without showing remote mirror warnings
  const display = getWhatsAppDisplayState({
    status: 'connected',
    mode: 'cloud_api',
    phoneNumber: '+91 92664 24088',
    isServerless: true,
    sessionPersisted: true,
  });
  assert.equal(display.isLocalConnected, true);
  assert.equal(display.isLinked, true);
  assert.equal(display.isRemoteLinked, false);
  assert.equal(display.sidebarLabel, 'Cloud API');
  assert.match(display.statusLabel, /Official Cloud API/);
});

test('Meta Utility Templates catalog, Quick-Reply poll tracking, delivery statuses, and lifecycle notification guards work end-to-end', () => {
  // 1) All Meta Template routes require dashboard authentication
  assert.equal(isPublicApiPath('/api/whatsapp/cloud/templates'), false);
  assert.equal(isPublicApiPath('/api/whatsapp/cloud/templates/sync'), false);
  assert.equal(isPublicApiPath('/api/whatsapp/cloud/templates/submit'), false);

  // 2) All 6 pre-built Utility templates build Meta-compliant payloads with examples
  assert.equal(META_TEMPLATE_CATALOG.length, 6);
  for (const def of META_TEMPLATE_CATALOG) {
    assert.match(def.metaName, /^[a-z0-9_]+$/);
    assert.equal(def.category, 'UTILITY');
    const payload = buildMetaCreateTemplatePayload(def, {
      language: 'en',
      shopName: 'Broomies Bakery',
    }) as {
      name: string;
      language: string;
      category: string;
      components: Array<{ type: string; example?: { body_text?: string[][] }; buttons?: unknown[] }>;
    };
    assert.equal(payload.name, def.metaName);
    assert.equal(payload.category, 'UTILITY');
    assert.equal(payload.language, 'en');
    const bodyComp = payload.components.find((c) => c.type === 'BODY');
    assert.ok(bodyComp?.example?.body_text?.[0]?.length === def.variableLabels.length);
    if (def.key === 'order_confirm_poll') {
      const btnComp = payload.components.find((c) => c.type === 'BUTTONS');
      assert.equal(btnComp?.buttons?.length, 2);
    }
  }

  // 3) Parameter sanitizer strips newlines/tabs and prevents empty parameters (Meta #132018)
  assert.equal(sanitizeMetaTemplateParam('  Line1\n\t   Line2  ', 'Fallback', 40), 'Line1 Line2');
  assert.equal(sanitizeMetaTemplateParam('   \n  ', 'Fallback', 40), 'Fallback');
  const params = buildMetaTemplateSendParameters(
    'order_confirm_poll',
    {
      id: 'ord-1',
      customerName: 'Asha\nVerma',
      orderNumber: '#1099',
      totalPrice: '649',
      currency: 'INR',
      lineItemsSummary: '',
      trackingCompany: '',
      trackingNumber: '',
      trackingUrl: '',
    },
    { shopName: 'Broomies Bakery' }
  );
  assert.equal(params.length, 5);
  assert.equal(params[0].text, 'Asha Verma');
  assert.equal(params[3].text, 'Your items');

  // 4) Template Quick-Reply button taps (`type: 'button'`) and delivery/read/failed statuses parse cleanly
  const btnEvents = extractInboundCloudWebhookEvents({
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  from: '919910759790',
                  type: 'button',
                  context: { id: 'wamid.poll123' },
                  button: { text: 'Confirm Order', payload: 'Confirm Order' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(btnEvents.length, 1);
  assert.equal(btnEvents[0].channel, 'whatsapp_poll');
  assert.equal(btnEvents[0].buttonDecision, 'confirm');
  assert.equal(btnEvents[0].contextMessageId, 'wamid.poll123');

  const statusEvents = extractCloudWebhookStatusEvents({
    entry: [
      {
        changes: [
          {
            value: {
              statuses: [
                { id: 'wamid.poll123', recipient_id: '919910759790', status: 'delivered' },
                {
                  id: 'wamid.poll999',
                  recipient_id: '919910759790',
                  status: 'failed',
                  errors: [{ code: 131047, title: 'Re-engagement message' }],
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(statusEvents.length, 2);
  assert.equal(statusEvents[0].status, 'delivered');
  assert.equal(statusEvents[1].status, 'failed');
  assert.match(statusEvents[1].errorText || '', /131047/);

  // 5) Out for Delivery & Delivered notification transition + duplicate prevention guards
  const nowIso = new Date().toISOString();
  assert.equal(
    shouldAutoSendOutForDelivery(
      { shipmentStatus: 'in_transit', outForDeliverySentAt: null },
      {
        shipmentStatus: 'out_for_delivery',
        outForDeliverySentAt: null,
        customerPhone: '+919910759790',
        fulfilledAt: nowIso,
        createdAt: nowIso,
      },
      { autoSendOutForDeliveryMessage: true }
    ),
    true
  );
  assert.equal(
    shouldAutoSendOutForDelivery(
      { shipmentStatus: 'out_for_delivery', outForDeliverySentAt: nowIso },
      {
        shipmentStatus: 'out_for_delivery',
        outForDeliverySentAt: nowIso,
        customerPhone: '+919910759790',
        fulfilledAt: nowIso,
        createdAt: nowIso,
      },
      { autoSendOutForDeliveryMessage: true }
    ),
    false
  );
  assert.equal(
    shouldAutoSendDelivered(
      { shipmentStatus: 'out_for_delivery', deliveredNoticeSentAt: null },
      {
        shipmentStatus: 'delivered',
        deliveredNoticeSentAt: null,
        customerPhone: '+919910759790',
        deliveredAt: nowIso,
        fulfilledAt: nowIso,
        createdAt: nowIso,
      },
      { autoSendDeliveredMessage: true }
    ),
    true
  );
  assert.equal(
    shouldAutoSendDelivered(
      { shipmentStatus: 'delivered', deliveredNoticeSentAt: nowIso },
      {
        shipmentStatus: 'delivered',
        deliveredNoticeSentAt: nowIso,
        customerPhone: '+919910759790',
        deliveredAt: nowIso,
        fulfilledAt: nowIso,
        createdAt: nowIso,
      },
      { autoSendDeliveredMessage: true }
    ),
    false
  );
});



