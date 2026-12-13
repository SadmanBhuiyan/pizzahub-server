import { ObjectId } from "mongodb";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";

// Turn a MongoDB document into JSON-safe data for the client.
export const withId = (doc) => {
  if (!doc) return null;
  return { ...doc, _id: doc._id.toString(), id: doc._id.toString() };
};

export const parseId = (value) => {
  try {
    return new ObjectId(value);
  } catch {
    return null;
  }
};

export const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const publicItemFilter = { status: "approved", isAvailable: true };

// A menu item always has a primary image and can have a small gallery.
export const normalizeImages = (images, primary) => {
  const extra = Array.isArray(images) ? images : [];
  const urls = [primary, ...extra]
    .map((entry) => String(entry || "").trim())
    .filter(Boolean);
  return [...new Set(urls)].slice(0, 5);
};

export const MENU_CATEGORIES = [
  "Classic Pizzas",
  "Vegetarian Pizzas",
  "Meat Lovers",
  "Specialty / Gourmet Pizzas",
  "Sides & Appetizers",
  "Beverages & Desserts",
];

export const FREE_PLAN_LIMIT = 3;

// Menu images are uploaded in memory, then sent to ImgBB in production.
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) return cb(null, true);
    cb(new Error("Only image files can be uploaded"));
  },
});

export const uploadDir = path.join(process.cwd(), "uploads");
fs.mkdirSync(uploadDir, { recursive: true });
