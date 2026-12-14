import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";

const app = express();
const port = process.env.PORT || 8000;
const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

app.use(
  cors({
    origin: [clientUrl, "http://localhost:3000"],
    credentials: true,
  })
);

// Stripe needs the raw request body, so this route must come before express.json().
app.post(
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

app.use(express.json({ limit: "2mb" }));

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
console.log("You successfully connected to MongoDB (pizzahub)!");

const db = client.db("pizzahub");
const users = db.collection("user");
const menuItems = db.collection("menuItems");
const orders = db.collection("orders");
const transactions = db.collection("transactions");

// One Stripe Checkout Session can only ever create one transaction record.
await transactions
  .createIndex(
    { stripeSessionId: 1 },
    { unique: true, partialFilterExpression: { stripeSessionId: { $type: "string" } } }
  )
  .catch((error) => console.warn("Transaction index skipped:", error.message));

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

// A menu item always has a primary image and can have a small gallery.
const normalizeImages = (images, primary) => {
  const extra = Array.isArray(images) ? images : [];
  const urls = [primary, ...extra]
    .map((entry) => String(entry || "").trim())
    .filter(Boolean);
  return [...new Set(urls)].slice(0, 5);
};

// Menu images are uploaded in memory, then sent to ImgBB in production.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) return cb(null, true);
    cb(new Error("Only image files can be uploaded"));
  },
});

// Vercel's filesystem is read-only except for /tmp, so use that there.
const uploadDir = path.join(process.env.VERCEL ? "/tmp" : process.cwd(), "uploads");
try {
  fs.mkdirSync(uploadDir, { recursive: true });
} catch (error) {
  console.warn("Could not create the upload directory:", error.message);
}
app.use("/uploads", express.static(uploadDir));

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
  const { search, category, location, sort, limit } = req.query;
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

  if (location && location !== "All") {
    query.location = location;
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

// ---------- Image uploads ----------

app.post(
  "/api/uploads",
  requireAuth,
  requireRole("vendor", "admin"),
  upload.single("image"),
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ message: "Please choose an image to upload" });
    }

    const apiKey = process.env.IMGBB_API_KEY;

    if (apiKey) {
      const form = new FormData();
      form.append("image", req.file.buffer.toString("base64"));
      form.append("name", `pizzahub-${Date.now()}`);

      const response = await fetch(
        `https://api.imgbb.com/1/upload?key=${apiKey}`,
        { method: "POST", body: form }
      );
      const data = await response.json();

      if (!response.ok || !data.success) {
        return res
          .status(502)
          .json({ message: "ImgBB could not store the image. Try again." });
      }

      return res.json({ url: data.data.url });
    }

    // Local development fallback when IMGBB_API_KEY is not set yet.
    const extensions = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
    };
    const extension = extensions[req.file.mimetype] || "jpg";
    const filename = `${randomUUID()}.${extension}`;
    fs.writeFileSync(path.join(uploadDir, filename), req.file.buffer);

    const baseUrl =
      process.env.SERVER_URL || `${req.protocol}://${req.get("host")}`;

    res.json({ url: `${baseUrl}/uploads/${filename}` });
  }
);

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

// ---------- Vendor menu management ----------

const MENU_CATEGORIES = [
  "Classic Pizzas",
  "Vegetarian Pizzas",
  "Meat Lovers",
  "Specialty / Gourmet Pizzas",
  "Sides & Appetizers",
  "Beverages & Desserts",
];

const FREE_PLAN_LIMIT = 3;

app.get(
  "/api/vendor/menu",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const items = await menuItems
      .find({ vendorId: req.user._id.toString() })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ items: items.map(withId) });
  }
);

app.get(
  "/api/vendor/menu/:id",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    const item = await menuItems.findOne({
      _id: id,
      vendorId: req.user._id.toString(),
    });

    if (!item) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    res.json({ item: withId(item) });
  }
);

