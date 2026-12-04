import React from 'react';
import {
  Check,
  CheckCheck,
  Clock,
  AlertTriangle,
  XCircle,
  CheckCircle2,
  Send,
  Truck,
  User,
  ShieldAlert,
  ExternalLink,
  MessageCircle,
  HelpCircle,
} from 'lucide-react';
import type { AppSettings, OrderRecord } from '../lib/types';

interface WhatsAppChatCardProps {
  order: OrderRecord;
  settings: AppSettings;
  onResendPoll?: (orderId: string) => Promise<void> | void;
  onSendTracking?: (orderId: string) => Promise<void> | void;
  onOpenCancelModal?: (order: OrderRecord) => void;
  onConfirmOrder?: (order: OrderRecord) => void;
  busyOrderId?: string | null;
  className?: string;
}

function formatChatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatChatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function computeResponseDelay(pollSentIso: string | null, respondedIso: string | null): string | null {
  if (!pollSentIso || !respondedIso) return null;
  const t1 = Date.parse(pollSentIso);
  const t2 = Date.parse(respondedIso);
  if (!Number.isFinite(t1) || !Number.isFinite(t2) || t2 < t1) return null;
  const diffMinutes = Math.round((t2 - t1) / 60000);
  if (diffMinutes < 1) return 'under 1 min';
  if (diffMinutes === 1) return '1 min';
  if (diffMinutes < 60) return `${diffMinutes} mins`;
  const diffHours = Math.floor(diffMinutes / 60);
  const remMinutes = diffMinutes % 60;
  return remMinutes > 0 ? `${diffHours}h ${remMinutes}m` : `${diffHours}h`;
}

