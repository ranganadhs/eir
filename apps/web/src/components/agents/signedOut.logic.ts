import type { ServerProvider } from "@t3tools/contracts/server";

export interface SignInWatch {
  readonly signedIn: ReadonlySet<string>;
  /** Signed out while the app was open, oldest first, until dismissed or signed back in. */
  readonly signedOut: ReadonlyArray<string>;
}

export const EMPTY_SIGN_IN_WATCH: SignInWatch = { signedIn: new Set(), signedOut: [] };

/** An unknown status keeps what was last known, so a check in progress is not a sign-out. */
export function watchSignIns(
  previous: SignInWatch,
  providers: ReadonlyArray<ServerProvider>,
): SignInWatch {
  const signedIn = new Set(previous.signedIn);
  let signedOut = previous.signedOut;
  for (const { instanceId, enabled, auth } of providers) {
    if (auth.status === "authenticated") {
      signedIn.add(instanceId);
      signedOut = signedOut.filter((id) => id !== instanceId);
    } else if (auth.status === "unauthenticated" && signedIn.delete(instanceId) && enabled) {
      signedOut = [...signedOut, instanceId];
    }
  }
  return { signedIn, signedOut };
}
