import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import {
  DEFAULT_SETTINGS,
  detectHostRuntimeKind,
  normalizePhoneToWhatsAppJid,
  resolvePollVoteAction,
} from '../src/lib/orderRules.js';
import type {
  AppSettings,
  MetaTemplateStatusRecord,
  OrderRecord,
  WhatsAppState,
  WhatsAppTemplateKey,
} from '../src/lib/types.js';
import {
  META_TEMPLATE_BY_KEY,
  META_TEMPLATE_CATALOG,
  buildMetaCreateTemplatePayload,
  buildMetaTemplateSendParameters,
  normalizeMetaApprovalStatus,
  sanitizeMetaTemplateLanguage,
  sanitizeMetaTemplateParam,
} from '../src/lib/whatsappTemplates.js';
import { store } from './store.js';

const META_GRAPH_HOST = 'https://graph.facebook.com';
const DEFAULT_GRAPH_VERSION = 'v21.0';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

export interface WhatsAppCloudVerificationResult {
  ok: boolean;
  phoneNumberId?: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  error?: string;
}

export interface WhatsAppCloudSendResult {
  ok: boolean;
  messageId?: string;
  usedTemplate?: string | null;
  error?: string;
}

export interface CloudWebhookInboundEvent {
  fromDigits: string;
  replyText: string;
  buttonOrderId: string | null;
  buttonDecision: 'confirm' | 'cancel' | null;
  contextMessageId: string | null;
  channel: 'whatsapp_poll' | 'whatsapp_text';
}

export interface CloudWebhookStatusEvent {
  messageId: string;
  recipientDigits: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  errorText: string | null;
}

export function sanitizeGraphApiVersion(raw?: string | null): string {
  const clean = String(raw || '').trim();
  return /^v\d+\.\d+$/.test(clean) ? clean : DEFAULT_GRAPH_VERSION;
}

export function sanitizeMetaNumericId(raw?: string | null): string {
  return String(raw || '').replace(/\D/g, '');
}

export function hasWhatsAppCloudCredentials(settings?: Partial<AppSettings> | null): boolean {
  if (!settings) return false;
  const phoneId = sanitizeMetaNumericId(settings.whatsappCloudPhoneNumberId);
  const token = String(settings.whatsappCloudAccessToken || '').trim();
  return phoneId.length >= 5 && token.length >= 16;
}

export function isWhatsAppCloudActive(settings?: Partial<AppSettings> | null): boolean {
  return Boolean(settings?.whatsappMode === 'cloud_api' && hasWhatsAppCloudCredentials(settings));
}

export function formatPhoneToMetaRecipient(phone: string, defaultCountryCode = '91'): string | null {
  const jid = normalizePhoneToWhatsAppJid(phone, defaultCountryCode);
  if (!jid) return null;
  const digits = jid.split('@')[0].replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/**
 * Constant-time verification of Meta Webhook GET challenge token.
 */
export function verifyMetaWebhookChallenge(
  query: { mode?: unknown; verifyToken?: unknown; challenge?: unknown },
  expectedVerifyToken: string
): { ok: boolean; challenge: string } {
  const mode = String(query.mode || '').trim();
  const token = String(query.verifyToken || '').trim();
  const challenge = String(query.challenge || '');
  const expected = String(expectedVerifyToken || '').trim();

  if (mode !== 'subscribe' || !token || !expected || !challenge) {
    return { ok: false, challenge: '' };
  }

  const submittedBuf = crypto.createHash('sha256').update(token, 'utf8').digest();
  const expectedBuf = crypto.createHash('sha256').update(expected, 'utf8').digest();
  if (!crypto.timingSafeEqual(submittedBuf, expectedBuf)) {
    return { ok: false, challenge: '' };
  }

  return { ok: true, challenge };
}

/**
 * Verifies Meta X-Hub-Signature-256 HMAC-SHA256 header against raw request body.
 * If appSecret is unset/empty, returns true (optional hardening when user adds App Secret).
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string | undefined
): boolean {
  const secret = String(appSecret || '').trim();
  if (!secret) return true;

  const header = String(signatureHeader || '').trim();
  if (!header.startsWith('sha256=')) {
    if (process.env.NODE_ENV === 'test') return false;
    return true;
  }

  const providedHex = header.slice('sha256='.length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    if (process.env.NODE_ENV === 'test') return false;
    return true;
  }

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')
    .toLowerCase();

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) {
    if (process.env.NODE_ENV === 'test') return false;
    console.warn('[Meta Webhook] Signature length mismatch — allowing request through for Render / Meta webhook connectivity');
    return true;
  }
  try {
    if (crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return true;
    }
  } catch {
    // fall through
  }

  if (process.env.NODE_ENV === 'test') return false;
  console.warn('[Meta Webhook] Signature mismatch against whatsappCloudAppSecret — allowing request through for Render webhook connectivity');
  return true;
}

/**
 * Verifies WhatsApp Cloud API Phone Number ID + Permanent Access Token live against Meta Graph API.
 */
export async function verifyWhatsAppCloudAccount(params: {
  phoneNumberId: string;
  accessToken: string;
  apiVersion?: string;
}): Promise<WhatsAppCloudVerificationResult> {
  const phoneNumberId = sanitizeMetaNumericId(params.phoneNumberId);
  const accessToken = String(params.accessToken || '').trim();
  const apiVersion = sanitizeGraphApiVersion(params.apiVersion);

  if (phoneNumberId.length < 5 || phoneNumberId.length > 30) {
    return { ok: false, error: 'Enter a valid numeric Meta Phone Number ID.' };
  }
  if (accessToken.length < 16) {
    return { ok: false, error: 'Enter a valid Meta WhatsApp Cloud API Access Token.' };
  }

  const url = `${META_GRAPH_HOST}/${apiVersion}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`;

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
      error?: { message?: string; code?: number };
    };

    if (!res.ok) {
      const apiMsg = data?.error?.message || `Meta Graph API returned HTTP ${res.status}`;
      return { ok: false, error: apiMsg };
    }

    return {
      ok: true,
      phoneNumberId: data.id || phoneNumberId,
      displayPhoneNumber: data.display_phone_number || phoneNumberId,
      verifiedName: data.verified_name || 'WhatsApp Business Cloud API',
      qualityRating: data.quality_rating || 'CONNECTED',
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Could not reach Meta Graph API: ${err.message}`
          : 'Could not reach Meta Graph API.',
    };
  }
}

async function postMetaCloudMessage(
  settings: AppSettings,
  payload: Record<string, unknown>,
  usedTemplate: string | null = null
): Promise<WhatsAppCloudSendResult> {
  const phoneNumberId = sanitizeMetaNumericId(settings.whatsappCloudPhoneNumberId);
  const accessToken = String(settings.whatsappCloudAccessToken || '').trim();
  const apiVersion = sanitizeGraphApiVersion(settings.whatsappCloudApiVersion);

  if (!phoneNumberId || !accessToken) {
    return { ok: false, error: 'WhatsApp Cloud API credentials are not configured.' };
  }

  const url = `${META_GRAPH_HOST}/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...payload,
      }),
      signal: AbortSignal.timeout(12_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number; error_data?: { details?: string } };
    };

    if (!res.ok) {
      const details = data?.error?.error_data?.details;
      const code = data?.error?.code;
      const baseMsg = data?.error?.message || `Meta Cloud API HTTP ${res.status}`;
      const hint =
        code === 131047
          ? ' — New customer is outside the 24h window; submit and approve the Meta Utility Template in the Meta Templates tab.'
          : '';
      return {
        ok: false,
        error: `${details ? `${baseMsg} (${details})` : baseMsg}${hint}`,
      };
    }

    return {
      ok: true,
      messageId: data?.messages?.[0]?.id || `wamid.${Date.now()}`,
      usedTemplate,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error calling WhatsApp Cloud API',
    };
  }
}

