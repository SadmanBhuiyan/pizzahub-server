import express from "express";
import { menuItems, orders } from "../db.js";
import { parseId, withId } from "../helpers.js";
import { requireAuth, requireRole } from "../auth.js";

const router = express.Router();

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

router.post(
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

router.get(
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

router.get(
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

router.get("/api/orders/:id", requireAuth, async (req, res) => {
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

router.patch(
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

export default router;
