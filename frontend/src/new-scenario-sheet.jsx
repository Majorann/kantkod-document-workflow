import React from "react";
import { createRoot } from "react-dom/client";
import { NewScenarioForm } from "./scenario-library.jsx";
import "./scenario-library.css";

export function mountNewScenarioSheet(host, sheet, props) {
  if (!host.isConnected || !sheet.open) return;
  const root = createRoot(host);
  sheet.addEventListener("close", () => root.unmount(), { once: true });
  root.render(<NewScenarioForm {...props} />);
}
