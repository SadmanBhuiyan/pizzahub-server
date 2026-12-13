import express from "express";
import { stripe, stripeWebhookSecret } from "../config.js";
import { handleStripeEvent } from "../payments.js";

const router = express.Router();

// Stripe needs the raw request body, so this router must be mounted before
// express.json() in index.js.
router.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    if (!stripe || !stripeWebhookSecret) {
      return res
        .status(503)
        .json({ message: "Stripe webhook is not configured yet" });
    }

    let event;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        req.headers["stripe-signature"],
        stripeWebhookSecret
      );
    } catch {
      return res.status(400).json({ message: "Invalid Stripe signature" });
    }

    try {
      await handleStripeEvent(event);
      res.json({ received: true });
    } catch (error) {
      console.error("Stripe webhook error:", error);
      res.status(500).json({ message: "Webhook handler failed" });
    }
  }
);

export default router;
