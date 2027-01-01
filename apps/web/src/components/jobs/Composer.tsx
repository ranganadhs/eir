import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ArrowUpIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useRef, useState, type Ref } from "react";

import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { ComposerSpeechControls } from "../chat/ComposerSpeechButton";
import { Button } from "../ui/button";

/** The one-line message box under the lead, the board and a job. */
export function Composer(props: {
  readonly environmentId: EnvironmentId;
  readonly placeholder: string;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  /** Resolves false when nothing was sent, so the text stays. */
  readonly onSend: (text: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  // Dictation reads the text long after the render that started it.
  const textRef = useRef(text);
  const write = (next: string) => {
    textRef.current = next;
    setText(next);
  };
  const speech = useEnvironmentSpeechInput({
    environmentId: props.environmentId,
    projectId: null,
    projectName: null,
    ownerKey: `lead:${props.environmentId}`,
    readDraft: () => ({
      text: textRef.current,
      selection: { start: textRef.current.length, end: textRef.current.length },
    }),
    commitDraft: write,
  });
  const send = async () => {
    const message = textRef.current.trim();
    if (message === "" || sending) return;
    setSending(true);
    if (await props.onSend(message)) write("");
    setSending(false);
  };
  return (
    <form
      className="flex items-end gap-2 rounded-xl border bg-card py-2 ps-4 pe-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        ref={props.inputRef}
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        className="field-sizing-content max-h-40 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground"
        rows={1}
        value={text}
        onChange={(event) => write(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void send();
        }}
      />
      {speech.available ? (
        <ComposerSpeechControls
          state={speech.state}
          onStart={() => void speech.start()}
          onStop={() => void speech.stop()}
          onCancel={() => speech.cancel()}
          onSkipPostProcessing={() => speech.skipPostProcessing()}
        />
      ) : null}
      <Button
        type="submit"
        size="icon-sm"
        variant="secondary"
        aria-label={gt`Send`}
        disabled={sending || text.trim() === ""}
      >
        <ArrowUpIcon />
      </Button>
    </form>
  );
}
