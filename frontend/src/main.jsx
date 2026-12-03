import React from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

function App() {
  return (
    <main>
      <h1>Внутренний документооборот</h1>
      <p>Сценарий анализа пока не подключён.</p>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
