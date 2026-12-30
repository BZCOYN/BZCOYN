import "dotenv/config";

const databaseUrlRaw = (process.env.DATABASE_URL || "").trim();

// Never throw at import time in production: a missing or wrong env value must not stop
// the website from deploying and starting. Callers validate and report in plain words.
export const env = {
  appId: process.env.APP_ID ?? "",
  appSecret: process.env.APP_SECRET ?? "",
  isProduction: process.env.NODE_ENV === "production",
  databaseUrl: databaseUrlRaw,
};
