import { Meteor } from 'meteor/meteor';
import { Status } from '../imports/collections.js';

const SINGLETON_ID = 'singleton';

Meteor.startup(async () => {
  // Seed (or refresh) the single status document on boot.
  await Status.upsertAsync(SINGLETON_ID, {
    $set: {
      message: 'Hello from the Meteor server',
      bootedAt: new Date(),
    },
  });

  // Tick a server-side counter every second so the native client can show
  // live, reactive DDP data updating in real time.
  let counter = 0;
  Meteor.setInterval(async () => {
    counter += 1;
    await Status.updateAsync(SINGLETON_ID, {
      $set: { counter, updatedAt: new Date() },
    });
  }, 1000);
});

// Publish the status document to all connected clients.
Meteor.publish('status', function () {
  return Status.find(SINGLETON_ID);
});
