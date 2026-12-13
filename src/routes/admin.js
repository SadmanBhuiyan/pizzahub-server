import express from "express";
import { menuItems, orders, sessions, transactions, users } from "../db.js";
import { escapeRegex, parseId, withId } from "../helpers.js";
import { requireAuth, requireRole } from "../auth.js";

const router = express.Router();

router.get(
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

router.get(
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

router.patch(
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
      await sessions.deleteMany({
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

router.get(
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

router.patch(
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

router.delete(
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

router.get(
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

export default router;
