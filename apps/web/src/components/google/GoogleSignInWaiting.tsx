import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { openPage, type useGoogle } from "./useGoogle";

/** While Google's page is open somewhere and nothing has come back. */
export function GoogleSignInWaiting({
  url,
  busy,
  act,
}: {
  readonly url: string;
  readonly busy: boolean;
  readonly act: ReturnType<typeof useGoogle>["act"];
}) {
  const gt = useGT();
  const [callbackUrl, setCallbackUrl] = useState("");
  return (
    <div className="grid gap-2 text-sm">
      <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
        <Spinner aria-hidden />
        <T>Allow it in your browser. This finishes by itself.</T>
        <Button size="xs" variant="outline" onClick={() => openPage(url)}>
          <T>Open again</T>
        </Button>
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void act({ action: "finish-sign-in", callbackUrl: callbackUrl.trim() });
        }}
      >
        <label className="grid min-w-0 flex-1 gap-1.5 text-xs text-muted-foreground">
          <T>On another device? Paste the address of the page it ended on.</T>
          <Input
            size="sm"
            inputMode="url"
            aria-label={gt`Address of the page it ended on`}
            autoComplete="off"
            spellCheck={false}
            value={callbackUrl}
            onChange={(event) => setCallbackUrl(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={busy || callbackUrl.trim() === ""}
        >
          <T>Finish sign-in</T>
        </Button>
      </form>
    </div>
  );
}
