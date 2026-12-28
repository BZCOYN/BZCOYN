import {
  mysqlTable,
  varchar,
  text,
  boolean,
  int,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/mysql-core";

export const bzcoynSettings = mysqlTable("bzcoyn_settings", {
  id: varchar("id", { length: 16 }).primaryKey(),
  lotSize: varchar("lot_size", { length: 16 }).notNull().default("0.01"),
  maxLotSize: varchar("max_lot_size", { length: 16 }).notNull().default("0.01"),
  maxPositions: int("max_positions").notNull().default(3),
  maxPerSymbol: int("max_per_symbol").notNull().default(1),
  maxDailyTrades: int("max_daily_trades").notNull().default(40),
  dailyLossPct: varchar("daily_loss_pct", { length: 16 }).notNull().default("3"),
  maxSpreadPoints: int("max_spread_points").notNull().default(35),
  slAtrMult: varchar("sl_atr_mult", { length: 8 }).notNull().default("1.5"),
  tpStopMult: varchar("tp_stop_mult", { length: 8 }).notNull().default("1.5"),
  timeExitMinutes: int("time_exit_minutes").notNull().default(15),
  skipWideSpread: boolean("skip_wide_spread").notNull().default(true),
  skipNews: boolean("skip_news").notNull().default(true),
  symbols: text("symbols").notNull(),
  liveTradingEnabled: boolean("live_trading_enabled").notNull().default(false),
  emergencyStop: boolean("emergency_stop").notNull().default(false),
  dailyAiCapUsd: varchar("daily_ai_cap_usd", { length: 16 }).notNull().default("5"),
  commissionPerLot: varchar("commission_per_lot", { length: 16 }).notNull().default("0"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const bzcoynModels = mysqlTable(
  "bzcoyn_models",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    provider: varchar("provider", { length: 16 }).notNull(),
    modelId: varchar("model_id", { length: 128 }).notNull(),
    label: varchar("label", { length: 128 }).notNull().default(""),
    enabled: boolean("enabled").notNull().default(true),
    isPrimary: boolean("is_primary").notNull().default(false),
    isReviewer: boolean("is_reviewer").notNull().default(false),
    priceIn: varchar("price_in", { length: 16 }).notNull().default("0"),
    priceOut: varchar("price_out", { length: 16 }).notNull().default("0"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bzcoyn_models_provider_model_uq").on(t.provider, t.modelId)],
);

export const bzcoynAccounts = mysqlTable(
  "bzcoyn_accounts",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    sessionId: varchar("session_id", { length: 80 }).notNull(),
    fxAccountId: varchar("fx_account_id", { length: 64 }).notNull(),
    login: varchar("login", { length: 64 }).notNull(),
    server: varchar("server", { length: 128 }).notNull(),
    label: varchar("label", { length: 128 }).notNull().default(""),
    environment: varchar("environment", { length: 16 }),
    brokerName: varchar("broker_name", { length: 128 }),
    mode: varchar("mode", { length: 32 }).notNull().default("warm_on_demand"),
    disconnectedAt: timestamp("disconnected_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("bzcoyn_accounts_session_idx").on(t.sessionId),
    index("bzcoyn_accounts_fx_idx").on(t.fxAccountId),
    uniqueIndex("bzcoyn_accounts_session_fx_uq").on(t.sessionId, t.fxAccountId),
  ],
);

export const bzcoynRuntime = mysqlTable("bzcoyn_runtime", {
  fxAccountId: varchar("fx_account_id", { length: 64 }).primaryKey(),
  engineRunning: boolean("engine_running").notNull().default(false),
  lastTickAt: timestamp("last_tick_at"),
  lastAiAt: timestamp("last_ai_at"),
  lastError: text("last_error"),
  dayStartDate: varchar("day_start_date", { length: 10 }),
  dayStartEquity: varchar("day_start_equity", { length: 32 }),
  dailyHalted: boolean("daily_halted").notNull().default(false),
  managedPositionIds: text("managed_position_ids").notNull(),
  pauseReason: text("pause_reason"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const bzcoynOrders = mysqlTable(
  "bzcoyn_orders",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    idempotencyKey: varchar("idempotency_key", { length: 80 }).notNull(),
    fxAccountId: varchar("fx_account_id", { length: 64 }).notNull(),
    fxOrderId: varchar("fx_order_id", { length: 64 }),
    symbol: varchar("symbol", { length: 32 }).notNull(),
    side: varchar("side", { length: 8 }).notNull(),
    volume: varchar("volume", { length: 16 }).notNull(),
    stopLoss: varchar("stop_loss", { length: 32 }),
    takeProfit: varchar("take_profit", { length: 32 }),
    source: varchar("source", { length: 16 }).notNull().default("manual"),
    state: varchar("state", { length: 32 }).notNull().default("accepted"),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bzcoyn_orders_idem_uq").on(t.idempotencyKey),
    index("bzcoyn_orders_acct_idx").on(t.fxAccountId),
  ],
);

export const bzcoynAiCalls = mysqlTable(
  "bzcoyn_ai_calls",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    provider: varchar("provider", { length: 16 }).notNull(),
    modelId: varchar("model_id", { length: 128 }).notNull(),
    role: varchar("role", { length: 16 }).notNull(),
    inputTokens: int("input_tokens").notNull().default(0),
    outputTokens: int("output_tokens").notNull().default(0),
    costUsd: varchar("cost_usd", { length: 24 }).notNull().default("0"),
    ok: boolean("ok").notNull().default(true),
    latencyMs: int("latency_ms").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("bzcoyn_ai_calls_created_idx").on(t.createdAt)],
);

export const bzcoynAudit = mysqlTable(
  "bzcoyn_audit",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    actor: varchar("actor", { length: 32 }).notNull(),
    action: varchar("action", { length: 64 }).notNull(),
    detail: text("detail").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("bzcoyn_audit_created_idx").on(t.createdAt)],
);

export const bzcoynKv = mysqlTable("bzcoyn_kv", {
  k: varchar("k", { length: 140 }).primaryKey(),
  v: text("v").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
