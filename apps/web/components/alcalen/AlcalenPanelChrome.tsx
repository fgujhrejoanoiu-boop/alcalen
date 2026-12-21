"use client";

import type { ReactElement } from "react";

interface AlcalenPanelChromeProps {
  title: string;
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
  onRefresh: () => void;
}

function AlcalenPanelChrome(props: AlcalenPanelChromeProps): ReactElement {
  return (
    <>
      <header className="alcalen-panel-header">
        <h2>{props.title}</h2>
        <button disabled={props.loading || props.mutating} onClick={props.onRefresh} type="button">
          Refresh
        </button>
      </header>
      {props.degradedActive && (
        <div className="alcalen-degraded-banner" role="status">
          <strong>[SES-2] Degraded Fallback Active:</strong> {props.degradedMessage}
        </div>
      )}
      {props.errorMessage && (
        <div className="alcalen-error-banner" role="alert">
          <p>{props.errorMessage}</p>
          <button onClick={props.onRefresh} type="button">
            {props.retryLabel}
          </button>
        </div>
      )}
    </>
  );
}

export { AlcalenPanelChrome };
export type { AlcalenPanelChromeProps };
