import { T, useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";

import { useDeadlinePassed } from "../hooks/useDeadline";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";

/** A device waiting to connect. Closing it leaves the request on the devices page. */
export function NewDeviceDialog({
  environmentLabel,
  device,
  code,
  expiresAtMs,
  onApprove,
  onBlock,
  onLater,
}: {
  readonly environmentLabel: string;
  readonly device: string;
  readonly code: string;
  readonly expiresAtMs: number;
  readonly onApprove: () => void;
  readonly onBlock: () => void;
  readonly onLater: () => void;
}) {
  const gt = useGT();
  // The server publishes no event when a request expires.
  if (useDeadlinePassed(expiresAtMs)) return null;
  return (
    <Dialog open onOpenChange={(open) => open || onLater()}>
      <DialogPopup className="max-w-125">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <SmartphoneIcon aria-hidden className="size-5 shrink-0 text-warning" />
              <T>Is this you?</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            {gt`A new device wants to connect to ${{ environmentLabel }}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="rounded-lg bg-muted py-4 text-center">
            <p className="text-xs text-muted-foreground">
              <T>The device must show this code</T>
            </p>
            <p className="text-3xl font-semibold tracking-widest tabular-nums">{code}</p>
          </div>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            <dt className="text-muted-foreground">
              <T>Device</T>
            </dt>
            <dd>{device}</dd>
            <dt className="text-muted-foreground">
              <T>Connecting through</T>
            </dt>
            <dd>Eir Connect</dd>
          </dl>
        </DialogPanel>
        <DialogFooter>
          <Button variant="destructive-outline" onClick={onBlock}>
            <T>Not me, block it</T>
          </Button>
          <Button onClick={onApprove}>
            <T>Yes, connect</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
