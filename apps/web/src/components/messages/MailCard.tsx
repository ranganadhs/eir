import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MailMessage } from "@t3tools/contracts/messages";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { NeedsCard } from "../jobs/NeedsCard";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

/** Whether a message holds a drafted Gmail mail that waits for the user's yes. */
export const waitsToSend = (mail: MailMessage) =>
  mail.browser !== undefined &&
  mail.replyTo !== undefined &&
  mail.reply !== "" &&
  mail.state === "open";

/** A drafted mail with Send, Change and Skip. Only the Send click here makes it leave. */
export function MailCard({
  environmentId,
  mail,
}: {
  readonly environmentId: EnvironmentId;
  readonly mail: MailMessage;
}) {
  const gt = useGT();
  const draftReply = useAtomCommand(serverEnvironment.draftReply);
  const setState = useAtomCommand(serverEnvironment.setMessageState);
  const canSend = useEnvironmentSettings(environmentId, (settings) => settings.messagesSend);
  const allowed = useAtomValue(serverEnvironment.sendReply.permissionAtom(environmentId));
  const [edited, setEdited] = useState<string | null>(null);
  const [change, setChange] = useState("");
  const [busy, setBusy] = useState<"send" | "draft" | null>(null);
  const bridge = window.desktopBridge?.google;
  const to = mail.replyTo;
  if (to === undefined) return null;
  const id = mail.id;
  const text = edited ?? mail.reply;
  const recipient = to.name === to.address ? to.address : `${to.name} <${to.address}>`;

  const failed = (title: string, description: string | undefined) =>
    toastManager.add({ type: "error", title, ...(description ? { description } : {}) });

  const send = async () => {
    if (bridge === undefined) return;
    setBusy("send");
    const result = await bridge
      .send({
        id,
        ...(to.threadId === ""
          ? {}
          : { thread: { threadId: to.threadId, messageId: to.messageId } }),
        address: to.address,
        subject: to.subject,
        text,
      })
      .catch(() => ({
        outcome: "unknown" as const,
        problem: gt`Eir lost track of the send. Check Sent in Gmail before anything else.`,
      }));
    await setState({
      environmentId,
      input:
        result.outcome === "sent"
          ? { id, state: "sent", reply: text }
          : { id, state: "open", note: (result.problem ?? "").slice(0, 500) },
    });
    setBusy(null);
    if (result.outcome !== "sent") {
      failed(
        result.outcome === "unknown" ? gt`The mail may have been sent` : gt`The mail was not sent`,
        result.problem,
      );
    }
  };
  const redraft = async () => {
    setBusy("draft");
    const result = await draftReply({ environmentId, input: { id, instruction: change.trim() } });
    setBusy(null);
    if (result._tag === "Success") {
      setEdited(null);
      setChange("");
      return;
    }
    const error = squashAtomCommandFailure(result);
    failed(gt`Could not write the mail`, error instanceof Error ? error.message : undefined);
  };

  return (
    <NeedsCard
      full
      eyebrow={gt`To ${{ recipient }}`}
      title={to.subject || gt`No subject`}
      body={
        edited === null ? (
          <span className="break-words text-foreground">{text}</span>
        ) : (
          <div className="grid gap-2">
            <Textarea
              aria-label={gt`Mail text`}
              rows={5}
              value={edited}
              onChange={(event) => setEdited(event.target.value)}
            />
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (change.trim() !== "" && busy === null) void redraft();
              }}
            >
              <Input
                aria-label={gt`Say how to change it`}
                placeholder={gt`Say how to change it, for example “shorter”`}
                value={change}
                onChange={(event) => setChange(event.target.value)}
              />
              <Button
                size="sm"
                variant="secondary"
                type="submit"
                disabled={change.trim() === "" || busy !== null}
              >
                {busy === "draft" ? <Spinner /> : null}
                <T>Redraft</T>
              </Button>
            </form>
          </div>
        )
      }
    >
      <Button
        size="sm"
        variant="warning"
        disabled={
          bridge === undefined || !allowed || !canSend || busy !== null || text.trim() === ""
        }
        onClick={() => void send()}
      >
        {busy === "send" ? <Spinner /> : null}
        <T>Send</T>
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy !== null}
        onClick={() => setEdited(edited === null ? mail.reply : null)}
      >
        {edited === null ? <T>Change</T> : <T>Undo my change</T>}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy !== null}
        onClick={() => void setState({ environmentId, input: { id, state: "ignored" } })}
      >
        <T>Skip</T>
      </Button>
      {to.others.length === 0 ? null : (
        <p className="w-full text-xs text-warning">
          {gt`Only ${{ recipient }} gets this. Also on their email: ${{ others: to.others.join(", ") }}`}
        </p>
      )}
      {mail.note === undefined ? null : (
        <p role="alert" className="w-full text-xs text-destructive-foreground">
          {mail.note}
        </p>
      )}
      {bridge === undefined ? (
        <p className="w-full text-xs text-muted-foreground">
          <T>Send this from the Eir desktop app on the computer signed in to Gmail.</T>
        </p>
      ) : canSend ? null : (
        <p className="w-full text-xs text-muted-foreground">
          <T>Sending is turned off in Settings, Google.</T>
        </p>
      )}
    </NeedsCard>
  );
}
