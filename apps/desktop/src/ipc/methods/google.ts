import {
  DesktopGoogleState,
  GoogleBrowserApp,
  GoogleOutgoing,
  GoogleSendResult,
} from "@t3tools/contracts/desktopGoogle";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopGoogle from "../../google/DesktopGoogle.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GOOGLE_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopGoogleState,
  handler: Effect.fn("desktop.ipc.google.getState")(function* () {
    return yield* (yield* DesktopGoogle.DesktopGoogle).state;
  }),
});

export const signIn = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GOOGLE_SIGN_IN_CHANNEL,
  payload: Schema.Void,
  result: DesktopGoogleState,
  handler: Effect.fn("desktop.ipc.google.signIn")(function* () {
    return yield* (yield* DesktopGoogle.DesktopGoogle).signIn;
  }),
});

export const signOut = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GOOGLE_SIGN_OUT_CHANNEL,
  payload: Schema.Void,
  result: DesktopGoogleState,
  handler: Effect.fn("desktop.ipc.google.signOut")(function* () {
    return yield* (yield* DesktopGoogle.DesktopGoogle).signOut;
  }),
});

export const setApps = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GOOGLE_SET_APPS_CHANNEL,
  payload: Schema.Array(GoogleBrowserApp),
  result: DesktopGoogleState,
  handler: Effect.fn("desktop.ipc.google.setApps")(function* (apps) {
    return yield* (yield* DesktopGoogle.DesktopGoogle).setApps(apps);
  }),
});

export const show = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GOOGLE_SHOW_CHANNEL,
  payload: GoogleBrowserApp,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.google.show")(function* (app) {
    yield* (yield* DesktopGoogle.DesktopGoogle).show(app);
  }),
});

export const send = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GOOGLE_SEND_CHANNEL,
  payload: GoogleOutgoing,
  result: GoogleSendResult,
  handler: Effect.fn("desktop.ipc.google.send")(function* (mail) {
    return yield* (yield* DesktopGoogle.DesktopGoogle).send(mail);
  }),
});
