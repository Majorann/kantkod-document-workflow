import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LegacyWorkspace } from "./legacy-workspace.jsx";
import { PackageCheck } from "./package-check.jsx";
import { useRecognition } from "./recognition.js";
import { libraryUrl, useResource } from "./ui.jsx";
import "./style.css";

function App() {
  const library = useResource(libraryUrl);
  const recognition = useRecognition(library.retry);
  const [route, setRoute] = useState(() => window.location.hash);
  const checking = !route || route === "#/package-check";
  useEffect(() => {
    function navigate() {
      setRoute(window.location.hash);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  return (
    <>
      <main className="package-workspace" hidden={!checking}>
        <PackageCheck library={library} recognition={recognition} />
      </main>
      {!checking && <LegacyWorkspace library={library} recognition={recognition} />}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
