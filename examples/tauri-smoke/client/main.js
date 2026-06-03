import { Meteor } from 'meteor/meteor';
import { Tracker } from 'meteor/tracker';
import { Status } from '../imports/collections.js';

// Bump this string (e.g. "v1" -> "v2"), redeploy the server, and watch a
// running native app hot-code-push to the new version without reinstalling.
const APP_VERSION = 'v1';

Meteor.subscribe('status');

function render() {
  const app = document.getElementById('app');
  if (!app) {
    return;
  }

  const doc = Status.findOne('singleton');
  const connected = Meteor.status().connected;

  app.innerHTML = `
    <h1>Meteor + Tauri</h1>
    <p><strong>App bundle version:</strong> <code>${APP_VERSION}</code></p>
    <p><strong>Runtime:</strong> ${Meteor.isTauri ? 'Tauri (native)' : 'Browser'}</p>
    <p><strong>DDP connected:</strong> ${connected ? 'yes ✅' : 'no ❌'}</p>
    <hr />
    <p><strong>Server says:</strong> ${doc ? doc.message : '(waiting for data…)'}</p>
    <p><strong>Live counter:</strong> ${doc && doc.counter != null ? doc.counter : '—'}</p>
  `;
}

Meteor.startup(() => {
  Tracker.autorun(render);
});
