import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

const endpoint = "/api/v1/analyses";
const statusLabels = {
  pass: "Соответствует",
  mismatch: "Не соответствует",
  needs_review: "Нужна ручная сверка",
  external_source_unavailable: "Внешний источник недоступен",
};

async function requestJson(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    throw new Error(`API вернул HTTP ${response.status}.`);
  }
  return response.json();
}

function ChecksTable({ checks }) {
  return (
    <div className="table-scroll">
      <table>
        <caption>Результаты проверки</caption>
        <thead>
          <tr>
            <th scope="col">Позиция</th>
            <th scope="col">Характеристика</th>
            <th scope="col">Требование</th>
            <th scope="col">Предложено</th>
            <th scope="col">Статус</th>
            <th scope="col">Причина</th>
            <th scope="col">Источники</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((check) => (
            <tr key={JSON.stringify([check.position.id, check.characteristic])}>
              <th scope="row">{check.position.label}</th>
              <td>{check.characteristic}</td>
              <td>{check.requirement ?? "—"}</td>
              <td>{check.proposed_value ?? "—"}</td>
              <td><span className="status">{statusLabels[check.status]}</span></td>
              <td>{check.reason}</td>
              <td>
                {check.evidence.length > 0 ? (
                  <ul className="evidence">
                    {check.evidence.map((item) => (
                      <li key={item.fragment_id}>
                        <div>{item.quote}</div>
                        <small>{item.source} {item.locator}</small>
                      </li>
                    ))}
                  </ul>
                ) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function App() {
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  async function runAnalysis() {
    setRunning(true);
    setResult(null);
    setError("");

    try {
      let analysis = await requestJson(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset_id: "synthetic-pumps" }),
      });
      const analysisPath = `${endpoint}/${encodeURIComponent(analysis.analysis_id)}`;
      for (let attempt = 0; analysis.state === "running" && attempt < 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        analysis = await requestJson(analysisPath);
      }
      if (analysis.state !== "completed") {
        throw new Error("Сервер пока не завершил анализ.");
      }
      setResult(await requestJson(`${analysisPath}/result`));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setRunning(false);
    }
  }

  return (
    <main>
      <h1>Проверка закупочной заявки</h1>
      <div className="controls">
        <p>Комплект «Центробежные насосы» · синтетические данные</p>
        <button type="button" onClick={runAnalysis} disabled={running}>
          Запустить анализ
        </button>
      </div>
      <div className="feedback" role="status">
        {running && "В работе"}
        {result?.mock && "MOCK · демонстрационный ответ API"}
      </div>
      {error && <p role="alert">{error}</p>}
      {result && <ChecksTable checks={result.checks} />}
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