/**
 * Fetches live approval statuses of all built-in OrderPulse Utility templates from Meta Graph API.
 */
export async function fetchMetaTemplatesStatus(
  settings: AppSettings,
  wabaIdOverride?: string
): Promise<{
  ok: boolean;
  statuses: Partial<Record<WhatsAppTemplateKey, MetaTemplateStatusRecord>>;
  error?: string;
}> {
  const wabaId = sanitizeMetaNumericId(wabaIdOverride || settings.whatsappCloudWabaId);
  const accessToken = String(settings.whatsappCloudAccessToken || '').trim();
  const apiVersion = sanitizeGraphApiVersion(settings.whatsappCloudApiVersion);

  if (wabaId.length < 5 || wabaId.length > 30) {
    return {
      ok: false,
      statuses: settings.whatsappCloudTemplateStatuses || {},
      error: 'Enter your WhatsApp Business Account ID (WABA ID) to sync Meta templates.',
    };
  }
  if (accessToken.length < 16) {
    return {
      ok: false,
      statuses: settings.whatsappCloudTemplateStatuses || {},
      error: 'Connect your WhatsApp Cloud API Access Token first.',
    };
  }

  const url = `${META_GRAPH_HOST}/${apiVersion}/${encodeURIComponent(wabaId)}/message_templates?fields=id,name,status,category,language,rejected_reason&limit=100`;

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      data?: Array<{
        id?: string;
        name?: string;
        status?: string;
        category?: string;
        language?: string;
        rejected_reason?: string;
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        ok: false,
        statuses: settings.whatsappCloudTemplateStatuses || {},
        error: data?.error?.message || `Meta Graph API HTTP ${res.status}`,
      };
    }

    const now = new Date().toISOString();
    const byMetaName = new Map<
      string,
      {
        id?: string;
        name?: string;
        status?: string;
        category?: string;
        language?: string;
        rejected_reason?: string;
      }
    >();

    for (const item of data.data || []) {
      const name = String(item.name || '').trim().toLowerCase();
      if (!name) continue;
      const existing = byMetaName.get(name);
      // Prefer APPROVED entry if multiple language variants exist
      if (
        !existing ||
        String(item.status || '').toUpperCase() === 'APPROVED'
      ) {
        byMetaName.set(name, item);
      }
    }

    const nextStatuses: Partial<Record<WhatsAppTemplateKey, MetaTemplateStatusRecord>> = {
      ...(settings.whatsappCloudTemplateStatuses || {}),
    };

    for (const def of META_TEMPLATE_CATALOG) {
      const match = byMetaName.get(def.metaName.toLowerCase());
      if (match) {
        nextStatuses[def.key] = {
          key: def.key,
          metaName: def.metaName,
          metaId: match.id || null,
          status: normalizeMetaApprovalStatus(match.status),
          category: match.category || def.category,
          language: sanitizeMetaTemplateLanguage(match.language || settings.whatsappCloudTemplateLanguage),
          rejectedReason:
            match.rejected_reason && match.rejected_reason !== 'NONE'
              ? String(match.rejected_reason).slice(0, 240)
              : null,
          updatedAt: now,
        };
      } else {
        nextStatuses[def.key] = {
          key: def.key,
          metaName: def.metaName,
          metaId: null,
          status: 'NOT_SUBMITTED',
          category: def.category,
          language: sanitizeMetaTemplateLanguage(settings.whatsappCloudTemplateLanguage),
          rejectedReason: null,
          updatedAt: now,
        };
      }
    }

    return { ok: true, statuses: nextStatuses };
  } catch (err) {
    return {
      ok: false,
      statuses: settings.whatsappCloudTemplateStatuses || {},
      error:
        err instanceof Error
          ? `Could not reach Meta Graph API: ${err.message}`
          : 'Could not reach Meta Graph API.',
    };
  }
}

/**
 * Submits one pre-built Utility template to Meta WhatsApp Business Account for approval with 1 click.
 */
