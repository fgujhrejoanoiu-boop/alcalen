"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Batch16AuthConfig,
  type Batch16StateRecord,
  createBatch16CrudClient,
} from "./AlcalenBatch16CrudClient";

interface OpenWeightAiModelRegistryCrudPanelProps {
  auth: Batch16AuthConfig;
  fetchImpl?: typeof fetch;
}

const SLUG = "open-weight-ai-model-registry" as const;

function OpenWeightAiModelRegistryCrudPanel(props: OpenWeightAiModelRegistryCrudPanelProps): ReactElement {
  const client = useMemo(
    () => createBatch16CrudClient(props.auth, props.fetchImpl),
    [props.auth, props.fetchImpl]
  );
  const [items, setItems] = useState<Batch16StateRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [degradedMessage, setDegradedMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [successMessage, setSuccessMessage] = useState<string>("");
  const [deploymentCombo, setDeploymentCombo] = useState<"budget_l4" | "balanced_a40" | "enterprise_l40s">(
    "enterprise_l40s"
  );
  const [modelsInput, setModelsInput] = useState<string>(
    "Qwen3-30B-A3B, Qwen3.5-9B, LightGBM, Chronos-2, Qwen3Guard-Stream"
  );
  const [costPer1k, setCostPer1k] = useState<string>("0.14");

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    try {
      const res = await client.list(SLUG);
      setItems(res.items);
      setDegradedMessage(res.degradedActive ? res.degradedMessage || "Degraded mode active" : "");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load model registries");
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage("");
    setSuccessMessage("");
    const selectedModels = modelsInput
      .split(",")
      .map((m) => m.trim())
      .filter((m) => m.length > 0);
    try {
      await client.create(SLUG, {
        deploymentCombo,
        selectedModels,
        sglangFsmJsonEnabled: true,
        weeklyLightgbmRetrainEnabled: true,
        offlineDeterministicFallback: true,
        estimatedCostPer1kBookingsUsd: Number(costPer1k) || 0.14,
        targetGrossMarginPct: 96.5,
      });
      setSuccessMessage("Open-weight model matrix attested and saved.");
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to create model matrix");
    }
  };

  const handleApprove = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.update(
        SLUG,
        record.id,
        { status: "APPROVED", expectedVersion: record.version },
        { expectedVersion: record.version }
      );
      setSuccessMessage(`Approved model matrix ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to approve model matrix");
    }
  };

  const handleDelete = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.remove(SLUG, record.id, { expectedVersion: record.version });
      setSuccessMessage(`Archived model matrix ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to archive model matrix");
    }
  };

  return (
    <section aria-label="R18-F79 Open-Weight AI Model Research" className="alcalen-crud-panel">
      <h2>R18-F79 Open-Weight AI Model Research</h2>
      <p>Commercial-safe Apache-2.0/MIT weight matrix with quarantine enforcement and unit economics.</p>
      {degradedMessage && <div role="status">{degradedMessage}</div>}
      {errorMessage && <div role="alert">{errorMessage}</div>}
      {successMessage && <output>{successMessage}</output>}

      <form onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="f79-combo">Deployment Combo</label>
        <select
          id="f79-combo"
          onChange={(event) =>
            setDeploymentCombo(event.target.value as "budget_l4" | "balanced_a40" | "enterprise_l40s")
          }
          value={deploymentCombo}>
          <option value="budget_l4">Budget (L4 + CPU)</option>
          <option value="balanced_a40">Balanced (A40)</option>
          <option value="enterprise_l40s">Enterprise (L40S)</option>
        </select>

        <label htmlFor="f79-models">Commercial-Safe Models (comma-separated)</label>
        <input
          id="f79-models"
          onChange={(event) => setModelsInput(event.target.value)}
          type="text"
          value={modelsInput}
        />

        <label htmlFor="f79-cost">Est. Cost / 1k Bookings (USD)</label>
        <input
          id="f79-cost"
          onChange={(event) => setCostPer1k(event.target.value)}
          step="0.01"
          type="number"
          value={costPer1k}
        />

        <button type="submit">Attest Model Matrix</button>
        <button onClick={() => void loadRecords()} type="button">
          Refresh
        </button>
      </form>

      {loading && <p>Loading model matrices...</p>}
      {!loading && items.length === 0 && <p>No open-weight model matrices registered yet.</p>}
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.name}</strong> — {item.status} (v{item.version})
              <button onClick={() => void handleApprove(item)} type="button">
                Approve
              </button>
              <button onClick={() => void handleDelete(item)} type="button">
                Archive
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export { OpenWeightAiModelRegistryCrudPanel };
export type { OpenWeightAiModelRegistryCrudPanelProps };
