import "dotenv/config";
import { MongoClient } from "mongodb";

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
console.log("You successfully connected to MongoDB (pizzahub)!");

const db = client.db("pizzahub");

export const users = db.collection("user");
export const menuItems = db.collection("menuItems");
export const orders = db.collection("orders");
export const transactions = db.collection("transactions");
export const sessions = db.collection("session");

// One Stripe Checkout Session can only ever create one transaction record.
await transactions
  .createIndex(
    { stripeSessionId: 1 },
    {
      unique: true,
      partialFilterExpression: { stripeSessionId: { $type: "string" } },
    }
  )
  .catch((error) => console.warn("Transaction index skipped:", error.message));

export { client, db };
