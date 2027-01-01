import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { SignedOutDialog } from "./SignedOutDialog";
import { EMPTY_SIGN_IN_WATCH, watchSignIns } from "./signedOut.logic";

function Watch({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const threads = useQuietThreadShells();
  const [seen, setSeen] = useState(() => ({
    providers,
    watch: watchSignIns(EMPTY_SIGN_IN_WATCH, providers),
  }));
  const [dismissed, setDismissed] = useState<ReadonlyArray<string>>([]);
  if (seen.providers !== providers) {
    const watch = watchSignIns(seen.watch, providers);
    setSeen({ providers, watch });
    // Signing back in makes a later sign-out worth telling again.
    if (dismissed.some((id) => !watch.signedOut.includes(id))) {
      setDismissed(dismissed.filter((id) => watch.signedOut.includes(id)));
    }
  }
  const open = seen.watch.signedOut.find((id) => !dismissed.includes(id));
  const provider = providers.find(({ instanceId }) => instanceId === open);
  if (provider === undefined) return null;
  const dismiss = () => setDismissed([...dismissed, provider.instanceId]);
  return (
    <SignedOutDialog
      driver={provider.driver}
      displayName={provider.displayName}
      threadCount={
        threads.filter(
          (thread) =>
            thread.environmentId === environmentId &&
            thread.providerInstanceId === provider.instanceId,
        ).length
      }
      onLater={dismiss}
      onSignIn={() => {
        dismiss();
        void navigate({
          to: "/settings/providers",
          search: { environmentId, instanceId: provider.instanceId },
        });
      }}
    />
  );
}

/** Says so, once, when an agent account signs out while the app is open. */
export function SignedOutCoordinator() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : (
    <Watch key={environmentId} environmentId={environmentId} />
  );
}
