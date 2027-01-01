import { DesktopMeetingRemindersSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopMeetingPopup from "../../meetingPopup/DesktopMeetingPopup.ts";
import {
  MEETING_REMINDER_TAKE_OPEN_CHANNEL,
  MEETING_REMINDERS_UPDATE_CHANNEL,
} from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const installMeetingReminders = Effect.fn("desktop.ipc.installMeetingReminders")(
  function* () {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const popups = yield* DesktopMeetingPopup.DesktopMeetingPopup;
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: MEETING_REMINDERS_UPDATE_CHANNEL,
        payload: DesktopMeetingRemindersSchema,
        result: Schema.Void,
        handler: popups.update,
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: MEETING_REMINDER_TAKE_OPEN_CHANNEL,
        payload: Schema.Void,
        result: Schema.NullOr(Schema.String),
        handler: () => popups.takeOpenRequest,
      }),
    );
  },
);
