import express from "express";
import { users } from "../db.js";
import { activatePremium, premiumLineItem } from "../payments.js";
import {
  STRIPE_INTEGRATION_IDENTIFIER,
  clientUrl,
  stripe,
} from "../config.js";
import { requireAuth, requireRole } from "../auth.js";

const router = express.Router();

router.post(
  "/api/payments/checkout",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    if (!stripe) {
      return res.status(503).json({
        message:
          "Stripe is not configured yet. Add STRIPE_SECRET_KEY to the server .env file.",
      });
    }

    if (req.user.subscriptionPlan === "premium") {
      return res
        .status(400)
        .json({ message: "Your vendor account is already on Premium" });
    }

    const userId = req.user._id.toString();
    const customerId = req.user.stripeCustomerId;

    const lineItem = await premiumLineItem();

    // First checkout sends the email so Stripe can create the customer;
    // later checkouts reuse the saved customer for renewals.
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      ...(customerId
        ? { customer: customerId }
        : { customer_email: req.user.email }),
      integration_identifier: STRIPE_INTEGRATION_IDENTIFIER,
      line_items: [lineItem],
      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/payment/cancel`,
      metadata: {
        userId,
        plan: "premium",
        integration_identifier: STRIPE_INTEGRATION_IDENTIFIER,
      },
      subscription_data: { metadata: { userId, plan: "premium" } },
    });

    res.json({ url: session.url, sessionId: session.id });
  }
);

// The success page calls this with the Checkout Session id. The session is
// re-fetched from Stripe with the secret key, so a copied success URL alone
// can never unlock Premium.
router.post(
  "/api/payments/checkout-verify",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    if (!stripe) {
      return res.status(503).json({
        message: "Stripe is not configured yet. Add STRIPE_SECRET_KEY to the server .env file.",
      });
    }

    const sessionId = String(req.body.sessionId || "").trim();

    if (!sessionId) {
      return res.status(400).json({ message: "Session ID is required" });
    }

    let session;

    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch {
      return res
        .status(400)
        .json({ message: "This checkout session is invalid or has expired" });
    }

    if (session.metadata?.userId !== req.user._id.toString()) {
      return res.status(403).json({
        message: "This payment does not belong to your vendor account",
      });
    }

    const customerId =
      typeof session.customer === "string"
        ? session.customer
        : session.customer?.id;
    const subscriptionId =
      typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id;
    const paymentIntent =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id || null;

    const payment = {
      sessionId: session.id,
      status: session.status,
      payment_status: session.payment_status,
      customer_email:
        session.customer_details?.email ||
        session.customer_email ||
        req.user.email,
      metadata: session.metadata || {},
      payment_intent: paymentIntent,
      amount: Number(session.amount_total || 0) / 100,
      currency: session.currency || "usd",
    };

    if (session.status !== "complete" || session.payment_status !== "paid") {
      return res.json({
        success: false,
        message: "Payment is not complete yet. Finish the Stripe checkout first.",
        ...payment,
        plan: req.user.subscriptionPlan || "free",
      });
    }

    await activatePremium(req.user._id.toString(), {
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      stripeSessionId: session.id,
      amount: payment.amount,
      currency: payment.currency,
    });

    const user = await users.findOne({ _id: req.user._id });

    res.json({
      success: true,
      message: "Payment verified. Premium is active.",
      ...payment,
      plan: user.subscriptionPlan || "free",
      expiresAt: user.subscriptionExpiresAt || null,
    });
  }
);

router.get(
  "/api/payments/status",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const { session_id: sessionId } = req.query;

    if (!sessionId) {
      return res.status(400).json({ message: "session_id is required" });
    }

    if (!stripe) {
      return res
        .status(503)
        .json({ message: "Stripe is not configured yet" });
    }

    const session = await stripe.checkout.sessions.retrieve(String(sessionId));

    if (session.metadata?.userId !== req.user._id.toString()) {
      return res
        .status(403)
        .json({ message: "This payment session belongs to another vendor" });
    }

    const user = await users.findOne({ _id: req.user._id });

    res.json({
      status: session.status,
      paymentStatus: session.payment_status,
      plan: user.subscriptionPlan || "free",
      expiresAt: user.subscriptionExpiresAt || null,
      message:
        user.subscriptionPlan === "premium"
          ? "Premium is active. Unlimited menu items unlocked."
          : "Payment received. Waiting for Stripe to confirm your subscription.",
    });
  }
);

export default router;
