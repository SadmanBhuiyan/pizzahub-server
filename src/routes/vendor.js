import express from "express";
import { menuItems, orders } from "../db.js";
import {
  FREE_PLAN_LIMIT,
  MENU_CATEGORIES,
  normalizeImages,
  parseId,
  withId,
} from "../helpers.js";
import { requireAuth, requireRole } from "../auth.js";

const router = express.Router();

// ---------- Vendor menu management ----------

router.get(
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

router.get(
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

router.post(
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

router.patch(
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

router.patch(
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

router.delete(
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

// ---------- Vendor orders ----------

router.get(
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

router.get(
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

router.patch(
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

router.patch(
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

export default router;
