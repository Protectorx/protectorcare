// Franchise & group reporting helpers (pure, unit-tested in src/test/group-reporting.test.tsx).

export type GroupRow = { id: string; name: string; owner_tenant_id: string };
export type MembershipRow = { group_id: string; tenant_id: string; status: "invited" | "active" | "declined" | "removed" };

/**
 * The group this organisation reports on: the one it owns, otherwise the one it has joined (active
 * membership). Groups it was merely invited to, declined or left are visible through RLS but have no
 * rollup for it, so they are never picked here.
 */
export function pickReportingGroup(groups: GroupRow[], memberships: MembershipRow[], tenantId: string): GroupRow | null {
  const owned = groups.find((g) => g.owner_tenant_id === tenantId);
  if (owned) return owned;
  const joined = memberships.find((m) => m.tenant_id === tenantId && m.status === "active");
  return (joined && groups.find((g) => g.id === joined.group_id)) || null;
}
