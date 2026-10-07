// A ?tab= link to the page that is already open must switch the tab (help assistant "Take me there").
import { describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { useUrlTab } from "@/hooks/use-url-tab";

function Page() {
  const [tab, setTab] = useState("compliance");
  useUrlTab(setTab);
  return (
    <div>
      <p data-testid="tab">{tab}</p>
      <button type="button" onClick={() => setTab("clients")}>in-page Clients</button>
      <Link to="/cm?tab=pricing">to pricing</Link>
    </div>
  );
}

const renderAt = (url: string) =>
  render(<MemoryRouter initialEntries={[url]}><Routes><Route path="/cm" element={<Page />} /></Routes></MemoryRouter>);

describe("useUrlTab", () => {
  it("seeds from the URL", () => {
    renderAt("/cm?tab=shifts");
    expect(screen.getByTestId("tab").textContent).toBe("shifts");
  });
  it("keeps the page's own tab when there is no ?tab=", () => {
    renderAt("/cm");
    expect(screen.getByTestId("tab").textContent).toBe("compliance");
  });
  it("follows a link to another tab while the page is open", () => {
    renderAt("/cm");
    fireEvent.click(screen.getByText("to pricing"));
    expect(screen.getByTestId("tab").textContent).toBe("pricing");
  });
  it("follows a link to the SAME url after the user switched tabs in the page", () => {
    renderAt("/cm?tab=pricing");
    fireEvent.click(screen.getByText("in-page Clients"));
    expect(screen.getByTestId("tab").textContent).toBe("clients");
    fireEvent.click(screen.getByText("to pricing"));
    expect(screen.getByTestId("tab").textContent).toBe("pricing");
  });
});