export const WhatsAppChatCard: React.FC<WhatsAppChatCardProps> = ({
  order,
  settings,
  onResendPoll,
  onSendTracking,
  onOpenCancelModal,
  onConfirmOrder,
  busyOrderId,
  className = '',
}) => {
  const isBusy = busyOrderId === order.id;
  const responseDelay = computeResponseDelay(order.pollSentAt, order.respondedAt);

  // Determine Customer Poll Click Status
  const isConfirmed = order.pollStatus === 'confirmed';
  const isCancelled = order.pollStatus === 'cancelled_by_user';
  const isWaiting = order.pollStatus === 'poll_sent';
  const isUncontacted = order.pollStatus === 'uncontacted';

  const customerPhoneClean = (order.customerPhone || '').replaceAll(/[^\d+]/g, '');
  const waChatUrl = customerPhoneClean
    ? `https://wa.me/${customerPhoneClean.replace('+', '')}`
    : undefined;

  // Render WhatsApp delivery tick icon
  const renderDeliveryTick = (status?: string | null) => {
    switch (status) {
      case 'read':
        return (
          <span title="Read by customer (Blue double check)" className="inline-flex items-center">
            <CheckCheck className="h-3.5 w-3.5 text-sky-400" />
          </span>
        );
      case 'delivered':
        return (
          <span title="Delivered to phone (Double check)" className="inline-flex items-center">
            <CheckCheck className="h-3.5 w-3.5 text-slate-400" />
          </span>
        );
      case 'failed':
        return (
          <span title="Delivery failed" className="inline-flex items-center">
            <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
          </span>
        );
      case 'sent':
      default:
        return (
          <span title="Sent to WhatsApp (Single check)" className="inline-flex items-center">
            <Check className="h-3.5 w-3.5 text-slate-400" />
          </span>
        );
    }
  };

  return (
    <div
      data-testid={`whatsapp-chat-card-${order.id}`}
      className={`overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900/90 shadow-xl backdrop-blur-md ${className}`}
    >
      {/* 1. Header: WhatsApp Contact Bar */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/80 px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white shadow-md shadow-emerald-950/40">
            <MessageCircle className="h-5 w-5 fill-current" aria-hidden="true" />
            <span
              className={`absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-slate-950 ${
                isWaiting ? 'bg-amber-400 animate-pulse' : isConfirmed ? 'bg-emerald-400' : 'bg-slate-400'
              }`}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-white">
                {order.customerName}
              </span>
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.2 font-mono text-[10px] font-medium text-emerald-300">
                WhatsApp
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-xs text-slate-400">
              <span>{order.customerPhone || 'No phone'}</span>
              {waChatUrl && (
                <a
                  href={waChatUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="Open direct WhatsApp conversation"
                  className="inline-flex items-center gap-0.5 text-[11px] text-emerald-400 hover:text-emerald-300 hover:underline"
                >
                  <span>Chat</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Live Delivery State Badge */}
        <div className="text-right shrink-0">
          <div className="flex items-center justify-end gap-1 font-mono text-[11px] font-medium text-slate-300">
            <span>Tick:</span>
            {renderDeliveryTick(order.whatsappDeliveryStatus || (order.pollSentAt ? 'delivered' : 'sent'))}
            <span className="uppercase text-[10px] text-slate-400">
              {order.whatsappDeliveryStatus || (order.pollSentAt ? 'Delivered' : 'Queued')}
            </span>
          </div>
          <div className="text-[10px] text-slate-400">
            {order.pollSentAt ? `Sent ${formatChatTime(order.pollSentAt)}` : 'Waiting to send'}
          </div>
        </div>
      </div>

      {/* 2. Poll Click & Response Status Card / Banner */}
      <div className="border-b border-slate-800/80 bg-slate-950/40 p-3.5">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Confirmation Poll Status
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            Order #{order.orderNumber}
          </span>
        </div>

        {isConfirmed ? (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/25 text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-emerald-200">
                    Customer Clicked &ldquo;{settings.confirmOptionLabel || 'Confirm Order'}&rdquo; via Poll
                  </p>
                  <span className="rounded border border-emerald-500/40 bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300 uppercase">
                    Poll Clicked ✓
                  </span>
                </div>
                <p className="mt-1 text-xs text-emerald-300/85">
                  Responded at {formatChatDateTime(order.respondedAt)}
                  {responseDelay ? ` (${responseDelay} after poll sent)` : ''} · Channel:{' '}
                  <span className="font-semibold text-white">
                    {order.responseChannel === 'whatsapp_poll'
                      ? 'WhatsApp Interactive Poll Button'
                      : order.responseChannel === 'whatsapp_text'
                      ? 'WhatsApp Message Reply'
                      : 'Manual Staff Override'}
                  </span>
                </p>
              </div>
            </div>
          </div>
        ) : isCancelled ? (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-500/25 text-rose-400">
                <XCircle className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-rose-200">
                    {order.responseChannel === 'manual'
                      ? 'Order Cancelled Manually by Staff'
                      : `Customer Clicked "${settings.cancelOptionLabel || 'Cancel Order'}" via Poll`}
                  </p>
                  <span className="rounded border border-rose-500/40 bg-rose-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-300 uppercase">
                    Cancelled ✗
                  </span>
                </div>

                {/* Prominent Mandatory Cancellation Reason */}
                <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-950/60 p-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-300">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>Cancellation Reason:</span>
                  </div>
                  <p className="mt-0.5 text-xs font-medium text-rose-100 break-words">
                    {order.cancellationReason || 'No specific reason recorded'}
                  </p>
                </div>

                <p className="mt-2 text-xs text-rose-300/80">
                  Cancelled at {formatChatDateTime(order.shopifyCancelledAt || order.respondedAt)} · Action:{' '}
                  <span className="font-semibold text-white">
                    {order.responseChannel === 'manual'
                      ? 'Staff Dashboard Override'
                      : order.responseChannel === 'whatsapp_poll'
                      ? 'Customer WhatsApp Poll Tap'
                      : 'Customer WhatsApp Text'}
                  </span>
                </p>
              </div>
            </div>
          </div>
        ) : isWaiting ? (
          <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 p-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/25 text-amber-400 animate-pulse">
                <Clock className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-amber-200">
                    Confirmation Poll Sent · Waiting for Customer Tap
                  </p>
                  <span className="rounded border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300 uppercase">
                    Not Clicked Yet
                  </span>
                </div>
                <p className="mt-1 text-xs text-amber-300/85">
                  Poll message was delivered to customer&apos;s WhatsApp at{' '}
                  <span className="font-semibold text-white">
                    {formatChatDateTime(order.pollSentAt)}
                  </span>
                  . Waiting for customer to tap &ldquo;Confirm&rdquo; or &ldquo;Cancel&rdquo;.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-700/60 bg-slate-800/40 p-3">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <HelpCircle className="h-4 w-4 text-slate-400 shrink-0" />
              <span>
                Poll is queued or uncontacted yet. Click &ldquo;Send Poll&rdquo; below to dispatch now.
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 3. Authentic WhatsApp Chat Thread Container */}
      <div className="relative min-h-[320px] max-h-[460px] overflow-y-auto bg-slate-950 p-4 space-y-3.5">
        {/* Subtle WhatsApp chat pattern overlay */}
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.035]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 25px 25px, #10b981 2%, transparent 0%), radial-gradient(circle at 75px 75px, #10b981 2%, transparent 0%)',
            backgroundSize: '100px 100px',
          }}
        />

        {/* Encrypted Notice Banner */}
        <div className="flex justify-center">
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/20 bg-amber-950/30 px-3 py-1 text-[11px] text-amber-200/90 shadow-xs">
            <span>🔒 Messages are encrypted &amp; logged via Official WhatsApp Business API</span>
          </div>
        </div>

        {/* Bubble 1: OUTBOUND Confirmation Poll Message (Store -> Customer) */}
        <div className="flex justify-end">
          <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tr-xs border border-emerald-800/40 bg-emerald-950/80 p-3.5 text-slate-100 shadow-md">
            <div className="flex items-center justify-between gap-3 border-b border-emerald-800/40 pb-1.5 mb-2">
              <span className="text-[11px] font-bold tracking-tight text-emerald-400">
                {settings.shopName || 'Store Order Confirmation'}
              </span>
              <span className="font-mono text-[10px] text-emerald-300/70">
                {formatChatTime(order.pollSentAt || order.createdAt)}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-slate-100 whitespace-pre-line">
              {order.pollQuestion || (
                <>
                  Hello <span className="font-semibold text-white">{order.customerName}</span>! 👋
                  {'\n'}Thank you for your order with{' '}
                  <span className="font-semibold text-white">{settings.shopName || 'our store'}</span>!
                  {'\n\n'}
                  📦 <span className="font-medium text-emerald-200">Items:</span> {order.lineItemsSummary}
                  {'\n'}
                  💰 <span className="font-medium text-emerald-200">Total:</span> {order.currency} {order.totalPrice} ({order.paymentMethod || 'COD'})
                  {order.destinationPincode && (
                    <>
                      {'\n'}
                      📍 <span className="font-medium text-emerald-200">Pincode:</span> {order.destinationPincode}
                    </>
                  )}
                  {'\n\n'}
                  👉 Please confirm your order by tapping below:
                </>
              )}
            </p>

            {/* Visual WhatsApp Poll Option Buttons */}
            <div className="mt-3 space-y-1.5">
              <div
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold transition-all ${
                  isConfirmed
                    ? 'border-emerald-400 bg-emerald-500/30 text-emerald-200 ring-2 ring-emerald-400/50'
                    : 'border-emerald-700/50 bg-emerald-900/40 text-emerald-100 opacity-90'
                }`}
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className={`h-4 w-4 ${isConfirmed ? 'text-emerald-400' : 'text-slate-400'}`} />
                  <span>{settings.confirmOptionLabel || 'Confirm Order'}</span>
                </div>
                {isConfirmed && (
                  <span className="rounded bg-emerald-500/30 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300 uppercase">
                    Customer Clicked ✓
                  </span>
                )}
              </div>

              <div
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold transition-all ${
                  isCancelled && order.responseChannel === 'whatsapp_poll'
                    ? 'border-rose-400 bg-rose-500/30 text-rose-200 ring-2 ring-rose-400/50'
                    : 'border-slate-700/60 bg-slate-900/50 text-slate-300 opacity-80'
                }`}
              >
                <div className="flex items-center gap-2">
                  <XCircle className={`h-4 w-4 ${isCancelled ? 'text-rose-400' : 'text-slate-400'}`} />
                  <span>{settings.cancelOptionLabel || 'Cancel Order'}</span>
                </div>
                {isCancelled && order.responseChannel === 'whatsapp_poll' && (
                  <span className="rounded bg-rose-500/30 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-300 uppercase">
                    Customer Clicked ✗
                  </span>
                )}
              </div>
            </div>

            {/* Bubble Delivery Footer with ticks */}
            <div className="mt-2.5 flex items-center justify-end gap-1 font-mono text-[10px] text-emerald-300/70">
              <span>{formatChatTime(order.pollSentAt || order.createdAt)}</span>
              {renderDeliveryTick(order.whatsappDeliveryStatus || (order.pollSentAt ? 'read' : 'sent'))}
            </div>
          </div>
        </div>

        {/* Bubble 2: INBOUND Customer Response (Customer -> Store) */}
        {(isConfirmed || isCancelled) && order.respondedAt && (
          <div className="flex justify-start">
            <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tl-xs border border-slate-700/80 bg-slate-800/95 p-3.5 text-slate-100 shadow-md">
              <div className="flex items-center justify-between gap-3 border-b border-slate-700 pb-1 mb-1.5">
                <span className="text-[11px] font-bold text-slate-200 flex items-center gap-1.5">
                  <User className="h-3 w-3 text-slate-400" />
                  {order.customerName}
                </span>
                <span className="font-mono text-[10px] text-slate-400">
                  {formatChatTime(order.respondedAt)}
                </span>
              </div>

              {order.responseChannel === 'whatsapp_poll' ? (
                <div>
                  <div className="inline-flex items-center gap-1 rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] font-mono text-slate-300 mb-1">
                    <span>WhatsApp Poll Tap</span>
                  </div>
                  <p className="text-xs font-medium text-white">
                    Selected:{' '}
                    <span
                      className={`font-bold ${
                        isConfirmed ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      &ldquo;{isConfirmed ? (settings.confirmOptionLabel || 'Confirm Order') : (settings.cancelOptionLabel || 'Cancel Order')}&rdquo;
                    </span>
                  </p>
                </div>
              ) : order.responseChannel === 'whatsapp_text' ? (
                <div>
                  <div className="inline-flex items-center gap-1 rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] font-mono text-slate-300 mb-1">
                    <span>WhatsApp Text Reply</span>
                  </div>
                  <p className="text-xs font-medium text-white">
                    Customer replied: &ldquo;{isConfirmed ? 'Confirm' : 'Cancel'}&rdquo;
                  </p>
                </div>
              ) : (
                <div>
                  <div className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-mono text-amber-300 mb-1">
                    <span>Manual Staff Update</span>
                  </div>
                  <p className="text-xs font-medium text-white">
                    Order marked as{' '}
                    <span className="font-bold text-amber-200">
                      {isConfirmed ? 'Confirmed' : 'Cancelled'}
                    </span>{' '}
                    by staff.
                  </p>
                  {order.cancellationReason && (
                    <p className="mt-1 text-xs text-rose-300">
                      Reason: <span className="font-semibold text-white">{order.cancellationReason}</span>
                    </p>
                  )}
                </div>
              )}

              <div className="mt-1.5 flex items-center justify-end font-mono text-[10px] text-slate-400">
                <span>{formatChatTime(order.respondedAt)}</span>
              </div>
            </div>
          </div>
        )}

        {/* Bubble 3: OUTBOUND Auto-Acknowledgment / Status Notice */}
        {isConfirmed && (
          <div className="flex justify-end">
            <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tr-xs border border-emerald-800/40 bg-emerald-950/80 p-3 text-slate-100 shadow-md">
              <p className="text-xs leading-relaxed text-slate-100">
                ✅ <span className="font-bold text-emerald-300">Thank you for confirming!</span>
                {'\n'}Your order <span className="font-semibold text-white">#{order.orderNumber}</span> has been confirmed and scheduled for dispatch. We will send you the live tracking link as soon as your parcel is handed to the courier.
              </p>
              <div className="mt-2 flex items-center justify-end gap-1 font-mono text-[10px] text-emerald-300/70">
                <span>{formatChatTime(order.confirmNoticeSentAt || order.respondedAt)}</span>
                <CheckCheck className="h-3.5 w-3.5 text-sky-400" />
              </div>
            </div>
          </div>
        )}

        {isCancelled && (
          <div className="flex justify-end">
            <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tr-xs border border-rose-800/40 bg-rose-950/80 p-3 text-slate-100 shadow-md">
              <p className="text-xs leading-relaxed text-slate-100">
                ❌ Order <span className="font-semibold text-white">#{order.orderNumber}</span> has been cancelled.
                {order.cancellationReason && (
                  <>
                    {'\n'}
                    <span className="font-medium text-rose-200">Reason:</span> {order.cancellationReason}
                  </>
                )}
                {'\n'}If you have any questions or wish to re-order, reply directly here.
              </p>
              <div className="mt-2 flex items-center justify-end gap-1 font-mono text-[10px] text-rose-300/70">
                <span>{formatChatTime(order.cancelNoticeSentAt || order.shopifyCancelledAt || order.respondedAt)}</span>
                <CheckCheck className="h-3.5 w-3.5 text-slate-400" />
              </div>
            </div>
          </div>
        )}

        {/* Bubble 4: OUTBOUND Tracking Notice */}
        {(order.trackingSentAt || order.trackingUrl || order.trackingNumber) && (
          <div className="flex justify-end">
            <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tr-xs border border-emerald-800/40 bg-emerald-950/80 p-3 text-slate-100 shadow-md">
              <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300 mb-1">
                <Truck className="h-3.5 w-3.5" />
                <span>Order Dispatched &amp; Tracking Active</span>
              </div>
              <p className="text-xs leading-relaxed text-slate-200">
                🚚 Your order <span className="font-semibold text-white">#{order.orderNumber}</span> has been shipped
                {order.trackingCompany ? ` via ${order.trackingCompany}` : ''}!
                {order.trackingNumber && (
                  <>
                    {'\n'}AWB: <span className="font-mono font-semibold text-white">{order.trackingNumber}</span>
                  </>
                )}
              </p>
              {order.trackingUrl && (
                <div className="mt-2">
                  <a
                    href={order.trackingUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30"
                  >
                    <span>Track Live Delivery</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
              <div className="mt-2 flex items-center justify-end gap-1 font-mono text-[10px] text-emerald-300/70">
                <span>{formatChatTime(order.trackingSentAt || order.fulfilledAt)}</span>
                <CheckCheck className="h-3.5 w-3.5 text-sky-400" />
              </div>
            </div>
          </div>
        )}

        {/* Bubble 5: OUTBOUND Out for Delivery Notice */}
        {order.outForDeliverySentAt && (
          <div className="flex justify-end">
            <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tr-xs border border-sky-800/40 bg-sky-950/80 p-3 text-slate-100 shadow-md">
              <p className="text-xs leading-relaxed text-slate-100">
                🛵 <span className="font-bold text-sky-300">Out for Delivery!</span>
                {'\n'}Your parcel for order <span className="font-semibold text-white">#{order.orderNumber}</span> is out with the courier delivery partner today. Please keep your phone available!
              </p>
              <div className="mt-2 flex items-center justify-end gap-1 font-mono text-[10px] text-sky-300/70">
                <span>{formatChatTime(order.outForDeliverySentAt)}</span>
                <CheckCheck className="h-3.5 w-3.5 text-sky-400" />
              </div>
            </div>
          </div>
        )}

        {/* Bubble 6: OUTBOUND Delivered Notice */}
        {(order.deliveredNoticeSentAt || order.deliveredAt) && (
          <div className="flex justify-end">
            <div className="relative max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-tr-xs border border-emerald-800/40 bg-emerald-950/80 p-3 text-slate-100 shadow-md">
              <p className="text-xs leading-relaxed text-slate-100">
                🎉 <span className="font-bold text-emerald-300">Delivered Successfully!</span>
                {'\n'}Your order <span className="font-semibold text-white">#{order.orderNumber}</span> was delivered. Thank you for shopping with us!
              </p>
              <div className="mt-2 flex items-center justify-end gap-1 font-mono text-[10px] text-emerald-300/70">
                <span>{formatChatTime(order.deliveredNoticeSentAt || order.deliveredAt)}</span>
                <CheckCheck className="h-3.5 w-3.5 text-emerald-400" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4. Footer Quick Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/90 p-3">
        <div className="flex items-center gap-1.5">
          {onResendPoll && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onResendPoll(order.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5 text-slate-400" />
              <span>Resend Poll</span>
            </button>
          )}

          {(order.trackingUrl || order.trackingNumber) && onSendTracking && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onSendTracking(order.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <Truck className="h-3.5 w-3.5" />
              <span>{order.trackingSentAt ? 'Resend Track' : 'Send Track'}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!isConfirmed && onConfirmOrder && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onConfirmOrder(order)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/90 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Confirm Order</span>
            </button>
          )}

          {!isCancelled && onOpenCancelModal && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onOpenCancelModal(order)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/70 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors hover:border-rose-400 hover:bg-rose-900/80 disabled:opacity-50"
            >
              <XCircle className="h-3.5 w-3.5 text-rose-400" />
              <span>Cancel Order (Reason Required)</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
