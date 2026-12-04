import React from "react";
import { createRoot } from "react-dom/client";
import { ScenarioWorkspace } from "./scenario-workspace.jsx";
import { useRecognition } from "./recognition.js";
import { libraryUrl, useResource } from "./ui.jsx";
import "./style.css";

function App() {
  const library = useResource(libraryUrl);
  const recognition = useRecognition(library.retry);
  return <ScenarioWorkspace active library={library} recognition={recognition} />;
}

createRoot(document.getElementById("root")).render(<App />);
