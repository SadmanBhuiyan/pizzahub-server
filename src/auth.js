import { createRemoteJWKSet, jwtVerify } from "jose";
import { users } from "./db.js";

const jwks = createRemoteJWKSet(
  new URL(`${process.env.BETTER_AUTH_URL}/api/auth/jwks`)
);

export async function requireAuth(req, res, next) {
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

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res
      .status(403)
      .json({ message: "You do not have permission to do that" });
  }
  next();
};
