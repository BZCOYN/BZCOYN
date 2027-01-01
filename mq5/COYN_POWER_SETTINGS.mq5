// COYN POWER 1.0 advanced settings.
// These are not shown on the main board. They are recorded here until an admin screen is added.
// Live trading stays OFF. Demo only until a revised configuration passes testing.

input string EA_NAME = "COYN POWER 1.0";
input string ORDER_COMMENT = "COYN POWER 1.0";
input bool   LIVE_TRADING = false;
input bool   MULTI_ORDER = false;          // one order per setup
input bool   USE_GRADE_PRIORITY = false;   // A+/A grading is not used for order count
input bool   LIQUIDITY_SWEEP = false;      // temporarily disabled
input bool   MSNR_FIRST = true;
input string PAIRS = "FX Vol 20,FX Vol 60,FlipX 4,FlipX 5";
input double DAILY_LOSS_PCT = 5.0;         // 0 = off
input double MAX_OPEN_LOTS = 0.0;          // 0 = off
input int    MAX_OPEN_ORDERS = 4;
input bool   RAISE_LOT_TO_BROKER_MIN = false; // never silently increase lot
