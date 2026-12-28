import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

interface Item {
  id: string;
  name: string;
  priceCents: number;
}

const ITEMS: Item[] = [
  { id: "mug", name: "Ghost Mug", priceCents: 1200 },
  { id: "shirt", name: "Spectre T-Shirt", priceCents: 2500 },
  { id: "sticker", name: "Haunted Sticker", priceCents: 300 },
  { id: "poster", name: "Phantom Poster", priceCents: 1800 },
  { id: "hoodie", name: "Poltergeist Hoodie", priceCents: 5200 },
];

const USERS: Record<string, string> = { demo: "demo" };

/** Cart size above which the injected bug triggers. */
const BUG_CART_THRESHOLD = 2;

export function createApp(options: { bugEnabled?: boolean } = {}) {
  // `bugEnabled` is a dev toggle and deliberately survives /__reset.
  let bugEnabled = options.bugEnabled ?? true;
  let user: string | null = null;
  let cart: string[] = [];
  let nextOrder = 1;

  const reset = () => {
    user = null;
    cart = [];
    nextOrder = 1;
  };

  const cartView = () => ({
    lines: cart.map((id) => ITEMS.find((i) => i.id === id)!),
    count: cart.length,
  });

  const app = express();
  app.use(express.json());

  app.get("/api/session", (_req, res) => res.json({ user }));

  app.post("/api/login", (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== "string" || USERS[username] !== password) {
      return res.status(401).json({ error: "Invalid credentials" });
    }
    user = username;
    res.json({ user });
  });

  app.get("/api/items", (_req, res) => res.json(ITEMS));

  app.get("/api/cart", (_req, res) => res.json(cartView()));

  app.post("/api/cart", (req, res) => {
    if (!user) return res.status(401).json({ error: "Login required" });
    const { itemId } = req.body ?? {};
    if (!ITEMS.some((i) => i.id === itemId)) return res.status(400).json({ error: "Unknown item" });
    cart.push(itemId);
    res.json(cartView());
  });

  app.post("/api/cart/clear", (_req, res) => {
    cart = [];
    res.json(cartView());
  });

  app.post("/api/checkout", (_req, res) => {
    if (!user) return res.status(401).json({ error: "Login required" });
    if (cart.length === 0) return res.status(400).json({ error: "Cart is empty" });
    const lines = cartView().lines;
    const total = lines.reduce((sum, i) => sum + i.priceCents, 0);
    const orderId = `order-${nextOrder++}`;
    const count = cart.length;
    const injected = bugEnabled && count > BUG_CART_THRESHOLD;
    cart = [];
    // Injected bug: large orders come back without their summary object.
    res.json(injected ? { orderId } : { orderId, summary: { total, count } });
  });

  app.post("/__reset", (_req, res) => {
    reset();
    res.json({ ok: true, bugEnabled });
  });

  app.all("/__toggle-bug", (req, res) => {
    const set = req.query.set;
    bugEnabled = set === "on" ? true : set === "off" ? false : !bugEnabled;
    res.json({ bugEnabled });
  });

  app.get("/error", (_req, res) => res.status(500).sendFile(path.join(publicDir, "error.html")));
  app.use(express.static(publicDir));

  return app;
}
