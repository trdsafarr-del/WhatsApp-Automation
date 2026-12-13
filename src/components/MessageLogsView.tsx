import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  MessageSquareText,
  PackageCheck,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  OrderRecord,
  WhatsAppMessageLog,
  WhatsAppMessageLogStatus,
  WhatsAppMessageStage,
} from '../lib/types';

interface MessageLogsViewProps {
  messageLogs: WhatsAppMessageLog[];
  orders: OrderRecord[];
  onRefresh: () => Promise<void>;
  onInspectOrder: (orderId: string) => void;
  isRefreshing?: boolean;
}

type LogFilterTab = 'all' | WhatsAppMessageStage | 'failed';

const STAGE_META: Record<
  WhatsAppMessageStage,
  {
    label: string;
    shortLabel: string;
    badgeClass: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  order_confirm_poll: {
    label: 'Order Confirmation Poll',
    shortLabel: 'Confirm Poll',
    badgeClass: 'border-amber-400/35 bg-amber-400/12 text-amber-200',
    icon: Send,
  },
  order_confirmed: {
    label: 'Order Confirmed',
    shortLabel: 'Confirmed',
    badgeClass: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300',
    icon: CheckCircle2,
  },
  order_cancelled: {
    label: 'Order Cancelled',
    shortLabel: 'Cancelled',
    badgeClass: 'border-rose-500/35 bg-rose-500/12 text-rose-300',
    icon: XCircle,
  },
  order_shipped: {
    label: 'Shipped & Tracking',
    shortLabel: 'Shipped',
    badgeClass: 'border-sky-500/35 bg-sky-500/12 text-sky-300',
    icon: Truck,
  },
  out_for_delivery: {
    label: 'Out for Delivery',
    shortLabel: 'Out for Delivery',
    badgeClass: 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200',
    icon: Truck,
  },
  order_delivered: {
    label: 'Order Delivered',
    shortLabel: 'Delivered',
    badgeClass: 'border-teal-400/35 bg-teal-500/15 text-teal-200',
    icon: PackageCheck,
  },
};

function formatIstDateTime(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: '—', time: '' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: '—', time: '' };
  try {
    const date = d.toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
    });
    const time = d.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    return { date, time };
  } catch {
    return {
      date: d.toLocaleDateString(),
      time: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
  }
}

function DeliveryStatusBadge({
  status,
  error,
}: {
  status: WhatsAppMessageLogStatus;
  error?: string | null;
}) {
  switch (status) {
    case 'read':
      return (
        <span
          title="Customer opened and read this WhatsApp message"
          className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 whitespace-nowrap"
        >
          <CheckCheck className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
          Read
        </span>
      );
    case 'delivered':
      return (
        <span
          title="Delivered to customer's WhatsApp device"
          className="inline-flex items-center gap-1 rounded-md border border-teal-400/35 bg-teal-500/12 px-2 py-0.5 text-[11px] font-semibold text-teal-200 whitespace-nowrap"
        >
          <CheckCheck className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
          Delivered
        </span>
      );
    case 'failed':
      return (
        <span
          title={error || 'Message failed to deliver'}
          className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-300 whitespace-nowrap"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Failed
        </span>
      );
    case 'skipped_duplicate':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300 whitespace-nowrap">
          Blocked Repeat
        </span>
      );
    default:
      return (
        <span
          title="Accepted by WhatsApp server and queued for delivery"
          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-semibold text-slate-200 whitespace-nowrap"
        >
          <Check className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
          Sent
        </span>
      );
  }
}

function SourceTag({ source }: { source?: WhatsAppMessageLog['source'] }) {
  if (source === 'manual') {
    return (
      <span className="rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
        Manual
      </span>
    );
  }
  if (source === 'backfill') {
    return (
      <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
        History
      </span>
    );
  }
  return (
    <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
      Auto
    </span>
  );
}

