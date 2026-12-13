import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMessageDedupeKey, MESSAGE_STAGE_LABELS } from './store.js';

test('buildMessageDedupeKey produces canonical order+stage keys and normalizes tracking variants', () => {
  assert.equal(
    buildMessageDedupeKey('ord-12345', 'order_confirm_poll'),
    'ord-12345:order_confirm_poll'
  );
  assert.equal(
    buildMessageDedupeKey('ord-12345', 'order_confirmed'),
    'ord-12345:order_confirmed'
  );
  assert.equal(
    buildMessageDedupeKey('ord-12345', 'order_cancelled'),
    'ord-12345:order_cancelled'
  );
  assert.equal(
    buildMessageDedupeKey('ord-12345', 'order_shipped', '  AWB123456  '),
    'ord-12345:order_shipped:awb123456'
  );
  assert.notEqual(
    buildMessageDedupeKey('ord-12345', 'order_shipped', 'AWB111'),
    buildMessageDedupeKey('ord-12345', 'order_shipped', 'AWB222')
  );
  assert.equal(
    buildMessageDedupeKey('ord-12345', 'out_for_delivery'),
    'ord-12345:out_for_delivery'
  );
  assert.equal(
    buildMessageDedupeKey('ord-12345', 'order_delivered'),
    'ord-12345:order_delivered'
  );
});

test('MESSAGE_STAGE_LABELS defines human-readable labels for all 6 WhatsApp stages', () => {
  assert.equal(MESSAGE_STAGE_LABELS.order_confirm_poll, 'Order Confirmation Poll');
  assert.equal(MESSAGE_STAGE_LABELS.order_confirmed, 'Order Confirmed');
  assert.equal(MESSAGE_STAGE_LABELS.order_cancelled, 'Order Cancelled');
  assert.equal(MESSAGE_STAGE_LABELS.order_shipped, 'Shipped & Tracking');
  assert.equal(MESSAGE_STAGE_LABELS.out_for_delivery, 'Out for Delivery');
  assert.equal(MESSAGE_STAGE_LABELS.order_delivered, 'Order Delivered');
});
