import {
  resolveCurrentOriginPairingUrl,
  resolveDirectPairingUrl,
  selectPairingEndpoint,
} from "@t3tools/client-runtime/environment-access";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { authEnvironment } from "../../state/auth";
import { desktopNetworkAccessStateAtom } from "../../state/desktopNetworkAccess";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUiStateStore } from "../../uiStateStore";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";

interface PairingCode {
  readonly credential: string;
  readonly expiresAtMs: number;
}

/** Pairs a phone over the local network or Tailscale with a one-time code, no account needed. */
export function PhonePairingSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const createCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const network = useEnvironmentQuery(window.desktopBridge ? desktopNetworkAccessStateAtom : null);
  const preferredEndpoint = useUiStateStore((state) => state.defaultAdvertisedEndpointKey);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);

  const create = async () => {
    setCreating(true);
    setFailed(false);
    const result = await createCredential({
      environmentId,
      input: { label: gt`Phone`, scopes: [...AuthStandardClientScopes] },
    });
    setCreating(false);
    if (result._tag === "Success") {
      setCode({
        credential: result.value.credential,
        expiresAtMs: DateTime.toEpochMillis(result.value.expiresAt),
      });
    } else {
      setFailed(true);
    }
  };

  const endpoint = selectPairingEndpoint(
    network.data?.advertisedEndpoints ?? [],
    preferredEndpoint,
  );
  // A direct link only: it opens this machine, never a hosted web app.
  const pairingUrl =
    code === null
      ? null
      : endpoint && endpoint.reachability !== "loopback"
        ? resolveDirectPairingUrl(endpoint.httpBaseUrl, code.credential)
        : resolveCurrentOriginPairingUrl(code.credential, window.location.href);
  // `nowMs` is the start of this minute, so round down to never overstate the time left.
  const minutesLeft =
    code === null ? 0 : Math.max(1, Math.floor((code.expiresAtMs - nowMs) / 60_000));
  const expired = code !== null && code.expiresAtMs <= nowMs;

  return (
    <section
      className={
        code === null
          ? "mt-2.5 rounded-xl border border-border bg-card px-4 py-3"
          : "mt-2.5 rounded-xl border border-warning bg-card px-4 py-3"
      }
    >
      <div className="flex min-h-10 flex-wrap items-center gap-3">
        <SmartphoneIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground">
            <T>Your phone</T>
          </h2>
          <p className="text-note text-muted-foreground">
            <T>Answer the Chief from your phone, on the same network or over Tailscale</T>
          </p>
        </div>
        {code === null ? (
          <Button size="sm" variant="secondary" disabled={creating} onClick={() => void create()}>
            {gt`Show code`}
          </Button>
        ) : null}
      </div>
      {failed ? (
        <p role="alert" className="pt-1 pl-7 text-note text-destructive">
          <T>Could not make a pairing code. Try again.</T>
        </p>
      ) : null}
      {code === null ? null : (
        <div className="pt-3 pl-7">
          <div className="flex flex-wrap items-center gap-6">
            {pairingUrl === null || expired ? null : (
              <div className="shrink-0 rounded-lg bg-white p-1.5">
                <QRCodeSvg
                  value={pairingUrl}
                  size={132}
                  level="M"
                  marginSize={2}
                  title={gt`Pairing link. Scan it with your phone`}
                />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-2">
              <output className="block w-fit rounded-lg border border-border bg-background px-4 py-3 font-mono text-xl font-semibold tracking-widest text-foreground">
                {expired ? gt`Expired` : code.credential.replace(/(.{4})(?=.)/gu, "$1 ")}
              </output>
              <p className="text-note text-foreground">
                {pairingUrl === null ? (
                  <T>
                    This address only works on this machine. Turn on network access or Tailscale in{" "}
                    <Link to="/settings/access" className="underline underline-offset-2">
                      Devices and access
                    </Link>
                    , then make a new code.
                  </T>
                ) : (
                  <T>Open Eir on your phone, add this machine and scan the code.</T>
                )}
              </p>
              {expired ? null : (
                <p className="text-note text-muted-foreground">
                  {minutesLeft === 1
                    ? gt`Works for 1 more minute`
                    : gt`Works for ${{ count: minutesLeft }} more minutes`}
                </p>
              )}
            </div>
          </div>
          <div className="flex gap-2 pt-3">
            <Button size="sm" variant="secondary" disabled={creating} onClick={() => void create()}>
              {gt`New code`}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setCode(null)}>
              {gt`Skip for now`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
