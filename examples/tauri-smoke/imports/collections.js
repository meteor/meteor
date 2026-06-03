import { Mongo } from 'meteor/mongo';

// A single shared collection used by the Tauri smoke-test app to prove that
// the native window connects back to the Meteor server over DDP.
export const Status = new Mongo.Collection('status');
