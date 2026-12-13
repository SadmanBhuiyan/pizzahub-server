import { menuItems, transactions, users } from "./db.js";
import { parseId } from "./helpers.js";
import {
  PREMIUM_MONTHLY_PRICE,
  stripe,
} from "./config.js";

// Stripe retries webhooks, so each payment is written once and never duplicated.
export async function recordTransaction(user, details = {}) {
  if (!details.amount) return null;

  const filter = details.stripeSessionId
    ? { stripeSessionId: details.stripeSessionId }
    : details.reference
      ? { reference: details.reference }
      : null;

  if (!filter) return null;

  const transaction = {
    vendorId: user._id.toString(),
    userId: user._id.toString(),
    userName: user.name,
    userEmail: user.email,
    type: "subscription",
    plan: "premium",
    amount: Number(details.amount),
    currency: details.currency || "usd",
    status: details.status || "paid",
    reference:
      details.reference ||
      (details.stripeSessionId ? `session:${details.stripeSessionId}` : null),
    stripeSessionId: details.stripeSessionId || null,
    // Alias kept for the payment-collection shape shown in the helper guide.
    sessionId: details.stripeSessionId || null,
    stripeSubscriptionId: details.stripeSubscriptionId || null,
    createdAt: new Date(),
  };

  await transactions.updateOne(
    filter,
    { $setOnInsert: transaction },
    { upsert: true }
  );

  return transaction;
}

export async function activatePremium(userId, details = {}) {
  const id = parseId(userId);
  if (!id) return;

  const user = await users.findOne({ _id: id });
  if (!user) return;

  const expiresAt = new Date();
  expiresAt.setMonth(expiresAt.getMonth() + 1);

  const updates = {
    subscriptionPlan: "premium",
    subscriptionExpiresAt: expiresAt,
    updatedAt: new Date(),
  };

  if (details.stripeCustomerId) {
    updates.stripeCustomerId = details.stripeCustomerId;
  }

  if (details.stripeSubscriptionId) {
    updates.stripeSubscriptionId = details.stripeSubscriptionId;
  }

  await users.updateOne({ _id: id }, { $set: updates });

  // Premium pizzas get the featured spot on the home page.
  await menuItems.updateMany(
    { vendorId: userId, status: "approved" },
    { $set: { isFeatured: true, updatedAt: new Date() } }
  );

  await recordTransaction(user, details);
}

// Build the Checkout line item. A Stripe Price or Product can be configured in
// the dashboard, otherwise PizzaHub creates the recurring price inline.
export async function premiumLineItem() {
  const priceId =
    process.env.STRIPE_PREMIUM_PRICE_ID || process.env.STRIPE_PREMIUM_PRODUCT_ID;

  if (priceId && priceId.startsWith("price_")) {
    return { price: priceId, quantity: 1 };
  }

  if (priceId && priceId.startsWith("prod_")) {
    const product = await stripe.products.retrieve(priceId);
    const defaultPrice =
      typeof product.default_price === "string"
        ? product.default_price
        : product.default_price?.id;

    if (defaultPrice) {
      return { price: defaultPrice, quantity: 1 };
    }
  }

  return {
    quantity: 1,
    price_data: {
      currency: "usd",
      unit_amount: Math.round(PREMIUM_MONTHLY_PRICE * 100),
      recurring: { interval: "month" },
      product_data: {
        name: "PizzaHub Premium",
        description:
          "Unlimited menu items, a premium badge and homepage featuring.",
      },
    },
  };
}

export async function handleStripeEvent(event) {
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;

    if (session.mode !== "subscription") return;

    const userId = session.metadata?.userId;
    if (!userId) return;

    const subscriptionId =
      typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id;
    const customerId =
      typeof session.customer === "string"
        ? session.customer
        : session.customer?.id;

    await activatePremium(userId, {
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      stripeSessionId: session.id,
      amount: Number(session.amount_total || 0) / 100,
      currency: session.currency || "usd",
    });
    return;
  }

  if (event.type === "invoice.paid") {
    const invoice = event.data.object;
    const subscription = invoice.parent?.subscription_details?.subscription;
    const subscriptionId =
      typeof subscription === "string" ? subscription : subscription?.id;

    if (!subscriptionId) return;

    // The first invoice is already saved from the Checkout Session payment.
    const isFirstInvoice = invoice.billing_reason === "subscription_create";
    const amount = isFirstInvoice ? 0 : Number(invoice.amount_paid || 0) / 100;

    const user = await users.findOne({
      stripeSubscriptionId: subscriptionId,
    });

    if (!user) {
      const customerId =
        typeof invoice.customer === "string"
          ? invoice.customer
          : invoice.customer?.id;
      const fallbackUser = customerId
        ? await users.findOne({ stripeCustomerId: customerId })
        : null;
      if (!fallbackUser) return;

      await activatePremium(fallbackUser._id.toString(), {
        stripeSubscriptionId: subscriptionId,
        amount,
        currency: invoice.currency || "usd",
        reference: `invoice:${invoice.id}`,
      });
      return;
    }

    await activatePremium(user._id.toString(), {
      stripeSubscriptionId: subscriptionId,
      amount,
      currency: invoice.currency || "usd",
      reference: `invoice:${invoice.id}`,
    });
    return;
  }

  if (
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const subscription = event.data.object;
    let userId = subscription.metadata?.userId;

    if (!userId) {
      const owner = await users.findOne({
        stripeSubscriptionId: subscription.id,
      });
      userId = owner?._id?.toString();
    }

    const id = parseId(userId);
    if (!id) return;

    const active = ["active", "trialing"].includes(subscription.status);
    const periodEnd =
      subscription.current_period_end ||
      subscription.items?.data?.[0]?.current_period_end;

    await users.updateOne(
      { _id: id },
      {
        $set: {
          subscriptionPlan: active ? "premium" : "free",
          subscriptionExpiresAt:
            active && periodEnd ? new Date(periodEnd * 1000) : null,
          stripeSubscriptionId: subscription.id,
          updatedAt: new Date(),
        },
      }
    );

    await menuItems.updateMany(
      { vendorId: userId },
      { $set: { isFeatured: active, updatedAt: new Date() } }
    );
  }
}
