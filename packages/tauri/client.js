import { Meteor } from 'meteor/meteor';
Meteor.isTauri = !!(Meteor.isCordova && globalThis.__TAURI__?.core && globalThis.WebAppLocalServer?.isTauri);
Meteor.tauriPlatform = Meteor.isTauri ? globalThis.WebAppLocalServer.platform : undefined;
