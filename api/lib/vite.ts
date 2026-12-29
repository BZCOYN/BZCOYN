import type { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "fs";
import path from "path";

type App = Hono<{ Bindings: HttpBindings }>;

export function serveStaticFiles(app: App) {
  const distPath = path.resolve(import.meta.dirname, "../dist/public");

  // Never let a cached HTML shell, service worker or manifest pin an old deploy.
  // Hashed /assets/* are immutable; brand SVGs revalidate quickly after logo changes.
  app.use("*", async (c, next) => {
    const p = c.req.path;
    if (p === "/" || p.endsWith(".html")) c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    else if (p === "/sw.js") { c.header("Cache-Control", "no-cache, no-store, must-revalidate"); c.header("Service-Worker-Allowed", "/"); }
    else if (p === "/manifest.webmanifest") c.header("Cache-Control", "no-cache");
    else if (p.startsWith("/assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
    else if (p.startsWith("/brand/")) c.header("Cache-Control", "public, max-age=300, must-revalidate");
    await next();
  });

  app.use("*", serveStatic({ root: "./dist/public" }));

  app.notFound((c) => {
    const accept = c.req.header("accept") ?? "";
    if (!accept.includes("text/html")) {
      return c.json({ error: "Not Found" }, 404);
    }
    const indexPath = path.resolve(distPath, "index.html");
    const content = fs.readFileSync(indexPath, "utf-8");
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    return c.html(content);
  });
}