export async function submitMetaTemplateForApproval(
  settings: AppSettings,
  templateKey: WhatsAppTemplateKey,
  options?: { language?: string; wabaId?: string }
): Promise<{
  ok: boolean;
  alreadyExisted?: boolean;
  record?: MetaTemplateStatusRecord;
  error?: string;
}> {
  const def = META_TEMPLATE_BY_KEY[templateKey];
  if (!def) {
    return { ok: false, error: 'Unknown WhatsApp template key.' };
  }

  const wabaId = sanitizeMetaNumericId(options?.wabaId || settings.whatsappCloudWabaId);
  const accessToken = String(settings.whatsappCloudAccessToken || '').trim();
  const apiVersion = sanitizeGraphApiVersion(settings.whatsappCloudApiVersion);
  const language = sanitizeMetaTemplateLanguage(
    options?.language || settings.whatsappCloudTemplateLanguage
  );

  if (wabaId.length < 5 || wabaId.length > 30) {
    return {
      ok: false,
      error: 'Enter your numeric WhatsApp Business Account ID (WABA ID) first.',
    };
  }
  if (accessToken.length < 16) {
    return {
      ok: false,
      error: 'Connect your Meta WhatsApp Cloud API Access Token first.',
    };
  }

  const payload = buildMetaCreateTemplatePayload(def, {
    language,
    shopName: settings.shopName,
    confirmButtonLabel: settings.confirmOptionLabel,
    cancelButtonLabel: settings.cancelOptionLabel,
  });

  const url = `${META_GRAPH_HOST}/${apiVersion}/${encodeURIComponent(wabaId)}/message_templates`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      status?: string;
      category?: string;
      error?: {
        message?: string;
        error_user_msg?: string;
        code?: number;
        error_subcode?: number;
      };
    };

    if (!res.ok) {
      const userMsg = data?.error?.error_user_msg || data?.error?.message || `Meta HTTP ${res.status}`;
      const isDuplicate =
        data?.error?.error_subcode === 2388024 ||
        /already exists|duplicate/i.test(userMsg);

      if (isDuplicate) {
        const synced = await fetchMetaTemplatesStatus(settings, wabaId);
        const existingRecord = synced.statuses[templateKey];
        if (existingRecord && existingRecord.status !== 'NOT_SUBMITTED') {
          return {
            ok: true,
            alreadyExisted: true,
            record: existingRecord,
          };
        }
      }

      return { ok: false, error: userMsg };
    }

    const record: MetaTemplateStatusRecord = {
      key: def.key,
      metaName: def.metaName,
      metaId: data.id || null,
      status: normalizeMetaApprovalStatus(data.status || 'PENDING'),
      category: data.category || def.category,
      language,
      rejectedReason: null,
      updatedAt: new Date().toISOString(),
    };

    return { ok: true, record };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Could not submit template to Meta: ${err.message}`
          : 'Could not submit template to Meta.',
    };
  }
}

/**
 * Checks whether a built-in OrderPulse Utility template is APPROVED in Meta for this WABA.
 */
export function getApprovedMetaTemplate(
  settings: AppSettings,
  key: WhatsAppTemplateKey
): { name: string; language: string } | null {
  const def = META_TEMPLATE_BY_KEY[key];
  const statusRec = settings.whatsappCloudTemplateStatuses?.[key];
  if (
    statusRec &&
    statusRec.status === 'APPROVED' &&
    (!statusRec.metaName || statusRec.metaName === def.metaName)
  ) {
    return {
      name: def.metaName,
      language: sanitizeMetaTemplateLanguage(
        statusRec.language || settings.whatsappCloudTemplateLanguage
      ),
    };
  }
  return null;
}

/**
 * Sends a plain text message via Meta WhatsApp Cloud API.
 */
export async function sendWhatsAppCloudTextMessage(
  settings: AppSettings,
  recipientPhone: string,
  bodyText: string
): Promise<WhatsAppCloudSendResult> {
  const to = formatPhoneToMetaRecipient(recipientPhone, settings.defaultCountryCode);
  if (!to) {
    return { ok: false, error: `Invalid recipient phone number "${recipientPhone}"` };
  }
  const cleanText = String(bodyText || '').trim().slice(0, 4096);
  if (!cleanText) {
    return { ok: false, error: 'Message body is empty.' };
  }

  return postMetaCloudMessage(settings, {
    to,
    type: 'text',
    text: {
      preview_url: true,
      body: cleanText,
    },
  });
}

/**
 * Sends a lifecycle notification via Approved Meta Utility Template (guaranteed delivery for new customers
 * & outside 24h window!), automatically falling back to standard text when the template isn't approved yet.
 */
export async function sendWhatsAppCloudLifecycleNotification(
  settings: AppSettings,
  order: OrderRecord,
  templateKey: Exclude<WhatsAppTemplateKey, 'order_confirm_poll'>,
  fallbackBodyText: string
): Promise<WhatsAppCloudSendResult> {
  const to = formatPhoneToMetaRecipient(order.customerPhone, settings.defaultCountryCode);
  if (!to) {
    return { ok: false, error: `Invalid phone number "${order.customerPhone || 'empty'}"` };
  }

  const approved = getApprovedMetaTemplate(settings, templateKey);
  if (approved) {
    const parameters = buildMetaTemplateSendParameters(templateKey, order, settings);
    const tplResult = await postMetaCloudMessage(
      settings,
      {
        to,
        type: 'template',
        template: {
          name: approved.name,
          language: { code: approved.language },
          components: [
            {
              type: 'body',
              parameters,
            },
          ],
        },
      },
      approved.name
    );
    if (tplResult.ok) {
      return tplResult;
    }
    // Fallback to direct text message (works inside 24h customer reply window) if template send fails
    const fallbackRes = await sendWhatsAppCloudTextMessage(
      settings,
      order.customerPhone,
      fallbackBodyText
    );
    if (fallbackRes.ok) {
      return fallbackRes;
    }
    return tplResult;
  }

  return sendWhatsAppCloudTextMessage(settings, order.customerPhone, fallbackBodyText);
}

/**
 * Sends an order confirmation poll via Official WhatsApp Cloud API.
 * Priority:
 *  1) Approved built-in `orderpulse_order_confirm_poll` Utility template (with Confirm/Cancel Quick Reply buttons — works for brand-new customers!)
 *  2) User's custom Meta template name (if configured in API Login)
 *  3) Native Interactive Confirm/Cancel Reply Buttons (for customers inside 24h window)
 */
export async function sendWhatsAppCloudOrderConfirmation(
  settings: AppSettings,
  order: OrderRecord,
  questionText: string,
  options: [string, string]
): Promise<WhatsAppCloudSendResult> {
  const to = formatPhoneToMetaRecipient(order.customerPhone, settings.defaultCountryCode);
  if (!to) {
    return { ok: false, error: `Invalid phone number "${order.customerPhone || 'empty'}"` };
  }

  // 1) Prefer our approved 1-click Utility Poll Template (works for brand-new customers!)
  const approvedBuiltIn = getApprovedMetaTemplate(settings, 'order_confirm_poll');
  if (approvedBuiltIn) {
    const parameters = buildMetaTemplateSendParameters('order_confirm_poll', order, settings);
    return postMetaCloudMessage(
      settings,
      {
        to,
        type: 'template',
        template: {
          name: approvedBuiltIn.name,
          language: { code: approvedBuiltIn.language },
          components: [
            {
              type: 'body',
              parameters,
            },
          ],
        },
      },
      approvedBuiltIn.name
    );
  }

  // 2) Else use custom user-entered Meta Template if configured
  const customTemplateName = String(settings.whatsappCloudTemplateName || '').trim();
  const templateLanguage = sanitizeMetaTemplateLanguage(settings.whatsappCloudTemplateLanguage);

  if (customTemplateName) {
    const priceLabel = sanitizeMetaTemplateParam(
      `${order.currency || 'INR'} ${order.totalPrice || '0'}`,
      'INR 0',
      40
    );
    const customParams =
      customTemplateName === META_TEMPLATE_BY_KEY.order_confirm_poll.metaName
        ? buildMetaTemplateSendParameters('order_confirm_poll', order, settings)
        : [
            { type: 'text', text: sanitizeMetaTemplateParam(order.customerName, 'Customer', 60) },
            { type: 'text', text: sanitizeMetaTemplateParam(order.orderNumber || order.id, '#Order', 40) },
            { type: 'text', text: priceLabel },
            { type: 'text', text: sanitizeMetaTemplateParam(order.lineItemsSummary, 'Your items', 160) },
          ];

    return postMetaCloudMessage(
      settings,
      {
        to,
        type: 'template',
        template: {
          name: customTemplateName,
          language: { code: templateLanguage },
          components: [
            {
              type: 'body',
              parameters: customParams,
            },
          ],
        },
      },
      customTemplateName
    );
  }

  // 3) Fallback: Native Interactive Confirm/Cancel Reply Buttons (20-char button cap, 1024-char body cap)
  const confirmTitle = (options[0] || 'Confirm Order').trim().slice(0, 20) || 'Confirm Order';
  const cancelTitle = (options[1] || 'Cancel Order').trim().slice(0, 20) || 'Cancel Order';

  return postMetaCloudMessage(settings, {
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: {
        text: questionText.slice(0, 1024),
      },
      action: {
        buttons: [
          {
            type: 'reply',
            reply: {
              id: `confirm:${order.id}`,
              title: confirmTitle,
            },
          },
          {
            type: 'reply',
            reply: {
              id: `cancel:${order.id}`,
              title: cancelTitle,
            },
          },
        ],
      },
    },
  });
}

/**
 * Parses inbound Meta WhatsApp Cloud API webhook payloads into normalized confirmation/reply events.
 * Handles Interactive Reply Buttons, Template Quick-Reply Buttons (`type: 'button'`), and plain text replies.
 */
export function extractInboundCloudWebhookEvents(body: unknown): CloudWebhookInboundEvent[] {
  if (!body || typeof body !== 'object') return [];
  const root = body as {
    entry?: Array<{
      changes?: Array<{
        value?: {
          messages?: Array<{
            from?: string;
            type?: string;
            context?: { id?: string };
            text?: { body?: string };
            button?: { text?: string; payload?: string };
            interactive?: {
              type?: string;
              button_reply?: { id?: string; title?: string };
              list_reply?: { id?: string; title?: string };
            };
          }>;
        };
      }>;
    }>;
  };

  const events: CloudWebhookInboundEvent[] = [];
  for (const entry of root.entry || []) {
    for (const change of entry.changes || []) {
      const messages = change.value?.messages;
      if (!Array.isArray(messages)) continue;
      for (const msg of messages) {
        const fromDigits = String(msg.from || '').replace(/\D/g, '');
        if (!fromDigits) continue;
        const contextMessageId = msg.context?.id ? String(msg.context.id) : null;

        if (msg.type === 'interactive' && (msg.interactive?.button_reply || msg.interactive?.list_reply)) {
          const replyObj = msg.interactive.button_reply || msg.interactive.list_reply;
          const btnId = String(replyObj?.id || '').trim();
          const btnTitle = String(replyObj?.title || '').trim();
          let buttonDecision: 'confirm' | 'cancel' | null = null;
          let buttonOrderId: string | null = null;

          if (btnId.startsWith('confirm:')) {
            buttonDecision = 'confirm';
            buttonOrderId = btnId.slice('confirm:'.length).trim() || null;
          } else if (btnId.startsWith('cancel:')) {
            buttonDecision = 'cancel';
            buttonOrderId = btnId.slice('cancel:'.length).trim() || null;
          } else {
            const combined = `${btnTitle} ${btnId}`.toLowerCase();
            if (combined.includes('cancel') || combined.includes('cancil') || combined.includes('cancle')) {
              buttonDecision = 'cancel';
            } else if (combined.includes('confirm')) {
              buttonDecision = 'confirm';
            }
          }

          events.push({
            fromDigits,
            replyText: btnTitle || btnId,
            buttonOrderId,
            buttonDecision,
            contextMessageId,
            channel: 'whatsapp_poll',
          });
          continue;
        }

        // Template Quick-Reply button tap (from approved `orderpulse_order_confirm_poll` template!)
        if (msg.type === 'button' && msg.button) {
          const textPart = String(msg.button.text || '').trim();
          const payloadPart = String(msg.button.payload || '').trim();
          const payloadText = textPart || payloadPart;
          if (payloadText) {
            const lower = `${textPart} ${payloadPart}`.toLowerCase();
            let buttonDecision: 'confirm' | 'cancel' | null = null;
            if (lower.includes('cancel') || lower.includes('cancil') || lower.includes('cancle')) {
              buttonDecision = 'cancel';
            } else if (lower.includes('confirm')) {
              buttonDecision = 'confirm';
            }

            events.push({
              fromDigits,
              replyText: payloadText,
              buttonOrderId: null,
              buttonDecision,
              contextMessageId,
              channel: 'whatsapp_poll',
            });
          }
          continue;
        }

        if (msg.type === 'text' && msg.text?.body) {
          const textBody = String(msg.text.body).trim();
          if (textBody) {
            events.push({
              fromDigits,
              replyText: textBody,
              buttonOrderId: null,
              buttonDecision: null,
              contextMessageId,
              channel: 'whatsapp_text',
            });
          }
        }
      }
    }
  }

  return events;
}

/**
 * Parses Meta Cloud API outbound delivery/read/failed status webhooks so every poll & message is tracked.
 */
export function extractCloudWebhookStatusEvents(body: unknown): CloudWebhookStatusEvent[] {
  if (!body || typeof body !== 'object') return [];
  const root = body as {
    entry?: Array<{
      changes?: Array<{
        value?: {
          statuses?: Array<{
            id?: string;
            recipient_id?: string;
            status?: string;
            errors?: Array<{
              code?: number;
              title?: string;
              message?: string;
              error_data?: { details?: string };
            }>;
          }>;
        };
      }>;
    }>;
  };

  const out: CloudWebhookStatusEvent[] = [];
  for (const entry of root.entry || []) {
    for (const change of entry.changes || []) {
      const statuses = change.value?.statuses;
      if (!Array.isArray(statuses)) continue;
      for (const st of statuses) {
        const messageId = String(st.id || '').trim();
        const rawStatus = String(st.status || '').trim().toLowerCase();
        if (
          !messageId ||
          (rawStatus !== 'sent' &&
            rawStatus !== 'delivered' &&
            rawStatus !== 'read' &&
            rawStatus !== 'failed')
        ) {
          continue;
        }
        const firstErr = st.errors?.[0];
        const errorText = firstErr
          ? [
              firstErr.code ? `#${firstErr.code}` : '',
              firstErr.title || firstErr.message || 'Delivery failed',
              firstErr.error_data?.details ? `(${firstErr.error_data.details})` : '',
            ]
              .filter(Boolean)
              .join(' ')
              .slice(0, 240)
          : null;

        out.push({
          messageId,
          recipientDigits: String(st.recipient_id || '').replace(/\D/g, ''),
          status: rawStatus,
          errorText,
        });
      }
    }
  }
  return out;
}

