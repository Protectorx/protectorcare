// Back-office phone menu (E2E #21): after tapping a sidebar item the page changed underneath but the
// drawer stayed open over it. Every AppLayout route shares one layout instance, so nothing remounted
// to close it. useCloseMobileSidebarOnNavigate closes the drawer on a route change and on a tap on a
// link inside it (so tapping the page you are on also closes it), on phones only. The desktop
// expanded / icon-rail state is never touched.
import { describe, expect, it, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MemoryRouter, Link, useNavigate } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { useCloseMobileSidebarOnNavigate } from "@/hooks/use-close-mobile-sidebar";

function Harness() {
  const onLinkTap = useCloseMobileSidebarOnNavigate();
  const { openMobile, setOpenMobile, state } = useSidebar();
  const navigate = useNavigate();
  return (
    <div>
      <p data-testid="drawer">{openMobile ? "open" : "closed"}</p>
      <p data-testid="desktop">{state}</p>
      <button onClick={() => setOpenMobile(true)}>open drawer</button>
      <button onClick={() => navigate("/admin/reportable-incidents")}>navigate in code</button>
      <nav onClickCapture={onLinkTap}>
        <Link to="/dashboard">Dashboard (this page)</Link>
        <Link to="/finance">Accounting</Link>
        <button type="button">Org menu toggle</button>
      </nav>
    </div>
  );
}

const realWidth = window.innerWidth;
function mount(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <SidebarProvider defaultOpen>
        <Harness />
      </SidebarProvider>
    </MemoryRouter>,
  );
}
const drawer = () => screen.getByTestId("drawer").textContent;

describe("phone sidebar drawer closes on navigation", () => {
  afterEach(() => Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: realWidth }));

  it("closes when a link in the drawer is tapped and the route changes", () => {
    mount(412);
    fireEvent.click(screen.getByText("open drawer"));
    expect(drawer()).toBe("open");
    fireEvent.click(screen.getByText("Accounting"));
    expect(drawer()).toBe("closed");
  });

  it("closes on a route change made in code (e.g. the workspace switch)", () => {
    mount(412);
    fireEvent.click(screen.getByText("open drawer"));
    act(() => { fireEvent.click(screen.getByText("navigate in code")); });
    expect(drawer()).toBe("closed");
  });

  it("closes when the link for the page you are already on is tapped", () => {
    mount(412);
    fireEvent.click(screen.getByText("open drawer"));
    fireEvent.click(screen.getByText("Dashboard (this page)"));
    expect(drawer()).toBe("closed");
  });

  it("stays open for taps that are not links (group toggles, the org menu)", () => {
    mount(412);
    fireEvent.click(screen.getByText("open drawer"));
    fireEvent.click(screen.getByText("Org menu toggle"));
    expect(drawer()).toBe("open");
  });

  it("stays open for a modified click that opens the link elsewhere", () => {
    mount(412);
    fireEvent.click(screen.getByText("open drawer"));
    // The router leaves a ctrl-click to the browser (new tab); jsdom can't navigate, so stop it here.
    const noBrowserNav = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("click", noBrowserNav);
    try {
      fireEvent.click(screen.getByText("Accounting"), { ctrlKey: true });
    } finally {
      document.removeEventListener("click", noBrowserNav);
    }
    expect(drawer()).toBe("open");
  });

  it("desktop: navigation never changes the expanded / icon-rail sidebar", () => {
    mount(1280);
    expect(screen.getByTestId("desktop").textContent).toBe("expanded");
    fireEvent.click(screen.getByText("Accounting"));
    act(() => { fireEvent.click(screen.getByText("navigate in code")); });
    expect(screen.getByTestId("desktop").textContent).toBe("expanded");
  });
});

describe("AppSidebar wiring", () => {
  it("puts the drawer-close handler on the link areas (content and footer)", () => {
    const src = readFileSync(resolve(__dirname, "../components/AppSidebar.tsx"), "utf8");
    expect(src).toContain("const closeDrawerOnLinkTap = useCloseMobileSidebarOnNavigate();");
    expect(src).toMatch(/<SidebarContent className="gap-0 py-2" onClickCapture=\{closeDrawerOnLinkTap\}>/);
    expect(src).toMatch(/<SidebarFooter [^>]*onClickCapture=\{closeDrawerOnLinkTap\}>/);
  });
});
