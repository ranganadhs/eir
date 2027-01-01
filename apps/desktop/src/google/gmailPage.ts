import type {
  GoogleOutgoing,
  GoogleSendResult,
  GoogleThreadResult,
} from "@t3tools/contracts/desktopGoogle";

export type GmailStep = { readonly account: string } & (
  | { readonly op: "read"; readonly from: string; readonly preview: string }
  /** Lists today's rows of the inbox, opening none. */
  | { readonly op: "today" }
  /** Types the reply and checks it; presses nothing that sends. */
  | { readonly op: "draft"; readonly mail: GoogleOutgoing }
  /** Checks again and presses Send in the same turn of the page. */
  | { readonly op: "press"; readonly mail: GoogleOutgoing }
);

export interface GmailRows {
  readonly ok: true;
  readonly rows: ReadonlyArray<{ readonly from: string; readonly body: string }>;
}

export type GmailStepResult =
  | GmailRows
  | GoogleThreadResult
  | GoogleSendResult
  | { readonly ok: true }
  | { readonly ok: false; readonly problem: string };

/**
 * One fixed step in the signed-in Gmail page. It runs from its own source text in an isolated
 * world, so it can use nothing outside its body. The selectors are Gmail's and not documented:
 * whatever does not look as expected ends the step without sending.
 */
