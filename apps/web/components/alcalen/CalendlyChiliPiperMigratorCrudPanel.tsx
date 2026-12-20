"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Batch16AuthConfig,
  type Batch16StateRecord,
  createBatch16CrudClient,
} from "./AlcalenBatch16CrudClient";

interface CalendlyChiliPiperMigratorCrudPanelProps {
  auth: Batch16AuthConfig;
  fetchImpl?: typeof fetch;
}

const SLUG = "calendly-chilipiper-migrator" as const;

function CalendlyChiliPiperMigratorCrudPanel(props: CalendlyChiliPiperMigratorCrudPanelProps): ReactElement {
  const client = useMemo(
    () => createBatch16CrudClient(props.auth, props.fetchImpl),
    [props.auth, props.fetchImpl]
  );
  const [items, setItems] = useState<Batch16StateRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [degradedMessage, setDegradedMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [successMessage, setSuccessMessage] = useState<string>("");
  const [sourceProvider, setSourceProvider] = useState<"calendly" | "chilipiper">("calendly");
  const [eventTypesImported, setEventTypesImported] = useState<string>("18");
  const [routingRulesImported, setRoutingRulesImported] = useState<string>("12");

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    try {
      const res = await client.list(SLUG);
      setItems(res.items);
      setDegradedMessage(res.degradedActive ? res.degradedMessage || "Degraded mode active" : "");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load migration jobs");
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
        sourceProvider,
        eventTypesImported: Number(eventTypesImported) || 18,
        routingRulesImported: Number(routingRulesImported) || 12,
        teamsImported: 4,
        ruleFidelityPct: 97.5,
        estimatedMinutes: 6,
        legacyBookingUrls: ["https://calendly.com/acme-sales/demo-30m"],
      });
      setSuccessMessage("Migration job created with R29 301 redirect map.");
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to start migration job");
    }
  };

  const handleComplete = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.update(
        SLUG,
        record.id,
        { status: "COMPLETED", expectedVersion: record.version },
        { expectedVersion: record.version }
      );
      setSuccessMessage(`Completed migration job ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to update migration job");
    }
  };

  const handleDelete = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.remove(SLUG, record.id, { expectedVersion: record.version });
      setSuccessMessage(`Archived migration job ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to archive migration job");
    }
  };

  return (
    <section aria-label="R18-F78 Calendly ChiliPiper Migrator" className="alcalen-crud-panel">
      <h2>R18-F78 One-Click Calendly/ChiliPiper Migrator</h2>
      <p>OAuth importer with R38 rule translation, R29 301 link redirects, and encrypted token purge.</p>
      {degradedMessage && <div role="status">{degradedMessage}</div>}
      {errorMessage && <div role="alert">{errorMessage}</div>}
      {successMessage && <output>{successMessage}</output>}

      <form onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="f78-provider">Source Provider</label>
        <select
          id="f78-provider"
          onChange={(event) => setSourceProvider(event.target.value as "calendly" | "chilipiper")}
          value={sourceProvider}>
          <option value="calendly">Calendly</option>
          <option value="chilipiper">ChiliPiper</option>
        </select>

        <label htmlFor="f78-events">Event Types Imported</label>
        <input
          id="f78-events"
          onChange={(event) => setEventTypesImported(event.target.value)}
          type="number"
          value={eventTypesImported}
        />

        <label htmlFor="f78-rules">Routing Rules Imported</label>
        <input
          id="f78-rules"
          onChange={(event) => setRoutingRulesImported(event.target.value)}
          type="number"
          value={routingRulesImported}
        />

        <button type="submit">Start Migration</button>
        <button onClick={() => void loadRecords()} type="button">
          Refresh
        </button>
      </form>

      {loading && <p>Loading migration jobs...</p>}
      {!loading && items.length === 0 && <p>No migration jobs queued yet.</p>}
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.name}</strong> — {item.status} (v{item.version})
              <button onClick={() => void handleComplete(item)} type="button">
                Mark Completed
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

export { CalendlyChiliPiperMigratorCrudPanel };
export type { CalendlyChiliPiperMigratorCrudPanelProps };
