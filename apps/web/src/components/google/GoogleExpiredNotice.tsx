import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { Button } from "../ui/button";
import { GoogleSignInWaiting } from "./GoogleSignInWaiting";
import { useGoogle } from "./useGoogle";

/** Shown wherever mail stops arriving because Google ended the sign-in. */
export function GoogleExpiredNotice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { google, error, busy, allowed, act } = useGoogle(environmentId);
  if (google === null || !google.expired) return null;
  return (
    <div role="alert" className="grid gap-2 rounded-lg border border-warning p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />
        <p className="min-w-0 flex-1">
          <T>Your Google sign-in has expired, so nothing new is being read.</T>
        </p>
        <Button
          size="sm"
          variant="warning"
          disabled={!allowed || busy !== null}
          onClick={() => void act({ action: "sign-in" })}
        >
          <T>Sign in again</T>
        </Button>
      </div>
      {google.authorizationUrl === null ? null : (
        <GoogleSignInWaiting url={google.authorizationUrl} busy={busy !== null} act={act} />
      )}
      {error === null ? null : <p className="text-destructive-foreground">{error}</p>}
    </div>
  );
}