app.post(
  "/api/vendor/menu",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const vendorId = req.user._id.toString();
    const isPremium = req.user.subscriptionPlan === "premium";

    if (!isPremium) {
      const itemCount = await menuItems.countDocuments({
        vendorId,
        status: { $ne: "rejected" },
      });

      if (itemCount >= FREE_PLAN_LIMIT) {
        return res.status(403).json({
          message:
            "Your free plan allows 3 active menu items. Upgrade to Premium for unlimited items.",
        });
      }
    }

    const {
      name,
      description,
      category,
      price,
      location,
      image,
      images,
      isVegetarian,
      ingredients,
    } = req.body;

    if (!name || String(name).trim().length < 3) {
      return res.status(400).json({ message: "Name must be at least 3 characters" });
    }

    if (!description || String(description).trim().length < 10) {
      return res
        .status(400)
        .json({ message: "Description must be at least 10 characters" });
    }

    if (!MENU_CATEGORIES.includes(category)) {
      return res.status(400).json({ message: "Please choose a valid category" });
    }

    if (!location || String(location).trim().length < 2) {
      return res
        .status(400)
        .json({ message: "Location (area or city) is required" });
    }

    const numericPrice = Number(price);

    if (!Number.isFinite(numericPrice) || numericPrice < 1) {
      return res.status(400).json({ message: "Price must be at least $1" });
    }

    if (!image) {
      return res.status(400).json({ message: "Please upload a menu image" });
    }

    const gallery = normalizeImages(images, image);

    const now = new Date();
    const item = {
      name: String(name).trim(),
      description: String(description).trim(),
      category,
      price: numericPrice,
      location: String(location).trim(),
      image: String(image),
      images: gallery,
      vendorId,
      vendorName: req.user.businessName || req.user.name,
      isVegetarian: Boolean(isVegetarian),
      ingredients: Array.isArray(ingredients)
        ? ingredients.map((entry) => String(entry).trim()).filter(Boolean)
        : [],
      rating: 0,
      ratingCount: 0,
      status: "pending",
      isAvailable: true,
      isFeatured: isPremium,
      createdAt: now,
      updatedAt: now,
    };

    const result = await menuItems.insertOne(item);

    res.status(201).json({
      item: withId({ ...item, _id: result.insertedId }),
      message: "Menu item submitted for admin approval",
    });
  }
);

app.patch(
  "/api/vendor/menu/:id",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    const item = await menuItems.findOne({
      _id: id,
      vendorId: req.user._id.toString(),
    });

    if (!item) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    const {
      name,
      description,
      category,
      price,
      location,
      image,
      images,
      isVegetarian,
      ingredients,
    } = req.body;
    const updates = { updatedAt: new Date() };

    if (name !== undefined) {
      if (String(name).trim().length < 3) {
        return res.status(400).json({ message: "Name must be at least 3 characters" });
      }
      updates.name = String(name).trim();
    }

    if (description !== undefined) {
      if (String(description).trim().length < 10) {
        return res
          .status(400)
          .json({ message: "Description must be at least 10 characters" });
      }
      updates.description = String(description).trim();
    }

    if (category !== undefined) {
      if (!MENU_CATEGORIES.includes(category)) {
        return res.status(400).json({ message: "Please choose a valid category" });
      }
      updates.category = category;
    }

    if (location !== undefined) {
      if (String(location).trim().length < 2) {
        return res
          .status(400)
          .json({ message: "Location (area or city) is required" });
      }
      updates.location = String(location).trim();
    }

    if (price !== undefined) {
      const numericPrice = Number(price);
      if (!Number.isFinite(numericPrice) || numericPrice < 1) {
        return res.status(400).json({ message: "Price must be at least $1" });
      }
      updates.price = numericPrice;
    }

    if (image !== undefined) {
      updates.image = String(image);
      updates.images = normalizeImages(images, image);
    } else if (images !== undefined) {
      updates.images = normalizeImages(images, item.image);
    }

    if (isVegetarian !== undefined) {
      updates.isVegetarian = Boolean(isVegetarian);
    }

    if (ingredients !== undefined) {
      updates.ingredients = Array.isArray(ingredients)
        ? ingredients.map((entry) => String(entry).trim()).filter(Boolean)
        : [];
    }

    // A rejected item goes back to the admin queue when the vendor edits it.
    if (item.status === "rejected") {
      updates.status = "pending";
      updates.isFeatured = false;
    }

    await menuItems.updateOne({ _id: id }, { $set: updates });
    const updated = await menuItems.findOne({ _id: id });

    res.json({ item: withId(updated), message: "Menu item updated" });
  }
);

