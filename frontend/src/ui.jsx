import React, { useCallback, useEffect, useState } from "react";

import { readJson } from "./http.js";

export { libraryUrl, readJson, searchLibrary, sendJson } from "./http.js";

export function useResource(path, revision) {
  const [data, setData] = useState(null);
  const [dataRevision, setDataRevision] = useState(revision);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    readJson(path, { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) {
        setData(value);
        setDataRevision(revision);
        setError("");
      }
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [path, attempt, revision]);

  const retry = useCallback(() => {
    setError("");
    setAttempt((value) => value + 1);
  }, []);

  return { data: dataRevision === revision ? data : null, setData, error, retry };
}

export function RequestError({ message, retry }) {
  return (
    <div className="request-error" role="alert">
      <p>{message}</p>
      {retry && <button className="button secondary" type="button" onClick={retry}>Повторить</button>}
    </div>
  );
}
