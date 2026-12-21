import '../api/server/marker';
import '../api/client/marker';

console.log('@helper/alias loaded');

// Keep these in shared code so each guard is tested independently of directory rules.
if (Meteor.isClient) {
  console.log('METEOR_CLIENT_GUARD_MARKER');
}
if (Meteor.isServer) {
  console.log('METEOR_SERVER_GUARD_MARKER');
}