app.patch(
  "/api/vendor/menu/:id/availability",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const id = parseId(req.params.id);
    const { isAvailable } = req.body;

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    if (typeof isAvailable !== "boolean") {
      return res
        .status(400)
        .json({ message: "isAvailable must be true or false" });
    }

    const result = await menuItems.updateOne(
      { _id: id, vendorId: req.user._id.toString() },
      { $set: { isAvailable, updatedAt: new Date() } }
    );

    if (!result.matchedCount) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    res.json({
      isAvailable,
      message: isAvailable
        ? "Item is now available for orders"
        : "Item has been marked unavailable",
    });
  }
);

app.delete(
  "/api/vendor/menu/:id",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    const result = await menuItems.deleteOne({
      _id: id,
      vendorId: req.user._id.toString(),
    });

    if (!result.deletedCount) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    res.json({ message: "Menu item deleted" });
  }
);

// ---------- Customer orders ----------

const SIZE_PRICES = { Small: 0, Medium: 3, Large: 6 };
const CRUST_PRICES = {
  "Classic Hand Tossed": 0,
  "Thin & Crispy": 0,
  "Cheese Burst": 2.5,
  "Gluten Free": 3,
};
const TOPPING_PRICES = {
  "Extra Cheese": 1.5,
  Mushrooms: 1,
  Olives: 1,
  "Bell Peppers": 1,
  Pepperoni: 2,
  "Grilled Chicken": 2.5,
};

const ACTIVE_ORDER_STATUSES = ["pending", "accepted"];

app.post(
  "/api/orders",
  requireAuth,
  requireRole("customer"),
  async (req, res) => {
    const { items, deliveryDate, deliveryAddress, deliveryMessage } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: "Your cart is empty" });
    }

    if (!deliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(deliveryDate))) {
      return res.status(400).json({ message: "Please choose a valid delivery date" });
    }

    const today = new Date().toISOString().slice(0, 10);

    if (String(deliveryDate) < today) {
      return res
        .status(400)
        .json({ message: "Delivery date cannot be in the past" });
    }

    if (!deliveryAddress || String(deliveryAddress).trim().length < 10) {
      return res.status(400).json({
        message: "Please enter a full delivery address (at least 10 characters)",
      });
    }

    if (deliveryMessage && String(deliveryMessage).length > 500) {
      return res
        .status(400)
        .json({ message: "Delivery message must be 500 characters or less" });
    }

    const customerId = req.user._id.toString();
    const seenItems = new Set();
    const prepared = [];

    for (const line of items) {
      const itemId = String(line.itemId || "");
      const id = parseId(itemId);
      const quantity = Number(line.quantity);

      if (!id) {
        return res.status(400).json({ message: "Invalid menu item in cart" });
      }

      if (seenItems.has(itemId)) {
        return res
          .status(400)
          .json({ message: "The same pizza appears twice in your cart" });
      }

      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
        return res
          .status(400)
          .json({ message: "Quantity must be between 1 and 20" });
      }

      const item = await menuItems.findOne({ _id: id });

      if (!item) {
        return res.status(404).json({ message: "A pizza in your cart no longer exists" });
      }

      if (item.status !== "approved" || !item.isAvailable) {
        return res.status(400).json({
          message: `${item.name} is not available for orders right now`,
        });
      }

      if (item.vendorId === customerId) {
        return res
          .status(403)
          .json({ message: "You cannot order your own menu items" });
      }

      const duplicate = await orders.findOne({
        customerId,
        itemId,
        deliveryDate: String(deliveryDate),
        status: { $in: ACTIVE_ORDER_STATUSES },
      });

      if (duplicate) {
        return res.status(400).json({
          message: `You already have an active order for ${item.name} on this date. Pick another date or a different pizza.`,
        });
      }

      const size = SIZE_PRICES[line.size] !== undefined ? line.size : "Medium";
      const crust =
        CRUST_PRICES[line.crust] !== undefined
          ? line.crust
          : "Classic Hand Tossed";
      const toppings = Array.isArray(line.toppings)
        ? line.toppings.filter((topping) => TOPPING_PRICES[topping] !== undefined)
        : [];

      const toppingPrice = toppings.reduce(
        (sum, topping) => sum + TOPPING_PRICES[topping],
        0
      );
      const unitPrice =
        Number(item.price) + SIZE_PRICES[size] + CRUST_PRICES[crust] + toppingPrice;

      const customization = [
        `${size} size`,
        crust,
        ...(toppings.length ? toppings : ["No extra toppings"]),
      ].join(", ");

      seenItems.add(itemId);
      prepared.push({
        customerId,
        customerName: req.user.name,
        customerEmail: req.user.email,
        itemId,
        itemName: item.name,
        itemImage: item.image,
        vendorId: item.vendorId,
        vendorName: item.vendorName,
        quantity,
        size,
        crust,
        toppings,
        customization,
        unitPrice,
        totalPrice: unitPrice * quantity,
        deliveryDate: String(deliveryDate),
        deliveryAddress: String(deliveryAddress).trim(),
        deliveryMessage: String(deliveryMessage || "").trim(),
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    const result = await orders.insertMany(prepared);
    const created = prepared.map((order, index) => ({
      ...order,
      _id: result.insertedIds[index],
    }));

    res.status(201).json({
      orders: created.map(withId),
      message: `Order placed! ${created.length} item${
        created.length > 1 ? "s" : ""
      } sent to the kitchen.`,
    });
  }
);