export async function gmailPage(step: GmailStep): Promise<GmailStepResult> {
  const WAIT_MS = 15_000;
  const me = step.account.toLowerCase();
  const plain = (text: string | null | undefined) =>
    (text ?? "")
      .replace(/[\u200b-\u200f\u202a-\u202e]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const visible = (element: Element) => element.getClientRects().length > 0;
  const all = (selector: string, root: ParentNode = document) =>
    Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(visible);
  /** Bounded, and woken by the page changing, never by a clock that repeats. */
  const until = <T>(find: () => T | null | undefined | false, ms = WAIT_MS) =>
    new Promise<T | null>((resolve) => {
      const now = find();
      if (now) return resolve(now);
      const done = (value: T | null) => {
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      };
      const observer = new MutationObserver(() => {
        const value = find();
        if (value) done(value);
      });
      // oxlint-disable-next-line effecttsgo/global-timers -- runs in the page, which has no Effect
      const timer = setTimeout(() => done(find() || null), ms);
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    });
  const press = (element: HTMLElement) => {
    for (const type of ["mousedown", "mouseup", "click"]) {
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    }
  };
  const fail = (problem: string) => ({ ok: false as const, problem });

  const heading = (threadId: string) => all(`h2.hP[data-legacy-thread-id="${threadId}"]`)[0];
  const openThread = async (threadId: string) => {
    if (heading(threadId) === undefined) location.hash = `#inbox/${threadId}`;
    return until(() => heading(threadId));
  };
  /** The open conversation, read again on every call. */
  const conversation = (threadId: string) => {
    const title = heading(threadId);
    const main = title?.closest<HTMLElement>('[role="main"]');
    if (!title || !main) return null;
    const messages = all("div.adn", main);
    const last = messages.at(-1);
    const newest = all('[role="listitem"]', main).at(-1);
    if (!last || (newest && !newest.contains(last) && !last.contains(newest))) return null;
    const holder =
      last.closest("[data-legacy-message-id]") ?? last.querySelector("[data-legacy-message-id]");
    const messageId = holder?.getAttribute("data-legacy-message-id") ?? "";
    const sender = last.querySelector("span.gD[email]");
    const address = (sender?.getAttribute("email") ?? "").toLowerCase();
    if (messageId === "" || address === "") return null;
    return {
      main,
      messages,
      last,
      messageId,
      address,
      name: sender?.getAttribute("name") || address,
      subject: plain(title.textContent),
    };
  };

  if (step.op === "today") {
    await until(() => all("tr.zA").length);
    const rows = all("tr.zA").flatMap((row) => {
      // Today's rows show a time; older ones show a date.
      if (!/\d{1,2}[:.]\d{2}/.test(plain(row.querySelector("td.xW")?.textContent))) return [];
      const senders = Array.from(row.querySelectorAll("span[email]")).filter(
        (who) => (who.getAttribute("email") ?? "").toLowerCase() !== me,
      );
      const who = senders.at(-1);
      const subject = plain(row.querySelector(".bog")?.textContent);
      if (!who || !subject) return [];
      const snippet = plain(row.querySelector(".y2")?.textContent).replace(
        /^[-\u2013\u2014] */,
        "",
      );
      return [
        {
          from: who.getAttribute("name") || who.getAttribute("email") || "",
          body: `${subject}\n${snippet}`,
        },
      ];
    });
    // Newest rows are on top; oldest first keeps them in the order they came.
    return { ok: true, rows: rows.slice(0, 15).toReversed() };
  }

  if (step.op === "read") {
    if (!all("tr.zA").length) location.hash = "#inbox";
    const preview = plain(step.preview).replace(/^(re|fwd?): */i, "");
    const from = plain(step.from).toLowerCase();
    const matching = () => {
      const found = new Map<string, boolean>();
      const bySubjectOnly = new Map<string, boolean>();
      for (const row of all("tr.zA")) {
        const subject = plain(row.querySelector(".bog")?.textContent);
        const id =
          row.querySelector("[data-legacy-thread-id]")?.getAttribute("data-legacy-thread-id") ?? "";
        const rest = preview.slice(subject.length);
        const sent = Array.from(row.querySelectorAll("span[email]")).some((who) =>
          [who.getAttribute("name"), who.getAttribute("email")].some(
            (value) => plain(value).toLowerCase() === from,
          ),
        );
        if (subject && /^[0-9a-f]{8,}$/.test(id) && preview.startsWith(subject)) {
          if (rest === "" || /^[\s:\u2013\u2014-]/.test(rest)) {
            (sent ? found : bySubjectOnly).set(id, row.classList.contains("zE"));
          }
        }
      }
      // Gmail can name the sender differently in the inbox than in the notification, so the
      // subject alone counts then. The card shows the address a reply goes to.
      const rows = [...(found.size ? found : bySubjectOnly)];
      const ids = rows.length > 1 ? rows.filter(([, isUnread]) => isUnread) : rows;
      return ids.length === 1 ? ids[0]![0] : null;
    };
    const threadId = await until(matching);
    if (!threadId) {
      // Counts only, never mail text: enough to see which part of the match failed.
      const rows = all("tr.zA");
      const bySubject = rows.filter((row) => {
        const subject = plain(row.querySelector(".bog")?.textContent);
        return subject !== "" && preview.startsWith(subject);
      });
      const unread = bySubject.filter((row) => row.classList.contains("zE"));
      const withId = bySubject.filter((row) => row.querySelector("[data-legacy-thread-id]"));
      return fail(
        `Couldn't tell which email in the inbox this was. (rows ${rows.length}, subject ${bySubject.length}, unread ${unread.length}, id ${withId.length})`,
      );
    }
    if (!(await openThread(threadId))) return fail("Gmail did not open the email.");
    const expand = all('[aria-label="Expand all"]')[0];
    if (expand) press(expand);
    const open = await until(() => conversation(threadId));
    if (!open) return fail("Couldn't read the email on the page.");
    if (open.address === me) return fail("You already answered this.");
    const others = Array.from(open.last.querySelectorAll("span.g2[email]"))
      .map((who) => (who.getAttribute("email") ?? "").toLowerCase())
      .filter((address) => address && address !== me && address !== open.address);
    return {
      ok: true,
      thread: {
        threadId,
        messageId: open.messageId,
        subject: open.subject,
        address: open.address,
        name: open.name,
        others: [...new Set(others)],
        messages: open.messages.slice(-8).map((message) => {
          const who = message.querySelector("span.gD[email]");
          const body = message.querySelector<HTMLElement>("div.a3s");
          // A very large email stays plain text rather than being cut in the middle of a tag.
          const html = body?.innerHTML ?? "";
          return {
            ...(html && html.length <= 200_000 ? { html } : {}),
            from: who?.getAttribute("name") || who?.getAttribute("email") || "",
            mine: (who?.getAttribute("email") ?? "").toLowerCase() === me,
            text: (body?.innerText ?? "").trim().slice(0, 4_000),
          };
        }),
      },
    };
  }

  const { mail } = step;
  const unix = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  const wanted = unix(mail.text);
  const written = (editor: Element) =>
    unix(Array.from(editor.childNodes, (node) => node.textContent ?? "").join("\n"));
  const editors = () => all('div[role="textbox"][g_editable="true"]');
  const sendButtons = (root: ParentNode) =>
    all('[role="button"]', root).filter((button) =>
      ["data-tooltip", "aria-label"].some((name) =>
        /^Send( \([^)]*\))?$/.test(plain(button.getAttribute(name))),
      ),
    );
  /** The box around the reply being written: the editor and its own Send button. */
  const composeBox = (editor: HTMLElement, main: HTMLElement) => {
    let box = editor.parentElement;
    while (box && box !== main && !sendButtons(box).length) box = box.parentElement;
    return box && box !== main ? box : null;
  };
  /**
   * The whole reply: Gmail puts who it goes to beside the editor's box, not inside it. It stops
   * short of the conversation, whose senders must not count.
   */
  const replyArea = (box: HTMLElement, main: HTMLElement) => {
    let area = box;
    while (
      area.parentElement &&
      area.parentElement !== main &&
      !area.parentElement.querySelector("div.adn")
    ) {
      area = area.parentElement;
    }
    return area;
  };
  const recipients = (box: HTMLElement, editor: Element) => {
    const found = new Set<string>();
    const selector =
      '[email], [data-hovercard-id*="@"], input[name="to"], input[name="cc"], input[name="bcc"]';
    for (const element of Array.from(box.querySelectorAll(selector))) {
      if (editor.contains(element)) continue;
      const value =
        element.getAttribute("email") ??
        element.getAttribute("data-hovercard-id") ??
        (element as HTMLInputElement).value;
      for (const address of value.match(/[\w.+'-]+@[\w-]+(\.[\w-]+)+/g) ?? []) {
        found.add(address.toLowerCase());
      }
    }
    // The user's own address shows as the writer, unless the mail goes to it.
    if (mail.address.toLowerCase() !== me) found.delete(me);
    return [...found];
  };
  /** Where on the page an address could be read: tag and attribute names, never a value. */
  const fields = (area: HTMLElement) => {
    const found = new Set<string>();
    for (const element of Array.from(area.querySelectorAll("*"))) {
      for (const { name, value } of Array.from(element.attributes)) {
        if (value.includes("@")) found.add(`${element.tagName.toLowerCase()}.${name}`);
      }
    }
    return [...found].slice(0, 8).join(", ") || "no address fields";
  };
  /** Why the page is not the mail the card showed, or null. */
  const wrongPage = () => {
    if (!mail.thread) {
      const subject = all('input[name="subjectbox"]')[0] as HTMLInputElement | undefined;
      return subject && subject.value === mail.subject
        ? null
        : "The new message does not have the subject you saw.";
    }
    const open = conversation(mail.thread.threadId);
    if (!open) return "Couldn't check the open email.";
    if (open.subject !== plain(mail.subject)) return "The open email has another subject.";
    if (open.messageId !== mail.thread.messageId) {
      return "Something new arrived in this email since the reply was written.";
    }
    if (open.address !== mail.address.toLowerCase())
      return "The last message is from someone else.";
    return null;
  };
  /** Where the reply box must sit: under the email, or anywhere on a new message's own page. */
  const surface = () =>
    mail.thread ? (conversation(mail.thread.threadId)?.main ?? null) : document.body;
  /** Everything that must hold at the moment of sending. */
  const ready = () => {
    const problem = wrongPage();
    if (problem) return fail(problem);
    const main = surface()!;
    const [editor, second] = editors();
    if (!editor || second || !main.contains(editor)) {
      return fail("Expected exactly one message box.");
    }
    if (written(editor) !== wanted) return fail("The message box does not hold the text you saw.");
    const box = composeBox(editor, main);
    if (!box) return fail("Couldn't find the Send button.");
    if (box.querySelector('input[name="attach"]')) return fail("The draft has an attachment.");
    const to = recipients(replyArea(box, main), editor);
    if (to.length !== 1 || to[0] !== mail.address.toLowerCase()) {
      return fail(
        to.length === 0
          ? `Couldn't see who Gmail would send it to. (${fields(replyArea(box, main))})`
          : `Gmail would send it to ${to.join(", ")}, not only ${mail.address}.`,
      );
    }
    const [send, another] = sendButtons(box);
    if (!send || another) return fail("Couldn't tell which button sends.");
    return { ok: true as const, editor, send };
  };

  if (step.op === "draft") {
    if (mail.thread) {
      const { threadId } = mail.thread;
      if (!(await openThread(threadId))) return fail("Gmail did not open the email.");
      await until(() => conversation(threadId));
      const problem = wrongPage();
      if (problem) return fail(problem);
      const open = conversation(threadId)!;
      if (!editors().length) {
        const inMessage = all('[aria-label="Reply"], [data-tooltip="Reply"]', open.last);
        const buttons = inMessage.length ? inMessage : all("span.ams.bkH", open.main);
        if (buttons.length !== 1) return fail("Couldn't find the Reply button.");
        press(buttons[0]!);
      }
    }
    const editor = await until(() => editors()[0]);
    const main = surface();
    if (!editor || !main || editors().length !== 1 || !main.contains(editor)) {
      return fail("Expected exactly one message box.");
    }
    const problem = wrongPage();
    if (problem) return fail(problem);
    const own = editor.cloneNode(true) as HTMLElement;
    for (const extra of Array.from(
      own.querySelectorAll('.gmail_signature, [data-smartmail="gmail_signature"], .gmail_quote'),
    )) {
      extra.remove();
    }
    if (plain(own.textContent) !== "" && written(editor) !== wanted) {
      return fail("There is already a draft here, which I left alone.");
    }
    editor.focus();
    editor.replaceChildren(
      ...wanted.split("\n").map((line) => {
        const row = document.createElement("div");
        row.style.whiteSpace = "pre-wrap";
        if (line) row.textContent = line;
        else row.append(document.createElement("br"));
        return row;
      }),
    );
    editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    // A folded recipient line shows no address until it is opened.
    const box = composeBox(editor, main);
    const area = box && replyArea(box, main);
    if (area && !recipients(area, editor).length) {
      const folded = all('.aoD, [aria-label="Recipients"]', area)[0];
      if (folded) press(folded);
      await until(() => recipients(area, editor).length > 0, 2_000);
    }
    const checked = ready();
    return checked.ok ? { ok: true } : checked;
  }

  const checked = ready();
  if (!checked.ok) return { outcome: "not-sent", problem: checked.problem };
  press(checked.send);
  const confirmed = await until(() => {
    if (checked.editor.isConnected && visible(checked.editor)) return false;
    if (mail.thread && conversation(mail.thread.threadId)?.address === me) return true;
    const notes = mail.thread ? all('[role="alert"], span.bAq') : [document.body];
    return notes.some((note) =>
      /(^|\W)(Message sent|Your message has been sent)/.test(plain(note.textContent)),
    );
  });
  return confirmed
    ? { outcome: "sent" }
    : {
        outcome: "unknown",
        problem: "Send was pressed, but Gmail did not confirm it. Check Sent before anything else.",
      };
}
