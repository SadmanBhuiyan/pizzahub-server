import "dotenv/config";
import Stripe from "stripe";

export const port = process.env.PORT || 8000;
export const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

export const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;
export const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

export const PREMIUM_MONTHLY_PRICE = 19.99;
export const STRIPE_INTEGRATION_IDENTIFIER = "ph0011";