app.get(
  "/api/customer/orders",
  requireAuth,
  requireRole("customer"),
  async (req, res) => {
    const list = await orders
      .find({ customerId: req.user._id.toString() })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ orders: list.map(withId) });
  }
);

app.get(
  "/api/customer/overview",
  requireAuth,
  requireRole("customer"),
  async (req, res) => {
    const list = await orders
      .find({ customerId: req.user._id.toString() })
      .sort({ createdAt: -1 })
      .toArray();

    const accepted = list.filter((order) => order.status === "accepted");
    const totalSpent = accepted.reduce(
      (sum, order) => sum + Number(order.totalPrice || 0),
      0
    );

    res.json({
      stats: {
        totalOrders: list.length,
        pending: list.filter((order) => order.status === "pending").length,
        accepted: accepted.length,
        rejected: list.filter((order) => order.status === "rejected").length,
        cancelled: list.filter((order) => order.status === "cancelled").length,
        totalSpent,
        wishlist: (req.user.wishlist || []).length,
      },
      recentOrders: list.slice(0, 5).map(withId),
    });
  }
);

app.get("/api/orders/:id", requireAuth, async (req, res) => {
  const id = parseId(req.params.id);

  if (!id) {
    return res.status(400).json({ message: "Invalid order id" });
  }

  const order = await orders.findOne({ _id: id });

  if (!order) {
    return res.status(404).json({ message: "Order not found" });
  }

  const userId = req.user._id.toString();
  const allowed =
    req.user.role === "admin" ||
    order.customerId === userId ||
    order.vendorId === userId;

  if (!allowed) {
    return res.status(403).json({ message: "You cannot view this order" });
  }

  res.json({ order: withId(order) });
});

app.patch(
  "/api/orders/:id/cancel",
  requireAuth,
  requireRole("customer"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await orders.findOne({
      _id: id,
      customerId: req.user._id.toString(),
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.status !== "pending") {
      return res.status(400).json({
        message: "Only pending orders can be cancelled. Contact the vendor instead.",
      });
    }

    await orders.updateOne(
      { _id: id },
      { $set: { status: "cancelled", updatedAt: new Date() } }
    );

    res.json({ message: "Order cancelled" });
  }
);

// ---------- Vendor orders ----------

app.get(
  "/api/vendor/orders",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const list = await orders
      .find({ vendorId: req.user._id.toString() })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ orders: list.map(withId) });
  }
);

