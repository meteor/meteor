import 'meteor/meteor';
declare module 'meteor/meteor' {
  namespace Meteor {
    const isTauri: boolean;
    const tauriPlatform: 'macos' | 'windows' | 'linux' | 'android' | 'ios' | undefined;
  }
}
