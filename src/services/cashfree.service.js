import { createHmac, timingSafeEqual } from 'node:crypto';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Cart, Coupon, Inventory, Order, Payment } from '../models/index.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

export function readCashfreeConfig() {
  if (env.NODE_ENV !== 'test') {
    dotenv.config({ override: true, quiet: true });
  }
  const appId = (process.env.CASHFREE_APP_ID || env.CASHFREE_APP_ID || '').trim();
  const secretKey = (process.env.CASHFREE_SECRET_KEY || env.CASHFREE_SECRET_KEY || '').trim();
  const mode = (process.env.CASHFREE_ENV || env.CASHFREE_ENV || 'sandbox').trim() === 'production' ? 'production' : 'sandbox';
  const apiVersion = (process.env.CASHFREE_API_VERSION || env.CASHFREE_API_VERSION || '2023-08-01').trim();
  const baseUrl = mode === 'production' ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';
  return { appId, secretKey, mode, apiVersion, baseUrl };
}

export function isCashfreeConfigured() {
  const { appId, secretKey, mode } = readCashfreeConfig();
  return { enabled: Boolean(appId && secretKey), mode };
}

function cashfreeHeaders(cfg) {
  if (!cfg.appId || !cfg.secretKey) {
    throw fail(400, 'Cashfree is not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY in backend/.env');
  }
  return {
    'Content-Type': 'application/json',
    'x-api-version': cfg.apiVersion,
    'x-client-id': cfg.appId,
    'x-client-secret': cfg.secretKey
  };
}

