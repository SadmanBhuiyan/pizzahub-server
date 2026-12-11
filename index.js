import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();
const port = process.env.PORT || 8000;
const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

app.use(
  cors({
    origin: [clientUrl, "http://localhost:3000"],
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
console.log("You successfully connected to MongoDB (pizzahub)!");

const db = client.db("pizzahub");
const users = db.collection("user");
const menuItems = db.collection("menuItems");
const orders = db.collection("orders");
const transactions = db.collection("transactions");

const jwks = createRemoteJWKSet(
  new URL(`${process.env.BETTER_AUTH_URL}/api/auth/jwks`)
);

// Turn a MongoDB document into JSON-safe data for the client.
const withId = (doc) => {
  if (!doc) return null;
  return { ...doc, _id: doc._id.toString(), id: doc._id.toString() };
};

const parseId = (value) => {
  try {
    return new ObjectId(value);
  } catch {
    return null;
  }
};

async function requireAuth(req, res, next) {
  const token = (req.headers.authorization || "").replace("Bearer ", "");

  if (!token) {
    return res.status(401).json({ message: "Please sign in first" });
  }

  try {
    const { payload } = await jwtVerify(token, jwks);
    const user = await users.findOne({ email: payload.email });

    if (!user) {
      return res.status(401).json({ message: "Your account was not found" });
    }

    if (user.isBlocked) {
      return res
        .status(403)
        .json({ message: "Your account has been blocked by an admin" });
    }

    req.user = user;
    next();
  } catch {
    res.status(401).json({ message: "Invalid or expired token" });
  }
}

const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res
      .status(403)
      .json({ message: "You do not have permission to do that" });
  }
  next();
};

app.get("/", (req, res) => {
  res.json({ message: "PizzaHub API is running", status: "ok" });
});

app.use((req, res) => {
  res.status(404).json({ message: "Route not found" });
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ message: "Something went wrong on the server" });
});

app.listen(port, () => {
  console.log(`PizzaHub server listening on port ${port}`);
});