export function MessageLogsView({
  messageLogs,
  orders,
  onRefresh,
  onInspectOrder,
  isRefreshing = false,
}: MessageLogsViewProps) {
  const [activeFilter, setActiveFilter] = useState<LogFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const orderIdSet = useMemo(() => new Set(orders.map((o) => o.id)), [orders]);

  const sortedLogs = useMemo(
    () =>
      [...messageLogs].sort(
        (a, b) =>
          (Date.parse(b.sentAt || b.updatedAt) || 0) -
          (Date.parse(a.sentAt || a.updatedAt) || 0)
      ),
    [messageLogs]
  );

  const stats = useMemo(() => {
    let totalSent = 0;
    let delivered = 0;
    let read = 0;
    let failed = 0;
    const protectedOrderIds = new Set<string>();
    const byStage: Record<WhatsAppMessageStage, number> = {
      order_confirm_poll: 0,
      order_confirmed: 0,
      order_cancelled: 0,
      order_shipped: 0,
      out_for_delivery: 0,
      order_delivered: 0,
    };

    for (const log of sortedLogs) {
      if (byStage[log.stage] !== undefined) {
        byStage[log.stage] += 1;
      }
      if (log.status === 'failed') {
        failed += 1;
      } else if (log.status === 'sent' || log.status === 'delivered' || log.status === 'read') {
        totalSent += 1;
        protectedOrderIds.add(log.orderId || log.shopifyOrderId);
        if (log.status === 'delivered') delivered += 1;
        if (log.status === 'read') {
          delivered += 1;
          read += 1;
        }
      }
    }

    return {
      totalAll: sortedLogs.length,
      totalSent,
      delivered,
      read,
      failed,
      protectedOrders: protectedOrderIds.size,
      byStage,
    };
  }, [sortedLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedLogs.filter((log) => {
      if (activeFilter === 'failed') {
        if (log.status !== 'failed') return false;
      } else if (activeFilter !== 'all') {
        if (log.stage !== activeFilter) return false;
      }

      if (!q) return true;
      const haystack = [
        log.orderNumber,
        log.customerName,
        log.customerPhone,
        log.stageLabel,
        log.templateName || '',
        log.messagePreview || '',
        log.whatsappMessageId || '',
        log.error || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [sortedLogs, activeFilter, searchQuery]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filterTabs: Array<{ id: LogFilterTab; label: string; count: number }> = [
    { id: 'all', label: 'All Logs', count: stats.totalAll },
    { id: 'order_confirm_poll', label: 'Confirm Poll', count: stats.byStage.order_confirm_poll },
    { id: 'order_confirmed', label: 'Confirmed', count: stats.byStage.order_confirmed },
    { id: 'order_cancelled', label: 'Cancelled', count: stats.byStage.order_cancelled },
    { id: 'order_shipped', label: 'Shipped', count: stats.byStage.order_shipped },
    { id: 'out_for_delivery', label: 'Out for Delivery', count: stats.byStage.out_for_delivery },
    { id: 'order_delivered', label: 'Delivered', count: stats.byStage.order_delivered },
    { id: 'failed', label: 'Failed', count: stats.failed },
  ];

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md sm:flex-row sm:items-center sm:p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-lg font-semibold text-white sm:text-xl">
              WhatsApp Message Logs
            </h2>
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Anti-Repeat Lock Active
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Every automated WhatsApp message is logged and locked per order &amp; stage so the same
            customer never gets a duplicate message twice.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onRefresh()}
          disabled={isRefreshing}
          className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800/90 px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:border-emerald-500/40 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin text-emerald-400' : ''}`}
            aria-hidden="true"
          />
          {isRefreshing ? 'Refreshing...' : 'Refresh Logs'}
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Messages Sent</span>
            <MessageSquareText className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-white">
            {stats.totalSent}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            Across all 6 lifecycle stages
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Delivered / Read</span>
            <CheckCheck className="h-4 w-4 text-sky-400" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-white">
            {stats.delivered}
            <span className="ml-1.5 text-sm font-medium text-emerald-300">
              ({stats.read} read)
            </span>
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            Live Meta delivery receipts
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 backdrop-blur-md">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Orders Protected</span>
            <ShieldCheck className="h-4 w-4 text-teal-400" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-white">
            {stats.protectedOrders}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            Unique orders guarded from repeats
          </p>
        </div>

        <div
          className={`rounded-xl border p-4 backdrop-blur-md ${
            stats.failed > 0
              ? 'border-rose-500/35 bg-rose-950/25'
              : 'border-slate-800/90 bg-slate-900/75'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Failed Sends</span>
            <AlertCircle
              className={`h-4 w-4 ${stats.failed > 0 ? 'text-rose-400' : 'text-slate-500'}`}
              aria-hidden="true"
            />
          </div>
          <p
            className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
              stats.failed > 0 ? 'text-rose-300' : 'text-white'
            }`}
          >
            {stats.failed}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            {stats.failed > 0 ? 'Click Failed tab to inspect errors' : 'No delivery errors recorded'}
          </p>
        </div>
      </div>

      {/* Filter Bar & Search */}
      <div className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/75 p-3.5 backdrop-blur-md sm:p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-md">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search order #, customer, phone, template, message..."
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/75 py-2 pr-3 pl-9 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
          <p className="font-mono text-xs text-slate-400 tabular-nums">
            Showing <span className="font-semibold text-white">{filteredLogs.length}</span> of{' '}
            {stats.totalAll} logs
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {filterTabs.map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? tab.id === 'failed'
                      ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                      : 'border-emerald-500/50 bg-emerald-500/18 text-emerald-200'
                    : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-[11px] tabular-nums opacity-85">{tab.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty State */}
      {filteredLogs.length === 0 ? (
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/75 p-10 text-center backdrop-blur-md">
          <MessageSquareText className="mx-auto h-8 w-8 text-slate-600" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-slate-200">No message logs match this view</p>
          <p className="mt-1 text-xs text-slate-400">
            {searchQuery
              ? 'Try clearing your search filter to see all recorded WhatsApp messages.'
              : 'As soon as any WhatsApp confirmation, tracking, or status update is sent, it will appear here.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="space-y-2.5 md:hidden">
            {filteredLogs.map((log) => {
              const stageInfo = STAGE_META[log.stage] || STAGE_META.order_confirm_poll;
              const StageIcon = stageInfo.icon;
              const ts = formatIstDateTime(log.sentAt);
              const isExpanded = Boolean(expandedIds[log.id]);
              const canInspect = orderIdSet.has(log.orderId);

              return (
                <div
                  key={log.id}
                  className="rounded-xl border border-slate-800/90 bg-slate-900/80 p-3.5 backdrop-blur-md"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {canInspect ? (
                        <button
                          type="button"
                          onClick={() => onInspectOrder(log.orderId)}
                          className="inline-flex items-center gap-1 font-mono text-sm font-bold tabular-nums text-emerald-300 hover:underline"
                        >
                          {log.orderNumber}
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      ) : (
                        <span className="font-mono text-sm font-bold tabular-nums text-white">
                          {log.orderNumber}
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${stageInfo.badgeClass}`}
                      >
                        <StageIcon className="h-3 w-3" aria-hidden="true" />
                        {stageInfo.shortLabel}
                      </span>
                    </div>
                    <DeliveryStatusBadge status={log.status} error={log.error} />
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium text-slate-200">{log.customerName}</span>
                    <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                      {log.customerPhone}
                    </span>
                  </div>

                  {log.messagePreview && (
                    <button
                      type="button"
                      onClick={() => toggleExpand(log.id)}
                      className="mt-2 w-full rounded-lg border border-slate-800 bg-slate-950/65 px-2.5 py-2 text-left text-xs text-slate-300"
                    >
                      <p className={isExpanded ? 'whitespace-pre-wrap break-words' : 'line-clamp-2'}>
                        {log.messagePreview}
                      </p>
                      {log.messagePreview.length > 90 && (
                        <span className="mt-1 inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-400">
                          {isExpanded ? (
                            <>
                              Show less <ChevronUp className="h-3 w-3" aria-hidden="true" />
                            </>
                          ) : (
                            <>
                              View full message <ChevronDown className="h-3 w-3" aria-hidden="true" />
                            </>
                          )}
                        </span>
                      )}
                    </button>
                  )}

                  {log.error && (
                    <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-950/35 px-2.5 py-1.5 text-[11px] text-rose-200 break-words">
                      {log.error}
                    </p>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/75 pt-2 text-[11px] text-slate-400">
                    <div className="flex items-center gap-1.5">
                      <SourceTag source={log.source} />
                      <span className="font-mono text-[10px] text-slate-500">
                        {log.templateName || (log.channel === 'cloud_api' ? 'Cloud API' : 'WhatsApp QR')}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums">
                      {ts.date}, {ts.time}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/75 backdrop-blur-md md:block">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/65 text-xs font-medium text-slate-400">
                    <th className="px-4 py-3 whitespace-nowrap">Time (IST)</th>
                    <th className="px-4 py-3 whitespace-nowrap">Order</th>
                    <th className="px-4 py-3 whitespace-nowrap">Customer</th>
                    <th className="px-4 py-3 whitespace-nowrap">Message Type</th>
                    <th className="px-4 py-3">Template &amp; Message</th>
                    <th className="px-4 py-3 whitespace-nowrap">Status</th>
                    <th className="px-4 py-3 whitespace-nowrap">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {filteredLogs.map((log) => {
                    const stageInfo = STAGE_META[log.stage] || STAGE_META.order_confirm_poll;
                    const StageIcon = stageInfo.icon;
                    const ts = formatIstDateTime(log.sentAt);
                    const isExpanded = Boolean(expandedIds[log.id]);
                    const canInspect = orderIdSet.has(log.orderId);

                    return (
                      <tr key={log.id} className="align-top transition-colors hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-300 whitespace-nowrap">
                          <div className="font-medium text-slate-200">{ts.date}</div>
                          <div className="text-[11px] text-slate-400">{ts.time}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs font-semibold tabular-nums whitespace-nowrap">
                          {canInspect ? (
                            <button
                              type="button"
                              onClick={() => onInspectOrder(log.orderId)}
                              className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 hover:underline"
                            >
                              {log.orderNumber}
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : (
                            <span className="text-white">{log.orderNumber}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="max-w-[170px] truncate text-xs font-semibold text-slate-100">
                            {log.customerName}
                          </div>
                          <div className="font-mono text-[11px] tabular-nums text-slate-400">
                            {log.customerPhone}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold ${stageInfo.badgeClass}`}
                          >
                            <StageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            {stageInfo.label}
                          </span>
                        </td>
                        <td className="max-w-md px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                            <span className="font-mono text-slate-300">
                              {log.templateName ||
                                (log.channel === 'cloud_api' ? 'WhatsApp Cloud API' : 'WhatsApp QR')}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{log.channel === 'cloud_api' ? 'Cloud API' : 'QR'}</span>
                          </div>
                          {log.messagePreview && (
                            <div className="mt-1">
                              <p
                                className={`text-xs leading-relaxed text-slate-300 ${
                                  isExpanded ? 'whitespace-pre-wrap break-words' : 'line-clamp-2'
                                }`}
                              >
                                {log.messagePreview}
                              </p>
                              {log.messagePreview.length > 105 && (
                                <button
                                  type="button"
                                  onClick={() => toggleExpand(log.id)}
                                  className="mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                                >
                                  {isExpanded ? (
                                    <>
                                      Hide full text <ChevronUp className="h-3 w-3" aria-hidden="true" />
                                    </>
                                  ) : (
                                    <>
                                      Read full message <ChevronDown className="h-3 w-3" aria-hidden="true" />
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                          )}
                          {log.error && (
                            <p className="mt-1.5 rounded border border-rose-500/30 bg-rose-950/35 px-2 py-1 text-[11px] text-rose-200 break-words">
                              {log.error}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <DeliveryStatusBadge status={log.status} error={log.error} />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <SourceTag source={log.source} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