export async function createCashfreeOrder({ orderId, amountPaise, customer, returnUrl }) {
  if (amountPaise < 100) {
    throw fail(400, 'Online payment requires a minimum order total of ₹1.00');
  }
  const cfg = readCashfreeConfig();
  const res = await fetch(`${cfg.baseUrl}/pg/orders`, {
    method: 'POST',
    headers: cashfreeHeaders(cfg),
    body: JSON.stringify({
      order_id: orderId,
      order_amount: Number((amountPaise / 100).toFixed(2)),
      order_currency: 'INR',
      customer_details: {
        customer_id: String(customer.id),
        customer_name: customer.name,
        customer_email: customer.email,
        customer_phone: customer.phone
      },
      ...(returnUrl ? { order_meta: { return_url: returnUrl } } : {})
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw fail(res.status >= 400 && res.status < 500 ? 400 : 502, data.message || 'Cashfree order creation failed');
  }
  return {
    cfOrderId: data.cf_order_id ? String(data.cf_order_id) : undefined,
    paymentSessionId: data.payment_session_id,
    orderId: data.order_id,
    orderStatus: data.order_status,
    mode: cfg.mode
  };
}

export async function fetchCashfreeOrderStatus(orderId) {
  const cfg = readCashfreeConfig();
  const headers = cashfreeHeaders(cfg);
  const [orderRes, paymentsRes] = await Promise.all([
    fetch(`${cfg.baseUrl}/pg/orders/${encodeURIComponent(orderId)}`, { headers }),
    fetch(`${cfg.baseUrl}/pg/orders/${encodeURIComponent(orderId)}/payments`, { headers })
  ]);
  const orderData = await orderRes.json();
  if (!orderRes.ok) {
    throw fail(orderRes.status >= 400 && orderRes.status < 500 ? 400 : 502, orderData.message || 'Failed to verify Cashfree order');
  }
  const paymentsData = paymentsRes.ok ? await paymentsRes.json() : [];
  const payments = Array.isArray(paymentsData) ? paymentsData : [];
  const successPayment = payments.find((p) => p.payment_status === 'SUCCESS');
  const paid = orderData.order_status === 'PAID' || Boolean(successPayment);
  const amountValue = successPayment?.payment_amount ?? orderData.order_amount;
  return {
    paid,
    orderStatus: orderData.order_status,
    paymentStatus: successPayment?.payment_status || payments[0]?.payment_status || orderData.order_status,
    cfOrderId: orderData.cf_order_id ? String(orderData.cf_order_id) : undefined,
    cfPaymentId: successPayment?.cf_payment_id ? String(successPayment.cf_payment_id) : undefined,
    paymentSessionId: orderData.payment_session_id,
    paidAmountPaise: amountValue != null ? Math.round(Number(amountValue) * 100) : undefined,
    mode: cfg.mode
  };
}

export function verifyCashfreeWebhookSignature(rawBody, signature, timestamp, overrideSecret) {
  const secretKey = overrideSecret ?? readCashfreeConfig().secretKey;
  if (!secretKey || !rawBody || !signature || !timestamp) return false;
  const expected = createHmac('sha256', secretKey)
    .update(String(timestamp) + String(rawBody))
    .digest('base64');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function confirmPaidOrder(orderNumber, cfPaymentId, paidAmountPaise) {
  const session = await mongoose.startSession();
  try {
    let updatedOrder;
    await session.withTransaction(async () => {
      const order = await Order.findOne({ orderNumber, paymentMethod: 'cashfree' }).session(session);
      if (!order) throw fail(404, 'Order not found');
      if (paidAmountPaise != null && paidAmountPaise !== order.total) {
        throw fail(409, 'Payment amount mismatch');
      }
      const payment = await Payment.findOne({ order: order._id, provider: 'cashfree' }).session(session);
      if (!payment) throw fail(404, 'Payment record missing');
      if (payment.status !== 'paid') {
        payment.status = 'paid';
        if (cfPaymentId) payment.providerPaymentId = String(cfPaymentId);
        await payment.save({ session });
      }
      if (order.status === 'pending') {
        order.status = 'confirmed';
        order.statusHistory.push({ status: 'confirmed', at: new Date() });
        await order.save({ session });
      }
      if (order.user) {
        await Cart.updateOne({ user: order.user }, { $set: { items: [] } }, { session });
      }
      updatedOrder = order;
    });
    return updatedOrder;
  } finally {
    await session.endSession();
  }
}

export async function cancelPendingCashfreeOrder(orderNumber, userId = null) {
  const session = await mongoose.startSession();
  try {
    let updatedOrder;
    await session.withTransaction(async () => {
      const filter = { orderNumber, paymentMethod: 'cashfree', ...(userId ? { user: userId } : {}) };
      const order = await Order.findOne(filter).session(session);
      if (!order) throw fail(404, 'Order not found');
      if (order.status !== 'pending') {
        updatedOrder = order;
        return;
      }
      const payment = await Payment.findOne({ order: order._id, provider: 'cashfree' }).session(session);
      if (payment?.status === 'paid') {
        updatedOrder = order;
        return;
      }
      const restore = new Map();
      const addRestore = (prod, varId, qty) => {
        const key = `${prod}:${varId ?? ''}`;
        const prev = restore.get(key) || { product: prod, variant: varId ?? null, quantity: 0 };
        prev.quantity += qty;
        restore.set(key, prev);
      };
      for (const { item } of order.items) {
        addRestore(item.product, item.variant, item.quantity);
        for (const sel of item.customization?.selections || []) {
          addRestore(sel.product, sel.variant, sel.quantity * item.quantity);
        }
      }
      for (const entry of restore.values()) {
        await Inventory.updateOne(
          { product: entry.product, variant: entry.variant },
          { $inc: { available: entry.quantity } },
          { session }
        );
      }
      if (order.coupon) {
        await Coupon.updateOne({ _id: order.coupon, used: { $gt: 0 } }, { $inc: { used: -1 } }, { session });
      }
      if (payment && payment.status === 'pending') {
        payment.status = 'failed';
        await payment.save({ session });
      }
      order.status = 'cancelled';
      order.statusHistory.push({ status: 'cancelled', at: new Date() });
      await order.save({ session });
      updatedOrder = order;
    });
    return updatedOrder;
  } finally {
    await session.endSession();
  }
}
