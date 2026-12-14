import { expectTypeOf } from "expect-type";
import { Meteor } from "meteor/meteor";
import "./tauri";

expectTypeOf(Meteor.isTauri).toBeBoolean();
expectTypeOf(Meteor.tauriPlatform)
  .toEqualTypeOf<"macos" | "windows" | "linux" | "android" | "ios" | undefined>();