app.get(
  "/api/vendor/overview",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const vendorId = req.user._id.toString();

    const items = await menuItems.find({ vendorId }).toArray();
    const list = await orders.find({ vendorId }).toArray();
    const accepted = list.filter((order) => order.status === "accepted");

    res.json({
      stats: {
        totalItems: items.length,
        activeItems: items.filter(
          (item) => item.status === "approved" && item.isAvailable
        ).length,
        pendingItems: items.filter((item) => item.status === "pending").length,
        pendingOrders: list.filter((order) => order.status === "pending").length,
        acceptedOrders: accepted.length,
        rejectedOrders: list.filter((order) => order.status === "rejected").length,
        totalRevenue: accepted.reduce(
          (sum, order) => sum + Number(order.totalPrice || 0),
          0
        ),
      },
      plan: req.user.subscriptionPlan || "free",
      subscriptionExpiresAt: req.user.subscriptionExpiresAt || null,
      recentOrders: list
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 5)
        .map(withId),
    });
  }
);

app.patch(
  "/api/orders/:id/accept",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await orders.findOne({
      _id: id,
      vendorId: req.user._id.toString(),
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.status !== "pending") {
      return res
        .status(400)
        .json({ message: "Only pending orders can be accepted" });
    }

    await orders.updateOne(
      { _id: id },
      { $set: { status: "accepted", updatedAt: new Date() } }
    );

    res.json({ message: `Order for ${order.customerName} accepted` });
  }
);

app.patch(
  "/api/orders/:id/reject",
  requireAuth,
  requireRole("vendor"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await orders.findOne({
      _id: id,
      vendorId: req.user._id.toString(),
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.status !== "pending") {
      return res
        .status(400)
        .json({ message: "Only pending orders can be rejected" });
    }

    await orders.updateOne(
      { _id: id },
      { $set: { status: "rejected", updatedAt: new Date() } }
    );

    res.json({ message: `Order for ${order.customerName} rejected` });
  }
);

// ---------- Admin ----------

app.get(
  "/api/admin/overview",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const [userList, allItems, orderList, paidTransactions] = await Promise.all([
      users.find({}).toArray(),
      menuItems.find({}).toArray(),
      orders.find({}).toArray(),
      transactions.find({ status: "paid" }).toArray(),
    ]);

    const acceptedOrders = orderList.filter(
      (order) => order.status === "accepted"
    );

    res.json({
      stats: {
        totalUsers: userList.length,
        customers: userList.filter((user) => user.role === "customer").length,
        vendors: userList.filter((user) => user.role === "vendor").length,
        admins: userList.filter((user) => user.role === "admin").length,
        blockedUsers: userList.filter((user) => user.isBlocked).length,
        totalItems: allItems.length,
        pendingItems: allItems.filter((item) => item.status === "pending").length,
        totalOrders: orderList.length,
        pendingOrders: orderList.filter((order) => order.status === "pending")
          .length,
        acceptedOrders: acceptedOrders.length,
        rejectedOrders: orderList.filter((order) => order.status === "rejected")
          .length,
        cancelledOrders: orderList.filter((order) => order.status === "cancelled")
          .length,
        totalTransactions: paidTransactions.length,
        orderRevenue: acceptedOrders.reduce(
          (sum, order) => sum + Number(order.totalPrice || 0),
          0
        ),
        subscriptionRevenue: paidTransactions.reduce(
          (sum, entry) => sum + Number(entry.amount || 0),
          0
        ),
      },
      recentOrders: orderList
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 6)
        .map(withId),
      recentUsers: userList
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 5)
        .map(withId),
    });
  }
);

app.get(
  "/api/admin/users",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const { role, search } = req.query;
    const query = {};

    if (role && role !== "All") {
      query.role = role;
    }

    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: pattern }, { email: pattern }, { businessName: pattern }];
    }

    const list = await users.find(query).sort({ createdAt: -1 }).toArray();

    res.json({ users: list.map(withId) });
  }
);

app.patch(
  "/api/admin/users/:id/block",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const id = parseId(req.params.id);
    const { isBlocked } = req.body;

    if (!id) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    if (typeof isBlocked !== "boolean") {
      return res.status(400).json({ message: "isBlocked must be true or false" });
    }

    if (id.toString() === req.user._id.toString()) {
      return res
        .status(400)
        .json({ message: "You cannot block your own admin account" });
    }

    const target = await users.findOne({ _id: id });

    if (!target) {
      return res.status(404).json({ message: "User not found" });
    }

    if (target.role === "admin") {
      return res.status(400).json({ message: "Admin accounts cannot be blocked" });
    }

    await users.updateOne(
      { _id: id },
      { $set: { isBlocked, updatedAt: new Date() } }
    );

    // Kick out any active session immediately when a user is blocked.
    if (isBlocked) {
      await db.collection("session").deleteMany({
        $or: [{ userId: id }, { userId: id.toString() }],
      });
    }

    res.json({
      message: isBlocked
        ? `${target.name} has been blocked`
        : `${target.name} has been unblocked`,
    });
  }
);

