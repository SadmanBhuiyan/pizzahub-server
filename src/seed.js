import { menuItems, orders, users } from "./db.js";
import { normalizeImages } from "./helpers.js";
import { clientUrl } from "./config.js";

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

export async function seedDatabase() {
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

  await createSeedUser({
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
