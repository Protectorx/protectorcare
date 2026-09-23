// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { ScrollToTop, resetScroll } from "@/components/ScrollToTop";

// QA finding: switching modules kept the previous page's scroll position. ScrollToTop must reset
// the window (the real scroll container under AppLayout's min-h-screen column) and any
// data-scroll-reset container on a PATHNAME change — but not on search-param-only changes.

let navigateFn: ((to: string) => void) | null = null;
function Grab() {
  const navigate = useNavigate();
  useEffect(() => {
    navigateFn = navigate;
  }, [navigate]);
  return null;
}

function mount(initial = "/dashboard") {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <ScrollToTop />
      <Grab />
      <Routes>
        <Route path="*" element={<div />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("ScrollToTop", () => {
  let scrollTo: ReturnType<typeof vi.fn>;
  let main: HTMLElement;

  beforeEach(() => {
    scrollTo = vi.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    document.body.innerHTML = "";
    main = document.createElement("main");
    main.setAttribute("data-scroll-reset", "");
    document.body.appendChild(main);
  });

  it("resetScroll scrolls the window and every data-scroll-reset container to the top", () => {
    main.scrollTop = 120;
    resetScroll();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: "instant" });
    expect(main.scrollTop).toBe(0);
  });

  it("resets when the pathname changes (module switch)", () => {
    mount("/dashboard");
    scrollTo.mockClear();
    act(() => navigateFn?.("/client-management"));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("does NOT reset on a search-param-only change (tab switch / filter)", () => {
    mount("/client-management");
    scrollTo.mockClear();
    act(() => navigateFn?.("/client-management?tab=clients"));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("does NOT reset on the initial (POP) render — the browser owns that restoration", () => {
    mount("/dashboard");
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("leaves anchor navigations alone so the hash target wins", () => {
    mount("/dashboard");
    scrollTo.mockClear();
    act(() => navigateFn?.("/settings#billing"));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
