import { promises as fs } from "node:fs";
import path from "node:path";
import type { DailySlate } from "./predictions";
import type { SubscriptionTier } from "./payments";

const DATA_DIR = path.resolve(process.cwd(), ".bot-data");
const SLATE_FILE = path.join(DATA_DIR, "slate.json");
const VIP_FILE = path.join(DATA_DIR, "vip.json");

async function ensureDir(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

export async function getCachedSlate(): Promise<DailySlate | null> {
  try {
    const raw = await fs.readFile(SLATE_FILE, "utf-8");
    return JSON.parse(raw) as DailySlate;
  } catch {
    return null;
  }
}

export async function saveSlate(slate: DailySlate): Promise<void> {
  await ensureDir();
  await fs.writeFile(SLATE_FILE, JSON.stringify(slate, null, 2), "utf-8");
}

export interface Subscription {
  tier: SubscriptionTier;
  activatedAt: number;
  expiresAt: number;
  utr?: string;
}

export interface PendingUtr {
  id: string;
  userId: number;
  username?: string;
  firstName?: string;
  tier: SubscriptionTier;
  utr: string;
  submittedAt: number;
}

interface VipState {
  admins: number[];
  subscriptions: Record<string, Subscription>;
  pendingTier: Record<string, SubscriptionTier>;
  pendingUtrs: PendingUtr[];
  broadcastChannel?: string;
  // legacy
  members?: number[];
}

async function loadVip(): Promise<VipState> {
  try {
    const raw = await fs.readFile(VIP_FILE, "utf-8");
    const parsed = JSON.parse(raw) as Partial<VipState>;
    return {
      admins: parsed.admins ?? [],
      subscriptions: parsed.subscriptions ?? {},
      pendingTier: parsed.pendingTier ?? {},
      pendingUtrs: parsed.pendingUtrs ?? [],
      broadcastChannel: parsed.broadcastChannel,
      members: parsed.members,
    };
  } catch {
    return {
      admins: [],
      subscriptions: {},
      pendingTier: {},
      pendingUtrs: [],
    };
  }
}

async function saveVip(state: VipState): Promise<void> {
  await ensureDir();
  await fs.writeFile(VIP_FILE, JSON.stringify(state, null, 2), "utf-8");
}

// Permanent admins — these user IDs are ALWAYS admins.
// They cannot be removed, and isAdmin/isVipMember always return true for them.
// They are also auto-injected into the saved admin list every time it loads.
export const PERMANENT_ADMINS: readonly number[] = [
  6523232580, // owner
  8004355984, // co-owner
];

function ensurePermanentAdmins(state: VipState): void {
  for (const id of PERMANENT_ADMINS) {
    if (!state.admins.includes(id)) {
      state.admins.push(id);
    }
  }
}

export async function isAdmin(userId: number): Promise<boolean> {
  if (PERMANENT_ADMINS.includes(userId)) return true;
  const state = await loadVip();
  if (state.admins.length === 0) {
    return true;
  }
  return state.admins.includes(userId);
}

export async function listAdmins(): Promise<number[]> {
  const state = await loadVip();
  ensurePermanentAdmins(state);
  return [...state.admins];
}

export async function claimAdmin(userId: number): Promise<boolean> {
  const state = await loadVip();
  ensurePermanentAdmins(state);
  if (!state.admins.includes(userId)) {
    state.admins.push(userId);
  }
  await saveVip(state);
  return true;
}

export async function addAdmin(userId: number): Promise<boolean> {
  const state = await loadVip();
  ensurePermanentAdmins(state);
  if (state.admins.includes(userId)) return false;
  state.admins.push(userId);
  await saveVip(state);
  return true;
}

export async function removeAdmin(userId: number): Promise<boolean> {
  // Permanent admins can never be removed.
  if (PERMANENT_ADMINS.includes(userId)) return false;
  const state = await loadVip();
  if (!state.admins.includes(userId)) return false;
  if (state.admins.length === 1) return false;
  state.admins = state.admins.filter((id) => id !== userId);
  ensurePermanentAdmins(state);
  await saveVip(state);
  return true;
}

export async function getSubscription(
  userId: number,
): Promise<Subscription | null> {
  const state = await loadVip();
  const sub = state.subscriptions[String(userId)];
  if (!sub) return null;
  if (sub.expiresAt <= Date.now()) return null;
  return sub;
}

export async function isVipMember(userId: number): Promise<boolean> {
  if (PERMANENT_ADMINS.includes(userId)) return true;
  const state = await loadVip();
  if (state.admins.includes(userId)) return true;
  const sub = state.subscriptions[String(userId)];
  if (!sub) return false;
  return sub.expiresAt > Date.now();
}

export async function setPendingTier(
  userId: number,
  tier: SubscriptionTier,
): Promise<void> {
  const state = await loadVip();
  state.pendingTier[String(userId)] = tier;
  await saveVip(state);
}

export async function consumePendingTier(
  userId: number,
): Promise<SubscriptionTier | null> {
  const state = await loadVip();
  const tier = state.pendingTier[String(userId)] ?? null;
  if (tier) {
    delete state.pendingTier[String(userId)];
    await saveVip(state);
  }
  return tier;
}

export async function addPendingUtr(
  payload: Omit<PendingUtr, "id" | "submittedAt">,
): Promise<PendingUtr> {
  const state = await loadVip();
  const entry: PendingUtr = {
    ...payload,
    id: `${payload.userId}_${Date.now().toString(36)}`,
    submittedAt: Date.now(),
  };
  state.pendingUtrs.push(entry);
  await saveVip(state);
  return entry;
}

export async function getPendingUtr(id: string): Promise<PendingUtr | null> {
  const state = await loadVip();
  return state.pendingUtrs.find((p) => p.id === id) ?? null;
}

export async function removePendingUtr(id: string): Promise<void> {
  const state = await loadVip();
  state.pendingUtrs = state.pendingUtrs.filter((p) => p.id !== id);
  await saveVip(state);
}

export async function listPendingUtrs(): Promise<PendingUtr[]> {
  const state = await loadVip();
  return [...state.pendingUtrs];
}

export async function grantSubscription(
  userId: number,
  tier: SubscriptionTier,
  durationMs: number,
  utr?: string,
): Promise<Subscription> {
  const state = await loadVip();
  const existing = state.subscriptions[String(userId)];
  const now = Date.now();
  const baseFrom =
    existing && existing.expiresAt > now ? existing.expiresAt : now;
  const sub: Subscription = {
    tier,
    activatedAt: now,
    expiresAt: baseFrom + durationMs,
    utr,
  };
  state.subscriptions[String(userId)] = sub;
  await saveVip(state);
  return sub;
}

export async function revokeSubscription(userId: number): Promise<void> {
  const state = await loadVip();
  delete state.subscriptions[String(userId)];
  await saveVip(state);
}

export interface ActiveSubscriber {
  userId: number;
  tier: SubscriptionTier;
  expiresAt: number;
}

export async function listActiveSubscribers(): Promise<ActiveSubscriber[]> {
  const state = await loadVip();
  const now = Date.now();
  const out: ActiveSubscriber[] = [];
  for (const [id, sub] of Object.entries(state.subscriptions)) {
    if (sub.expiresAt > now) {
      out.push({ userId: Number(id), tier: sub.tier, expiresAt: sub.expiresAt });
    }
  }
  return out.sort((a, b) => a.expiresAt - b.expiresAt);
}

// Permanent default broadcast channel — the bot will always fall back to this
// if nothing else has been set, and `removeBroadcastChannel` will reset to it
// rather than wiping it. This ensures /broadcast always has a destination.
export const PERMANENT_BROADCAST_CHANNEL = "-1003577219847";

export async function getBroadcastChannel(): Promise<string | null> {
  const state = await loadVip();
  return state.broadcastChannel ?? PERMANENT_BROADCAST_CHANNEL;
}

export async function setBroadcastChannel(channelId: string): Promise<void> {
  const state = await loadVip();
  state.broadcastChannel = channelId;
  await saveVip(state);
}

export async function removeBroadcastChannel(): Promise<void> {
  // Never actually remove — reset to the permanent default instead.
  const state = await loadVip();
  state.broadcastChannel = PERMANENT_BROADCAST_CHANNEL;
  await saveVip(state);
}
