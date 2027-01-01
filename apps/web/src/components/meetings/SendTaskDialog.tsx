import type { MeetingDestination } from "@t3tools/contracts/meetings";
import { T, useGT } from "gt-react";
import { TerminalIcon } from "lucide-react";
import { useState } from "react";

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
import { Textarea } from "../ui/textarea";

/** The general "read it before it goes" window. The skill supplies the title and button words. */
export function SendTaskDialog({
  destination,
  initialText,
  project,
  from,
  saidBy,
  onSend,
  onUseList,
  onClose,
}: {
  readonly destination: MeetingDestination;
  readonly initialText: string;
  readonly project: string | null;
  readonly from: string | null;
  readonly saidBy: string | null;
  readonly onSend: (text: string) => void;
  readonly onUseList: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(initialText);
  const [editing, setEditing] = useState(false);
  const facts = [
    [gt`Project`, project],
    [gt`From`, from],
    [gt`Said by`, saidBy],
  ] as const;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            <TerminalIcon aria-hidden className="me-2 inline size-5" />
            {destination.confirmTitle}
          </DialogTitle>
          <DialogDescription>
            <T>This exact text is sent.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {editing ? (
              <Textarea
                aria-label={gt`Text to send`}
                rows={12}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            ) : (
              <p className="max-h-72 overflow-y-auto rounded-lg bg-muted p-4 text-sm break-words whitespace-pre-wrap">
                {text}
              </p>
            )}
            <dl className="grid grid-cols-3 gap-3 text-sm">
              {facts.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-medium break-words">{value ?? gt`Not said`}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm text-muted-foreground">
              <T>
                A new thread does this. It shows you what it is about to send and waits for your
                yes.
              </T>
            </p>
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="ghost" className="sm:me-auto" onClick={onUseList}>
            <T>Use development list instead</T>
          </Button>
          <Button variant="secondary" onClick={() => setEditing((open) => !open)}>
            {editing ? <T>Done editing</T> : <T>Edit text</T>}
          </Button>
          <Button disabled={text.trim() === ""} onClick={() => onSend(text.trim())}>
            {destination.confirmButton}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
