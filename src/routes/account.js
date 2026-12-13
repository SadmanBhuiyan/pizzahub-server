import express from "express";
import { menuItems, users } from "../db.js";
import { parseId, withId } from "../helpers.js";
import { requireAuth, requireRole } from "../auth.js";

const router = express.Router();

// ---------- Profile ----------

router.get("/api/profile", requireAuth, async (req, res) => {
  res.json({ user: withId(req.user) });
});

router.patch("/api/profile", requireAuth, async (req, res) => {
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

router.get("/api/wishlist", requireAuth, async (req, res) => {
  const ids = (req.user.wishlist || []).filter((id) => parseId(id));
  const items = ids.length
    ? await menuItems.find({ _id: { $in: ids.map(parseId) } }).toArray()
    : [];

  res.json({ wishlist: req.user.wishlist || [], items: items.map(withId) });
});

router.post(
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

export default router;
