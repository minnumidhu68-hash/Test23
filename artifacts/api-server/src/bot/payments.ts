import QRCode from "qrcode";

export type SubscriptionTier = "weekly" | "monthly";

export const PAYEE_UPI = "shaheemk@ptyes";
export const PAYEE_NAME = "Tactical Edge";

export interface TierInfo {
  tier: SubscriptionTier;
  label: string;
  amount: number;
  durationMs: number;
  emoji: string;
}

export const TIERS: Record<SubscriptionTier, TierInfo> = {
  weekly: {
    tier: "weekly",
    label: "Weekly VIP",
    amount: 199,
    durationMs: 7 * 24 * 60 * 60 * 1000,
    emoji: "📅",
  },
  monthly: {
    tier: "monthly",
    label: "Monthly VIP",
    amount: 599,
    durationMs: 30 * 24 * 60 * 60 * 1000,
    emoji: "🗓️",
  },
};

export function tierFromString(value: string | undefined): TierInfo | null {
  if (!value) return null;
  const key = value.toLowerCase().trim();
  if (key === "weekly" || key === "w") return TIERS.weekly;
  if (key === "monthly" || key === "m") return TIERS.monthly;
  return null;
}

export function buildUpiUri(tier: TierInfo, note: string): string {
  const params = new URLSearchParams({
    pa: PAYEE_UPI,
    pn: PAYEE_NAME,
    am: tier.amount.toFixed(2),
    cu: "INR",
    tn: note,
  });
  return `upi://pay?${params.toString()}`;
}

export async function buildQrPng(tier: TierInfo): Promise<Buffer> {
  const note = `FootyOracle ${tier.label}`;
  const uri = buildUpiUri(tier, note);
  return QRCode.toBuffer(uri, {
    type: "png",
    width: 600,
    margin: 2,
    errorCorrectionLevel: "M",
    color: { dark: "#000000", light: "#FFFFFF" },
  });
}

export function isLikelyUtr(text: string): boolean {
  const cleaned = text.replace(/\s+/g, "");
  return /^[A-Za-z0-9]{10,22}$/.test(cleaned) && /\d/.test(cleaned);
}

export function formatExpiry(expiresAt: number): string {
  return new Date(expiresAt).toLocaleString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
}
