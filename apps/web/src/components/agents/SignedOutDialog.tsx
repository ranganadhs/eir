import { providerInstanceName } from "@t3tools/client-runtime/provider-instance-settings";
import { T, useGT } from "gt-react";
import { CircleAlertIcon } from "lucide-react";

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

export function SignedOutDialog({
  driver,
  displayName,
  threadCount,
  onLater,
  onSignIn,
}: {
  readonly driver: Parameters<typeof providerInstanceName>[0]["driver"];
  readonly displayName: string | undefined;
  readonly threadCount: number;
  readonly onLater: () => void;
  readonly onSignIn: () => void;
}) {
  const gt = useGT();
  const name = displayName ?? providerInstanceName({ driver });
  return (
    <Dialog open onOpenChange={(open) => open || onLater()}>
      <DialogPopup className="max-w-125">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <CircleAlertIcon aria-hidden className="size-5 shrink-0 text-warning" />
              {gt`${{ name }} signed you out`}
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>This happens after a long time or a password change.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <p className="text-sm">
            {threadCount === 0
              ? gt`Sign in again to keep using it. Other agents keep running.`
              : threadCount === 1
                ? gt`1 thread uses it. Sign in, then send it a message to continue.`
                : gt`${{ count: threadCount }} threads use it. Sign in, then send each a message to continue.`}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button variant="secondary" onClick={onLater}>
            <T>Later</T>
          </Button>
          <Button onClick={onSignIn}>
            <T>Sign in again</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
