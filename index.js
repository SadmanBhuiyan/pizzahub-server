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

const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const publicItemFilter = { status: "approved", isAvailable: true };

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

// ---------- Public menu ----------

app.get("/api/menu", async (req, res) => {
  const { search, category, sort, limit } = req.query;
  const query = { ...publicItemFilter };

  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    query.$or = [
      { name: pattern },
      { description: pattern },
      { vendorName: pattern },
    ];
  }

  if (category && category !== "All") {
    query.category = category;
  }

  const sorts = {
    popular: { isFeatured: -1, rating: -1 },
    newest: { createdAt: -1 },
    "price-low": { price: 1 },
    "price-high": { price: -1 },
  };

  const items = await menuItems
    .find(query)
    .sort(sorts[sort] || sorts.popular)
    .limit(Math.min(Number(limit) || 50, 100))
    .toArray();

  res.json({ items: items.map(withId), total: items.length });
});

app.get("/api/menu/featured", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 6, 12);
  const items = await menuItems
    .find({ ...publicItemFilter, isFeatured: true })
    .sort({ rating: -1 })
    .limit(limit)
    .toArray();

  res.json({ items: items.map(withId) });
});

app.get("/api/menu/:id", async (req, res) => {
  const id = parseId(req.params.id);

  if (!id) {
    return res.status(400).json({ message: "Invalid menu item id" });
  }

  const item = await menuItems.findOne({ _id: id });

  if (!item) {
    return res.status(404).json({ message: "Menu item not found" });
  }

  if (item.status !== "approved" || !item.isAvailable) {
    return res.status(404).json({
      message: "This pizza is not available right now",
    });
  }

  const vendorId = parseId(item.vendorId);
  const vendor = vendorId ? await users.findOne({ _id: vendorId }) : null;

  res.json({
    item: withId(item),
    vendor: vendor
      ? {
          id: vendor._id.toString(),
          name: vendor.businessName || vendor.name,
          email: vendor.email,
          isPremium: vendor.subscriptionPlan === "premium",
        }
      : null,
  });
});

// ---------- Profile ----------

app.get("/api/profile", requireAuth, async (req, res) => {
  res.json({ user: withId(req.user) });
});

app.patch("/api/profile", requireAuth, async (req, res) => {
  const { name, businessName, image } = req.body;
  const updates = { updatedAt: new Date() };

  if (name !== undefined) {
    if (String(name).trim().length < 2) {
      return res.status(400).json({ message: "Name must be at least 2 characters" });
    }
    updates.name = String(name).trim();
  }

  if (businessName !== undefined) {
    updates.businessName = String(businessName).trim();
  }

  if (image !== undefined) {
    updates.image = String(image).trim();
  }

  await users.updateOne({ _id: req.user._id }, { $set: updates });
  const updated = await users.findOne({ _id: req.user._id });

  res.json({ user: withId(updated), message: "Profile updated" });
});

// ---------- Wishlist ----------

app.get("/api/wishlist", requireAuth, async (req, res) => {
  const ids = (req.user.wishlist || []).filter((id) => parseId(id));
  const items = ids.length
    ? await menuItems.find({ _id: { $in: ids.map(parseId) } }).toArray()
    : [];

  res.json({ wishlist: req.user.wishlist || [], items: items.map(withId) });
});

app.post(
  "/api/wishlist/:itemId",
  requireAuth,
  requireRole("customer"),
  async (req, res) => {
    const id = parseId(req.params.itemId);

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    const item = await menuItems.findOne({ _id: id });

    if (!item) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    const wishlist = req.user.wishlist || [];
    const alreadySaved = wishlist.includes(req.params.itemId);

    await users.updateOne(
      { _id: req.user._id },
      alreadySaved
        ? { $pull: { wishlist: req.params.itemId } }
        : { $addToSet: { wishlist: req.params.itemId } }
    );

    const updated = await users.findOne({ _id: req.user._id });

    res.json({
      wishlist: updated.wishlist || [],
      added: !alreadySaved,
    });
  }
);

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
