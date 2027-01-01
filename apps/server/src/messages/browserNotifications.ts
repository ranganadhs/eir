import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DesktopBrowserChannel from "../preview/DesktopBrowserChannel.ts";
import * as MessageService from "./MessageService.ts";

/** Hands what the desktop's Google windows notify to the mail sorting, one at a time. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const desktop = yield* DesktopBrowserChannel.DesktopBrowserChannel;
    const messages = yield* MessageService.MessageService;
    yield* desktop.googleNotifications.pipe(Stream.runForEach(messages.receive), Effect.forkScoped);
  }),
);
