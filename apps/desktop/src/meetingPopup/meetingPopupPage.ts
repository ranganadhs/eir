import {
  meetingCallService,
  meetingCountdown,
  meetingPeople,
  type FoundTasks,
} from "@t3tools/client-runtime/meeting-reminders";
import type { UpcomingMeeting } from "@t3tools/contracts/meetings";
import * as DateTime from "effect/DateTime";
import { getLocale, msg } from "gt-i18n";

import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import { m } from "../i18n/messages.ts";
import template from "./meetingPopup.html?raw";

/** The pages run no scripts: a button is a link to this origin, caught before it loads. */
export const MEETING_POPUP_ORIGIN = "https://meeting-popup.invalid";
export type MeetingPopupAction = "join" | "close" | "wispr" | "tasks" | "later";

const ACTIONS = new Set<string>(["join", "close", "wispr", "tasks", "later"]);
const isAction = (value: string): value is MeetingPopupAction => ACTIONS.has(value);

export function meetingPopupAction(url: string): MeetingPopupAction | null {
  const target = URL.parse(url);
  if (target?.origin !== MEETING_POPUP_ORIGIN) return null;
  const action = target.pathname.slice(1);
  return isAction(action) ? action : null;
}

const link = (action: MeetingPopupAction) =>
  `href="${MEETING_POPUP_ORIGIN}/${action}" draggable="false"`;
const text = escapeHtml;

const icon = (path: string) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const VIDEO_ICON = icon(
  '<path d="m16 13 5 3V8l-5 3"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
);
const OPEN_ICON = icon('<circle cx="12" cy="12" r="9"/>');
const DONE_ICON = icon('<path d="M20 6 9 17l-5-5"/>');
const MIC_ICON = icon(
  '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4"/>',
);

// Wing E in silver on its dark tile, as in assets/prod/logo.svg.
const LOGO =
  '<svg class="logo" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="silver" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F7F8FA"/><stop offset=".28" stop-color="#AEB3BB"/><stop offset=".46" stop-color="#FFFFFF"/><stop offset=".68" stop-color="#9AA0A9"/><stop offset="1" stop-color="#DDE0E4"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="#1f1f23"/><g transform="translate(11 11) scale(.656)"><path fill="url(#silver)" d="M9 9.28H39.04C45.61 9.28 51.24 8.23 55 4C54.06 15.62 48.43 21.96 39.04 21.96H9ZM9 28.3H33.41C39.04 28.3 43.73 27.25 47.49 23.02C46.55 34.64 41.86 40.98 33.41 40.98H9ZM9 47.32H26.84C31.53 47.32 36.22 46.26 39.04 42.04C38.1 53.66 34.35 60 26.84 60H20.27C13.69 60 9 54.72 9 47.32Z"/></g></svg>';

const page = (title: string, body: string) =>
  renderHtml(template, { locale: text(getLocale()), title: text(title), body });

export function meetingPopupHtml(
  meeting: UpcomingMeeting,
  nowMs: number,
  /** Null when Wispr Flow is not installed: there is nothing to switch. */
  openWisprFlow: boolean | null,
  formatTime: (ms: number) => string,
) {
  const title = meeting.title || m(msg("Meeting without a title"));
  const time = (iso: string) => formatTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)));
  const range = m(msg`${{ start: time(meeting.startsAt) }} to ${{ end: time(meeting.endsAt) }}`);
  const service = meetingCallService(meeting.joinUrl);

  const { phase, minutes, fraction } = meetingCountdown(meeting, nowMs);
  const unit =
    phase === "running"
      ? m(msg("minutes left"))
      : minutes === 1
        ? m(msg("minute"))
        : m(msg("minutes"));
  const count =
    phase === "over"
      ? `<strong>0</strong><small>${text(m(msg("Ended")))}</small>`
      : `<strong>${minutes}</strong><small>${text(unit)}</small>`;
  const degrees = Math.round(fraction * 360);

  const { shown, others } = meetingPeople(meeting.people);
  const named = others === 0 ? shown : [...shown, m(msg`${{ count: String(others) }} others`)];
  const people =
    named.length === 0
      ? ""
      : `<div class="people">${shown
          .map((name) => `<span class="avatar">${text([...name][0]?.toUpperCase() ?? "")}</span>`)
          .join(
            "",
          )}<span dir="auto">${text(new Intl.ListFormat(getLocale()).format(named))}</span></div>`;

  const open = meeting.openTasks
    .slice(0, 5)
    .map((task) => {
      const line = `${task.owner ?? m(msg("You"))}: ${task.title}`;
      const state = task.done ? m(msg("Done")) : m(msg("Not done"));
      const mark = task.done
        ? `<span class="done">${DONE_ICON}</span>`
        : `<span class="open">${OPEN_ICON}</span>`;
      return `<li>${mark}<span class="line">${text(line)}</span><small>${text(state)}</small></li>`;
    })
    .join("");
  const openSection =
    open === ""
      ? ""
      : `<section><h2>${text(m(msg("Still open from last time")))}</h2><ul>${open}</ul></section>`;

  const wispr =
    openWisprFlow === null
      ? ""
      : `<a class="switch-row" role="switch" aria-checked="${openWisprFlow}" ${link("wispr")}><span class="mic">${MIC_ICON}</span><span class="grow"><b>${text(
          m(msg("Open Wispr Flow when I join")),
        )}</b><small>${text(
          m(msg("You start the recording there. Without it, no tasks are found.")),
        )}</small></span><span class="switch"></span></a>`;

  return page(
    title,
    `<div class="card"><header><div class="ring" style="background:conic-gradient(var(--orange) ${degrees}deg,var(--border) 0)"><div>${count}</div></div>` +
      `<div><h1 dir="auto">${text(title)}</h1><p class="muted">${text(
        service === null ? range : `${range}, ${service}`,
      )}</p>${people}</div></header>` +
      `<main>${openSection}${wispr}<nav><a class="button primary grow" ${link("join")}>${VIDEO_ICON}${text(
        m(msg("Join")),
      )}</a><a class="button" ${link("close")}>${text(m(msg("Close")))}</a></nav></main></div>`,
  );
}

export function meetingNoticeHtml(notice: FoundTasks, formatTime: (ms: number) => string) {
  const name = notice.title || m(msg("Meeting without a title"));
  const title =
    notice.count === 1
      ? m(msg`${{ name }}: 1 task found`)
      : m(msg`${{ name }}: ${{ count: String(notice.count) }} tasks found`);
  return page(
    title,
    `<div class="card notice">${LOGO}<div class="grow"><div class="top"><h1 dir="auto">${text(title)}</h1><time>${text(
      notice.readAt === null
        ? ""
        : formatTime(DateTime.toEpochMillis(DateTime.makeUnsafe(notice.readAt))),
    )}</time></div><p>${text(
      m(msg("Summary, notes and transcript are ready. Pick where each task goes.")),
    )}</p><nav><a class="button primary" ${link("tasks")}>${text(
      m(msg("See tasks")),
    )}</a><a class="button" ${link("later")}>${text(m(msg("Later")))}</a></nav></div></div>`,
  );
}
