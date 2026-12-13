import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";

import { client } from "./src/db.js";
import { clientUrl, port } from "./src/config.js";
import { uploadDir } from "./src/helpers.js";
import { seedDatabase } from "./src/seed.js";

import stripeWebhookRouter from "./src/routes/stripe-webhook.js";
import publicRouter from "./src/routes/public.js";
import accountRouter from "./src/routes/account.js";
import vendorRouter from "./src/routes/vendor.js";
import customerRouter from "./src/routes/customer.js";
import adminRouter from "./src/routes/admin.js";
import paymentsRouter from "./src/routes/payments.js";

const app = express();

app.use(
  cors({
    origin: [clientUrl, "http://localhost:3000"],
    credentials: true,
  })
);

// The Stripe webhook needs the raw request body, so it is mounted before
// express.json(). Every other route can then accept JSON normally.
app.use(stripeWebhookRouter);
app.use(express.json({ limit: "2mb" }));

app.use("/uploads", express.static(uploadDir));

app.use(publicRouter);
app.use(accountRouter);
app.use(vendorRouter);
app.use(customerRouter);
app.use(adminRouter);
app.use(paymentsRouter);

app.use((req, res) => {
  res.status(404).json({ message: "Route not found" });
});

app.use((error, req, res, next) => {
  console.error(error);

  if (error instanceof multer.MulterError) {
    return res.status(400).json({ message: "Image must be 5MB or smaller" });
  }

  res.status(500).json({ message: "Something went wrong on the server" });
});

if (process.argv.includes("--seed")) {
  seedDatabase()
    .then(async () => {
      await client.close();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error("Seeding failed:", error.message);
      await client.close();
      process.exit(1);
    });
} else if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`PizzaHub server listening on port ${port}`);
  });
}

export default app;