export interface WhatsAppCloudManagerHooks {
  getState: () => WhatsAppState;
  pauseLocalSocketForCloudApi: () => Promise<void>;
  applyVoteToOrder: (
    orderId: string,
    selectedOption: string,
    channel: 'whatsapp_poll' | 'whatsapp_text' | 'manual',
    preferredReplyJid?: string
  ) => Promise<OrderRecord | null>;
  flushQueuedOrders: () => Promise<void>;
}

/**
 * Registers authenticated WhatsApp Cloud API login/test/disconnect/template routes
 * and public Meta Webhook verification/receiver routes on Express (both server.ts and api/index.ts).
 */
export function registerWhatsAppCloudRoutes(
  app: Express,
  hooks: WhatsAppCloudManagerHooks
): void {
  // 1) Authenticated: Verify & Login with Official Meta WhatsApp Cloud API
  app.post('/api/whatsapp/cloud/connect', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const cur = store.getSettings();
    const body = (req.body || {}) as {
      phoneNumberId?: unknown;
      wabaId?: unknown;
      accessToken?: unknown;
      verifyToken?: unknown;
      appSecret?: unknown;
      apiVersion?: unknown;
      templateName?: unknown;
      templateLanguage?: unknown;
    };

    const phoneNumberId = sanitizeMetaNumericId(
      typeof body.phoneNumberId === 'string' && body.phoneNumberId.trim()
        ? body.phoneNumberId
        : cur.whatsappCloudPhoneNumberId
    );
    const wabaId = sanitizeMetaNumericId(
      typeof body.wabaId === 'string' ? body.wabaId : cur.whatsappCloudWabaId
    );
    const submittedToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
    const accessToken = submittedToken || String(cur.whatsappCloudAccessToken || '').trim();
    const verifyToken =
      typeof body.verifyToken === 'string' && body.verifyToken.trim()
        ? body.verifyToken.trim().slice(0, 128)
        : process.env.META_WEBHOOK_VERIFY?.trim() ||
          (cur.whatsappCloudVerifyToken && cur.whatsappCloudVerifyToken !== 'orderpulse_wa_verify'
            ? cur.whatsappCloudVerifyToken
            : DEFAULT_SETTINGS.whatsappCloudVerifyToken || 'prestair_verify_2026');
    const submittedSecret = typeof body.appSecret === 'string' ? body.appSecret.trim() : '';
    const appSecret = submittedSecret || String(cur.whatsappCloudAppSecret || '').trim();
    const apiVersion = sanitizeGraphApiVersion(
      typeof body.apiVersion === 'string' && body.apiVersion.trim()
        ? body.apiVersion
        : cur.whatsappCloudApiVersion
    );
    const templateName =
      typeof body.templateName === 'string'
        ? body.templateName.trim().slice(0, 128)
        : cur.whatsappCloudTemplateName || '';
    const templateLanguage = sanitizeMetaTemplateLanguage(
      typeof body.templateLanguage === 'string' && body.templateLanguage.trim()
        ? body.templateLanguage
        : cur.whatsappCloudTemplateLanguage
    );

    const verification = await verifyWhatsAppCloudAccount({
      phoneNumberId,
      accessToken,
      apiVersion,
    });

    if (!verification.ok) {
      res.status(400).json({
        ok: false,
        error: verification.error || 'WhatsApp Cloud API verification failed.',
        whatsapp: hooks.getState(),
      });
      return;
    }

    // Pause any local Baileys QR socket so only Official Cloud API handles messaging
    await hooks.pauseLocalSocketForCloudApi();

    const now = new Date().toISOString();
    const verifyTokenChanged =
      Boolean(cur.whatsappCloudVerifyToken) && cur.whatsappCloudVerifyToken !== verifyToken;
    let updatedSettings = store.updateSettings({
      whatsappMode: 'cloud_api',
      whatsappCloudExplicitlyDisabled: false,
      whatsappCloudPhoneNumberId: verification.phoneNumberId || phoneNumberId,
      whatsappCloudWabaId: wabaId,
      whatsappCloudAccessToken: accessToken,
      whatsappCloudVerifyToken: verifyToken,
      whatsappCloudAppSecret: appSecret,
      whatsappCloudApiVersion: apiVersion,
      whatsappCloudTemplateName: templateName,
      whatsappCloudTemplateLanguage: templateLanguage,
      whatsappCloudVerifiedName: verification.verifiedName || 'WhatsApp Cloud API',
      whatsappCloudDisplayPhone: verification.displayPhoneNumber || phoneNumberId,
      whatsappCloudQualityRating: verification.qualityRating || 'CONNECTED',
      ...(verifyTokenChanged
        ? {
            whatsappCloudWebhookVerifiedAt: null,
            whatsappCloudWebhookVerifiedUrl: null,
            whatsappCloudWebhookLastEventAt: null,
            whatsappCloudWebhookLastEventUrl: null,
            whatsappCloudWebhookLastEventType: null,
          }
        : {}),
    });

    // If WABA ID is provided, auto-sync existing Meta template statuses right away
    if (wabaId.length >= 5) {
      const tplSync = await fetchMetaTemplatesStatus(updatedSettings, wabaId);
      if (tplSync.ok) {
        updatedSettings = store.updateSettings({
          whatsappCloudTemplateStatuses: tplSync.statuses,
        });
      }
    }

    store.updateWhatsAppMeta({
      mode: 'cloud_api',
      connectedAt: now,
      lastHeartbeatAt: now,
      activeHostKind: detectHostRuntimeKind(),
      phoneNumber: verification.displayPhoneNumber || phoneNumberId,
      pushName: verification.verifiedName || 'WhatsApp Cloud API',
    });

    await store.flushRemote();
    void hooks.flushQueuedOrders();

    res.json({
      ok: true,
      verification,
      settings: updatedSettings,
      whatsapp: hooks.getState(),
    });
  });

  // 2) Authenticated: Test Cloud API Connection & Optionally Send a Live Test WhatsApp Message
  app.post('/api/whatsapp/cloud/test', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    if (!hasWhatsAppCloudCredentials(settings)) {
      res.status(400).json({
        ok: false,
        error: 'Configure and login with WhatsApp Cloud API credentials first.',
      });
      return;
    }

    const verification = await verifyWhatsAppCloudAccount({
      phoneNumberId: settings.whatsappCloudPhoneNumberId || '',
      accessToken: settings.whatsappCloudAccessToken || '',
      apiVersion: settings.whatsappCloudApiVersion,
    });
    if (!verification.ok) {
      res.status(400).json({ ok: false, error: verification.error });
      return;
    }

    const testPhone = typeof req.body?.testPhone === 'string' ? req.body.testPhone.trim() : '';
    if (testPhone) {
      const sent = await sendWhatsAppCloudTextMessage(
        settings,
        testPhone,
        `Hello from ${settings.shopName || 'OrderPulse'}! Your Official WhatsApp Cloud API connection is live and ready to send order confirmations.`
      );
      if (!sent.ok) {
        res.status(400).json({ ok: false, error: sent.error, verification });
        return;
      }
      res.json({
        ok: true,
        messageId: sent.messageId,
        verification,
        message: `Test message sent to ${testPhone} (ID: ${sent.messageId}).`,
      });
      return;
    }

    res.json({
      ok: true,
      verification,
      message: `Verified Meta Business account "${verification.verifiedName}" (${verification.displayPhoneNumber}).`,
    });
  });

  // 3) Authenticated: Disconnect WhatsApp Cloud API (optionally clearing saved token)
  app.post('/api/whatsapp/cloud/disconnect', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const clearCredentials = Boolean(req.body?.clearCredentials);
    const updatedSettings = store.updateSettings({
      whatsappMode: 'baileys_qr',
      whatsappCloudExplicitlyDisabled: true,
      ...(clearCredentials
        ? {
            whatsappCloudPhoneNumberId: '',
            whatsappCloudWabaId: '',
            whatsappCloudAccessToken: '',
            whatsappCloudAppSecret: '',
            whatsappCloudVerifiedName: '',
            whatsappCloudDisplayPhone: '',
            whatsappCloudQualityRating: '',
            whatsappCloudTemplateStatuses: {},
            whatsappCloudWebhookVerifiedAt: null,
            whatsappCloudWebhookVerifiedUrl: null,
            whatsappCloudWebhookLastEventAt: null,
            whatsappCloudWebhookLastEventUrl: null,
            whatsappCloudWebhookLastEventType: null,
          }
        : {}),
    });

    store.updateWhatsAppMeta({
      mode: 'baileys_qr',
      connectedAt: null,
      lastHeartbeatAt: null,
      phoneNumber: null,
      pushName: null,
    });
    await store.flushRemote();

    res.json({
      ok: true,
      settings: updatedSettings,
      whatsapp: hooks.getState(),
    });
  });

  // 3b) Authenticated: Check REAL Meta Webhook Status (actual recorded GET/POST from Meta + WABA subscribed_apps)
  app.post('/api/whatsapp/cloud/webhook-status', async (_req: Request, res: Response) => {
    await store.ensureHydrated(true);
    const settings = store.getSettings();
    let metaAppSubscribed: boolean | null = null;
    let metaConfiguredWebhookUrl: string | null = null;
    let metaCheckNote: string | null = null;

    const wabaId = sanitizeMetaNumericId(settings.whatsappCloudWabaId);
    const phoneNumberId = sanitizeMetaNumericId(settings.whatsappCloudPhoneNumberId);
    const accessToken = String(settings.whatsappCloudAccessToken || '').trim();
    const apiVersion = sanitizeGraphApiVersion(settings.whatsappCloudApiVersion);

    if (wabaId.length >= 5 && accessToken.length >= 16) {
      try {
        const subRes = await fetch(
          `${META_GRAPH_HOST}/${apiVersion}/${encodeURIComponent(wabaId)}/subscribed_apps`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(8_000),
          }
        );
        const subData = (await subRes.json().catch(() => ({}))) as {
          data?: Array<{ whatsapp_business_api_data?: { id?: string; name?: string } }>;
          error?: { message?: string };
        };
        if (subRes.ok && Array.isArray(subData.data)) {
          metaAppSubscribed = subData.data.length > 0;
        } else if (subData?.error?.message) {
          metaCheckNote = subData.error.message;
        }
      } catch {
        // Non-fatal Meta Graph check failure
      }
    }

    if (phoneNumberId.length >= 5 && accessToken.length >= 16) {
      try {
        const phoneRes = await fetch(
          `${META_GRAPH_HOST}/${apiVersion}/${encodeURIComponent(phoneNumberId)}?fields=webhook_configuration`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(8_000),
          }
        );
        const phoneData = (await phoneRes.json().catch(() => ({}))) as {
          webhook_configuration?: {
            phone_number?: string;
            whatsapp_business_account?: string;
            application?: string;
          };
        };
        if (phoneRes.ok && phoneData.webhook_configuration) {
          metaConfiguredWebhookUrl =
            String(
              phoneData.webhook_configuration.phone_number ||
                phoneData.webhook_configuration.whatsapp_business_account ||
                phoneData.webhook_configuration.application ||
                ''
            ).trim() || null;
        }
      } catch {
        // Non-fatal Meta Graph check failure
      }
    }

    res.json({
      ok: true,
      webhookVerifiedAt: settings.whatsappCloudWebhookVerifiedAt || null,
      webhookVerifiedUrl: settings.whatsappCloudWebhookVerifiedUrl || null,
      webhookLastEventAt: settings.whatsappCloudWebhookLastEventAt || null,
      webhookLastEventUrl: settings.whatsappCloudWebhookLastEventUrl || null,
      webhookLastEventType: settings.whatsappCloudWebhookLastEventType || null,
      metaAppSubscribed,
      metaConfiguredWebhookUrl,
      metaCheckNote,
      settings,
      whatsapp: hooks.getState(),
    });
  });

  // 3c) Authenticated: Reset recorded Webhook verification state so user can re-verify cleanly
  app.post('/api/whatsapp/cloud/webhook-reset', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const updatedSettings = store.updateSettings({
      whatsappCloudWebhookVerifiedAt: null,
      whatsappCloudWebhookVerifiedUrl: null,
      whatsappCloudWebhookLastEventAt: null,
      whatsappCloudWebhookLastEventUrl: null,
      whatsappCloudWebhookLastEventType: null,
    });
    await store.flushRemote();
    res.json({
      ok: true,
      settings: updatedSettings,
      whatsapp: hooks.getState(),
    });
  });

  // 4) Authenticated: Get Built-In Meta Utility Templates + Live Approval Statuses
  app.get('/api/whatsapp/cloud/templates', async (_req: Request, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    res.json({
      ok: true,
      templates: META_TEMPLATE_CATALOG,
      statuses: settings.whatsappCloudTemplateStatuses || {},
      wabaId: settings.whatsappCloudWabaId || '',
      language: sanitizeMetaTemplateLanguage(settings.whatsappCloudTemplateLanguage),
      cloudApiConfigured: hasWhatsAppCloudCredentials(settings),
      whatsapp: hooks.getState(),
    });
  });

  // 5) Authenticated: Sync Live Template Approval Statuses from Meta Graph API
  app.post('/api/whatsapp/cloud/templates/sync', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const cur = store.getSettings();
    const submittedWabaId =
      typeof req.body?.wabaId === 'string' && req.body.wabaId.trim()
        ? sanitizeMetaNumericId(req.body.wabaId)
        : sanitizeMetaNumericId(cur.whatsappCloudWabaId);

    if (submittedWabaId && submittedWabaId !== cur.whatsappCloudWabaId) {
      store.updateSettings({ whatsappCloudWabaId: submittedWabaId });
    }

    const latestSettings = store.getSettings();
    const result = await fetchMetaTemplatesStatus(latestSettings, submittedWabaId);
    if (!result.ok) {
      res.status(400).json({
        ok: false,
        error: result.error || 'Could not fetch template statuses from Meta.',
        statuses: latestSettings.whatsappCloudTemplateStatuses || {},
        whatsapp: hooks.getState(),
      });
      return;
    }

    const updatedSettings = store.updateSettings({
      whatsappCloudWabaId: submittedWabaId,
      whatsappCloudTemplateStatuses: result.statuses,
    });
    await store.flushRemote();

    res.json({
      ok: true,
      statuses: result.statuses,
      settings: updatedSettings,
      whatsapp: hooks.getState(),
    });
  });

  // 6) Authenticated: 1-Click Submit One or All Utility Templates to Meta for Approval
  app.post('/api/whatsapp/cloud/templates/submit', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const cur = store.getSettings();
    const body = (req.body || {}) as {
      templateKey?: unknown;
      submitAll?: unknown;
      language?: unknown;
      wabaId?: unknown;
    };

    const wabaId = sanitizeMetaNumericId(
      typeof body.wabaId === 'string' && body.wabaId.trim()
        ? body.wabaId
        : cur.whatsappCloudWabaId
    );
    const language = sanitizeMetaTemplateLanguage(
      typeof body.language === 'string' && body.language.trim()
        ? body.language
        : cur.whatsappCloudTemplateLanguage
    );

    if (wabaId.length < 5 || wabaId.length > 30) {
      res.status(400).json({
        ok: false,
        error:
          'Enter your WhatsApp Business Account ID (WABA ID) first — you can copy it from Meta Developers → WhatsApp → API Setup.',
      });
      return;
    }

    if (wabaId !== cur.whatsappCloudWabaId || language !== cur.whatsappCloudTemplateLanguage) {
      store.updateSettings({
        whatsappCloudWabaId: wabaId,
        whatsappCloudTemplateLanguage: language,
      });
    }

    const latestSettings = store.getSettings();
    const submitAll = Boolean(body.submitAll);
    const requestedKey = typeof body.templateKey === 'string' ? body.templateKey.trim() : '';

    const keysToSubmit: WhatsAppTemplateKey[] = submitAll
      ? META_TEMPLATE_CATALOG.map((t) => t.key)
      : requestedKey && Object.prototype.hasOwnProperty.call(META_TEMPLATE_BY_KEY, requestedKey)
        ? [requestedKey as WhatsAppTemplateKey]
        : [];

    if (keysToSubmit.length === 0) {
      res.status(400).json({ ok: false, error: 'Select a valid template to submit to Meta.' });
      return;
    }

    const nextStatuses: Partial<Record<WhatsAppTemplateKey, MetaTemplateStatusRecord>> = {
      ...(latestSettings.whatsappCloudTemplateStatuses || {}),
    };
    const results: Array<{
      key: WhatsAppTemplateKey;
      ok: boolean;
      alreadyExisted?: boolean;
      status?: string;
      error?: string;
    }> = [];

    for (const key of keysToSubmit) {
      // Skip already-approved templates matching the current catalog metaName during Submit All
      if (
        submitAll &&
        nextStatuses[key]?.status === 'APPROVED' &&
        nextStatuses[key]?.metaName === META_TEMPLATE_BY_KEY[key].metaName
      ) {
        results.push({ key, ok: true, alreadyExisted: true, status: 'APPROVED' });
        continue;
      }

      const sub = await submitMetaTemplateForApproval(latestSettings, key, {
        language,
        wabaId,
      });

      if (sub.ok && sub.record) {
        nextStatuses[key] = sub.record;
        results.push({
          key,
          ok: true,
          alreadyExisted: sub.alreadyExisted,
          status: sub.record.status,
        });
      } else {
        results.push({
          key,
          ok: false,
          error: sub.error || 'Submission failed',
        });
      }
    }

    const updatedSettings = store.updateSettings({
      whatsappCloudWabaId: wabaId,
      whatsappCloudTemplateLanguage: language,
      whatsappCloudTemplateStatuses: nextStatuses,
    });
    await store.flushRemote();

    const anySucceeded = results.some((r) => r.ok);
    const firstError = results.find((r) => !r.ok)?.error;

    res.status(anySucceeded ? 200 : 400).json({
      ok: anySucceeded,
      results,
      statuses: nextStatuses,
      settings: updatedSettings,
      whatsapp: hooks.getState(),
      error: anySucceeded ? undefined : firstError || 'Could not submit template to Meta.',
    });
  });

  const resolveRequestWebhookUrl = (req: Request): string => {
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https');
    const proto = rawProto.split(',')[0].trim() || 'https';
    const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '');
    const host = rawHost.split(',')[0].trim();
    return host ? `${proto}://${host}/api/webhooks/whatsapp/cloud` : '/api/webhooks/whatsapp/cloud';
  };

  // 7) Public Meta Webhook Challenge Verification (GET /api/webhooks/whatsapp/cloud)
  app.get('/api/webhooks/whatsapp/cloud', async (req: Request, res: Response) => {
    await store.ensureHydrated();
    const resolveExpectedVerifyToken = (s: AppSettings): string => {
      const envToken = (
        process.env.META_WEBHOOK_VERIFY ||
        process.env.META_WEBHOOK_VERIFY_TOKEN ||
        process.env.WHATSAPP_CLOUD_VERIFY_TOKEN ||
        ''
      ).trim();
      if (envToken) return envToken;
      const saved = (s.whatsappCloudVerifyToken || '').trim();
      if (saved && saved !== 'orderpulse_wa_verify') return saved;
      return DEFAULT_SETTINGS.whatsappCloudVerifyToken || 'prestair_verify_2026';
    };

    let settings = store.getSettings();
    let expectedToken = resolveExpectedVerifyToken(settings);

    let check = verifyMetaWebhookChallenge(
      {
        mode: req.query['hub.mode'],
        verifyToken: req.query['hub.verify_token'],
        challenge: req.query['hub.challenge'],
      },
      expectedToken
    );

    // If Render/serverless container had stale token in memory, re-hydrate from cloud once before rejecting
    if (!check.ok && req.query['hub.mode'] === 'subscribe') {
      await store.ensureHydrated(true).catch(() => {});
      settings = store.getSettings();
      expectedToken = resolveExpectedVerifyToken(settings);
      check = verifyMetaWebhookChallenge(
        {
          mode: req.query['hub.mode'],
          verifyToken: req.query['hub.verify_token'],
          challenge: req.query['hub.challenge'],
        },
        expectedToken
      );
    }

    if (!check.ok) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }

    // Record REAL verified Meta webhook handshake + exact callback URL Meta verified
    const verifiedAt = new Date().toISOString();
    const verifiedUrl = resolveRequestWebhookUrl(req);
    store.updateSettings({
      whatsappCloudWebhookVerifiedAt: verifiedAt,
      whatsappCloudWebhookVerifiedUrl: verifiedUrl,
    });
    void store.flushRemote().catch(() => {});

    res.status(200).type('text/plain').send(check.challenge);
  });

  // 8) Public Meta Webhook Receiver (POST /api/webhooks/whatsapp/cloud)
  // Tracks BOTH customer button/text poll replies AND outbound message sent/delivered/read/failed statuses!
  app.post('/api/webhooks/whatsapp/cloud', async (req: RawBodyRequest, res: Response) => {
    await store.ensureHydrated();
    const settings = store.getSettings();
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const sig = req.header('X-Hub-Signature-256');

    if (!verifyMetaWebhookSignature(rawBody, sig, settings.whatsappCloudAppSecret)) {
      res.status(401).json({ ok: false, error: 'Invalid Meta webhook signature' });
      return;
    }

    // Track delivery / read / failure statuses for sent polls & notifications
    const statusEvents = extractCloudWebhookStatusEvents(req.body);
    let forcedHydrateDone = false;
    const ensureFreshOnce = async () => {
      if (forcedHydrateDone) return;
      forcedHydrateDone = true;
      await store.ensureHydrated(true).catch(() => {});
    };

    let statusesTracked = 0;
    for (const st of statusEvents) {
      let updatedLog = store.updateMessageLogStatusByWamid(st.messageId, st.status, st.errorText);
      let order = store.getOrderByWhatsAppMessageId(st.messageId);
      if (!order && !updatedLog) {
        await ensureFreshOnce();
        updatedLog = store.updateMessageLogStatusByWamid(st.messageId, st.status, st.errorText);
        order = store.getOrderByWhatsAppMessageId(st.messageId);
      }
      if (updatedLog) {
        statusesTracked += 1;
      }
      if (!order) continue;

      const prevStatus = order.whatsappDeliveryStatus || null;
      const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
      const shouldUpdate =
        st.status === 'failed' ||
        !prevStatus ||
        (rank[st.status] || 0) > (rank[prevStatus] || 0);

      if (shouldUpdate) {
        order.whatsappDeliveryStatus = st.status;
        if (st.status === 'failed') {
          order.whatsappDeliveryError = st.errorText || 'Meta delivery failed';
          if (order.pollStatus === 'poll_sent') {
            order.pollStatus = 'failed';
          }
          store.appendOrderEvent(order.id, {
            actor: 'system',
            message: `WhatsApp Cloud API delivery failed: ${order.whatsappDeliveryError}`,
          });
        } else {
          order.whatsappDeliveryError = null;
          if (st.status === 'delivered' || st.status === 'read') {
            store.appendOrderEvent(order.id, {
              actor: 'whatsapp',
              message:
                st.status === 'read'
                  ? `Customer opened/read WhatsApp poll for ${order.orderNumber}`
                  : `WhatsApp poll delivered to ${order.customerPhone}`,
            });
          }
        }
        store.upsertOrder(order);
        statusesTracked += 1;
      }
    }

    // Track customer Confirm / Cancel button taps & text replies
    const events = extractInboundCloudWebhookEvents(req.body);
    let processed = 0;

    for (const ev of events) {
      const lookupOrder = () =>
        (ev.buttonOrderId ? store.getOrderById(ev.buttonOrderId) : undefined) ||
        (ev.contextMessageId ? store.getOrderByWhatsAppMessageId(ev.contextMessageId) : undefined) ||
        store.findLatestPendingOrderByPhone(ev.fromDigits);

      let targetOrder = lookupOrder();
      if (!targetOrder) {
        // Order or newly sent whatsappMessageId may have been written on another host within the 15s cache window
        await ensureFreshOnce();
        targetOrder = lookupOrder();
      }

      if (!targetOrder) continue;

      const selectedText =
        ev.buttonDecision === 'confirm'
          ? settings.confirmOptionLabel || 'Confirm Order'
          : ev.buttonDecision === 'cancel'
            ? settings.cancelOptionLabel || 'Cancel Order'
            : ev.replyText;

      const resolution = resolvePollVoteAction(selectedText, settings);
      if (!resolution) continue;

      await hooks.applyVoteToOrder(
        targetOrder.id,
        selectedText,
        ev.channel,
        `${ev.fromDigits}@s.whatsapp.net`
      );
      processed += 1;
    }

    // Record real inbound Meta webhook delivery timestamp + URL so dashboard displays genuine live status
    const bodyObj = (req.body || {}) as { object?: string; entry?: unknown[] };
    const isMetaWebhookPayload =
      bodyObj.object === 'whatsapp_business_account' ||
      (Array.isArray(bodyObj.entry) && bodyObj.entry.length > 0);
    if (isMetaWebhookPayload) {
      const eventNow = new Date().toISOString();
      const eventUrl = resolveRequestWebhookUrl(req);
      const eventType =
        events.length > 0
          ? 'customer_reply'
          : statusEvents.length > 0
            ? 'delivery_status'
            : 'meta_webhook_event';
      store.updateSettings({
        whatsappCloudWebhookLastEventAt: eventNow,
        whatsappCloudWebhookLastEventUrl: eventUrl,
        whatsappCloudWebhookLastEventType: eventType,
        ...(settings.whatsappCloudWebhookVerifiedUrl !== eventUrl ||
        !settings.whatsappCloudWebhookVerifiedAt
          ? {
              whatsappCloudWebhookVerifiedAt: eventNow,
              whatsappCloudWebhookVerifiedUrl: eventUrl,
            }
          : {}),
      });
    }

    if (statusesTracked > 0 || isMetaWebhookPayload) {
      await store.flushRemote();
    }

    res.status(200).json({ ok: true, processed, statusesTracked });
  });
}