app.get(
  "/api/admin/menu",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const { status, search } = req.query;
    const query = {};

    if (status && status !== "All") {
      query.status = status;
    }

    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: pattern }, { vendorName: pattern }];
    }

    const items = await menuItems
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ items: items.map(withId) });
  }
);

app.patch(
  "/api/admin/menu/:id/status",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const id = parseId(req.params.id);
    const { status } = req.body;
    const allowed = ["approved", "rejected", "inactive"];

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    if (!allowed.includes(status)) {
      return res
        .status(400)
        .json({ message: "Status must be approved, rejected or inactive" });
    }

    const item = await menuItems.findOne({ _id: id });

    if (!item) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    const vendorId = parseId(item.vendorId);
    const vendor = vendorId ? await users.findOne({ _id: vendorId }) : null;
    const isFeatured =
      status === "approved" && vendor?.subscriptionPlan === "premium";

    await menuItems.updateOne(
      { _id: id },
      { $set: { status, isFeatured, updatedAt: new Date() } }
    );

    res.json({ message: `Menu item marked ${status}` });
  }
);

app.delete(
  "/api/admin/menu/:id",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const id = parseId(req.params.id);

    if (!id) {
      return res.status(400).json({ message: "Invalid menu item id" });
    }

    const result = await menuItems.deleteOne({ _id: id });

    if (!result.deletedCount) {
      return res.status(404).json({ message: "Menu item not found" });
    }

    res.json({ message: "Menu item deleted" });
  }
);

app.get(
  "/api/admin/transactions",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const list = await transactions
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ transactions: list.map(withId) });
  }
);

// ---------- Payments / Premium subscription ----------

const PREMIUM_MONTHLY_PRICE = 19.99;
const STRIPE_INTEGRATION_IDENTIFIER = "ph0011";

