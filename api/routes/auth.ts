import { Hono } from "hono";

const route = new Hono();

function supabase() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_ANON_KEY || "";
  return { url, key, ok: Boolean(url && key) };
}

route.get("/status", (c) => c.json({ enabled: supabase().ok }));

route.post("/signup", async (c) => {
  const { url, key, ok } = supabase();
  if (!ok) return c.json({ error: "Supabase is not set on the server." }, 503);
  const { email, password } = await c.req.json().catch(() => ({})) as { email?: string; password?: string };
  const clean = (email || "").trim().toLowerCase();
  if (!clean.includes("@") || !password || password.length < 6) return c.json({ error: "Use a real email and a password of at least 6 characters." }, 400);
  const r = await fetch(`${url}/auth/v1/signup`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: clean, password }),
  }).catch(() => null);
  if (!r) return c.json({ error: "Could not reach Supabase." }, 502);
  const body = await r.json().catch(() => ({})) as { error_description?: string; msg?: string; user?: { id?: string } };
  if (!r.ok) return c.json({ error: body.error_description || body.msg || "Sign up failed." }, 400);
  return c.json({ ok: true, needsConfirm: !body.user?.id ? true : false, message: "Account created. Check your email if confirmation is on, then log in." });
});

route.post("/login", async (c) => {
  const { url, key, ok } = supabase();
  if (!ok) return c.json({ error: "Supabase is not set on the server." }, 503);
  const { email, password } = await c.req.json().catch(() => ({})) as { email?: string; password?: string };
  const clean = (email || "").trim().toLowerCase();
  if (!clean || !password) return c.json({ error: "Email and password are required." }, 400);
  const r = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: clean, password }),
  }).catch(() => null);
  if (!r) return c.json({ error: "Could not reach Supabase." }, 502);
  const body = await r.json().catch(() => ({})) as { error_description?: string; access_token?: string };
  if (!r.ok || !body.access_token) return c.json({ error: body.error_description || "Wrong email or password." }, 401);
  return c.json({ ok: true, email: clean });
});

export { route as authRoutes };
