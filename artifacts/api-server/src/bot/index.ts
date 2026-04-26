import {
  Bot,
  InlineKeyboard,
  InputFile,
  Keyboard,
  webhookCallback,
  type Context,
} from "grammy";
import { logger } from "../lib/logger";
import { generateDailySlate, type DailySlate } from "./predictions";
import { leagueList } from "./leagues";
import {
  formatFreeSlate,
  formatVipSlate,
  formatPaywall,
} from "./format";
import { invalidateFixtureCache } from "./fixtures";
import { mountBotWebhook } from "../app";
import {
  getCachedSlate,
  saveSlate,
  isVipMember,
  isAdmin,
  claimAdmin,
  listAdmins,
  addAdmin,
  removeAdmin,
  setPendingTier,
  consumePendingTier,
  addPendingUtr,
  getPendingUtr,
  removePendingUtr,
  listPendingUtrs,
  grantSubscription,
  revokeSubscription,
  getSubscription,
  listActiveSubscribers,
  getBroadcastChannel,
  setBroadcastChannel,
  removeBroadcastChannel,
} from "./store";
import {
  TIERS,
  buildQrPng,
  isLikelyUtr,
  PAYEE_NAME,
  PAYEE_UPI,
  formatExpiry,
  tierFromString,
  type SubscriptionTier,
} from "./payments";
import {
  recordSlatePicks,
  listSettledPicks,
  pickStats,
  clearPendingPicksForDate,
  type StoredPick,
  type PickStatus,
} from "./picksStore";
import {
  startSettlementWorker,
  runSettlementOnce,
} from "./settlement";

const TOKEN = process.env["TELEGRAM_BOT_TOKEN"];

let botInstance: Bot | null = null;

const BTN_TODAY = "📅 Today's Picks";
const BTN_VIP = "💎 VIP Slip";
const BTN_LEAGUES = "🏆 Leagues";
const BTN_REFRESH = "🔄 Refresh";
const BTN_HELP = "❓ Help";
const BTN_CHANNEL = "📢 Channel";

function userKeyboard(): Keyboard {
  return new Keyboard()
    .text(BTN_TODAY)
    .text(BTN_VIP)
    .row()
    .text(BTN_LEAGUES)
    .text(BTN_HELP)
    .resized()
    .persistent();
}

function adminKeyboard(): Keyboard {
  return new Keyboard()
    .text(BTN_TODAY)
    .text(BTN_VIP)
    .row()
    .text(BTN_LEAGUES)
    .text(BTN_REFRESH)
    .row()
    .text(BTN_CHANNEL)
    .text(BTN_HELP)
    .resized()
    .persistent();
}

async function keyboardFor(userId: number | undefined): Promise<Keyboard> {
  if (userId && (await isAdmin(userId))) return adminKeyboard();
  return userKeyboard();
}

function isFreshSlate(slate: DailySlate | null): slate is DailySlate {
  if (!slate) return false;
  const today = new Date().toISOString().slice(0, 10);
  // Don't treat an empty slate as "fresh" — force regeneration if there are no picks
  const haspicks = slate.freePicks.length > 0 || slate.vipPicks.length > 0;
  return slate.date === today && haspicks;
}

// In-memory slate cache to avoid re-reading from disk on every request.
// This is invalidated on refresh so users always get the latest slate.
let cachedSlate: DailySlate | null = null;
let inflight: Promise<DailySlate> | null = null;

function invalidateSlateCache(): void {
  cachedSlate = null;
  inflight = null;
}

