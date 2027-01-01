import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

export function EditLearnedDialog({
  initial,
  saveLabel,
  onSave,
  onDelete,
  onClose,
}: {
  readonly initial: { readonly title: string; readonly body: string };
  readonly saveLabel: string;
  readonly onSave: (value: { readonly title: string; readonly body: string }) => void;
  /** Present for a kept item. */
  readonly onDelete?: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Change what is remembered</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <Input
              aria-label={gt`Name`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <Textarea
              aria-label={gt`What agents are told`}
              rows={8}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          {onDelete === undefined ? null : (
            <Button variant="destructive-outline" className="sm:me-auto" onClick={onDelete}>
              <T>Delete</T>
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={title.trim() === ""} onClick={() => onSave({ title, body })}>
            {saveLabel}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
