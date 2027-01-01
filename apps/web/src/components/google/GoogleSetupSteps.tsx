import type { GoogleSnapshot } from "@t3tools/contracts/google";
import { T, useGT } from "gt-react";
import { CheckIcon, ExternalLinkIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { GoogleSignInWaiting } from "./GoogleSignInWaiting";
import { openPage, type useGoogle } from "./useGoogle";

const CONSOLE = "https://console.cloud.google.com";
const LINKS = {
  download: "https://github.com/googleworkspace/cli/releases",
  project: `${CONSOLE}/projectcreate`,
  apis: `${CONSOLE}/flows/enableapi?apiid=gmail.googleapis.com,chat.googleapis.com,calendar-json.googleapis.com,drive.googleapis.com`,
  consent: `${CONSOLE}/auth/branding`,
  chatApp: `${CONSOLE}/apis/api/chat.googleapis.com/hangouts-chat`,
  oauthClient: `${CONSOLE}/auth/clients/create`,
};

function Link({ url, children }: { readonly url: string; readonly children: string }) {
  return (
    <Button variant="outline" size="xs" onClick={() => openPage(url)}>
      <ExternalLinkIcon aria-hidden />
      {children}
    </Button>
  );
}

function Step({
  number,
  done,
  title,
  note,
  children,
}: {
  readonly number: number;
  readonly done: boolean;
  readonly title: ReactNode;
  readonly note?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <li className="flex gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
      <span
        aria-hidden
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums",
          done && "border-success text-success-foreground",
        )}
      >
        {done ? <CheckIcon className="size-3" /> : number}
      </span>
      <div className="grid min-w-0 flex-1 gap-2">
        <div>
          <p className="text-sm font-medium">{title}</p>
          {note === undefined ? null : <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
        {children}
      </div>
    </li>
  );
}

/** A file picker for the client file Google Cloud hands out. */
export function ClientFileButton({
  label,
  disabled,
  onText,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onText: (text: string) => void;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        aria-label={gt`Client file`}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file !== undefined) void file.text().then(onText);
        }}
      />
    </>
  );
}

/** What is left to do before Google's sign-in works, one step at a time. */
export function GoogleSetupSteps({
  google,
  busy,
  disabled,
  act,
}: {
  readonly google: GoogleSnapshot;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly act: ReturnType<typeof useGoogle>["act"];
}) {
  const gt = useGT();
  const blocked = disabled || busy;
  const version = google.version ?? "";
  const installCommand =
    google.installer === "npm"
      ? "npm install -g @googleworkspace/cli"
      : "brew install googleworkspace-cli";
  const check = (
    <Button
      size="sm"
      variant="ghost"
      disabled={blocked}
      onClick={() => void act({ action: "check" })}
    >
      <T>Check again</T>
    </Button>
  );

  return (
    <ol>
      <Step
        number={1}
        done={google.installed}
        title={gt`Google's Workspace tool, gws`}
        note={
          google.installed ? (
            gt`Installed, version ${{ version }}`
          ) : google.installer === null ? (
            <T>Download it, put it on your PATH, then check again.</T>
          ) : (
            <T>Eir runs this for you. It takes a minute or two.</T>
          )
        }
      >
        {google.installed ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {google.installer === null ? (
              <Link url={LINKS.download}>{gt`Download gws`}</Link>
            ) : (
              <>
                <Button
                  size="sm"
                  disabled={blocked || google.installing}
                  onClick={() => void act({ action: "install" })}
                >
                  {google.installing ? <Spinner aria-hidden /> : null}
                  {google.installing ? <T>Installing…</T> : <T>Install</T>}
                </Button>
                <code className="text-xs text-muted-foreground">{installCommand}</code>
              </>
            )}
            {check}
          </div>
        )}
      </Step>
      <Step
        number={2}
        done={google.hasClient}
        title={gt`Your own Google Cloud app`}
        note={
          google.hasClient ? (
            <T>Saved on this machine</T>
          ) : (
            <T>Google asks each person to make one for a tool like this. You do it once.</T>
          )
        }
      >
        {google.hasClient || !google.installed ? null : (
          <>
            {google.gcloud ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  You have gcloud, so this does most of it. Run it in a terminal, answer its
                  questions, then check again:
                </T>{" "}
                <code className="select-all text-foreground">gws auth setup</code>
              </p>
            ) : null}
            {google.gcloud ? (
              <p className="text-xs font-medium">
                <T>Or by hand:</T>
              </p>
            ) : null}
            <ol className="grid list-decimal gap-2 ps-4 text-xs">
              <li>
                <T>Make a project, or pick one.</T>{" "}
                <Link url={LINKS.project}>{gt`New project`}</Link>
              </li>
              <li>
                <T>Turn on Gmail, Chat, Calendar and Drive.</T>{" "}
                <Link url={LINKS.apis}>{gt`Turn on`}</Link>
              </li>
              <li>
                <T>
                  Set up the consent screen. Choose “Internal” if your work account offers it: an
                  app left in “Testing” signs you out every 7 days.
                </T>{" "}
                <Link url={LINKS.consent}>{gt`Consent screen`}</Link>
              </li>
              <li>
                <T>For Chat, also give the app a name and picture on its Chat page.</T>{" "}
                <Link url={LINKS.chatApp}>{gt`Chat page`}</Link>
              </li>
              <li>
                <T>Make a client of the type “Desktop app” and download its file.</T>{" "}
                <Link url={LINKS.oauthClient}>{gt`Make a client`}</Link>
              </li>
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <ClientFileButton
                label={gt`Choose the client file`}
                disabled={blocked}
                onText={(json) => void act({ action: "save-client", json })}
              />
              {check}
            </div>
          </>
        )}
      </Step>
      <Step
        number={3}
        done={google.connected && !google.expired}
        title={gt`Sign in with Google`}
        note={<T>Google shows what you allow before you agree.</T>}
      >
        {google.authorizationUrl !== null ? (
          <GoogleSignInWaiting url={google.authorizationUrl} busy={busy} act={act} />
        ) : (
          <Button
            size="sm"
            className="justify-self-start"
            disabled={blocked || !google.installed || !google.hasClient}
            onClick={() => void act({ action: "sign-in" })}
          >
            <T>Sign in</T>
          </Button>
        )}
      </Step>
    </ol>
  );
}
