CREATE TABLE `bzcoyn_accounts` (
	`id` varchar(36) NOT NULL,
	`session_id` varchar(80) NOT NULL,
	`fx_account_id` varchar(64) NOT NULL,
	`login` varchar(64) NOT NULL,
	`server` varchar(128) NOT NULL,
	`label` varchar(128) NOT NULL DEFAULT '',
	`environment` varchar(16),
	`broker_name` varchar(128),
	`mode` varchar(32) NOT NULL DEFAULT 'warm_on_demand',
	`disconnected_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_accounts_id` PRIMARY KEY(`id`),
	CONSTRAINT `bzcoyn_accounts_session_fx_uq` UNIQUE(`session_id`,`fx_account_id`)
);
--> statement-breakpoint
CREATE TABLE `bzcoyn_ai_calls` (
	`id` varchar(36) NOT NULL,
	`provider` varchar(16) NOT NULL,
	`model_id` varchar(128) NOT NULL,
	`role` varchar(16) NOT NULL,
	`input_tokens` int NOT NULL DEFAULT 0,
	`output_tokens` int NOT NULL DEFAULT 0,
	`cost_usd` varchar(24) NOT NULL DEFAULT '0',
	`ok` boolean NOT NULL DEFAULT true,
	`latency_ms` int NOT NULL DEFAULT 0,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_ai_calls_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `bzcoyn_audit` (
	`id` varchar(36) NOT NULL,
	`actor` varchar(32) NOT NULL,
	`action` varchar(64) NOT NULL,
	`detail` text NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_audit_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `bzcoyn_models` (
	`id` varchar(36) NOT NULL,
	`provider` varchar(16) NOT NULL,
	`model_id` varchar(128) NOT NULL,
	`label` varchar(128) NOT NULL DEFAULT '',
	`enabled` boolean NOT NULL DEFAULT true,
	`is_primary` boolean NOT NULL DEFAULT false,
	`is_reviewer` boolean NOT NULL DEFAULT false,
	`price_in` varchar(16) NOT NULL DEFAULT '0',
	`price_out` varchar(16) NOT NULL DEFAULT '0',
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_models_id` PRIMARY KEY(`id`),
	CONSTRAINT `bzcoyn_models_provider_model_uq` UNIQUE(`provider`,`model_id`)
);
--> statement-breakpoint
CREATE TABLE `bzcoyn_orders` (
	`id` varchar(36) NOT NULL,
	`idempotency_key` varchar(80) NOT NULL,
	`fx_account_id` varchar(64) NOT NULL,
	`fx_order_id` varchar(64),
	`symbol` varchar(32) NOT NULL,
	`side` varchar(8) NOT NULL,
	`volume` varchar(16) NOT NULL,
	`stop_loss` varchar(32),
	`take_profit` varchar(32),
	`source` varchar(16) NOT NULL DEFAULT 'manual',
	`state` varchar(32) NOT NULL DEFAULT 'accepted',
	`error` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `bzcoyn_orders_idem_uq` UNIQUE(`idempotency_key`)
);
--> statement-breakpoint
CREATE TABLE `bzcoyn_runtime` (
	`fx_account_id` varchar(64) NOT NULL,
	`engine_running` boolean NOT NULL DEFAULT false,
	`last_tick_at` timestamp,
	`last_ai_at` timestamp,
	`last_error` text,
	`day_start_date` varchar(10),
	`day_start_equity` varchar(32),
	`daily_halted` boolean NOT NULL DEFAULT false,
	`managed_position_ids` text NOT NULL,
	`pause_reason` text,
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_runtime_fx_account_id` PRIMARY KEY(`fx_account_id`)
);
--> statement-breakpoint
CREATE TABLE `bzcoyn_settings` (
	`id` varchar(16) NOT NULL,
	`lot_size` varchar(16) NOT NULL DEFAULT '0.01',
	`max_lot_size` varchar(16) NOT NULL DEFAULT '0.01',
	`max_positions` int NOT NULL DEFAULT 3,
	`max_per_symbol` int NOT NULL DEFAULT 1,
	`max_daily_trades` int NOT NULL DEFAULT 40,
	`daily_loss_pct` varchar(16) NOT NULL DEFAULT '3',
	`max_spread_points` int NOT NULL DEFAULT 35,
	`sl_atr_mult` varchar(8) NOT NULL DEFAULT '1.5',
	`tp_stop_mult` varchar(8) NOT NULL DEFAULT '1.5',
	`time_exit_minutes` int NOT NULL DEFAULT 15,
	`skip_wide_spread` boolean NOT NULL DEFAULT true,
	`skip_news` boolean NOT NULL DEFAULT true,
	`symbols` text NOT NULL,
	`live_trading_enabled` boolean NOT NULL DEFAULT false,
	`emergency_stop` boolean NOT NULL DEFAULT false,
	`daily_ai_cap_usd` varchar(16) NOT NULL DEFAULT '5',
	`commission_per_lot` varchar(16) NOT NULL DEFAULT '0',
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bzcoyn_settings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `bzcoyn_accounts_session_idx` ON `bzcoyn_accounts` (`session_id`);--> statement-breakpoint
CREATE INDEX `bzcoyn_accounts_fx_idx` ON `bzcoyn_accounts` (`fx_account_id`);--> statement-breakpoint
CREATE INDEX `bzcoyn_ai_calls_created_idx` ON `bzcoyn_ai_calls` (`created_at`);--> statement-breakpoint
CREATE INDEX `bzcoyn_audit_created_idx` ON `bzcoyn_audit` (`created_at`);--> statement-breakpoint
CREATE INDEX `bzcoyn_orders_acct_idx` ON `bzcoyn_orders` (`fx_account_id`);
