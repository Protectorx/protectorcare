// Subcontractor (care provider) in a PRTCAS space: /provider-portal/*.
import { authFile, checkPage, landing, sweepNav, test, expect } from "../support/fixtures";

test.describe("subcontractor — routing and navigation", () => {
  test.use({ storageState: authFile("subOwner") });
  test("an approved subcontractor owner lands on the provider portal", async () => {
    // BUG candidate: invite-entity-member grants 'partner', and Login checks partner before provider.
    expect(landing("subOwner"), "approved subcontractor owner should land on /provider-portal").toMatch(/^\/provider-portal/);
  });
  test("provider portal home renders", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/provider-portal", "subcontractor-home", { expectText: /PRTCAS space/i });
  });
  test("every space destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(20 * 60_000);
    await sweepNav(page, watch, info, "subcontractor", "/provider-portal/clients", { exclude: /^\/(worker|install)$/ });
  });
});
