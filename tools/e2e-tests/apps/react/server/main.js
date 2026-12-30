import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { LinksCollection } from '/imports/api/links';

if (process.env.RSPACK_E2E_CUSTOM_PUBLIC_PATH) {
  // Model assets served from a shared route at the origin root.
  WebApp.rawHandlers.use((req, _res, next) => {
    const sharedPath = '/shared-assets/';
    if (req.url.startsWith(sharedPath)) {
      req.url = '/live/' + req.url.slice(sharedPath.length);
    }
    next();
  });
}

async function insertLink({ title, url }) {
  await LinksCollection.insertAsync({ title, url, createdAt: new Date() });
}

Meteor.startup(async () => {
  // If the Links collection is empty, add some data.
  if (await LinksCollection.find().countAsync() === 0) {
    await insertLink({
      title: 'Do the Tutorial',
      url: 'https://react-tutorial.meteor.com/simple-todos/01-creating-app.html',
    });

    await insertLink({
      title: 'Follow the Guide',
      url: 'https://guide.meteor.com',
    });

    await insertLink({
      title: 'Read the Docs',
      url: 'https://docs.meteor.com',
    });

    await insertLink({
      title: 'Discussions',
      url: 'https://forums.meteor.com',
    });
  }

  // We publish the entire Links collection to all clients.
  // In order to be fetched in real-time to the clients
  Meteor.publish("links", function () {
    return LinksCollection.find();
  });
});
