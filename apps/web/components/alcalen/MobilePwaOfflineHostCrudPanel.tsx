"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Batch16AuthConfig,
  type Batch16StateRecord,
  createBatch16CrudClient,
} from "./AlcalenBatch16CrudClient";

interface MobilePwaOfflineHostCrudPanelProps {
  auth: Batch16AuthConfig;
  fetchImpl?: typeof fetch;
}

const SLUG = "mobile-pwa-offline-host" as const;

function MobilePwaOfflineHostCrudPanel(props: MobilePwaOfflineHostCrudPanelProps): ReactElement {
  const client = useMemo(
    () => createBatch16CrudClient(props.auth, props.fetchImpl),
    [props.auth, props.fetchImpl]
  );
  const [items, setItems] = useState<Batch16StateRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [degradedMessage, setDegradedMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [successMessage, setSuccessMessage] = useState<string>("");
  const [hostDeviceId, setHostDeviceId] = useState<string>("ios-host-field-01");
  const [offlineCacheScope, setOfflineCacheScope] = useState<"today_only" | "next_7_days" | "next_30_days">(
    "next_7_days"
  );
  const [lighthousePwaScore, setLighthousePwaScore] = useState<string>("98");

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    try {
      const res = await client.list(SLUG);
      setItems(res.items);
      setDegradedMessage(res.degradedActive ? res.degradedMessage || "Degraded mode active" : "");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load PWA host views");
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
    try {
      await client.create(SLUG, {
        hostDeviceId,
        offlineCacheScope,
        webAuthnEnforced: true,
        pushEndpointUrl: "https://push.alcalen.example/subscriptions/host-01",
        lighthousePwaScore: Number(lighthousePwaScore) || 98,
        mobileLoadLatencyMs: 620,
        cacheAgeSeconds: 45,
        syncGeneration: 1,
      });
      setSuccessMessage("PWA offline host snapshot synced.");
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to create PWA host snapshot");
    }
  };

  const handleSync = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.update(
        SLUG,
        record.id,
        { status: "SYNCED", expectedVersion: record.version },
        { expectedVersion: record.version }
      );
      setSuccessMessage(`Synced host snapshot ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to sync host snapshot");
    }
  };

  const handleDelete = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.remove(SLUG, record.id, { expectedVersion: record.version });
      setSuccessMessage(`Revoked host snapshot ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to revoke host snapshot");
    }
  };

  return (
    <section aria-label="R18-F76 Mobile PWA Offline Host" className="alcalen-crud-panel">
      <h2>R18-F76 Mobile-First PWA &amp; Offline Host View</h2>
      <p>IndexedDB read-cache, biometric WebAuthn lock, push alerts, and background sync.</p>
      {degradedMessage && <div role="status">{degradedMessage}</div>}
      {errorMessage && <div role="alert">{errorMessage}</div>}
      {successMessage && <output>{successMessage}</output>}

      <form onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="f76-device">Host Device ID</label>
        <input
          id="f76-device"
          onChange={(event) => setHostDeviceId(event.target.value)}
          type="text"
          value={hostDeviceId}
        />

        <label htmlFor="f76-scope">Offline Cache Scope</label>
        <select
          id="f76-scope"
          onChange={(event) =>
            setOfflineCacheScope(event.target.value as "today_only" | "next_7_days" | "next_30_days")
          }
          value={offlineCacheScope}>
          <option value="today_only">Today Only</option>
          <option value="next_7_days">Next 7 Days</option>
          <option value="next_30_days">Next 30 Days</option>
        </select>

        <label htmlFor="f76-score">Lighthouse PWA Score</label>
        <input
          id="f76-score"
          onChange={(event) => setLighthousePwaScore(event.target.value)}
          type="number"
          value={lighthousePwaScore}
        />

        <button type="submit">Register Host Cache</button>
        <button onClick={() => void loadRecords()} type="button">
          Refresh
        </button>
      </form>

      {loading && <p>Loading PWA host snapshots...</p>}
      {!loading && items.length === 0 && <p>No offline host caches registered yet.</p>}
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.name}</strong> — {item.status} (v{item.version})
              <button onClick={() => void handleSync(item)} type="button">
                Mark Synced
              </button>
              <button onClick={() => void handleDelete(item)} type="button">
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export { MobilePwaOfflineHostCrudPanel };
export type { MobilePwaOfflineHostCrudPanelProps };