async function getOrGenerateSlate(): Promise<DailySlate> {
  // Use in-memory cache first for speed
  if (cachedSlate && isFreshSlate(cachedSlate)) {
    return cachedSlate;
  }
  // Fall back to disk cache
  const diskCached = await getCachedSlate();
  if (isFreshSlate(diskCached)) {
    cachedSlate = diskCached;
    return diskCached;
  }
  // Deduplicate concurrent generation requests
  if (inflight) {
    return inflight;
  }
  inflight = (async () => {
    try {
      const slate = await generateDailySlate();
      await saveSlate(slate);
      await recordSlatePicks(slate.date, "free", slate.freePicks);
      await recordSlatePicks(slate.date, "vip", slate.vipPicks);
      cachedSlate = slate;
      return slate;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

const HELP_TEXT = [
  `<b>Tap a button below — or use these commands</b>`,
  `/today — today's free picks`,
  `/vip — premium 5-odd slip`,
  `/mysub — your VIP subscription status`,
  `/results — recent settled picks (won / lost)`,
  `/stats — overall win rate`,
  `/leagues — leagues I cover`,
  `/myid — show your Telegram user ID`,
  ``,
  `<b>Admin</b>`,
  `/refresh — re-generate today's slate`,
  `/settle — force-check all pending picks now`,
  `/pending — list pending payment requests`,
  `/grant &lt;user_id&gt; [weekly|monthly] — grant VIP`,
  `/revoke &lt;user_id&gt; — revoke VIP`,
  `/members — list active subscribers`,
  `/admins — list bot admins`,
  `/addadmin &lt;user_id&gt; — add a co-admin`,
  `/removeadmin &lt;user_id&gt; — remove a co-admin`,
  ``,
  `<b>Channel Broadcast</b>`,
  `/setchannel &lt;@username or -100id&gt; — link your channel`,
  `/broadcast — send today's free pick to the channel`,
  `/removechannel — unlink the channel`,
].join("\n");

export async function startBot(): Promise<Bot | null> {
  if (!TOKEN) {
    logger.warn(
      "TELEGRAM_BOT_TOKEN not set — Telegram bot will not start.",
    );
    return null;
  }

  if (botInstance) {
    return botInstance;
  }

  const bot = new Bot(TOKEN);
  botInstance = bot;

  async function notifyAdmins(
    text: string,
    extra?: { reply_markup?: InlineKeyboard },
  ): Promise<void> {
    const admins = await listAdmins();
    await Promise.all(
      admins.map(async (id) => {
        try {
          await bot.api.sendMessage(id, text, {
            parse_mode: "HTML",
            reply_markup: extra?.reply_markup,
          });
        } catch (err) {
          logger.warn({ err, adminId: id }, "Failed to notify admin");
        }
      }),
    );
  }

  async function handleStart(ctx: Context) {
    const userId = ctx.from?.id;
    let claimedAdmin = false;
    if (userId) {
      claimedAdmin = await claimAdmin(userId);
    }
    const adminLine = claimedAdmin
      ? `\n👑 You are registered as the bot owner / admin.`
      : "";

    await ctx.reply(
      [
        `⚽ <b>Welcome to FootyOracle</b>`,
        ``,
        `I deliver daily AI-powered football predictions for the world's top leagues,`,
        `built from team form, head-to-head history and tactical context.`,
        ``,
        `For each match I show only the <b>single best bet</b> across all markets`,
        `(winner, goals, BTTS, corners, cards, fouls, shots on target).`,
        ``,
        `Tap any button below to get started.${adminLine}`,
        ``,
        `⚠️ <i>Bet responsibly. 18+. Predictions are for entertainment.</i>`,
      ].join("\n"),
      {
        parse_mode: "HTML",
        reply_markup: await keyboardFor(userId),
      },
    );
  }

  async function handleToday(ctx: Context) {
    await ctx.replyWithChatAction("typing");
    try {
      const slate = await getOrGenerateSlate();
      await ctx.reply(formatFreeSlate(slate), {
        parse_mode: "HTML",
        protect_content: true,
        reply_markup: await keyboardFor(ctx.from?.id),
      });
    } catch (err) {
      logger.error({ err }, "Failed to deliver today's slate");
      await ctx.reply(
        "I couldn't generate predictions right now. Please try again in a moment.",
        { reply_markup: await keyboardFor(ctx.from?.id) },
      );
    }
  }

  function tierKeyboard(): InlineKeyboard {
    return new InlineKeyboard()
      .text("📅 Weekly ₹199", "sub:weekly")
      .text("🗓️ Monthly ₹599", "sub:monthly");
  }

  async function handleVip(ctx: Context) {
    const userId = ctx.from?.id;
    const kb = await keyboardFor(userId);
    if (userId && (await isVipMember(userId))) {
      await ctx.replyWithChatAction("typing");
      try {
        const slate = await getOrGenerateSlate();
        const sub = await getSubscription(userId);
        const expiryLine = sub
          ? `\n⏳ Your ${TIERS[sub.tier].label} expires: <b>${formatExpiry(sub.expiresAt)}</b>`
          : "";
        await ctx.reply(formatVipSlate(slate) + expiryLine, {
          parse_mode: "HTML",
          protect_content: true,
          reply_markup: kb,
        });
      } catch (err) {
        logger.error({ err }, "Failed to deliver VIP slate");
        await ctx.reply(
          "I couldn't generate the VIP slip right now. Please try again in a moment.",
          { reply_markup: kb },
        );
      }
      return;
    }
    await ctx.reply(formatPaywall(), {
      parse_mode: "HTML",
      reply_markup: tierKeyboard(),
    });
  }

  async function handleLeagues(ctx: Context) {
    await ctx.replyWithChatAction("typing");
    const list = await leagueList();
    const truncated =
      list.length > 3500 ? list.slice(0, 3500) + "\n…" : list;
    await ctx.reply(
      [
        `🏆 <b>Top 30 Leagues I Cover</b>`,
        ``,
        truncated,
      ].join("\n"),
      {
        parse_mode: "HTML",
        reply_markup: await keyboardFor(ctx.from?.id),
      },
    );
  }

  async function handleHelp(ctx: Context) {
    await ctx.reply(HELP_TEXT, {
      parse_mode: "HTML",
      reply_markup: await keyboardFor(ctx.from?.id),
    });
  }

  async function handleRefresh(ctx: Context) {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only the bot owner can refresh the slate.", {
        reply_markup: await keyboardFor(userId),
      });
      return;
    }
    await ctx.replyWithChatAction("typing");
    try {
      // Invalidate all caches so getOrGenerateSlate() produces a fresh slate and
      // fetchUpcomingFixtures() re-fetches from the API
      invalidateSlateCache();
      invalidateFixtureCache();
      const today = new Date().toISOString().slice(0, 10);
      // Clear today's pending picks so the refreshed slate's picks start fresh
      await clearPendingPicksForDate(today);

      const slate = await generateDailySlate();
      await saveSlate(slate);
      // Set in-memory cache to the new slate immediately
      cachedSlate = slate;
      await recordSlatePicks(slate.date, "free", slate.freePicks);
      await recordSlatePicks(slate.date, "vip", slate.vipPicks);
      await ctx.reply(
        `✅ Slate regenerated.\nFree odds: <b>${slate.freeAccaOdds.toFixed(2)}</b>\nVIP odds: <b>${slate.vipAccaOdds.toFixed(2)}</b>`,
        {
          parse_mode: "HTML",
          reply_markup: await keyboardFor(userId),
        },
      );
    } catch (err) {
      logger.error({ err }, "Refresh failed");
      await ctx.reply("Refresh failed. Please try again.", {
        reply_markup: await keyboardFor(userId),
      });
    }
  }

  async function handleMySub(ctx: Context) {
    const userId = ctx.from?.id;
    const kb = await keyboardFor(userId);
    if (!userId) return;
    const sub = await getSubscription(userId);
    if (!sub) {
      await ctx.reply(
        "You don't have an active VIP subscription. Tap 💎 VIP Slip to subscribe.",
        { reply_markup: kb },
      );
      return;
    }
    await ctx.reply(
      [
        `💎 <b>Your VIP subscription</b>`,
        `Plan: <b>${TIERS[sub.tier].label}</b>`,
        `Expires: <b>${formatExpiry(sub.expiresAt)}</b>`,
      ].join("\n"),
      { parse_mode: "HTML", reply_markup: kb },
    );
  }

  async function sendQrForTier(ctx: Context, tier: SubscriptionTier) {
    const userId = ctx.from?.id;
    if (!userId) return;
    const info = TIERS[tier];
    await setPendingTier(userId, tier);
    const png = await buildQrPng(info);
    const caption = [
      `${info.emoji} <b>${info.label}</b>  —  ₹${info.amount}`,
      ``,
      `Pay with any UPI app (GPay, PhonePe, Paytm, BHIM):`,
      `• UPI ID: <code>${PAYEE_UPI}</code>`,
      `• Payee name: <b>${PAYEE_NAME}</b>`,
      `• Amount: <b>₹${info.amount}</b>`,
      ``,
      `📲 Scan the QR above, or long-press the UPI ID to copy.`,
      ``,
      `<b>After paying, send your 12-digit UTR / transaction reference</b>`,
      `as a single message in this chat. The owner will verify and unlock`,
      `your VIP within minutes.`,
    ].join("\n");
    await ctx.replyWithPhoto(new InputFile(png, `vip-${tier}.png`), {
      caption,
      parse_mode: "HTML",
    });
  }

  function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  async function notifySubscribersOnSettlement(
    pick: StoredPick,
    outcome: "won" | "lost" | "void",
    summary: string,
  ): Promise<void> {
    const emoji = outcome === "won" ? "✅" : outcome === "lost" ? "❌" : "➖";
    const text = [
      `${emoji} <b>Pick settled</b>`,
      `${escapeHtml(pick.homeTeam)} vs ${escapeHtml(pick.awayTeam)}  —  <i>${escapeHtml(pick.league)}</i>`,
      `${escapeHtml(pick.market)}: ${escapeHtml(pick.pick)} @ ${pick.odds.toFixed(2)}`,
      `📊 ${escapeHtml(summary)}`,
    ].join("\n");

    const recipients = new Set<number>();
    for (const a of await listAdmins()) recipients.add(a);
    if (pick.bundle === "vip") {
      for (const s of await listActiveSubscribers()) recipients.add(s.userId);
    }

    await Promise.all(
      [...recipients].map(async (id) => {
        try {
          await bot.api.sendMessage(id, text, { parse_mode: "HTML" });
        } catch (err) {
          logger.warn({ err, userId: id }, "Failed to send settlement notice");
        }
      }),
    );
  }

  function statusEmoji(status: PickStatus): string {
    if (status === "won") return "✅";
    if (status === "lost") return "❌";
    if (status === "void") return "➖";
    return "⏳";
  }

  function formatSettledLine(p: StoredPick): string {
    return [
      `${statusEmoji(p.status)} <b>${escapeHtml(p.homeTeam)} vs ${escapeHtml(p.awayTeam)}</b>`,
      `   <i>${escapeHtml(p.league)}</i>  •  ${escapeHtml(p.market)}: ${escapeHtml(p.pick)} @ ${p.odds.toFixed(2)}`,
      p.resultSummary ? `   📊 ${escapeHtml(p.resultSummary)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  async function handleResults(ctx: Context) {
    await ctx.replyWithChatAction("typing");
    const settled = await listSettledPicks(15);
    if (settled.length === 0) {
      await ctx.reply(
        "No picks have settled yet. Once today's matches finish, results will appear here automatically.",
        { reply_markup: await keyboardFor(ctx.from?.id) },
      );
      return;
    }
    const body = settled.map(formatSettledLine).join("\n\n");
    await ctx.reply(
      [`📋 <b>Recent results</b>`, ``, body].join("\n"),
      {
        parse_mode: "HTML",
        reply_markup: await keyboardFor(ctx.from?.id),
      },
    );
  }

  async function handleStats(ctx: Context) {
    const overall = await pickStats();
    const free = await pickStats("free");
    const vip = await pickStats("vip");
    if (overall.total === 0) {
      await ctx.reply(
        "No settled picks yet — stats will populate after today's matches finish.",
        { reply_markup: await keyboardFor(ctx.from?.id) },
      );
      return;
    }
    const fmt = (s: typeof overall) =>
      `${s.won}W / ${s.lost}L${s.voided ? ` / ${s.voided}V` : ""}  •  win rate <b>${s.winRate}%</b>`;
    await ctx.reply(
      [
        `📈 <b>Win rate</b>`,
        ``,
        `🆓 Free picks:  ${fmt(free)}`,
        `💎 VIP picks:   ${fmt(vip)}`,
        `🌐 Combined:    ${fmt(overall)}`,
      ].join("\n"),
      {
        parse_mode: "HTML",
        reply_markup: await keyboardFor(ctx.from?.id),
      },
    );
  }

  async function handleSettleNow(ctx: Context) {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only the bot owner can force settlement.");
      return;
    }
    await ctx.replyWithChatAction("typing");
    const r = await runSettlementOnce(notifySubscribersOnSettlement);
    await ctx.reply(
      `✅ Checked ${r.checked} ripe picks. Settled ${r.settled.length} this run.`,
    );
  }

  bot.command("start", handleStart);
  bot.command("help", handleHelp);
  bot.command("today", handleToday);
  bot.command("vip", handleVip);
  bot.command("leagues", handleLeagues);
  bot.command("mysub", handleMySub);
  bot.command("results", handleResults);
  bot.command("stats", handleStats);
  bot.command("refresh", handleRefresh);
  bot.command("settle", handleSettleNow);

  bot.command("myid", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    await ctx.reply(
      [
        `🆔 Your Telegram user ID:`,
        `<code>${userId}</code>`,
        ``,
        `Send this to the bot owner so they can grant you VIP or admin access.`,
      ].join("\n"),
      { parse_mode: "HTML", reply_markup: await keyboardFor(userId) },
    );
  });

  bot.command("admins", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can list admins.");
      return;
    }
    const admins = await listAdmins();
    await ctx.reply(
      [
        `👑 <b>Bot admins (${admins.length})</b>`,
        ...admins.map((id) => `• <code>${id}</code>`),
      ].join("\n"),
      { parse_mode: "HTML" },
    );
  });

  bot.command("addadmin", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can add other admins.");
      return;
    }
    const parts = ctx.match?.toString().trim().split(/\s+/) ?? [];
    const target = Number(parts[0]);
    if (!Number.isFinite(target) || target <= 0) {
      await ctx.reply(
        "Usage: <code>/addadmin &lt;telegram_user_id&gt;</code>\n\nAsk your friend to open the bot and send /myid to get their numeric ID.",
        { parse_mode: "HTML" },
      );
      return;
    }
    const added = await addAdmin(target);
    if (!added) {
      await ctx.reply(`<code>${target}</code> is already an admin.`, {
        parse_mode: "HTML",
      });
      return;
    }
    await ctx.reply(`✅ Added <code>${target}</code> as a co-admin.`, {
      parse_mode: "HTML",
    });
    try {
      await bot.api.sendMessage(
        target,
        `👑 You've been promoted to <b>bot admin</b> on FootyOracle by another owner.\n\nTap /help to see admin commands.`,
        { parse_mode: "HTML" },
      );
    } catch (err) {
      logger.warn({ err, target }, "Failed to DM new admin");
    }
  });

  bot.command("removeadmin", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can remove other admins.");
      return;
    }
    const parts = ctx.match?.toString().trim().split(/\s+/) ?? [];
    const target = Number(parts[0]);
    if (!Number.isFinite(target) || target <= 0) {
      await ctx.reply("Usage: <code>/removeadmin &lt;telegram_user_id&gt;</code>", {
        parse_mode: "HTML",
      });
      return;
    }
    const removed = await removeAdmin(target);
    if (!removed) {
      await ctx.reply(
        `Could not remove <code>${target}</code> — they aren't an admin, or they're the last admin.`,
        { parse_mode: "HTML" },
      );
      return;
    }
    await ctx.reply(`✅ Removed <code>${target}</code> from admins.`, {
      parse_mode: "HTML",
    });
  });

  bot.command("grant", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only the bot owner can grant VIP access.");
      return;
    }
    const parts = ctx.match?.toString().trim().split(/\s+/) ?? [];
    const target = Number(parts[0]);
    if (!Number.isFinite(target) || target <= 0) {
      await ctx.reply(
        "Usage: <code>/grant &lt;telegram_user_id&gt; [weekly|monthly]</code>",
        { parse_mode: "HTML" },
      );
      return;
    }
    const tierInfo = tierFromString(parts[1]) ?? TIERS.monthly;
    const sub = await grantSubscription(
      target,
      tierInfo.tier,
      tierInfo.durationMs,
    );
    await ctx.reply(
      `✅ Granted <b>${tierInfo.label}</b> to <code>${target}</code>.\nExpires: <b>${formatExpiry(sub.expiresAt)}</b>`,
      { parse_mode: "HTML" },
    );
    try {
      await bot.api.sendMessage(
        target,
        `💎 <b>VIP unlocked</b>\nPlan: <b>${tierInfo.label}</b>\nExpires: <b>${formatExpiry(sub.expiresAt)}</b>\n\nTap 💎 VIP Slip to view today's premium picks.`,
        { parse_mode: "HTML" },
      );
    } catch (err) {
      logger.warn({ err, target }, "Failed to DM newly granted user");
    }
  });

  bot.command("revoke", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only the bot owner can revoke VIP access.");
      return;
    }
    const parts = ctx.match?.toString().trim().split(/\s+/) ?? [];
    const target = Number(parts[0]);
    if (!Number.isFinite(target) || target <= 0) {
      await ctx.reply("Usage: /revoke <telegram_user_id>");
      return;
    }
    await revokeSubscription(target);
    await ctx.reply(`✅ Revoked VIP from <code>${target}</code>.`, {
      parse_mode: "HTML",
    });
  });

  bot.command("members", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only the bot owner can list VIP members.");
      return;
    }
    const subs = await listActiveSubscribers();
    if (subs.length === 0) {
      await ctx.reply("No active VIP subscribers.");
      return;
    }
    await ctx.reply(
      [
        `💎 <b>Active VIP subscribers (${subs.length})</b>`,
        ...subs.map(
          (s) =>
            `• <code>${s.userId}</code>  —  ${TIERS[s.tier].label}  —  expires ${formatExpiry(s.expiresAt)}`,
        ),
      ].join("\n"),
      { parse_mode: "HTML" },
    );
  });

  bot.command("pending", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only the bot owner can view pending payments.");
      return;
    }
    const pending = await listPendingUtrs();
    if (pending.length === 0) {
      await ctx.reply("No pending payment requests.");
      return;
    }
    for (const p of pending) {
      const who = p.username ? `@${p.username}` : p.firstName ?? "user";
      await ctx.reply(
        [
          `🧾 Pending payment`,
          `User: ${who} (<code>${p.userId}</code>)`,
          `Plan: <b>${TIERS[p.tier].label}</b>  —  ₹${TIERS[p.tier].amount}`,
          `UTR: <code>${p.utr}</code>`,
        ].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: new InlineKeyboard()
            .text("✅ Approve", `ap:${p.id}`)
            .text("❌ Reject", `rj:${p.id}`),
        },
      );
    }
  });

  // Inline button: tier selection
  bot.callbackQuery(/^sub:(weekly|monthly)$/, async (ctx) => {
    const tier = ctx.match[1] as SubscriptionTier;
    await ctx.answerCallbackQuery();
    await sendQrForTier(ctx, tier);
  });

  // Inline button: admin approve
  bot.callbackQuery(/^ap:(.+)$/, async (ctx) => {
    const adminId = ctx.from?.id;
    if (!adminId || !(await isAdmin(adminId))) {
      await ctx.answerCallbackQuery({
        text: "Only admins can approve.",
        show_alert: true,
      });
      return;
    }
    const id = ctx.match[1];
    const pending = await getPendingUtr(id);
    if (!pending) {
      await ctx.answerCallbackQuery({
        text: "Already handled.",
        show_alert: false,
      });
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {
        // ignore
      }
      return;
    }
    const tierInfo = TIERS[pending.tier];
    const sub = await grantSubscription(
      pending.userId,
      pending.tier,
      tierInfo.durationMs,
      pending.utr,
    );
    await removePendingUtr(id);
    await ctx.answerCallbackQuery({ text: "Approved." });
    try {
      await ctx.editMessageText(
        [
          `✅ <b>Approved</b>`,
          `User: <code>${pending.userId}</code>`,
          `Plan: <b>${tierInfo.label}</b>`,
          `Expires: <b>${formatExpiry(sub.expiresAt)}</b>`,
        ].join("\n"),
        { parse_mode: "HTML" },
      );
    } catch {
      // ignore edit failures
    }
    try {
      await bot.api.sendMessage(
        pending.userId,
        `💎 <b>VIP unlocked</b>\nPlan: <b>${tierInfo.label}</b>\nExpires: <b>${formatExpiry(sub.expiresAt)}</b>\n\nTap 💎 VIP Slip to view today's premium picks.`,
        { parse_mode: "HTML" },
      );
    } catch (err) {
      logger.warn({ err, userId: pending.userId }, "Failed to DM approved user");
    }
  });

  // Inline button: admin reject
  bot.callbackQuery(/^rj:(.+)$/, async (ctx) => {
    const adminId = ctx.from?.id;
    if (!adminId || !(await isAdmin(adminId))) {
      await ctx.answerCallbackQuery({
        text: "Only admins can reject.",
        show_alert: true,
      });
      return;
    }
    const id = ctx.match[1];
    const pending = await getPendingUtr(id);
    if (!pending) {
      await ctx.answerCallbackQuery({
        text: "Already handled.",
        show_alert: false,
      });
      return;
    }
    await removePendingUtr(id);
    await ctx.answerCallbackQuery({ text: "Rejected." });
    try {
      await ctx.editMessageText(
        `❌ <b>Rejected</b>\nUser: <code>${pending.userId}</code>\nUTR: <code>${pending.utr}</code>`,
        { parse_mode: "HTML" },
      );
    } catch {
      // ignore
    }
    try {
      await bot.api.sendMessage(
        pending.userId,
        `❌ Your payment could not be verified. Please contact the bot owner if you believe this is an error.`,
      );
    } catch (err) {
      logger.warn({ err, userId: pending.userId }, "Failed to DM rejected user");
    }
  });

  // Handle UTR submission from users
  bot.on("message:text", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const text = ctx.message.text.trim();

    // Ignore if it starts with a command or button text
    if (text.startsWith("/")) return;
    if (
      [BTN_TODAY, BTN_VIP, BTN_LEAGUES, BTN_REFRESH, BTN_HELP, BTN_CHANNEL].includes(text)
    ) {
      if (text === BTN_TODAY) return handleToday(ctx);
      if (text === BTN_VIP) return handleVip(ctx);
      if (text === BTN_LEAGUES) return handleLeagues(ctx);
      if (text === BTN_REFRESH) return handleRefresh(ctx);
      if (text === BTN_HELP) return handleHelp(ctx);
      if (text === BTN_CHANNEL) return handleChannel(ctx);
      return;
    }

    if (!isLikelyUtr(text)) return;

    const tier = await consumePendingTier(userId);
    if (!tier) {
      await ctx.reply(
        "To subscribe, tap 💎 VIP Slip and choose a plan first, then send your UTR.",
        { reply_markup: await keyboardFor(userId) },
      );
      return;
    }

    const entry = await addPendingUtr({
      userId,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
      tier,
      utr: text,
    });

    await ctx.reply(
      [
        `✅ Thanks! Your UTR <code>${text}</code> has been submitted.`,
        `The owner will verify and unlock <b>${TIERS[tier].label}</b> for you shortly.`,
      ].join("\n"),
      { parse_mode: "HTML", reply_markup: await keyboardFor(userId) },
    );

    const who = ctx.from.username
      ? `@${ctx.from.username}`
      : ctx.from.first_name ?? "Someone";
    await notifyAdmins(
      [
        `🧾 <b>New payment request</b>`,
        `User: ${who} (<code>${userId}</code>)`,
        `Plan: <b>${TIERS[tier].label}</b>  —  ₹${TIERS[tier].amount}`,
        `UTR: <code>${text}</code>`,
      ].join("\n"),
      {
        reply_markup: new InlineKeyboard()
          .text("✅ Approve", `ap:${entry.id}`)
          .text("❌ Reject", `rj:${entry.id}`),
      },
    );
  });

  // ── Channel management ────────────────────────────────────────────────────

  function channelKeyboard(hasChannel: boolean): InlineKeyboard {
    const kb = new InlineKeyboard();
    if (hasChannel) {
      kb.text("📢 Broadcast now", "ch:broadcast")
        .text("❌ Remove channel", "ch:remove");
    } else {
      kb.text("➕ How to set channel", "ch:howto");
    }
    return kb;
  }

  async function handleChannel(ctx: Context) {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can manage the broadcast channel.");
      return;
    }
    const channel = await getBroadcastChannel();
    if (channel) {
      await ctx.reply(
        [
          `📢 <b>Broadcast Channel</b>`,
          ``,
          `Linked: <code>${channel}</code>`,
          ``,
          `Tap <b>Broadcast now</b> to push today's free pick,`,
          `or use <code>/setchannel @newchannel</code> to change it.`,
        ].join("\n"),
        { parse_mode: "HTML", reply_markup: channelKeyboard(true) },
      );
    } else {
      await ctx.reply(
        [
          `📢 <b>Broadcast Channel</b>`,
          ``,
          `No channel linked yet.`,
          ``,
          `To link your channel:`,
          `1. Add <b>@Edgeprediction_bot</b> as admin of your channel`,
          `2. Send: <code>/setchannel @yourchannelname</code>`,
          `   or:   <code>/setchannel -100xxxxxxxxxx</code>`,
        ].join("\n"),
        { parse_mode: "HTML", reply_markup: channelKeyboard(false) },
      );
    }
  }

  bot.command("mychannel", handleChannel);

  bot.callbackQuery("ch:howto", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply(
      [
        `📡 <b>How to link your Telegram channel:</b>`,
        ``,
        `<b>Step 1:</b> Open your channel → Edit → Administrators`,
        `<b>Step 2:</b> Add <code>@Edgeprediction_bot</code> as an admin`,
        `<b>Step 3:</b> Come back here and send:`,
        `<code>/setchannel @yourchannelname</code>`,
        ``,
        `Example: <code>/setchannel @myfootballtips</code>`,
        `Or using channel ID: <code>/setchannel -1001234567890</code>`,
      ].join("\n"),
      { parse_mode: "HTML" },
    );
  });

  bot.callbackQuery("ch:broadcast", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.answerCallbackQuery({ text: "Admins only.", show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: "Broadcasting…" });
    const channel = await getBroadcastChannel();
    if (!channel) {
      await ctx.reply("No channel linked. Use /setchannel first.");
      return;
    }
    try {
      const slate = await getOrGenerateSlate();
      await bot.api.sendMessage(channel, formatFreeSlate(slate), {
        parse_mode: "HTML",
        protect_content: true,
      });
      await ctx.reply(`✅ Free pick sent to <code>${channel}</code>.`, {
        parse_mode: "HTML",
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.reply(
        `❌ Failed: <code>${msg}</code>\n\nMake sure the bot is an admin of the channel.`,
        { parse_mode: "HTML" },
      );
    }
  });

  bot.callbackQuery("ch:remove", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.answerCallbackQuery({ text: "Admins only.", show_alert: true });
      return;
    }
    await removeBroadcastChannel();
    await ctx.answerCallbackQuery({ text: "Channel removed." });
    await ctx.reply("✅ Broadcast channel removed.");
  });

  // ── Channel broadcast commands ─────────────────────────────────────────────

  bot.command("setchannel", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can link a broadcast channel.");
      return;
    }
    const raw = ctx.match?.toString().trim() ?? "";
    if (!raw) {
      await ctx.reply(
        "Usage: <code>/setchannel @yourchannel</code> or <code>/setchannel -100xxxxxxxxxx</code>",
        { parse_mode: "HTML" },
      );
      return;
    }
    await setBroadcastChannel(raw);
    await ctx.reply(
      `✅ Broadcast channel set to <code>${raw}</code>.\n\nUse /broadcast to push today's free pick there.`,
      { parse_mode: "HTML" },
    );
  });

  bot.command("removechannel", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can remove the broadcast channel.");
      return;
    }
    await removeBroadcastChannel();
    await ctx.reply("✅ Broadcast channel removed.");
  });

  bot.command("broadcast", async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId || !(await isAdmin(userId))) {
      await ctx.reply("Only admins can broadcast picks.");
      return;
    }
    const channel = await getBroadcastChannel();
    if (!channel) {
      await ctx.reply(
        "No channel set. Use /setchannel first.",
        { parse_mode: "HTML" },
      );
      return;
    }
    await ctx.replyWithChatAction("typing");
    try {
      const slate = await getOrGenerateSlate();
      await bot.api.sendMessage(channel, formatFreeSlate(slate), {
        parse_mode: "HTML",
        protect_content: true,
      });
      await ctx.reply(`✅ Free pick broadcast to <code>${channel}</code>.`, {
        parse_mode: "HTML",
      });
    } catch (err: unknown) {
      logger.error({ err }, "Broadcast failed");
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.reply(
        `❌ Broadcast failed: <code>${msg}</code>\n\nMake sure:\n• The bot is an admin of the channel\n• The channel username/ID is correct`,
        { parse_mode: "HTML" },
      );
    }
  });

  // Register command list so they appear in Telegram's slash-menu
  await bot.api.setMyCommands([
    { command: "today",         description: "📅 Today's free pick" },
    { command: "vip",           description: "💎 VIP accumulator slip" },
    { command: "mysub",         description: "🔑 Your subscription status" },
    { command: "results",       description: "📋 Recent settled picks" },
    { command: "stats",         description: "📈 Overall win rate" },
    { command: "leagues",       description: "🏆 Leagues I cover" },
    { command: "myid",          description: "🆔 Your Telegram user ID" },
    { command: "help",          description: "❓ All commands" },
    { command: "refresh",       description: "🔄 (Admin) Regenerate today's slate" },
    { command: "broadcast",     description: "📢 (Admin) Broadcast free pick to channel" },
    { command: "setchannel",    description: "📡 (Admin) Link broadcast channel" },
    { command: "removechannel", description: "🗑️ (Admin) Unlink channel" },
    { command: "grant",         description: "✅ (Admin) Grant VIP to a user" },
    { command: "revoke",        description: "❌ (Admin) Revoke VIP from a user" },
    { command: "pending",       description: "🧾 (Admin) Pending payment requests" },
    { command: "members",       description: "👥 (Admin) Active VIP members" },
    { command: "settle",        description: "⚙️ (Admin) Force-settle picks now" },
    { command: "admins",        description: "👑 (Admin) List bot admins" },
    { command: "addadmin",      description: "➕ (Admin) Add a co-admin" },
    { command: "removeadmin",   description: "➖ (Admin) Remove a co-admin" },
  ]);

  startSettlementWorker(15 * 60 * 1000, notifySubscribersOnSettlement);

  const isProduction = process.env.NODE_ENV === "production";

  if (isProduction) {
    // Production: use webhook mode so the bot works with autoscale deployment.
    // Telegram pushes each update to our HTTPS endpoint instead of us polling.
    const domain =
      process.env.REPLIT_DOMAINS?.split(",")[0]?.trim() ??
      process.env.REPLIT_DEV_DOMAIN;

    if (!domain) {
      logger.error(
        "No domain found in REPLIT_DOMAINS — webhook cannot be registered. Bot falling back to polling.",
      );
      bot.start({
        onStart: (info) => logger.info({ username: info.username }, "Bot started (polling fallback)"),
      });
    } else {
      const webhookUrl = `https://${domain}/api/bot/webhook`;
      try {
        await bot.api.setWebhook(webhookUrl, { drop_pending_updates: true });
        logger.info({ webhookUrl }, "Telegram webhook registered");
      } catch (err) {
        logger.error({ err }, "Failed to register Telegram webhook");
      }

      const handler = webhookCallback(bot, "express");
      mountBotWebhook(handler);
      logger.info({ username: (await bot.api.getMe()).username }, "Bot started");
    }
  } else {
    // Development: use long polling — no public URL required.
    bot.start({
      onStart: (info) => {
        logger.info({ username: info.username }, "Bot started");
      },
    });
  }

  return bot;
}
