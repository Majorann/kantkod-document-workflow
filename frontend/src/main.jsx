import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ScenarioWorkspace } from "./scenario-workspace.jsx";
import { useRecognition } from "./recognition.js";
import { libraryUrl, useResource } from "./ui.jsx";
import "./style.css";

function App() {
  const [route, setRoute] = useState(() => location.hash);
  useEffect(() => {
    const onHashChange = () => setRoute(location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  if (route === "#/templates") return <ReturnToDokozavr target="/#create-document" />;
  if (!["", "#/chat", "#/scenarios"].includes(route)) return <ReturnToDokozavr />;
  return <ScenarioApp />;
}

function ReturnToDokozavr({ target = "/" }) {
  useEffect(() => { location.replace(target); }, [target]);
  return <main className="page"><a href="/">Открыть Докозавр</a></main>;
}

function ScenarioApp() {
  const library = useResource(libraryUrl);
  const recognition = useRecognition(library.retry);
  return <ScenarioWorkspace library={library} recognition={recognition} />;
}

createRoot(document.getElementById("root")).render(<App />);
