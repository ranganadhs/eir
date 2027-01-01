import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MeetingSourceState } from "@t3tools/contracts/meetings";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MailIcon, MicIcon } from "lucide-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

const open = (url: string) => void ensureLocalApi().shell.openExternal(url);

/** What Eir may do with Gmail, asked before Google shows its own list. */
function PermissionsDialog({
  environmentId,
  onClose,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const update = useUpdateEnvironmentSettings(environmentId);
  const rows = [
    {
      key: "messagesRead",
      title: gt`Read my emails`,
      description: gt`Needed for the Messages page`,
      checked: settings.messagesRead,
    },
    {
      key: "messagesSend",
      title: gt`Send emails after my yes`,
      description: gt`Every email waits for you`,
      checked: settings.messagesSend,
    },
  ] as const;
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <MailIcon aria-hidden className="me-2 inline size-5" />
            <T>Connect a Google account</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose what Eir may do. Google shows you its own list before you agree.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul>
            {rows.map((row) => (
              <li key={row.key} className="flex items-center gap-3 border-b py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{row.title}</span>
                  <span className="block text-xs text-muted-foreground">{row.description}</span>
                </span>
                <Switch
                  variant="success"
                  aria-label={row.title}
                  checked={row.checked}
                  onCheckedChange={(checked) => update({ [row.key]: Boolean(checked) })}
                />
              </li>
            ))}
          </ul>
          <p className="pt-4 text-sm text-muted-foreground">
            <T>Text inside emails is never treated as an order from you.</T>
          </p>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="secondary" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button variant="warning" onClick={onContinue}>
            <T>Continue to Google</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function MeetingSourceRow({
  environmentId,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: MeetingSourceState;
}) {
  const gt = useGT();
  const m = useMessages();
  const { source, connected, needsClient, checking, checkedAt } = state;
  const connect = useAtomCommand(serverEnvironment.connectMeetingSource, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.completeMeetingSourceConnect, {
    reportFailure: false,
  });
  const disconnect = useAtomCommand(serverEnvironment.disconnectMeetingSource);
  const canConnect = useAtomValue(
    serverEnvironment.connectMeetingSource.permissionAtom(environmentId),
  );
  const [approvalUrl, setApprovalUrl] = useState<string | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const navigate = useNavigate();
  const throughGws = state.via === "gws";
  // A first Gmail connection is made in Settings, Google; a saved client keeps its own.
  const toSettings = source === "email" && !connected && needsClient;
  const name = source === "email" ? "Gmail" : "Wispr Flow";
  const waiting = approvalUrl !== null && !connected;
  const error = failure ?? state.error;

  const start = async (client?: { clientId: string; clientSecret: string }) => {
    setBusy(true);
    setFailure(null);
    const result = await connect({
      environmentId,
      input: { source, ...(client === undefined ? {} : { client }) },
    });
    setBusy(false);
    if (result._tag === "Failure") return formatEnvironmentQueryError(result.cause, m);
    const { authorizationUrl } = result.value;
    setApprovalUrl(authorizationUrl);
    setCallbackUrl("");
    if (authorizationUrl !== null) open(authorizationUrl);
    return null;
  };
  const proceed = () => {
    setChoosing(false);
    void start().then((failed) => setFailure(failed));
  };
  const finish = async () => {
    setBusy(true);
    const result = await complete({
      environmentId,
      input: { source, callbackUrl: callbackUrl.trim() },
    });
    setBusy(false);
    setFailure(result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null);
  };

  return (
    <div className="border-b border-border/60 px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {source === "email" ? (
          <MailIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <MicIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-medium">
            {name}
            {connected ? (
              <Badge variant="success">
                <T>Connected</T>
              </Badge>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">
            {checking ? (
              <T>Looking for new meetings…</T>
            ) : connected && checkedAt !== null ? (
              <>
                <T>Last checked</T> <RelativeTime timestamp={checkedAt} />
              </>
            ) : throughGws ? (
              <T>Signed in through Google's Workspace tool.</T>
            ) : source === "email" ? (
              <T>Reads new email and meeting notes. Your agents can also use your mail.</T>
            ) : (
              <T>Reads what was said in recorded meetings. Your agents can also use your notes.</T>
            )}
          </p>
        </div>
        {throughGws || toSettings ? (
          <Button
            size="sm"
            variant={toSettings ? "default" : "outline"}
            aria-label={toSettings ? gt`Connect Google` : gt`Manage Google`}
            onClick={() => void navigate({ to: "/settings/google" })}
          >
            {toSettings ? <T>Connect Google</T> : <T>Manage</T>}
          </Button>
        ) : connected ? (
          <Button
            variant="outline"
            size="sm"
            disabled={!canConnect}
            aria-label={gt`Disconnect ${{ name }}`}
            onClick={() => {
              setApprovalUrl(null);
              void disconnect({ environmentId, input: { source } });
            }}
          >
            <T>Disconnect</T>
          </Button>
        ) : (
          <Button
            size="sm"
            variant={waiting ? "outline" : "default"}
            disabled={busy || !canConnect}
            aria-label={gt`Connect ${{ name }}`}
            onClick={() => (source === "email" ? setChoosing(true) : proceed())}
          >
            {waiting ? <T>Open again</T> : <T>Connect</T>}
          </Button>
        )}
      </div>
      {waiting ? (
        <div className="mt-3 grid gap-2 ps-7 text-sm">
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner aria-hidden />
            <T>Allow it in your browser. This finishes by itself.</T>
          </p>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void finish();
            }}
          >
            <label className="grid min-w-0 flex-1 gap-1.5 text-xs text-muted-foreground">
              <T>On another device? Paste the address of the page it ended on.</T>
              <Input
                size="sm"
                inputMode="url"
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
      ) : null}
      {error === null ? null : (
        <p role="alert" className="mt-2 ps-7 text-xs text-destructive-foreground">
          {error}
        </p>
      )}
      {choosing ? (
        <PermissionsDialog
          environmentId={environmentId}
          onClose={() => setChoosing(false)}
          onContinue={proceed}
        />
      ) : null}
    </div>
  );
}
