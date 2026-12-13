import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { menuItems, users } from "../db.js";
import {
  escapeRegex,
  parseId,
  publicItemFilter,
  upload,
  uploadDir,
  withId,
} from "../helpers.js";
import { requireAuth, requireRole } from "../auth.js";

const router = express.Router();

router.get("/", (req, res) => {
  res.json({ message: "PizzaHub API is running", status: "ok" });
});

// ---------- Public menu ----------

router.get("/api/menu", async (req, res) => {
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

router.get("/api/menu/featured", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 6, 12);
  const items = await menuItems
    .find({ ...publicItemFilter, isFeatured: true })
    .sort({ rating: -1 })
    .limit(limit)
    .toArray();

  res.json({ items: items.map(withId) });
});

router.get("/api/menu/:id", async (req, res) => {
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

router.post(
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

export default router;
