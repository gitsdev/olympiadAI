import { describe, expect, it } from "vitest";
import { chooseOpportunity, chooseReuseCluster, reuseReason, REUSE_COOLDOWN_DAYS } from "@/lib/seo-agent/cron/topic-picker";

const opp = (id: string, priority: string, risk = "LOW", createdAt = "2026-11-01T00:00:00Z") => ({ id, priority, risk, createdAt });

describe("chooseOpportunity (what the autopilot writes next)", () => {
  it("takes high priority before medium, and medium before low", () => {
    expect(chooseOpportunity([opp("low", "LOW"), opp("med", "MEDIUM"), opp("high", "HIGH")], null)).toBe("high");
    expect(chooseOpportunity([opp("low", "LOW"), opp("med", "MEDIUM")], null)).toBe("med");
  });

  it("accepts medium overlap (the publisher still blocks real duplicates) but never high", () => {
    expect(chooseOpportunity([opp("m", "HIGH", "MEDIUM")], null)).toBe("m");
    expect(chooseOpportunity([opp("h", "HIGH", "HIGH")], null)).toBeNull();
  });

  it("prefers less overlap, then the oldest, within the same priority", () => {
    expect(chooseOpportunity([opp("medium-risk", "HIGH", "MEDIUM", "2026-10-01T00:00:00Z"), opp("low-risk", "HIGH", "LOW", "2026-11-01T00:00:00Z")], null)).toBe("low-risk");
    expect(chooseOpportunity([opp("new", "HIGH", "LOW", "2026-11-02T00:00:00Z"), opp("old", "HIGH", "LOW", "2026-11-01T00:00:00Z")], null)).toBe("old");
  });

  it("analyses waiting high-priority keywords before writing up a medium one", () => {
    expect(chooseOpportunity([opp("med", "MEDIUM")], "HIGH")).toBeNull();
    expect(chooseOpportunity([opp("med", "MEDIUM")], "MEDIUM")).toBe("med");
    expect(chooseOpportunity([opp("high", "HIGH")], "HIGH")).toBe("high");
  });
});

describe("chooseReuseCluster (reusing earlier keywords when nothing new is left)", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

  it("skips clusters written about recently, then takes high priority, then the least recently used", () => {
    const pick = chooseReuseCluster([
      { id: "recent-high", name: "a", priority: "HIGH", lastPlannedAt: daysAgo(2) },
      { id: "old-medium", name: "b", priority: "MEDIUM", lastPlannedAt: daysAgo(40) },
      { id: "old-high", name: "c", priority: "HIGH", lastPlannedAt: daysAgo(30) },
      { id: "older-high", name: "d", priority: "HIGH", lastPlannedAt: daysAgo(60) },
    ], now);
    expect(pick?.id).toBe("older-high");
  });

  it("prefers a never-written cluster, and still returns something when everything is recent", () => {
    expect(chooseReuseCluster([{ id: "used", name: "a", priority: "HIGH", lastPlannedAt: daysAgo(30) }, { id: "never", name: "b", priority: "HIGH", lastPlannedAt: null }], now)?.id).toBe("never");
    expect(chooseReuseCluster([{ id: "only", name: "a", priority: "LOW", lastPlannedAt: daysAgo(1) }], now)?.id).toBe("only");
    expect(chooseReuseCluster([], now)).toBeNull();
    expect(REUSE_COOLDOWN_DAYS).toBe(14);
  });

  it("briefs the planner to take a new angle and avoid the existing titles", () => {
    const r = reuseReason("IMO Mock Tests", ["IMO Olympiad: What It Is", "IMO Olympiad: What It Is", " "], ["how many questions in imo", "is imo hard"]);
    expect(r).toMatch(/NEW article/);
    expect(r.match(/IMO Olympiad: What It Is/g)).toHaveLength(1);
    expect(r).toContain("how many questions in imo");
    expect(r).toMatch(/title must be clearly different/);
  });
});
