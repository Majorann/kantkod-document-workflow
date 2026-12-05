import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LegacyWorkspace } from "./legacy-workspace.jsx";
import { ScenarioWorkspace } from "./scenario-workspace.jsx";
import { useRecognition } from "./recognition.js";
import { libraryUrl, useResource } from "./ui.jsx";
import "./style.css";

function readWorkspace() {
  const section = location.hash.slice(2).split("/")[0];
  return ["library", "cases", "documents", "completeness", "package-check", "templates", "search"].includes(section);
}

function App() {
  const [legacy, setLegacy] = useState(readWorkspace);
  useEffect(() => {
    const onHashChange = () => setLegacy(readWorkspace());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  const library = useResource(libraryUrl);
  const recognition = useRecognition(library.retry);
  if (legacy) return <LegacyWorkspace library={library} recognition={recognition} />;
  return <ScenarioWorkspace library={library} recognition={recognition} />;
}

createRoot(document.getElementById("root")).render(<App />);
