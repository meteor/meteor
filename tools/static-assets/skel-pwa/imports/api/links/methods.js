// Methods related to links. Loaded on both sides: the client runs the stub at
// once, the server runs the real thing when the call gets through.

import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';
import { Links } from './links.js';

Meteor.methods({
  // The id comes from the client and the insert is skipped when the document
  // is already there, so the call can safely run twice: Meteor re-sends a call
  // it got no answer for, and the `offline` package replays it after a reload.
  async 'links.insert'(link) {
    check(link, { _id: String, title: String, url: String });
    const { _id, title, url } = link;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Meteor.Error('invalid-url', 'URL must be a valid http or https address');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Meteor.Error('invalid-url', 'URL must use http or https');
    }

    await Links.upsertAsync({ _id }, { $setOnInsert: { title, url, createdAt: new Date() } });
  },
});
