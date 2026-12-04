import React, { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PackageCheck } from "./package-check.jsx";
import { ScenarioWorkspace } from "./scenario-workspace.jsx";
import { WorkspaceNavigation } from "./scenario-ui.jsx";
import { useRecognition } from "./recognition.js";
import { libraryUrl, useResource } from "./ui.jsx";
import "./style.css";

const LegacyWorkspace = lazy(() => import("./legacy-workspace.jsx").then((module) => ({
  default: module.LegacyWorkspace,
})));

function App() {
  const library = useResource(libraryUrl);
  const recognition = useRecognition(library.retry);
  const [route, setRoute] = useState(() => window.location.hash);
  const checking = route === "#/package-check";
  const searching = !route || route === "#/search";
  useEffect(() => {
    function navigate() {
      setRoute(window.location.hash);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  return (
    <>
      {(searching || checking) && <WorkspaceNavigation section={checking ? "package-check" : "search"} />}
      <ScenarioWorkspace active={searching} library={library} />
      <main className="package-workspace" hidden={!checking}>
        <PackageCheck library={library} recognition={recognition} />
      </main>
      {!checking && !searching && (
        <Suspense fallback={<p role="status">Загружаю библиотеку…</p>}>
          <LegacyWorkspace library={library} recognition={recognition} />
        </Suspense>
      )}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