// Stripe retries webhooks, so each payment is written once and never duplicated.
async function recordTransaction(user, details = {}) {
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

async function activatePremium(userId, details = {}) {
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
async function premiumLineItem() {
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

async function handleStripeEvent(event) {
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

app.post(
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
app.post(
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

app.get(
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

// ---------- Seed demo data ----------

const seedMenu = [
  {
    name: "Margherita Classica",
    description:
      "San Marzano tomato, fior di latte mozzarella and fresh basil on a hand-tossed base.",
    category: "Classic Pizzas",
    price: 12.99,
    location: "Dhanmondi, Dhaka",
    image:
      "https://images.unsplash.com/photo-1574071318508-1cdbab80d002?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.8,
    ratingCount: 124,
    premium: true,
  },
  {
    name: "Pepperoni Punch",
    description:
      "Double pepperoni, aged mozzarella and a hot honey drizzle for a spicy finish.",
    category: "Meat Lovers",
    price: 15.99,
    location: "Gulshan, Dhaka",
    image:
      "https://images.unsplash.com/photo-1628840042765-356cda07504e?auto=format&fit=crop&w=900&q=80",
    vegetarian: false,
    rating: 4.9,
    ratingCount: 210,
    premium: true,
  },
  {
    name: "Truffle Mushroom",
    description:
      "Roasted mushrooms, truffle cream, parmesan and thyme on a thin crispy base.",
    category: "Specialty / Gourmet Pizzas",
    price: 18.5,
    location: "Banani, Dhaka",
    image:
      "https://images.unsplash.com/photo-1594007654729-407eedc4be65?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.7,
    ratingCount: 86,
    premium: true,
  },
  {
    name: "Garden Supreme",
    description:
      "Bell peppers, olives, red onion, sweetcorn and cherry tomatoes over tomato sauce.",
    category: "Vegetarian Pizzas",
    price: 14.5,
    location: "Dhanmondi, Dhaka",
    image:
      "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.6,
    ratingCount: 64,
    premium: true,
  },
  {
    name: "Smoky BBQ Chicken",
    description:
      "Grilled chicken, smoky barbecue sauce, red onion and a mozzarella blend.",
    category: "Specialty / Gourmet Pizzas",
    price: 17.25,
    location: "Gulshan, Dhaka",
    image:
      "https://images.unsplash.com/photo-1565299507177-b0ac66763828?auto=format&fit=crop&w=900&q=80",
    vegetarian: false,
    rating: 4.8,
    ratingCount: 150,
    premium: true,
  },
  {
    name: "Garlic Knots",
    description:
      "Six soft dough knots brushed with garlic butter and finished with parmesan.",
    category: "Sides & Appetizers",
    price: 5.99,
    location: "Banani, Dhaka",
    image:
      "https://images.unsplash.com/photo-1548369937-47519962c11a?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.5,
    ratingCount: 70,
    premium: true,
  },
  {
    name: "Four Cheese",
    description:
      "Mozzarella, gorgonzola, fontina and parmesan melted together with a honey drizzle.",
    category: "Classic Pizzas",
    price: 14,
    location: "Dhanmondi, Dhaka",
    image:
      "https://images.unsplash.com/photo-1513104890138-7c749659a591?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.6,
    ratingCount: 95,
    premium: true,
  },
  {
    name: "Spicy Diavola",
    description:
      "Spicy salami, chilli flakes, mozzarella and tomato sauce for a fiery slice.",
    category: "Meat Lovers",
    price: 16.5,
    location: "Gulshan, Dhaka",
    image:
      "https://images.unsplash.com/photo-1552539618-7eec9b4d1796?auto=format&fit=crop&w=900&q=80",
    vegetarian: false,
    rating: 4.7,
    ratingCount: 110,
    premium: true,
  },
  {
    name: "Veggie Pesto",
    description:
      "Basil pesto, courgette ribbons, cherry tomatoes and toasted pine nuts.",
    category: "Vegetarian Pizzas",
    price: 13.75,
    location: "Banani, Dhaka",
    image:
      "https://images.unsplash.com/photo-1571997478779-2adcbbe9ab2f?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.4,
    ratingCount: 40,
    premium: true,
  },
  {
    name: "Choco Lava Cake",
    description:
      "Warm chocolate cake with a molten centre, served with a dusting of cocoa.",
    category: "Beverages & Desserts",
    price: 4.99,
    location: "Mohammadpur, Dhaka",
    image:
      "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.8,
    ratingCount: 50,
    premium: false,
  },
  {
    name: "Classic Cola",
    description: "A chilled 330ml can of classic cola to go with your pizza.",
    category: "Beverages & Desserts",
    price: 2.5,
    location: "Mohammadpur, Dhaka",
    image:
      "https://images.unsplash.com/photo-1554866585-cd94860890b7?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.2,
    ratingCount: 30,
    premium: false,
  },
  {
    name: "Cheesy Breadsticks",
    description:
      "Baked breadsticks topped with mozzarella and served with a tomato dip.",
    category: "Sides & Appetizers",
    price: 6.5,
    location: "Mohammadpur, Dhaka",
    image:
      "https://images.unsplash.com/photo-1573140247632-f8fd74997d5c?auto=format&fit=crop&w=900&q=80",
    vegetarian: true,
    rating: 4.3,
    ratingCount: 35,
    premium: false,
  },
];

async function createSeedUser({
  name,
  email,
  password,
  role,
  businessName,
  plan,
}) {
  let user = await users.findOne({ email });

  if (!user) {
    const response = await fetch(
      `${process.env.BETTER_AUTH_URL}/api/auth/sign-up/email`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: clientUrl,
        },
        body: JSON.stringify({
          name,
          email,
          password,
          role: role === "admin" ? "customer" : role,
        }),
      }
    );

    if (!response.ok) {
      const details = await response.text();
      throw new Error(
        `Could not create ${email}. Is the client running at ${clientUrl}? ${details}`
      );
    }

    user = await users.findOne({ email });
  }

  if (!user) {
    throw new Error(`Seeded user ${email} was not saved to MongoDB`);
  }

  const profile = {
    role,
    name,
    businessName: businessName || "",
    emailVerified: true,
    isBlocked: false,
    updatedAt: new Date(),
  };

  if (role === "vendor") {
    const expiresAt = new Date();
    expiresAt.setMonth(expiresAt.getMonth() + 6);
    profile.subscriptionPlan = plan || "free";
    profile.subscriptionExpiresAt = plan === "premium" ? expiresAt : null;
  }

  await users.updateOne({ _id: user._id }, { $set: profile });

  return await users.findOne({ _id: user._id });
}

async function seedDatabase() {
  if (process.env.VERCEL) {
    console.log("Seeding is disabled on Vercel. Run it locally instead.");
    process.exit(1);
  }

  console.log("Seeding PizzaHub demo data...");

  const premiumVendor = await createSeedUser({
    name: "Rafi Ahmed",
    email: process.env.SEED_VENDOR_EMAIL || "slice@pizzahub.test",
    password: process.env.SEED_VENDOR_PASSWORD || "Vendor@1234",
    role: "vendor",
    businessName: "Slice Street Kitchen",
    plan: "premium",
  });

  const freeVendor = await createSeedUser({
    name: "Nusrat Jahan",
    email: "crust@pizzahub.test",
    password: "Vendor@1234",
    role: "vendor",
    businessName: "Crust & Co.",
    plan: "free",
  });

  const customer = await createSeedUser({
    name: "Demo Eater",
    email: "eater@pizzahub.test",
    password: "Customer@1234",
    role: "customer",
  });

  const admin = await createSeedUser({
    name: "PizzaHub Admin",
    email: process.env.ADMIN_EMAIL || "admin@pizzahub.test",
    password: process.env.ADMIN_PASSWORD || "Admin@1234",
    role: "admin",
  });

  await menuItems.deleteMany({ isSeed: true });

  const now = new Date();
  const preparedItems = seedMenu.map((entry) => {
    const vendor = entry.premium ? premiumVendor : freeVendor;

    return {
      name: entry.name,
      description: entry.description,
      category: entry.category,
      price: entry.price,
      location: entry.location,
      image: entry.image,
      images: normalizeImages(entry.images, entry.image),
      vendorId: vendor._id.toString(),
      vendorName: vendor.businessName,
      isVegetarian: entry.vegetarian,
      ingredients: [],
      rating: entry.rating,
      ratingCount: entry.ratingCount,
      status: "approved",
      isAvailable: true,
      isFeatured: entry.premium,
      isSeed: true,
      createdAt: now,
      updatedAt: now,
    };
  });

  const menuResult = await menuItems.insertMany(preparedItems);

  await orders.deleteMany({ isSeed: true });

  const sampleItems = preparedItems.slice(0, 4);
  const statuses = ["pending", "accepted", "rejected", "cancelled"];
  const dayOffsets = [1, 2, 3, 4];

  const preparedOrders = sampleItems.map((item, index) => {
    const delivery = new Date();
    delivery.setDate(delivery.getDate() + dayOffsets[index]);

    return {
      customerId: customer._id.toString(),
      customerName: customer.name,
      customerEmail: customer.email,
      itemId: menuResult.insertedIds[index].toString(),
      itemName: item.name,
      itemImage: item.image,
      vendorId: item.vendorId,
      vendorName: item.vendorName,
      quantity: 1,
      size: "Medium",
      crust: "Classic Hand Tossed",
      toppings: [],
      customization: "Medium size, Classic Hand Tossed, No extra toppings",
      unitPrice: item.price + 3,
      totalPrice: item.price + 3,
      deliveryDate: delivery.toISOString().slice(0, 10),
      deliveryAddress: "House 12, Road 5, Dhanmondi, Dhaka 1205",
      deliveryMessage: index === 1 ? "Please ring the bell twice." : "",
      status: statuses[index],
      isSeed: true,
      createdAt: new Date(Date.now() - index * 86400000),
      updatedAt: new Date(),
    };
  });

  await orders.insertMany(preparedOrders);

  // Keep the seeded premium vendor's items featured on the home page.
  await menuItems.updateMany(
    { vendorId: premiumVendor._id.toString(), isSeed: true },
    { $set: { status: "approved", isFeatured: true } }
  );

  console.log("Seed complete!");
}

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
